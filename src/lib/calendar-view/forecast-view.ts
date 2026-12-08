// What the forecast sheet and the header's warning lines read from the weather answer (src/lib/calendar-view/home-weather.ts),
// spec docs/superpowers/specs/2026-12-01-full-forecast-design.md. Pure and client-safe: every time is read from a step's
// wall text or its instant, never through the device's zone.

import type { HomeWeather, HomeWeatherStep, HomeWeatherWarning } from './home-weather';
import { addDaysToKey } from './store';

const HOUR_MS = 3_600_000;
/** How old the held answer may be when the sheet opens before the home asks again in the background. */
export const FORECAST_STALE_MS = 15 * 60_000;

/** The steps not over at `nowMs`: the one holding it and every later one (a step ending exactly then is over). */
export function liveSteps(steps: readonly HomeWeatherStep[], nowMs: number): HomeWeatherStep[] {
  return steps.filter((step) => step.at + step.hours * HOUR_MS > nowMs);
}

/**
 * The weather now, one rule for the header and the sheet: the step holding `nowMs` (the first one not over; its icon has the
 * night form), and its icon and condition; with every step over, today's icon and condition (owner 2026-12-08: the icon
 * beside the temperature now is the weather now, today's sits beside the low-high).
 */
export function nowLook(weather: HomeWeather, nowMs: number): { step: HomeWeatherStep | undefined; icon: string; condition: string } {
  const step = liveSteps(weather.steps, nowMs)[0];
  const today = weather.days[0];
  return { step, icon: step?.icon ?? today.icon, condition: step?.condition ?? today.condition };
}

/** The sheet's hour row: the leading run of hourly steps (MET's hours, before its 6-hour blocks begin). */
export function hourRow(steps: readonly HomeWeatherStep[]): HomeWeatherStep[] {
  const firstBlock = steps.findIndex((step) => step.hours !== 1);
  return firstBlock === -1 ? [...steps] : steps.slice(0, firstBlock);
}

/** A day's steps, in order: those that start on it on the place's clock. */
export function stepsOfDay(steps: readonly HomeWeatherStep[], date: string): HomeWeatherStep[] {
  return steps.filter((step) => step.time.slice(0, 10) === date);
}

/** A step's start as 'HH:mm' on the place's clock (from its wall text, never through a zone). */
export function stepClock(step: HomeWeatherStep): string {
  return step.time.slice(11, 16);
}

/**
 * Whether a warning today has ended by `nowMs`: its end hour ("until 15:00") has come, read as the instant of the step that
 * starts then on the place's clock (an end before the answer's first step was already over when it was made). A warning
 * with no end hour, or on another day, has not.
 */
export function warningEnded(warning: HomeWeatherWarning, weather: HomeWeather, nowMs: number): boolean {
  if (warning.until === null || warning.date !== weather.days[0]?.date) return false;
  const end = `${warning.date}T${untilLabel(warning.until)}`;
  const step = weather.steps.find((s) => s.time === end);
  if (step) return step.at <= nowMs;
  const first = weather.steps[0];
  return first !== undefined && end < first.time;
}

/** The instant the next of today's warnings ends after `nowMs` (so the home can drop its line then), or null. */
export function nextWarningEnd(weather: HomeWeather, nowMs: number): number | null {
  let next: number | null = null;
  for (const warning of weather.warnings) {
    if (warning.until === null || warning.date !== weather.days[0]?.date) continue;
    const step = weather.steps.find((s) => s.time === `${warning.date}T${untilLabel(warning.until as number)}`);
    if (step && step.at > nowMs && (next === null || step.at < next)) next = step.at;
  }
  return next;
}

/**
 * When the header's weather next changes after `nowMs`: the end of the step holding it (the weather now moves on to the
 * next step's icon, condition and temperature) or one of today's warnings ending, whichever is first; null when neither is
 * ahead. The home moves its clock on then, so a home left open keeps the weather now current without asking again.
 */
export function nextWeatherChange(weather: HomeWeather, nowMs: number): number | null {
  const step = liveSteps(weather.steps, nowMs)[0];
  const stepEnd = step ? step.at + step.hours * HOUR_MS : null;
  const warningEnd = nextWarningEnd(weather, nowMs);
  if (stepEnd === null) return warningEnd;
  return warningEnd === null ? stepEnd : Math.min(stepEnd, warningEnd);
}

const isNear = (weather: HomeWeather, warning: HomeWeatherWarning): boolean => weather.days.slice(0, 2).some((day) => day.date === warning.date);
const inOrder = (a: HomeWeatherWarning, b: HomeWeatherWarning): number => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.kind === b.kind ? 0 : a.kind === 'sharav' ? -1 : 1);

/** Every warning today and tomorrow not yet over at `nowMs`, in date order, sharav first on a day: the sheet's top lines. */
export function topWarnings(weather: HomeWeather, nowMs: number): HomeWeatherWarning[] {
  return weather.warnings.filter((w) => isNear(weather, w) && !warningEnded(w, weather, nowMs)).sort(inOrder);
}

/** The header's quiet lines: of topWarnings, one per kind, the earlier day's, sharav first. */
export function nearWarnings(weather: HomeWeather, nowMs: number): HomeWeatherWarning[] {
  const top = topWarnings(weather, nowMs);
  return [top.find((w) => w.kind === 'sharav'), top.find((w) => w.kind === 'dust')].filter((w): w is HomeWeatherWarning => w !== undefined);
}

/** The warnings on a day after tomorrow, shown in that day's own row in the sheet. */
export function laterWarnings(weather: HomeWeather, date: string): HomeWeatherWarning[] {
  return weather.days.slice(0, 2).some((day) => day.date === date) ? [] : weather.warnings.filter((w) => w.date === date).sort(inOrder);
}

/** Whether the held answer, received at `receivedAt`, is old enough to ask again when the sheet opens. */
export function isStale(receivedAt: number, nowMs: number): boolean {
  return nowMs - receivedAt > FORECAST_STALE_MS;
}

/** A warning's end hour as 'HH:00'. */
export function untilLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

/** The calendarHome.forecast translator, as next-intl gives it (a smoke can pass a plain one). */
export type ForecastT = (key: string, values?: Record<string, string | number>) => string;

/**
 * A warning in words: "Severe sharav today", "Mild dust storm tomorrow", or the hazard alone on a later day (its own row in
 * the sheet names the day); sharav's high in brackets when `withHigh`, then ", until 15:00" when the end hour is known.
 */
export function warningWords(t: ForecastT, warning: HomeWeatherWarning, weather: HomeWeather, withHigh: boolean): string {
  const hazard = t('hazard', { kind: warning.kind, severity: warning.severity });
  let text = warning.date === weather.days[0]?.date ? t('warningToday', { hazard }) : warning.date === weather.days[1]?.date ? t('warningTomorrow', { hazard }) : hazard;
  if (withHigh && warning.high !== null) text = t('warningHigh', { warning: text, high: warning.high });
  if (warning.until !== null) text = t('warningUntil', { warning: text, time: untilLabel(warning.until) });
  return text;
}

/** Today, tomorrow and the day after tomorrow by the answer's today (days[0], a plain date at the place); null for a later day. */
export type NearDay = 'today' | 'tomorrow' | 'dayAfter';
export function nearDayOf(date: string, today: string): NearDay | null {
  if (date === today) return 'today';
  if (date === addDaysToKey(today, 1)) return 'tomorrow';
  if (date === addDaysToKey(today, 2)) return 'dayAfter';
  return null;
}

/**
 * A day named as people say it (owner 2026-12-01: "use natural language like tomorrow, מחרתיים"): "Today", "Tomorrow" and
 * "The day after tomorrow" in the person's language, a later day by `weekday` (its weekday, long or short as the place asks).
 */
export function dayWords(t: ForecastT, date: string, today: string, weekday: string): string {
  const near = nearDayOf(date, today);
  return near ? t(near) : weekday;
}
