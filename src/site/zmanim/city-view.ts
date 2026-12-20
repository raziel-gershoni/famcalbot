// A city's zmanim page as data (spec 2026-10-30-public-zmanim §4.2, §4.3, §6.1, §6.2): the parameters the URL may carry,
// the day's list, the Shabbat and Yom Tov ahead, and the month. The page words and draws it (app/[locale]/(site)/zmanim/
// [city]/page.tsx); the Hebrew dates are written there too (hebrew-date.ts), never stored here.
//
// - One code path with the bot: every row is zmanDayForPlace's (src/services/zmanim/day-list.ts), at the city's point and
//   height under the community's set, so the page and the sun sheet show the same times.
// - Each view has its own memo and asks quietly: a crawler can never flush the bot's process memo, and a zman the sun does
//   not make is shown as a dash, not logged.
// - Holidays follow the city: il = inIsrael(city.timeZone), the same flag the engine's windows read, for the labels too.
// - "Today" is the city's own (localDate, over instantToWallTime: the repo's wall-time rule), and the range a URL may ask for is a year
//   back to three years ahead of it.
// - A section that fails (a hebcal error) is caught and returned as a failure: the page logs it and words it, and the
//   rest of the page still renders.
//
// Server only by import discipline (it reads src/services/zmanim and @hebcal/core through the holiday module). Pure:
// no database, Redis, network or clock (the page hands it `now`).

import { addMonths, monthFirstDay, monthGrid, monthLastDay, monthOf } from '@/src/lib/calendar-view/grid';
import { isDayKey } from '@/src/lib/calendar-view/picker-model';
import type { WeekStart } from '@/src/lib/calendar-view/types';
import { WINDOW_ROW_KEYS, type ZmanimListRow } from '@/src/lib/calendar-view/zmanim-list';
import { holidaysInRange, type Holiday } from '@/src/services/hebrew-holidays';
import { fastKindOn, inIsrael, type Place } from '@/src/services/zmanim/compute';
import { zmanDayForPlace, type ZmanDayList, type ZmanMemo } from '@/src/services/zmanim/day-list';
import { daysFrom, restBlocksBetween, type RestBlockDay, type RestBlockView } from '@/src/services/zmanim/rest-blocks-view';
import { isCommunity, type ZmanimCommunity } from '@/src/services/zmanim/sets';
import type { City } from '@/src/site/cities';
import { addDaysToDate, localDate } from '@/src/utils/day-events';
import { weekStartFor } from '@/src/utils/locale-rules';

/** A Shabbat or Yom Tov listed ahead begins at most this many days after the day shown (spec §4.2.3). */
const AHEAD_DAYS = 8;

export type CityParams = { day: string; community: ZmanimCommunity; today: string; dayFromParam: boolean; communityFromParam: boolean };

/** One day of a window: only its window rows (WINDOW_ROW_KEYS), as the day list gives them. */
export type AheadDay = RestBlockDay;

/** A Shabbat or Yom Tov listed ahead: rest-blocks-view.ts restBlocksBetween, which /api/v1/shabbat lists too. */
export type AheadWindow = RestBlockView;

export type MonthCell = { day: string; inMonth: boolean; inRange: boolean; holidays: Holiday[]; yomTov: boolean; isToday: boolean; isShown: boolean };

/** `fast`: the day list's rows a fast begins and ends at that day (spec 2026-12-20-fast-times), empty on any other day. */
export type MonthEntry = { day: string; holidays: Holiday[]; shabbat: { parasha: Holiday | null; rows: ZmanimListRow[] } | null; fast: ZmanimListRow[] };

export type MonthView = {
  key: string;
  weekStart: WeekStart;
  prevMonthDay: string | null;
  nextMonthDay: string | null;
  /** null: the month could not be computed (failures says why). */
  weeks: MonthCell[][] | null;
  entries: MonthEntry[] | null;
};

export type CitySection = 'day' | 'ahead' | 'month';
export type SectionFailure = { section: CitySection; error: unknown };

export type CityView = {
  city: City;
  community: ZmanimCommunity;
  isDefaultCommunity: boolean;
  day: string;
  today: string;
  isToday: boolean;
  prevDay: string | null;
  nextDay: string | null;
  /** null: the day could not be computed. */
  list: ZmanDayList | null;
  /** A row of the day has no time (a dash), so the page explains it. */
  hasDash: boolean;
  /** null: the windows could not be computed. */
  ahead: AheadWindow[] | null;
  month: MonthView;
  il: boolean;
  /** The height the times count from, named in the note: Sephardi in Israel above sea level only. */
  heightM: number | null;
  failures: SectionFailure[];
};

/** The city as the engine reads a place. */
export function cityPlace(city: City): Place {
  return { latitude: city.latitude, longitude: city.longitude, elevationM: city.elevationM, timeZone: city.timeZone };
}

/** The owner's rule (spec §2.6): Sephardi in Israel, Ashkenazi abroad, by the place's zone (the Jewish times API asks it too). */
export function defaultCommunityIn(timeZone: string): ZmanimCommunity {
  return inIsrael(timeZone) ? 'sephardi' : 'ashkenazi';
}

/** A city's default community: defaultCommunityIn its zone. */
export function defaultCommunity(city: City): ZmanimCommunity {
  return defaultCommunityIn(city.timeZone);
}

/** Today in the city, yyyy-MM-dd, by the city's own clock. */
export function cityToday(city: City, now: Date): string {
  return localDate(now, city.timeZone);
}

/** The same month and day `years` years on; 29 February is 28 February in a year without one. */
function yearsOn(day: string, years: number): string {
  const year = String(Number(day.slice(0, 4)) + years).padStart(4, '0');
  const moved = `${year}${day.slice(4)}`;
  return isDayKey(moved) ? moved : `${year}-02-28`;
}

function rangeOf(today: string): { first: string; last: string } {
  return { first: yearsOn(today, -1), last: yearsOn(today, 3) };
}

/** The days a URL may ask for: a year before today to three years after it, in the city (spec §4.3). */
export function publicRange(city: City, now: Date): { first: string; last: string } {
  return rangeOf(cityToday(city, now));
}

/** A parameter Next passes as one string; a repeated one (?date=a&date=b reaches the page as an array) is no value. */
const single = (value: string | string[] | undefined): string | undefined => (typeof value === 'string' ? value : undefined);

/**
 * The day and community a city page shows. `?date=yyyy-MM-dd` inside the range, else today; `?community=` one of the three
 * sets, else the city's default. A value that is missing, repeated, malformed, out of range or the default itself is
 * dropped (review focus d): the page shows today or the default, and nothing throws.
 */
export function readCityParams(city: City, search: Record<string, string | string[] | undefined>, now: Date): CityParams {
  const today = cityToday(city, now);
  const range = rangeOf(today);
  const asked = single(search.date);
  const day = asked !== undefined && isDayKey(asked) && asked >= range.first && asked <= range.last ? asked : null;
  const fallback = defaultCommunity(city);
  const wanted = single(search.community);
  const community = isCommunity(wanted) && wanted !== fallback ? wanted : null;
  return { day: day ?? today, community: community ?? fallback, today, dayFromParam: day !== null, communityFromParam: community !== null };
}

const weekdayOf = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay();

/** Rows a list component draws, for one day's window rows (the hours line stays off: hours []). */
/**
 * A month list entry's rows in the order of time: the Shabbat's (the Friday's candles, the Saturday's end) and the fast's
 * (spec 2026-12-20-fast-times), so a Saturday Erev Tisha B'Av lists the fast's start (sunset) before Shabbat's end. A row
 * with no time keeps its place after those that have one.
 */
export function entryRows(entry: MonthEntry): ZmanimListRow[] {
  const time = (row: ZmanimListRow): number => (row.at === null ? Number.POSITIVE_INFINITY : Date.parse(row.at));
  return [...(entry.shabbat?.rows ?? []), ...entry.fast].sort((a, b) => time(a) - time(b) || 0);
}

export function windowList(view: CityView, day: string, rows: ZmanimListRow[]): ZmanDayList {
  return { day, tz: view.city.timeZone, community: view.community, rows, hours: [] };
}

/** The view of `city` for `params`, in `locale`'s words: one memo, quiet, every section on its own. */
export function buildCityView(city: City, params: CityParams, locale: string): CityView {
  const place = cityPlace(city);
  const il = inIsrael(city.timeZone);
  const { day, community, today } = params;
  const range = rangeOf(today);
  const memo: ZmanMemo = new Map();
  const listOf = (d: string): ZmanDayList => zmanDayForPlace(place, community, d, { memo, quiet: true });
  const windowRows = (d: string): ZmanimListRow[] => listOf(d).rows.filter((row) => WINDOW_ROW_KEYS.includes(row.key));

  const failures: SectionFailure[] = [];
  const attempt = <T>(section: CitySection, build: () => T): T | null => {
    try {
      return build();
    } catch (error) {
      failures.push({ section, error });
      return null;
    }
  };

  const list = attempt('day', () => listOf(day));

  const ahead = attempt('ahead', (): AheadWindow[] => restBlocksBetween(place, community, day, addDaysToDate(day, AHEAD_DAYS), locale, il, memo));

  const key = monthOf(day);
  const weekStart = weekStartFor({ culture: 'jewish', language: locale, tz: city.timeZone, tzKnown: true });
  const prevKey = addMonths(key, -1);
  const nextFirst = monthFirstDay(addMonths(key, 1));
  const prevFirst = monthFirstDay(prevKey);
  const prevMonthDay = monthLastDay(prevKey) >= range.first ? (prevFirst < range.first ? range.first : prevFirst) : null;
  const nextMonthDay = nextFirst <= range.last ? nextFirst : null;
  const body = attempt('month', () => {
    const firstDay = monthFirstDay(key);
    const lastDay = monthLastDay(key);
    const holidays = holidaysInRange(firstDay, lastDay, locale, { il });
    // A cell marks a holiday, not the weekly portion or its special Shabbat (they are no holiday: hebrew-holidays.ts)
    const marked = (d: string) => (holidays[d] ?? []).filter((h) => h.kind !== 'parasha' && h.kind !== 'specialShabbat');
    const weeks: MonthCell[][] = monthGrid(key, weekStart).map((week) =>
      week.map((d) => {
        const inMonth = d.slice(0, 7) === key;
        const marks = inMonth ? marked(d) : [];
        return { day: d, inMonth, inRange: d >= range.first && d <= range.last, holidays: marks, yomTov: marks.some((h) => h.chag), isToday: d === today, isShown: d === day };
      }),
    );
    const entries: MonthEntry[] = [];
    for (const d of daysFrom(firstDay, lastDay)) {
      const named = (holidays[d] ?? []).filter((h) => h.kind !== 'parasha');
      const saturday = weekdayOf(d) === 6;
      if (!saturday && named.length === 0) continue;
      entries.push({
        day: d,
        holidays: named,
        // The Shabbat's own rows: the Friday's candles, and the Saturday's end (or its "not before", into a Yom Tov)
        shabbat: saturday ? { parasha: (holidays[d] ?? []).find((h) => h.kind === 'parasha') ?? null, rows: [...windowRows(addDaysToDate(d, -1)), ...windowRows(d)] } : null,
        // A fast's own times: the day list's marked rows (its list is read only on a fast day).
        fast: fastKindOn(d, place) ? listOf(d).rows.filter((row) => row.fast) : [],
      });
    }
    return { weeks, entries };
  });

  return {
    city,
    community,
    isDefaultCommunity: community === defaultCommunity(city),
    day,
    today,
    isToday: day === today,
    prevDay: day > range.first ? addDaysToDate(day, -1) : null,
    nextDay: day < range.last ? addDaysToDate(day, 1) : null,
    list,
    hasDash: list?.rows.some((row) => row.at === null) ?? false,
    ahead,
    month: { key, weekStart, prevMonthDay, nextMonthDay, weeks: body?.weeks ?? null, entries: body?.entries ?? null },
    il,
    heightM: community === 'sephardi' && il && city.elevationM !== null && city.elevationM > 0 ? city.elevationM : null,
    failures,
  };
}
