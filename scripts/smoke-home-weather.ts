// Smoke test for the weather in the calendar home: homeWeatherOf (src/services/weather/home-weather.ts), GET
// /api/home-weather (app/api/home-weather/route.ts), the header's block (HomeHeader.tsx, CSS in home-shell.ts) and the
// client's request (src/lib/calendar-view/home-weather.ts). The forecast sheet is smoke-forecast-sheet.ts's; the home's
// wiring (when it asks, the midnight re-ask, the failure) is smoke-calendar-home-render.ts's #126w and #126x.
//
// What it pins:
//   a. homeWeatherOf: exactly its keys, whole numbers (.5 rounds up, as Math.round does), never "-0"; today is days[0] with
//      its own code's icon and condition (in the language of the messages given), up to 9 days, each with the rain phrase
//      (rain.ts's) or null, the sun times as HH:mm, the UV or null, the wind and its direction worded; no days throws; the
//      place as typed (trimmed); the one icon mapping (weatherIconName) and its night forms;
//   b. the steps of MET's Tel Aviv answer (from the one holding the moment, hour by hour, then 6-hour blocks with MET's own
//      low and high, through the ninth day), the steps that are over dropped, the night rule (the step's middle against its
//      day's sun, on the place's clock, the same under three process zones), the warnings (the sharav and dust detectors'
//      findings on the days shown); the route: no place saved is { weather: null } with no zone or forecast call; a
//      forecast answers exactly the answer's keys, in the person's language (a locale of no app is English), with the
//      place only in `place` and no coordinates anywhere in the JSON, the forecast and the dust asked at the place's own
//      zone; a dust read that throws still answers, with one placeless line; a forecast that throws is 502
//      { error: 'no_forecast' } and no console line or captured field holds the place, the coordinates or the error's own
//      message; no auth is 401;
//   c. HomeHeader in Hebrew (and the other languages): the role="img" block with its label (the place and each day), the
//      place line, 22° and 15°–24° inside <bdi dir="ltr">, the days strip in order, the ghost while it loads, nothing for
//      null or absent, the four buttons unchanged; the CSS (the block adds nothing to the side column's width, the strip
//      drops the days that do not fit); the icon beside the temperature is the weather now (nowLook) and today's is small
//      beside the low–high; the narrow header's corner (four buttons under 348 px) and its CSS;
//   d. fetchHomeWeather and isHomeWeather: an answer of another shape (a bad day, step or warning, a fraction, ten days, no
//      days), a 502 and a network error read as `failed` and never throw;
//   e. the weekday of a forecast column (formatForecastWeekday), the same under three process zones.
// No network, no database, no Redis. Run with the fake env (scripts/ci-smokes.sh shows it):
//   npx tsx scripts/smoke-home-weather.ts

import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement, type ComponentProps, type ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

const ROOT = path.resolve(__dirname, '..');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];

async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, reason: err instanceof Error ? err.message : String(err) });
  }
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const show = (value: unknown): string => JSON.stringify(value);

process.env.TELEGRAM_BOT_TOKEN ||= 'test';
process.env.SESSION_SECRET ||= 'test-session-secret';
process.env.CRON_SECRET ||= 'test-cron';
process.env.ENCRYPTION_KEY ||= '0'.repeat(64);

const nodeRequire = createRequire(__filename);
const Module = nodeRequire('module');
// @hebcal/core is ESM-only and tsx loads src/ as CommonJS: point it at its ESM build before the module under test loads.
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request: string, ...rest: unknown[]) {
  if (request === '@hebcal/core') return path.resolve(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, ...rest);
};

type Locale = 'en' | 'he' | 'ru';
const messages: Record<Locale, Row> = {
  en: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/en.json'), 'utf8')),
  he: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/he.json'), 'utf8')),
  ru: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/ru.json'), 'utf8')),
};

// ---- Fakes: Prisma (the user table), Redis, error capture, the rate limiter, the zone and the forecast ----

// A place and coordinates that must never come out of the server in a log, a report or an answer.
const PLACE = 'Zzyzx Fakeplace';
const LAT = '12.3456';
const LON = '65.4321';
const SECRETS = [PLACE, 'Zzyzx', LAT, LON, '12.35', '65.43', '12.3', '65.4'];

const users = new Map<number, Row>();
const captured: { ctx: string; extra: Row | undefined; message: string }[] = [];
const consoleLines: string[] = [];
const zoneCalls: string[] = [];
const forecastCalls: { location: string; zone: string }[] = [];
let forecastFails: (() => unknown) | null = null;
let forecast: Row = {};
const airCalls: { location: string; zone: string }[] = [];
let airFails: (() => unknown) | null = null;
let air: Row | null = null;
const PLACE_ZONE = 'Asia/Tokyo';

const fakePrisma = {
  user: {
    findUnique: async ({ where }: { where: Row }) => {
      const all = [...users.values()];
      const hit = where.telegramId !== undefined ? all.find((u) => u.telegramId === where.telegramId) : all.find((u) => u.id === where.id);
      return hit ? { ...hit } : null;
    },
    updateMany: async () => ({ count: 0 }),
  },
};

function stub(rel: string, exports: Row): void {
  const filename = path.join(ROOT, rel);
  const mod = new Module(filename);
  Object.assign(mod, { filename, loaded: true, exports });
  Module._cache[filename] = mod;
}

/** Stubs served to import() by a load hook (the route is loaded as an ES module by tsx). */
const stubs: Record<string, Row> = {};
(globalThis as Row).__smokeStubs = stubs;
if (typeof Module.registerHooks !== 'function') throw new Error('This smoke needs Node 22.15+ (module.registerHooks)');
Module.registerHooks({
  load(url: string, context: unknown, nextLoad: (u: string, c: unknown) => unknown) {
    const file = url.startsWith('file:') ? fileURLToPath(url.split('?')[0]) : '';
    if (!(file in stubs)) return nextLoad(url, context);
    const names = Object.keys(stubs[file]).filter((n) => n !== 'default' && /^[A-Za-z_$][\w$]*$/.test(n));
    const source = [
      `const s = globalThis.__smokeStubs[${JSON.stringify(file)}];`,
      ...names.map((n) => `export const ${n} = s[${JSON.stringify(n)}];`),
      'export default (s.__esModule ? s.default : s);',
    ].join('\n');
    return { format: 'module', source, shortCircuit: true };
  },
});

function installStubs(): void {
  const put = (rel: string, exports: Row) => {
    stubs[path.join(ROOT, rel)] = exports;
    stub(rel, exports);
  };
  put('src/utils/prisma.ts', { prisma: fakePrisma, withRetry: (fn: () => unknown) => fn() });
  put('src/utils/redis.ts', { redis: { get: async () => null, set: async () => 'OK', del: async () => 0 } });
  put('src/lib/error-capture.ts', {
    captureError: (e: unknown, ctx: string, extra?: Row) => { captured.push({ ctx, extra, message: e instanceof Error ? e.message : String(e) }); },
    captureWarning: (message: string, ctx: string, extra?: Row) => { captured.push({ ctx, extra, message }); },
    captureInfo: () => undefined,
  });
  put('src/lib/rate-limit.ts', {
    calendarRateLimiter: { name: 'calendar' },
    checkRateLimit: async () => ({ success: true, remaining: 19, reset: 0 }),
    getRateLimitHeaders: () => ({}),
  });
  put('src/services/weather/geocoding.ts', {
    getTimezone: async (location: string) => {
      zoneCalls.push(location);
      return PLACE_ZONE;
    },
    geocodeLocation: async () => { throw new Error('the geocode was used'); },
  });
  // The real forecast module for its names (describeWeather); only the request for the forecast is the fake.
  const real = nodeRequire(path.join(ROOT, 'src/services/weather/forecast.ts')) as Row;
  put('src/services/weather/forecast.ts', {
    ...real,
    fetchWeather: async (location: string, zone: string) => {
      forecastCalls.push({ location, zone });
      if (forecastFails) throw forecastFails();
      return forecast;
    },
  });
  put('src/services/weather/air-quality.ts', {
    fetchAirQuality: async (location: string, zone: string) => {
      airCalls.push({ location, zone });
      if (airFails) throw airFails();
      return air;
    },
  });
}

/** A forecast day from WeatherData (WeatherDay), dry, with no sun times and no UV unless given. */
function dayRow(date: string, o: { max: number; min?: number; code: number } & Row): Row {
  const { max, min, code, ...rest } = o;
  return {
    date, tempMax: max, tempMin: min ?? max - 9, precipitation: 0, rainHours: [], weatherCode: code,
    sunrise: '', sunset: '', uvIndexMax: null, windSpeedMax: 10, windDirection: 90, humidity: 50, ...rest,
  };
}

/** A WeatherData with today (2026-11-03) from `min`, `max` and `code` and the days after it from `later`; no steps. */
function weatherOf(o: { now: number; min: number; max: number; code: number; currentCode?: number; later?: Row[] }): Row {
  const today = dayRow('2026-11-03', { max: o.max, min: o.min, code: o.code, uvIndexMax: 5 });
  return {
    location: PLACE,
    current: { temperature: o.now, feelsLike: o.now - 1, humidity: 50.4, weatherCode: o.currentCode ?? o.code, windSpeed: 12.6, windDirection: 90, uvIndex: 3.4 },
    today: { tempMax: o.max, tempMin: o.min, precipitation: 0, rainHours: [], weatherCode: o.code, sunrise: '', sunset: '', uvIndexMax: 5 },
    daily: [today, ...(o.later ?? [])],
  };
}

/** Days after today, from 2026-11-04. */
function laterOf(days: { max: number; code: number }[]): Row[] {
  return days.map((d, i) => dayRow(`2026-11-${String(4 + i).padStart(2, '0')}`, d));
}
const EIGHT_LATER = laterOf([0, 3, 45, 71, 95, 53, 85, 81].map((code, i) => ({ max: 21 + i + 0.4, code })));

/** The keys of the answer, in order. */
const WEATHER_KEYS = ['place', 'now', 'feelsLike', 'humidity', 'wind', 'windDir', 'uv', 'days', 'steps', 'warnings'];
const DAY_KEYS = ['date', 'low', 'high', 'icon', 'condition', 'rain', 'sunrise', 'sunset', 'uvMax', 'windMax', 'windDir', 'humidity'];
const STEP_KEYS = ['at', 'time', 'hours', 'temp', 'low', 'high', 'rain', 'icon', 'condition'];

/** Valid Telegram initData for a Telegram user id, signed with the bot token. */
function initDataFor(tgId: number): string {
  const params: Record<string, string> = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: 'AAH-smoke',
    user: JSON.stringify({ id: tgId, first_name: 'Test' }),
  };
  const checkString = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(process.env.TELEGRAM_BOT_TOKEN ?? '').digest();
  const hash = crypto.createHmac('sha256', secret).update(checkString).digest('hex');
  return [...Object.entries(params), ['hash', hash]].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}

const TG = { withPlace: 2001, noPlace: 2002 };

function seed(): void {
  users.clear();
  captured.length = 0;
  consoleLines.length = 0;
  zoneCalls.length = 0;
  forecastCalls.length = 0;
  forecastFails = null;
  airCalls.length = 0;
  airFails = null;
  air = null;
  const base = {
    name: 'x', englishName: '', gender: 'male', language: 'he', latitude: null, longitude: null, elevationM: null, zmanimCommunity: 'sephardi',
    pauseOnShabbat: false, culture: 'jewish', messagingPlatform: 'telegram', googleRefreshToken: '', calendarAssignments: null, calendarSource: 'NATIVE',
    pairingId: null, remindersEnabled: false, suspendedAt: null, unreachableSince: null, whatsappPhone: null, whatsappBsuid: null, isAdmin: false,
    globalRules: [], voiceInputEnabled: true, textSummaryEnabled: true, voiceSummaryEnabled: false,
    createdAt: new Date('2026-09-01T00:00:00Z'), updatedAt: new Date('2026-10-01T00:00:00Z'),
  };
  // weatherEnabled false on purpose: the summaries' switch does not matter to the header
  users.set(1, { ...base, id: 1, telegramId: BigInt(TG.withPlace), location: PLACE, weatherEnabled: false });
  users.set(2, { ...base, id: 2, telegramId: BigInt(TG.noPlace), location: '', weatherEnabled: true });
}

// ---- Rendering ----

const TZ = 'Asia/Jerusalem';
const noop = () => undefined;
function inIntl(locale: Locale, el: ReactElement): ReactElement {
  const provider = { locale, messages: messages[locale], timeZone: TZ } as ComponentProps<typeof NextIntlClientProvider>;
  return createElement(NextIntlClientProvider, provider, el);
}

async function runChecks(): Promise<void> {
  installStubs();
  seed();
  const { NextRequest } = nodeRequire('next/server');
  const { homeWeatherOf } = (await import(path.join(ROOT, 'src/services/weather/home-weather.ts'))) as Row;
  const { weatherIconName } = (await import(path.join(ROOT, 'src/services/weather/weather-icons.tsx'))) as Row;
  const route = (await import(path.join(ROOT, 'app/api/home-weather/route.ts'))) as Row;
  const { HomeHeader } = (await import(path.join(ROOT, 'app/[locale]/(app)/dashboard/HomeHeader.tsx'))) as Row;
  const { HOME_SHELL_CSS } = (await import(path.join(ROOT, 'app/[locale]/(app)/dashboard/home-shell.ts'))) as Row;
  const client = (await import(path.join(ROOT, 'src/lib/calendar-view/home-weather.ts'))) as Row;
  const bot = (l: Locale) => messages[l].bot.weatherConditions as Record<string, string>;

  // The routes log; keep the output to the results, and keep what they write.
  const quiet = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const level of ['log', 'warn', 'error', 'info'] as const) {
    (console as Row)[level] = (...args: unknown[]) => { consoleLines.push(args.map(String).join(' ')); };
  }
  const restoreConsole = () => Object.assign(console, quiet);

  // ================= a. homeWeatherOf =================

  const getMessages = (await import(path.join(ROOT, 'src/lib/bot-messages.ts'))).getBotMessages as (l: string) => Promise<Row>;
  const tHe = await getMessages('he');
  const tEn = await getMessages('en');
  const tRu = await getMessages('ru');
  const rain = (await import(path.join(ROOT, 'src/services/weather/rain.ts'))) as Row;
  const { wallTimeToInstant } = (await import(path.join(ROOT, 'src/utils/wall-time.ts'))) as Row;
  const IL = 'Asia/Jerusalem';
  const ctx = (o: Row = {}): Row => ({ zone: IL, language: 'he', air: null, now: new Date('2026-11-02T22:00:00Z'), ...o });
  const build = (weather: Row, t: Row = tHe, o: Row = {}, place = PLACE) => homeWeatherOf(weather, t, place, ctx(o));

  await check('a. homeWeatherOf: exactly place, now, feelsLike, humidity, wind, windDir, uv, days, steps, warnings; whole numbers (21.6, 14.5, 24.4 are 22, 15, 24; 12.6 km/h is 13, 50.4% is 50, UV 3.4 is 3), -0.4 and -0.5 are 0 and never -0; today is days[0] with its own code\'s icon and condition (not the current step\'s), in the language of the messages; the wind\'s direction worded', async () => {
    const out = build(weatherOf({ now: 21.6, min: 14.5, max: 24.4, code: 61, currentCode: 0 }));
    assert(show(Object.keys(out)) === show(WEATHER_KEYS), `keys ${show(Object.keys(out))}`);
    assert(out.now === 22 && out.feelsLike === 21 && out.humidity === 50 && out.wind === 13 && out.uv === 3, `numbers ${show(out)}`);
    assert(out.windDir === 'מז׳' && build(weatherOf({ now: 1, min: 1, max: 1, code: 0 }), tEn, { language: 'en' }).windDir === 'E', `wind ${out.windDir}`);
    const today = out.days[0];
    assert(show(Object.keys(today)) === show(DAY_KEYS), `day keys ${show(Object.keys(today))}`);
    assert(today.date === '2026-11-03' && today.low === 15 && today.high === 24, `today ${show(today)}`);
    assert(today.icon === 'cloudRain', `today's code 61, not the current step's 0: ${today.icon}`);
    assert(today.condition === bot('he').rainSlight && build(weatherOf({ now: 1, min: 1, max: 2, code: 61 }), tEn, { language: 'en' }).days[0].condition === bot('en').rainSlight, `condition ${today.condition}`);
    for (const cold of [-0.4, -0.5]) {
      const z = build(weatherOf({ now: cold, min: cold, max: cold, code: 3 }));
      const all = [z.now, z.days[0].low, z.days[0].high];
      assert(all.every((n) => n === 0 && !Object.is(n, -0)), `${cold}: ${show(all)}`);
    }
    assert(build(weatherOf({ now: -3.4, min: -7.6, max: -0.6, code: 71 })).days[0].low === -8, 'a real negative stays');
  });

  await check('a. the days: today and up to 8 more (a 10-day forecast gives 9), each whole, with its icon and condition, the rain phrase on a wet day (rain.ts\'s, in the person\'s language) and null on a dry one, the sun times as HH:mm (\'\' kept), the UV whole or null, the strongest wind and its direction, the humidity; a forecast with no days throws (the route answers it as no forecast)', async () => {
    const base = { now: 20, min: 10, max: 25, code: 3 };
    const nine = build(weatherOf({ ...base, later: EIGHT_LATER }));
    assert(nine.days.length === 9 && show(nine.days.map((d: Row) => d.date)) === show(['2026-11-03', ...EIGHT_LATER.map((d) => d.date)]), `dates ${show(nine.days.map((d: Row) => d.date))}`);
    assert(show(nine.days.slice(1, 5).map((d: Row) => d.high)) === show([21, 22, 23, 24]) && show(nine.days.slice(1, 5).map((d: Row) => d.low)) === show([12, 13, 14, 15]), `highs ${show(nine.days.map((d: Row) => [d.low, d.high]))}`);
    assert(show(nine.days.slice(1, 5).map((d: Row) => d.icon)) === show(['sun', 'cloudSun', 'cloudFog', 'cloudSnow']), `icons ${show(nine.days.map((d: Row) => d.icon))}`);
    assert(show(nine.days.slice(1, 5).map((d: Row) => d.condition)) === show([bot('he').clear, bot('he').overcast, bot('he').fog, bot('he').snowSlight]), 'conditions');
    const ten = build(weatherOf({ ...base, later: [...EIGHT_LATER, dayRow('2026-11-12', { max: 1, code: 0 })] }));
    assert(ten.days.length === 9 && ten.days[8].date === '2026-11-11', `ten gives nine: ${ten.days.length}`);
    const wet = dayRow('2026-11-04', { max: 18, code: 61, precipitation: 3, rainHours: [{ start: '14:00', end: '17:00', mm: 3 }], sunrise: '2026-11-04T06:05', sunset: '2026-11-04T16:47', uvIndexMax: 4.6, windSpeedMax: 31.5, windDirection: 225, humidity: 81.6 });
    for (const [t, language] of [[tHe, 'he'], [tEn, 'en'], [tRu, 'ru']] as const) {
      const d = build(weatherOf({ ...base, later: [wet] }), t, { language }).days[1];
      assert(d.rain === rain.rainPhrase(wet, t, language) && d.rain.includes('14:00') && /3/.test(d.rain), `${language} rain ${show(d.rain)}`);
    }
    const d = build(weatherOf({ ...base, later: [wet] })).days[1];
    assert(d.sunrise === '06:05' && d.sunset === '16:47' && d.uvMax === 5 && d.windMax === 32 && d.windDir === 'דמ״ע' && d.humidity === 82, `day ${show(d)}`);
    assert(nine.days[1].rain === null && nine.days[1].sunrise === '' && nine.days[1].sunset === '' && nine.days[1].uvMax === null, `dry, sunless, no UV: ${show(nine.days[1])}`);
    let threw = false;
    try { build({ ...weatherOf(base), daily: [] }); } catch { threw = true; }
    assert(threw, 'no days must throw');
  });

  await check('a. the place is the typed text, trimmed (inner spaces and other scripts kept)', () => {
    for (const [typed, want] of [['  Harish ', 'Harish'], ['\tתל אביב - יפו\n', 'תל אביב - יפו'], ['Bat  Yam', 'Bat  Yam']] as const) {
      assert(build(weatherOf({ now: 1, min: 1, max: 1, code: 0 }), tEn, { language: 'en' }, typed).place === want, `${show(typed)}`);
    }
  });

  await check('a. the one icon mapping: 0 sun, 3 cloud and sun, 61 rain, 95 lightning, 71 snow, 45 fog, 85 snowflake, -1 flame (sharav); at night 0 is the moon and 1 to 3 the cloud with a moon, and every other code keeps its icon', () => {
    const want: Record<number, string> = { 0: 'sun', 1: 'cloudSun', 3: 'cloudSun', 45: 'cloudFog', 53: 'cloudDrizzle', 61: 'cloudRain', 71: 'cloudSnow', 81: 'cloudRainWind', 85: 'snowflake', 95: 'cloudLightning', [-1]: 'flame' };
    for (const [code, icon] of Object.entries(want)) assert(weatherIconName(Number(code)) === icon && weatherIconName(Number(code), false) === icon, `${code}: ${weatherIconName(Number(code))}`);
    const night: Record<number, string> = { 0: 'moon', 1: 'cloudMoon', 2: 'cloudMoon', 3: 'cloudMoon', 45: 'cloudFog', 61: 'cloudRain', 81: 'cloudRainWind', 95: 'cloudLightning', [-1]: 'flame' };
    for (const [code, icon] of Object.entries(night)) assert(weatherIconName(Number(code), true) === icon, `${code} at night: ${weatherIconName(Number(code), true)}`);
  });

  // ================= b. the steps, the night, the warnings =================

  const metFixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/fixtures/met-tel-aviv.json'), 'utf8'));
  const forecastModule = nodeRequire(path.join(ROOT, 'src/services/weather/forecast.ts')) as Row;
  /** MET's Tel Aviv answer (17:00 UTC on 31 Oct to 10 Nov; hourly until 05:00 UTC on 3 Nov, then 6-hour steps) as fetchWeather maps it. */
  const telAviv = (now: Date): Row => forecastModule.mapMetForecast({ location: 'Tel Aviv', forecast: metFixture, timezone: IL, now, sun: forecastModule.sunFor(32.0853, 34.7818, IL), warn: () => undefined });
  const CLOCK = new Date('2026-10-31T17:30:00Z');

  await check('b. the steps of MET\'s Tel Aviv answer: they start at the step holding the moment (19:00 in Israel), keep their order, run hour by hour to 07:00 on 3 Nov and then in 6-hour blocks whose low and high are MET\'s (null for an hour), stop at the ninth day (8 Nov: none of 9 or 10 Nov), and each has exactly its keys, a whole temperature and its start instant', () => {
    const weather = telAviv(CLOCK);
    const out = build(weather, tEn, { language: 'en', now: CLOCK });
    const steps: Row[] = out.steps;
    assert(steps.length > 0 && show(Object.keys(steps[0])) === show(STEP_KEYS), `step keys ${show(Object.keys(steps[0] ?? {}))}`);
    assert(steps[0].time === '2026-10-31T19:00' && steps[0].at === Date.parse('2026-10-31T17:00:00Z'), `first ${show(steps[0])}`);
    assert(steps.every((s, i) => i === 0 || s.at > steps[i - 1].at), 'in order');
    const firstBlock = steps.findIndex((s) => s.hours !== 1);
    assert(steps[firstBlock - 1].time === '2026-11-03T07:00' && steps[firstBlock].time === '2026-11-03T08:00' && steps[firstBlock].hours === 6, `the hours end at 07:00 on 3 Nov: ${show(steps.slice(firstBlock - 1, firstBlock + 1))}`);
    assert(steps.slice(0, firstBlock).every((s) => s.hours === 1 && s.low === null && s.high === null), 'an hour has no low or high');
    assert(steps.slice(firstBlock).every((s) => s.hours > 1 && Number.isInteger(s.low) && Number.isInteger(s.high) && s.low <= s.high), `blocks ${show(steps.slice(firstBlock, firstBlock + 3))}`);
    assert(steps[steps.length - 1].time.startsWith('2026-11-08') && !steps.some((s) => s.time >= '2026-11-09'), `last ${steps[steps.length - 1].time}`);
    const atOf = new Map((weather.hourly.time as string[]).map((t, i) => [t, weather.hourly.at[i]]));
    assert(steps.every((s) => Number.isInteger(s.temp) && s.at === atOf.get(s.time)), 'whole temperatures, each step at its own start');
    assert(out.days.length === 9 && out.days[0].date === '2026-10-31' && out.days[8].date === '2026-11-08', `days ${show(out.days.map((d: Row) => d.date))}`);
  });

  await check('b. the steps that are over are dropped: at 19:00 UTC (21:00 in Israel) the first step is 21:00, the one ending exactly then (20:00) is gone, and a block that started two hours before the moment stays', () => {
    const weather = telAviv(CLOCK);
    const later = build(weather, tEn, { language: 'en', now: new Date('2026-10-31T19:00:00Z') });
    assert(later.steps[0].time === '2026-10-31T21:00', `first ${later.steps[0].time}`);
    const blockStart = later.steps.find((s: Row) => s.hours === 6);
    const midBlock = build(weather, tEn, { language: 'en', now: new Date(blockStart.at + 2 * 3_600_000) });
    assert(midBlock.steps[0].time === blockStart.time, `the block holding the moment: ${midBlock.steps[0].time} vs ${blockStart.time}`);
  });

  /**
   * Steps in Israel over three days: 3 Nov (sunrise 06:00, sunset 16:45), 4 Nov with no sun times (as a polar day has none)
   * and 5 Nov (06:02, 16:43), the last day shown; each step its own code.
   */
  const nightDay = (): Row => {
    const steps: [string, number, number][] = [
      ['2026-11-03T05:00', 1, 0], ['2026-11-03T06:00', 1, 0], ['2026-11-03T16:00', 1, 2], ['2026-11-03T17:00', 1, 2],
      ['2026-11-03T18:00', 1, 61], ['2026-11-03T20:00', 6, 0], ['2026-11-04T02:00', 6, 3], ['2026-11-04T23:00', 1, 0],
      ['2026-11-05T02:00', 6, 3], ['2026-11-05T22:00', 6, 0],
    ];
    const base = weatherOf({ now: 15, min: 10, max: 20, code: 0 });
    base.daily[0] = { ...base.daily[0], sunrise: '2026-11-03T06:00', sunset: '2026-11-03T16:45' };
    base.daily.push(dayRow('2026-11-04', { max: 18, code: 0 }), dayRow('2026-11-05', { max: 18, code: 0, sunrise: '2026-11-05T06:02', sunset: '2026-11-05T16:43' }));
    base.hourly = {
      time: steps.map((s) => s[0]), temperature: steps.map(() => 15), precipitation: steps.map((_, i) => (i === 4 ? 0.4 : 0)),
      weatherCode: steps.map((s) => s[2]), windSpeed: steps.map(() => 5), humidity: steps.map(() => 50), windDirection: steps.map(() => 90),
      at: steps.map((s) => wallTimeToInstant(s[0], IL).getTime()), hours: steps.map((s) => s[1]),
      max: steps.map((s) => (s[1] === 1 ? null : 17.6)), min: steps.map((s) => (s[1] === 1 ? null : 12.4)),
    };
    return base;
  };
  const NIGHT_ICONS = ['moon', 'sun', 'cloudSun', 'cloudMoon', 'cloudRain', 'moon', 'cloudSun', 'sun', 'cloudMoon', 'moon'];

  await check('b. the night rule: a step is in the dark when its middle is before its day\'s sunrise or at or after its sunset (05:00 moon, 06:00 sun, 16:00 cloud and sun, 17:00 cloud and moon), rain keeps its icon at night, a block from 20:00 is judged at 23:00, one from 02:00 at 05:00 against that day\'s sunrise, a day with no sun times is day all day, and a block whose middle is past the last day is judged against its own day\'s sunset; a block\'s low and high are whole; the rain is rain.ts\'s amount in each language, and nothing where there is none', () => {
    const out = build(nightDay(), tHe, { now: new Date('2026-11-02T22:00:00Z') });
    assert(show(out.steps.map((s: Row) => s.icon)) === show(NIGHT_ICONS), `icons ${show(out.steps.map((s: Row) => s.icon))}`);
    assert(out.steps[5].low === 12 && out.steps[5].high === 18 && out.steps[0].low === null, `block ${show(out.steps[5])}`);
    assert(out.steps[4].rain === rain.formatRainAmount(0.4, tHe, 'he') && out.steps.filter((s: Row) => s.rain !== null).length === 1, `rain ${show(out.steps.map((s: Row) => s.rain))}`);
    assert(build(nightDay(), tRu, { language: 'ru', now: new Date('2026-11-02T22:00:00Z') }).steps[4].rain === '0,4 мм', 'ru');
    assert(out.steps[4].condition === bot('he').rainSlight, `condition ${out.steps[4].condition}`);
  });

  await check('b. the night rule is the same under three process zones (the steps are read on the place\'s clock, never the server\'s)', () => {
    const { spawnSync } = nodeRequire('node:child_process');
    const esm = path.resolve(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
    const probe = [
      `const M=require('module');const r=M._resolveFilename;M._resolveFilename=function(q,...a){if(q==='@hebcal/core')return ${JSON.stringify(esm)};return r.call(this,q,...a)};`,
      `const {homeWeatherOf}=require(${JSON.stringify(path.join(ROOT, 'src/services/weather/home-weather.ts'))});`,
      `const {getBotMessages}=require(${JSON.stringify(path.join(ROOT, 'src/lib/bot-messages.ts'))});`,
      `getBotMessages('en').then(t=>{const o=homeWeatherOf(JSON.parse(process.env.W),t,'x',{zone:'Asia/Jerusalem',language:'en',air:null,now:new Date('2026-11-02T22:00:00Z')});process.stdout.write(JSON.stringify(o.steps.map(s=>s.icon)))});`,
    ].join('');
    for (const zone of ['UTC', 'Asia/Jerusalem', 'America/New_York']) {
      const out = spawnSync(process.execPath, ['--import', 'tsx', '-e', probe], { env: { ...process.env, TZ: zone, W: JSON.stringify(nightDay()) }, encoding: 'utf8' });
      assert(out.status === 0 && out.stdout === show(NIGHT_ICONS), `${zone}: ${out.status} ${out.stdout || out.stderr.slice(0, 400)}`);
    }
  });

  const sharavFixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/fixtures/weather-he-sharav-heatwave.json'), 'utf8'));
  const dustFixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/fixtures/weather-en-dust-storm.json'), 'utf8'));
  const { detectSharav } = (await import(path.join(ROOT, 'src/services/weather/sharav.ts'))) as Row;
  const { detectDustStorm } = (await import(path.join(ROOT, 'src/services/weather/dust-storm.ts'))) as Row;
  /** An eval fixture's weather with the step arrays mapMetForecast adds (hourly steps on Israel's clock). */
  const withSteps = (w: Row): Row => ({
    ...w,
    hourly: { ...w.hourly, at: w.hourly.time.map((t: string) => wallTimeToInstant(t, IL).getTime()), hours: w.hourly.time.map(() => 1), max: w.hourly.time.map(() => null), min: w.hourly.time.map(() => null) },
  });
  /** What the detectors find, as the answer words it: on the days shown, in date order, sharav first on a day. */
  const expectedWarnings = (weather: Row, air: Row | null): Row[] => {
    const dates = new Set((weather.daily as Row[]).slice(0, 9).map((d) => d.date));
    const sharav = (detectSharav(weather) as Row[]).filter((s) => dates.has(s.date)).map((s) => ({ kind: 'sharav', date: s.date, severity: s.severity, high: Math.round(s.tempMax), until: s.sharavBreakHour ?? null }));
    const dust = (detectDustStorm(air) as Row[]).filter((d) => dates.has(d.date)).map((d) => ({ kind: 'dust', date: d.date, severity: d.severity, high: null, until: d.clearingHour ?? null }));
    return [...sharav, ...dust].sort((a, b) => (a.date === b.date ? (a.kind === 'sharav' ? -1 : 1) : a.date < b.date ? -1 : 1));
  };

  await check('b. the warnings: the sharav the forecast shows and the dust storm the air data shows, on the days shown, in date order with sharav first on a day, each with its severity, sharav\'s high and the hour it ends when known; none without either', () => {
    const weather = withSteps(sharavFixture.weather);
    const air = dustFixture.airQuality;
    const out = build(weather, tHe, { air, now: new Date('2026-10-12T21:00:00Z') });
    const want = expectedWarnings(weather, air);
    assert(want.some((w) => w.kind === 'sharav') && want.some((w) => w.kind === 'dust'), `the fixtures give both: ${show(want)}`);
    assert(show(out.warnings) === show(want), `warnings ${show(out.warnings)} vs ${show(want)}`);
    assert(out.warnings.some((w: Row) => w.until !== null), `an end hour: ${show(out.warnings)}`);
    assert(show(build(weatherOf({ now: 20, min: 10, max: 25, code: 3 })).warnings) === '[]', 'none');
  });

  // ================= b. the route =================

  type Call = { tg?: number; header?: boolean };
  type Reply = { status: number; body: Row; text: string; res: Response };
  const get = async (qs: string, o: Call = {}): Promise<Reply> => {
    const tg = o.tg ?? TG.withPlace;
    const headers: Record<string, string> = o.header === false ? {} : { 'x-telegram-init-data': initDataFor(tg) };
    const res: Response = await route.GET(new NextRequest(`http://localhost/api/home-weather?user_id=${tg}${qs ? `&${qs}` : ''}`, { headers }));
    const text = await res.clone().text();
    let body: Row = {};
    try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body, text, res };
  };

  await check('b. no place saved: 200 { weather: null }, private and not stored, and no zone lookup and no forecast request (the summaries\' switch is ignored either way)', async () => {
    seed();
    const r = await get('locale=en', { tg: TG.noPlace });
    assert(r.status === 200 && show(r.body) === show({ weather: null }), `${r.status} ${r.text}`);
    assert(r.res.headers.get('cache-control') === 'private, no-store', `cache-control ${r.res.headers.get('cache-control')}`);
    assert(zoneCalls.length === 0 && forecastCalls.length === 0, `zone ${zoneCalls.length}, forecast ${forecastCalls.length}`);
  });

  await check('b. a warning that has ended is not sent: a dust storm this morning that cleared at 06:00 is gone at 18:00 (the air data is read from the place\'s current hour), and at 03:00 it is "today, moderate, until 06:00"; a sharav today whose break hour has come is gone, and is there an hour and a half before it', () => {
    const hours = 48;
    const air = { hourly: { time: Array.from({ length: hours }, (_, h) => `2026-11-${String(3 + Math.floor(h / 24)).padStart(2, '0')}T${String(h % 24).padStart(2, '0')}:00`), pm10: Array.from({ length: hours }, (_, h) => (h < 6 ? 150 : 20)), dust: Array.from({ length: hours }, () => 0) } };
    const at = (wall: string) => wallTimeToInstant(wall, IL);
    const base = weatherOf({ now: 20, min: 10, max: 25, code: 3, later: EIGHT_LATER });
    assert(show(build(base, tHe, { air, now: at('2026-11-03T18:00') }).warnings) === '[]', `at 18:00: ${show(build(base, tHe, { air, now: at('2026-11-03T18:00') }).warnings)}`);
    const early = build(base, tHe, { air, now: at('2026-11-03T03:00') }).warnings;
    assert(show(early) === show([{ kind: 'dust', date: '2026-11-03', severity: 'moderate', high: null, until: 6 }]), `at 03:00: ${show(early)}`);
    // The fixture's sharav today, breaking at 17:00 (the humidity reaching 45% from then)
    const weather = withSteps(sharavFixture.weather);
    weather.hourly = { ...weather.hourly, humidity: (weather.hourly.humidity as number[]).map((h, i) => ((weather.hourly.time as string[])[i] >= '2026-10-13T17:00' && (weather.hourly.time as string[])[i] < '2026-10-14T00:00' ? 45 : h)) };
    const found = (detectSharav(weather) as Row[]).find((x) => x.sharavBreakHour !== undefined);
    assert(found && found.date === '2026-10-13' && found.sharavBreakHour === 17, `the fixture's sharav breaks at 17:00: ${show(detectSharav(weather))}`);
    const today = found.date as string;
    const breakAt = `${today}T${String(found.sharavBreakHour).padStart(2, '0')}:00`;
    const before = build(weather, tHe, { now: new Date(at(breakAt).getTime() - 90 * 60_000) }).warnings;
    const after = build(weather, tHe, { now: at(breakAt) }).warnings;
    assert(before.some((w: Row) => w.kind === 'sharav' && w.date === today) && !after.some((w: Row) => w.kind === 'sharav' && w.date === today), `before ${show(before)} after ${show(after)}`);
  });

  await check('b. the route, a place and a forecast: 200 with exactly the answer\'s keys; the forecast and the dust are asked at the place\'s own zone; the place is only in `place` and no latitude or longitude is anywhere in the answer', async () => {
    seed();
    forecast = weatherOf({ now: 21.6, min: 14.5, max: 24.4, code: 0, later: EIGHT_LATER });
    const r = await get('locale=he');
    assert(r.status === 200 && show(Object.keys(r.body)) === show(['weather']), `${r.status} ${r.text}`);
    const w = r.body.weather;
    assert(show(Object.keys(w)) === show(WEATHER_KEYS), `keys ${show(Object.keys(w))}`);
    assert(w.place === PLACE && w.now === 22 && w.days[0].low === 15 && w.days[0].high === 24 && w.days[0].icon === 'sun' && w.days[0].condition === bot('he').clear && w.windDir === 'מז׳', r.text);
    assert(w.days.length === 9 && w.days[1].date === '2026-11-04' && w.days[1].high === 21 && w.days[1].condition === bot('he').clear, `days ${show(w.days)}`);
    assert(show(w.steps) === '[]' && show(w.warnings) === '[]', `no steps (none in the forecast), no warnings: ${show([w.steps, w.warnings])}`);
    assert(r.res.headers.get('cache-control') === 'private, no-store', 'private');
    assert(zoneCalls.length === 1 && zoneCalls[0] === PLACE && forecastCalls.length === 1 && forecastCalls[0].location === PLACE && forecastCalls[0].zone === PLACE_ZONE, `calls ${show({ zoneCalls, forecastCalls })}`);
    assert(airCalls.length === 1 && airCalls[0].location === PLACE && airCalls[0].zone === PLACE_ZONE, `dust ${show(airCalls)}`);
    const { place, ...rest } = w;
    assert(place === PLACE, 'the place');
    assert(SECRETS.every((secret) => !JSON.stringify(rest).includes(secret)), `the place or a coordinate is outside \`place\`: ${r.text}`);
    assert(![LAT, LON, '12.35', '65.43', '12.3', '65.4'].some((c) => r.text.includes(c)) && !/lat|lon/i.test(r.text), `a coordinate in the answer: ${r.text}`);
    assert(consoleLines.length === 0, `the route logged on success: ${show(consoleLines)}`);
    // The place is trimmed on its way out
    users.get(1)!.location = `  ${PLACE}  `;
    const padded = await get('locale=en');
    assert(padded.body.weather.place === PLACE, `trimmed: ${show(padded.body.weather.place)}`);
  });

  await check('b. the route with dust: a dust storm the air data shows tomorrow comes in the answer (moderate, no end hour); a dust read with no data gives no dust warning; a dust read that throws (its message holding the place and the coordinates) still answers 200 with the forecast, and logs one line with the user id and the error\'s name only', async () => {
    // The route reads the real clock: the days and the air data start today at the place (Asia/Tokyo)
    const { instantToWallTime } = (await import(path.join(ROOT, 'src/utils/wall-time.ts'))) as Row;
    const todayThere = (instantToWallTime(new Date(), PLACE_ZONE) as string).slice(0, 10);
    const plus = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const routeForecast = () => {
      const w = weatherOf({ now: 20, min: 10, max: 25, code: 3, later: EIGHT_LATER });
      w.daily = (w.daily as Row[]).map((d, i) => ({ ...d, date: plus(todayThere, i) }));
      return w;
    };
    const tomorrow = plus(todayThere, 1);
    const stormAir = { hourly: { time: Array.from({ length: 72 }, (_, h) => `${plus(todayThere, Math.floor(h / 24))}T${String(h % 24).padStart(2, '0')}:00`), pm10: Array.from({ length: 72 }, (_, h) => (h >= 24 && h < 48 ? 150 : 20)), dust: Array.from({ length: 72 }, () => 0) } };
    seed();
    forecast = routeForecast();
    air = stormAir;
    const both = await get('locale=he');
    assert(both.status === 200 && show(both.body.weather.warnings) === show([{ kind: 'dust', date: tomorrow, severity: 'moderate', high: null, until: null }]), `${both.status} ${show(both.body.weather?.warnings)}`);
    seed();
    forecast = routeForecast();
    const noAir = await get('locale=he');
    assert(noAir.status === 200 && show(noAir.body.weather.warnings) === '[]', `no dust data: ${show(noAir.body.weather?.warnings)}`);
    assert(consoleLines.length === 0, `null dust is not a failure here (the reader reports its own): ${show(consoleLines)}`);
    seed();
    forecast = routeForecast();
    const poison = `dust failed for ${PLACE} at ${LAT},${LON}`;
    airFails = () => Object.assign(new Error(poison), { name: 'AirDataError' });
    const thrown = await get('locale=he');
    assert(thrown.status === 200 && thrown.body.weather.days.length === 9 && show(thrown.body.weather.warnings) === '[]', `a throwing dust read: ${thrown.status} ${thrown.text.slice(0, 200)}`);
    // (the length is read afresh: the earlier assert narrowed it to 0 for the compiler)
    assert((consoleLines.length as number) === 1 && consoleLines[0] === '[home-weather] user 1: no dust data (AirDataError)', `the line: ${show(consoleLines)}`);
    assert(SECRETS.every((secret) => !JSON.stringify({ consoleLines, captured }).includes(secret)), 'the place got out');
  });

  await check('b. the locale: en, he and ru are worded in their language; a locale of no app, or none, is English', async () => {
    seed();
    forecast = weatherOf({ now: 20, min: 10, max: 25, code: 3 });
    for (const [asked, want] of [['en', 'en'], ['he', 'he'], ['ru', 'ru'], ['xx', 'en'], ['', 'en'], ['HE', 'en'], ['../../etc', 'en']] as const) {
      const r = await get(asked === '' ? '' : `locale=${encodeURIComponent(asked)}`);
      assert(r.status === 200 && r.body.weather.days[0].condition === bot(want as Locale).overcast, `${show(asked)}: ${r.text}`);
    }
    assert(bot('en').overcast !== bot('he').overcast && bot('en').overcast !== bot('ru').overcast, 'the three words differ');
  });

  await check('b. a forecast that fails: 502 { error: "no_forecast" }, and no console line, report or captured field holds the place, the coordinates or the error\'s message (only the user id and what kind of failure)', async () => {
    seed();
    const poison = `MET failed for ${PLACE} at lat=${LAT} lon=${LON}: https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${LAT}&lon=${LON}`;
    const failures: [string, () => unknown][] = [
      ['an error with the place in its message', () => new Error(poison)],
      ['an HttpStatusError-like with a status and a poisoned message', () => Object.assign(new Error(poison), { name: 'HttpStatusError', status: 503 })],
      ['a thrown string', () => poison],
      ['a thrown object', () => ({ message: poison, url: poison })],
    ];
    for (const [what, make] of failures) {
      seed();
      forecastFails = make;
      const r = await get('locale=en');
      assert(r.status === 502 && show(r.body) === show({ error: 'no_forecast' }), `${what}: ${r.status} ${r.text}`);
      assert(r.res.headers.get('cache-control') === 'private, no-store', `${what}: private`);
      const everything = JSON.stringify({ consoleLines, captured: captured.map((c) => ({ ctx: c.ctx, extra: c.extra, message: c.message })) });
      assert(SECRETS.every((s) => !everything.includes(s)), `${what}: the place or a coordinate got out: ${everything.slice(0, 300)}`);
      assert(captured.length === 1 && captured[0].ctx === 'home-weather' && captured[0].extra?.user_id === 1, `${what}: reported ${show(captured)}`);
    }
    // The kind of failure is still there for the log
    seed();
    forecastFails = () => Object.assign(new Error(poison), { name: 'HttpStatusError', status: 503 });
    await get('locale=en');
    assert(/HttpStatusError 503/.test(captured[0].message), `the report names the failure: ${captured[0].message}`);
  });

  await check('b. a zone that cannot be found is the same failure (502, no forecast asked), and no auth is 401 with nothing asked', async () => {
    seed();
    // getTimezone rejecting: the place has no zone
    const geo = stubs[path.join(ROOT, 'src/services/weather/geocoding.ts')];
    const keep = geo.getTimezone;
    geo.getTimezone = async () => { throw new Error(`No time zone for ${PLACE}`); };
    try {
      const r = await get('locale=en');
      assert(r.status === 502 && show(r.body) === show({ error: 'no_forecast' }) && forecastCalls.length === 0, `${r.status} ${r.text} ${forecastCalls.length}`);
      assert(SECRETS.every((s) => !JSON.stringify({ consoleLines, captured }).includes(s)), 'the place got out');
    } finally {
      geo.getTimezone = keep;
    }
    seed();
    const anon = await get('locale=en', { header: false });
    assert(anon.status === 401 && zoneCalls.length === 0 && forecastCalls.length === 0, `no init data: ${anon.status} ${zoneCalls.length} ${forecastCalls.length}`);
  });

  // ================= c. the header =================

  const header = (locale: Locale, extra: Row) =>
    renderToString(inIntl(locale, createElement(HomeHeader, { today: null, hebrewDates: true, zone: null, sendOpen: false, menuOpen: false, onSend: noop, onMenu: noop, ...extra })));
  /** A day of the answer (HomeWeatherDay). */
  const ansDay = (date: string, o: Row): Row => ({ date, low: 10, high: 20, icon: 'sun', condition: 'x', rain: null, sunrise: '06:00', sunset: '16:45', uvMax: null, windMax: 10, windDir: 'מז׳', humidity: 50, ...o });
  const TODAY = ansDay('2026-11-03', { low: 15, high: 24, icon: 'cloudSun', condition: 'מעונן חלקית' });
  const DAYS = [
    ansDay('2026-11-04', { high: 19, icon: 'cloudRain', condition: 'גשם קל' }),
    ansDay('2026-11-05', { high: 23, icon: 'cloudSun', condition: 'מעונן חלקית' }),
    ansDay('2026-11-06', { high: 25, icon: 'sun', condition: 'שמיים בהירים' }),
  ];
  const HE_PLACE = 'חריש';
  const WEATHER = { place: HE_PLACE, now: 22, feelsLike: 21, humidity: 50, wind: 10, windDir: 'מז׳', uv: 3, days: [TODAY, ...DAYS], steps: [], warnings: [] };
  const buttonLabels = (html: string) => [...html.matchAll(/<button[^>]*aria-label="([^"]*)"/g)].map((m) => m[1]);

  await check('c. HomeHeader in Hebrew with a weather: the role="img" block with the Hebrew label (the place, today, then each day\'s phrase), the place line (a map pin and the place in <bdi>), 22° and 15°–24° each inside <bdi dir="ltr">, the days strip with ד׳ ה׳ ו׳ and 19° 23° 25° in that DOM order (tomorrow first), every visible part aria-hidden, in the side column under the buttons, not tappable', () => {
    const html = header('he', { onAdd: noop, onZmanim: noop, weather: WEATHER });
    const start = html.indexOf('<div class="ch-head-weather" role="img"');
    assert(start >= 0, `no weather block: ${html.slice(-900)}`);
    const block = html.slice(start, html.indexOf('</header>'));
    const label = /aria-label="([^"]*)"/.exec(block)?.[1];
    const want = [
      'מזג האוויר היום, חריש: מעונן חלקית, בין 15° ל־24°. עכשיו 22°.',
      'מחר: גשם קל, עד 19°.',
      'מחרתיים: מעונן חלקית, עד 23°.',
      'שישי: שמיים בהירים, עד 25°.',
    ].join(' ');
    assert(label === want, `label ${label}`);
    assert(/<span class="ch-head-weather-place" aria-hidden="true"><svg[^>]*width="14"[^>]*height="14"[^>]*>[\s\S]*?<\/svg><bdi>חריש<\/bdi><\/span>/.test(block), `place line: ${block.slice(0, 700)}`);
    assert(/<span class="ch-head-weather-now"><svg[^>]*aria-hidden="true"[\s\S]*?<\/svg><bdi dir="ltr">22°<\/bdi><\/span>/.test(block), `today: ${block}`);
    assert(/<span class="ch-head-weather-range"><svg[^>]*width="14"[^>]*height="14"[^>]*>[\s\S]*?<\/svg><bdi dir="ltr">15°–24°<\/bdi><\/span>/.test(block), `range: ${block}`);
    assert(/<span class="ch-head-weather-row" aria-hidden="true">/.test(block), 'the row is aria-hidden');
    const names = [...block.matchAll(/<span class="ch-head-weather-day-name">([^<]*)<\/span>/g)].map((m) => m[1]);
    const highs = [...block.matchAll(/<bdi dir="ltr" class="ch-head-weather-day-high">([^<]*)<\/bdi>/g)].map((m) => m[1]);
    assert(show(names) === show(['ד׳', 'ה׳', 'ו׳']) && show(highs) === show(['19°', '23°', '25°']), `days ${show(names)} ${show(highs)}`);
    assert([...block.matchAll(/<span class="ch-head-weather-day">/g)].length === 3, 'three day columns');
    assert(block.slice(block.indexOf('ch-head-weather-days')).match(/<svg[^>]*width="16"[^>]*height="16"/g)?.length === 3, 'three 16 px day icons');
    assert(!/<button|role="button"|onclick|tabindex/i.test(block), 'not tappable');
    const side = html.indexOf('<div class="ch-head-side">');
    assert(side >= 0 && side < html.indexOf('<div class="ch-head-buttons">') && html.indexOf('<div class="ch-head-buttons">') < html.indexOf('class="ch-head-weather"'), 'the side column holds the buttons, then the weather');
    assert(/<\/div><div class="ch-head-weather"/.test(html), 'the block is under the buttons row, not inside it');
    // Only the label speaks: the place line and the row are aria-hidden, and the days are not images of their own
    assert(/<span class="ch-head-weather-day-name">/.test(block) && !/<span class="ch-head-weather-days"[^>]*role=/.test(block), 'the days are not separate images');
  });

  await check('c. no place text (a blank one) leaves no place line, and the days still show; no days leaves an empty strip (today alone)', () => {
    const noPlace = header('he', { weather: { ...WEATHER, place: '' } });
    assert(!noPlace.includes('ch-head-weather-place') && noPlace.includes('ch-head-weather-day-name'), 'blank place');
    const noDays = header('he', { weather: { ...WEATHER, days: [TODAY] } });
    assert(noDays.includes('<span class="ch-head-weather-days"></span>') && !noDays.includes('ch-head-weather-day"'), 'no days');
    assert(/aria-label="[^"]*עכשיו 22°\."/.test(noDays), 'the label has only the first part');
  });

  await check('c. the other languages: English and Russian labels with their words, the icon names map to icons (an unknown name is a cloud), a negative reads inside the ltr bdi', () => {
    for (const locale of ['en', 'ru'] as const) {
      const days = [ansDay('2026-11-03', { low: -7, high: 1, icon: 'snowflake', condition: bot(locale).snowSlight }), ansDay('2026-11-04', { low: -9, high: -2, icon: 'cloudSnow', condition: bot(locale).snowSlight })];
      const html = header(locale, { weather: { ...WEATHER, place: 'Harish', now: -3, days } });
      const label = /role="img" aria-label="([^"]*)"/.exec(html)?.[1];
      const want = locale === 'en'
        ? `Weather today, Harish: ${bot('en').snowSlight}, from -7° to 1°. Now -3°. Tomorrow: ${bot('en').snowSlight}, up to -2°.`
        : `Погода сегодня, Harish: ${bot('ru').snowSlight}, от -7° до 1°. Сейчас -3°. Завтра: ${bot('ru').snowSlight}, до -2°.`;
      assert(html.includes(`<span class="ch-head-weather-day-name">${locale === 'en' ? 'Wed' : 'Ср'}</span>`), `${locale}: the column's weekday`);
      assert(label?.replace(/[‎‏−]/g, (c) => (c === '−' ? '-' : '')) === want, `${locale}: ${label}`);
      assert(/<bdi dir="ltr">[^<]*3°<\/bdi>/.test(html) && /<bdi dir="ltr">[^<]*7°[^<]*1°<\/bdi>/.test(html) && /<bdi dir="ltr" class="ch-head-weather-day-high">[^<]*2°<\/bdi>/.test(html), `${locale}: ${html.slice(html.indexOf('ch-head-weather'))}`);
    }
    // A name from a malformed answer that an object answers ("constructor", "toString") is a cloud too, never a crash
    for (const icon of ['sun', 'cloudSun', 'cloudFog', 'cloudDrizzle', 'cloudRain', 'cloudSnow', 'cloudRainWind', 'snowflake', 'cloudLightning', 'flame', 'moon', 'cloudMoon', 'no-such-icon', 'constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const html = header('en', { weather: { ...WEATHER, days: [{ ...TODAY, icon }, ...DAYS] } });
      assert(/<span class="ch-head-weather-now"><svg[^>]*width="22"[^>]*height="22"/.test(html), `${icon}: ${html.slice(html.indexOf('ch-head-weather'), html.indexOf('ch-head-weather') + 300)}`);
      const dayHtml = header('en', { weather: { ...WEATHER, days: [TODAY, { ...DAYS[0], icon }] } });
      assert(/<span class="ch-head-weather-day"><span class="ch-head-weather-day-name">[^<]*<\/span><svg[^>]*width="16"[^>]*height="16"/.test(dayHtml), `${icon}: the day's icon`);
    }
  });

  await check('c. the icon beside the temperature is the weather now (owner 2026-12-08): the step holding the home\'s clock, in its night form, a step that is over skipped; today\'s icon, small (14 px), sits beside the low–high; with every step over both are today\'s; the label says today\'s condition with the low–high, then the condition now with the temperature; the forecast sheet reads the same rule (nowLook)', () => {
    const at = Date.parse('2026-11-03T17:00:00Z'); // 19:00 in Israel
    const step = (o: Row): Row => ({ at, time: '2026-11-03T19:00', hours: 1, temp: 21, low: null, high: null, rain: null, icon: 'moon', condition: 'בהיר', ...o });
    const steps = [step({ at: at - 3_600_000, time: '2026-11-03T18:00', icon: 'cloudRain', condition: 'גשם' }), step({}), step({ at: at + 3_600_000, time: '2026-11-03T20:00', icon: 'cloudMoon', condition: 'מעונן' })];
    const svgs = (html: string) => {
      const block = html.slice(html.indexOf('class="ch-head-weather"'), html.indexOf('</header>'));
      return {
        now: /<span class="ch-head-weather-now">(<svg[^>]*>)/.exec(block)?.[1] ?? '',
        today: /<span class="ch-head-weather-range">(<svg[^>]*>)/.exec(block)?.[1] ?? '',
        label: /aria-label="([^"]*)"/.exec(block)?.[1] ?? '',
      };
    };
    const live = svgs(header('he', { weather: { ...WEATHER, steps }, onWeather: noop, weatherNowMs: at + 30 * 60_000 }));
    assert(/lucide-moon\b/.test(live.now) && /width="22"/.test(live.now), `now: ${live.now}`);
    assert(/lucide-cloud-sun\b/.test(live.today) && /width="14"/.test(live.today) && /height="14"/.test(live.today), `today: ${live.today}`);
    // The temperature is the same step's (21°, not the answer's 22°), as the forecast sheet pairs them
    assert(live.label.startsWith('מזג האוויר היום, חריש: מעונן חלקית, בין 15° ל־24°. בהיר, עכשיו 21°.'), `label: ${live.label}`);
    assert(/<span class="ch-head-weather-now"><svg[\s\S]*?<\/svg><bdi dir="ltr">21°<\/bdi>/.test(header('he', { weather: { ...WEATHER, steps }, onWeather: noop, weatherNowMs: at + 30 * 60_000 })), 'the temperature shown is the step\'s');
    // A step later, the next step's icon and temperature
    const next = svgs(header('he', { weather: { ...WEATHER, steps: steps.map((x, k) => ({ ...x, temp: 20 + k })) }, onWeather: noop, weatherNowMs: at + 90 * 60_000 }));
    assert(/lucide-cloud-moon\b/.test(next.now) && next.label.includes('מעונן, עכשיו 22°.'), `a step later: ${next.now} ${next.label}`);
    const over = svgs(header('he', { weather: { ...WEATHER, steps }, onWeather: noop, weatherNowMs: at + 2 * 3_600_000 }));
    assert(/lucide-cloud-sun\b/.test(over.now) && /lucide-cloud-sun\b/.test(over.today), `every step over: ${over.now} ${over.today}`);
    // Today's weather now is today's own: said once (the steady wording)
    assert(over.label.startsWith('מזג האוויר היום, חריש: מעונן חלקית, בין 15° ל־24°. עכשיו 22°.'), `label: ${over.label}`);
    for (const rel of ['app/[locale]/(app)/dashboard/HomeHeader.tsx', 'app/[locale]/(app)/dashboard/ForecastSheet.tsx']) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert(/\bnowLook\(/.test(src), `${rel} does not read the weather now through nowLook`);
    }
    const sheet = fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/dashboard/ForecastSheet.tsx'), 'utf8');
    assert(!/current\?\.icon \?\? today\.icon/.test(sheet), 'the sheet keeps a rule of its own');
  });

  await check('c. the narrow header\'s corner (owner 2026-12-08): with four buttons the header says so (data-buttons="4"), and its text column ends with the weather\'s corner, rendered only then: the temperature now over today\'s low–high with today\'s small icon, one button with the block\'s own label that opens the forecast, after the day in reading order; the warning lines in the text column, hidden from readers; the ghost while it loads; an image without onWeather; nothing with fewer buttons or no weather', () => {
    const warnings = [{ kind: 'sharav', date: '2026-11-03', severity: 'severe', high: 38, until: 15 }];
    const html = header('he', { today: '2026-11-03', onAdd: noop, onZmanim: noop, weather: { ...WEATHER, warnings }, onWeather: noop, weatherOpen: true });
    assert(html.startsWith('<header class="ch-head" data-buttons="4">'), html.slice(0, 80));
    const text = html.slice(html.indexOf('<div class="ch-head-text">'), html.indexOf('<div class="ch-head-side">'));
    const corner = /<button type="button" class="ch-head-now" aria-label="([^"]*)" aria-haspopup="dialog" aria-expanded="true">([\s\S]*?)<\/button>/.exec(text);
    assert(corner, `no corner: ${text}`);
    const blockLabel = /<button type="button" class="ch-head-weather" aria-label="([^"]*)"/.exec(html)?.[1];
    assert(blockLabel && corner[1] === blockLabel, `the corner's label is the block's: ${corner[1]} / ${blockLabel}`);
    assert(/^<span class="ch-head-weather-now"><svg[^>]*width="22"[\s\S]*?<\/svg><bdi dir="ltr">22°<\/bdi><\/span><span class="ch-head-weather-range"><svg[^>]*lucide-cloud-sun[^>]*>[\s\S]*?<\/svg><bdi dir="ltr">15°–24°<\/bdi><\/span>$/.test(corner[2]), `the corner: ${corner[2]}`);
    assert(text.indexOf('class="ch-head-title"') >= 0 && text.indexOf('class="ch-head-title"') < text.indexOf('class="ch-head-now"'), 'the day is read first');
    const warns = /<div class="ch-head-now-warns" aria-hidden="true">([\s\S]*?)<\/div>/.exec(text);
    assert(warns && /^<span class="ch-head-weather-warn is-narrow" data-kind="sharav" aria-hidden="true"><svg[^>]*lucide-flame/.test(warns[1]), `the warning lines: ${warns?.[1]}`);
    assert([...html.matchAll(/<span class="ch-head-weather-warn" data-kind="/g)].length === 1, 'the block keeps its own line');
    const loading = header('he', { onAdd: noop, onZmanim: noop, weather: 'loading' });
    assert(/<div class="ch-head-now-ghost" aria-hidden="true"><span class="ch-head-weather-ghost-now"><\/span><span class="ch-head-weather-ghost-range"><\/span><\/div>/.test(loading), `the ghost: ${loading.slice(loading.indexOf('ch-head-now'), loading.indexOf('ch-head-now') + 200)}`);
    const still = header('he', { onAdd: noop, onZmanim: noop, weather: WEATHER });
    assert(/<div class="ch-head-now" role="img" aria-label="מזג האוויר היום, חריש: [^"]+">/.test(still) && !/class="ch-head-now"[^>]*aria-haspopup/.test(still), 'without onWeather the corner is an image');
    const three = header('he', { onZmanim: noop, weather: WEATHER, onWeather: noop });
    assert(three.startsWith('<header class="ch-head" data-buttons="3">') && !three.includes('ch-head-now'), `three buttons: ${three.slice(0, 80)}`);
    const none = header('he', { onAdd: noop, onZmanim: noop });
    assert(!none.includes('ch-head-now'), 'no weather, no corner');
  });

  await check('c. the narrow header\'s CSS (owner 2026-12-08): the corner, its ghost and its warning lines are hidden by default; under 348 px with four buttons (a container query on data-buttons="4") the text column takes the whole width as a grid, the day in the first row and the Hebrew date in the second, the corner beside both at the end, the warning lines shown, and the zman lines and the side column\'s weather hidden (the clock and the corner open them); the corner is a 44 px button with no look of its own, end-aligned, its focus visible; the range puts today\'s small muted icon left of the numbers; the Month\'s one-line header on a short phone hides the corner too and is a block again, after the narrow rules', () => {
    const flat = (css: string) => css.replace(/\s+/g, ' ');
    const all = flat(HOME_SHELL_CSS);
    assert(/\.ch-head-now, \.ch-head-now-ghost, \.ch-head-now-warns \{ display: none; \}/.test(all), 'hidden by default');
    const blocks = [...HOME_SHELL_CSS.matchAll(/@container \(inline-size < 348px\) \{([\s\S]*?)\n\}/g)].map((m) => flat(m[1]));
    const narrow = blocks.find((b) => b.includes('data-buttons="4"')) ?? '';
    assert(narrow, `no narrow block: ${blocks.length}`);
    const four = '.ch-head[data-buttons="4"]';
    const has = (selector: string, decls: string[]) => {
      const m = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(narrow);
      assert(m, `no rule ${selector}: ${narrow}`);
      for (const d of decls) assert(m[1].includes(d), `${selector} lacks ${d}: ${m[1]}`);
    };
    has(`${four} .ch-head-text`, ['flex-basis: 100%;', 'display: grid;', 'grid-template-columns: minmax(0, 1fr) auto;', 'column-gap: 8px;']);
    has(`${four} .ch-head-text > *`, ['grid-column: 1 / -1;']);
    has(`${four} .ch-head-title, ${four} .ch-head-ghost`, ['grid-column: 1;', 'grid-row: 1;']);
    has(`${four} .ch-head-line`, ['grid-column: 1;', 'grid-row: 2;']);
    has(`${four} .ch-head-now, ${four} .ch-head-now-ghost`, ['display: flex;', 'grid-column: 2;', 'grid-row: 1 / span 2;']);
    has(`${four} .ch-head-now-warns`, ['display: flex;']);
    has(`${four} .ch-head-zman, ${four} .ch-head-weather, ${four} .ch-head-weather-ghost`, ['display: none;']);
    const btn = /button\.ch-head-now \{([^}]*)\}/.exec(all)?.[1] ?? '';
    assert(['min-block-size: 44px;', 'border: 0;', 'background: none;', 'padding: 0;', 'color: inherit;'].every((d) => btn.includes(d)), `the corner's button: ${btn}`);
    assert(/button\.ch-head-now:focus-visible \{ outline: 2px solid var\(--ch-accent\);/.test(all), 'a visible focus');
    const corner = /\n\.ch-head-now \{([^}]*)\}/.exec(HOME_SHELL_CSS)?.[1] ?? '';
    assert(/flex-direction: column;/.test(corner) && /align-items: flex-end;/.test(corner) && /align-self: start;/.test(corner), `the corner: ${corner}`);
    const range = /\n\.ch-head-weather-range \{([^}]*)\}/.exec(HOME_SHELL_CSS)?.[1] ?? '';
    assert(/direction: ltr;/.test(range) && /display: flex;/.test(range) && /align-items: center;/.test(range) && /gap: 4px;/.test(range), `the range: ${range}`);
    assert(/\.ch-head-weather-range svg \{ flex: none; color: var\(--ch-muted\); \}/.test(all), 'today\'s icon is muted');
    const month = HOME_SHELL_CSS.indexOf('@media (max-height: 700px) and (orientation: portrait) {');
    const narrowAt = HOME_SHELL_CSS.indexOf('.ch-head[data-buttons="4"] .ch-head-text');
    assert(narrowAt > 0 && month > narrowAt, 'the Month\'s one-line rules come after the narrow ones (same weight, so they win)');
    const monthBlock = flat(HOME_SHELL_CSS.slice(month));
    assert(/\.ch-home-top\.is-month \.ch-head-text \{ display: block;/.test(monthBlock), 'the one-line header\'s text column is a block again');
    for (const gone of ['.ch-head-now', '.ch-head-now-ghost', '.ch-head-now-warns']) {
      assert(new RegExp(`\\.ch-home-top\\.is-month ${gone.replace(/\./g, '\\.')}[,\\s][^{]*\\{ display: none; \\}`).test(monthBlock), `the one-line header keeps ${gone}`);
    }
  });

  await check('c. loading is the ghost (a place bar over the two bars, aria-hidden, no label); null and absent show no weather markup at all; the four buttons are the same with and without a weather, and only the side column wraps them', () => {
    const loading = header('he', { weather: 'loading' });
    assert(/<div class="ch-head-weather-ghost" aria-hidden="true"><span class="ch-head-weather-ghost-place"><\/span><span class="ch-head-weather-ghost-now"><\/span><span class="ch-head-weather-ghost-range"><\/span><\/div>/.test(loading), `ghost: ${loading.slice(loading.indexOf('ch-head-weather'))}`);
    assert(!loading.includes('role="img"'), 'a label on the ghost');
    const bare = header('he', { onAdd: noop, onZmanim: noop });
    const nulled = header('he', { onAdd: noop, onZmanim: noop, weather: null });
    assert(bare === nulled && !bare.includes('ch-head-weather'), 'null is absent');
    const labels = messages.he.calendarHome.header;
    const want = [labels.add, labels.send, labels.zmanim, labels.menu];
    for (const html of [bare, header('he', { onAdd: noop, onZmanim: noop, weather: WEATHER }), loading.length ? header('he', { onAdd: noop, onZmanim: noop, weather: 'loading' }) : '']) {
      assert(show(buttonLabels(html)) === show(want), `buttons ${show(buttonLabels(html))}`);
    }
    // Without a weather the buttons row is the same markup as with one
    const withWeather = header('en', { onAdd: noop, onZmanim: noop, weather: WEATHER });
    const without = header('en', { onAdd: noop, onZmanim: noop });
    const row = (h: string) => /<div class="ch-head-buttons">[\s\S]*?<\/div>/.exec(h)?.[0];
    assert(row(withWeather) && row(withWeather) === row(without), 'the buttons row changed');
  });

  await check('c. with onWeather the block is one button (type button, aria-haspopup="dialog", aria-expanded from weatherOpen) whose label adds "Opens the full forecast."; every part inside is phrasing content (spans, bdi, svg); without onWeather it stays the role="img" block; the ghost is never a button', () => {
    let opened = 0;
    const html = header('en', { weather: { ...WEATHER, place: 'Harish' }, onWeather: () => { opened++; }, weatherOpen: true });
    const start = html.indexOf('<button type="button" class="ch-head-weather"');
    assert(start >= 0, `no button: ${html.slice(html.indexOf('ch-head-weather') - 40, html.indexOf('ch-head-weather') + 200)}`);
    const tag = html.slice(start, html.indexOf('>', start) + 1);
    assert(/aria-haspopup="dialog"/.test(tag) && /aria-expanded="true"/.test(tag) && !/role=/.test(tag), `the button: ${tag}`);
    assert(/aria-label="[^"]*Opens the full forecast\."/.test(tag), `label ${tag}`);
    const inside = html.slice(html.indexOf('>', start) + 1, html.indexOf('</button>', start));
    assert(!/<(div|p|ul|li|h\d|button)\b/.test(inside), `only phrasing content inside: ${inside.slice(0, 300)}`);
    assert(/aria-expanded="false"/.test(header('en', { weather: WEATHER, onWeather: noop }).match(/<button type="button" class="ch-head-weather"[^>]*>/)?.[0] ?? ''), 'closed');
    assert(header('en', { weather: WEATHER }).includes('<div class="ch-head-weather" role="img"'), 'without onWeather it is an image');
    assert(!/<button[^>]*ch-head-weather-ghost/.test(header('en', { weather: 'loading', onWeather: noop })) && header('en', { weather: 'loading', onWeather: noop }).includes('class="ch-head-weather-ghost"'), 'the ghost is no button');
    assert(opened === 0, 'rendering opens nothing');
  });

  await check('c. the warning lines: a sharav today and a dust storm tomorrow are two lines under the days, in that order, each with its icon (the flame, the wind) and the forecast\'s words without the high ("Severe sharav today, until 15:00"), hidden from readers (the label carries them, before "Opens the full forecast."), in each language; a later day\'s and none give no line; one whose end hour has come at the home\'s clock is gone', () => {
    const warnings = [
      { kind: 'dust', date: '2026-11-04', severity: 'mild', high: null, until: null },
      { kind: 'sharav', date: '2026-11-03', severity: 'severe', high: 38, until: 15 },
      { kind: 'sharav', date: '2026-11-05', severity: 'mild', high: 33, until: null },
    ];
    const want: Record<Locale, string[]> = {
      en: ['Severe sharav today, until 15:00', 'Mild dust storm tomorrow'],
      he: ['שרב כבד היום, עד 15:00', 'סופת אבק קלה מחר'],
      ru: ['Сильный шарав сегодня, до 15:00', 'Слабая пылевая буря завтра'],
    };
    for (const locale of ['en', 'he', 'ru'] as const) {
      const html = header(locale, { weather: { ...WEATHER, warnings }, onWeather: noop });
      const lines = [...html.matchAll(/<span class="ch-head-weather-warn" data-kind="(\w+)" aria-hidden="true"><svg[^>]*class="([^"]*)"[^>]*>[\s\S]*?<\/svg><span>([^<]*)<\/span><\/span>/g)].map((m) => ({ kind: m[1], icon: m[2], text: m[3] }));
      assert(show(lines.map((l) => l.text)) === show(want[locale]) && show(lines.map((l) => l.kind)) === show(['sharav', 'dust']), `${locale}: ${show(lines)}`);
      assert(/lucide-flame/.test(lines[0].icon) && /lucide-wind/.test(lines[1].icon), `${locale}: icons ${show(lines.map((l) => l.icon))}`);
      const label = /<button type="button" class="ch-head-weather" aria-label="([^"]*)"/.exec(html)?.[1] ?? '';
      const open = messages[locale].calendarHome.forecast.open as string;
      assert(label.endsWith(`${want[locale][0]}. ${want[locale][1]}. ${open}`), `${locale}: label ${label}`);
      assert(html.indexOf('ch-head-weather-warn') > html.indexOf('ch-head-weather-days'), `${locale}: under the days`);
    }
    assert(!header('en', { weather: { ...WEATHER, warnings: [warnings[2]] }, onWeather: noop }).includes('ch-head-weather-warn') && !header('en', { weather: WEATHER, onWeather: noop }).includes('ch-head-weather-warn'), 'a later day\'s and none');
    // At the home's clock past today's end hour (the 15:00 step's instant), today's sharav line is gone and tomorrow's dust stays
    const fifteen = Date.parse('2026-11-03T13:00:00Z');
    const steps = [{ at: fifteen, time: '2026-11-03T15:00', hours: 1, temp: 30, low: null, high: null, rain: null, icon: 'sun', condition: 'x' }];
    const ended = header('en', { weather: { ...WEATHER, steps, warnings }, onWeather: noop, weatherNowMs: fifteen });
    const left = [...ended.matchAll(/<span class="ch-head-weather-warn" data-kind="(\w+)"/g)].map((m) => m[1]);
    assert(show(left) === show(['dust']), `after 15:00: ${show(left)}`);
    const still = header('en', { weather: { ...WEATHER, steps, warnings }, onWeather: noop, weatherNowMs: fifteen - 60_000 });
    assert([...still.matchAll(/ch-head-weather-warn" data-kind="(\w+)"/g)].length === 2, 'a minute before, both');
  });

  await check('c. the CSS: the side column is flex, column, end-aligned, gap 10 px and carries the wrap (flex: none, margin-inline-start: auto) the buttons row had; the weather block adds nothing to its width (inline-size: 0 and min-inline-size: 100%, ghost too); the place line is 13 px muted with an ellipsis; today is 22 px / 600 / 1.25 over 14 px muted; the days strip wraps, hides its overflow and has a fixed height as tall as one column, the columns are 30 px wide with the weekday 12 px, the icon 16 px and the high 13 px; logical properties only, nothing under 11 px; the ghost reuses the header\'s look and pulse (the theme\'s reduced-motion rule covers it)', () => {
    const rule = (selector: string): string => {
      const at = HOME_SHELL_CSS.lastIndexOf(`\n${selector} {`);
      assert(at >= 0, `no rule ${selector}`);
      return HOME_SHELL_CSS.slice(at, HOME_SHELL_CSS.indexOf('}', at));
    };
    const side = rule('.ch-head-side');
    assert(/display: flex;/.test(side) && /flex: none;/.test(side) && /flex-direction: column;/.test(side) && /align-items: flex-end;/.test(side) && /gap: 10px;/.test(side) && /margin-inline-start: auto;/.test(side), side);
    const buttons = rule('.ch-head-buttons');
    assert(!/flex: none|margin-inline-start/.test(buttons) && /display: flex;/.test(buttons) && /gap: calc\(4px \+ var\(--ch-head-ease\) \/ 4\);/.test(buttons), buttons);
    const shared = rule('.ch-head-weather,\n.ch-head-weather-ghost');
    assert(/inline-size: 0;/.test(shared) && /min-inline-size: 100%;/.test(shared) && /flex-direction: column;/.test(shared) && /font-variant-numeric: tabular-nums/.test(shared), `the block must add nothing to the side column's width: ${shared}`);
    assert(/gap: 4px;/.test(rule('.ch-head-weather')), 'gap 4 px between the place line and the row');
    assert(/align-items: flex-end/.test(rule('.ch-head-weather-ghost')), 'the ghost is end-aligned');
    const place = rule('.ch-head-weather-place');
    assert(/font-size: 13px;/.test(place) && /color: var\(--ch-muted\);/.test(place) && /gap: 4px;/.test(place), place);
    const placeText = rule('.ch-head-weather-place bdi');
    assert(/white-space: nowrap;/.test(placeText) && /overflow: hidden;/.test(placeText) && /text-overflow: ellipsis;/.test(placeText) && /min-inline-size: 0;/.test(placeText), placeText);
    assert(/flex: none;/.test(rule('.ch-head-weather-today')) && /gap: 8px;/.test(rule('.ch-head-weather-row')), 'today does not shrink');
    const days = rule('.ch-head-weather-days');
    assert(/flex: 1 1 0;/.test(days) && /min-width: 0;/.test(days) && /display: flex;/.test(days) && /flex-wrap: wrap;/.test(days) && /justify-content: flex-end;/.test(days) && /column-gap: 8px;/.test(days) && /overflow: hidden;/.test(days), days);
    const spacer = rule('.ch-head-weather-days::before');
    assert(/content: '';/.test(spacer) && /flex: none;/.test(spacer) && /inline-size: 0;/.test(spacer), `the strip starts with an empty zero-width item, so the first day can wrap too: ${spacer}`);
    const day = rule('.ch-head-weather-day');
    const strip = /block-size: (\d+)px;/.exec(days)?.[1];
    // Alone on the first line (no room for a day), a 0-tall spacer would give that line no height, and the "hidden" second
    // line would start at the top of the strip, in view.
    assert(strip && new RegExp(`block-size: ${strip}px;`).test(spacer), `the spacer is a column tall, so the second line starts below the strip: ${spacer}`);
    assert(strip && new RegExp(`block-size: ${strip}px;`).test(day) && /inline-size: 30px;/.test(day) && /flex: none;/.test(day), `the strip's height is one column's: ${strip} / ${day}`);
    // one column: 12 px name + 16 px icon + 13 px high, 16 px lines, two 2 px gaps
    assert(Number(strip) === 16 + 16 + 16 + 2 + 2 && /line-height: 16px;/.test(day) && /gap: 2px;/.test(day), `a column is 52 px: ${strip}`);
    assert(/font-size: 12px;/.test(rule('.ch-head-weather-day-name')) && /color: var\(--ch-muted\);/.test(rule('.ch-head-weather-day-name')), 'the weekday');
    assert(/font-size: 13px;/.test(rule('.ch-head-weather-day-high')) && /color: var\(--ch-text\);/.test(rule('.ch-head-weather-day-high')), 'the high');
    assert(/\.ch-head-weather-day svg \{[^}]*color: var\(--ch-muted\)/.test(HOME_SHELL_CSS), 'the day icon is muted');
    const now = rule('.ch-head-weather-now');
    assert(/font-size: 22px;/.test(now) && /font-weight: 600;/.test(now) && /line-height: 1.25;/.test(now) && /color: var\(--ch-text\);/.test(now), now);
    const range = rule('.ch-head-weather-range');
    assert(/font-size: 14px;/.test(range) && /color: var\(--ch-muted\);/.test(range), range);
    assert(/\.ch-head-weather-now svg \{[^}]*color: var\(--ch-muted\)/.test(HOME_SHELL_CSS), 'the icon is muted');
    const ghost = rule('.ch-head-weather-ghost-place,\n.ch-head-weather-ghost-now,\n.ch-head-weather-ghost-range');
    assert(/background: var\(--ch-surface\);/.test(ghost) && /animation: ch-pulse 1\.4s ease-in-out infinite;/.test(ghost), ghost);
    assert(/block-size: 13px;\s*inline-size: 90px;/.test(rule('.ch-head-weather-ghost-place')) && /block-size: 22px;\s*inline-size: 64px;/.test(rule('.ch-head-weather-ghost-now')) && /block-size: 14px;\s*inline-size: 48px;/.test(rule('.ch-head-weather-ghost-range')), 'the bars');
    const weatherCss = HOME_SHELL_CSS.slice(HOME_SHELL_CSS.indexOf('.ch-head-side'), HOME_SHELL_CSS.indexOf('.ch-banners'));
    assert(!/(margin|padding)-(left|right)|(?:^|[\s;{])(left|right)\s*:|text-align:\s*(left|right)/.test(weatherCss), 'a physical property');
    assert([...weatherCss.matchAll(/font-size:\s*(\d+)px/g)].every((m) => Number(m[1]) >= 11), 'text under 11 px');
    const theme = fs.readFileSync(path.join(ROOT, 'components/app-ui/theme.ts'), 'utf8');
    assert(/@media \(prefers-reduced-motion: reduce\) \{\s*\.ch-app \*,[\s\S]*?animation: none !important;/.test(theme), 'the theme\'s reduced-motion rule is gone');
    const btn = rule('button.ch-head-weather');
    assert(/min-block-size: 44px;/.test(btn) && /border: 0;/.test(btn) && /background: none;/.test(btn) && /padding: 0;/.test(btn) && /text-align: start;/.test(btn) && /color: inherit;/.test(btn), `the button has no look of its own and a 44 px target: ${btn}`);
    assert(/outline: 2px solid var\(--ch-accent\)/.test(rule('button.ch-head-weather:focus-visible')), 'a visible focus');
    const warn = rule('.ch-head-weather-warn');
    assert(/font-size: 13px;/.test(warn) && /color: var\(--ch-muted\);/.test(warn) && !/background|border/.test(warn), `a quiet line, no banner: ${warn}`);
    assert(/color: var\(--ch-accent\);/.test(rule('.ch-head-weather-warn svg')), 'the icon in the accent');
    assert(/\.ch-head-weather-days,\s*\.ch-head-weather-warn \{\s*display: none;/.test(HOME_SHELL_CSS), 'hidden in the one-line header of a phone held sideways');
  });

  await check('c. client-safe: the header, the home and the client module import nothing from src/services, and the icon names are the server\'s (every WeatherIconName has a lucide icon in the header)', () => {
    for (const rel of ['src/lib/calendar-view/home-weather.ts', 'src/lib/calendar-view/forecast-view.ts', 'src/lib/calendar-view/forecast-sheet-css.ts', 'app/[locale]/(app)/dashboard/HomeHeader.tsx', 'app/[locale]/(app)/dashboard/CalendarHome.tsx', 'app/[locale]/(app)/dashboard/ForecastSheet.tsx', 'app/[locale]/(app)/dashboard/weather-icons.ts']) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert(!/from '(?:@\/src|\.\.?(?:\/\.\.)*\/src)\/services\/|from '(?:\.\.\/)+services\//.test(src), `${rel} imports a service`);
    }
    const icons = fs.readFileSync(path.join(ROOT, 'src/services/weather/weather-icons.tsx'), 'utf8');
    const union = /export type WeatherIconName =([^;]*);/.exec(icons)?.[1] ?? '';
    const names = [...union.matchAll(/'(\w+)'/g)].map((m) => m[1]);
    assert(names.length === 12, `${names.length} names`);
    const iconMap = fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/dashboard/weather-icons.ts'), 'utf8');
    for (const name of names) assert(new RegExp(`\\b${name}: \\w+,`).test(iconMap), `${name} has no icon in the home's map`);
    assert(/from '\.\/weather-icons'/.test(fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/dashboard/HomeHeader.tsx'), 'utf8')), 'the header reads the shared map');
  });

  // ================= d. the client's request =================

  const okDay = (date: string, o: Row = {}): Row => ({ date, low: 15, high: 24, icon: 'sun', condition: 'Clear', rain: null, sunrise: '06:00', sunset: '16:45', uvMax: 5, windMax: 20, windDir: 'NE', humidity: 60, ...o });
  const okStep = (o: Row = {}): Row => ({ at: Date.parse('2026-11-03T17:00:00Z'), time: '2026-11-03T19:00', hours: 1, temp: 18, low: null, high: null, rain: null, icon: 'moon', condition: 'Clear', ...o });
  const okWarning = (o: Row = {}): Row => ({ kind: 'sharav', date: '2026-11-03', severity: 'severe', high: 38, until: 15, ...o });
  const GOOD = {
    place: 'Harish', now: 22, feelsLike: 21, humidity: 60, wind: 20, windDir: 'NE', uv: 3,
    days: [okDay('2026-11-03'), okDay('2026-11-04', { rain: 'rain 14:00–17:00, 3 mm', uvMax: null, sunrise: '', sunset: '' })],
    steps: [okStep(), okStep({ at: Date.parse('2026-11-04T06:00:00Z'), time: '2026-11-04T08:00', hours: 6, low: 12, high: 19, rain: '0.4 mm', icon: 'cloudRain' })],
    warnings: [okWarning(), okWarning({ kind: 'dust', high: null, until: null, severity: 'mild' })],
  };
  const realFetch = globalThis.fetch;
  const sent: { url: string; init: Row }[] = [];
  const answer = (status: number, body: unknown, json = true) => (async (input: unknown, init: Row = {}) => {
    sent.push({ url: String(input), init });
    return { status, ok: status >= 200 && status < 300, json: async () => { if (!json) throw new SyntaxError('not JSON'); return body; } } as unknown as Response;
  }) as typeof fetch;

  await check('d. fetchHomeWeather: the request (GET, user_id and locale in the query, same-origin, no-store), an answer in the right shape is ok, { weather: null } is ok with no weather; an answer of another shape, a 502, a body that is not JSON and a network error are `failed`, and none throws', async () => {
    try {
      globalThis.fetch = answer(200, { weather: GOOD });
      const ok = await client.fetchHomeWeather(77, 'he');
      assert(ok.kind === 'ok' && ok.weather?.now === 22 && ok.weather.place === 'Harish' && ok.weather.days.length === 2, show(ok));
      const call = sent[0];
      assert(call.url === '/api/home-weather?user_id=77&locale=he' && call.init.method === 'GET' && call.init.credentials === 'same-origin' && call.init.cache === 'no-store', show(call));
      for (const n of [1, 2, 9]) {
        globalThis.fetch = answer(200, { weather: { ...GOOD, days: Array.from({ length: n }, (_, k) => okDay(`2026-11-${String(3 + k).padStart(2, '0')}`, { high: -k, low: -k - 5 })), steps: [], warnings: [] } });
        const r = await client.fetchHomeWeather(77, 'en');
        assert(r.kind === 'ok' && r.weather?.days.length === n, `${n} days: ${show(r)}`);
      }
      globalThis.fetch = answer(200, { weather: null });
      assert(show(await client.fetchHomeWeather(77, 'en')) === show({ kind: 'ok', weather: null }), 'no place');
      const failedWith = async (f: typeof fetch) => {
        globalThis.fetch = f;
        return client.fetchHomeWeather(77, 'en');
      };
      const w = (o: Row) => answer(200, { weather: { ...GOOD, ...o } });
      const days = (o: Row) => w({ days: [okDay('2026-11-03'), okDay('2026-11-04', o)] });
      const steps = (o: Row) => w({ steps: [okStep(o)] });
      const warnings = (o: Row) => w({ warnings: [okWarning(o)] });
      const noUv: Row = { ...GOOD };
      delete noUv.uv;
      const bad: [string, typeof fetch, unknown][] = [
        ['a string for a number', w({ now: 'warm' }), { kind: 'failed', status: 200 }],
        ['a fraction', w({ now: 21.5 }), { kind: 'failed', status: 200 }],
        ['no UV', answer(200, { weather: noUv }), { kind: 'failed', status: 200 }],
        ['a UV of null', w({ uv: null }), { kind: 'failed', status: 200 }],
        ['a wind direction that is not text', w({ windDir: 45 }), { kind: 'failed', status: 200 }],
        ['no days', w({ days: [] }), { kind: 'failed', status: 200 }],
        ['ten days', w({ days: Array.from({ length: 10 }, (_, k) => okDay(`2026-11-${String(3 + k).padStart(2, '0')}`)) }), { kind: 'failed', status: 200 }],
        ['days that are not a list', w({ days: { 0: okDay('2026-11-03') } }), { kind: 'failed', status: 200 }],
        ['no place', answer(200, { weather: { ...GOOD, place: undefined } }), { kind: 'failed', status: 200 }],
        ['a place that is not text', w({ place: 5 }), { kind: 'failed', status: 200 }],
        ['a day with a bad date (2026-02-30)', days({ date: '2026-02-30' }), { kind: 'failed', status: 200 }],
        ['a day with a date that is not a day', days({ date: 'tomorrow' }), { kind: 'failed', status: 200 }],
        ['a day with a fractional high', days({ high: 19.5 }), { kind: 'failed', status: 200 }],
        ['a day with no icon', days({ icon: undefined }), { kind: 'failed', status: 200 }],
        ['a day whose rain is a number', days({ rain: 3 }), { kind: 'failed', status: 200 }],
        ['a day whose sunrise is not HH:mm', days({ sunrise: '2026-11-04T06:00' }), { kind: 'failed', status: 200 }],
        ['a day with a fractional UV', days({ uvMax: 4.5 }), { kind: 'failed', status: 200 }],
        ['a day that is not an object', w({ days: [okDay('2026-11-03'), null] }), { kind: 'failed', status: 200 }],
        ['steps that are not a list', w({ steps: null }), { kind: 'failed', status: 200 }],
        ['a step with a time that is not a wall time', steps({ time: '2026-11-03 19:00' }), { kind: 'failed', status: 200 }],
        ['a step with an hour 24', steps({ time: '2026-11-03T24:00' }), { kind: 'failed', status: 200 }],
        ['a step of 7 hours', steps({ hours: 7 }), { kind: 'failed', status: 200 }],
        ['a step of 0 hours', steps({ hours: 0 }), { kind: 'failed', status: 200 }],
        ['a step with no instant', steps({ at: undefined }), { kind: 'failed', status: 200 }],
        ['a step with a fractional low', steps({ low: 12.5 }), { kind: 'failed', status: 200 }],
        ['a step with no condition', steps({ condition: undefined }), { kind: 'failed', status: 200 }],
        ['warnings that are not a list', w({ warnings: {} }), { kind: 'failed', status: 200 }],
        ['a warning of another kind', warnings({ kind: 'heat' }), { kind: 'failed', status: 200 }],
        ['a warning of another severity', warnings({ severity: 'extreme' }), { kind: 'failed', status: 200 }],
        ['a warning ending at 24', warnings({ until: 24 }), { kind: 'failed', status: 200 }],
        ['a warning with a bad date', warnings({ date: '2026-13-01' }), { kind: 'failed', status: 200 }],
        ['no weather key', answer(200, { forecast: 1 }), { kind: 'failed', status: 200 }],
        ['an array', answer(200, []), { kind: 'failed', status: 200 }],
        ['a 502', answer(502, { error: 'no_forecast' }), { kind: 'failed', status: 502 }],
        ['a 401', answer(401, { error: 'unauthorized' }), { kind: 'failed', status: 401 }],
        ['not JSON', answer(200, null, false), { kind: 'failed', status: 200 }],
        ['a network error', (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch, { kind: 'failed', status: null }],
      ];
      for (const [what, f, want] of bad) {
        const got = await failedWith(f);
        assert(show(got) === show(want), `${what}: ${show(got)}`);
      }
      assert(client.REAL_HOME_WEATHER.load === client.fetchHomeWeather, 'REAL_HOME_WEATHER');
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  // ================= e. the weekday of a column =================

  await check('e. formatForecastWeekday for 2026-11-04 (a Wednesday): Wed, ד׳, Ср; the whole week in Hebrew; a bad day is empty; the same under three process zones', async () => {
    const { formatForecastWeekday, formatWeekdayLong } = (await import(path.join(ROOT, 'src/lib/calendar-view/format.ts'))) as Row;
    assert(formatForecastWeekday('2026-11-04', 'en') === 'Wed' && formatForecastWeekday('2026-11-04', 'he') === 'ד׳' && formatForecastWeekday('2026-11-04', 'ru') === 'Ср', `${formatForecastWeekday('2026-11-04', 'en')} ${formatForecastWeekday('2026-11-04', 'he')} ${formatForecastWeekday('2026-11-04', 'ru')}`);
    const week = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07'];
    assert(show(week.map((d) => formatForecastWeekday(d, 'he'))) === show(['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳']), 'Hebrew week');
    assert(show(week.map((d) => formatForecastWeekday(d, 'en'))) === show(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']), 'English week (T and S do not repeat)');
    assert(show(week.map((d) => formatForecastWeekday(d, 'ru'))) === show(['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб']), 'Russian week');
    assert(formatForecastWeekday('2026-02-30', 'en') === '' && formatForecastWeekday('x', 'he') === '', 'a bad day');
    assert(formatWeekdayLong('2026-11-04', 'en') === 'Wednesday' && formatWeekdayLong('2026-11-04', 'he') === 'רביעי' && formatWeekdayLong('2026-11-04', 'ru') === 'Среда', 'the long weekday');
    // The day is a plain date: no process zone moves it (a child process per zone, as smoke-dst.ts does)
    const { spawnSync } = nodeRequire('node:child_process');
    const probe = `const f=require('${path.join(ROOT, 'src/lib/calendar-view/format.ts')}');process.stdout.write(JSON.stringify(['2026-11-04','2026-11-01','2026-11-07','2026-03-27','2026-10-25'].flatMap((d)=>['en','he','ru'].map((l)=>f.formatForecastWeekday(d,l)))))`;
    const want = show(['2026-11-04', '2026-11-01', '2026-11-07', '2026-03-27', '2026-10-25'].flatMap((d) => ['en', 'he', 'ru'].map((l) => formatForecastWeekday(d, l))));
    for (const zone of ['America/Los_Angeles', 'Pacific/Kiritimati', 'Asia/Jerusalem']) {
      const out = spawnSync(process.execPath, ['--import', 'tsx', '-e', probe], { env: { ...process.env, TZ: zone }, encoding: 'utf8' });
      assert(out.status === 0 && out.stdout === want, `${zone}: ${out.status} ${out.stdout || out.stderr}`);
    }
  });

  restoreConsole();
  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

runChecks().catch((err) => {
  console.error(err);
  process.exit(1);
});
