/**
 * Fill from text (docs/superpowers/specs/2026-12-09-fill-from-text-design.md): what the bot's readers found, in the
 * editor's wall form. A new item (ParsedEvent) becomes a FillDraft; a change the bot worked out (UpdateEventData, by
 * convertEditRequestToUpdates) becomes a FillPatch of the fields it changed. Pure: no database, no model.
 */

import type { ParsedEvent, RecurrencePattern } from '../event-parser';
import type { CalendarEvent, UpdateEventData } from '../calendar';
import { REPEAT_COUNT_MAX, REPEAT_INTERVAL_MAX, WEEKDAY_CODES, type RepeatSpec, type WeekdayCode } from '../../lib/calendar-view/editor-types';
import type { FillDraft, FillPatch } from '../../lib/calendar-view/fill-types';
import { instantToWall } from '../calendar-write/walltime';
import { localDate } from '../../utils/day-events';
import { isAllDayEvent, isReminderEvent } from '../../utils/event-formatter';
import { describeEdit } from '../voice/event-resolution';

const HOUR_MS = 60 * 60 * 1000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ORDINAL_DAY = /^(-?\d)(MO|TU|WE|TH|FR|SA|SU)$/;

const isWeekdayCode = (code: unknown): code is WeekdayCode => typeof code === 'string' && (WEEKDAY_CODES as readonly string[]).includes(code);

/** A whole number in [min, max], or `fallback` for anything else. */
function within(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? Math.round(value) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** The weekday code, its ordinal in the month (1..5) and whether it is in the month's last week, of a yyyy-MM-dd. */
function placeInMonth(day: string): { code: WeekdayCode; ordinal: number; last: boolean } {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { code: WEEKDAY_CODES[(date.getUTCDay() + 6) % 7], ordinal: Math.ceil(d / 7), last: d + 7 > daysInMonth };
}

/**
 * The model's repeat as the Repeat sheet says it, anchored on `startDay`. A monthly "second Tuesday" (BYDAY=2TU) or
 * "last Friday" (-1FR) is the sheet's weekday or last choice when the start is that day, else the day of the month;
 * a Hebrew yearly one is 'hebrew'. The interval and the count are held to the sheet's limits; a bad end is dropped.
 */
export function repeatSpecOf(recurrence: RecurrencePattern | undefined, startDay: string): RepeatSpec | null {
  if (!recurrence?.frequency) return null;
  const interval = within(recurrence.interval, 1, REPEAT_INTERVAL_MAX, 1);
  const ends =
    typeof recurrence.until === 'string' && DAY.test(recurrence.until)
      ? { until: recurrence.until }
      : recurrence.count != null
        ? { count: within(recurrence.count, 1, REPEAT_COUNT_MAX, 1) }
        : {};
  if (recurrence.calendar === 'hebrew' && recurrence.frequency === 'yearly') return { freq: 'hebrew', interval, ...ends };
  switch (recurrence.frequency) {
    case 'daily':
      return { freq: 'daily', interval, ...ends };
    case 'weekly': {
      const byDay = (recurrence.daysOfWeek ?? []).filter(isWeekdayCode);
      return { freq: 'weekly', interval, ...(byDay.length > 0 ? { byDay } : {}), ...ends };
    }
    case 'monthly': {
      const at = placeInMonth(startDay);
      const named = (recurrence.daysOfWeek ?? []).map((d) => ORDINAL_DAY.exec(d)).find((m) => m && m[2] === at.code);
      const n = named ? Number(named[1]) : null;
      const monthly = n === -1 && at.last ? 'last' : n !== null && n === at.ordinal ? 'weekday' : 'day';
      return { freq: 'monthly', interval, monthly, ...ends };
    }
    case 'yearly':
      return { freq: 'yearly', interval, ...ends };
    default:
      return null;
  }
}

/** A day's wall form: the day an instant falls on in `tz`. */
const dayOf = (instant: Date, tz: string) => localDate(instant, tz);

/**
 * A new item the reader found, in the editor's wall form on the person's clock (`tz`). An all-day event's end is its
 * last day (the parser ends it at 23:59 of it); a timed event that doesn't end after its start lasts an hour; a
 * reminder's end is its start, and one by zman is date-only.
 */
export function draftOf(event: ParsedEvent, tz: string): FillDraft {
  const reminder = event.kind === 'reminder';
  const choices = reminder && event.zmanChoices && event.zmanChoices.length > 0 ? event.zmanChoices : null;
  const byZman = reminder && (!!event.zmanSpec || choices !== null);
  const allDay = event.allDay || byZman;
  let start: string;
  let end: string;
  if (choices) {
    // Each opinion has its own next day; the first one's until the person picks.
    start = end = choices[0].day;
  } else if (allDay) {
    start = dayOf(event.startTime, tz);
    end = reminder ? start : dayOf(new Date(Math.max(event.startTime.getTime(), event.endTime.getTime() - 1)), tz);
  } else {
    start = instantToWall(event.startTime, tz);
    const endsAt = event.endTime.getTime() > event.startTime.getTime() ? event.endTime : new Date(event.startTime.getTime() + HOUR_MS);
    end = reminder ? start : instantToWall(endsAt, tz);
  }
  return {
    kind: reminder ? 'reminder' : 'event',
    title: event.title.trim(),
    location: reminder ? '' : (event.location ?? '').trim(),
    notes: reminder ? '' : (event.description ?? '').trim(),
    allDay,
    start,
    end,
    repeat: repeatSpecOf(event.recurrence, start.slice(0, 10)),
    calendarId: reminder ? null : (event.calendarId ?? null),
    ...(byZman && event.zmanSpec ? { zmanSpec: event.zmanSpec } : {}),
    ...(choices
      ? {
          zmanToChoose: {
            offsetMin: choices[0].spec.offsetMin,
            days: Object.fromEntries(choices.flatMap((c) => ('zman' in c.spec ? [[c.spec.zman, c.day]] : []))),
          },
        }
      : {}),
  };
}

/**
 * The change the bot worked out for `target` (convertEditRequestToUpdates), as the editor's fields: the title and the
 * place when they changed, and, when the times did, all day and the start and end in the wall form (an all-day item's
 * days as the bot's edit card reads them, a timed one's on the person's clock). A reminder has no end.
 */
export function editPatch(target: CalendarEvent, updates: UpdateEventData, tz: string): FillPatch {
  const patch: FillPatch = {};
  if (updates.title) patch.title = updates.title;
  if (updates.location) patch.location = updates.location;
  if (!updates.startTime && !updates.endTime && updates.allDay === undefined) return patch;
  const reminder = isReminderEvent(target);
  const allDay = updates.allDay ?? isAllDayEvent(target);
  patch.allDay = allDay;
  if (allDay) {
    const { after } = describeEdit(target, updates, tz);
    patch.start = after.firstDay;
    if (!reminder) patch.end = after.lastDay;
    return patch;
  }
  // Timed after the change: a timed item's instants, or the ones the change gave an all-day item made timed.
  patch.start = instantToWall(updates.startTime ?? new Date(target.start), tz);
  if (!reminder) patch.end = instantToWall(updates.endTime ?? new Date(target.end), tz);
  return patch;
}
