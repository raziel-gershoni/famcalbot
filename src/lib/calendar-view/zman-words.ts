// The words of a reminder by zman, in one place (the copy is calendarHome.zmanim.*): the editor's picker names a zman
// with its opinion ("Latest time for Shema (GRA)"), and the home's row and the item sheet word the whole rule
// ("10 min before the latest time for Shema (GRA)"). Names follow the owner's luach terms; a zman's name and its
// opinion are always together. A name after "before" and "after" is its own copy (calendarHome.zmanim.namesAfter):
// Russian declines it.
//
// Client-safe and pure apart from the translation function it is given.

import type { ZmanOpinion, ZmanSpecValue } from './zman-spec';

/**
 * A translator over calendarHome, by its shape: useTranslations('calendarHome') in the Mini App, getTranslations({ locale,
 * namespace: 'calendarHome' }) on a server page and createTranslator in the bot all fit.
 */
export type ZmanWordsT = (key: string, values?: Record<string, string | number>) => string;

/** A zman's name with the opinion it is counted by, as a list names it. */
export function zmanName(t: ZmanWordsT, key: string, opinion: ZmanOpinion | null, afterOffset = false): string {
  const name = t(afterOffset ? `zmanim.namesAfter.${key}` : `zmanim.names.${key}`);
  return opinion ? t('zmanim.withOpinion', { name, opinion: t(`zmanim.opinions.${opinion}`) }) : name;
}

/**
 * A rule in words: "10 min before the latest time for Shema (GRA)", "Plag hamincha (Halacha Berura)" with no offset,
 * "2 halachic hours after sunrise". `opinion` is the one the person's set names the zman with (the DTO's and the
 * editor info's); it is ignored for halachic hours.
 */
export function zmanRuleWords(t: ZmanWordsT, spec: ZmanSpecValue, opinion: ZmanOpinion | null): string {
  const minutes = Math.abs(spec.offsetMin);
  if (minutes === 0) return 'zman' in spec ? zmanName(t, spec.zman, opinion) : t('zmanim.hours', { count: spec.halachicHours });
  const name = 'zman' in spec ? zmanName(t, spec.zman, opinion, true) : t('zmanim.hoursAfter', { count: spec.halachicHours });
  return t(spec.offsetMin < 0 ? 'zmanim.before' : 'zmanim.after', { minutes, name });
}

/** A fast's start or end by its name (calendarHome.zmanimList.fastBegins / fastEnds): the line a fast's row carries. */
export function fastName(t: ZmanWordsT, fast: 'begins' | 'ends'): string {
  return t(fast === 'begins' ? 'zmanimList.fastBegins' : 'zmanimList.fastEnds');
}

/**
 * A row as one line names it (the header's two zman lines): a row a fast begins or ends at by the fast, the thing a person
 * looks for that day at that minute (spec docs/superpowers/specs/2026-12-20-fast-times-design.md); any other by zmanRowName.
 */
export function zmanLineName(t: ZmanWordsT, row: { key: string; opinion: ZmanOpinion | null; fast?: 'begins' | 'ends' }): string {
  return row.fast ? fastName(t, row.fast) : zmanRowName(t, row);
}

/**
 * A row of a day's zmanim list by its name (the sun sheet, the city pages and /api/v1/*, so a row is named one way
 * everywhere): a window row by its own message (calendarHome.zmanimList.*), any other zman by its name and opinion.
 */
export function zmanRowName(t: ZmanWordsT, row: { key: string; opinion: ZmanOpinion | null }): string {
  switch (row.key) {
    case 'SHABBAT_ENDS':
      return t('zmanimList.shabbatEnds');
    case 'YOM_TOV_ENDS':
      return t('zmanimList.yomTovEnds');
    case 'SHABBAT_YOM_TOV_ENDS':
      return t('zmanimList.shabbatYomTovEnds');
    case 'CANDLE_LIGHTING_NOT_BEFORE':
      return t('zmanimList.candlesNotBefore');
    default:
      return zmanName(t, row.key, row.opinion);
  }
}
