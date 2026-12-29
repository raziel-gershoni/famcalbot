// One Google event on several chosen calendars, once on the calendar screen (spec
// docs/superpowers/specs/2026-11-29-calendar-same-event-design.md) and in the answers to questions
// about the calendar. The range route calls it between readRange and toRangeDays, the questions' read
// in digest.ts (DigestRead.oncePerEvent). The summaries never do: they read every copy, to say whose
// an invitation is and whether both partners accepted it. The event alerts send one alert per
// occurrence by the same identity (googleOccurrenceKey, src/services/reminders.ts). Pure: no clock, no I/O.

import type { CalendarEvent } from '../../types';
import type { ReadItem } from './types';

/** What `event.summary` says when Google gives no title (google-map.ts, calendar.ts). */
export const NO_TITLE = 'No title';

/** A time as an instant (epoch ms) for a timed value, the date itself for an all-day one; unreadable text as it is. */
function timeKey(value: string | null): string {
  if (!value) return '';
  if (!value.includes('T')) return value;
  const t = Date.parse(value);
  return Number.isNaN(t) ? value : String(t);
}

/**
 * Google's identity of one occurrence on any calendar: its iCalUID (the event id when there is none, as
 * for an entry cached without it), the occurrence's original start, and its start and end. Null with
 * neither id. The calendar screen's merge and the event alerts both key by it.
 */
export function googleOccurrenceKey(occurrence: {
  iCalUID?: string | null;
  eventId?: string | null;
  originalStart?: string | null;
  start: string | null;
  end: string | null;
}): string | null {
  const uid = occurrence.iCalUID || occurrence.eventId;
  if (!uid) return null;
  return JSON.stringify([uid, timeKey(occurrence.originalStart ?? null), timeKey(occurrence.start), timeKey(occurrence.end)]);
}

/** A calendar screen item's googleOccurrenceKey; null for a FamCal item. */
function sameEventKey(item: ReadItem): string | null {
  if (item.source !== 'google') return null;
  return googleOccurrenceKey({ iCalUID: item.google?.iCalUID, eventId: item.event.eventId, originalStart: item.originalStart, start: item.event.start, end: item.event.end });
}

/**
 * The shown copy's event with its words. Google leaves the title, the place and the notes out of a copy on a calendar
 * shared as busy times only, and of a private event on a calendar the person may only read: they come from the first
 * copy that has a title. The event itself when it has one, or when no copy does. The event alerts use it too.
 */
export function withKnownWords<E extends CalendarEvent>(shown: E, copies: readonly CalendarEvent[]): E {
  if (shown.summary !== NO_TITLE) return shown;
  const full = copies.find((copy) => copy.summary !== NO_TITLE);
  if (!full) return shown;
  return { ...shown, summary: full.summary, location: shown.location ?? full.location, description: shown.description ?? full.description };
}

/**
 * Which copy is shown: the organizer's (on a chosen calendar), then the person's own calendar's (not
 * spouse-labelled), then the first in the reader's order. The rank never depends on the window asked for.
 */
function rank(item: ReadItem): number {
  if (item.google?.organizedHere) return 0;
  return item.calendar.mine ? 1 : 2;
}

/**
 * The items with every group of copies of one Google occurrence folded into one: the shown copy (rank),
 * at the first copy's place, with the other copies' calendars as `alsoOn` in the reader's order. Its
 * "Open in Google" link is the person's own copy's when the shown one sits on another calendar (the
 * partner's, as organizer): the person answers an invitation on their own copy. A shown copy whose words
 * Google hides gets them from another (withKnownWords). FamCal items and single copies come back as they
 * are (the same objects); the input is not changed.
 */
export function mergeSameGoogleEvents(items: readonly ReadItem[]): ReadItem[] {
  const groups = new Map<string, ReadItem[]>();
  for (const item of items) {
    const key = sameEventKey(item);
    if (key === null) continue;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }

  const out: ReadItem[] = [];
  const placed = new Set<string>();
  for (const item of items) {
    const key = sameEventKey(item);
    const group = key === null ? undefined : groups.get(key);
    if (!group || group.length === 1) {
      out.push(item);
      continue;
    }
    if (placed.has(key as string)) continue;
    placed.add(key as string);
    // Array#reduce keeps the first of equal ranks, so ties go to the reader's order.
    const shown = group.reduce((best, copy) => (rank(copy) < rank(best) ? copy : best));
    // Each other calendar once, never the shown copy's own.
    const seen = new Set([shown.calendar.id]);
    const alsoOn = group.filter((copy) => copy !== shown && !seen.has(copy.calendar.id) && seen.add(copy.calendar.id)).map((copy) => copy.calendar);
    const event = withKnownWords(shown.event, group.map((copy) => copy.event));
    const words = event === shown.event ? {} : { event, title: event.summary };
    if (alsoOn.length === 0) {
      out.push(event === shown.event ? shown : { ...shown, ...words });
      continue;
    }
    const own = shown.calendar.mine ? shown : group.find((copy) => copy.calendar.mine);
    const google = own && own !== shown && shown.google ? { ...shown.google, htmlLink: own.google?.htmlLink ?? shown.google.htmlLink } : shown.google;
    out.push({ ...shown, ...words, alsoOn, ...(google ? { google } : {}) });
  }
  return out;
}
