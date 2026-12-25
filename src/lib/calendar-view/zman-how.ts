// How a zman is counted, in words (the copy is calendarHome.zmanim.levels.*): the one place that picks a zman's sentence for
// the zmanim screen's wheel and circle, and the line under the circle. Spec:
// docs/superpowers/specs/2026-12-25-zmanim-levels-design.md §4.
//
// Beside the sentence, what the circle's ring lights for the same zman (zmanCount): from where it is counted, how many hours and
// whose. The drawing is src/lib/zman-levels, which asks here and holds no rule of its own.
//
// It takes facts and holds no astronomy: the server says what the day is counted by (ZmanimDayCounts, beside each day of
// GET /api/zmanim's range), and the rules are src/services/zmanim/sets.ts, server only. A sentence states the set's own
// rule, so a changed set needs a changed sentence: scripts/smoke-zman-sentences.ts reads each one back and compares, and
// scripts/smoke-zman-count.ts does the same with the lit stretch and the day's real instants.
//
// Client-safe and pure apart from the translation function it is given.

import { intlLocale } from './format';
import { zmanRowName, type ZmanWordsT } from './zman-words';
import type { ZmanimCountedDay, ZmanimDayCounts, ZmanimListResponse, ZmanimListRow } from './zmanim-list';

type Community = ZmanimListResponse['community'];

/** What a sentence is picked by: a day of the range as `{ community: day.community, ...day.counts }`. */
export type ZmanDayFacts = Pick<ZmanimDayCounts, 'heightCounted' | 'inIsrael' | 'hourMs'> & {
  community: Community;
  mga: { hourMs: number | null } | null;
};

const HALF_HOUR_MS = 1_800_000;

/** Whose day the sun's own sentences and the 12-hours line speak of: from the height, at sea level, or the Baal HaTanya's. */
const dayKind = ({ community, heightCounted }: Pick<ZmanDayFacts, 'community' | 'heightCounted'>): 'height' | 'sea' | 'chabad' =>
  community === 'chabad' ? 'chabad' : community === 'sephardi' && heightCounted ? 'height' : 'sea';

/** The message under calendarHome.zmanim.levels.how that says how `key` is counted; null for a zman the community's set does not have. */
function sentenceKey(key: string, facts: ZmanDayFacts): string | null {
  const { community, hourMs, inIsrael } = facts;
  const sephardi = community === 'sephardi';
  switch (key) {
    case 'SOF_SHMA_GRA':
    case 'SOF_TFILA':
    case 'CHATZOT':
    case 'MINCHA_KETANA':
    case 'CANDLE_LIGHTING':
    case 'CHATZOT_HALAYLA':
      return key;
    case 'ALOT':
    case 'MISHEYAKIR':
    case 'TZEIT':
      return `${key}.${community}`;
    case 'NETZ':
    case 'SHKIA':
      return `${key}.${dayKind(facts)}`;
    case 'SOF_SHMA_MGA':
      return community === 'chabad' ? null : key;
    // The later of 30 minutes and half a halachic hour, by the day's own hour; Chabad's is always half an hour.
    case 'MINCHA_GEDOLA':
      if (community === 'chabad') return `${key}.halfHour`;
      return hourMs === null ? null : `${key}.${hourMs / 2 > HALF_HOUR_MS ? 'halfHour' : 'thirtyMinutes'}`;
    case 'PLAG_HALACHA_BERURA':
      return sephardi ? 'PLAG.beforeSunset' : null;
    case 'PLAG_YALKUT_YOSEF':
      return sephardi ? 'PLAG.beforeNightfall' : null;
    case 'PLAG_GRA':
      return sephardi ? null : community === 'chabad' ? 'PLAG.beforeDayEnds' : 'PLAG.beforeSunset';
    case 'TZEIT_LECHUMRA':
      return sephardi ? key : null;
    // The second night's candles wait for the day's own end, so they are counted as it is.
    case 'SHABBAT_ENDS':
    case 'YOM_TOV_ENDS':
    case 'SHABBAT_YOM_TOV_ENDS':
    case 'CANDLE_LIGHTING_NOT_BEFORE':
      return `SHABBAT_ENDS.${!sephardi ? community : inIsrael ? 'israel' : 'abroad'}`;
    default:
      return null;
  }
}

/**
 * How the zman of a row is counted on its day, in one sentence. Null for a zman the community's set does not have, and for
 * mincha gedola on a day with no halachic hour. A row the sun does not make (`at` null) says so instead
 * (calendarHome.zmanimList.noTime), and a fast's row takes the sentence of its zman: both are the caller's.
 */
export function zmanSentence(t: ZmanWordsT, key: string, facts: ZmanDayFacts): string | null {
  const found = sentenceKey(key, facts);
  return found === null ? null : t(`zmanim.levels.how.${found}`);
}

/** A halachic hour in minutes with one decimal, .0 too ("50.5", Russian "50,5"): the {minutes} of the lines about an hour. */
export function hourMinutes(ms: number, locale: string): string {
  return new Intl.NumberFormat(intlLocale(locale), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(ms / 60_000);
}

/** The line under the circle: from where to where the 12 hours run, or the Magen Avraham's day while his Shema is chosen. */
export function zmanDayLine(t: ZmanWordsT, chosen: string | null, facts: ZmanDayFacts, locale: string): string {
  const his = facts.mga?.hourMs ?? null;
  if (chosen === 'SOF_SHMA_MGA' && his !== null && facts.community !== 'chabad') return t(`zmanim.levels.lines.mgaDay.${facts.community}`, { minutes: hourMinutes(his, locale) });
  return t(`zmanim.levels.lines.hours.${dayKind(facts)}`);
}

/** Whether the zman's sentence counts in halachic minutes, so "A halachic hour has 60 halachic minutes" stands with it. */
export function saysHalachicMinutes(key: string, community: Community): boolean {
  return community === 'sephardi' && ['ALOT', 'TZEIT', 'TZEIT_LECHUMRA'].includes(key);
}

/** The rows whose full name fits the circle: they have no short one. */
const FULL_NAME_FITS: readonly string[] = ['MINCHA_GEDOLA', 'MINCHA_KETANA', 'SHABBAT_ENDS', 'YOM_TOV_ENDS'];

/** A row's name on the circle: the short one where it has one, else the list's own (zmanRowName). */
export function zmanShortName(t: ZmanWordsT, row: Pick<ZmanimListRow, 'key' | 'opinion'>): string {
  if (FULL_NAME_FITS.includes(row.key)) return zmanRowName(t, row);
  return t(`zmanim.levels.${row.opinion === 'baalHatanya' ? 'namesBaalHatanya' : 'names'}.${row.key}`);
}

// ---- What the ring lights ----

/**
 * Whose hours a zman is counted in: `hour` the set's own 12 of the day, `mga` the Magen Avraham's; `clock` ordinary minutes;
 * `sun` no count at all, only the sun's place (its depth under the horizon, or the horizon itself); `night` the night's two halves.
 */
export type ZmanCountUnit = 'hour' | 'mga' | 'clock' | 'sun' | 'night';

/** One lit stretch, in epoch ms, from where the count starts to the zman (earlier than `from` when it is counted back). */
export interface ZmanStretch {
  from: number;
  to: number;
  /** How many of the unit's hours it holds, and how long one is: for cutting and numbering them. 0 where hours are not what is counted. */
  hours: number;
  hourMs: number;
}

export interface ZmanCount {
  unit: ZmanCountUnit;
  /** The rows the count starts at (the sunrise for the start of the day): they stay clear while the zman is chosen. */
  rows: string[];
  /** Empty for the sunrise and the sunset, which nothing is counted to. */
  parts: ZmanStretch[];
}

const HOUR_MS = 3_600_000;
/** The Sephardi nightfall, 13.5 halachic minutes after the day's end: where Yalkut Yosef's plag is counted back from. */
const SEPHARDI_NIGHTFALL_HOURS = 13.5 / 60;

const msOf = (iso: string | null | undefined): number | null => {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
};

/**
 * What the ring lights for a zman of `day`: the set's own rule, the one its sentence says (zmanSentence), as stretches of that day.
 * Each ends on the zman's exact time, so the row's time is its end rounded to the minute the way the set rounds it. A zman found by
 * the sun's depth has no number of hours: it lights the way from the sunrise or the sunset to its row. Null for a zman the set does
 * not have or the sun does not make that day, or where what it is counted from has no time.
 */
export function zmanCount(key: string, day: ZmanimCountedDay): ZmanCount | null {
  const { community, counts } = day;
  const rowAt = (row: string): number | null => msOf(day.rows.find((r) => r.key === row)?.at);
  const own = rowAt(key);
  if (own === null || counts === null) return null;
  const start = msOf(counts.start);
  const end = msOf(counts.end);
  const { hourMs } = counts;
  if (start === null || end === null || hourMs === null) return null;
  const chabad = community === 'chabad';

  /** `hours` of the set's own (negative: back) from an instant; `clock` the same in ordinary minutes; `depth` as far as the row. */
  const hours = (rows: string[], ...parts: Array<[from: number, hours: number]>): ZmanCount => ({ unit: 'hour', rows, parts: parts.map(([from, n]) => ({ from, to: from + n * hourMs, hours: Math.abs(n), hourMs })) });
  const clock = (row: string, from: number, minutes: number): ZmanCount => ({ unit: 'clock', rows: [row], parts: [{ from, to: from + minutes * 60_000, hours: 0, hourMs: HOUR_MS }] });
  const depth = (row: 'NETZ' | 'SHKIA'): ZmanCount | null => {
    // Chabad's day does not start and end at the sunrise and the sunset the sentence names: the rows do.
    const from = chabad ? rowAt(row) : row === 'NETZ' ? start : end;
    return from === null ? null : { unit: 'sun', rows: [row], parts: [{ from, to: own, hours: 0, hourMs: HOUR_MS }] };
  };

  switch (key) {
    case 'NETZ':
    case 'SHKIA':
      return { unit: 'sun', rows: [], parts: [] };
    case 'ALOT':
      return community === 'sephardi' ? hours(['NETZ'], [start, -1.2]) : depth('NETZ');
    case 'MISHEYAKIR':
      return community === 'sephardi' ? hours(['NETZ'], [start, -1]) : depth('NETZ');
    case 'SOF_SHMA_MGA': {
      const from = msOf(counts.mga?.start);
      const his = counts.mga?.hourMs ?? null;
      return from === null || his === null ? null : { unit: 'mga', rows: ['ALOT'], parts: [{ from, to: from + 3 * his, hours: 3, hourMs: his }] };
    }
    case 'SOF_SHMA_GRA':
      return hours(['NETZ'], [start, 3]);
    case 'SOF_TFILA':
      return hours(['NETZ'], [start, 4]);
    case 'CHATZOT':
      return hours(['NETZ', 'SHKIA'], [start, 6], [end, -6]);
    // The later of 30 minutes and half a halachic hour, as its sentence; Chabad's is always half an hour.
    case 'MINCHA_GEDOLA':
      return chabad || hourMs / 2 > HALF_HOUR_MS ? hours(['CHATZOT'], [(start + end) / 2, 0.5]) : clock('CHATZOT', (start + end) / 2, 30);
    case 'MINCHA_KETANA':
      return hours(['NETZ'], [start, 9.5]);
    case 'PLAG_GRA':
    case 'PLAG_HALACHA_BERURA':
      return hours(['SHKIA'], [end, -1.25]);
    case 'PLAG_YALKUT_YOSEF':
      return hours(['TZEIT'], [end + SEPHARDI_NIGHTFALL_HOURS * hourMs, -1.25]);
    case 'CANDLE_LIGHTING': {
      const sunset = chabad ? rowAt('SHKIA') : end;
      return sunset === null ? null : clock('SHKIA', sunset, -20);
    }
    case 'TZEIT':
      return community === 'sephardi' ? hours(['SHKIA'], [end, SEPHARDI_NIGHTFALL_HOURS]) : depth('SHKIA');
    case 'TZEIT_LECHUMRA':
      return hours(['SHKIA'], [end, 20 / 60]);
    // The second night's candles wait for the day's own end, so they are counted as it is.
    case 'SHABBAT_ENDS':
    case 'YOM_TOV_ENDS':
    case 'SHABBAT_YOM_TOV_ENDS':
    case 'CANDLE_LIGHTING_NOT_BEFORE':
      return community === 'sephardi' && counts.inIsrael ? clock('SHKIA', end, 30) : depth('SHKIA');
    case 'CHATZOT_HALAYLA': {
      const middle = msOf(counts.midnight);
      if (middle === null) return null;
      // The night runs to the next day's own start, as far after its middle as the sunset is before it.
      return { unit: 'night', rows: ['SHKIA', 'NETZ'], parts: [end, 2 * middle - end].map((from) => ({ from, to: middle, hours: 0, hourMs: HOUR_MS })) };
    }
    default:
      return null;
  }
}
