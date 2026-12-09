// The calendar home's editing API, as the client and the routes share it (home editing
// spec §3). Type-only and client-safe: it imports only types.
//
// Times are wall times, never instants: 'YYYY-MM-DDTHH:mm' for a timed item and
// 'YYYY-MM-DD' for an all-day one, read on the user's clock (EditorInfoResponse.tz). An
// all-day item's end is its last day, inclusive. A reminder has one time: its end is its
// start, and a date-only reminder is an all-day one.

import type { AlertChoice } from './alert-leads';
import type { TimeMode, ZmanSpecValue, ZmanimInfo } from './zman-spec';

export const TITLE_MAX = 200;
export const LOCATION_MAX = 200;
export const NOTES_MAX = 2000;

export type ItemKind = 'event' | 'reminder';
/** Which occurrences a change or a delete applies to. A one-off item has only 'single'. */
export type EditScope = 'single' | 'following' | 'all';
/**
 * How a new item repeats; the rule is built on the server, anchored on the start. 'hebrew'
 * (every year on the Hebrew date) is a yearly rule that follows the start's Hebrew date
 * (hebrew-repeats spec §4); FamCal calendars only.
 */
export type RepeatChoice = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'hebrew';

/** A weekday in an RRULE's BYDAY, Monday first. */
export const WEEKDAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
export type WeekdayCode = (typeof WEEKDAY_CODES)[number];

/** The limits of a RepeatSpec (richer repeats spec, ruling 3): the server refuses beyond them and the sheet's steppers clamp to them. */
export const REPEAT_INTERVAL_MAX = 99;
export const REPEAT_COUNT_MAX = 999;

/**
 * A repeat the Repeat sheet can say (editor upgrades spec §3, ruling 1): never 'none' (that is
 * the string choice). The rule is built on the server from the spec and the item's start
 * (write.ts ruleOfSpec).
 * - interval: every N days, weeks, months or years (1..REPEAT_INTERVAL_MAX); 'hebrew' counts years.
 * - byDay: weekly only, a non-empty set of weekdays; the start's own day is always in the rule.
 * - monthly: monthly only; 'day' follows the start's day of the month, 'weekday' is its n-th weekday
 *   (the second Tuesday), 'last' its last weekday (only when the start is in the month's last seven days).
 * - until (yyyy-MM-dd, a day not before the start's, in the item's zone) or count (1..REPEAT_COUNT_MAX)
 *   ends it; never both, neither is Never.
 */
/** Who a reminder is for, relative to its creator (the "remind us both" spec): Me, their partner, or Both of us. */
export type ForWho = 'me' | 'partner' | 'both';

export const FOR_WHO: readonly ForWho[] = ['me', 'partner', 'both'];

export interface RepeatSpec {
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly' | 'hebrew';
  interval: number;
  byDay?: WeekdayCode[];
  monthly?: 'day' | 'weekday' | 'last';
  until?: string;
  count?: number;
}

/** What a body's `repeat` takes: the old string choice (cached clients) or a spec. */
export type RepeatInput = RepeatChoice | RepeatSpec;

/** A calendar the user may add events to. */
export interface EditorCalendar {
  /** 'native:<cuid>', or a Google calendar's id (3b). */
  id: string;
  name: string;
  color: string | null;
  /** The user's main calendar: the default, and where reminders go. */
  main: boolean;
  /** The user's own; false for the partner's SHARED_EDITOR calendar. */
  mine: boolean;
  /** The partner's name, on theirs. */
  ownerName?: string;
}

/** GET /api/calendar/editor?user_id= */
export interface EditorInfoResponse {
  /** What the user can add. With neither, the home has no "+". */
  kinds: { event: boolean; reminder: boolean };
  /** The writable calendars, the user's first. Empty when kinds.event is false. */
  calendars: EditorCalendar[];
  /**
   * The active partner, or null. canRemind: they can be pinged, so a reminder can be for them. alertsOn: an event's
   * alert reaches them (alertsOn's four conditions, read for them); false makes the Alert row of an event on their
   * calendar say only the user gets it. Absent from an older server.
   */
  partner: { name: string; canRemind: boolean; alertsOn?: boolean } | null;
  /** The user's timezone, the one the wall times are in. */
  tz: string;
  /** The user's reminder time (HH:mm): when a reminder with no time of day pings. */
  reminderTime: string;
  /**
   * An alert can reach the user (editor upgrades spec §2): the admin switch, their own alerts
   * setting, a plan with reminders and a Telegram chat. The Alert row shows only then.
   */
  alertsOn: boolean;
  /** The user's default lead in minutes (0 = at start): what "Default" means in the Alert row. */
  defaultLead: number;
  /**
   * What a reminder by zman needs: the person's community, where their times are counted from, and today's time of each
   * zman their set offers. Absent when reminders are not available, or when it could not be worked out.
   */
  zmanim?: ZmanimInfo;
  /**
   * The editor's "Fill from text" row shows (fill-from-text spec, decision 5): a plan with the bot's AI events and a
   * calendar to add to. Absent from an older server.
   */
  fill?: boolean;
}

/** How a series repeats, as its rule says; the client words it ("Every Tuesday"). */
export interface RepeatInfo {
  freq: 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval: number;
  /** Weekday codes of the rule's BYDAY ('MO'..'SU'); empty when the rule has none (it follows the start). */
  byDay: string[];
  /** The rule has an end (UNTIL or COUNT), as a series cut by "this one and the ones after" does. */
  ends: boolean;
  /**
   * The ordinals of the rule's BYDAY, parallel to `byDay` (2 for 2TU, -1 for -1TU, null for a plain
   * day); present only when some BYDAY has one, so a bot rule "BYDAY=2TU" opens with its real words.
   */
  byDayOrdinals?: Array<number | null>;
  /** The rule's BYMONTHDAY values (-1 is the last day); absent when it has none. */
  byMonthDay?: number[];
  /** The rule's BYMONTH values (1..12); absent when it has none. */
  byMonth?: number[];
  /** The day (yyyy-MM-dd, the series' wall clock) the rule's UNTIL names; absent without one. */
  until?: string;
  /** The rule's COUNT; absent without one. */
  count?: number;
  /**
   * A Hebrew-date repeat (hebrew-repeats spec §3): its anchor's date
   * (yyyy-MM-dd, in the series' zone), which the words name, never the opened occurrence's
   * (a rolled day). freq is then 'yearly'.
   */
  hebrew?: { anchor: string };
}

/**
 * How the editor's Repeat row names a stored rule: one of the choices (the five and the Hebrew
 * date), or 'custom' (3b spec §2.1, hebrew-repeats §3).
 */
export type RuleChoice = RepeatChoice | 'custom';

/** GET /api/calendar/item?user_id=&key= */
export interface ItemEditInfoResponse {
  kind: ItemKind;
  canEdit: boolean;
  canDelete: boolean;
  /** This occurrence as it stands now. Empty text is ''. */
  occurrence: {
    start: string;
    end: string;
    allDay: boolean;
    title: string;
    location: string;
    description: string;
  };
  series: {
    recurring: boolean;
    /** The series' own first start, in the occurrence's form. */
    start: string;
    /** null for a one-off, and for a rule that isn't daily, weekly, monthly or yearly. */
    repeat: RepeatInfo | null;
    /**
     * The rule names its days (BYDAY, BYMONTHDAY, BYMONTH, as the bot's rules and Google's
     * own weekly events do): a change that moves this occurrence to another day can apply to
     * it alone ('single'); the other scopes answer 400 invalid, field 'start', unless the
     * change also carries one of the five (editor-model's restatedRepeat).
     */
    fixedDays: boolean;
    /** The series' own zone: where the store reads days (a day move is a move of the day there). */
    zone: string;
    /**
     * 3b: the stored rule as the Repeat row names it ('none' for a one-off), and the day of
     * its last occurrence when it ends (UNTIL or COUNT). `words` is the rule in words when
     * the server words it (Google); a FamCal rule is worded from `repeat`. `anchor` is a
     * Hebrew series' anchor day (yyyy-MM-dd), which its words name (hebrew-repeats spec §4).
     */
    rule?: { choice: RuleChoice; words?: string; until?: string; anchor?: string };
    /**
     * The stored rule as the Repeat sheet says it (richer repeats spec §3), present only when it can: a
     * FamCal or Google rule that is a daily, weekly, monthly or yearly repeat of its start, with any
     * interval, or a Hebrew one, and its end. Absent for a one-off and for a rule the sheet can't say
     * (it stays 'custom', kept unless changed). A weekly spec always lists its days, the start's among them.
     */
    spec?: RepeatSpec;
    /** 3b: this is the first occurrence the series shows (a one-off is its own first). */
    first?: boolean;
  };
  /** The user's zone, as the wall times above are read (EditorInfoResponse.tz). */
  tz: string;
  /** id is null when the calendar is the partner's private one (a reminder they set for the user). */
  calendar: { id: string | null; name: string; color: string | null };
  /** A reminder for the partner: their name. Otherwise null. */
  forName: string | null;
  scopes: EditScope[];
  /** 3b: an event that can move to another of `moveTargets`. */
  canMoveCalendar?: boolean;
  /** 3b: the calendars it may be on, its current one included (the private filter applied); [] when it can't move. */
  moveTargets?: string[];
  /** 3b: the For row (Me | partner) shows, to the reminder's creator. */
  canChangeRecipient?: boolean;
  /** 3b: who the reminder is for, relative to its creator: themselves, their partner, or both of them. */
  forWho?: ForWho;
  /** A reminder: each of the two partners marks their own Done (only ever on for a reminder for both). Absent for an event. */
  eachMarksDone?: boolean;
  /**
   * A reminder: 'zman' while this occurrence is date-only and the series has a rule by zman, else 'time'. `zmanSpec` is the
   * series' rule whenever it has one (even for an occurrence moved to a time of its own, so switching back finds it). Absent for an event.
   */
  timeMode?: TimeMode;
  zmanSpec?: ZmanSpecValue;
  /**
   * An event's alert (editor upgrades spec §2): 'default', 'none' or its lead in minutes (a
   * migrated one may be off the list). Absent for a reminder. A Google item's is its own
   * reminders' nearest lead, or 'default' when it has none, read-only (`alertReadOnly`).
   */
  alert?: AlertChoice;
  alertReadOnly?: boolean;
  /** A FamCal event's Birthday switch (birthday spec): on only for an all-day event repeating every year. Absent for a reminder and a Google item. */
  birthday?: boolean;
  /** 3b: the calendar is writable but the item can only be changed in Google Calendar. */
  editableInGoogleOnly?: boolean;
  /** 3b: where the item lives. */
  source?: 'famcal' | 'google';
  /**
   * "Google as a connection" §5: why the item can't move to the other kind of calendar,
   * when the user has one to move it to (a video call or files, a Hebrew-date repeat, a
   * repeat that can't cross). Its moveTargets then hold its own kind only.
   */
  moveReason?: 'meet' | 'hebrew' | 'repeat';
  /** §5: the FamCal targets of a Google item that the partner sees (shared, or the partner's). */
  sharedTargets?: string[];
}

/** POST /api/calendar/items */
export interface CreateItemBody {
  user_id: string | number;
  initData?: string;
  kind: ItemKind;
  title: string;
  location?: string;
  description?: string;
  allDay: boolean;
  start: string;
  /** Events only; a timed event's default is an hour after the start, an all-day one's its start day. */
  end?: string;
  repeat?: RepeatInput;
  /** Events only: the id of a calendar from the editor info ('native:<cuid>' or a Google id); default the main one. */
  calendarId?: string;
  /** Reminders only: for the partner, or for both partners; omitted = for the creator. */
  forWho?: ForWho;
  /** A reminder for both partners only: each marks their own Done; omitted = one Done covers both. */
  eachMarksDone?: boolean;
  /** A reminder only: 'zman' makes its time a zman plus an offset (with `zmanSpec`; allDay is then true); omitted = 'time'. */
  timeMode?: TimeMode;
  zmanSpec?: ZmanSpecValue;
  /** Timed FamCal events only; omitted = the default (editor upgrades spec §2). */
  alert?: AlertChoice;
  /** The Birthday switch, sent only when on: an all-day FamCal event repeating every year (birthday spec). */
  birthday?: true;
}

/** PATCH /api/calendar/items: only what the editor changed needs to be in `changes`. */
export interface UpdateItemBody {
  user_id: string | number;
  initData?: string;
  /** The item's key, as ItemDTO.key. */
  key: string;
  scope: EditScope;
  changes: {
    title?: string;
    location?: string;
    description?: string;
    allDay?: boolean;
    start?: string;
    end?: string;
    /**
     * 3b: the repeat from this occurrence on; omitted keeps it. A spec always carries the end the sheet
     * shows (neither until nor count is Never); the server compares it with the stored end (richer repeats ruling 5).
     */
    repeat?: RepeatInput;
    /** 3b: an event's calendar, from the item info's moveTargets; one of the other kind is the cross-source move (alone in its save). */
    calendarId?: string;
    /** 3b: a reminder for the partner, for both partners, or ('me') its creator alone. */
    forWho?: ForWho;
    /** A reminder for both partners: whether each marks their own Done (series-level, so a scope plan). */
    eachMarksDone?: boolean;
    /**
     * A reminder's time: 'zman' (with `zmanSpec`, and allDay true) or 'time' (takes the rule away). Series-level, so a scope plan,
     * except 'time' with a time of day on one occurrence of a series, which moves that occurrence to a fixed time.
     */
    timeMode?: TimeMode;
    zmanSpec?: ZmanSpecValue;
    /** An event's alert, from this occurrence on like the calendar (series-level); a FamCal event only. */
    alert?: AlertChoice;
    /** The Birthday switch, from this occurrence on like the alert (series-level); a FamCal event only (birthday spec). */
    birthday?: boolean;
  };
}

/** DELETE /api/calendar/items */
export interface DeleteItemBody {
  user_id: string | number;
  initData?: string;
  key: string;
  scope: EditScope;
}

/**
 * What a write answers (private, no-store):
 * 200 { status: 'ok', key? }: key names the created or changed item when it lives on;
 * 400 { error: 'invalid', field } or { error: 'bad_request' } for a body that isn't JSON;
 * 403 { error: 'not_allowed' }; 404 { error: 'not_found' }; 409 { error: 'changed' } (the
 * occurrence is gone); 500 { error: 'internal_error' }. Auth and the rate limit answer
 * 400/401/403/404/429 with { error } as every route does. 3b, a Google item: 403
 * { error: 'reconnect', reason } when the Google connection needs the user (a dead token,
 * or a write scope not granted); a Google failure is 500. The cross-source move ("Google as
 * a connection" §5): 400 invalid with field 'moveAlone' (other changes in the same save),
 * 'moveMeet', 'moveHebrew' or 'moveRepeat' (what can't cross); 429 { error: 'busy' } while
 * another move of the series runs; 500 { error: 'move_failed' } when it was taken back
 * ("Couldn't move"); 200 with leftIn, the calendar the original is still in.
 */
export type WriteResponse =
  | { status: 'ok'; key?: string; leftIn?: string }
  // reason 'year': an "All" move would start the series outside the years its repeat allows (not a day move the rule refuses).
  | { error: 'invalid'; field: string; reason?: 'year' }
  | { error: 'bad_request' | 'not_allowed' | 'not_found' | 'changed' | 'internal_error' | 'busy' | 'move_failed' }
  | { error: 'reconnect'; reason: 'token' | 'scopes' };
