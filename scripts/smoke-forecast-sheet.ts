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
//       no-break space after each one-letter word;
//   s1. the sheet in each language: the dialog and its title, the place, now (the temperature, the current step's condition,
//       today's low and high, feels like with its number in a left-to-right isolate, the wind, the humidity, the UV, the sun);
//   s2. the hour row: the hours from the one holding the moment, in order, the time inside <bdi dir="ltr">, the weekday over
//       the first hour of a new day, the rain only where there is some, a reader's line per hour; no direction of its own,
//       so in Hebrew it starts at the right;
//   s3. the days: today first, each with its weekday, icon, rain and low and high; a tap opens its steps (hours, then
//       blocks with their low and high) and facts, a second tap closes it, one day open at a time; a later day's warning
//       in its own row;
//   s4. today's and tomorrow's warnings at the top (the flame, the wind), none without; the CSS (nothing under 11 px,
//       logical properties, no hover, no colour literal, only theme tokens and held text pairs; the row positioned, so its
//       hidden lines never widen the sheet); React logs no warning.
// No network, no DB. Run under three process zones (this file re-runs itself as child processes, so one command covers
// UTC, Asia/Jerusalem and America/New_York): the times are the place's, never the process's.
//   npx tsx scripts/smoke-forecast-sheet.ts

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import React, { createElement, type ComponentProps, type ReactElement } from 'react';
import { NextIntlClientProvider, createTranslator } from 'next-intl';
import type { HomeWeather, HomeWeatherDay, HomeWeatherStep, HomeWeatherWarning } from '../src/lib/calendar-view/home-weather';
import { FORECAST_STALE_MS, dayWords, hourRow, isStale, laterWarnings, liveSteps, nearDayOf, nearWarnings, nextWarningEnd, nextWeatherChange, nowLook, stepClock, stepsOfDay, topWarnings, untilLabel, warningEnded } from '../src/lib/calendar-view/forecast-view';
import { FORECAST_SHEET_CSS as PLAIN_SHEET_CSS } from '../src/lib/calendar-view/forecast-sheet-css';
import { formatWeekdayLong } from '../src/lib/calendar-view/format';
import { FORECAST_SHEET_CSS, ForecastSheet } from '../app/[locale]/(app)/dashboard/ForecastSheet';
import { APP_THEME_CSS } from '../components/app-ui/theme';
import { APP_SCREEN_CSS } from '../components/app-ui/screen';
import { elements, installWindow, mount, type FakeElement, type FakeNode, type Mounted } from './lib/fake-dom';
import { lintCss } from './lib/css-lint';
import { cssBlocks, customProps, TEXT_PAIRS } from './lib/css-resolve';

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
    // A run that stopped before its checks did (a promise that never settled) exits 0 with no summary line: a failure.
    if (code !== 0 || !/^(\d+)\/\1 passed\b/m.test(text)) failed++;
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

// ---- React must not warn ----

const reactWarnings: string[] = [];
for (const level of ['error', 'warn'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    const text = args.map(String).join(' ');
    if (text.startsWith('(node:')) return original(...args);
    reactWarnings.push(text.slice(0, 300));
  };
}

const TZ = 'Asia/Jerusalem';
function inIntl(locale: Locale, el: ReactElement): ReactElement {
  const provider = { locale, messages: messages[locale], timeZone: TZ } as ComponentProps<typeof NextIntlClientProvider>;
  return createElement(NextIntlClientProvider, provider, el);
}
const byClass = (node: FakeNode, cls: string): FakeElement[] => elements(node).filter((e) => e.className.split(' ').includes(cls));
const textOf = (node: FakeNode): string => node.textContent.replace(/\s+/g, ' ').trim();
const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();
async function settle(): Promise<void> {
  await React.act(async () => {
    for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve));
  });
}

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

  await check('v2. topWarnings: every warning today and tomorrow (today\'s mild sharav and tomorrow\'s severe one both), in date order, sharav first on a day, none from later days; nearWarnings (the header): one per kind, the earlier day\'s; laterWarnings: a later day\'s own, nothing for today or tomorrow', () => {
    const w = weather({
      warnings: [
        warning('sharav', DATES[0], { severity: 'mild', until: 15 }),
        warning('dust', DATES[1], { severity: 'mild' }),
        warning('sharav', DATES[1], { severity: 'severe' }),
        warning('dust', DATES[3]),
        warning('sharav', DATES[3]),
      ],
    });
    const at = il('2026-12-01T10:00');
    assert(show(topWarnings(w, at).map((x) => [x.kind, x.date, x.severity])) === show([['sharav', DATES[0], 'mild'], ['sharav', DATES[1], 'severe'], ['dust', DATES[1], 'mild']]), show(topWarnings(w, at)));
    assert(show(nearWarnings(w, at).map((x) => [x.kind, x.date])) === show([['sharav', DATES[0]], ['dust', DATES[1]]]), show(nearWarnings(w, at)));
    assert(nearWarnings(weather({ warnings: [warning('dust', DATES[2])] }), at).length === 0 && topWarnings(weather({ warnings: [warning('dust', DATES[2])] }), at).length === 0, 'a later day is not near');
    assert(nearWarnings(weather({ warnings: [warning('dust', DATES[1]), warning('sharav', DATES[1])] }), at)[0].kind === 'sharav', 'sharav first');
    assert(show(laterWarnings(w, DATES[3]).map((x) => x.kind)) === show(['sharav', 'dust']) && laterWarnings(w, DATES[0]).length === 0 && laterWarnings(w, DATES[1]).length === 0, 'later');
    assert(HOUR === 3_600_000, 'hour');
  });

  await check('v2. a warning ends at its hour: today\'s sharav "until 15:00" is over from the instant of the 15:00 step (not a minute before), and then gone from topWarnings and nearWarnings, so tomorrow\'s of the same kind takes the header\'s line; an end before the answer\'s first step was already over; no end hour, or another day, never ends; nextWarningEnd is the next end still ahead, or null', () => {
    const steps = ['2026-12-01T13:00', '2026-12-01T14:00', '2026-12-01T15:00', '2026-12-01T16:00'].map((t) => step(t));
    const today = warning('sharav', DATES[0], { severity: 'mild', until: 15 });
    const tomorrow = warning('sharav', DATES[1], { severity: 'severe' });
    const dust = warning('dust', DATES[0], { until: 16 });
    const w = weather({ steps, warnings: [today, tomorrow, dust] });
    const end = il('2026-12-01T15:00');
    assert(!warningEnded(today, w, end - 60_000) && warningEnded(today, w, end), 'the end hour');
    assert(show(topWarnings(w, end).map((x) => [x.kind, x.date])) === show([['dust', DATES[0]], ['sharav', DATES[1]]]), show(topWarnings(w, end)));
    assert(show(nearWarnings(w, end).map((x) => [x.kind, x.date])) === show([['sharav', DATES[1]], ['dust', DATES[0]]]), show(nearWarnings(w, end)));
    assert(warningEnded(warning('dust', DATES[0], { until: 11 }), w, il('2026-12-01T13:30')), 'before the first step');
    assert(!warningEnded(warning('dust', DATES[0], { until: null }), w, il('2026-12-02T23:00')) && !warningEnded(warning('dust', DATES[1], { until: 9 }), w, il('2026-12-03T00:00')), 'no end, another day');
    assert(nextWarningEnd(w, il('2026-12-01T13:30')) === end && nextWarningEnd(w, end) === il('2026-12-01T16:00') && nextWarningEnd(w, il('2026-12-01T16:00')) === null, `next ${nextWarningEnd(w, il('2026-12-01T13:30'))}`);
  });

  await check('v2. the weather now and when it next changes (owner 2026-12-08): nowLook is the step holding the moment (a step ending exactly then is over), else today\'s icon and condition; nextWeatherChange is the end of the step holding the moment or one of today\'s warnings ending, whichever is first (before the first step, that step\'s end), a 6-hour block\'s end 6 hours on, and null with neither ahead', () => {
    const steps = ['2026-12-01T13:00', '2026-12-01T14:00', '2026-12-01T15:00'].map((t, k) => step(t, { icon: ['sun', 'cloudSun', 'moon'][k], condition: ['Clear', 'Partly cloudy', 'Clear night'][k] }));
    const w = weather({ steps, warnings: [] });
    const look = nowLook(w, il('2026-12-01T14:00'));
    assert(look.step === steps[1] && look.icon === 'cloudSun' && look.condition === 'Partly cloudy', `at 14:00: ${look.icon}`);
    const over = nowLook(w, il('2026-12-01T16:00'));
    assert(over.step === undefined && over.icon === w.days[0].icon && over.condition === w.days[0].condition, `every step over: ${over.icon}`);
    assert(nextWeatherChange(w, il('2026-12-01T13:30')) === il('2026-12-01T14:00'), 'the step\'s end');
    assert(nextWeatherChange(w, il('2026-12-01T14:00')) === il('2026-12-01T15:00'), 'a step ending exactly now is over');
    assert(nextWeatherChange(w, il('2026-12-01T16:00')) === null, 'nothing ahead');
    const early = weather({ steps, warnings: [warning('dust', DATES[0], { until: 13 })] });
    assert(nextWeatherChange(early, il('2026-12-01T12:30')) === il('2026-12-01T13:00'), `a warning ending first: ${nextWeatherChange(early, il('2026-12-01T12:30'))}`);
    const late = weather({ steps, warnings: [warning('dust', DATES[0], { until: 15 })] });
    assert(nextWeatherChange(late, il('2026-12-01T13:30')) === il('2026-12-01T14:00'), 'the step ending first');
    assert(nextWeatherChange(late, il('2026-12-01T16:30')) === null, 'the warning over and no step left');
    const block = weather({ steps: [step('2026-12-01T12:00', { hours: 6 })], warnings: [] });
    assert(nextWeatherChange(block, il('2026-12-01T13:00')) === il('2026-12-01T18:00'), 'a 6-hour block');
  });

  await check('v2. the days are named as people say them: today, tomorrow and the day after tomorrow by the answer\'s today (across a month\'s and a year\'s end), a later day by its weekday; in each language "Tomorrow" / "מחר" / "Завтра" and "Day after tomorrow" / "מחרתיים" / "Послезавтра"', () => {
    assert(nearDayOf('2026-12-01', '2026-12-01') === 'today' && nearDayOf('2026-12-02', '2026-12-01') === 'tomorrow' && nearDayOf('2026-12-03', '2026-12-01') === 'dayAfter' && nearDayOf('2026-12-04', '2026-12-01') === null, 'near days');
    assert(nearDayOf('2027-01-01', '2026-12-31') === 'tomorrow' && nearDayOf('2026-12-01', '2026-11-29') === 'dayAfter' && nearDayOf('2026-11-30', '2026-12-01') === null, 'across a month and a year');
    const want: Record<Locale, [string, string]> = { en: ['Tomorrow', 'Day after tomorrow'], he: ['מחר', 'מחרתיים'], ru: ['Завтра', 'Послезавтра'] };
    for (const l of LOCALES) {
      const t = (key: string) => messages[l].calendarHome.forecast[key] as string;
      assert(t('tomorrow') === want[l][0] && t('dayAfter') === want[l][1], `${l}: ${t('tomorrow')} / ${t('dayAfter')}`);
      assert(dayWords(t, '2026-12-02', '2026-12-01', 'x') === want[l][0] && dayWords(t, '2026-12-03', '2026-12-01', 'x') === want[l][1] && dayWords(t, '2026-12-04', '2026-12-01', 'Friday') === 'Friday', `${l}: dayWords`);
    }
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

  // ================= s. the sheet =================

  const tr = (l: Locale) => createTranslator({ locale: l, messages: messages[l], namespace: 'calendarHome' }) as unknown as (key: string, values?: Row) => string;
  const NOW = il('2026-12-01T14:00');
  /** The hours 13:00 on 1 Dec to 01:00 on 2 Dec (13:00 is over at the moment the sheet opens), dark from 17:00, rain at 20:00. */
  const hourSteps = (): HomeWeatherStep[] => Array.from({ length: 13 }, (_, k) => {
    const h = 13 + k;
    const time = `${h < 24 ? '2026-12-01' : '2026-12-02'}T${String(h % 24).padStart(2, '0')}:00`;
    const night = h >= 17;
    return step(time, { temp: 20 - k, icon: night ? 'moon' : 'sun', condition: night ? 'Clear night' : 'Clear', ...(h === 20 ? { rain: '0.4 mm', icon: 'cloudRain', condition: 'Rain' } : {}) });
  });
  const blockSteps = (): HomeWeatherStep[] => ['2026-12-02T02:00', '2026-12-02T08:00', '2026-12-02T14:00', '2026-12-02T20:00', '2026-12-03T02:00'].map((time, k) => block(time, { temp: 12, low: 9 + k, high: 15 + k, condition: 'Cloudy', icon: 'cloudSun' }));
  const SHEET_DAYS = [
    day(DATES[0], { low: 9, high: 21, icon: 'cloudSun', condition: 'Partly cloudy', sunrise: '06:30', sunset: '16:35', uvMax: 3 }),
    day(DATES[1], { low: 8, high: 17, icon: 'cloudRain', condition: 'Rain', rain: 'rain 14:00–17:00, 3 mm', uvMax: null, sunrise: '06:31', sunset: '16:35', windMax: 32, windDir: 'SW', humidity: 81 }),
    day(DATES[2]),
    day(DATES[3]),
    day(DATES[4]),
  ];
  const WARNINGS = [warning('sharav', DATES[0], { severity: 'severe', high: 38, until: 15 }), warning('dust', DATES[1], { severity: 'mild' }), warning('dust', DATES[3], { until: 9 })];
  const W = weather({ now: 14, feelsLike: -1, days: SHEET_DAYS, steps: [...hourSteps(), ...blockSteps()], warnings: WARNINGS });

  async function openSheet(locale: Locale, w: HomeWeather = W, nowMs = NOW): Promise<Mounted & { closed: number[] }> {
    installWindow();
    const closed: number[] = [];
    const m = mount(inIntl(locale, createElement(ForecastSheet, { weather: w, locale, nowMs, onClose: () => closed.push(1) })));
    await settle();
    return Object.assign(m, { closed });
  }
  const only = (node: FakeNode, cls: string): FakeElement => {
    const found = byClass(node, cls);
    assert(found.length === 1, `${found.length} .${cls}`);
    return found[0];
  };
  const noMarks = (text: string) => text.replace(/[‎‏]/g, '').replace(/−/g, '-');

  await check('s1. the sheet in each language: a card dialog named by its title, the heading and the place; now: 14° in <bdi dir="ltr">, the current step\'s condition (not the day\'s), today\'s low and high, and the facts (feels like -1° in a left-to-right isolate, the wind, the humidity, the UV, today\'s sunrise and sunset)', async () => {
    for (const l of LOCALES) {
      const t = tr(l);
      const m = await openSheet(l);
      try {
        const dialog = elements(m.container).filter((e) => e.getAttribute('role') === 'dialog');
        assert(dialog.length === 1 && dialog[0].getAttribute('aria-label') === t('forecast.title'), `${l}: dialog ${dialog.map((d) => d.getAttribute('aria-label'))}`);
        assert(byClass(m.container, 'ch-sheet-card').length === 1, `${l}: a card on a wide window`);
        assert(textOf(elements(m.container).filter((e) => e.localName === 'h2')[0]) === t('forecast.title'), `${l}: heading`);
        assert(textOf(only(m.container, 'ch-fc-place')) === 'חריש', `${l}: place`);
        const temp = only(m.container, 'ch-fc-now-temp');
        // The step holding the moment (14:00, 19°), not the answer's own now (14°): a held answer is not shown as now
        assert(temp.localName === 'bdi' && temp.getAttribute('dir') === 'ltr' && textOf(temp) === '19°', `${l}: now ${textOf(temp)}`);
        assert(textOf(only(m.container, 'ch-fc-now-condition')) === 'Clear', `${l}: the 14:00 step's condition`);
        assert(textOf(only(m.container, 'ch-fc-now-range')) === '9°–21°', `${l}: range ${textOf(only(m.container, 'ch-fc-now-range'))}`);
        const facts = elements(byClass(only(m.container, 'ch-fc-now'), 'ch-fc-facts')[0]).filter((e) => e.localName === 'li');
        const feels = facts[0];
        // The number is a left-to-right isolate inside the sentence (U+2066 … U+2069), so "-1" keeps its minus in Hebrew
        assert(/\u2066-1\u2069°/.test(noMarks(feels.textContent)), `${l}: feels like ${show(feels.textContent)}`);
        const want = [t('forecast.wind', { speed: '12', dir: 'W' }), t('forecast.humidity', { value: '70' }), t('forecast.uv', { value: '2' }), t('forecast.sunrise', { time: '06:30' }), t('forecast.sunset', { time: '16:35' })].map(flat);
        assert(show(facts.slice(1).map(textOf)) === show(want), `${l}: facts ${show(facts.slice(1).map(textOf))} vs ${show(want)}`);
        assert(textOf(feels).startsWith({ en: 'Feels like', he: 'מרגיש כמו', ru: 'Ощущается как' }[l]), `${l}: ${textOf(feels)}`);
      } finally {
        m.unmount();
      }
    }
  });

  await check('s2. the hour row: 14:00 (the hour holding the moment) to 01:00, in order, each time inside <bdi dir="ltr">, "Tomorrow" over 00:00 of the next day only, the rain only at 20:00, a reader\'s line per hour (the weekday first at a new day), labelled "Hour by hour"; no direction of its own (so it starts at the right in Hebrew); none once the hours are over, and now is then the block\'s', async () => {
    for (const l of LOCALES) {
      const t = tr(l);
      const m = await openSheet(l);
      try {
        const rows = byClass(m.container, 'ch-fc-steps');
        assert(rows.length === 1 && rows[0].getAttribute('aria-label') === t('forecast.hoursTitle') && rows[0].getAttribute('dir') === null && rows[0].localName === 'ol' && rows[0].getAttribute('tabindex') === '0', `${l}: one hour row, focusable to scroll`);
        const items = byClass(rows[0], 'ch-fc-step');
        const times = byClass(rows[0], 'ch-fc-step-time');
        const want = ['14', '15', '16', '17', '18', '19', '20', '21', '22', '23', '00', '01'].map((h) => `${h}:00`);
        assert(show(times.map(textOf)) === show(want) && times.every((e) => e.localName === 'bdi' && e.getAttribute('dir') === 'ltr'), `${l}: times ${show(times.map(textOf))}`);
        const marks = byClass(rows[0], 'ch-fc-step-day').map(textOf);
        assert(marks.every((x, i) => (i === 10 ? x === t('forecast.tomorrow') : x === '')) && items[10].className.includes('is-new-day') && items.filter((e) => e.className.includes('is-new-day')).length === 1, `${l}: day marks ${show(marks)}`);
        const rain = byClass(rows[0], 'ch-fc-step-rain').map(textOf);
        assert(rain.every((x, i) => (i === 6 ? x === '0.4 mm' : x === '')), `${l}: rain ${show(rain)}`);
        const said = items.map((e) => textOf(byClass(e, 'ch-visually-hidden')[0]));
        assert(said[0] === flat(t('forecast.stepLabel', { time: '14:00', condition: 'Clear', temp: '19' })), `${l}: ${said[0]}`);
        assert(said[6] === flat(t('forecast.stepLabelRain', { time: '20:00', condition: 'Rain', temp: '13', rain: '0.4 mm' })), `${l}: ${said[6]}`);
        assert(said[10] === flat(`${t('forecast.tomorrow')}, ${t('forecast.stepLabel', { time: '00:00', condition: 'Clear night', temp: '9' })}`), `${l}: ${said[10]}`);
        assert(textOf(byClass(rows[0], 'ch-fc-step-temp')[0]) === '19°', `${l}: temp`);
      } finally {
        m.unmount();
      }
    }
    const late = await openSheet('en', W, il('2026-12-02T03:00'));
    try {
      assert(byClass(late.container, 'ch-fc-steps').length === 0 && !textOf(late.container).includes('Hour by hour'), 'no hour row once the hours are over');
      assert(textOf(only(late.container, 'ch-fc-now-condition')) === 'Cloudy', 'now is the block holding the moment');
    } finally {
      late.unmount();
    }
  });

  await check('s3. the days: "Today", "Tomorrow", "Day after tomorrow", then each by its weekday, each with low and high in <bdi dir="ltr">, the rain line on a wet day, a later day\'s warning in its own row (not at the top); a tap opens a day (its hours, then its blocks with their low and high, and its facts: the sun, the UV only where there is one, the wind, the humidity), a second tap closes it, and opening another closes the first', async () => {
    for (const l of LOCALES) {
      const t = tr(l);
      const m = await openSheet(l);
      try {
        const buttons = () => byClass(m.container, 'ch-fc-day-btn');
        assert(buttons().length === 5 && buttons().every((b) => b.localName === 'button' && b.getAttribute('aria-expanded') === 'false'), `${l}: five closed day buttons`);
        const names = buttons().map((b) => textOf(only(b, 'ch-fc-day-name')));
        assert(names[0] === t('forecast.today') && names[1] === t('forecast.tomorrow') && names[2] === t('forecast.dayAfter') && names[3] === formatWeekdayLong(DATES[3], l) && names[4] === formatWeekdayLong(DATES[4], l), `${l}: names ${show(names)}`);
        const ranges = buttons().map((b) => only(b, 'ch-fc-day-range'));
        assert(textOf(ranges[0]) === '9°–21°' && textOf(ranges[1]) === '8°–17°' && ranges.every((r) => r.localName === 'bdi' && r.getAttribute('dir') === 'ltr'), `${l}: ranges`);
        assert(byClass(buttons()[0], 'ch-fc-day-rain').length === 0 && textOf(only(buttons()[1], 'ch-fc-day-rain')) === 'rain 14:00–17:00, 3 mm', `${l}: rain`);
        const later = byClass(buttons()[3], 'ch-fc-day-warn');
        const hazard = t('forecast.hazard', { kind: 'dust', severity: 'moderate' });
        assert(later.length === 1 && later[0].getAttribute('data-kind') === 'dust' && textOf(later[0]) === flat(t('forecast.warningUntil', { warning: hazard, time: '09:00' })), `${l}: a later day's warning ${later.map(textOf)}`);
        assert(!byClass(m.container, 'ch-fc-warning').some((e) => textOf(e).includes(hazard)), `${l}: the later warning is not at the top`);
        assert(buttons()[1].getAttribute('aria-label') === `${flat(t('forecast.dayLabel', { weekday: names[1], condition: 'Rain', low: '8', high: '17' }))}. rain 14:00–17:00, 3 mm`, `${l}: ${buttons()[1].getAttribute('aria-label')}`);
        // Open the second day
        await React.act(async () => { m.click(buttons()[1]); });
        assert(buttons()[1].getAttribute('aria-expanded') === 'true' && buttons()[1].getAttribute('aria-controls') === `ch-fc-day-${DATES[1]}`, `${l}: opened`);
        const detail = elements(m.container).filter((e) => e.getAttribute('id') === `ch-fc-day-${DATES[1]}`);
        assert(detail.length === 1, `${l}: the day's detail`);
        const dayRow = byClass(detail[0], 'ch-fc-steps')[0];
        assert(dayRow.getAttribute('aria-label') === names[1], `${l}: its row is named by the day`);
        assert(show(byClass(dayRow, 'ch-fc-step-time').map(textOf)) === show(['00:00', '01:00', '02:00', '08:00', '14:00', '20:00']), `${l}: its steps ${show(byClass(dayRow, 'ch-fc-step-time').map(textOf))}`);
        assert(show(byClass(dayRow, 'ch-fc-step-temp').map(textOf)) === show(['9°', '8°', '9°–15°', '10°–16°', '11°–17°', '12°–18°']), `${l}: temps ${show(byClass(dayRow, 'ch-fc-step-temp').map(textOf))}`);
        const blockSaid = textOf(byClass(byClass(dayRow, 'ch-fc-step')[2], 'ch-visually-hidden')[0]);
        assert(blockSaid === flat(t('forecast.blockLabel', { time: '02:00', hours: 6, condition: 'Cloudy', low: '9', high: '15' })), `${l}: ${blockSaid}`);
        const facts = elements(byClass(detail[0], 'ch-fc-facts')[0]).filter((e) => e.localName === 'li').map(textOf);
        const want = [t('forecast.sunrise', { time: '06:31' }), t('forecast.sunset', { time: '16:35' }), t('forecast.wind', { speed: '32', dir: 'SW' }), t('forecast.humidity', { value: '81' })].map(flat);
        assert(show(facts) === show(want), `${l}: facts ${show(facts)}`);
        await React.act(async () => { m.click(buttons()[1]); });
        assert(buttons()[1].getAttribute('aria-expanded') === 'false' && buttons()[1].getAttribute('aria-controls') === null && !elements(m.container).some((e) => e.getAttribute('id') === `ch-fc-day-${DATES[1]}`), `${l}: closed again`);
        await React.act(async () => { m.click(buttons()[1]); });
        await React.act(async () => { m.click(buttons()[0]); });
        assert(buttons()[0].getAttribute('aria-expanded') === 'true' && buttons()[1].getAttribute('aria-expanded') === 'false', `${l}: one day at a time`);
        const todayFacts = elements(byClass(byClass(m.container, 'ch-fc-day-detail')[0], 'ch-fc-facts')[0]).filter((e) => e.localName === 'li').map(textOf);
        assert(todayFacts.includes(flat(t('forecast.uv', { value: '3' }))), `${l}: today's UV ${show(todayFacts)}`);
      } finally {
        m.unmount();
      }
    }
  });

  await check('s4. today\'s and tomorrow\'s warnings at the top: "Severe sharav today (38°), until 15:00" with the flame and "Mild dust storm tomorrow" with the wind, in each language; today\'s and tomorrow\'s of one kind both; one whose hour has come is gone; none without warnings', async () => {
    const want: Record<Locale, string[]> = {
      en: ['Severe sharav today (38°), until 15:00', 'Mild dust storm tomorrow'],
      he: ['שרב כבד היום (38°), עד 15:00', 'סופת אבק קלה מחר'],
      ru: ['Сильный шарав сегодня (38°), до 15:00', 'Слабая пылевая буря завтра'],
    };
    for (const l of LOCALES) {
      const m = await openSheet(l);
      try {
        const lines = byClass(m.container, 'ch-fc-warning');
        assert(show(lines.map(textOf)) === show(want[l]), `${l}: ${show(lines.map(textOf))}`);
        const icons = lines.map((e) => elements(e).find((x) => x.localName === 'svg')?.getAttribute('class') ?? '');
        assert(/lucide-flame/.test(icons[0]) && /lucide-wind/.test(icons[1]), `${l}: icons ${show(icons)}`);
      } finally {
        m.unmount();
      }
    }
    // Today's mild sharav and tomorrow's severe one are both at the top; at 15:00 today's has ended and only tomorrow's stays
    const twoSharav = weather({ days: SHEET_DAYS, steps: hourSteps(), warnings: [warning('sharav', DATES[0], { severity: 'mild', high: 33, until: 15 }), warning('sharav', DATES[1], { severity: 'severe', high: 40 })] });
    const both = await openSheet('en', twoSharav);
    try {
      assert(show(byClass(both.container, 'ch-fc-warning').map(textOf)) === show(['Mild sharav today (33°), until 15:00', 'Severe sharav tomorrow (40°)']), `both: ${show(byClass(both.container, 'ch-fc-warning').map(textOf))}`);
    } finally {
      both.unmount();
    }
    const after = await openSheet('en', twoSharav, il('2026-12-01T15:00'));
    try {
      assert(show(byClass(after.container, 'ch-fc-warning').map(textOf)) === show(['Severe sharav tomorrow (40°)']), `after its hour: ${show(byClass(after.container, 'ch-fc-warning').map(textOf))}`);
    } finally {
      after.unmount();
    }
    const none = await openSheet('en', weather({ days: SHEET_DAYS, steps: hourSteps() }));
    try {
      assert(byClass(none.container, 'ch-fc-warnings').length === 0 && byClass(none.container, 'ch-fc-day-warn').length === 0, 'no warnings');
    } finally {
      none.unmount();
    }
  });

  await check('s4. the sheet\'s CSS: the sheet re-exports the module\'s string; nothing under 11 px, logical properties only, no hover, no colour literal; every colour is a theme token, its text pairs held; the day buttons are at least 44 px; the rows scroll sideways inside themselves', () => {
    assert(FORECAST_SHEET_CSS === PLAIN_SHEET_CSS, 'the re-export');
    const problems = lintCss(FORECAST_SHEET_CSS);
    assert(problems.length === 0, problems.join('; '));
    const defined = new Set(cssBlocks(APP_THEME_CSS).flatMap(([, body]) => customProps(body).map(([name]) => name)).concat(cssBlocks(APP_SCREEN_CSS).flatMap(([, body]) => customProps(body).map(([name]) => name))));
    const used = [...new Set([...FORECAST_SHEET_CSS.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]))];
    for (const token of used) assert(defined.has(token), `${token} is not a theme token`);
    const colours = [...FORECAST_SHEET_CSS.matchAll(/(?:^|[;{\s])color:\s*(var\(--[\w-]+\))/g)].map((m) => m[1]);
    assert(colours.length > 0 && colours.every((c) => ['var(--ch-muted)', 'var(--ch-accent)', 'var(--ch-text)'].includes(c)), `colours ${show(colours)}`);
    // The sheet's panel is the page's ground (.ch-sheet, --ch-bg; smoke-app-ui #2j)
    for (const [fg, bg] of [['--ch-text', '--ch-bg'], ['--ch-muted', '--ch-bg'], ['--ch-accent', '--ch-bg']]) assert(TEXT_PAIRS.some(([a, b]) => a === fg && b === bg), `${fg} on ${bg}`);
    assert(/\.ch-fc-day-btn \{[^}]*min-block-size: 48px/.test(FORECAST_SHEET_CSS), 'a day button is at least 44 px');
    assert(/\.ch-fc-steps \{[^}]*overflow-x: auto/.test(FORECAST_SHEET_CSS) && /\.ch-fc-step \{[^}]*flex: none/.test(FORECAST_SHEET_CSS), 'the rows scroll inside themselves');
    // Each step holds a reader's line (.ch-visually-hidden, position: absolute). An absolutely positioned box escapes a scroll
    // box that is not positioned: its containing block would be the sheet (position: relative), so the lines along a 3000 px
    // row widened the whole sheet, which then scrolled sideways (owner 2026-12-01; headless Chrome: the sheet 3229 px wide in
    // 500, and 500 with the row positioned). The row is their containing block, so only the row scrolls.
    assert(/\.ch-fc-steps \{[^}]*position: relative;/.test(FORECAST_SHEET_CSS), 'the row is positioned: its hidden lines stay inside it, and only the row scrolls sideways');
    // The row scrolls freely with the platform's own momentum (owner 2026-12-01: "can horizontal scroll have some inertia?"):
    // no snap points, which on iOS cut a fling short at the next hour every ~54 px.
    assert(!/scroll-snap/.test(FORECAST_SHEET_CSS), 'no scroll snapping: the row keeps its inertia');
    assert(/\.ch-fc-day-btn:focus-visible \{[^}]*outline: 2px solid var\(--ch-accent\)/.test(FORECAST_SHEET_CSS) && /\.ch-fc-steps:focus-visible \{[^}]*outline: 2px solid var\(--ch-accent\)/.test(FORECAST_SHEET_CSS), 'a visible focus');
  });

  await check('React logged no warning (keys, nesting, attributes, act)', () => {
    assert(reactWarnings.length === 0, `React warned: ${show(reactWarnings.slice(0, 3))}`);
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
