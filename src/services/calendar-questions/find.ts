/**
 * What a question about one's own calendar asks for (spec docs/superpowers/specs/2026-12-17-calendar-questions-design.md
 * §6.5-6.6): the summary's calendars narrowed to the asked person (for a thing: all of them, the person's own matches
 * kept when there are any), read by the summaries' on-demand reader over the
 * window, the holidays the summary adds, a range within the day, the series rule, and the matcher for a thing. It writes
 * nothing and words nothing: text.ts does.
 */

import type { CalendarEvent, UserConfig } from '../../types';
import type { DayKey } from '../calendar-read/types';
import type { Locale } from '../../utils/locale';
import { addDaysToDate, daySpanOf, localDate, nextDate, startOfLocalDay } from '../../utils/day-events';
import { isAllDayEvent, isBirthdayEvent, isReminderEvent } from '../../utils/event-formatter';
import type { Holiday } from '../hebrew-holidays';
import { askedLines, peopleOn, readPeople, type Person } from '../ask-in-chat/people';
import { windowOf, type BusyDeps } from '../ask-in-chat/busy';
import { localSpan } from '../voice/event-lines';
import { collapseSeries, matchAll } from '../voice/match-all';
import { OPEN_DAYS_NO_THING, QUESTION_LIMITS, type AskedQuestion } from './types';

export type AnswerKind = 'event' | 'reminder' | 'birthday' | 'holiday';

export interface AnswerItem {
  /** The item's first day inside the window. */
  day: DayKey;
  /** HH:mm on the person's clock; null for an all-day item and for one that began on an earlier day. */
  startTime: string | null;
  /** Its end, HH:mm on the person's clock (on `lastDay` when it runs past `day`); null for an all-day item, a reminder and one with no length. */
  endTime: string | null;
  /** Where it is, as written on the event; null when nothing is. */
  place: string | null;
  title: string;
  /** Whose calendar it is on when it isn't the asker's own; null for the asker's and for a calendar that is no one's. */
  whose: Person | null;
  /**
   * The other people whose calendars the same Google event is on (the read gives each event once, DigestRead.oncePerEvent):
   * beside `whose`, or beside the asker when it is null. Absent when there are none.
   */
  alsoWhose?: Person[];
  kind: AnswerKind;
  /** A birthday's age, or a Hebrew anniversary's year count (the reader's `anniversary`). */
  age?: number;
  /** The last day of an item that runs past `day`. */
  lastDay?: DayKey;
  /** One occurrence of a repeating event or reminder. */
  repeats?: true;
  /**
   * Set only by the reader's calendar list (src/services/voice/calendar-list.ts): the real start of an item that began
   * before `day`, an open reminder's included, its time null for an all-day or date-only one.
   */
  startedOn?: { day: DayKey; time: string | null };
}

/** By day, the all-day items first, then by time; a stable sort keeps the read's order within a minute. */
export const byDayThenTime = (a: AnswerItem, b: AnswerItem): number =>
  a.day === b.day ? (a.startTime ?? '').localeCompare(b.startTime ?? '') : a.day < b.day ? -1 : 1;

export interface FoundAnswer {
  /** The days read: the asked ones, or the open window's. */
  from: DayKey;
  to: DayKey;
  items: AnswerItem[];
  /** Google could not be read in time, or at all: the answer holds the FamCal part only. */
  googleGap: boolean;
  /** A name was asked that no line answers: nothing was read. */
  unknownPerson: boolean;
  /** Candidates left out of the matcher past MATCH_CANDIDATES_MAX. */
  candidatesCut: number;
}

/** At most this many candidates go to the matcher: those nearest to now. */
export const MATCH_CANDIDATES_MAX = 1500;

/** The summaries' holidays of a range (summaryHolidays). */
export type HolidaysFn = (from: string, to: string, lang: string) => Record<string, Holiday[]>;
export type MatchFn = (description: string, candidates: CalendarEvent[], language: string, now: Date, tz: string) => Promise<number[]>;

export interface FindDeps extends BusyDeps {
  holidays?: HolidaysFn;
  match?: MatchFn;
  now?: Date;
}

/** The failures the digest reader throws when only Google failed and no FamCal item was read. */
const GOOGLE_FAILURES = new Set(['GOOGLE_FETCH_FAILED', 'GOOGLE_TOKEN_EXPIRED', 'GOOGLE_INSUFFICIENT_SCOPES']);

interface Plan {
  from: DayKey;
  to: DayKey;
  /** Keep only items still going at now (an open window ahead). */
  fromNow?: boolean;
  /** Keep only items that began before now (the last time). */
  beforeNow?: boolean;
  /** A range within each asked day. */
  ranges?: { start: number; end: number }[];
  /** The series rule of an open window. */
  collapse?: 'first' | 'last';
}

function planOf(question: AskedQuestion, today: DayKey, tz: string): Plan | null {
  const { window } = question;
  if (window.kind === 'days') {
    const from = window.days[0];
    const to = window.days[window.days.length - 1];
    return window.range.kind === 'day' ? { from, to } : { from, to, ranges: window.days.map(day => windowOf(window.range, day, tz)) };
  }
  if (window.kind !== 'open') return null;
  const back = question.direction === 'last';
  const span = question.what ? (back ? QUESTION_LIMITS.daysBack : QUESTION_LIMITS.daysAhead) : OPEN_DAYS_NO_THING - 1;
  return back
    ? { from: addDaysToDate(today, -span), to: today, beforeNow: true, collapse: 'last' }
    : { from: today, to: addDaysToDate(today, span), fromNow: true, collapse: 'first' };
}

/**
 * `event` as an item of a window that starts on `fromDay` on `tz`'s clock: one that began earlier is on `fromDay` with no
 * start time. The calendar questions' items and the reader's calendar list (src/services/voice/calendar-list.ts).
 */
export function answerItemOf(event: CalendarEvent, tz: string, fromDay: DayKey, whose: Person | null, holiday = false): AnswerItem {
  const span = localSpan(event, tz);
  const day = span.startDate < fromDay ? fromDay : span.startDate;
  const kind: AnswerKind = holiday ? 'holiday' : isReminderEvent(event) ? 'reminder' : isBirthdayEvent(event) ? 'birthday' : 'event';
  const instants = instantsOf(event, tz);
  const timed = !isAllDayEvent(event) && kind !== 'reminder' && instants.end > instants.start;
  return {
    day,
    startTime: isAllDayEvent(event) || span.startDate !== day ? null : span.startTime,
    endTime: timed ? span.endTime : null,
    place: event.location?.trim() || null,
    title: event.summary,
    whose: holiday ? null : whose,
    kind,
    ...(event.anniversary && event.anniversary >= 1 ? { age: event.anniversary } : {}),
    ...(span.lastDay > day ? { lastDay: span.lastDay } : {}),
    ...(event.recurringEventId && (kind === 'event' || kind === 'reminder') ? { repeats: true as const } : {}),
  };
}

/** An item's [start, end) instants: an all-day one from its first day's start to its (exclusive) end day's start. */
function instantsOf(event: CalendarEvent, tz: string): { start: number; end: number } {
  if (isAllDayEvent(event)) {
    const end = event.end && !event.end.includes('T') && event.end > event.start ? event.end : nextDate(event.start);
    return { start: startOfLocalDay(event.start, tz).getTime(), end: startOfLocalDay(end, tz).getTime() };
  }
  const start = Date.parse(event.start);
  const end = Date.parse(event.end || event.start);
  return { start, end: Number.isNaN(end) || end < start ? start : end };
}

/** Whether [start, end) touches [from, to); an item with no length touches it when it falls inside. */
const touches = (s: { start: number; end: number }, from: number, to: number) =>
  s.start === s.end ? s.start >= from && s.start < to : s.start < to && s.end > from;

/**
 * The items `question` asks for in `user`'s calendars, on `tz`'s clock, the people named in `locale`. Throws as the
 * digest reader does, except when only Google failed: then the answer is the rest, with `googleGap`. The matcher's
 * failure (MatchAllError) is thrown.
 */
export async function findAnswer(user: UserConfig, question: AskedQuestion, tz: string, locale: Locale, deps: FindDeps = {}): Promise<FoundAnswer> {
  const now = deps.now ?? new Date();
  const today = localDate(now, tz);
  const plan = planOf(question, today, tz);
  const empty = (from: DayKey, to: DayKey, more: Partial<FoundAnswer> = {}): FoundAnswer => ({
    from, to, items: [], googleGap: false, unknownPerson: false, candidatesCut: 0, ...more,
  });
  if (!plan) return empty(today, today);

  const reader = deps.reader ?? (await import('../calendar-read/digest'));
  const { assignments, people } = await readPeople(user, locale, deps);
  const asked = askedLines(question.who, people);
  // A thing asked about is looked for on every calendar: a name inside it ("Noa's birthday", "Dana's recital") is no
  // reason to read only that person's calendars, or to answer that nobody has that name. The asked people's own
  // matches are kept when there are any (below).
  if (!question.what && question.who?.kind === 'person' && asked.keys === null && asked.log === 'person-none') {
    return empty(plan.from, plan.to, { unknownPerson: true });
  }
  const picked = asked.keys ? people.filter(p => asked.keys!.has(p.key)) : null;
  const narrow = question.what ? null : picked;
  const ids = narrow ? [...new Set(narrow.flatMap(p => p.calendarIds))] : assignments.map(a => a.calendarId);

  const readStart = startOfLocalDay(plan.from, tz);
  const readEnd = new Date(startOfLocalDay(nextDate(plan.to), tz).getTime() - 1);
  let events: CalendarEvent[];
  let googleGap = false;
  try {
    const read = await reader.readLookaheadEvents(user, readStart, readEnd, tz, ids, { ...reader.DEFAULT_ON_DEMAND_READ, oncePerEvent: true });
    events = [...read];
    googleGap = Boolean(read.googleGap);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (!GOOGLE_FAILURES.has(message)) throw error;
    console.warn(`[ask-calendar] user ${user.id}: Google could not be read (${message}); answering without it`);
    events = [];
    googleGap = true;
  }

  // The holidays the summary adds (claude.ts: Jewish culture, summaryHolidays), never one person's.
  const holidays = new Set<CalendarEvent>();
  if (user.culture === 'jewish' && !narrow) {
    // Imported lazily: hebcal loads only where it is needed (the smokes inject `holidays`).
    const byDay = (deps.holidays ?? (await import('../hebrew-holidays')).summaryHolidays)(plan.from, plan.to, locale);
    for (const [day, list] of Object.entries(byDay)) {
      for (const holiday of list) {
        const item: CalendarEvent = { summary: holiday.title, start: day, end: nextDate(day), calendarName: '', calendarId: 'holiday' };
        holidays.add(item);
        events.push(item);
      }
    }
  }

  const nowMs = now.getTime();
  let kept = events.filter(event => {
    if (!event.start) return false;
    // What the summary shows: open reminders only (shapeDayReminders drops a done one)
    if (isReminderEvent(event) && event.reminder?.done) return false;
    const s = instantsOf(event, tz);
    if (Number.isNaN(s.start) || !touches(s, readStart.getTime(), readEnd.getTime() + 1)) return false;
    // Last night's tail that ends before the overnight cutoff is not on the first day, as in the summary (daySpanOf)
    if (s.start < readStart.getTime() && event.start.includes('T') && daySpanOf(event, plan.from, tz) === null) return false;
    if (plan.fromNow && !(s.start === s.end ? s.start >= nowMs : s.end > nowMs)) return false;
    if (plan.beforeNow && s.start >= nowMs) return false;
    if (plan.ranges && !plan.ranges.some(r => touches(s, r.start, r.end))) return false;
    return true;
  });
  if (plan.collapse) kept = collapseSeries(kept, plan.collapse);
  const startOf = (event: CalendarEvent) => instantsOf(event, tz).start;
  kept.sort((a, b) => startOf(a) - startOf(b));

  // Every calendar an event is on: a Google event on several is read once, with the others' ids
  const calendarsOf = (event: CalendarEvent) => [event.calendarId, ...(event.alsoOnCalendarIds ?? [])];
  // The people an item can be of: the asked ones once only their items are kept
  let scope: readonly Person[] = narrow ?? people;
  let candidatesCut = 0;
  if (question.what) {
    let candidates = kept;
    if (candidates.length > MATCH_CANDIDATES_MAX) {
      const nearest = new Set([...candidates].sort((a, b) => Math.abs(startOf(a) - nowMs) - Math.abs(startOf(b) - nowMs)).slice(0, MATCH_CANDIDATES_MAX));
      candidatesCut = candidates.length - MATCH_CANDIDATES_MAX;
      candidates = candidates.filter(c => nearest.has(c));
      console.warn(`[ask-calendar] user ${user.id}: ${candidates.length + candidatesCut} candidates, the ${MATCH_CANDIDATES_MAX} nearest to now go to the matcher`);
    }
    const match = deps.match ?? ((d, c, l, n, z) => matchAll(d, c, l, n, z));
    let matched = (await match(question.what, candidates, locale, now, tz)).map(i => candidates[i]).filter(Boolean);
    if (picked) {
      const theirs = new Set(picked.flatMap(p => p.calendarIds));
      const own = matched.filter(e => calendarsOf(e).some(id => theirs.has(id)));
      if (own.length > 0) {
        matched = own;
        scope = picked;
      }
    }
    if (question.direction === 'last') {
      const past = matched.filter(e => startOf(e) < nowMs);
      kept = past.length > 0 ? [past[past.length - 1]] : [];
    } else if (question.direction === 'next' && question.window.kind === 'open') {
      kept = matched.slice(0, 1);
    } else {
      kept = matched;
    }
  }

  const items = kept.map(event => {
    if (holidays.has(event)) return answerItemOf(event, tz, plan.from, null, true);
    const on = peopleOn(scope, calendarsOf(event));
    const others = on.filter(p => p.kind !== 'me');
    // On the asker's own calendar too: theirs, the others beside it
    const whose = others.length < on.length ? null : others.shift() ?? null;
    const item = answerItemOf(event, tz, plan.from, whose);
    return others.length > 0 ? { ...item, alsoWhose: others } : item;
  });
  items.sort(byDayThenTime);
  return { from: plan.from, to: plan.to, items, googleGap, unknownPerson: false, candidatesCut };
}
