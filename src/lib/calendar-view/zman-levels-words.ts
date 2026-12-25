// The words of the zmanim screen that are not a zman's own (the copy is calendarHome.zmanim.levels.*, with the home's existing
// "Tomorrow", Retry and failed-load line): the labels of the arrows and the controls, and how far a zman is from a
// moment ("in 1 h 58 min", "12 h 59 min ago", "now", another day by its name). Spec:
// docs/superpowers/specs/2026-12-25-zmanim-levels-design.md §2. The zmanim's names and sentences are zman-words.ts and zman-how.ts.
//
// A span of time is worded here and nowhere else: Hebrew has its one, two and many ("שעה", "שעתיים", "5 שעות"), joins the two parts
// with an "and" that takes a hyphen before a number ("ו־58 דקות", but "ודקה"), and Russian binds the number to its unit with a
// no-break space; the messages do all of it, so no language is spelled in code.
//
// Client-safe and pure apart from the translation function it is given; minutes are the minutes a clock shows.

import { daysBetween, instantDay, intlLocale } from './format';
import type { ZmanWordsT } from './zman-words';

const MINUTE_MS = 60_000;
const DAY_MINUTES = 1440;

/** A length of time as hours and minutes, rounded to the minute: "2 h 27 min", "21 min", "less than a minute". */
export function spanWords(t: ZmanWordsT, seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds / 60)) : 0;
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  const h = hours ? t('zmanim.levels.span.hours', { count: hours }) : '';
  const m = minutes ? t('zmanim.levels.span.minutes', { count: minutes }) : '';
  if (h && m) return t(minutes === 1 ? 'zmanim.levels.span.hoursAndOneMinute' : 'zmanim.levels.span.hoursAndMinutes', { hours: h, minutes: m });
  return h || m || t('zmanim.levels.span.lessThanMinute');
}

/** `ms` as the whole minute the clock shows. */
const clockMinute = (ms: number): number => Math.floor(ms / MINUTE_MS);

/** "In 1 h 58 min": the zman at `atMs` is ahead of `fromMs`, counted from the minutes a clock shows, so two clocks always add up. */
export function untilWords(t: ZmanWordsT, atMs: number, fromMs: number): string {
  const minutes = Math.max(0, clockMinute(atMs) - clockMinute(fromMs));
  return minutes === 0 ? t('zmanim.levels.distance.inLessThanMinute') : t('zmanim.levels.distance.in', { span: spanWords(t, minutes * 60) });
}

/**
 * How far a zman is from the moment shown, either way: "in 2 h 5 min", "12 h 59 min ago", "now" within the same minute, and a
 * day or more away the day it falls on by the person's zone's own dates ("tomorrow", "in 3 days", "yesterday").
 */
export function distanceWords(t: ZmanWordsT, locale: string, tz: string, atMs: number, fromMs: number): string {
  const minutes = clockMinute(atMs) - clockMinute(fromMs);
  if (Math.abs(minutes) >= DAY_MINUTES) {
    const days = daysBetween(instantDay(new Date(fromMs).toISOString(), tz) ?? '', instantDay(new Date(atMs).toISOString(), tz) ?? '');
    if (Number.isFinite(days) && days !== 0) return new Intl.RelativeTimeFormat(intlLocale(locale), { numeric: 'auto' }).format(days, 'day');
  }
  if (minutes > 0) return untilWords(t, atMs, fromMs);
  if (minutes === 0) return t('zmanim.levels.distance.now');
  return t('zmanim.levels.distance.ago', { span: spanWords(t, -minutes * 60) });
}

/** Everything the zmanim screen says that is not a zman's name, in the person's language and zone. */
export interface ZmanLevelsWords {
  /** The two arrows' labels, the opening one and the closing one, at each level. */
  arrows: { openWheel: string; openCircle: string; backToList: string; backToWheel: string };
  backToNow: string;
  /** The sun's label for a screen reader, and "The sun at" for its time. */
  sun: { label: string; at: string };
  pickDate: string;
  /** The label of the Watch or Study group. */
  viewGroup: string;
  views: { watch: string; study: string };
  tomorrow: string;
  retry: string;
  /** The short line at an edge whose days did not load (with `retry` beside it). */
  edgeFailed: string;
  /** "less than a minute", "2 h 27 min", from seconds. */
  span: (seconds: number) => string;
  /** "in 1 h 58 min" always. */
  until: (atMs: number, fromMs: number) => string;
  /** "in 1 h 58 min", "12 h 59 min ago", "now", "tomorrow". */
  distance: (atMs: number, fromMs: number) => string;
}

/** The words of the screen, from the home's translator (`useTranslations('calendarHome')`). */
export function zmanLevelsWords(t: ZmanWordsT, locale: string, tz: string): ZmanLevelsWords {
  return {
    arrows: { openWheel: t('zmanim.levels.arrows.openWheel'), openCircle: t('zmanim.levels.arrows.openCircle'), backToList: t('zmanim.levels.arrows.backToList'), backToWheel: t('zmanim.levels.arrows.backToWheel') },
    backToNow: t('zmanim.levels.backToNow'),
    sun: { label: t('zmanim.levels.sun.label'), at: t('zmanim.levels.sun.at') },
    pickDate: t('zmanim.levels.pickDate'),
    viewGroup: t('zmanim.levels.viewGroup'),
    views: { watch: t('zmanim.levels.views.watch'), study: t('zmanim.levels.views.study') },
    tomorrow: t('agenda.tomorrow'),
    retry: t('actions.retry'),
    edgeFailed: t('zmanimList.failedTitle'),
    span: (seconds) => spanWords(t, seconds),
    until: (atMs, fromMs) => untilWords(t, atMs, fromMs),
    distance: (atMs, fromMs) => distanceWords(t, locale, tz, atMs, fromMs),
  };
}
