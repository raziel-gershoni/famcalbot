// The calendar home's writes (home editing spec §3): create, edit and delete a FamCal
// event or reminder, for the three routes in app/api/calendar/items. A Google item (its
// key 'google|…', or a Google calendar id on a create) goes to google-item.ts (3b spec
// §3.3), which shares this file's rules and goes through the bot's provider. Every write goes
// through the same store functions the bot's confirmations call, so access, the main
// calendar, forUserId, armedAt and the due gate are the bot's. Validation of the body is
// validate.ts; what this file adds is the wall times in the user's zone, the diff against
// the item as it stands (only what changed is written, so a one-field edit pins nothing
// into an override), the scope arithmetic the store leaves to its caller, the caches, and
// the analytics of a write that took.
//
// No title reaches a log, an error context or analytics: a failure is reported by its
// class and code.

import type { NativeCalendar } from '@prisma/client';
import type { UserConfig } from '../../types';
import { prisma } from '../../utils/prisma';
import { trackActivityAsync } from '../analytics-service';
import { clearRecurrenceCacheForUser } from '../recurrence-cache';
import { toUnifiedEvent } from '../calendar-provider/native-provider';
import {
  NativeDestinationError,
  NativeFixedDaysError,
  NativeNotFoundError,
  NativePermissionDeniedError,
  NativeRecipientError,
  NativeRuleError,
  NativeScopeError,
  createNativeEvent,
  decodeCalendarId,
  deleteNativeEvent,
  getMainNativeCalendar,
  getPartnerUserId,
  isFirstOccurrence,
  seriesTimesFor,
  updateNativeEvent,
  type UpdateNativeEventInput,
} from '../native-calendar/event-store';
import { stripMovedPings } from '../native-reminders/moved-pings';
import { resolveReminderForCreate } from '../native-reminders/resolve';
import { getReminderSupport } from '../native-reminders/support';
import type { ParsedEvent } from '../event-parser';
import { classifyRule } from '../native-calendar/recurrence';
import { repeatChanges, ruleOfSpec, ruleToWrite, specOfInput, type BuiltRule } from './repeat-spec';
// The Repeat sheet's rule model lives in repeat-spec.ts (pure); the editor's writes read it from here.
export { repeatChanges, ruleOfSpec, ruleToWrite, specOfChoice, specOfInput } from './repeat-spec';
import { forWhoOf, itemZone, loadItem, wallFor, type LoadedItem } from './item-info';
import { endFollows, itemKeyOf, isTime, type CreateCommand, type DeleteCommand, type UpdateCommand } from './validate';
import { sourcesFor } from '../calendar-read/index';
import { defaultCalendarIdFor } from '../calendar-provider/user-calendars';
import { MAX_SPAN_DAYS, addDaysToDate, dayEnd, dayOfWall, dayStart, daysBetween, instantToWall, isDay, localDate, wallToInstant, wallToInstantKeeping } from './walltime';
import { weekStartOfUser } from '../../utils/locale-rules';
import { minYearFor } from '../../lib/calendar-view/year-limits';
import { alertChoiceOf } from '../../lib/calendar-view/alert-leads';
import { readZmanSpec, sameZmanSpec, type ZmanSpecValue } from '../../lib/calendar-view/zman-spec';
import { communityOfUser, offeredIn } from '../zmanim/spec';
import { calendarIdForLog } from '../../lib/log-safe';
import { captureError } from '../../lib/error-capture';

export type WriteResult =
  // leftIn: a cross-source move made its copy, but the original is still in that calendar
  // (it couldn't be read again, or its copy couldn't be taken back; logged with both ids).
  | { status: 'ok'; key?: string; leftIn?: string }
  // reason 'year': the moved series start would leave the years its repeat allows (editor upgrades spec §1).
  | { status: 'invalid'; field: string; reason?: 'year' }
  | { status: 'not_allowed' | 'not_found' | 'changed' }
  // 3b, Google: the connection needs the user (a dead token, or a write scope not granted),
  // or Google failed (a rate limit, a 5xx, a timeout, anything else; already logged).
  | { status: 'reconnect'; reason: 'token' | 'scopes' }
  // A cross-source move (spec §5): another move of the same series is running (busy), or the
  // copy was taken back because the original couldn't be deleted (move_failed).
  | { status: 'busy' | 'move_failed' }
  | { status: 'failed' };

const HOUR_MS = 3_600_000;
const NOT_ALLOWED: WriteResult = { status: 'not_allowed' };
const NOT_FOUND: WriteResult = { status: 'not_found' };

/**
 * An error to report without what it carries: a Prisma error's message quotes the data
 * it was given, titles included. Its class and code say what went wrong.
 */
export function scrubbed(err: unknown): Error {
  const name = err instanceof Error ? err.name : typeof err;
  const code = (err as { code?: unknown } | null)?.code;
  return new Error(`${name}${typeof code === 'string' ? ` ${code}` : ''}`);
}

/** The store's refusals as results; anything else is for the route to report. */
export function refusalOf(err: unknown): WriteResult | null {
  if (err instanceof NativePermissionDeniedError) return NOT_ALLOWED;
  if (err instanceof NativeNotFoundError) return NOT_FOUND;
  // A day move for more than this one of a rule with fixed days (the bot's BYDAY): the
  // editor offers only "Only this one" then (series.fixedDays).
  if (err instanceof NativeFixedDaysError) return { status: 'invalid', field: 'start' };
  // 3b's series-level fields (spec §3.1): a rule the store won't keep, a scope that can't
  // carry the change, a recipient who can't be pinged, a calendar it can't move to (never
  // not_found: the item is still there).
  if (err instanceof NativeRuleError) return { status: 'invalid', field: 'repeat' };
  if (err instanceof NativeScopeError) return { status: 'invalid', field: err.field };
  if (err instanceof NativeRecipientError) return { status: 'invalid', field: 'forWho' };
  if (err instanceof NativeDestinationError) return { status: 'invalid', field: 'calendarId' };
  return null;
}

/**
 * Forget the recurrence rules kept for everyone who reads these calendars: the user, and
 * the partner when one of them is shared or the partner's, or the item is (or was) a
 * reminder for them. A calendar move passes both calendars, a recipient change both
 * recipients (3b spec §3.3). A calendar whose row the caller doesn't hold comes as its id in
 * `reread` and is read here.
 *
 * It follows a write that is done, so it never throws: a failure is reported, and the partner's
 * kept rules run out by themselves (recurrence-cache.ts).
 */
export async function clearCaches(
  user: UserConfig,
  calendars: Array<Pick<NativeCalendar, 'ownerUserId' | 'privacy'>>,
  forUserIds: Array<number | null>,
  reread?: string
): Promise<void> {
  try {
    clearRecurrenceCacheForUser(user.id);
    const partnerId = await getPartnerUserId(user.id, user.pairingId ?? null);
    if (partnerId === null) return;
    const read = reread === undefined ? null : await prisma.nativeCalendar.findUnique({ where: { id: reread } });
    if ([...calendars, ...(read ? [read] : [])].some((c) => c.ownerUserId !== user.id || c.privacy !== 'PRIVATE') || forUserIds.includes(partnerId)) {
      clearRecurrenceCacheForUser(partnerId);
    }
  } catch (err) {
    captureError(scrubbed(err), 'calendar-write-caches', { user_id: user.id }, 'warning');
  }
}

/** The wall times of a create as instants: an all-day item from the start of its first day to 23:59 on its last. */
export function createTimes(cmd: CreateCommand, tz: string): { startsAt: Date; endsAt: Date } {
  if (cmd.allDay) return { startsAt: dayStart(cmd.start, tz), endsAt: dayEnd(cmd.end ?? cmd.start, tz) };
  const startsAt = wallToInstant(cmd.start, tz);
  return { startsAt, endsAt: cmd.end ? wallToInstant(cmd.end, tz) : new Date(startsAt.getTime() + HOUR_MS) };
}

export async function createItem(user: UserConfig, cmd: CreateCommand, tz: string): Promise<WriteResult> {
  // Per calendar (3b spec §3.3, "Google as a connection" §3): a Google id goes to Google;
  // an event with no id goes to the user's default calendar (defaultCalendarFor), a
  // reminder to the FamCal main calendar.
  const famcal = sourcesFor(user).includes('famcal');
  const placed = cmd.calendarId ?? (cmd.kind === 'event' ? await defaultCalendarIdFor(user) : null);
  if (placed && !placed.startsWith('native:')) {
    const { createGoogleItem } = await import('./google-item');
    return createGoogleItem(user, { ...cmd, calendarId: placed }, tz);
  }
  if (!famcal) return NOT_ALLOWED;
  try {
    // One builder for every write (ruleOfSpec): a string choice is its spec. The rule is read on the
    // item's start in the zone the item is stored in (tz).
    const spec = specOfInput(cmd.repeat);
    const built = spec ? ruleOfSpec(spec, cmd.allDay ? dayStart(cmd.start, tz) : wallToInstant(cmd.start, tz), tz, weekStartOfUser(user, tz)) : null;
    const rrule = built?.rrule ?? null;
    const hebrewRule = built?.hebrewRule ?? null;
    const base = {
      creatorUserId: user.id,
      title: cmd.title,
      description: cmd.description || undefined,
      location: cmd.location || undefined,
      allDay: cmd.allDay,
      timeZone: tz,
      rrule,
      ...(hebrewRule ? { hebrewRule } : {}),
    };

    if (cmd.kind === 'event') {
      const calendarCuid = placed ? decodeCalendarId(placed) : (await getMainNativeCalendar(user.id)).id;
      if (!calendarCuid) return { status: 'invalid', field: 'calendarId' };
      const times = createTimes(cmd, tz);
      const event = await createNativeEvent({ ...base, ...times, calendarCuid, ...(cmd.alert !== undefined ? { alert: cmd.alert } : {}), ...(cmd.birthday ? { birthday: true } : {}) });
      await clearCaches(user, [], [null], event.calendarId);
      trackActivityAsync(user.id, 'voice_event_created', { calendar_id: calendarIdForLog(placed ?? `native:${calendarCuid}`), source: 'app' });
      return { status: 'ok', key: itemKeyOf(event.id, rrule ? event.startsAt : undefined) };
    }

    // A reminder takes the bot's path (resolve.ts): its creator's main calendar, forUserId
    // only for a partner who can be pinged, and a date-only one at the start of its day.
    // The bot's gate is the one the home's "+" hint mirrors.
    if (!(await getReminderSupport(user)).supported) return NOT_ALLOWED;
    // A reminder by zman: only a zman the writer's own set offers (the editor lists no other).
    if (cmd.zmanSpec && !offeredIn(cmd.zmanSpec, communityOfUser(user))) return { status: 'invalid', field: 'zmanSpec' };
    const startTime = cmd.allDay ? dayStart(cmd.start, tz) : wallToInstant(cmd.start, tz);
    const parsed: ParsedEvent = {
      title: cmd.title,
      startTime,
      endTime: startTime,
      allDay: cmd.allDay,
      confidence: 'high',
      kind: 'reminder',
      forPerson: cmd.forWho === 'me' ? 'self' : cmd.forWho,
    };
    const resolved = await resolveReminderForCreate(user, parsed, tz);
    if (!resolved.ok) throw new Error(`reminder not resolved: ${resolved.error}`);
    if (cmd.forWho !== 'me' && resolved.forUserId === null) return { status: 'invalid', field: 'forWho' };
    const calendarCuid = decodeCalendarId(resolved.calendarId);
    if (!calendarCuid) throw new Error('reminder resolved to a calendar that is not a native one');
    const reminder = await createNativeEvent({
      ...base,
      calendarCuid,
      startsAt: resolved.startTime,
      endsAt: resolved.endTime,
      allDay: resolved.allDay,
      kind: 'REMINDER',
      forUserId: resolved.forUserId,
      forBoth: resolved.forBoth,
      // The voice and text flow never sets it (resolve.ts leaves it off); only the editor's body does.
      eachMarksDone: cmd.eachMarksDone === true && resolved.forBoth,
      ...(cmd.zmanSpec ? { zmanSpec: cmd.zmanSpec } : {}),
    });
    await clearCaches(user, [], [resolved.forUserId], reminder.calendarId);
    trackActivityAsync(user.id, 'voice_event_created', { calendar_id: calendarIdForLog(resolved.calendarId), source: 'app' });
    trackActivityAsync(user.id, 'native_reminder_created', {
      for_partner: resolved.forUserId !== null,
      ...(resolved.forBoth ? { for_both: true } : {}),
      ...(cmd.eachMarksDone === true && resolved.forBoth ? { each_marks_done: true } : {}),
      ...(cmd.zmanSpec ? { by_zman: true } : {}),
      all_day: resolved.allDay,
      recurring: rrule !== null,
      source: 'app',
    });
    return { status: 'ok', key: itemKeyOf(reminder.id, rrule ? reminder.startsAt : undefined) };
  } catch (err) {
    const refused = refusalOf(err);
    if (refused) return refused;
    throw err;
  }
}

/**
 * The times an edit gives, in the wall form the editor speaks (3a's rules): what the body
 * leaves out stays, or follows. A moved start keeps the length, and a form change takes the
 * nearest sensible value. `occ` is the occurrence as it stands; all-day days are read in
 * `itemTz`, timed walls on the user's clock. The Google items share it (google-item.ts).
 * `minYear` is the earliest year the item may start in (year-limits.ts minYearFor, by the
 * repeat the item will have).
 *
 * An end that follows the start (a moved start keeps the length; a form change takes an hour) is
 * also given as an instant, `derivedEnd`: its wall time alone cannot say which of the two a repeated
 * hour's times it is, so the callers write the instant and the item keeps its exact length.
 */
export function resolveWallTimes(
  c: UpdateCommand['changes'],
  occ: { startsAt: Date; endsAt: Date; allDay: boolean },
  reminder: boolean,
  userTz: string,
  itemTz: string,
  minYear?: number
): { ok: true; start: string; end: string; allDay: boolean; timeChanged: boolean; derivedEnd?: Date } | { ok: false; field: 'start' | 'end' } {
  const was = wallFor(occ.startsAt, occ.endsAt, occ.allDay, userTz, itemTz);
  const wasEnd = reminder ? was.start : was.end;
  const allDay = c.allDay ?? occ.allDay;

  // The new times, in the form allDay says. What the body leaves out stays, or follows:
  // a moved start keeps the length, and a form change takes the nearest sensible value.
  let start: string;
  if (c.start !== undefined) {
    if (!isTime(c.start, allDay, minYear)) return { ok: false, field: 'start' };
    start = c.start;
  } else if (allDay === occ.allDay) {
    start = was.start;
  } else if (allDay) {
    start = dayOfWall(was.start);
  } else {
    return { ok: false, field: 'start' };
  }
  let end: string;
  let derivedEnd: Date | undefined;
  if (reminder) {
    end = start;
  } else if (c.end !== undefined) {
    if (!isTime(c.end, allDay, minYear)) return { ok: false, field: 'end' };
    end = c.end;
  } else if (allDay !== occ.allDay) {
    if (allDay) end = start;
    else {
      derivedEnd = new Date(wallToInstant(start, userTz).getTime() + HOUR_MS);
      end = instantToWall(derivedEnd, userTz);
    }
  } else if (start === was.start) {
    end = wasEnd;
  } else if (allDay) {
    end = addDaysToDate(start, daysBetween(was.start, was.end));
  } else {
    derivedEnd = new Date(wallToInstant(start, userTz).getTime() + (occ.endsAt.getTime() - occ.startsAt.getTime()));
    end = instantToWall(derivedEnd, userTz);
  }
  // The end must follow the start. Untouched times are already valid (stored instants), whatever their wall
  // strings read: on the repeated hour of a clock change an item from the first 01:30 to the second reads
  // "01:30" to "01:30". A timed pair is compared as the instants they resolve to (the stored one for a time
  // left alone), not as strings, for the same reason.
  const untouched = allDay === occ.allDay && start === was.start && end === wasEnd;
  if (!reminder && !untouched) {
    if (allDay) {
      if (!endFollows(start, end, true)) return { ok: false, field: 'end' };
    } else {
      const startAt = wallToInstantKeeping(start, userTz, occ.startsAt);
      const endAt = derivedEnd ?? wallToInstantKeeping(end, userTz, occ.endsAt);
      if (!(endAt.getTime() > startAt.getTime() && daysBetween(dayOfWall(start), dayOfWall(end)) <= MAX_SPAN_DAYS)) return { ok: false, field: 'end' };
    }
  }

  return { ok: true, start, end, allDay, timeChanged: allDay !== occ.allDay || start !== was.start || end !== wasEnd, ...(derivedEnd ? { derivedEnd } : {}) };
}

type Ok = Extract<LoadedItem, { status: 'ok' }>;

/** The scope the store is given: a one-off has only itself. */
const effectiveScope = (item: Ok, scope: UpdateCommand['scope']) => (item.series.rrule ? scope : 'single');

export async function updateItem(user: UserConfig, cmd: UpdateCommand, userTz: string): Promise<WriteResult> {
  // A calendar of the other kind is the cross-source move ("Google as a connection" §5).
  if (cmd.changes.calendarId !== undefined && cmd.changes.calendarId.startsWith('native:') !== (cmd.key.source === 'famcal')) {
    const { moveAcrossKinds } = await import('../calendar-move/move');
    return moveAcrossKinds(user, cmd, userTz);
  }
  if (cmd.key.source === 'google') {
    const { updateGoogleItem } = await import('./google-item');
    return updateGoogleItem(user, { ...cmd, key: cmd.key }, userTz);
  }
  const key = cmd.key;
  const item = await loadItem(user, key);
  if (item.status !== 'ok') return { status: item.status };
  if (!item.canEdit) return NOT_ALLOWED;
  const { series, occurrence: occ } = item;
  const reminder = series.kind === 'REMINDER';
  const itemTz = itemZone(series);
  // A reminder's time by zman (timeMode): 'zman' makes it date-only and brings the rule, 'time' takes the rule away.
  if (cmd.changes.timeMode !== undefined && !reminder) return { status: 'invalid', field: 'timeMode' };
  if (cmd.changes.zmanSpec && !offeredIn(cmd.changes.zmanSpec, communityOfUser(user))) return { status: 'invalid', field: 'zmanSpec' };
  const c = cmd.changes.timeMode === 'zman' ? { ...cmd.changes, allDay: true } : cmd.changes;
  // The repeat the item will have sets the earliest year it may start in: the one picked, else the stored one.
  // Classified once: the floor and "does the repeat change" both read it (an UNTIL or COUNT rule is walked to its last slot).
  const stored = classifyRule(series.rrule, series.startsAt, itemTz, series).choice;
  const choice = c.repeat ?? stored;
  const floor = minYearFor(choice);
  const times = resolveWallTimes(c, occ, reminder, userTz, itemTz, floor);
  if (!times.ok) return { status: 'invalid', field: times.field };
  const { start, end, allDay, timeChanged, derivedEnd } = times;
  // The rule by zman the save asks for (undefined: none asked, or the reminder has it already; null: take it away).
  const askedZman: ZmanSpecValue | null | undefined = c.timeMode === 'zman' ? c.zmanSpec : c.timeMode === 'time' ? null : undefined;
  let zmanChange = askedZman !== undefined && !sameZmanSpec(askedZman, readZmanSpec(series.zmanSpec)) ? askedZman : undefined;
  // One occurrence of a series given a time of its own is a fixed time (an override with allDay false): nothing series-level changes.
  if (zmanChange === null && series.rrule && effectiveScope(item, cmd.scope) === 'single' && !allDay) zmanChange = undefined;
  // A time the save leaves alone keeps its instant: on the repeated hour of a clock change one wall time is two instants.
  const startsAt = allDay ? dayStart(start, itemTz) : wallToInstantKeeping(start, userTz, occ.startsAt);
  // The start the new part of a repeat change has: the opened slot unless this save moves it (the store's newStarts).
  const tailStart = series.rrule && !timeChanged ? key.slot! : startsAt;
  // A spec that can't be built on that start (a "last Tuesday" off the month's last week, an end before the start) is 400 repeat.
  let repeatChanged = false;
  if (c.repeat !== undefined) {
    try {
      repeatChanged = repeatChanges(c.repeat, series, stored, tailStart, itemTz);
    } catch (err) {
      if (err instanceof NativeRuleError) return { status: 'invalid', field: 'repeat' };
      throw err;
    }
  }
  // A repeat change is checked against the start the item will have even when the start doesn't move
  // (a one-off from 1950 can't become a daily series, whatever the body says about the start).
  if (repeatChanged && !isDay(dayOfWall(times.start), floor)) return { status: 'invalid', field: 'start' };
  const text = {
    ...(c.title !== undefined && c.title !== occ.title ? { title: c.title } : {}),
    ...(c.location !== undefined && c.location !== (occ.location ?? '') ? { location: c.location } : {}),
    ...(c.description !== undefined && c.description !== (occ.description ?? '') ? { description: c.description } : {}),
  };

  // The series-level fields (3b spec §3.3), each only when it differs from what the item
  // has: a repeat other than the one the Repeat row shows, another calendar, another alert,
  // the other recipient (relative to the reminder's creator).
  const repeat = repeatChanged ? c.repeat : undefined;
  const calendarCuid = c.calendarId !== undefined ? decodeCalendarId(c.calendarId) : null;
  const moveTo = calendarCuid !== null && calendarCuid !== series.calendarId ? calendarCuid : undefined;
  const forWho = c.forWho !== undefined && c.forWho !== forWhoOf(series, item.ctx) ? c.forWho : undefined;
  if (forWho !== undefined && (!reminder || (forWho !== 'me' && !item.ctx.partner))) return { status: 'invalid', field: 'forWho' };
  const forUserId = forWho === undefined ? undefined : forWho === 'me' ? null : item.ctx.partner!.id;
  // Each marks their own Done: series-level, for a reminder only; the store refuses it (invalid eachMarksDone) unless the reminder is
  // for both of us after this save, and clears it when the reminder is moved away from both.
  if (c.eachMarksDone !== undefined && !reminder) return { status: 'invalid', field: 'eachMarksDone' };
  const eachMarksDone = c.eachMarksDone !== undefined && c.eachMarksDone !== series.eachMarksDone ? c.eachMarksDone : undefined;
  // An event's alert is series-level like its calendar (editor upgrades spec §2). A reminder has none.
  if (c.alert !== undefined && reminder) return { status: 'invalid', field: 'alert' };
  const alert = c.alert !== undefined && c.alert !== alertChoiceOf(series) ? c.alert : undefined;
  // The Birthday switch is series-level like the alert (birthday spec); a reminder has none. The store refuses it on a shape that can't be one.
  if (c.birthday !== undefined && reminder) return { status: 'invalid', field: 'birthday' };
  const birthday = c.birthday !== undefined && c.birthday !== series.birthday ? c.birthday : undefined;
  const seriesLevel = repeat !== undefined || moveTo !== undefined || alert !== undefined || forUserId !== undefined || eachMarksDone !== undefined || zmanChange !== undefined || birthday !== undefined;
  const sameKey = itemKeyOf(series.id, key.slot);
  if (!timeChanged && Object.keys(text).length === 0 && !seriesLevel) return { status: 'ok', key: sameKey };

  // A repeat change applies from the opened occurrence on; a calendar, alert or recipient change
  // needs a series scope, as an occurrence has none of its own.
  let scope = effectiveScope(item, cmd.scope);
  if (series.rrule && repeat !== undefined) scope = 'following';
  else if (series.rrule && seriesLevel && scope === 'single') return { status: 'invalid', field: 'scope' };
  const stop = repeat === 'none' && Boolean(series.rrule);

  const endsAt = reminder ? startsAt : allDay ? dayEnd(end, itemTz) : (derivedEnd ?? wallToInstantKeeping(end, userTz, occ.endsAt));
  // The rule the repeat change writes (one builder, ruleToWrite); null for a stop; undefined without a repeat change.
  let built: (BuiltRule & { endGiven: boolean }) | null | undefined;
  if (repeat !== undefined) {
    try {
      const cut = series.rrule ? { at: key.slot!, first: typeof repeat === 'object' && repeat.count !== undefined && (await isFirstOccurrence(series, key.slot!)) } : null;
      built = repeat === 'none' ? null : ruleToWrite(repeat, series, tailStart, itemTz, cut, weekStartOfUser(user, userTz));
    } catch (err) {
      if (err instanceof NativeRuleError) return { status: 'invalid', field: 'repeat' };
      throw err;
    }
  }
  const input: UpdateNativeEventInput = {
    seriesCuid: series.id,
    instanceStartsAt: series.rrule ? key.slot : undefined,
    scope,
    actingUserId: user.id,
    ...text,
    // The pair goes with the rule, null for a Gregorian choice (hebrew-repeats spec §2).
    ...(built !== undefined ? { rrule: built?.rrule ?? null, hebrewRule: built?.hebrewRule ?? null, ...(built?.endGiven ? { endGiven: true } : {}), ...(built ? { rebuilt: true } : {}) } : {}),
    ...(moveTo !== undefined ? { calendarId: moveTo } : {}),
    ...(alert !== undefined ? { alert } : {}),
    ...(birthday !== undefined ? { birthday } : {}),
    ...(forUserId !== undefined ? { forUserId, forBoth: forWho === 'both' } : {}),
    ...(eachMarksDone !== undefined ? { eachMarksDone } : {}),
    ...(zmanChange !== undefined ? { zmanSpec: zmanChange } : {}),
  };
  if (stop) {
    // The one-off is the opened occurrence as it stands with the form's edits on top: its
    // own times, never the series' (3b spec §3.1).
    Object.assign(input, {
      title: text.title ?? occ.title,
      location: text.location ?? occ.location ?? null,
      description: text.description ?? occ.description ?? null,
      startsAt,
      endsAt,
      allDay,
    });
  } else if (timeChanged) {
    if (scope === 'all' && series.rrule) {
      // The series moves as this occurrence did, which the store works out from the occurrence's
      // times (occurrenceTimes, as for the bot; seriesTimesFor): a yearly series by its years (a
      // date half a year or more away becomes its first date, editor upgrades spec §1), any other
      // by its days, to its new time of day. A rule with no BYDAY (what the editor writes) follows
      // its start, so the weekday moves with it; the store refuses a day move on one with fixed
      // days. Its own start is written only when it moves, which carries what was skipped or
      // renamed along; this occurrence is then where its slot went (one moved on its own comes
      // back to the rule's day).
      const moved = seriesTimesFor(series, { slot: key.slot!, start: occ.startsAt }, { startsAt, endsAt, allDay });
      // The moved start can leave the years its repeat allows (a daily series moved back past 2000, a yearly
      // one from 1 Jan 1900 to 31 Dec). Refused, not clamped.
      if (moved.startsAt.getTime() !== series.startsAt.getTime() && !isDay(localDate(moved.startsAt, itemTz), floor)) {
        return { status: 'invalid', field: 'start', reason: 'year' };
      }
      Object.assign(input, { occurrenceTimes: true, startsAt, endsAt });
    } else {
      input.startsAt = startsAt;
      input.endsAt = endsAt;
    }
    input.allDay = allDay;
  }

  try {
    const result = await updateNativeEvent(input);
    // Where the opened occurrence is now, as the store left it: a new part's, a one-off's
    // (no slot) or the same series' with its slot moved.
    const key = itemKeyOf(result.key.seriesId, result.key.slot ?? undefined);
    const { clearedPings, changedPings, reassignedPings } = result;
    if (clearedPings.length + changedPings.length + reassignedPings.length > 0) {
      // The pings still on screen say where the reminder went, that it changed, or who it is
      // for now (best-effort, as for the bot).
      const original = toUnifiedEvent(item.calendar, occ, series);
      const name = forUserId ? (item.ctx.partner?.name ?? '') : user.name;
      const both = forWho === 'both';
      // Who it is for now, so a ping read by one of them who keeps it says only that it changed.
      const staying = forWho === 'both' ? [user.id, item.ctx.partner!.id] : forUserId ? [item.ctx.partner!.id] : [user.id];
      await stripMovedPings(
        clearedPings,
        original,
        { title: text.title, startTime: startsAt, endTime: endsAt, allDay },
        user,
        changedPings.length + reassignedPings.length > 0 ? { changed: changedPings, reassigned: { pings: reassignedPings, name, both, staying } } : undefined
      );
    }
    await clearCaches(user, [item.calendar], [series.forUserId, ...(forUserId !== undefined ? [forUserId] : [])], moveTo);
    const changedFields = [
      ...(text.title !== undefined ? ['title'] : []),
      ...(text.location !== undefined ? ['location'] : []),
      ...(text.description !== undefined ? ['description'] : []),
      ...(timeChanged ? ['time'] : []),
      ...(repeat !== undefined ? ['repeat'] : []),
      ...(moveTo !== undefined ? ['calendar'] : []),
      ...(alert !== undefined ? ['alert'] : []),
      ...(birthday !== undefined ? ['birthday'] : []),
      ...(forUserId !== undefined ? ['recipient'] : []),
      ...(eachMarksDone !== undefined ? ['each_marks_done'] : []),
      ...(zmanChange !== undefined ? ['zman'] : []),
    ];
    trackActivityAsync(user.id, 'calendar_item_edited', { kind: reminder ? 'reminder' : 'event', scope, source: 'app', provider: 'famcal', changed_fields: changedFields });
    return { status: 'ok', key };
  } catch (err) {
    const refused = refusalOf(err);
    if (refused) return refused;
    throw err;
  }
}

export async function deleteItem(user: UserConfig, cmd: DeleteCommand): Promise<WriteResult> {
  if (cmd.key.source === 'google') {
    const { deleteGoogleItem } = await import('./google-item');
    return deleteGoogleItem(user, { ...cmd, key: cmd.key });
  }
  const key = cmd.key;
  const item = await loadItem(user, key);
  if (item.status !== 'ok') return { status: item.status };
  if (!item.canDelete) return NOT_ALLOWED;
  const scope = effectiveScope(item, cmd.scope);
  try {
    await deleteNativeEvent({
      seriesCuid: item.series.id,
      instanceStartsAt: item.series.rrule ? key.slot : undefined,
      scope,
      actingUserId: user.id,
    });
    await clearCaches(user, [item.calendar], [item.series.forUserId]);
    trackActivityAsync(user.id, 'calendar_item_deleted', { kind: item.series.kind === 'REMINDER' ? 'reminder' : 'event', scope, source: 'app', provider: 'famcal' });
    return { status: 'ok' };
  } catch (err) {
    const refused = refusalOf(err);
    if (refused) return refused;
    throw err;
  }
}
