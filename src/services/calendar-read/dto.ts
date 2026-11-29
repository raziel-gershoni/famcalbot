// The calendar home's day buckets and DTOs (spec §4). Pure: no Prisma, no Redis and no
// clock of its own (`now` comes in), so the smokes run it without stubs.
//
// Day membership is daySpanOf's, the rule the summaries apply through
// shapeEventsForDay, so a day on the home and the same day's summary always list the
// same items. The DTO is built field by field from the ReadItem: nothing is spread, so
// event.calendarName and event.calendarId (the real name and id of a partner's private
// calendar behind a masked CalendarRef) never reach the JSON.

import type { DaySpan } from '../../types';
import { isBirthdayEvent } from '../../utils/event-formatter';
import { addDaysToDate, daySpanOf, localDate, nextDate } from '../../utils/day-events';
import { reminderDueAt, zmanDueAt, zmanRuleOf, type ZmanRule } from '../native-reminders/due';
import type { ZmanClock } from '../../lib/calendar-view/zman-spec';
import {
  compareItems,
  type CalendarDTO,
  type DayKey,
  type ItemCalendarDTO,
  type ItemDTO,
  type ItemReminderDTO,
} from '../../lib/calendar-view/types';
import type { CalendarRef, ReadItem } from './types';

export interface ItemDtoOptions {
  now: Date;
  /** The caller decides: a past-due undone reminder on today's bucket, or a carry-over. */
  open: boolean;
  /** Carry-overs only; null elsewhere. */
  openSince: DayKey | null;
  /** A reminder's due instant for the viewer (reminderDueAt); the sheet reads its state against it. */
  dueAt?: Date;
  /** A reminder by zman: its rule with the viewer's clock, for the zman time the row shows beside the rule. */
  zman?: ZmanRule;
}

function isDone(item: ReadItem): boolean {
  return (item.state?.doneAt ?? null) !== null || item.event.reminder?.done === true;
}

/** The item's calendar as the UI may show it. A calendar outside the legend never shows its id. */
function itemCalendar(ref: CalendarRef): ItemCalendarDTO {
  return {
    id: ref.inLegend ? ref.id : null,
    name: ref.name,
    color: ref.color,
    mine: ref.mine,
    ...(ref.ownerName ? { ownerName: ref.ownerName } : {}),
    inLegend: ref.inLegend,
  };
}

function reminderDto(item: ReadItem, opts: ItemDtoOptions): ItemReminderDTO {
  // A FamCal reminder always carries its info (toUnifiedEvent); without it, it reads
  // as the viewer's own, as the summaries do.
  const info = item.event.reminder;
  const doneAt = item.state?.doneAt ?? null;
  const snoozedUntil = item.state?.snoozedUntil ?? null;
  return {
    done: isDone(item),
    doneAt: doneAt ? doneAt.toISOString() : null,
    // A snooze that has run out is no longer one: the badge would show a past time.
    snoozedUntil: snoozedUntil && snoozedUntil > opts.now ? snoozedUntil.toISOString() : null,
    open: opts.open,
    openSince: opts.openSince,
    ...(opts.dueAt ? { dueAt: opts.dueAt.toISOString() } : {}),
    // A reminder by zman (a date-only occurrence of it): its rule, and its time at the viewer's place (null where there is none).
    ...(info?.zmanSpec && !item.event.start.includes('T')
      ? {
          zman: {
            spec: info.zmanSpec,
            at: opts.zman ? (zmanDueAt(item.event.start, opts.zman)?.toISOString() ?? null) : null,
            opinion: 'zman' in info.zmanSpec ? (opts.zman?.clock?.opinion(info.zmanSpec.zman) ?? null) : null,
          },
        }
      : {}),
    ownerIsViewer: info?.ownerIsViewer ?? true,
    creatorIsViewer: info?.creatorIsViewer ?? true,
    ...(info?.ownerName ? { ownerName: info.ownerName } : {}),
    ...(info?.creatorName ? { creatorName: info.creatorName } : {}),
    ...(info?.forBoth ? { forBoth: true } : {}),
    // Where each marks their own Done: the partner's status, for the sheet's line under the state.
    ...(info?.eachMarksDone ? { eachMarksDone: true, partnerDone: info.partnerDone === true, ...(info.partnerName ? { partnerName: info.partnerName } : {}) } : {}),
  };
}

/** Whether a FamCal rule repeats every single day: FREQ=DAILY with no interval, or INTERVAL=1. */
export function repeatsEveryDay(rrule: string | null): boolean {
  const rule = rrule?.replace(/^RRULE:/, '');
  if (!rule || !/(^|;)FREQ=DAILY(;|$)/.test(rule)) return false;
  const interval = /(?:^|;)INTERVAL=(\d+)(?:;|$)/.exec(rule);
  return !interval || Number(interval[1]) === 1;
}

/**
 * Whether the viewer may change the item, by what the read already holds, as the editor decides
 * (item-info.ts loadItem, google-item.ts): FamCal, a calendar the viewer may write or a reminder
 * they created; Google, a calendar they may write (its live role) and an event the home may change.
 */
function canEditItem(item: ReadItem): boolean {
  if (item.source === 'google') return item.calendar.canWrite === true && item.google?.editable === true;
  return item.calendar.canWrite === true || (item.kind === 'reminder' && item.event.reminder?.creatorIsViewer === true);
}

/** One item as one day lists it (span is that day's daySpanOf, null when inside the day), or as a carry-over. */
export function toItemDto(item: ReadItem, span: DaySpan | null, opts: ItemDtoOptions): ItemDTO {
  const { event } = item;
  const dto: ItemDTO = {
    key: item.key,
    source: item.source,
    readOnly: item.source === 'google',
    id: event.eventId ?? item.key,
    seriesId: item.seriesId,
    originalStart: item.originalStart,
    kind: item.kind,
    title: item.title,
    start: event.start,
    end: event.end,
    allDay: !event.start.includes('T'),
    tz: item.source === 'famcal' ? (event.timeZone ?? null) : null,
    recurring: item.recurring,
    repeatsDaily: item.kind === 'reminder' && /FREQ=DAILY/.test(item.rrule ?? ''),
    repeatsEveryDay: repeatsEveryDay(item.rrule),
    canEdit: canEditItem(item),
    span,
    calendar: itemCalendar(item.calendar),
    location: event.location || null,
    description: event.description || null,
  };
  if (item.kind === 'reminder') dto.reminder = reminderDto(item, opts);
  if (event.anniversary) dto.anniversary = event.anniversary;
  // A FamCal birthday (the Birthday switch): the provider made it one. Absent on every other FamCal item.
  if (item.source === 'famcal' && isBirthdayEvent(event)) dto.birthday = true;
  if (item.source === 'google') {
    dto.birthday = item.google?.birthday ?? false;
    dto.htmlLink = item.google?.htmlLink ?? null;
    // The same event on other chosen calendars (mergeSameGoogleEvents): their names only, each name once
    // (two calendars called "Family" would read "Family, Family").
    const names = new Set([item.calendar.name]);
    const alsoOn = (item.alsoOn ?? []).map((ref) => ref.name).filter((name) => !names.has(name) && names.add(name));
    if (alsoOn.length > 0) dto.alsoOn = alsoOn;
    // Someone outside the chosen calendars organized it: their Google name only, never the answer.
    if (item.event.invitation) dto.invitation = { from: item.event.invitation.from };
  }
  return dto;
}

/**
 * Whether a reminder listed on `day` shows as open: only on today, not done, and due
 * before now. A snoozed one is still open; past days are never open.
 */
export function isOpenOnDay(item: ReadItem, day: DayKey, today: DayKey, tz: string, now: Date, reminderTime?: string | null, zman?: ZmanRule): boolean {
  if (day !== today || item.kind !== 'reminder' || isDone(item)) return false;
  return reminderDueAt(item.event, tz, reminderTime, zman) < now;
}

/**
 * The days daySpanOf could accept for an event, [lo, hi), so it isn't asked about
 * every day of a 42-day window. All-day: its dates, with the end daySpanOf uses. Timed:
 * a day either side of its local start and end dates; daySpanOf still decides.
 */
function candidateDays(event: ReadItem['event'], tz: string): [DayKey, DayKey] {
  if (!event.start.includes('T')) {
    const end = event.end && !event.end.includes('T') && event.end > event.start ? event.end : nextDate(event.start);
    return [event.start, end];
  }
  const a = localDate(new Date(event.start), tz);
  const b = event.end ? localDate(new Date(event.end), tz) : a;
  return [addDaysToDate(a < b ? a : b, -1), addDaysToDate(a < b ? b : a, 2)];
}

function hasReadableStart(event: ReadItem['event']): boolean {
  if (!event.start) return false;
  if (!event.start.includes('T')) return /^\d{4}-\d{2}-\d{2}$/.test(event.start);
  return !Number.isNaN(Date.parse(event.start)) && (!event.end || !Number.isNaN(Date.parse(event.end)));
}

/**
 * Every day in [fromKey, toKey), empty ones included. Each item is listed on every day
 * daySpanOf puts it on, with that day's span, and each day is sorted with
 * compareItems. Reminders are marked open only on `today` (isOpenOnDay); done ones are
 * kept. An item without a readable start is dropped (readRange drops those already).
 */
export function toRangeDays(
  items: ReadItem[],
  fromKey: DayKey,
  toKey: DayKey,
  tz: string,
  now: Date,
  today: DayKey,
  reminderTime?: string | null,
  clock?: ZmanClock | null
): { date: DayKey; items: ItemDTO[] }[] {
  const days: { date: DayKey; items: ItemDTO[] }[] = [];
  const byDate = new Map<DayKey, ItemDTO[]>();
  for (let d = fromKey; d < toKey; d = nextDate(d)) {
    const list: ItemDTO[] = [];
    days.push({ date: d, items: list });
    byDate.set(d, list);
  }
  for (const item of items) {
    if (!hasReadableStart(item.event)) continue;
    // A reminder by zman is due at its zman time at the viewer's place, not at the reminder time.
    const zman = item.kind === 'reminder' ? zmanRuleOf(item.event.reminder?.zmanSpec, clock) : undefined;
    const [lo, hi] = candidateDays(item.event, tz);
    for (let d = lo < fromKey ? fromKey : lo; d < hi && d < toKey; d = nextDate(d)) {
      const span = daySpanOf(item.event, d, tz);
      if (span === null) continue;
      const list = byDate.get(d);
      if (!list) continue;
      list.push(toItemDto(item, span ?? null, { now, open: isOpenOnDay(item, d, today, tz, now, reminderTime, zman), openSince: null, ...(item.kind === 'reminder' ? { dueAt: reminderDueAt(item.event, tz, reminderTime, zman), ...(zman ? { zman } : {}) } : {}) }));
    }
  }
  for (const day of days) day.items.sort(compareItems);
  return days;
}

/**
 * A carry-over (an older open reminder) as the "Still open" card gets it: always open,
 * snoozed ones too, with openSince, the day it fell due, or for a repeating one the day its open run began (selectOpenReminders sets it;
 * worked out the same way when missing). No span: it isn't listed on a day. The
 * caller builds the ReadItem with the occurrence's instanceStartsAt as originalStart
 * and a CalendarRef masked by the legend rule.
 */
export function toCarryOverDto(item: ReadItem, tz: string, now: Date, reminderTime?: string | null, clock?: ZmanClock | null): ItemDTO {
  const zman = zmanRuleOf(item.event.reminder?.zmanSpec, clock);
  const dueAt = reminderDueAt(item.event, tz, reminderTime, zman);
  const openSince = item.event.reminder?.openSince ?? localDate(dueAt, tz);
  return toItemDto(item, null, { now, open: true, openSince, dueAt, ...(zman ? { zman } : {}) });
}

/**
 * A legend entry. Only legend refs come here (FamcalRead.calendars, GoogleRead.calendars);
 * a masked ref has no id and is never a legend entry, so it throws.
 */
export function toCalendarDto(ref: CalendarRef): CalendarDTO {
  if (ref.id === null) throw new Error('toCalendarDto: a masked calendar is not a legend entry');
  return {
    id: ref.id,
    source: ref.source,
    name: ref.name,
    color: ref.color,
    mine: ref.mine,
    ...(ref.ownerName ? { ownerName: ref.ownerName } : {}),
    ...(ref.unavailable ? { unavailable: true } : {}),
  };
}
