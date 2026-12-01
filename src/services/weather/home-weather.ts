// The weather at the person's place for the calendar home (GET /api/home-weather): the forecast reduced to what the header
// and the forecast sheet show (spec docs/superpowers/specs/2026-12-01-full-forecast-design.md). Server only (it reads the
// weather services); the shape is the client-safe src/lib/calendar-view/home-weather.ts's.

import type { BotMessages } from '../../lib/bot-messages';
import {
  HOME_WEATHER_MAX_DAYS,
  type HomeWeather,
  type HomeWeatherDay,
  type HomeWeatherStep,
  type HomeWeatherWarning,
} from '../../lib/calendar-view/home-weather';
import type { AirQualityData, WeatherData } from '../../types';
import { instantToWallTime } from '../../utils/wall-time';
import { detectDustStorm } from './dust-storm';
import { describeWeather, getWindDirectionLabel } from './forecast';
import { formatRainAmount, hasRain, rainPhrase } from './rain';
import { detectSharav } from './sharav';
import { weatherIconName } from './weather-icons';

const HOUR_MS = 3_600_000;

/** A number in whole units; Math.round(-0.4) is -0, and "-0°" is never shown. */
const whole = (value: number): number => Math.round(value) || 0;
const wholeOrNull = (value: number | null): number | null => (value === null ? null : whole(value));

/** What the answer is built for besides the forecast: the place's zone, the language of the words, the dust and the moment. */
export interface HomeWeatherContext {
  /** The place's zone (the one fetchWeather was asked with): the steps' night is read on its clock. */
  zone: string;
  language: string;
  /** fetchAirQuality's answer; null when it failed or has no data. */
  air: AirQualityData | null;
  /** The steps that ended at or before it are dropped. */
  now: Date;
}

type SunTimes = Map<string, { sunrise: string; sunset: string }>;

/**
 * Whether a step is in the dark: its middle, on the place's clock, is before its day's sunrise or at or after its sunset.
 * The middle's own day decides (a block from 21:00 to 03:00 is judged at midnight, against the next day's sunrise); past the
 * last day the step's own day stands in. A day with no sunrise or sunset ('', the polar day and night) counts as day.
 */
function isNight(at: number, hours: number, date: string, zone: string, sun: SunTimes): boolean {
  const middle = instantToWallTime(new Date(at + (hours * HOUR_MS) / 2), zone).slice(0, 16);
  const times = sun.get(middle.slice(0, 10)) ?? sun.get(date);
  if (!times || times.sunrise === '' || times.sunset === '') return false;
  return middle < times.sunrise || middle >= times.sunset;
}

function daysOf(weather: WeatherData, t: BotMessages, language: string): HomeWeatherDay[] {
  return (weather.daily ?? []).slice(0, HOME_WEATHER_MAX_DAYS).map((d) => ({
    date: d.date,
    low: whole(d.tempMin),
    high: whole(d.tempMax),
    icon: weatherIconName(d.weatherCode),
    condition: describeWeather(d.weatherCode, t),
    rain: hasRain(d) ? rainPhrase(d, t, language) : null,
    sunrise: d.sunrise.slice(11, 16),
    sunset: d.sunset.slice(11, 16),
    uvMax: wholeOrNull(d.uvIndexMax),
    windMax: whole(d.windSpeedMax),
    windDir: getWindDirectionLabel(d.windDirection, language),
    humidity: whole(d.humidity),
  }));
}

function stepsOf(weather: WeatherData, t: BotMessages, context: HomeWeatherContext, dates: ReadonlySet<string>): HomeWeatherStep[] {
  const hourly = weather.hourly;
  if (!hourly) return [];
  const sun: SunTimes = new Map((weather.daily ?? []).map((d) => [d.date, { sunrise: d.sunrise, sunset: d.sunset }]));
  const nowMs = context.now.getTime();
  const steps: HomeWeatherStep[] = [];
  hourly.time.forEach((time, i) => {
    const date = time.slice(0, 10);
    const at = hourly.at[i];
    const hours = hourly.hours[i];
    if (!dates.has(date) || at + hours * HOUR_MS <= nowMs) return;
    const code = hourly.weatherCode[i];
    const mm = hourly.precipitation[i];
    steps.push({
      at,
      time,
      hours,
      temp: whole(hourly.temperature[i]),
      low: wholeOrNull(hourly.min[i]),
      high: wholeOrNull(hourly.max[i]),
      // The step's millimetres are already at one decimal: 0.04 is 0, no rain worth a number
      rain: mm > 0 ? formatRainAmount(mm, t, context.language) : null,
      icon: weatherIconName(code, isNight(at, hours, date, context.zone, sun)),
      condition: describeWeather(code, t),
    });
  });
  return steps;
}

/**
 * The air data from the place's current hour on: today's dust storm is the one still ahead (its severity and the hour it
 * clears are read from the hours left), never one that cleared this morning. fetchAirQuality reads from today's 00:00.
 */
function airFromThisHour(air: AirQualityData | null, nowWall: string): AirQualityData | null {
  if (!air) return null;
  const hourStart = `${nowWall.slice(0, 13)}:00`;
  const first = air.hourly.time.findIndex((time) => time >= hourStart);
  if (first === -1) return null;
  return { hourly: { time: air.hourly.time.slice(first), pm10: air.hourly.pm10.slice(first), dust: air.hourly.dust.slice(first) } };
}

/**
 * The sharav (from the forecast) and the dust storms (from the air data still ahead) on the days shown, in date order,
 * sharav first on a day. A sharav today whose break hour has come is over and left out.
 */
function warningsOf(weather: WeatherData, air: AirQualityData | null, dates: ReadonlySet<string>, context: HomeWeatherContext): HomeWeatherWarning[] {
  const nowWall = instantToWallTime(context.now, context.zone).slice(0, 16);
  const today = nowWall.slice(0, 10);
  const hour = Number(nowWall.slice(11, 13));
  const sharav: HomeWeatherWarning[] = detectSharav(weather)
    .filter((s) => dates.has(s.date) && !(s.date === today && s.sharavBreakHour !== undefined && s.sharavBreakHour <= hour))
    .map((s) => ({ kind: 'sharav', date: s.date, severity: s.severity, high: whole(s.tempMax), until: s.sharavBreakHour ?? null }));
  const dust: HomeWeatherWarning[] = detectDustStorm(airFromThisHour(air, nowWall))
    .filter((d) => dates.has(d.date))
    .map((d) => ({ kind: 'dust', date: d.date, severity: d.severity, high: null, until: d.clearingHour ?? null }));
  return [...sharav, ...dust].sort((a, b) => (a.date === b.date ? (a.kind === b.kind ? 0 : a.kind === 'sharav' ? -1 : 1) : a.date < b.date ? -1 : 1));
}

/**
 * The forecast as the home shows it: the current step, today and up to eight more days, every step from the one holding
 * `now` through the last day, and the warnings on those days. The words (conditions, rain, the wind's direction) are in
 * the language of `t` and `context.language`; the place is the person's text, trimmed (it goes to their own screen, never
 * to a log). Throws when the forecast has no days (mapMetForecast always gives today; the route answers it as no forecast).
 */
export function homeWeatherOf(weather: WeatherData, t: BotMessages, place: string, context: HomeWeatherContext): HomeWeather {
  const days = daysOf(weather, t, context.language);
  if (days.length === 0) throw new Error('the forecast has no days');
  const dates = new Set(days.map((d) => d.date));
  return {
    place: place.trim(),
    now: whole(weather.current.temperature),
    feelsLike: whole(weather.current.feelsLike),
    humidity: whole(weather.current.humidity),
    wind: whole(weather.current.windSpeed),
    windDir: getWindDirectionLabel(weather.current.windDirection, context.language),
    uv: whole(weather.current.uvIndex),
    days,
    steps: stepsOf(weather, t, context, dates),
    warnings: warningsOf(weather, context.air, dates, context),
  };
}
