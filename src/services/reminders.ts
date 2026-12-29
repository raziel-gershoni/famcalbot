/**
 * Event Reminders Service
 * Sends Telegram reminders for calendar events based on their reminder settings, or, for an
 * account with no chat, browser notifications (web push spec §3.5).
 * For kids' events, sends both start and end (pickup) reminders.
 */

import { redis } from '../utils/redis';
import { CalendarEvent, CalendarAssignment, UserConfig } from '../types';
import { fetchEventsInRange, getCalendarAssignmentsForUser, hasUsableCalendar } from './calendar-provider';
import { getBot } from './telegram';
import { getTelegramService } from './messaging/factory';
import { MessageFormat } from './messaging/types';
import { trackActivityAsync } from './analytics-service';
import { checkFeatureAccess, incrementUsage } from './subscription-service';
import { REDIS_KEYS } from '../config/redis-keys';
import { resolveUserTimezone } from '../lib/timezone';
import { isPaused } from './zmanim/pause';
import { getBotMessages } from '../lib/bot-messages';
import { captureError } from '../lib/error-capture';
import { nothingArrived, telegramErrorInfo } from '../lib/telegram-errors';
import { mapUrl, placeOf } from '../lib/map-links';
import { markUnreachableAfterSendFailure } from '../lib/user-reachability';
import { isAllDayEvent } from '../utils/event-formatter';
import { localDate, nextDate } from '../utils/day-events';
import { escapeHtml } from '../utils/html';
import { isFamcalId } from '../utils/calendar-helpers';
import { nextTopOfHourUtc } from '../utils/pass-gate';
import { liveGoogleChoices } from '../lib/google-state';
import { MAX_LEAD_MINUTES, defaultLeadOf, nearestReminderLead } from '../lib/calendar-view/alert-leads';
import { hasChat } from '../lib/has-chat';
import { appPageUrl } from '../lib/web-session';
import { normalizeLocale } from '../utils/locale';
import { sendWebPush } from './web-push/send';
import { googleOccurrenceKey, withKnownWords } from './calendar-read/same-event';
import { createHash } from 'node:crypto';
import { joinTitles } from '../lib/join-titles';
import { isolateAuto } from '../lib/bidi-isolate';


const REMINDER_TTL_SECONDS = 86400; // 24 hours
// MAX_LEAD_MINUTES (alert-leads.ts, one source with the editor's list) is the longest lead
// the bot sends. A ping for an event on a later calendar day than the ping says so
// ("tomorrow at 10:00", formatReminderMessage), so it never reads as starting now. A longer
// lead is skipped.

export type ReminderType = 'start' | 'pickup';

export interface DueReminder {
  event: CalendarEvent;
  type: ReminderType;
  reminderTime: Date;
  eventTime: Date;
  calendarAssignment?: CalendarAssignment;
  isAutoReminder: boolean;  // true if using user's default, false if event has its own reminder
  sentKeyDate: string;  // reminderTime's date in the user's timezone; checked and marked under the same key
  /** The other copies' event ids, when one Google event sits on several chosen calendars (oneAlertPerOccurrence): checked and marked with the event's own. */
  copyEventIds?: string[];
  /**
   * The other copies' alert dates in the person's zone, where they differ from sentKeyDate (one copy's alert at 23:50, another's
   * at 00:05): the mark is checked and written under each, so the copy after midnight finds the one sent before it.
   */
  copyKeyDates?: string[];
  /** A start alert's other calendars holding the same event, by name, each once: the alert's calendar line names them after its own. */
  alsoOn?: string[];
}

/**
 * Get the reminder minutes for an event
 * Priority: the event's own alert (a FamCal event's, set in the editor) > the event's Google reminders > user default > 0 (at event time)
 * Returns both the minutes and whether it's an auto-reminder (using default); null when the
 * event is set to no alert at all.
 */
function getReminderMinutes(event: CalendarEvent, user: Pick<UserConfig, 'defaultReminderMinutes'>): { minutes: number; isAuto: boolean } | null {
  // A FamCal event with an alert of its own: its lead, or none (an empty list).
  if (event.alertLeads) {
    if (event.alertLeads.length === 0) return null;
    return { minutes: Math.min(...event.alertLeads), isAuto: false };
  }

  // Check event-specific reminders: the nearest of the popups (or, without one, the emails).
  // Taking the first one dropped the 30-minute popup of an event that also has "1 day before".
  const lead = nearestReminderLead(event.reminders?.overrides);
  if (lead !== null) return { minutes: lead, isAuto: false };

  // Fall back to user default
  return { minutes: defaultLeadOf(user), isAuto: true };
}

/**
 * Whether a reminder at `reminderTime` for `eventTime` (a start, or an end for a pickup)
 * is sent: up to MAX_LEAD_MINUTES ahead. A longer lead is skipped: it would fall on a day
 * the ping's "tomorrow" can't name.
 */
function isSendable(reminderTime: Date, eventTime: Date): boolean {
  return eventTime.getTime() - reminderTime.getTime() <= MAX_LEAD_MINUTES * 60 * 1000;
}

/**
 * Generate a unique key for a reminder to track if it's been sent
 */
function getReminderKey(userId: number, eventId: string, type: ReminderType, date: string): string {
  return REDIS_KEYS.reminder(userId, eventId, type, date);
}

/** A child as a pickup names them: the kids calendar's name, trimmed and in any case (two calendars named for one child are one). */
function childKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

/**
 * The id a pickup's sent mark is kept under: the event's id and the child, as a short hash of the child's name (no name in a
 * key). One event on two children's calendars is two pickups, each at its own calendar's lead, and the first one's mark must
 * not stop the other's.
 */
export function pickupMarkId(eventId: string, childName: string): string {
  return `${eventId}~${createHash('sha256').update(childKey(childName)).digest('hex').slice(0, 8)}`;
}

/** The ids an alert's sent mark is checked and written under: its event's and its other copies' (a pickup's with the child). */
function markIdsOf(reminder: Pick<DueReminder, 'event' | 'type' | 'calendarAssignment' | 'copyEventIds'>): string[] {
  const ids = [reminder.event.eventId, ...(reminder.copyEventIds ?? [])].filter((id): id is string => !!id);
  if (reminder.type !== 'pickup') return ids;
  const child = reminder.calendarAssignment?.name || reminder.event.calendarName;
  return ids.map(id => pickupMarkId(id, child));
}

/** The dates an alert's sent mark is checked and written under: its own alert's and its other copies' (copyKeyDates). */
function markDatesOf(reminder: Pick<DueReminder, 'sentKeyDate' | 'copyKeyDates'>): string[] {
  return [reminder.sentKeyDate, ...(reminder.copyKeyDates ?? [])];
}

/**
 * Check if a reminder has already been sent, under any of `ids` on any of `dates` (one EXISTS for all of them)
 */
async function isReminderSent(userId: number, ids: string[], type: ReminderType, dates: string[]): Promise<boolean> {
  if (ids.length === 0) return false;
  try {
    const exists = await redis.exists(...ids.flatMap(id => dates.map(date => getReminderKey(userId, id, type, date))));
    return exists > 0;
  } catch (error) {
    console.error('[Reminders] Error checking reminder status:', error);
    captureError(error, 'reminders-check-status', { userId, eventId: ids[0] }, 'warning');
    return false; // On error, allow sending (better to duplicate than miss)
  }
}

/**
 * Mark a reminder as sent
 */
async function markReminderSent(userId: number, eventId: string, type: ReminderType, date: string): Promise<void> {
  const key = getReminderKey(userId, eventId, type, date);
  try {
    await redis.set(key, '1', { ex: REMINDER_TTL_SECONDS });
  } catch (error) {
    console.error('[Reminders] Error marking reminder as sent:', error);
    captureError(error, 'reminders-mark-sent', { userId, eventId }, 'warning');
  }
}

/**
 * Check if an event belongs to a kids calendar
 */
function isKidsEvent(event: CalendarEvent, assignments?: CalendarAssignment[]): boolean {
  if (!assignments) return false;
  const assignment = assignments.find(a => a.calendarId === event.calendarId);
  return assignment?.labels.includes('kids') ?? false;
}

/**
 * Get calendar assignment for an event
 */
function getCalendarAssignment(event: CalendarEvent, assignments?: CalendarAssignment[]): CalendarAssignment | undefined {
  if (!assignments) return undefined;
  return assignments.find(a => a.calendarId === event.calendarId);
}

/** An alert an event gives: at its start, or at its end (a pickup), `reminderTime` being when it goes out. */
interface AlertCandidate {
  type: ReminderType;
  reminderTime: Date;
  eventTime: Date;
  isAuto: boolean;
}

/**
 * Every alert an event gives, whenever it is due: the one rule for the alerts due in a pass's
 * window and for when the next FamCal alert is (the event alerts gate). None for an event with no
 * id, a built-in calendar reminder (it pings through its own pass, src/services/native-reminders;
 * an alert here would ping it again, a pickup one on a kids calendar too, and for both partners),
 * an all-day event (no start or pickup time: its date alone would become an alert at midnight
 * UTC, 3 AM in Israel), or one set to no alert. Otherwise the start at the event's lead, and, on
 * a kids calendar with pickup reminders on, the end at the same lead; a lead past
 * MAX_LEAD_MINUTES is skipped (isSendable).
 */
function alertCandidates(event: CalendarEvent, user: UserConfig, assignments: CalendarAssignment[]): AlertCandidate[] {
  if (!event.eventId) return [];
  if (event.eventType === 'reminder') return [];
  if (isAllDayEvent(event)) return [];
  const lead = getReminderMinutes(event, user);
  // An event set to no alert pings neither at its start nor at its pickup.
  if (!lead) return [];
  const leadMs = lead.minutes * 60 * 1000;
  const candidates: AlertCandidate[] = [];
  const startTime = new Date(event.start);
  const startReminderTime = new Date(startTime.getTime() - leadMs);
  if (isSendable(startReminderTime, startTime)) {
    candidates.push({ type: 'start', reminderTime: startReminderTime, eventTime: startTime, isAuto: lead.isAuto });
  }
  // The pickup: only for kids' events, when pickup reminders are enabled
  if (isKidsEvent(event, assignments) && user.pickupRemindersEnabled !== false) {
    const endTime = new Date(event.end);
    const pickupReminderTime = new Date(endTime.getTime() - leadMs);
    if (isSendable(pickupReminderTime, endTime)) {
      candidates.push({ type: 'pickup', reminderTime: pickupReminderTime, eventTime: endTime, isAuto: lead.isAuto });
    }
  }
  return candidates;
}

/** One copy's alert, before the copies of one event are folded. */
interface DueCopy {
  event: CalendarEvent;
  candidate: AlertCandidate;
}

/** The alert one event's copies give: the kept copy's, the other copies' ids, alert times and calendars, and how many copies there were. */
interface FoldedAlert extends DueCopy {
  copyEventIds: string[];
  copyTimes: Date[];
  alsoOn: string[];
  copies: number;
}

/**
 * One alert per Google occurrence, however many of the person's chosen calendars hold it (owner 2026-11-29: an
 * invitation on both partners' calendars, both chosen, pinged twice). The copies are known by googleOccurrenceKey, the
 * calendar screen's identity (the iCalUID, the occurrence's original start, the start and the end), so two different
 * events with the same title and time stay two. A start alert is one, from the copy on the person's own calendar (one
 * not labelled spouse, as the calendar screen's `mine`), else the first read; a pickup is one per child, as it names the
 * child: the kids calendars' names, trimmed and in any case, as Ask FamCal's people lines join a child's calendars. A
 * FamCal event and a Google one with no id stand alone. Folded before the window is applied, so the kept copy's own lead
 * decides when (each copy holds its calendar's own popups). The kept alert carries the other copies' ids
 * (copyEventIds), checked and marked with its own, so a later pass that reads one copy only (a calendar that failed)
 * finds it sent, the other copies' alert times (copyTimes: their dates are marked too, for copies on two sides of
 * midnight), and how many copies it stands for. Its words come from another copy when Google hides the kept one's
 * (withKnownWords).
 */
function oneAlertPerOccurrence(copies: DueCopy[], assignments: CalendarAssignment[], now: Date): FoldedAlert[] {
  const nameOf = (copy: DueCopy) => getCalendarAssignment(copy.event, assignments)?.name || copy.event.calendarName;
  const keyOf = (copy: DueCopy): string | null => {
    if (isFamcalId(copy.event.calendarId)) return null;
    const occurrence = googleOccurrenceKey(copy.event);
    if (occurrence === null) return null;
    if (copy.candidate.type === 'start') return JSON.stringify([occurrence, 'start']);
    return JSON.stringify([occurrence, 'pickup', childKey(nameOf(copy))]);
  };
  const groups = new Map<string, DueCopy[]>();
  for (const copy of copies) {
    const key = keyOf(copy);
    if (key === null) continue;
    const group = groups.get(key);
    if (group) group.push(copy);
    else groups.set(key, [copy]);
  }
  const own = (copy: DueCopy) => !(getCalendarAssignment(copy.event, assignments)?.labels ?? []).includes('spouse');
  const ahead = (copy: DueCopy) => copy.candidate.reminderTime >= now;
  const earliest = (list: DueCopy[]) => list.reduce<DueCopy | undefined>((best, copy) => (!best || copy.candidate.reminderTime < best.candidate.reminderTime ? copy : best), undefined);
  const out: FoldedAlert[] = [];
  const placed = new Set<string>();
  for (const copy of copies) {
    const key = keyOf(copy);
    const group = key === null ? undefined : groups.get(key);
    if (!group || group.length === 1) {
      out.push({ ...copy, copyEventIds: [], copyTimes: [], alsoOn: [], copies: 1 });
      continue;
    }
    if (placed.has(key as string)) continue;
    placed.add(key as string);
    // The person's own copy while its alert is still ahead; once it has passed (an invitation that came late), the copy
    // whose alert is the earliest still ahead; else the own copy, whose time has passed: nothing to send.
    const kept = group.find(c => own(c) && ahead(c)) ?? earliest(group.filter(ahead)) ?? group.find(own) ?? group[0];
    const ids = new Set(group.map(c => c.event.eventId).filter((id): id is string => !!id));
    ids.delete(kept.event.eventId!);
    // Every other calendar it is on, by name, each once (a start alert's line names them)
    const names = new Set([childKey(nameOf(kept))]);
    const alsoOn = group.map(nameOf).filter(name => !names.has(childKey(name)) && !!names.add(childKey(name)));
    const copyTimes = group.filter(c => c !== kept).map(c => c.candidate.reminderTime);
    out.push({ ...kept, event: withKnownWords(kept.event, group.map(c => c.event)), copyEventIds: [...ids], copyTimes, alsoOn, copies: group.length });
  }
  return out;
}

/** What a pass finds for one user. */
export interface DueAlerts {
  /** The alerts due in the window and not sent yet. */
  due: DueReminder[];
  /** The earliest FamCal alert at or after the window's end, when FamCal was read; null for none. */
  nextFamcalAt: Date | null;
  /** A FamCal read failed (the calendars, or the FamCal half of the fetch): the event alerts gate stays open. */
  famcalFailed: boolean;
  /** FamCal was read for this user and nothing failed: the database answered (settleFamcalFailures). */
  famcalRead: boolean;
}

const noAlerts = (famcalRead = false): DueAlerts => ({ due: [], nextFamcalAt: null, famcalFailed: false, famcalRead });

/**
 * Calculate due reminders for a user within a time window
 * @param user - User configuration
 * @param windowMinutes - Time window in minutes (e.g., 5 for 5-minute cron interval)
 * @param options.famcal - Whether this pass reads FamCal (the event alerts gate is open). When
 *   false, only the Google choices are read, from the cached user (no database), and a user with
 *   none fetches nothing. Defaults to true: read everything.
 * @param options.tick - The pass's own minute, the window's start for everyone in it: read anew for each person, a slow
 *   send would slide the window past the alerts due on the tick, and onto the next pass's. Defaults to this minute.
 */
export async function getDueReminders(
  user: UserConfig,
  windowMinutes: number = 5,
  timezone?: string,
  options: { famcal?: boolean; tick?: Date } = {}
): Promise<DueAlerts> {
  const famcal = options.famcal ?? true;
  // The Google choices (pure, from the cached user), never a FamCal id: all a closed gate reads,
  // and what is left when the calendars can't be read.
  const googleOnly = () => liveGoogleChoices(user).filter(a => !isFamcalId(a.calendarId));
  let assignments: CalendarAssignment[];
  let calendarsFailed = false;
  if (famcal) {
    try {
      // One read of the user's calendars: the FamCal ones they see and the Google choices. With
      // none at all, hasUsableCalendar makes the FamCal main (lazily), and the list is read again.
      assignments = await getCalendarAssignmentsForUser(user);
      if (assignments.length === 0) {
        if (!(await hasUsableCalendar(user))) return noAlerts(true);
        assignments = await getCalendarAssignmentsForUser(user);
      }
    } catch (error) {
      // The database did not answer (an outage, a failed wake): the FamCal half is failed, and
      // the Google alerts still go out, as the split fetch keeps them through a FamCal failure.
      console.error(`[Reminders] user ${user.id}: the calendars could not be read; Google alerts only this run:`, error);
      captureError(error, 'reminders-calendars-read', { user_id: user.id }, 'warning');
      calendarsFailed = true;
      assignments = googleOnly();
    }
  } else {
    // The gate is closed: the Google choices only.
    assignments = googleOnly();
  }
  const calendarIds = assignments.map(a => a.calendarId);
  if (calendarIds.length === 0) {
    return { ...noAlerts(famcal && !calendarsFailed), famcalFailed: calendarsFailed };
  }
  const famcalAsked = calendarIds.some(isFamcalId);

  // Truncate to minute boundary to avoid millisecond edge cases
  // e.g., now = 12:35:06 → 12:35:00, so window is [12:35:00, 12:40:00)
  // On the epoch, not through local fields: setSeconds(0, 0) reads the server's own clock, which in the
  // repeated hour of a clock change takes the first occurrence and sends "now" an hour back.
  const now = options.tick ?? new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const windowEnd = new Date(now.getTime() + windowMinutes * 60 * 1000);
  const dueReminders: DueReminder[] = [];

  // Fetch the events a reminder in this window can belong to: those starting or ending
  // up to MAX_LEAD_MINUTES after it. Fetching "today" dropped every reminder whose event
  // lay past the user's midnight (23:55 for a 00:10 start). Both providers return what
  // overlaps the range; it opens a minute early because an event ending exactly at its
  // opening is left out, and a pickup at 0 minutes falls on that end. When FamCal is read,
  // the range reaches further, by as much as the next whole UTC hour is away: every alert
  // due before the gate's ceiling (and a window after it) is then seen, so nextFamcalAt is
  // the earliest one.
  const reach = famcalAsked ? nextTopOfHourUtc(now).getTime() - now.getTime() : 0;
  const tz = timezone ?? (await resolveUserTimezone(user));
  // Split by calendar id (spec §4 Providers): a failed half is logged and reported by the
  // fetch itself, and the other half's alerts still go out (a Google outage keeps FamCal's).
  let events: CalendarEvent[];
  let famcalFailed = calendarsFailed;
  try {
    const fetched = await fetchEventsInRange(
      user,
      calendarIds,
      new Date(now.getTime() - 60 * 1000),
      new Date(windowEnd.getTime() + MAX_LEAD_MINUTES * 60 * 1000 + reach)
    );
    events = fetched.events;
    famcalFailed ||= fetched.failed.includes('famcal');
    if (fetched.failed.length > 0) console.warn(`[Reminders] user ${user.id}: no alerts this run from ${fetched.failed.join(', ')} (the fetch failed)`);
  } catch (error) {
    console.error(`[Reminders] Error fetching events for user ${user.id}:`, error);
    captureError(error, 'reminders-fetch-events', { user_id: user.id }, 'warning');
    return { due: [], nextFamcalAt: null, famcalFailed: calendarsFailed || famcalAsked, famcalRead: false };
  }

  let nextFamcalAt: Date | null = null;
  const hhmm = (d: Date) => d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz });
  // Every copy's alerts first, then one per event (oneAlertPerOccurrence), then the window and the sent marks: checked copy
  // by copy, the copies of one event on two chosen calendars were each not sent yet, and both went out.
  const copies: DueCopy[] = [];
  for (const event of events) {
    const candidates = alertCandidates(event, user, assignments);
    if (candidates.length === 0) continue;

    // Debug logging with actual times. The event by its id: a title is the person's own text and never logged.
    const reminderMinutes = (candidates[0].eventTime.getTime() - candidates[0].reminderTime.getTime()) / 60_000;
    console.log(`[Reminders] Event ${event.eventId}, start: ${hhmm(new Date(event.start))}, end: ${hhmm(new Date(event.end))}, window: [${hhmm(now)}-${hhmm(windowEnd)}), reminderMin: ${reminderMinutes}`);

    for (const candidate of candidates) {
      const { type, reminderTime, eventTime } = candidate;
      if (type === 'pickup') {
        console.log(`[Reminders] Pickup check ${event.eventId}, pickupAt: ${hhmm(eventTime)}, reminderTime: ${hhmm(reminderTime)}, inWindow: ${reminderTime >= now && reminderTime < windowEnd}`);
      }
      copies.push({ event, candidate });
    }
  }

  for (const { event, candidate, copyEventIds, copyTimes, alsoOn, copies: copyCount } of oneAlertPerOccurrence(copies, assignments, now)) {
    const { type, reminderTime, eventTime, isAuto } = candidate;
    if (reminderTime >= windowEnd) {
      // Not due yet: the earliest such FamCal alert is when the gate opens again.
      if (isFamcalId(event.calendarId) && (nextFamcalAt === null || reminderTime < nextFamcalAt)) nextFamcalAt = reminderTime;
      continue;
    }
    // Past alerts are the earlier passes' to send; one from the last window is looked at only to say it if none did
    const past = reminderTime < now;
    if (past && reminderTime.getTime() < now.getTime() - windowMinutes * 60 * 1000) continue;
    if (!past && copyCount > 1) console.log(`[Reminders] user ${user.id}: ${copyCount} copies of one event, one ${type} alert`);
    // Check if already sent, under any copy's id. The key's date is the reminder's own, not the
    // server's today: a run whose window overlaps the last one must find its mark even when the
    // server's date turned in between (20:00 in New York on a UTC server).
    const sentKeyDate = localDate(reminderTime, tz);
    // The other copies' alert dates too: a copy alerting at 23:50 marks the day before the one alerting at 00:05
    const copyKeyDates = [...new Set(copyTimes.map(time => localDate(time, tz)))].filter(date => date !== sentKeyDate);
    const reminder: DueReminder = {
      event,
      type,
      reminderTime,
      eventTime,
      calendarAssignment: getCalendarAssignment(event, assignments),
      isAutoReminder: isAuto,
      sentKeyDate,
      ...(copyEventIds.length > 0 ? { copyEventIds } : {}),
      ...(copyKeyDates.length > 0 ? { copyKeyDates } : {}),
      ...(type === 'start' && alsoOn.length > 0 ? { alsoOn } : {}),
    };
    if (await isReminderSent(user.id, markIdsOf(reminder), type, markDatesOf(reminder))) continue;
    if (past) console.log(`[Reminders] user ${user.id}: the ${type} alert of event ${event.eventId} was due at ${hhmm(reminderTime)}, already past and not marked sent; not sent now`);
    else dueReminders.push(reminder);
  }

  return { due: dueReminders, nextFamcalAt: famcal ? nextFamcalAt : null, famcalFailed, famcalRead: famcal && !famcalFailed };
}

/**
 * When the ping says the event is, as the clause after the clock: the same-day form on the
 * ping's own day (the wording these alerts always had); the tomorrow form when the
 * event is on the next calendar day, and the weekday and date when it is further. `pingAt` is
 * when the ping goes out, the days are the user's.
 */
async function eventWhen(
  type: ReminderType,
  eventTime: Date,
  pingAt: Date,
  timeStr: string,
  language: string,
  timezone: string
): Promise<string> {
  const pingDay = localDate(pingAt, timezone);
  const eventDay = localDate(eventTime, timezone);
  const lang = ['en', 'he', 'ru'].includes(language) ? language : 'en';
  const t = (await getBotMessages(lang)).eventAlertWhen as Record<string, string>;
  if (eventDay <= pingDay) return t[type === 'start' ? 'startsAt' : 'pickupAt'].replace('{time}', timeStr);

  if (eventDay === nextDate(pingDay)) return t[type === 'start' ? 'startsTomorrow' : 'pickupTomorrow'].replace('{time}', timeStr);
  const locale = lang === 'he' ? 'he-IL' : lang === 'ru' ? 'ru-RU' : 'en-GB';
  const day = eventTime.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: timezone });
  return t[type === 'start' ? 'startsOn' : 'pickupOn'].replace('{day}', day).replace('{time}', timeStr);
}

/**
 * The alert's time line (bot.eventAlertWhen, through eventWhen), in the user's timezone: the chat's message and the
 * notification read the same line.
 */
async function alertWhen(reminder: DueReminder, language: string, timezone?: string, pingAt: Date = new Date()): Promise<string> {
  const tz = timezone || 'UTC';
  const timeStr = reminder.eventTime.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: tz,
  });
  return eventWhen(reminder.type, reminder.eventTime, pingAt, timeStr, language, tz);
}

/**
 * Format reminder message based on type, language, and source (event vs auto)
 */
async function formatReminderMessage(
  reminder: DueReminder,
  language: string = 'en',
  timezone?: string,
  pingAt: Date = new Date()
): Promise<string> {
  const { event, type, isAutoReminder } = reminder;
  const when = await alertWhen(reminder, language, timezone, pingAt);
  // Titles and names are the user's own text inside HTML: a "<" or "&" in one made
  // Telegram refuse the whole message, and the alert was lost.
  const title = escapeHtml(event.summary);
  const location = event.location ? `\n📍 ${escapeHtml(event.location)}` : '';

  // Get calendar name for start reminders: every calendar the event is on (oneAlertPerOccurrence), its own first, each
  // isolated when there are several so a Hebrew name and a Latin one keep their places
  const ownName = reminder.calendarAssignment?.name || event.calendarName;
  const calendars = [ownName, ...(reminder.alsoOn ?? [])];
  const calendarName = calendars.length > 1 ? joinTitles(calendars.map(name => isolateAuto(escapeHtml(name)))) : escapeHtml(ownName);
  // Get child name from calendar name for kids events (pickup reminders)
  const childName = escapeHtml(ownName);

  const messages: Record<string, Record<ReminderType, { event: string; auto: string }>> = {
    en: {
      start: {
        event: `🔔 <b>Reminder: ${title}</b>\n📅 ${calendarName}\n⏰ ${when}${location}`,
        auto: `🤖 <b>Auto-Reminder: ${title}</b>\n📅 ${calendarName}\n⏰ ${when}${location}`,
      },
      pickup: {
        event: `🚗 <b>Pickup Reminder: ${childName}</b>\n⏰ ${when}${location}`,
        auto: `🤖🚗 <b>Auto-Pickup Reminder: ${childName}</b>\n⏰ ${when}${location}`,
      },
    },
    he: {
      start: {
        event: `🔔 <b>תזכורת: ${title}</b>\n📅 ${calendarName}\n⏰ ${when}${location}`,
        auto: `🤖 <b>תזכורת אוטומטית: ${title}</b>\n📅 ${calendarName}\n⏰ ${when}${location}`,
      },
      pickup: {
        event: `🚗 <b>תזכורת איסוף: ${childName}</b>\n⏰ ${when}${location}`,
        auto: `🤖🚗 <b>תזכורת איסוף אוטומטית: ${childName}</b>\n⏰ ${when}${location}`,
      },
    },
    ru: {
      start: {
        event: `🔔 <b>Напоминание: ${title}</b>\n📅 ${calendarName}\n⏰ ${when}${location}`,
        auto: `🤖 <b>Авто-напоминание: ${title}</b>\n📅 ${calendarName}\n⏰ ${when}${location}`,
      },
      pickup: {
        event: `🚗 <b>Напоминание: пора забирать — ${childName}</b>\n⏰ ${when}${location}`,
        auto: `🤖🚗 <b>Авто-напоминание: пора забирать — ${childName}</b>\n⏰ ${when}${location}`,
      },
    },
  };

  const lang = messages[language] ? language : 'en';
  return isAutoReminder ? messages[lang][type].auto : messages[lang][type].event;
}

/**
 * The alert's link buttons, Waze and Google Maps on the event's place (spec 2026-12-24-event-location-maps), named as the
 * app's map sheet names them. None with no place, and none beside a web link, which Telegram makes tappable in the text.
 */
async function mapButtons(location: string | undefined, language: string): Promise<{ inline_keyboard: { text: string; url: string }[][] } | undefined> {
  const place = placeOf(location);
  if (!place?.text || place.link) return undefined;
  const words = (await import(`../../messages/${normalizeLocale(language)}.json`)).default.calendarHome.place as Record<'waze' | 'google', string>;
  const { text } = place;
  return { inline_keyboard: [(['waze', 'google'] as const).map(app => ({ text: words[app], url: mapUrl(app, text) }))] };
}

/**
 * Sends the alert with its map buttons. If Telegram refuses the message because of them, it goes out without them: an
 * extra never costs the person the alert. Telegram's words quote the button's address, which holds the place, so the
 * report carries none of them.
 */
async function sendAlertMessage(user: UserConfig, telegramId: number, reminder: DueReminder, message: string): Promise<void> {
  const service = getTelegramService(getBot());
  const replyMarkup = await mapButtons(reminder.event.location, user.language);
  try {
    await service.sendMessage(telegramId, message, { format: MessageFormat.HTML, ...(replyMarkup ? { replyMarkup } : {}) });
  } catch (error) {
    const refusal = telegramErrorInfo(error);
    if (!replyMarkup || refusal?.kind !== 'refused' || !/button/i.test(refusal.description)) throw error;
    console.warn(`[Reminders] Telegram refused the map buttons of an alert to user ${user.id} (event ${reminder.event.eventId}); sent without them`);
    captureError(new Error('Telegram refused the map buttons of an alert'), 'alert-map-buttons', { user_id: user.id }, 'warning');
    await service.sendMessage(telegramId, message, { format: MessageFormat.HTML });
  }
}

/** What a delivered alert leaves, by chat or by notification: the sent mark under the key getDueReminders checks, the activity, and the plan's count. */
async function recordAlertSent(user: UserConfig, reminder: DueReminder, meta: { platform?: string } = {}): Promise<void> {
  // The event's own id and its other copies' (oneAlertPerOccurrence), a pickup's with its child, on each copy's alert date:
  // a pass that reads one copy only finds it sent
  for (const id of markIdsOf(reminder)) {
    for (const date of markDatesOf(reminder)) await markReminderSent(user.id, id, reminder.type, date);
  }
  trackActivityAsync(user.id, 'reminder_sent', {
    reminder_type: reminder.type,
    minutes_before: getReminderMinutes(reminder.event, user)?.minutes,
    ...meta,
  });
  incrementUsage(user.id, 'reminders').catch(err => {
    console.error('[Subscription] Failed to increment reminders:', err);
    captureError(err, 'reminders-increment-usage', { user_id: user.id }, 'warning');
  });
}

/**
 * An alert as a notification, for an account with no chat (the alert cache holds one only with a device on:
 * reminder-cache.ts alertChannelOf). The title is the event's, the text Telegram's time line with the place under it,
 * and it waits at the push service no longer than the moment it is about (`until`). Marked sent only when a device took
 * it, as the chat's alert is only once Telegram took it. No line here holds the title or the place.
 */
async function sendAlertByPush(user: UserConfig, reminder: DueReminder, timezone?: string): Promise<boolean> {
  try {
    const lang = normalizeLocale(user.language);
    const when = await alertWhen(reminder, lang, timezone);
    const result = await sendWebPush(user, {
      kind: 'alert',
      title: reminder.event.summary,
      body: reminder.event.location ? `${when}\n${reminder.event.location}` : when,
      url: appPageUrl(lang, 'dashboard', user.id),
      tag: `alert-${reminder.event.eventId ?? reminder.eventTime.getTime()}-${reminder.type}`,
      lang,
      until: reminder.eventTime,
    });
    if (result.sent === 0) {
      console.warn(`[Reminders] ${reminder.type} alert to user ${user.id} not delivered by push (0 of ${result.total} devices${result.retriable ? ', a passing failure' : ''})`);
      return false;
    }
    await recordAlertSent(user, reminder, { platform: 'push' });
    console.log(`[Reminders] Sent ${reminder.type} reminder to user ${user.id} by push`);
    return true;
  } catch (error) {
    console.error(`[Reminders] Error sending a push alert to user ${user.id}:`, error);
    captureError(error, 'reminders-send', { user_id: user.id });
    return false;
  }
}

/**
 * Send a reminder to a user: on Telegram, or with no chat as a notification. Never on WhatsApp, whatever platform the
 * person saved.
 */
export async function sendReminder(
  user: UserConfig,
  reminder: DueReminder,
  timezone?: string
): Promise<boolean> {
  // An account with no chat is in the alert cache only with a device on (reminder-cache.ts alertChannelOf): a notification.
  if (!hasChat(user)) return sendAlertByPush(user, reminder, timezone);
  if (!user.telegramId) {
    console.log(`[Reminders] No delivery channel for user ${user.id}`);
    return false;
  }
  const message = await formatReminderMessage(reminder, user.language, timezone);

  try {
    await sendAlertMessage(user, user.telegramId, reminder, message);

    // Mark as sent, under the key getDueReminders checked; the activity and the plan's count
    await recordAlertSent(user, reminder);

    console.log(`[Reminders] Sent ${reminder.type} reminder to user ${user.id} for event ${reminder.event.eventId}`);
    return true;
  } catch (error) {
    // A 403 means the chat will never take our messages again. Record it, so the hourly
    // sync leaves the user out, instead of failing here every five minutes.
    if (await markUnreachableAfterSendFailure(user, error)) return false;
    console.error(`[Reminders] Error sending reminder to user ${user.id}:`, error);
    captureError(error, 'reminders-send', { user_id: user.id });
    return false;
  }
}

/** What the pass did for one user: how many alerts went out, and what the event alerts gate needs (DueAlerts). */
export interface UserAlertsResult {
  sent: number;
  nextFamcalAt: Date | null;
  famcalFailed: boolean;
  famcalRead: boolean;
}

/**
 * Process reminders for a single user
 * @param user - User configuration
 * @param windowMinutes - Time window in minutes (should match cron interval)
 * @param options.famcal - Whether this pass reads FamCal (the event alerts gate is open)
 * @param options.tick - The pass's minute, the same for everyone in it (getDueReminders)
 */
export async function processUserReminders(user: UserConfig, windowMinutes: number, options: { famcal: boolean; tick: Date }): Promise<UserAlertsResult> {
  // Check subscription feature access for reminders (Pro feature)
  const reminderAccess = await checkFeatureAccess(user.id, 'reminders');
  if (!reminderAccess.allowed) {
    // If user had reminders enabled, send one-time downgrade notification
    if (user.remindersEnabled && user.telegramId) {
      const redisKey = REDIS_KEYS.reminderDowngradeNotified(user.id);
      try {
        const alreadyNotified = await redis.get(redisKey);
        // Shabbat and Yom Tov (the pause): the notice waits; it is not marked sent, so the next run after the window sends it.
        // Asked only for a notice still to send: the pause may fill the person's place (a database read), and a
        // pass for a user who was told already must read none.
        if (!alreadyNotified && !(await isPaused(user, new Date(), 'reminders downgrade notice'))) {
          const { sendReminderDowngradeNotification } = await import('./telegram');
          // Marked before the send (30 days): a mark that can't be written after it would send the notice every 5 minutes
          if ((await redis.set(redisKey, '1', { nx: true, ex: 30 * 24 * 60 * 60 })) === 'OK') {
            try {
              await sendReminderDowngradeNotification(user.telegramId, user.language || 'en');
            } catch (sendError) {
              // The mark goes back, so the next run tries again, only when nothing can have arrived: Telegram refused it,
              // the connection never got ready, or it failed before the send (no Bot API error). With the answer lost the
              // person may have it, and a mark given back would send it every 5 minutes.
              if (nothingArrived(sendError)) {
                try {
                  await redis.del(redisKey);
                } catch (error) {
                  captureError(error, 'reminders-downgrade-unmark', { user_id: user.id }, 'warning');
                }
              }
              throw sendError;
            }
            console.log(`[Reminders] Sent downgrade notification to user ${user.id}`);
          }
        }
      } catch (error) {
        console.error(`[Reminders] Failed to send downgrade notification for user ${user.id}:`, error);
        captureError(error, 'reminders-downgrade-notify', { user_id: user.id }, 'warning');
      }
    }
    // No alert of theirs goes out, so none is waited for. Access regained clears the cache, which
    // opens the gate (invalidateFeatureAccessCache), and the cached answer ends just before a :00.
    return { sent: 0, nextFamcalAt: null, famcalFailed: false, famcalRead: false };
  }

  const timezone = await resolveUserTimezone(user);
  const { due: dueReminders, nextFamcalAt, famcalFailed, famcalRead } = await getDueReminders(user, windowMinutes, timezone, options);
  let sentCount = 0;

  for (const reminder of dueReminders) {
    // Shabbat and Yom Tov (the pause): the alert is not sent, and not sent later either: the 5-minute run only
    // covers the alerts due in its own window, so a skipped one is gone. The pause is read at the instant the
    // alert would go out (this run), so a run that starts inside the window sends nothing, whatever it covers.
    if (await isPaused(user, new Date(), 'event alert')) continue;
    const success = await sendReminder(user, reminder, timezone);
    if (success) sentCount++;
  }

  return { sent: sentCount, nextFamcalAt, famcalFailed, famcalRead };
}
