// Smoke test for the full forecast sheet (spec docs/superpowers/specs/2026-12-01-full-forecast-design.md): the view helpers
// (src/lib/calendar-view/forecast-view.ts) and the sheet's words (calendarHome.forecast in messages/*.json). The answer it
// reads is smoke-home-weather.ts's; the home's wiring (the header's button, the background re-ask) is
// smoke-calendar-home-render.ts's #126y and #126z.
//
// What it pins:
//   v1. liveSteps: a step ending exactly at the moment is over, the one holding it and a block that started earlier stay;
//   v2. hourRow stops at MET's first block; stepsOfDay keeps the day's order; nearWarnings gives one per kind, the earlier
//       of today and tomorrow, sharav first, and laterWarnings the rest on their own day; isStale is over 15 minutes;
//   v3. every calendarHome.forecast message is in all three languages with the same arguments, and the Russian ones put a
//       no-break space after each one-letter word.
// No network, no DB. Run under three process zones (this file re-runs itself as child processes, so one command covers
// UTC, Asia/Jerusalem and America/New_York): the times are the place's, never the process's.
//   npx tsx scripts/smoke-forecast-sheet.ts

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { HomeWeather, HomeWeatherDay, HomeWeatherStep, HomeWeatherWarning } from '../src/lib/calendar-view/home-weather';
import { FORECAST_STALE_MS, hourRow, isStale, laterWarnings, liveSteps, nearWarnings, stepClock, stepsOfDay, untilLabel } from '../src/lib/calendar-view/forecast-view';

const ROOT = path.resolve(__dirname, '..');
const ZONES = ['UTC', 'Asia/Jerusalem', 'America/New_York'] as const;
const CHILD = 'FORECAST_SHEET_SMOKE_CHILD';

async function runChildren(): Promise<void> {
  const outputs = await Promise.all(
    ZONES.map(
      (zone) =>
        new Promise<{ zone: string; code: number; text: string }>((resolve) => {
          const child = spawn(process.execPath, [...process.execArgv, process.argv[1]], {
            env: { ...process.env, TZ: zone, [CHILD]: '1' },
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let text = '';
          child.stdout.on('data', (chunk) => (text += chunk));
          child.stderr.on('data', (chunk) => (text += chunk));
          child.on('close', (code) => resolve({ zone, code: code ?? 1, text }));
        }),
    ),
  );
  let failed = 0;
  for (const { zone, code, text } of outputs) {
    console.log(`\n===== process TZ=${zone} =====\n${text.trimEnd()}`);
    if (code !== 0) failed++;
  }
  console.log(`\n${ZONES.length - failed}/${ZONES.length} process zones passed (${ZONES.join(', ')})`);
  process.exit(failed === 0 ? 0 : 1);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const LOCALES = ['en', 'he', 'ru'] as const;
type Locale = (typeof LOCALES)[number];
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
const messages: Record<Locale, Row> = {
  en: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/en.json'), 'utf8')),
  he: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/he.json'), 'utf8')),
  ru: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/ru.json'), 'utf8')),
};

// ---- Fixtures: Harish, Tuesday 1 December 2026 (Israel is on standard time, UTC+2) ----

const HOUR = 3_600_000;
/** A wall time in Israel in winter (UTC+2) as its instant. */
const il = (wall: string): number => Date.parse(`${wall}:00+02:00`);
const step = (time: string, o: Partial<HomeWeatherStep> = {}): HomeWeatherStep => ({ at: il(time), time, hours: 1, temp: 15, low: null, high: null, rain: null, icon: 'sun', condition: 'Clear', ...o });
const block = (time: string, o: Partial<HomeWeatherStep> = {}): HomeWeatherStep => step(time, { hours: 6, low: 11, high: 17, ...o });
const day = (date: string, o: Partial<HomeWeatherDay> = {}): HomeWeatherDay => ({ date, low: 10, high: 20, icon: 'sun', condition: 'Clear', rain: null, sunrise: '06:30', sunset: '16:35', uvMax: 3, windMax: 15, windDir: 'W', humidity: 60, ...o });
const warning = (kind: HomeWeatherWarning['kind'], date: string, o: Partial<HomeWeatherWarning> = {}): HomeWeatherWarning => ({ kind, date, severity: 'moderate', high: kind === 'sharav' ? 36 : null, until: null, ...o });
const DATES = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'];
function weather(o: Partial<HomeWeather> = {}): HomeWeather {
  return { place: 'חריש', now: 14, feelsLike: 13, humidity: 70, wind: 12, windDir: 'W', uv: 2, days: DATES.map((d) => day(d)), steps: [], warnings: [], ...o };
}

async function runChecks(): Promise<void> {
  await check('v1. liveSteps: at 14:00 the 13:00 hour (ending exactly then) is over, the 14:00 hour stays; at 15:30 a 6-hour block from 12:00 stays and so does the hour after; nothing is reordered', () => {
    const steps = [step('2026-12-01T13:00'), step('2026-12-01T14:00'), step('2026-12-01T15:00'), block('2026-12-01T16:00')];
    assert(show(liveSteps(steps, il('2026-12-01T14:00')).map(stepClock)) === show(['14:00', '15:00', '16:00']), show(liveSteps(steps, il('2026-12-01T14:00')).map(stepClock)));
    const blocks = [block('2026-12-01T12:00'), block('2026-12-01T18:00')];
    assert(liveSteps(blocks, il('2026-12-01T15:30')).length === 2 && liveSteps(blocks, il('2026-12-01T18:00')).length === 1, 'a block holding the moment stays');
    assert(liveSteps(steps, il('2026-12-02T23:00')).length === 0, 'all over');
  });

  await check('v2. hourRow is the leading run of hours (none when the first step is a block); stepsOfDay keeps a day\'s steps in order (by the wall date, not the instant); stepClock reads the wall text; untilLabel pads; isStale is over 15 minutes', () => {
    const steps = [step('2026-12-01T22:00'), step('2026-12-01T23:00'), step('2026-12-02T00:00'), block('2026-12-02T02:00'), block('2026-12-02T08:00'), step('2026-12-02T14:00')];
    assert(show(hourRow(steps).map((s) => s.time)) === show(['2026-12-01T22:00', '2026-12-01T23:00', '2026-12-02T00:00']), show(hourRow(steps)));
    assert(hourRow([block('2026-12-04T02:00')]).length === 0 && hourRow([]).length === 0, 'no hours');
    assert(show(stepsOfDay(steps, '2026-12-02').map(stepClock)) === show(['00:00', '02:00', '08:00', '14:00']), show(stepsOfDay(steps, '2026-12-02').map(stepClock)));
    // The instant of 00:00 on 2 Dec in Israel is 22:00 UTC on 1 Dec: the wall date decides
    assert(new Date(steps[2].at).toISOString().startsWith('2026-12-01T22:00') && stepsOfDay(steps, '2026-12-01').length === 2, 'the wall date');
    assert(untilLabel(5) === '05:00' && untilLabel(15) === '15:00' && untilLabel(0) === '00:00', 'until');
    assert(FORECAST_STALE_MS === 15 * 60_000 && !isStale(0, 15 * 60_000) && isStale(0, 15 * 60_000 + 1), 'stale');
  });

  await check('v2. nearWarnings: one per kind, the earlier of today and tomorrow (today\'s sharav over tomorrow\'s), sharav before dust, none from later days; laterWarnings: a later day\'s own, nothing for today or tomorrow', () => {
    const w = weather({
      warnings: [
        warning('sharav', DATES[0], { severity: 'severe', until: 15 }),
        warning('dust', DATES[1], { severity: 'mild' }),
        warning('sharav', DATES[1], { severity: 'mild' }),
        warning('sharav', DATES[3]),
        warning('dust', DATES[3]),
      ],
    });
    assert(show(nearWarnings(w).map((x) => [x.kind, x.date, x.severity])) === show([['sharav', DATES[0], 'severe'], ['dust', DATES[1], 'mild']]), show(nearWarnings(w)));
    assert(nearWarnings(weather({ warnings: [warning('dust', DATES[2])] })).length === 0, 'a later day is not near');
    assert(nearWarnings(weather({ warnings: [warning('dust', DATES[1]), warning('sharav', DATES[1])] }))[0].kind === 'sharav', 'sharav first');
    assert(show(laterWarnings(w, DATES[3]).map((x) => x.kind)) === show(['sharav', 'dust']) && laterWarnings(w, DATES[0]).length === 0 && laterWarnings(w, DATES[1]).length === 0, 'later');
    assert(HOUR === 3_600_000, 'hour');
  });

  await check('v3. the words: every calendarHome.forecast message is in all three languages with the same arguments; the Russian ones put a no-break space after each one-letter word and before a dash', () => {
    const keys = (l: Locale) => Object.keys(messages[l].calendarHome.forecast).sort();
    assert(show(keys('he')) === show(keys('en')) && show(keys('ru')) === show(keys('en')), `keys ${show([keys('en'), keys('he'), keys('ru')])}`);
    const args = (text: string) => [...new Set([...text.matchAll(/\{(\w+)[,}]/g)].map((m) => m[1]))].sort();
    for (const key of keys('en')) {
      const en = args(messages.en.calendarHome.forecast[key]);
      for (const l of ['he', 'ru'] as const) assert(show(args(messages[l].calendarHome.forecast[key])) === show(en), `${l}.${key}: ${show(args(messages[l].calendarHome.forecast[key]))} vs ${show(en)}`);
    }
    for (const [key, text] of Object.entries(messages.ru.calendarHome.forecast as Record<string, string>)) {
      assert(!/(?:^|[\s({«])[А-Яа-яЁё] /.test(text) && !/ —/.test(text), `ru.${key}: a plain space after a one-letter word or before a dash: ${text}`);
    }
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})`);
  process.exit(failed === 0 ? 0 : 1);
}

if (process.env[CHILD] !== '1') {
  void runChildren();
} else {
  runChecks().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
