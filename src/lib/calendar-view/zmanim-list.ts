// The day's zmanim list, as the Mini App reads it (GET /api/zmanim): the answer's shape, the request, and the one
// way an hour's length is written. Client-safe and pure apart from fetch: it imports nothing from src/services/zmanim,
// which is server only (the keys here are plain strings, as in zman-spec.ts). The client words everything; the server
// sends no strings.
//
// Nothing here throws: a request that fails, or answers in a form this file does not know, reads as `failed`.

import { initDataHeaders } from '../read-init-data';
import type { ZmanOpinion } from './zman-spec';

/**
 * The rows a day's list carries besides the set's own zmanim: the Shabbat and Yom Tov blocks (restDayBlocks, whose
 * complete ones are the pause's windows) say on which days they fall, so the list and the pause agree on the days; where
 * the sun makes no end (the far north in summer) the rows are still there and the end has no time. The sheet draws them in
 * the accent. The pause begins at the eve's sunset (the set's plain sunset row) and ends at the end row; the candle
 * lighting is the day's own time, 20 minutes before that sunset, not the window's start.
 *  - CANDLE_LIGHTING: on the day a window begins (a Friday, the eve of a Yom Tov) and on every Friday, a Friday inside a
 *    longer window (a Yom Tov on a Friday): that day's own time.
 *  - CANDLE_LIGHTING_NOT_BEFORE: on a rest day inside a window that is neither a Friday nor the window's last day (a Saturday
 *    before a Yom Tov on Sunday, the first day of a two-day Yom Tov): the second night's candles, not before the day's own end
 *    of Shabbat or Yom Tov.
 *  - SHABBAT_ENDS: on the Saturday a window ends; SHABBAT_YOM_TOV_ENDS: when that Saturday is also a Yom Tov; YOM_TOV_ENDS:
 *    on any other day one ends.
 */
export const WINDOW_ROW_KEYS: readonly string[] = ['CANDLE_LIGHTING', 'CANDLE_LIGHTING_NOT_BEFORE', 'SHABBAT_ENDS', 'YOM_TOV_ENDS', 'SHABBAT_YOM_TOV_ENDS'];

/**
 * One row of the day: a zman of the person's set, in the order of the day, or one of the window rows above (WINDOW_ROW_KEYS).
 * `at` is null where the sun does not make that zman that day. `fast`: on a fast day, the fast begins or ends at this row's
 * zman (spec docs/superpowers/specs/2026-12-20-fast-times-design.md): one row and one time, named by the fast where a row
 * is drawn (zman-words.ts). Absent on every other row and day.
 */
export interface ZmanimListRow {
  key: string;
  opinion: ZmanOpinion | null;
  at: string | null;
  fast?: 'begins' | 'ends';
}

/** The length of a halachic hour in milliseconds under one opinion; null where the day has no sunrise or sunset. */
export interface ZmanimListHour {
  opinion: ZmanOpinion;
  ms: number | null;
}

export interface ZmanimListResponse {
  /** The civil day (yyyy-MM-dd, the person's zone) the rows are for. */
  day: string;
  /** The zone the instants are shown in. */
  tz: string;
  community: 'sephardi' | 'ashkenazi' | 'chabad';
  /**
   * Where the times are counted. 'saved': the person's own place, named by `name` (what they typed). 'zone': none
   * saved, their zone's main city stands in. null: nothing to count from (no rows).
   */
  place: { source: 'saved'; name: string } | { source: 'zone' } | null;
  rows: ZmanimListRow[];
  /** The halachic hour under the opinions the set counts the day by: GRA and Magen Avraham, or the Baal HaTanya's for Chabad. */
  hours: ZmanimListHour[];
}

/**
 * What a day is counted by, for the zmanim screen's drawing and its sentences (spec
 * docs/superpowers/specs/2026-12-25-zmanim-levels-design.md §3): exact instants, not rounded as the rows are, each null
 * where the sun does not make it that day.
 */
export interface ZmanimDayCounts {
  /** Where the set's own 12 hours start and end: not always the sunrise and sunset the rows show. */
  start: string | null;
  end: string | null;
  /** The length of one of them in milliseconds, not rounded (`hours` rounds it to one). */
  hourMs: number | null;
  /** The Magen Avraham's day, for a set with his Shema; null for a set without it (Chabad). */
  mga: { start: string | null; end: string | null; hourMs: number | null } | null;
  midday: string | null;
  /** The middle of the night that follows this day: often on the next date. */
  midnight: string | null;
  /** The set counts from the place's height, and it is known and above sea level. */
  heightCounted: boolean;
  /** By the place's zone, as the end of Shabbat is chosen. */
  inIsrael: boolean;
}

/** One day of a range: the single day's answer with what it is counted by beside it; null where there is nothing to count from. */
export type ZmanimCountedDay = ZmanimListResponse & { counts: ZmanimDayCounts | null };

/** GET /api/zmanim?from=<yyyy-MM-dd>&days=<n>: that many days from `from`, in order. */
export interface ZmanimDaysResponse {
  days: ZmanimCountedDay[];
}

/** The most days one range request answers. */
export const ZMANIM_RANGE_MAX_DAYS = 14;

/** What a request came to, for the sheet to word. */
export type ZmanimListOutcome = { kind: 'ok'; list: ZmanimListResponse } | { kind: 'failed'; status: number | null };

/** The home's dependency for the list, so a smoke can fake the request. */
export interface ZmanimApi {
  list: (userId: number, day: string) => Promise<ZmanimListOutcome>;
}

const OPINIONS: readonly string[] = ['gra', 'mga', 'halachaBerura', 'yalkutYosef', 'baalHatanya'];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The fields the sheet reads, so a body that is not a list is a failure to show, not a crash. */
export function isZmanimList(value: unknown): value is ZmanimListResponse {
  if (!isObject(value)) return false;
  const place = value.place;
  const placeOk = place === null || (isObject(place) && (place.source === 'zone' || (place.source === 'saved' && typeof place.name === 'string')));
  return (
    typeof value.day === 'string' &&
    typeof value.tz === 'string' &&
    (value.community === 'sephardi' || value.community === 'ashkenazi' || value.community === 'chabad') &&
    placeOk &&
    Array.isArray(value.rows) &&
    value.rows.every((r) => isObject(r) && typeof r.key === 'string' && (r.opinion === null || (typeof r.opinion === 'string' && OPINIONS.includes(r.opinion))) && (r.at === null || typeof r.at === 'string') && (r.fast === undefined || r.fast === 'begins' || r.fast === 'ends')) &&
    Array.isArray(value.hours) &&
    value.hours.every((h) => isObject(h) && typeof h.opinion === 'string' && OPINIONS.includes(h.opinion) && (h.ms === null || (typeof h.ms === 'number' && Number.isFinite(h.ms))))
  );
}

/**
 * The list for `day` (yyyy-MM-dd), or for today in the person's zone when `day` is null (no date sent). The init data goes
 * in the header only; in a browser the session cookie rides along. user_id is the page's own.
 */
export async function fetchZmanimList(userId: number, day: string | null): Promise<ZmanimListOutcome> {
  let res: Response;
  const params = new URLSearchParams({ user_id: String(userId) });
  if (day !== null) params.set('date', day);
  try {
    res = await fetch(`/api/zmanim?${params}`, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: initDataHeaders(),
    });
  } catch (error) {
    console.error('[zmanim-list] the request did not reach the server:', error);
    return { kind: 'failed', status: null };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch (error) {
    console.error(`[zmanim-list] the answer (${res.status}) was not JSON:`, error);
  }
  if (res.status === 200 && isZmanimList(body)) return { kind: 'ok', list: body };
  console.error(`[zmanim-list] the list for ${day ?? 'today'} was not delivered: status ${res.status}`);
  return { kind: 'failed', status: res.status };
}

/**
 * A halachic hour as minutes and seconds: 55:25, and 66:30 on a long summer day (more than 60 minutes is minutes, not
 * hours). Whole seconds, rounded. '—' where the day has none.
 */
export function formatHalachicHour(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '—';
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** One zman of the header's two lines: a row of the person's list with its time, and the day of the list it came from. */
export interface ZmanAt {
  row: ZmanimListRow & { at: string };
  tz: string;
  when: 'yesterday' | 'today' | 'tomorrow';
}

/** The header's two lines: the zman that passed last and the next one still ahead; either may be missing. */
export interface ZmanWindow {
  last: ZmanAt | null;
  next: ZmanAt | null;
}

/** The rows of a list that have a time (a row the sun does not make is skipped), with their instants. */
function timed(list: ZmanimListResponse): Array<{ row: ZmanimListRow & { at: string }; ms: number }> {
  const out: Array<{ row: ZmanimListRow & { at: string }; ms: number }> = [];
  for (const row of list.rows) {
    const ms = row.at === null ? Number.NaN : Date.parse(row.at);
    if (row.at !== null && Number.isFinite(ms)) out.push({ row: { ...row, at: row.at }, ms });
  }
  return out;
}

/** The earliest row still ahead at `now` (a time exactly now has passed; a tie keeps the list's order). */
function earliestAhead(list: ZmanimListResponse, now: number): ZmanimListRow & { at: string } | null {
  let best: { row: ZmanimListRow & { at: string }; ms: number } | null = null;
  for (const t of timed(list)) if (t.ms > now && (best === null || t.ms < best.ms)) best = t;
  return best?.row ?? null;
}

/** The latest row that has passed at `now` (a time exactly now has; a tie keeps the later row in the list's order). */
function latestPassed(list: ZmanimListResponse, now: number): ZmanimListRow & { at: string } | null {
  let best: { row: ZmanimListRow & { at: string }; ms: number } | null = null;
  for (const t of timed(list)) if (t.ms <= now && (best === null || t.ms >= best.ms)) best = t;
  return best?.row ?? null;
}

const saved = (list: ZmanimListResponse | null | undefined): list is ZmanimListResponse => !!list && list.place?.source === 'saved';

/**
 * The header's two lines at `now`, from the sun sheet's own lists (the person's zone), so the lines and the sheet never
 * disagree: the zman that passed last (yesterday's last before today's first) and the next one (tomorrow's first after
 * today's last). Only for a saved place (a list counted at the zone's main city says so in the sheet, and the header has
 * no room for that note). A list given as undefined has not come yet: `wants` names the days to ask for (yesterday only
 * before today's first, tomorrow only after today's last); null is a list that failed. `window` is null when there is
 * nothing to show.
 */
export function zmanWindowOf(
  lists: { yesterday?: ZmanimListResponse | null; today: ZmanimListResponse | null; tomorrow?: ZmanimListResponse | null },
  now: number,
): { window: ZmanWindow | null; wants: Array<'yesterday' | 'tomorrow'> } {
  const { today } = lists;
  if (!saved(today)) return { window: null, wants: [] };
  const wants: Array<'yesterday' | 'tomorrow'> = [];
  let next: ZmanAt | null = null;
  const ahead = earliestAhead(today, now);
  if (ahead) next = { row: ahead, tz: today.tz, when: 'today' };
  else if (lists.tomorrow === undefined) wants.push('tomorrow');
  else if (saved(lists.tomorrow)) {
    const first = earliestAhead(lists.tomorrow, now);
    if (first) next = { row: first, tz: lists.tomorrow.tz, when: 'tomorrow' };
  }
  let last: ZmanAt | null = null;
  const passed = latestPassed(today, now);
  if (passed) last = { row: passed, tz: today.tz, when: 'today' };
  else if (lists.yesterday === undefined) wants.push('yesterday');
  else if (saved(lists.yesterday)) {
    const yesterdays = latestPassed(lists.yesterday, now);
    if (yesterdays) last = { row: yesterdays, tz: lists.yesterday.tz, when: 'yesterday' };
  }
  return { window: last || next ? { last, next } : null, wants };
}
