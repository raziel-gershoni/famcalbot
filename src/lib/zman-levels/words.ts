// Every word the drawing shows or says to a screen reader, as functions it is given: the drawing holds no text of its own.
// `drawingWords` makes them from the messages, through the one place each kind of word has (zman-words.ts, zman-how.ts,
// zman-levels-words.ts, format.ts, hebrew-date.ts).

import { formatDayLong, formatTime, intlLocale } from '../calendar-view/format';
import { hebrewFullDate } from '../calendar-view/hebrew-date';
import type { DayKey } from '../calendar-view/types';
import { hourMinutes, zmanDayLine, zmanSentence, zmanShortName, type ZmanDayFacts } from '../calendar-view/zman-how';
import { zmanLevelsWords } from '../calendar-view/zman-levels-words';
import { fastName, zmanRowName, type ZmanWordsT } from '../calendar-view/zman-words';
import type { ZmanimCountedDay, ZmanimListRow } from '../calendar-view/zmanim-list';

export interface DrawingWords {
  /** The screen's title: "Today's zmanim" on today, "Zmanim" on another day. */
  title: (today: boolean) => string;
  /** The place and the community under it; and, where they can be changed there, the end of it that a narrow line never cuts, and what a press does, for a screen reader. */
  place: string;
  placeEnd?: string;
  changePlace?: string;
  /** A day's name ("Thursday, 24 December") and its Hebrew date. */
  dayName: (day: DayKey) => string;
  hebrewDate: (day: DayKey) => string;
  /** A time on the days' clock, 24 h: "05:36". Epoch ms. */
  clock: (ms: number) => string;

  /** A zman's full name, its short one for the circle, and the fast that begins or ends at it. */
  name: (row: ZmanimListRow) => string;
  shortName: (row: ZmanimListRow) => string;
  fast: (mark: 'begins' | 'ends') => string;
  /** A row the sun does not make that day. */
  noTime: string;

  /** How a zman is counted, in one sentence; null where there is none. */
  sentence: (key: string, day: ZmanimCountedDay) => string | null;
  /** The line under the circle: from where to where the 12 hours run, or the Magen Avraham's day while his Shema is chosen. */
  dayLine: (chosen: string | null, day: ZmanimCountedDay) => string;
  /** "Today each hour lasts 50.5 minutes." */
  hourLength: (day: ZmanimCountedDay, today: boolean) => string;
  halachicMinute: string;
  hints: { tap: string; swipe: string };

  /** In the middle on another day: "A halachic hour on this day", 50.5, "min". */
  hourLabel: string;
  hourMinutes: (ms: number) => string;
  minutesUnit: string;
  /** "From sunrise to sunset", 10:04, "h"; and both in one ("10 h 4 min", a line break, "from sunrise to sunset"). */
  dayLength: string;
  hoursUnit: string;
  dayLengthLine: (minutes: number) => string;

  /** "In 1 h 58 min": a zman ahead of the moment shown. Epoch ms, both. */
  until: (atMs: number, fromMs: number) => string;
  /** How far a zman is from a moment, either way: also "3 min ago", "now", "tomorrow". */
  distance: (atMs: number, fromMs: number) => string;
  /** How far a day is from today: "yesterday", "in 3 days". */
  inDays: (days: number) => string;
  /** "Tomorrow, dawn": after the day's last zman the next one is tomorrow's. */
  tomorrow: (name: string) => string;

  /** The circle's two views and the name of the switch between them. */
  views: { watch: string; study: string; label: string };
  /** What each arrow does, for a screen reader. */
  arrows: { openWheel: string; openDay: string; backToList: string; backToWheel: string };
  backToNow: string;
  /** The sun, for a screen reader, and the title of the middle while it is moved by hand ("The sun at"). */
  sun: string;
  sunAt: string;
  /** The date over the list is a button that opens the picker. */
  pickDate: (dayName: string) => string;
  /** At an edge of the list more days are on their way, or did not load, and the button beside that. */
  edgeLoading: string;
  edgeFailed: string;
  retry: string;
}

export const lower = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

/** What a sentence is picked by; null for a day with nothing to count from. */
const factsOf = (day: ZmanimCountedDay): ZmanDayFacts | null => (day.counts ? { community: day.community, ...day.counts } : null);

/**
 * The words from the home's translator (`useTranslations('calendarHome')`). `place` is the line under the title ("Tel Aviv · Sephardi"),
 * `changePlace` what a press on it does and `placeEnd` its end that is never cut, the custom (none on the home's screen, where it is no button); `hebrewMonths` are the Hebrew months after a day where the
 * language declines them (Russian, calendarHome.hebrewMonthGenitive).
 */
export function drawingWords(t: ZmanWordsT, locale: string, tz: string, more: { place: string; placeEnd?: string; changePlace?: string; hebrewMonths?: readonly string[] }): DrawingWords {
  const levels = zmanLevelsWords(t, locale, tz);
  const relative = new Intl.RelativeTimeFormat(intlLocale(locale), { numeric: 'auto' });
  return {
    title: (today) => t(today ? 'zmanimList.title' : 'zmanimList.titleOther'),
    place: more.place,
    placeEnd: more.placeEnd,
    changePlace: more.changePlace,
    dayName: (day) => formatDayLong(day, locale),
    hebrewDate: (day) => hebrewFullDate(day, locale, more.hebrewMonths),
    clock: (ms) => formatTime(new Date(ms).toISOString(), tz, locale),
    name: (row) => zmanRowName(t, row),
    shortName: (row) => zmanShortName(t, row),
    fast: (mark) => fastName(t, mark),
    noTime: t('zmanimList.noTime'),
    sentence: (key, day) => {
      const facts = factsOf(day);
      return facts && zmanSentence(t, key, facts);
    },
    dayLine: (chosen, day) => {
      const facts = factsOf(day);
      return facts ? zmanDayLine(t, chosen, facts, locale) : '';
    },
    hourLength: (day, today) => {
      const ms = day.counts?.hourMs ?? null;
      return ms === null ? '' : t(`zmanim.levels.lines.${today ? 'hourToday' : 'hourOtherDay'}`, { minutes: hourMinutes(ms, locale) });
    },
    halachicMinute: t('zmanim.levels.lines.halachicMinute'),
    hints: { tap: t('zmanim.levels.hints.tap'), swipe: t('zmanim.levels.hints.swipe') },
    hourLabel: t('zmanim.levels.lines.hourLabel'),
    hourMinutes: (ms) => hourMinutes(ms, locale),
    minutesUnit: t('zmanim.levels.units.minutes'),
    dayLength: t('zmanim.levels.lines.dayLength'),
    hoursUnit: t('zmanim.levels.units.hours'),
    dayLengthLine: (minutes) => `${levels.span(minutes * 60)}\n${lower(t('zmanim.levels.lines.dayLength'))}`,
    until: levels.until,
    distance: levels.distance,
    inDays: (days) => relative.format(days, 'day'),
    tomorrow: (name) => `${levels.tomorrow}, ${lower(name)}`,
    views: { ...levels.views, label: levels.viewGroup },
    arrows: { openWheel: levels.arrows.openWheel, openDay: levels.arrows.openCircle, backToList: levels.arrows.backToList, backToWheel: levels.arrows.backToWheel },
    backToNow: levels.backToNow,
    sun: levels.sun.label,
    sunAt: levels.sun.at,
    pickDate: (dayName) => `${levels.pickDate}: ${dayName}`,
    edgeLoading: t('zmanimList.loading'),
    edgeFailed: levels.edgeFailed,
    retry: levels.retry,
  };
}
