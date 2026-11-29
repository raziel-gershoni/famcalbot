// The calendar home's wire format (spec §4): what GET /api/calendar/range answers and
// what the client keeps in its store. Client-safe: its one import is a type from another
// client-safe file (zman-spec.ts), so the home's bundle never pulls in server code. The server
// builds these in src/services/calendar-read/dto.ts.

import type { ZmanOpinion, ZmanSpecValue } from './zman-spec';

/** A calendar day, 'yyyy-MM-dd', in the viewer's timezone. */
export type DayKey = string;

/** Where an item comes from. */
export type SourceName = 'famcal' | 'google';

/** The first day of the week: 0 = Sunday … 6 = Saturday (as Date#getUTCDay). */
export type WeekStart = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/**
 * How an item sits on a day it is listed on when it crosses the day's edges (as
 * daySpanOf decides); null when it is wholly inside the day.
 */
export type ItemSpan = 'endsLater' | 'continues' | 'spansDay';

export type GoogleStatusReason = 'token' | 'scopes' | 'calendars_gone' | 'transient' | 'timeout' | 'config' | 'unknown';

export interface RangeResponse {
  tz: string;
  today: DayKey;
  weekStart: WeekStart;
  hebrewDates: boolean;
  from: DayKey;
  to: DayKey;
  sources: {
    famcal?: { status: 'ok' | 'pending' | 'error' };
    google?: {
      status: 'ok' | 'pending' | 'reconnect' | 'error';
      reason?: GoogleStatusReason;
      partial?: { failed: number; truncated: number };
      stale?: boolean;
    };
  };
  partner: { name: string } | null;
  /** The legend for the requested sources. */
  calendars: CalendarDTO[];
  /** Every day in [from, to), empty ones included, each sorted with compareItems. */
  days: { date: DayKey; items: ItemDTO[] }[];
  /** Newest first. */
  carryOvers?: ItemDTO[];
}

export interface CalendarDTO {
  id: string;
  source: SourceName;
  name: string;
  color: string | null;
  mine: boolean;
  ownerName?: string;
  unavailable?: boolean;
}

export interface ItemCalendarDTO {
  /** null when masked (a partner's private calendar). */
  id: string | null;
  name: string;
  color: string | null;
  mine: boolean;
  ownerName?: string;
  inLegend: boolean;
}

export interface ItemReminderDTO {
  done: boolean;
  doneAt: string | null;
  /** Set only while the snooze is still running. */
  snoozedUntil: string | null;
  /** Today's past-due undone reminders, and every carry-over. */
  open: boolean;
  /** 'yyyy-MM-dd'; carry-overs only. */
  openSince: string | null;
  /** When it is due for the viewer: an instant (a date-only one is at the viewer's reminder time on its date, or at its zman time at the viewer's place). */
  dueAt?: string;
  /**
   * A reminder by zman (a date-only occurrence of it): its rule, and its time on that date at the viewer's place as an
   * instant, null where there is none (the sun does not make it that day, or no place can be had). The row words the
   * rule (with the opinion the viewer's set names its zman with) and shows the time beside it.
   */
  zman?: { spec: ZmanSpecValue; at: string | null; opinion: ZmanOpinion | null };
  ownerIsViewer: boolean;
  creatorIsViewer: boolean;
  ownerName?: string;
  creatorName?: string;
  /** A reminder for both partners (the viewer and their partner): the sheet and row say so. */
  forBoth?: boolean;
  /**
   * Each partner marks their own Done: `done` and `doneAt` are then the viewer's, and the sheet adds the
   * partner's status under the state. Present only while the viewer still has a partner on the reminder.
   */
  eachMarksDone?: true;
  partnerDone?: boolean;
  partnerName?: string;
}

export interface ItemDTO {
  key: string;
  source: SourceName;
  readOnly: boolean;
  id: string;
  seriesId: string | null;
  originalStart: string | null;
  kind: 'event' | 'reminder';
  title: string | null;
  /**
   * Timed: an instant (FamCal UTC ISO, Google RFC 3339 with the user's offset).
   * All-day: 'yyyy-MM-dd', with an exclusive end.
   */
  start: string;
  end: string;
  allDay: boolean;
  /** The event's own timezone (FamCal only). */
  tz: string | null;
  recurring: boolean;
  repeatsDaily: boolean;
  /**
   * The series repeats every single day (FREQ=DAILY, interval 1), of any kind of item. Unlike
   * `repeatsDaily` (a reminder's, which the Month leaves out of its cells), it only says that a day
   * move would double a day, so the item is not lifted (editor upgrades spec §4, ruling D).
   */
  repeatsEveryDay: boolean;
  /**
   * The viewer may change this item, as the editor decides (calendar access, the reminder's creator,
   * a Google calendar's role and an event the home may change); `readOnly` only says it is Google's.
   * The server still checks every write, and the item's edit info is the final word on a drop.
   */
  canEdit: boolean;
  span: ItemSpan | null;
  calendar: ItemCalendarDTO;
  location: string | null;
  /** Plain text. */
  description: string | null;
  reminder?: ItemReminderDTO;
  /** A Hebrew yearly series: the Hebrew years since the original date (>= 1); absent on the first occurrence and elsewhere. */
  anniversary?: number;
  /** A birthday: Google's own birthday events, and a FamCal event with the Birthday switch (absent on other FamCal items). */
  birthday?: boolean;
  /** Google only. */
  htmlLink?: string | null;
  /**
   * Google only: the other chosen calendars the same event is on, by name, in the calendars' order. The
   * screen lists the event once (mergeSameGoogleEvents); the row's chip and the sheet name them all.
   */
  alsoOn?: string[];
  /** Google only: someone outside the chosen calendars organized it. Their Google name, or null when Google gave none. */
  invitation?: { from: string | null };
}

/** An instant to sort by; an all-day 'yyyy-MM-dd' reads as UTC midnight, which keeps date order. */
function sortInstant(value: string, fallback: number): number {
  const t = Date.parse(value);
  return Number.isNaN(t) ? fallback : t;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A reminder by zman is a date-only item with a time of its own that day; the row shows it, so it sorts as timed, at that time. */
function zmanAt(item: ItemDTO): string | null {
  return item.allDay ? item.reminder?.zman?.at ?? null : null;
}

/**
 * The order of a day's items, the same on the server and the client: all-day first,
 * then start instant, then end, FamCal before Google, then title. The key breaks the
 * last ties, so the order is total and two sorts of the same items always agree.
 * Strings compare by code unit, never by locale. A reminder by zman counts as timed, at
 * its zman time.
 */
export function compareItems(a: ItemDTO, b: ItemDTO): number {
  const aAt = zmanAt(a);
  const bAt = zmanAt(b);
  const aAllDay = a.allDay && !aAt;
  const bAllDay = b.allDay && !bAt;
  if (aAllDay !== bAllDay) return aAllDay ? -1 : 1;
  const aStart = sortInstant(aAt ?? a.start, 0);
  const bStart = sortInstant(bAt ?? b.start, 0);
  if (aStart !== bStart) return aStart - bStart;
  const aEnd = sortInstant(aAt ?? a.end, aStart);
  const bEnd = sortInstant(bAt ?? b.end, bStart);
  if (aEnd !== bEnd) return aEnd - bEnd;
  if (a.source !== b.source) return a.source === 'famcal' ? -1 : 1;
  const byTitle = compareStrings(a.title ?? '', b.title ?? '');
  if (byTitle !== 0) return byTitle;
  return compareStrings(a.key, b.key);
}

/** What kind of holiday it is, highest priority first (the server ranks a day's holidays by it). */
export type HolidayKind = 'chag' | 'fast' | 'erev' | 'cholHamoed' | 'minor' | 'modern' | 'roshChodesh' | 'parasha' | 'specialShabbat';

/**
 * A Hebrew holiday of a day, as GET /api/calendar/holidays answers (src/services/hebrew-holidays.ts
 * builds it; this is the client's copy, so the home never imports the server module). `title` is
 * the full name, `brief` the short one for the Month's cells, `chag` a yom tov.
 */
export interface Holiday {
  title: string;
  brief: string;
  chag: boolean;
  kind: HolidayKind;
}
