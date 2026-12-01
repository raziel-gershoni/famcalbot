// What the forecast sheet and the header's warning lines read from the weather answer (src/lib/calendar-view/home-weather.ts),
// spec docs/superpowers/specs/2026-12-01-full-forecast-design.md. Pure and client-safe: every time is read from a step's
// wall text or its instant, never through the device's zone.

import type { HomeWeather, HomeWeatherStep, HomeWeatherWarning } from './home-weather';

const HOUR_MS = 3_600_000;
/** How old the held answer may be when the sheet opens before the home asks again in the background. */
export const FORECAST_STALE_MS = 15 * 60_000;

/** The steps not over at `nowMs`: the one holding it and every later one (a step ending exactly then is over). */
export function liveSteps(steps: readonly HomeWeatherStep[], nowMs: number): HomeWeatherStep[] {
  return steps.filter((step) => step.at + step.hours * HOUR_MS > nowMs);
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

/** Today's and tomorrow's warnings as the header and the sheet's top name them: at most one per kind, the earlier day's, sharav first. */
export function nearWarnings(weather: HomeWeather): HomeWeatherWarning[] {
  const near = weather.days.slice(0, 2).map((day) => day.date);
  const pick = (kind: HomeWeatherWarning['kind']) => weather.warnings.filter((w) => w.kind === kind && near.includes(w.date)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))[0];
  return [pick('sharav'), pick('dust')].filter((w): w is HomeWeatherWarning => w !== undefined);
}

/** The warnings on a day after tomorrow, shown in that day's own row in the sheet. */
export function laterWarnings(weather: HomeWeather, date: string): HomeWeatherWarning[] {
  const near = weather.days.slice(0, 2).map((day) => day.date);
  return near.includes(date) ? [] : weather.warnings.filter((w) => w.date === date);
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
