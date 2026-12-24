/**
 * Account Linking Service
 * Links Telegram and WhatsApp accounts via short-lived link codes, and joins one FamCal account into another.
 *
 * Flow:
 * 1. Telegram user sends /connect → generateLinkCode() → gets 6-char code
 * 2. User sends "link CODE" on WhatsApp → redeemLinkCode() → accounts merged
 * 3. Settings' Add Google or Add email ends on a way a browser-only account holds → Join (web-signin/join.ts) →
 *    mergeAccounts() (web sign-up spec 2026-11-03 §2.9, §3.6)
 *
 * One merge, mergeIntoAccount, for both; its decisions come from mergePlan, which the Join question's dry run reads
 * too, so the question never promises what the merge won't do.
 */

import { Prisma } from '@prisma/client';
import type { NativeCalendar, Pairing, Subscription, User, UserFeatureOverride } from '@prisma/client';
import { redis } from '../utils/redis';
import { REDIS_KEYS } from '../config/redis-keys';
import { prisma } from '../utils/prisma';
import { getUserById, getUserByTelegramId } from './user-service';
import { convertPrismaUserToConfig, UserConfig } from '../types';
import { invalidateFeatureAccessCache } from './subscription-service';
import { syncReminderCacheEntry } from './reminder-cache';
import { deleteDevicesOf } from './web-push/devices';
import { invalidateDueGate } from './native-reminders/due-gate';
import { openEventAlertsGate } from './event-alerts-gate';
import { markSyncDirty, unlinkSync, type SyncSeries } from './google-sync/marks';
import { openSyncGate } from './google-sync/gate';
import { clearDeletedUserCaches, isUserSuspended, personalCacheKeys } from '../lib/user-moderation';
import { setUserMenuButton } from './telegram/bot';
import { clearOtherPrimaries } from './calendar-provider/primary';
import { hasGoogleChoices } from './native-calendar/onboarding';
import { liveGoogleChoices } from '../lib/google-state';
import { captureError } from '../lib/error-capture';
import { errorKindForLog } from '../lib/log-safe';
import type { CalendarAssignment } from '../types';
import type { IdentityKind } from './web-signin/identities';
import { hasChat, hasWhatsApp } from '../lib/has-chat';

const LINK_CODE_TTL = 300; // 5 minutes

interface LinkCodeData {
  telegramId: number;
}

/**
 * Generate a 6-character uppercase link code for a Telegram user
 * Stores in Redis with 5-minute TTL. Calling again invalidates the previous code.
 */
export async function generateLinkCode(telegramId: number): Promise<string> {
  // Generate 6-char uppercase alphanumeric code
  const code = Array.from({ length: 6 }, () =>
    'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)]
  ).join('');

  const data: LinkCodeData = { telegramId };

  // Store code → telegramId mapping
  await redis.set(
    REDIS_KEYS.linkCode(code),
    JSON.stringify(data),
    { ex: LINK_CODE_TTL }
  );

  // Store reverse mapping (invalidates previous code for this user)
  await redis.set(
    REDIS_KEYS.linkUser(telegramId),
    code,
    { ex: LINK_CODE_TTL }
  );

  return code;
}

export interface LinkResult {
  success: boolean;
  error?: 'invalid_or_expired' | 'telegram_user_not_found' | 'already_linked' | 'phone_in_use' | 'unknown';
  user?: UserConfig;
  /** The WhatsApp account's Google connection did not move (the Telegram account is paired, has its own, or has its own calendar in use): reconnect it from the dashboard */
  reconnectGoogle?: boolean;
}

/**
 * A subscription's kind, then when the access it gives runs out (epoch ms), by
 * the rules in subscription-service: a comp never runs out (no period end, the
 * expiry cron skips it), a paid plan (ACTIVE, or CANCELED until the period ends)
 * at currentPeriodEnd, a trial at trialEndsAt, and EXPIRED already has.
 */
function accessRank(sub: Subscription): [kind: number, endsAt: number] {
  if (sub.status === 'EXPIRED') return [0, 0];
  if (sub.compedBy != null) return [3, 0];
  if (sub.status === 'TRIALING') return [1, sub.trialEndsAt.getTime()];
  return sub.plan !== 'FREE' && sub.currentPeriodEnd ? [2, sub.currentPeriodEnd.getTime()] : [0, 0];
}

/**
 * Whether subscription a runs longer than b. Kind first: a paid row beats a trial
 * that ends later, since it carries the plan the person paid for. Within a kind,
 * the later end wins.
 */
function runsLonger(a: Subscription, b: Subscription): boolean {
  const [aKind, aEnds] = accessRank(a);
  const [bKind, bEnds] = accessRank(b);
  return aKind !== bKind ? aKind > bKind : aEnds > bEnds;
}

/**
 * W's profile and setup, as a new account starts them (the schema defaults, and what
 * getOrCreateUser sets). T takes W's value for each field where T's is still the starting
 * one, so a T that /start connect made seconds ago ends up with W's setup and an
 * established T keeps what it chose. Name and language (Telegram's on a fresh T), and
 * location with its coordinates (latitude, longitude, elevationM), have their own rules
 * (setupFromW).
 * Never copied: ids and bookkeeping (id, telegramId, createdAt, updatedAt,
 * reminderStartAt), admin and moderation state (isAdmin, suspendedAt/By/Reason/ByBlock),
 * Telegram delivery state (unreachableSince) and T's web sessions (sessionsValidAfter). Set by the merge itself: the
 * WhatsApp ids, messagingPlatform, pairingId, the Google connection (googleRefreshToken,
 * calendarAssignments, googleScopes, googleAccountKey, googleCalendarSignIn; calendarSource is a legacy column the
 * merge leaves) and the web sign-in ways (SignInIdentity rows). There is
 * no timezone column: it is resolved from location.
 */
const NEW_ACCOUNT = {
  englishName: '', gender: 'male', culture: 'default', globalRules: [] as string[],
  textSummaryEnabled: true, voiceSummaryEnabled: true, voiceInputEnabled: true,
  voiceFormat: 'show',
  weatherEnabled: true, includeLookaheadInTomorrow: false, lookaheadAlways7Days: false,
  preferredMorningHour: 7, preferredEveningHour: 19,
  dailySummaryDays: [0, 1, 2, 3, 4, 5, 6], tomorrowSummaryDays: [0, 1, 2, 3, 4, 5, 6],
  remindersEnabled: false, defaultReminderMinutes: null as number | null, reminderTime: null as string | null, pickupRemindersEnabled: true,
  zmanimCommunity: 'sephardi', pauseOnShabbat: false, dafYomi: false, monthMode: 'gregorian',
} satisfies Partial<User>;
type SetupField = keyof typeof NEW_ACCOUNT | 'name' | 'location' | 'language' | 'latitude' | 'longitude' | 'elevationM';

/** A Telegram account this young was made by the /start connect that sent the link code. */
const FRESH_ACCOUNT_MS = 24 * 60 * 60 * 1000;
const isFresh = (t: User) => Date.now() - t.createdAt.getTime() < FRESH_ACCOUNT_MS;

/** The setup fields T takes from W (see NEW_ACCOUNT). */
function setupFromW(w: User, t: User): Partial<Pick<User, SetupField>> {
  const data: Partial<Record<SetupField, unknown>> = {};
  for (const field of Object.keys(NEW_ACCOUNT) as (keyof typeof NEW_ACCOUNT)[]) {
    const start = NEW_ACCOUNT[field];
    if (t[field] == null || JSON.stringify(t[field]) === JSON.stringify(start)) data[field] = w[field];
  }
  // A fresh T's name and language are Telegram's from seconds ago (the profile's,
  // the client's); the user chose W's. 'User' is getOrCreateUser's stand-in for
  // no name, so it never replaces one.
  const fresh = isFresh(t);
  const wNamed = !!w.name.trim() && w.name !== 'User';
  if ((fresh && wNamed) || !t.name.trim() || t.name === 'User') data.name = w.name;
  // The location and the place it was looked up to (the coordinates and the highest ground,
  // which describe that location and no other) go together.
  if (!t.location) {
    data.location = w.location;
    data.latitude = w.latitude;
    data.longitude = w.longitude;
    data.elevationM = w.elevationM;
  }
  if (fresh) data.language = w.language;
  return data as Partial<Pick<User, SetupField>>;
}

/** Override grants only ever grant: a grant set on either side survives, else T's value, else W's. */
function mergeOverrides(t: UserFeatureOverride, w: UserFeatureOverride) {
  const grant = (a: boolean | null, b: boolean | null) => (a === true || b === true ? true : a ?? b);
  return {
    unlimitedSummaries: grant(t.unlimitedSummaries, w.unlimitedSummaries),
    remindersEnabled: grant(t.remindersEnabled, w.remindersEnabled),
    voiceEventsEnabled: grant(t.voiceEventsEnabled, w.voiceEventsEnabled),
    unlimitedCalendars: grant(t.unlimitedCalendars, w.unlimitedCalendars),
    earlyAdopter: t.earlyAdopter || w.earlyAdopter,
    grantedBy: t.grantedBy ?? w.grantedBy,
    grantedAt: t.grantedAt ?? w.grantedAt,
    reason: t.reason ?? w.reason,
  };
}

/**
 * A calendar's setup as it starts (the schema defaults). When W's calendar folds
 * into T's, T's row takes W's value of each field where T's is still the
 * starting one, and its labels where they are still the default calendar's
 * primary + yours, or none (ensurePrimaryNativeCalendar). The default calendar
 * is named after its owner, so a T calendar still named after T takes a name W
 * chose for W's (one that is not W's own name) and otherwise follows T's name
 * after the merge. T's 'primary' stays as it is. Privacy is not setup here: a
 * fold needs it equal.
 */
const NEW_CALENDAR = {
  color: '#039BE5', rules: [] as string[], personName: null as string | null,
  personEnglishName: null as string | null, personGender: null as string | null,
} satisfies Partial<NativeCalendar>;
type CalendarSetupField = keyof typeof NEW_CALENDAR | 'name' | 'labels';

/** The setup T's calendar takes from W's calendar folding into it (see NEW_CALENDAR). */
function calendarSetupFromW(
  from: NativeCalendar,
  into: NativeCalendar,
  names: { t: string; w: string; merged: string }
): Partial<Pick<NativeCalendar, CalendarSetupField>> {
  const data: Partial<Record<CalendarSetupField, unknown>> = {};
  for (const field of Object.keys(NEW_CALENDAR) as (keyof typeof NEW_CALENDAR)[]) {
    if (into[field] == null || JSON.stringify(into[field]) === JSON.stringify(NEW_CALENDAR[field])) data[field] = from[field];
  }
  if (into.name === names.t.trim()) data.name = from.name === names.w.trim() ? names.merged.trim() : from.name;
  const primary = into.labels.includes('primary');
  if (JSON.stringify(into.labels) === JSON.stringify(primary ? ['primary', 'yours'] : [])) {
    data.labels = [...(primary ? ['primary'] : []), ...from.labels.filter(l => l !== 'primary')];
  }
  return data as Partial<Pick<NativeCalendar, CalendarSetupField>>;
}

/** Two default calendars (both primary), or two the user named alike, with the same privacy, are one calendar. */
function isSameCalendar(a: NativeCalendar, b: NativeCalendar): boolean {
  if (a.privacy !== b.privacy) return false;
  return a.name === b.name || (a.labels.includes('primary') && b.labels.includes('primary'));
}

/** The Google choice labelled primary, if any. */
function googlePrimaryOf(assignments: unknown): string | undefined {
  return Array.isArray(assignments)
    ? (assignments as CalendarAssignment[]).find(a => Array.isArray(a?.labels) && a.labels.includes('primary'))?.calendarId
    : undefined;
}

/** One side of a merge as its rules read it: W (the account that closes) or T (the one that stays). */
export interface MergeSide {
  id: number;
  /** A Google Calendar connection (a refresh token is stored) */
  hasGoogle: boolean;
  /** User.pairingId as read, and that pairing's row (null when there is none) */
  pairingId: string | null;
  pairing: Pick<Pairing, 'id' | 'status' | 'inviterUserId'> | null;
  subscription: Subscription | null;
  /** The kinds of the account's web sign-in ways */
  wayKinds: IdentityKind[];
  /** The live calendars, and the live events and reminders in them */
  calendars: number;
  events: number;
}

/**
 * What a merge of W into T does, from the two sides as read. The one set of rules: mergeIntoAccount follows it, and
 * the Join question's dry run (previewMerge) shows it.
 * - calendars, events: W's live calendars and the live events and reminders in them, all of which end up T's (folded
 *   into a calendar of T's or moved over);
 * - ways: the kinds of W's sign-in ways T has none of (one of each kind per person); W's others close with W;
 * - google: W's Google Calendar connection moves when T has none ('stays' behind with W otherwise, and T is told to
 *   reconnect); 'none' when W has no connection;
 * - partner: W's ACTIVE pairing moves to a T with no pairing, and ends otherwise; 'none' when W has no active one;
 * - plan: W's subscription moves when T has none, or when it runs longer (runsLonger) and is not a trial: W's trial
 *   never replaces T's subscription, since an account (an email address) costs nothing to make.
 */
export interface MergePlan {
  calendars: number;
  events: number;
  ways: IdentityKind[];
  google: 'moves' | 'stays' | 'none';
  partner: 'moves' | 'ends' | 'none';
  plan: 'moves' | 'stays';
}

export function mergePlan(w: MergeSide, t: MergeSide): MergePlan {
  const wSub = w.subscription;
  const tSub = t.subscription;
  const isTrial = (sub: Subscription) => accessRank(sub)[0] === 1;
  return {
    calendars: w.calendars,
    events: w.events,
    ways: w.wayKinds.filter(kind => !t.wayKinds.includes(kind)).sort(),
    google: !w.hasGoogle ? 'none' : t.hasGoogle ? 'stays' : 'moves',
    partner: w.pairing?.status !== 'ACTIVE' ? 'none' : t.pairingId === null ? 'moves' : 'ends',
    plan: wSub && (!tSub || (!isTrial(wSub) && runsLonger(wSub, tSub))) ? 'moves' : 'stays',
  };
}

/** A side of a merge, read with `db` (the merge's transaction, or the root client for the dry run). */
async function readMergeSide(db: Prisma.TransactionClient, user: Pick<User, 'id' | 'googleRefreshToken' | 'pairingId'>): Promise<MergeSide> {
  const pairing = user.pairingId
    ? await db.pairing.findUnique({ where: { id: user.pairingId }, select: { id: true, status: true, inviterUserId: true } })
    : null;
  const subscription = await db.subscription.findUnique({ where: { userId: user.id } });
  const ways = await db.signInIdentity.findMany({ where: { userId: user.id }, select: { kind: true } });
  const calendarIds = (await db.nativeCalendar.findMany({ where: { ownerUserId: user.id, isDeleted: false }, select: { id: true } })).map(c => c.id);
  const events = calendarIds.length ? await db.nativeEvent.count({ where: { calendarId: { in: calendarIds }, isDeleted: false } }) : 0;
  return {
    id: user.id,
    hasGoogle: !!user.googleRefreshToken,
    pairingId: user.pairingId,
    pairing,
    subscription,
    wayKinds: ways.map(way => way.kind as IdentityKind),
    calendars: calendarIds.length,
    events,
  };
}

/** The merge of W into T as it would run now (the Join question's dry run): the same rules, read outside a transaction. */
export async function previewMerge(wUserId: number, tUserId: number): Promise<MergePlan> {
  const [w, t] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: wUserId } }),
    prisma.user.findUniqueOrThrow({ where: { id: tUserId } }),
  ]);
  return mergePlan(await readMergeSide(prisma, w), await readMergeSide(prisma, t));
}

/** A merge refused before it wrote anything: W has Telegram, or a WhatsApp W met a T without Telegram. The message names no identifier. */
export class MergeRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MergeRefusedError';
  }
}

export interface MergeOutcome {
  /** T's pairing after the merge */
  pairingId: string | null;
  /** W's Google connection stayed behind (T had its own): the user is told to reconnect */
  reconnectGoogle: boolean;
  /** T took W's language */
  languageChanged: boolean;
  /** The decisions the merge followed */
  plan: MergePlan;
}

/**
 * Fold the account W into the account T and delete W, inside the caller's transaction. W has no Telegram: it is a
 * WhatsApp-only account, which joins only a Telegram T (the link code), or an account with no chat at all, which may
 * join any T (Join, from Settings). The decisions are mergePlan's. Everything W has moves to T, so the delete clears
 * the schema's ON DELETE RESTRICT relations (calendars, created events,
 * pairings, the per-user rows); T takes W's setup (setupFromW) and, when T has
 * none of its own, W's Google connection. T's primary calendar gives way to W's when
 * it holds no live events and T keeps no partner of its own, and otherwise
 * W's folds into it or comes over as another calendar. A moved pairing
 * shares T's own calendars, as accepting an invite does. Otherwise a moved
 * calendar keeps its privacy (W's go PRIVATE when W's pairing ends, by the
 * merge or by P meanwhile, and P's too when the merge ends it) and a fold
 * needs the same privacy on both sides, so the merge shows nobody an event
 * their pairing did not share. Anyone pairs and keeps FamCal beside Google ("Google
 * as a connection"), and T ends with one primary across both lists (T's own wins).
 * Returns T's pairingId after the merge, whether W's Google connection stayed
 * behind, and whether T's language changed.
 */
export async function mergeIntoAccount(
  tx: Prisma.TransactionClient,
  wUserId: number,
  tUserId: number
): Promise<MergeOutcome> {
  const w = await tx.user.findUniqueOrThrow({ where: { id: wUserId } });
  const t = await tx.user.findUniqueOrThrow({ where: { id: tUserId } });
  if (w.id === t.id) throw new MergeRefusedError('an account cannot merge into itself');
  if (w.telegramId !== null) throw new MergeRefusedError(`user ${w.id} has Telegram: it never closes in a merge`);
  if (hasWhatsApp(w) && t.telegramId === null) throw new MergeRefusedError(`user ${w.id} is on WhatsApp and user ${t.id} has no Telegram`);
  // The decisions, before any write (W's side first: the pairing's read is the one an unlink can race).
  const wSide = await readMergeSide(tx, w);
  const plan = mergePlan(wSide, await readMergeSide(tx, t));
  console.log(`[AccountLink] Merging user ${w.id} into ${t.id}: ${JSON.stringify(plan)}`);
  // What T takes from W's setup (written last; the calendar fold names T's calendar by it).
  const setup = setupFromW(w, t);
  // Read before W's arrive: T's live calendars, its primary (the one
  // getMainNativeCalendar picks), and whether it holds live events (the
  // primary step).
  const tCalendarsBefore = await tx.nativeCalendar.findMany({
    where: { ownerUserId: t.id, isDeleted: false },
    orderBy: { createdAt: 'asc' },
  });
  const tPrimary = tCalendarsBefore.find(c => c.labels.includes('primary'));
  const liveEvents = async (calendarIds: string[]) =>
    calendarIds.length ? tx.nativeEvent.count({ where: { calendarId: { in: calendarIds }, isDeleted: false } }) : 0;
  const tPrimaryEmpty = !!tPrimary && (await liveEvents([tPrimary.id])) === 0;

  // Pairing: one partner each. W's pairing moves to T
  // when T can take it (plan.partner 'moves'); otherwise ('ends') W is unpaired with unlink()'s writes. Each
  // step is a conditional write, as acceptInvite's are. Taking the pairing row
  // waits for an unlink of it in flight and re-checks it is still ACTIVE (count
  // 0: P unlinked after the read, so W is unpaired). T's write refuses a T that
  // accepted an invite after the read above.
  let pairingId = t.pairingId;
  let moved = false;
  const wPairing = wSide.pairing;
  const wInvited = wPairing?.inviterUserId === w.id;
  const taken = !!wPairing && plan.partner !== 'none' && (await tx.pairing.updateMany({
    where: { id: wPairing.id, status: 'ACTIVE', ...(wInvited ? { inviterUserId: w.id } : { inviteeUserId: w.id }) },
    data: wInvited ? { inviterUserId: t.id } : { inviteeUserId: t.id },
  })).count === 1;
  if (wPairing && taken) {
    moved = plan.partner === 'moves' && (await tx.user.updateMany({
      where: { id: t.id, pairingId: null },
      data: { pairingId: wPairing.id },
    })).count === 1;
    if (moved) {
      pairingId = wPairing.id;
    } else {
      await tx.pairing.update({
        where: { id: wPairing.id },
        data: { status: 'UNLINKED', unlinkedAt: new Date(), unlinkedByUserId: w.id },
      });
      // W's partner: P, or T when T and W were paired with each other.
      const partners = await tx.user.findMany({ where: { pairingId: wPairing.id, id: { not: w.id } }, select: { id: true } });
      await tx.user.updateMany({ where: { pairingId: wPairing.id }, data: { pairingId: null } });
      // The partner's calendars go back to PRIVATE, as on unlink (W's below). Users
      // first, then calendars: the order acceptInvite locks them in.
      await tx.nativeCalendar.updateMany({
        where: { ownerUserId: { in: partners.map(p => p.id) }, privacy: { not: 'PRIVATE' } },
        data: { privacy: 'PRIVATE' },
      });
      // T's pairing as it is now: none if T and W were paired with each other.
      pairingId = (await tx.user.findUniqueOrThrow({ where: { id: t.id }, select: { pairingId: true } })).pairingId;
    }
  }
  // W's pairing history now names T too.
  await tx.pairing.updateMany({ where: { inviterUserId: w.id }, data: { inviterUserId: t.id } });
  await tx.pairing.updateMany({ where: { inviteeUserId: w.id }, data: { inviteeUserId: t.id } });
  await tx.pairing.updateMany({ where: { unlinkedByUserId: w.id }, data: { unlinkedByUserId: t.id } });
  await tx.pairingInvite.updateMany({ where: { acceptedByUserId: w.id }, data: { acceptedByUserId: t.id } });
  // W's own invites cascade with W.

  // A pairing that was ACTIVE when read and did not move (the merge ended it,
  // or P did meanwhile) shared W's calendars with P only: they come over
  // PRIVATE and fold only into private ones, so nothing in them (P's events
  // too) reaches T's partner.
  if (!moved && plan.partner !== 'none') {
    await tx.nativeCalendar.updateMany({ where: { ownerUserId: w.id }, data: { privacy: 'PRIVATE' } });
  }

  // Calendars. A legacy Google W's were soft-deleted by an old connect, so they
  // arrive deleted and stay hidden. T's primary calendar,
  // if it held no live events before W's arrived (a fresh T's empty default),
  // gives way to W's: T's goes (its soft-deleted events cascade) and W's comes
  // over as it is, privacy and setup, as the main calendar. Not while T stays
  // paired with a partner of its own: T's primary is shared with them and W's
  // never was (W was unpaired, or W's pairing ended), so T's stays main and
  // what T adds stays where the partner sees it.
  const live = (ownerUserId: number) =>
    tx.nativeCalendar.findMany({ where: { ownerUserId, isDeleted: false }, orderBy: { createdAt: 'asc' } });
  const wCalendars = await live(w.id);
  const tKeepsPartner = !!pairingId && !moved;
  const wPrimary = tPrimaryEmpty && !tKeepsPartner ? wCalendars.find(c => c.labels.includes('primary')) : undefined;
  // Copies to Google (google-sync spec §2). The merge writes their rows last, after every
  // FamCal write (below, before W goes), the lock order every marked writer keeps: moving a
  // link's userId (in its unique index) locks the row FOR UPDATE, and a partner's create in a
  // calendar the fold then deletes locks that calendar before its mark needs the link. Here
  // they are only read. Those of W's with work queued (enabled, so turned off below, or a
  // turn-off not yet carried out) are the ones W's token must still reach when it stays behind.
  const wQueued = plan.google !== 'none'
    ? (await tx.googleSyncLink.findMany({ where: { userId: w.id }, select: { id: true, enabled: true, dirtySeq: true, pushedSeq: true } }))
      .filter(l => l.enabled || l.dirtySeq > l.pushedSeq).map(l => l.id)
    : [];
  // The fold's marks on T's copies, made once the FamCal writes are done.
  const foldMarks: SyncSeries[] = [];
  const renamedCopies: string[] = [];
  let tPrimaryCopies: string[] = [];
  if (tPrimary && wPrimary) {
    // T's empty primary goes, and its copy with it: the delete clears the copy's calendar, so
    // the copy is found first and turned off at the end.
    tPrimaryCopies = (await tx.googleSyncLink.findMany({ where: { nativeCalendarId: tPrimary.id, enabled: true }, select: { id: true } })).map(l => l.id);
    await tx.nativeCalendar.delete({ where: { id: tPrimary.id } });
  }

  // Then a moved pairing shares T's own calendars at the default permission,
  // as acceptInvite does (W's keep what W chose with P). A primary T kept is
  // then shared like W's, so the two fold and what 'primary' resolves to
  // stays the couple's.
  if (moved) {
    await tx.nativeCalendar.updateMany({
      where: { ownerUserId: t.id, privacy: 'PRIVATE', isDeleted: false },
      data: { privacy: 'SHARED_EDITOR' },
    });
  }

  // W's default calendar folds into a primary T kept (they are named after
  // each profile, so the names rarely match), and T's row takes W's calendar
  // setup where T's is as it started (calendarSetupFromW); the rest move over,
  // soft-deleted ones too. T keeps one primary calendar.
  const tCalendars = await live(t.id);
  const names = { t: t.name, w: w.name, merged: setup.name ?? t.name };
  const folded = new Set<string>();
  let tHasPrimary = tCalendars.some(c => c.labels.includes('primary'));
  let wKeptPrimary: string | undefined; // W's primary, kept as T's only FamCal primary
  for (const wCalendar of wCalendars) {
    const into = wCalendar === wPrimary ? undefined : tCalendars.find(c => !folded.has(c.id) && isSameCalendar(c, wCalendar));
    if (into) {
      folded.add(into.id);
      // The live events W's calendar brings reach T's copy of `into`, if it has one.
      const arriving = await tx.nativeEvent.findMany({
        where: { calendarId: wCalendar.id, isDeleted: false, kind: 'EVENT' },
        select: { id: true, kind: true },
      });
      await tx.nativeEvent.updateMany({ where: { calendarId: wCalendar.id }, data: { calendarId: into.id } });
      foldMarks.push(...arriving.map(e => ({ id: e.id, kind: e.kind, calendarIds: [into.id] })));
      const setupFromW = calendarSetupFromW(wCalendar, into, names);
      await tx.nativeCalendar.update({ where: { id: into.id }, data: setupFromW });
      if (setupFromW.name !== undefined && setupFromW.name !== into.name) renamedCopies.push(into.id);
      await tx.nativeCalendar.delete({ where: { id: wCalendar.id } });
    } else if (wCalendar.labels.includes('primary')) {
      if (tHasPrimary) {
        await tx.nativeCalendar.update({
          where: { id: wCalendar.id },
          data: { labels: wCalendar.labels.filter(l => l !== 'primary') },
        });
      } else {
        wKeptPrimary = wCalendar.id;
      }
      tHasPrimary = true;
    }
  }
  await tx.nativeCalendar.updateMany({
    where: { ownerUserId: w.id },
    data: { ownerUserId: t.id },
  });

  // Events and reminders W created, was reminded of, or marked done.
  await tx.nativeEvent.updateMany({ where: { creatorUserId: w.id }, data: { creatorUserId: t.id } });
  await tx.nativeEvent.updateMany({ where: { forUserId: w.id }, data: { forUserId: t.id } });
  await tx.nativeReminderState.updateMany({ where: { doneByUserId: w.id }, data: { doneByUserId: t.id } });
  // Offers to copy an event (W sent them, or took them): they follow to T.
  await tx.eventCopyOffer.updateMany({ where: { senderUserId: w.id }, data: { senderUserId: t.id } });
  await tx.eventCopyOffer.updateMany({ where: { takenByUserId: w.id }, data: { takenByUserId: t.id } });
  // W's pings (snooze, last ping, live message) follow to T; where T already has the ping row of
  // the same occurrence (a reminder for both of them), T's stays.
  const tPingStates = (await tx.nativeReminderPing.findMany({ where: { userId: t.id }, select: { stateId: true } })).map(p => p.stateId);
  await tx.nativeReminderPing.deleteMany({ where: { userId: w.id, stateId: { in: tPingStates } } });
  await tx.nativeReminderPing.updateMany({ where: { userId: w.id }, data: { userId: t.id } });

  // Subscription (userId is unique): W's moves by plan.plan (the one that runs longer stays, a tie keeps T's, and W's
  // trial never replaces T's), and otherwise goes with W.
  const tSub = await tx.subscription.findUnique({ where: { userId: t.id } });
  const wSub = await tx.subscription.findUnique({ where: { userId: w.id } });
  if (wSub && plan.plan === 'moves') {
    if (tSub) await tx.subscription.delete({ where: { id: tSub.id } });
    await tx.subscription.update({ where: { id: wSub.id }, data: { userId: t.id } });
  } else if (wSub) {
    await tx.subscription.delete({ where: { id: wSub.id } });
  }

  // Payment records are the person's, whichever account paid: W's move to T (refunds and the Privacy Policy's records go by them).
  await tx.payment.updateMany({ where: { userId: w.id }, data: { userId: t.id } });

  // Usage counter and override are one per user: T's stays, W's moves only into
  // a gap. With an override on both sides their grants merge (mergeOverrides).
  const tUsage = await tx.usageCounter.findUnique({ where: { userId: t.id } });
  if (tUsage) await tx.usageCounter.deleteMany({ where: { userId: w.id } });
  else await tx.usageCounter.updateMany({ where: { userId: w.id }, data: { userId: t.id } });

  const tOverride = await tx.userFeatureOverride.findUnique({ where: { userId: t.id } });
  const wOverride = await tx.userFeatureOverride.findUnique({ where: { userId: w.id } });
  if (wOverride && !tOverride) {
    await tx.userFeatureOverride.update({ where: { id: wOverride.id }, data: { userId: t.id } });
  } else if (wOverride && tOverride) {
    await tx.userFeatureOverride.update({ where: { id: tOverride.id }, data: mergeOverrides(tOverride, wOverride) });
    await tx.userFeatureOverride.delete({ where: { id: wOverride.id } });
  }

  await tx.userActivity.updateMany({ where: { userId: w.id }, data: { userId: t.id } });
  await tx.userFeedback.updateMany({ where: { userId: w.id }, data: { userId: t.id } });
  // A Google sign-in W left half-done is minutes old; it is restarted from T.
  await tx.oAuthState.deleteMany({ where: { userId: BigInt(w.id) } });

  // W's Google connection moves when T has none of its own (plan.google 'moves'): the token, still
  // encrypted, and W's calendar choices. T keeps its FamCal calendars, partner and
  // events beside it (Google is a connection). The write re-checks the token, as
  // the pairing move does. Otherwise T keeps its own, and the user is told to
  // reconnect Google.
  let reconnectGoogle = false;
  let tookGoogle = false;
  if (plan.google !== 'none') {
    tookGoogle = plan.google === 'moves' && (await tx.user.updateMany({
      where: { id: t.id, googleRefreshToken: '' },
      data: {
        googleRefreshToken: w.googleRefreshToken,
        calendarAssignments: w.calendarAssignments ?? Prisma.DbNull,
        // The scopes describe the token, so they travel with it.
        googleScopes: w.googleScopes,
        // A token T never had: no outage is left from before it (the WhatsApp reconnect notice's once-per-outage mark)
        googleReconnectWaNotifiedAt: null,
        // So does the keyed address of the account it was granted from (web sign-in spec §2.17). The match stays off
        // when either side turned it off (by removing a Google sign-in way), so the merge never makes it again, and
        // then keeps no key either (it would serve no purpose).
        googleAccountKey: w.googleCalendarSignIn && t.googleCalendarSignIn ? w.googleAccountKey : null,
        googleCalendarSignIn: w.googleCalendarSignIn && t.googleCalendarSignIn,
      },
    })).count === 1;
    reconnectGoogle = !tookGoogle;
  }
  // One primary across T's two lists, once (spec §3, §4): T's own wins, its Google
  // primary, else the FamCal primary T established. A fresh T's empty default gives
  // way here as it does to W's calendar above, so a moved Google primary stays the
  // default W had.
  const tGooglePrimary = t.googleRefreshToken ? googlePrimaryOf(liveGoogleChoices(t)) : undefined;
  const tFamcalPrimary = tPrimary && !wPrimary && !(tPrimaryEmpty && !tKeepsPartner) ? tPrimary.id : undefined;
  const wGooglePrimary = tookGoogle ? googlePrimaryOf(liveGoogleChoices(w)) : undefined;
  const keep = tGooglePrimary ? { googleCalendarId: tGooglePrimary }
    : tFamcalPrimary ? { famcalId: tFamcalPrimary }
    : wGooglePrimary ? { googleCalendarId: wGooglePrimary }
    : undefined;
  if (keep) await clearOtherPrimaries(t.id, keep, tx);
  // W's Google came without a primary, so W's default was its first Google "yours"
  // (spec §3 rule 2). A fresh T's empty default that W's calendar did not replace gives
  // up primary then, as the lazy FamCal main of a user with Google choices has none.
  const tFreshMain = tPrimary && !wPrimary && tPrimaryEmpty && !tKeepsPartner ? tPrimary.id : undefined;
  if (!keep && tookGoogle && tFreshMain && hasGoogleChoices(w)) {
    const row = await tx.nativeCalendar.findUnique({ where: { id: tFreshMain }, select: { labels: true } });
    if (row?.labels.includes('primary')) {
      await tx.nativeCalendar.update({ where: { id: tFreshMain }, data: { labels: row.labels.filter(l => l !== 'primary') } });
      console.log(`[AccountLink] User ${t.id}: primary off the fresh FamCal default ${tFreshMain}; W's Google has no primary`);
    }
  }

  // The mirror case: T keeps Google choices of its own that count (with the token, or a legacy
  // Google user's without it; a FamCal user's stale ones are none, liveGoogleChoices) and had
  // no FamCal primary (a legacy Google user's FamCal was hidden), so T's default was its
  // Google one (spec §3 rule 1 or 2). W's FamCal primary, which came over as T's only one,
  // gives up primary then, as the lazy FamCal main beside Google choices has none.
  if (!keep && !tookGoogle && !tPrimary && wKeptPrimary && hasGoogleChoices(t)) {
    const row = await tx.nativeCalendar.findUnique({ where: { id: wKeptPrimary }, select: { labels: true } });
    if (row?.labels.includes('primary')) {
      await tx.nativeCalendar.update({ where: { id: wKeptPrimary }, data: { labels: row.labels.filter(l => l !== 'primary') } });
      console.log(`[AccountLink] User ${t.id}: primary off W's FamCal calendar ${wKeptPrimary}; T's Google choices keep the default`);
    }
  }

  // The copy rows, last (see wQueued above). The series the fold brought into a copied
  // calendar of T's are marked on its copy, and a rename marks the copy itself. W's copies
  // stop: W's token goes with W (or becomes T's), so each turns off with Remove queued and
  // comes over to T with the token's account on it, for the worker to carry out. Turned-off
  // ones keep the choice made for them. T's empty primary's copy turns off the same way.
  await markSyncDirty(tx, { series: foldMarks });
  for (const calendarId of renamedCopies) await markSyncDirty(tx, { calendarId });
  const wCopies = await unlinkSync(tx, { userId: w.id }, 'remove');
  await tx.googleSyncLink.updateMany({ where: { userId: w.id }, data: { userId: t.id } });
  if (wCopies > 0) console.log(`[AccountLink] User ${t.id}: ${wCopies} Google copies of W ${w.id} turned off (remove)`);
  await unlinkSync(tx, { linkIds: tPrimaryCopies }, 'remove');
  // W's token stays behind (T keeps its own, maybe another Google account): W's copies with
  // work queued carry it, still encrypted, so the worker can carry out their Remove or Keep in
  // the account they live in, then clears it. Without it nothing could reach them.
  if (reconnectGoogle && wQueued.length) {
    await tx.googleSyncLink.updateMany({ where: { id: { in: wQueued } }, data: { unlinkToken: w.googleRefreshToken } });
    console.log(`[AccountLink] User ${t.id}: W ${w.id}'s Google token kept on ${wQueued.length} turned-off copies (${wQueued.join(', ')}) for their queued Remove/Keep`);
  }

  // W's ways to sign in on the web (web sign-in spec §2.12): one of each kind per person, so each of W's moves to T
  // when T has none of its kind (plan.ways); where both have one, T's stays and W's goes with W (it cascades). In this
  // transaction, before W goes.
  if (plan.ways.length > 0) {
    const movedWays = await tx.signInIdentity.updateMany({ where: { userId: w.id, kind: { in: plan.ways } }, data: { userId: t.id } });
    console.log(`[AccountLink] User ${t.id}: ${movedWays.count} web sign-in way(s) of W ${w.id} moved`);
  }

  // Browser notifications (6c-2 spec §2.4). W's devices belonged to W's sessions, which end with W, so they go with it
  // (ON DELETE CASCADE at the delete below); the person turns notifications on again, signed in to T. A T with a chat
  // gets everything there, so its own devices go too, in this transaction (an account with a chat can't add one; this
  // clears one a race left), and W's are counted with them.
  if (hasChat(t) || hasWhatsApp(w)) {
    const gone = await deleteDevicesOf([w.id, t.id], { tx });
    if (gone > 0) console.log(`[AccountLink] User ${t.id} has a chat: ${gone} browser device(s) of W ${w.id} and T deleted`);
  }

  // W goes before T takes its WhatsApp ids: they are unique. A WhatsApp W was found by the
  // id the link came from, so W's ids are the ones to take, and T is on both chats now; a BSUID-only W has
  // no phone to give. A W with no chat gives none, and T keeps its own ids and messagingPlatform.
  await tx.user.delete({ where: { id: w.id } });
  await tx.user.update({
    where: { id: t.id },
    data: {
      ...setup,
      ...(hasWhatsApp(w) ? { whatsappPhone: w.whatsappPhone || null, whatsappBsuid: w.whatsappBsuid || null, messagingPlatform: 'all' } : {}),
    },
  });

  const languageChanged = setup.language !== undefined && setup.language !== t.language;
  return { pairingId, reconnectGoogle, languageChanged, plan };
}

/**
 * After a merge commits: W's caches go, T's timezone is resolved again (from
 * the location T may have taken from W), T's reminder-cache entry is rebuilt
 * from T as it is now (the reminder run reads the pairing, calendar source,
 * token and language from there until the hourly sync), the reminder pass
 * wakes for the reminders T took over and the event alerts pass for the events,
 * and a language T took from W relabels
 * T's Telegram menu button, as a settings change does. Best effort: the merge
 * has already happened. T's feature access is invalidated by the caller, as for
 * a plain link.
 */
async function afterMerge(wUserId: number, tUserId: number, languageChanged: boolean, wCacheKeys: string[]): Promise<void> {
  await clearDeletedUserCaches(wUserId, wCacheKeys);
  invalidateDueGate();
  // The merge may have marked copies to Google (moved events, turned-off copies).
  openSyncGate();
  // T took W's calendars, events and pairing: their alerts are T's now.
  openEventAlertsGate();
  try {
    await redis.del(REDIS_KEYS.userTimezone(tUserId));
    const t = await getUserById(tUserId);
    if (!t) return;
    if (languageChanged && t.telegramId) await setUserMenuButton(t.telegramId, t.language, t.id);
    // Who belongs in the cache is the hourly sync's rule.
    await syncReminderCacheEntry(t);
  } catch (err) {
    console.warn(`[AccountLink] Cache refresh after merging into ${tUserId} failed:`, err);
  }
}

/**
 * Merge W into T: W's cache keys read first (only W's rows can name them), the merge in one transaction, then
 * afterMerge. The one way both callers merge (redeemLinkCode, and Join's runJoin). It throws what the merge throws
 * (MergeRefusedError before any write); T's feature access is the caller's to invalidate.
 */
export async function mergeAccounts(wUserId: number, tUserId: number): Promise<MergeOutcome> {
  const wCacheKeys = await personalCacheKeys(wUserId);
  const merged = await prisma.$transaction((tx) => mergeIntoAccount(tx, wUserId, tUserId));
  await afterMerge(wUserId, tUserId, merged.languageChanged, wCacheKeys);
  return merged;
}

/**
 * Redeem a link code to connect a WhatsApp phone to a Telegram account.
 * If a WA-only user exists with this phone, everything they have moves to the
 * Telegram user, their record is deleted, and the phone goes to the Telegram user.
 */
export async function redeemLinkCode(code: string, whatsappPhone: string): Promise<LinkResult> {
  // Look up code in Redis
  const raw = await redis.get<string>(REDIS_KEYS.linkCode(code));
  if (!raw) {
    return { success: false, error: 'invalid_or_expired' };
  }

  let data: LinkCodeData;
  try {
    // Upstash may return already-parsed object or raw string
    data = typeof raw === 'string' ? JSON.parse(raw) : raw as unknown as LinkCodeData;
  } catch {
    return { success: false, error: 'invalid_or_expired' };
  }

  // Look up Telegram user
  const telegramUser = await getUserByTelegramId(data.telegramId);
  if (!telegramUser) {
    return { success: false, error: 'telegram_user_not_found' };
  }
  // Answered as an expired code: nothing joins a suspended account, and nobody is told of the suspension
  if (isUserSuspended(telegramUser)) {
    console.log(`[AccountLink] Refused a link code of suspended user ${telegramUser.id}`);
    return { success: false, error: 'invalid_or_expired' };
  }

  // Check if TG user already has a WhatsApp phone
  if (telegramUser.whatsappPhone) {
    return { success: false, error: 'already_linked' };
  }

  let reconnectGoogle = false;
  try {
    // Check if a WA-only user exists with this phone, or with this BSUID when
    // WhatsApp sends one instead (a user known by username only)
    const isBsuid = !whatsappPhone.match(/^\+?\d+$/);
    const waOnlyUser = await prisma.user.findUnique({
      where: isBsuid ? { whatsappBsuid: whatsappPhone } : { whatsappPhone: whatsappPhone }
    });

    if (waOnlyUser && waOnlyUser.id !== telegramUser.id && waOnlyUser.telegramId !== null) {
      // The phone belongs to another Telegram account, not a WhatsApp-only one.
      return { success: false, error: 'phone_in_use' };
    }

    if (waOnlyUser && waOnlyUser.id !== telegramUser.id) {
      const merged = await mergeAccounts(waOnlyUser.id, telegramUser.id);
      reconnectGoogle = merged.reconnectGoogle;

      console.log(`[AccountLink] Merged WA-only user ${waOnlyUser.id} into TG user ${telegramUser.id}`);
    } else if (!waOnlyUser) {
      // No WA-only user — just update TG user
      await prisma.user.update({
        where: { id: telegramUser.id },
        data: {
          ...(isBsuid ? { whatsappBsuid: whatsappPhone } : { whatsappPhone: whatsappPhone }),
          messagingPlatform: 'all',
        },
      });

      console.log(`[AccountLink] Linked WhatsApp (${isBsuid ? 'BSUID' : 'phone'}) to TG user ${telegramUser.id}`);
    }
    // If waOnlyUser.id === telegramUser.id, the user is already linked (shouldn't happen)
  } catch (error) {
    console.error('[AccountLink] Error redeeming link code:', error);
    return { success: false, error: 'unknown' };
  }

  // The accounts are linked: whatever fails from here on, the answer is success
  try {
    // Reports its own failure
    await invalidateFeatureAccessCache(telegramUser.id);
    await redis.del(REDIS_KEYS.linkCode(code));
    await redis.del(REDIS_KEYS.linkUser(data.telegramId));
  } catch (error) {
    // By its kind only: Upstash's message quotes the command, and the keys hold the code and the Telegram id
    captureError(new Error(errorKindForLog(error)), 'account-link-cleanup', { user_id: telegramUser.id }, 'warning');
  }

  // The user as they are now; as they were read above when that fails, so their Telegram chat is still told
  let user: UserConfig | undefined = telegramUser;
  try {
    const updatedUser = await prisma.user.findUnique({ where: { id: telegramUser.id } });
    user = updatedUser ? convertPrismaUserToConfig(updatedUser) : undefined;
  } catch (error) {
    captureError(error, 'account-link-reread', { user_id: telegramUser.id }, 'warning');
  }
  return { success: true, user, ...(reconnectGoogle ? { reconnectGoogle } : {}) };
}
