// The weather at the person's saved place, as the Mini App reads it (GET /api/home-weather): the answer's shape, the request
// and the home's dependency on it. The header shows today and the next days from it; the forecast sheet
// (app/[locale]/(app)/dashboard/ForecastSheet.tsx, spec docs/superpowers/specs/2026-12-01-full-forecast-design.md) shows all
// of it. Client-safe and pure apart from fetch: it imports nothing from src/services (the weather services are server only).
// The server words the conditions, the rain and the wind's direction; the client words the rest.
//
// Nothing here throws: a request that fails, or answers in a form this file does not know, reads as `failed`.

import { initDataHeaders } from '../read-init-data';
import { isDayKey } from './picker-model';

/**
 * One of MET's steps, from the one that holds the moment the server answered: an hour while MET gives hours (about two and
 * a half days), then a block of up to 6 hours. `time` is its start on the place's clock ('yyyy-MM-ddTHH:mm': its label is
 * `.slice(11, 16)`, its day `.slice(0, 10)`), `at` the same start as an instant (epoch ms), for dropping the steps that are
 * over. `temp` is the temperature at its start; a block's `low` and `high` are MET's lowest and highest over it (null for an
 * hour, and where MET gave none). `rain` is its millimetres worded (null when it rounds to 0); `icon` is a night form in
 * the dark.
 */
export interface HomeWeatherStep {
  at: number;
  time: string;
  hours: number;
  temp: number;
  low: number | null;
  high: number | null;
  rain: string | null;
  icon: string;
  condition: string;
}

/**
 * One day at the place, today first. `icon` and `condition` are the day's most notable weather (never a night form); `rain`
 * is the day's rain phrase ("rain 14:00–17:00, 3 mm"), null on a dry day; `sunrise` and `sunset` are 'HH:mm' on the place's
 * clock ('' where the sun does not rise or set); `uvMax` is null where MET gave no UV (after about two and a half days);
 * `windDir` is the wind's direction worded ("NE", "צמ״ז").
 */
export interface HomeWeatherDay {
  date: string;
  low: number;
  high: number;
  icon: string;
  condition: string;
  rain: string | null;
  sunrise: string;
  sunset: string;
  uvMax: number | null;
  windMax: number;
  windDir: string;
  humidity: number;
}

/** A sharav or a dust storm on a day: its severity, sharav's high (null for dust) and the hour it ends, when known (0–23 on the place's clock). */
export interface HomeWeatherWarning {
  kind: 'sharav' | 'dust';
  date: string;
  severity: 'mild' | 'moderate' | 'severe';
  high: number | null;
  until: number | null;
}

/**
 * The forecast at the person's saved place, in whole degrees Celsius, km/h and %. `place` is the place as the person typed it
 * (for their own screen; never in a log). `now`, `feelsLike`, `humidity`, `wind`, `windDir` and `uv` are the current step's.
 * `days` are today and up to 8 more (the header shows today and the next HEADER_DAYS); `steps` run from the step holding the
 * moment the server answered through the last day; `warnings` are in date order, sharav before dust on a day.
 */
export interface HomeWeather {
  place: string;
  now: number;
  feelsLike: number;
  humidity: number;
  wind: number;
  windDir: string;
  uv: number;
  days: HomeWeatherDay[];
  steps: HomeWeatherStep[];
  warnings: HomeWeatherWarning[];
}

/** The most days the server sends: today and 8 more (MET's nine). */
export const HOME_WEATHER_MAX_DAYS = 9;
/** How many days after today the header's strip has room for (the CSS drops the later ones that do not fit). */
export const HEADER_DAYS = 4;
/** The longest step MET gives, in hours. */
const MAX_STEP_HOURS = 6;

/** What a request came to: `weather` is null when the person has no place saved. */
export type HomeWeatherOutcome = { kind: 'ok'; weather: HomeWeather | null } | { kind: 'failed'; status: number | null };

/** The home's dependency for the weather, so a smoke can fake the request. */
export interface HomeWeatherApi {
  load: (userId: number, locale: string) => Promise<HomeWeatherOutcome>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isWhole = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
const isWholeOrNull = (value: unknown): boolean => value === null || isWhole(value);
const isText = (value: unknown): value is string => typeof value === 'string';
const isTextOrNull = (value: unknown): boolean => value === null || isText(value);
const WALL = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;
const CLOCK = /^(?:([01]\d|2[0-3]):[0-5]\d)?$/;
const SEVERITIES: readonly unknown[] = ['mild', 'moderate', 'severe'];
const KINDS: readonly unknown[] = ['sharav', 'dust'];

function isStep(value: unknown): value is HomeWeatherStep {
  return (
    isObject(value) &&
    typeof value.at === 'number' &&
    Number.isFinite(value.at) &&
    isText(value.time) &&
    WALL.test(value.time) &&
    isDayKey(value.time.slice(0, 10)) &&
    typeof value.hours === 'number' &&
    value.hours > 0 &&
    value.hours <= MAX_STEP_HOURS &&
    isWhole(value.temp) &&
    isWholeOrNull(value.low) &&
    isWholeOrNull(value.high) &&
    isTextOrNull(value.rain) &&
    isText(value.icon) &&
    isText(value.condition)
  );
}

function isDay(value: unknown): value is HomeWeatherDay {
  return (
    isObject(value) &&
    isText(value.date) &&
    isDayKey(value.date) &&
    isWhole(value.low) &&
    isWhole(value.high) &&
    isText(value.icon) &&
    isText(value.condition) &&
    isTextOrNull(value.rain) &&
    isText(value.sunrise) &&
    CLOCK.test(value.sunrise) &&
    isText(value.sunset) &&
    CLOCK.test(value.sunset) &&
    isWholeOrNull(value.uvMax) &&
    isWhole(value.windMax) &&
    isText(value.windDir) &&
    isWhole(value.humidity)
  );
}

function isWarning(value: unknown): value is HomeWeatherWarning {
  return (
    isObject(value) &&
    KINDS.includes(value.kind) &&
    isText(value.date) &&
    isDayKey(value.date) &&
    SEVERITIES.includes(value.severity) &&
    isWholeOrNull(value.high) &&
    (value.until === null || (isWhole(value.until) && value.until >= 0 && value.until <= 23))
  );
}

/** Every field the header and the sheet read, so a body that is not a forecast is a failure to show, not a crash. */
export function isHomeWeather(value: unknown): value is HomeWeather {
  return (
    isObject(value) &&
    isText(value.place) &&
    isWhole(value.now) &&
    isWhole(value.feelsLike) &&
    isWhole(value.humidity) &&
    isWhole(value.wind) &&
    isText(value.windDir) &&
    isWhole(value.uv) &&
    Array.isArray(value.days) &&
    value.days.length >= 1 &&
    value.days.length <= HOME_WEATHER_MAX_DAYS &&
    value.days.every(isDay) &&
    Array.isArray(value.steps) &&
    value.steps.every(isStep) &&
    Array.isArray(value.warnings) &&
    value.warnings.every(isWarning)
  );
}

/** The forecast. The init data goes in the header only; in a browser the session cookie rides along. user_id is the page's own. */
export async function fetchHomeWeather(userId: number, locale: string): Promise<HomeWeatherOutcome> {
  let res: Response;
  try {
    res = await fetch(`/api/home-weather?${new URLSearchParams({ user_id: String(userId), locale })}`, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: initDataHeaders(),
    });
  } catch (error) {
    console.error('[home-weather] the request did not reach the server:', error);
    return { kind: 'failed', status: null };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch (error) {
    console.error(`[home-weather] the answer (${res.status}) was not JSON:`, error);
  }
  if (res.status === 200 && isObject(body)) {
    if (body.weather === null) return { kind: 'ok', weather: null };
    if (isHomeWeather(body.weather)) return { kind: 'ok', weather: body.weather };
  }
  console.error(`[home-weather] the forecast was not delivered: status ${res.status}`);
  return { kind: 'failed', status: res.status };
}

export const REAL_HOME_WEATHER: HomeWeatherApi = { load: fetchHomeWeather };
