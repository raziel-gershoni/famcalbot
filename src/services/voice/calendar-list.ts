/**
 * The reader's calendar list (spec docs/superpowers/specs/2026-12-19-calendar-aware-reader-design.md §2.1): the
 * person's items from today 00:00 on their clock through the next CALENDAR_LIST_DAYS days, and their open reminders,
 * numbered nearest first, for the extraction reader to name the item a change or a delete is about
 * (`eventReference.item`, read only by findIntentTarget). The items are the edit matcher's own candidates
 * (`candidateEvents`), so a number gives the object the description search would find; each line is a calendar
 * question's item (`answerItemOf`, `itemForModel`). No log line or Sentry field holds the list.
 */

import type { CalendarAssignment, CalendarEvent, UserConfig } from '../../types';
import { peopleOf, type Person } from '../ask-in-chat/people';
import { answerItemOf } from '../calendar-questions/find';
import { itemForModel } from '../calendar-questions/reply';
import { addDaysToDate, localDate, startOfLocalDay } from '../../utils/day-events';
import { normalizeLocale } from '../../utils/locale';
import { captureError } from '../../lib/error-capture';
import { withWeekday } from './event-lines';

/** The days the list covers, today included. */
export const CALENDAR_LIST_DAYS = 14;
/** At most this many items, nearest first; a day the cap would cut is left out whole. */
export const CALENDAR_LIST_MAX = 150;

export interface CalendarList {
  /** Item N is events[N - 1]. */
  events: CalendarEvent[];
  /** "1. Sunday 2026-12-20 | 08:00-14:00 | Kindergarten | whose: Noa", one per event. */
  lines: string[];
  /** Today on the person's clock, the list's first day (yyyy-MM-dd). */
  firstDay: string;
  /** The last day the list holds whole (yyyy-MM-dd). */
  lastDay: string;
  /** The cap left items out: the list ends at lastDay. */
  cut: boolean;
}

type Range = { startDate: Date; endDate: Date };

export interface CalendarListDeps {
  candidates?: (user: UserConfig, calendarIds: string[], range: Range, now: Date, tz: string, open: CalendarEvent[]) => Promise<{ events: CalendarEvent[]; failed: string[] }>;
  open?: (user: UserConfig, now: Date, tz: string) => Promise<CalendarEvent[]>;
  people?: (user: UserConfig) => Promise<Person[]>;
}

/** Whose an item is, in the prompt's words: the person's name, or their kind. */
export const whoseWordForModel = (p: Person): string => p.name ?? ({ me: 'me', partner: 'partner', kid: 'kids', family: 'family' } as const)[p.kind];

/** The people on the person's calendars, as the calendar questions name them. */
async function peopleOfUser(user: UserConfig): Promise<Person[]> {
  const { getCalendarsWithOwners } = await import('../calendar-provider');
  const { getActivePartnerSummary } = await import('../native-reminders/ownership');
  const [owners, partner] = await Promise.all([getCalendarsWithOwners(user), getActivePartnerSummary(user.id, user.pairingId ?? null)]);
  const assignments: readonly CalendarAssignment[] = owners.assignments;
  return peopleOf({ assignments, partnerOwned: owners.partnerOwned, me: user, partner, locale: normalizeLocale(user.language) });
}

/**
 * The list for `user`'s calendars `calendarIds` at `now` on `tz`'s clock, or null when a calendar could not be read or
 * the read failed (the reader then goes without it, as before). Never throws.
 */
export async function readCalendarList(user: UserConfig, calendarIds: string[], now: Date, tz: string, deps: CalendarListDeps = {}): Promise<CalendarList | null> {
  const tag = `[voice-list] user ${user.id}:`;
  try {
    const today = localDate(now, tz);
    const range = { startDate: startOfLocalDay(today, tz), endDate: startOfLocalDay(addDaysToDate(today, CALENDAR_LIST_DAYS), tz) };
    // Imported lazily: the matcher's module loads the bot (the smokes inject these)
    const resolution = deps.candidates && deps.open ? null : await import('./event-resolution');
    const candidates = deps.candidates ?? resolution!.candidateEvents;
    const openOf = deps.open ?? resolution!.openReminderCandidates;
    const [open, people] = await Promise.all([openOf(user, now, tz), (deps.people ?? peopleOfUser)(user)]);
    const { events, failed } = await candidates(user, calendarIds, range, now, tz, open);
    if (failed.length > 0) {
      console.warn(`${tag} a calendar could not be read (${failed.join(',')}); the reader goes without the list`);
      return null;
    }

    const whoseOf = (calendarId: string): Person | null => {
      const person = people.find(p => p.calendarIds.includes(calendarId));
      return person && person.kind !== 'me' ? person : null;
    };
    const pairs = events
      .filter(event => event.start)
      .map(event => ({ event, item: answerItemOf(event, tz, today, whoseOf(event.calendarId)) }));
    // By day, the all-day items first, then by time; a stable sort keeps the read's order within a minute
    pairs.sort((a, b) => (a.item.day === b.item.day ? (a.item.startTime ?? '').localeCompare(b.item.startTime ?? '') : a.item.day < b.item.day ? -1 : 1));

    let kept = pairs;
    const cut = pairs.length > CALENDAR_LIST_MAX;
    if (cut) {
      const partDay = pairs[CALENDAR_LIST_MAX].item.day;
      kept = pairs.slice(0, CALENDAR_LIST_MAX).filter(p => p.item.day < partDay);
      // One day with more than the cap: its first items, the day named as the end
      if (kept.length === 0) kept = pairs.slice(0, CALENDAR_LIST_MAX);
    }
    const lastDay = cut ? kept[kept.length - 1].item.day : addDaysToDate(today, CALENDAR_LIST_DAYS - 1);
    console.log(`${tag} the calendar list has ${kept.length} items${cut ? ` (cut at ${CALENDAR_LIST_MAX}, up to ${lastDay})` : ''}`);
    return {
      events: kept.map(p => p.event),
      lines: kept.map((p, i) => itemForModel(p.item, i + 1, whoseWordForModel)),
      firstDay: today,
      lastDay,
      cut,
    };
  } catch (error) {
    console.warn(`${tag} the calendar list could not be read; the reader goes without it`);
    captureError(error, 'voice-list', { user_id: user.id }, 'warning');
    return null;
  }
}

/** The list as the reader's prompt holds it: between its markers, then the days it covers (to the cut day when the cap cut it). */
export function calendarListBlock(list: CalendarList): string {
  const covers = `The list covers ${withWeekday(list.firstDay)} to ${withWeekday(list.lastDay)}${list.cut ? '; later items are not listed' : ''}.`;
  return `BEGIN ITEMS\n${list.lines.length > 0 ? list.lines.join('\n') : '(no items)'}\nEND ITEMS\n${covers}`;
}
