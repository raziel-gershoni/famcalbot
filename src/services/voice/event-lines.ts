/**
 * How the event matcher reads an event (moved here from event-resolution.ts so the matcher's lines load without the
 * bot: the all-matches matcher, match-all.ts, and its smoke use them). Behaviour unchanged.
 */

import { formatInTimeZone } from 'date-fns-tz';
import type { CalendarEvent } from '../calendar';
import { addDaysToDate, localDate, nextDate } from '../../utils/day-events';
import { isAllDayEvent, isReminderEvent } from '../../utils/event-formatter';

/** "Thursday 2026-10-15": a yyyy-MM-dd day with its weekday. */
export function withWeekday(day: string): string {
  return `${formatInTimeZone(new Date(`${day}T12:00:00Z`), 'UTC', 'EEEE')} ${day}`;
}

/**
 * One candidate event as the matcher reads it, on the user's clock, its dates with their
 * weekdays for a hint like "Thursday". An all-day event keeps its own date: read as an
 * instant it is UTC midnight, the day before west of UTC. One that runs into a later day
 * says until when, so the matcher can tell tonight's sleepover from tomorrow's.
 */
export function describeEventForMatching(event: CalendarEvent, index: number, timezone: string): string {
  const span = localSpan(event, timezone);
  const allDay = isAllDayEvent(event);
  let when = allDay ? `on ${withWeekday(span.startDate)} (all day)` : `on ${withWeekday(span.startDate)} at ${span.startTime}`;
  if (span.lastDay !== span.startDate) {
    when += allDay ? ` until ${withWeekday(span.lastDay)}` : ` until ${withWeekday(span.endDate)} ${span.endTime}`;
  }
  return `${index + 1}. ${reminderTag(event)}"${event.summary}" ${when} (calendar: ${event.calendarId})`;
}

/** "[reminder] ", or "[reminder for Dana] " when it is the partner's, before a reminder's title. */
function reminderTag(event: CalendarEvent): string {
  if (!isReminderEvent(event)) return '';
  const owner = event.reminder && !event.reminder.ownerIsViewer ? event.reminder.ownerName : undefined;
  return owner ? `[reminder for ${owner}] ` : '[reminder] ';
}

/**
 * An event's first and last day (yyyy-MM-dd) and its start and end (HH:mm) on the user's
 * clock. An all-day event's days are its own date strings - Google's end date is
 * exclusive - read as 00:00 to 23:59, the shape the bot creates one in. Read as instants
 * they are UTC midnight, 03:00 in Israel and the evening before west of UTC. `lastDay` is
 * the last day it covers: a timed event ending at midnight does not reach the next one,
 * though its end (endDate, endTime) is there.
 */
export function localSpan(event: CalendarEvent, timezone: string) {
  if (isAllDayEvent(event)) {
    const end = event.end && !event.end.includes('T') && event.end > event.start ? event.end : nextDate(event.start);
    const lastDay = addDaysToDate(end, -1);
    return { startDate: event.start, startTime: '00:00', endDate: lastDay, endTime: '23:59', lastDay };
  }
  const start = new Date(event.start);
  const end = new Date(event.end || event.start);
  return {
    startDate: localDate(start, timezone),
    startTime: formatInTimeZone(start, timezone, 'HH:mm'),
    endDate: localDate(end, timezone),
    endTime: formatInTimeZone(end, timezone, 'HH:mm'),
    lastDay: localDate(end > start ? new Date(end.getTime() - 1) : end, timezone),
  };
}
