// How a zman is counted, in words (the copy is calendarHome.zmanim.levels.*): the one place that picks a zman's sentence for
// the zmanim screen's wheel and circle, and the line under the circle. Spec:
// docs/superpowers/specs/2026-12-25-zmanim-levels-design.md §4.
//
// Read by the zmanim screen (app/[locale]/(app)/dashboard) when its wheel and circle are built, the next step of that spec;
// until then nothing on a screen uses this file or its messages.
//
// It takes facts and holds no astronomy: the server says what the day is counted by (ZmanimDayCounts, beside each day of
// GET /api/zmanim's range), and the rules are src/services/zmanim/sets.ts, server only. A sentence states the set's own
// rule, so a changed set needs a changed sentence: scripts/smoke-zman-sentences.ts reads each one back and compares.
//
// Client-safe and pure apart from the translation function it is given.

import { intlLocale } from './format';
import { zmanRowName, type ZmanWordsT } from './zman-words';
import type { ZmanimDayCounts, ZmanimListResponse, ZmanimListRow } from './zmanim-list';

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
