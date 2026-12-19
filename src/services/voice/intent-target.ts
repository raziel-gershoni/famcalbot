/**
 * The event an edit or a delete names: the one the bot last created for the person ("change it", kept per Telegram id
 * for 30 minutes), or the one its description matches. The one way to find it, for the bot's voice and text and the
 * calendar home's Fill from text (docs/superpowers/specs/2026-12-09-fill-from-text-design.md), so both find the same
 * event. Each caller words the errors its own way.
 */

import type { VoiceIntentResult } from '../event-parser';
import type { CalendarEvent } from '../calendar';
import type { UserConfig } from '../../types';
import { fetchEventsInRange } from '../calendar-provider';
import { findMatchingEvent, getLastCreatedEvent, isLastCreatedEvent, UNAVAILABLE } from './event-resolution';
import type { CalendarList } from './calendar-list';
import { isReminderEvent } from '../../utils/event-formatter';

/** Why no event was found: no last one, nothing in the range, several, none matched, or a calendar couldn't be read. */
export type IntentTargetError = 'no_last' | 'no_events_found' | 'multiple_matches' | 'not_found' | (typeof UNAVAILABLE)[keyof typeof UNAVAILABLE];

export type IntentTarget = { event: CalendarEvent; calendarId: string } | { error: IntentTargetError };

const UNAVAILABLE_ERRORS: readonly string[] = [UNAVAILABLE.google, UNAVAILABLE.famcal];

export interface IntentTargetDeps {
  search?: typeof findMatchingEvent;
}

/**
 * Find the event `intentResult` names, among `calendarIds` (the person's assignments). `request` is the person's own
 * words, which let a reminder named in them win a tie with an event. With the reader's calendar list (calendar-list.ts),
 * an item number in it gives its event directly (the same object the search would find, spec
 * docs/superpowers/specs/2026-12-19-calendar-aware-reader-design.md §2.3); any other number searches by the description.
 * A repeating reminder is one item in the list (its nearest time), so with a day named ("skip tomorrow's vitamins") the
 * search finds that day's occurrence instead.
 */
export async function findIntentTarget(
  user: UserConfig,
  intentResult: VoiceIntentResult,
  request: string,
  calendarIds: string[],
  list?: CalendarList | null,
  deps: IntentTargetDeps = {},
): Promise<IntentTarget> {
  const reference = intentResult.eventReference;
  if (reference?.type === 'last_created') {
    // Kept per Telegram id: an account with no Telegram has no last one.
    const last = user.telegramId != null ? await getLastCreatedEvent(user.telegramId) : undefined;
    if (!last) return { error: 'no_last' };
    const { events, failed } = await fetchEventsInRange(user, [last.calendarId], new Date(last.startTime.getTime() - 60000), new Date(last.endTime.getTime() + 60000));
    const event = events.find((e) => isLastCreatedEvent(e, last));
    if (event) return { event, calendarId: last.calendarId };
    // Its calendar couldn't be read: say so, not "couldn't find"
    if (failed.length > 0) return { error: failed.includes('google') ? UNAVAILABLE.google : UNAVAILABLE.famcal };
    return { error: 'not_found' };
  }
  if (reference?.type === 'by_description') {
    const item = reference.item;
    if (list) {
      const listed = item !== undefined && Number.isInteger(item) && item >= 1 && item <= list.events.length ? list.events[item - 1] : null;
      const seriesOnADay = !!listed && isReminderEvent(listed) && !!listed.recurringEventId && !!(reference.timeHint || reference.originalDate);
      const why = item === undefined ? '' : !listed ? ' (item out of the list)' : seriesOnADay ? ' (a repeating reminder on a named day)' : '';
      console.log(`[voice-target] user ${user.id}: target=${listed && !seriesOnADay ? 'item' : 'search'}${why}`);
      if (listed && !seriesOnADay) return { event: listed, calendarId: listed.calendarId };
    }
    const match = await (deps.search ?? findMatchingEvent)(user, calendarIds, reference, user.language || 'en', undefined, { request, openReminders: true });
    if (!('error' in match)) return { event: match.event, calendarId: match.calendarId };
    if (match.error === 'no_events_found' || match.error === 'multiple_matches' || UNAVAILABLE_ERRORS.includes(match.error)) return { error: match.error as IntentTargetError };
    return { error: 'not_found' };
  }
  return { error: 'not_found' };
}
