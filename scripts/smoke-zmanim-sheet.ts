// Smoke test for the home's zmanim: the header's zmanim button (HomeHeader, a clock with a small sun) and its two lines, the screen the
// button opens (app/[locale]/(app)/dashboard/ZmanimSheet.tsx, with the real drawing, src/lib/zman-levels), the single day's
// request (src/lib/calendar-view/zmanim-list.ts) and the rows of the public city pages (components/app-ui/ZmanimRows.tsx, their CSS
// src/lib/calendar-view/zmanim-sheet-css.ts), with the real messages in en, he (RTL) and ru, in real React (react-dom/client with
// act on scripts/lib/fake-dom.ts; scripts/lib/zman-stage.ts lets the drawing run there). The route behind them is
// smoke-zmanim-api.ts's, the range's request smoke-zmanim-range.ts's; how the drawing stands is smoke-zman-levels-*.ts's; the
// container (the button only for the Jewish calendar, the link, Telegram's Back, midnight) is smoke-calendar-home-render.ts's
// #126-#128.
//
// What it pins:
//   - the button: only when the home gives it a handler, beside Send and before the menu, with the dialog's aria
//     attributes, the clock icon hidden from readers, and its label in each language;
//   - the rows in each language, of the public pages and of the screen: every row named with its opinion, its time in 24 hours in
//     the person's zone (not the device's), the candle lighting, the candle lighting "not before" and the three ends (of Shabbat, of
//     Yom Tov, of both) in the accent, a dash and a reader's text where the sun makes no such zman, a fast on its row; the public
//     pages' times left to right inside Hebrew and their halachic hour line (the editor's own "name (opinion)" message);
//   - the screen: the dialog's name, the title (today's, else the plain one), the place and the set ("חריש · ספרדי"), the Gregorian
//     and the Hebrew date (gematriya in Hebrew); the first request is 14 days from 4 before the home's today; the list and
//     the circle by the one arrow, which is the kit's icon library's (lucide); Study's hand in the sun's place;
//   - the days: more on both sides as the list is scrolled, a picked day (the home's date sheet, its week, its Hebrew dates, its
//     years) and "Back to now", an older window that lands after a newer one dropped, a slow window and a failed one said over the days
//     there are, a failed edge with Retry in the list, days counted by another place never mixed in;
//   - the states: a first request that is slow shows a status, one that fails (an answer, a thrown error) says so with Retry, a
//     browser that cannot draw says the same; no saved place shows the editor's note with its way to Settings; no place at all shows
//     the other note and no drawing;
//   - closing: Escape, a tap on the home over the sheet, Close (only where Telegram has no Back button), what Telegram's Back does;
//     nothing runs or is listened to afterwards;
//   - the visitor's page (spec 2026-12-26-zmanim-visitor-design.md §3): the same layers in the page's own <main>, no dialog, no scrim,
//     no Escape and nothing that closes; the place's line a button only there, with its words, its key, no drag from it and its line on
//     a short phone; another city asked for round the day on the screen while the old days stay (slow, late, failed), the day, the
//     level and the view kept; the date sheet told to the page;
//   - the clock: once a minute, not while hidden, at once when shown again, over midnight and days later; the theme; the circle's view
//     remembered on the device (a device that keeps nothing too); Telegram's header in the circle's colour and back, not in a card;
//   - the request: the URL, the init data in the header only, and every way it can fail read as `failed` and logged;
//   - the header's two zman lines (zmanWindowOf and its button): the zman that passed last (yesterday's last before today's
//     first) over the earliest still ahead (tomorrow's first after today's last), a time the sun does not make skipped, a
//     day's list asked only when needed, nothing without a saved place; each line names it with the sheet's own words, its
//     time in the list's zone, "Yesterday:" or "Tomorrow:" for the other day's, the accent for a window row; the button
//     opens the zmanim (no lines without the zmanim button);
//   - the CSS of both: nothing under 11 px, logical properties only, no hover, no colour literal, and only the contrast
//     pairs the app's design smoke already holds; the header's room: the usual three buttons beside the day from 320 px.
// React must log no warning. No network, no DB. Run under three process zones (this file re-runs itself as child
// processes, so one command covers UTC, Asia/Jerusalem and America/New_York): the times are the person's zone's, never the
// process's.
//   npx tsx scripts/smoke-zmanim-sheet.ts

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import React, { createElement, type ComponentProps, type ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider, createTranslator } from 'next-intl';
import { HomeHeader } from '../app/[locale]/(app)/dashboard/HomeHeader';
import { HOME_SHELL_CSS } from '../app/[locale]/(app)/dashboard/home-shell';
import { ZmanimSheet, type ZmanimSheetProps } from '../app/[locale]/(app)/dashboard/ZmanimSheet';
import { AppScreen } from '../components/app-ui/AppScreen';
import { ZmanimRows } from '../components/app-ui/ZmanimRows';
import { ZMANIM_SHEET_CSS } from '../src/lib/calendar-view/zmanim-sheet-css';
import { CIRCLE_QUERY, ZMAN_SCREEN_CSS } from '../src/lib/calendar-view/zman-screen-css';
import { APP_TOKENS } from '../components/app-ui/tokens';
import { ZMAN_CIRCLE_KEY } from '../src/lib/calendar-view/home-storage';
import { CIRCLE_HEAD_TOP, LIST_SHEET_TOP, TOP_INSET, ZMAN_LEVELS_CSS } from '../src/lib/zman-levels/css';
import { measureLevels } from '../src/lib/zman-levels/metrics';
import { addDaysToKey } from '../src/lib/calendar-view/store';
import { fastName, zmanLineName, zmanRowName, type ZmanWordsT } from '../src/lib/calendar-view/zman-words';
import { APP_THEME_CSS } from '../components/app-ui/theme';
import { APP_SCREEN_CSS } from '../components/app-ui/screen';
import { SKY_CSS } from '../components/app-ui/sky-css';
import { formatDayLong } from '../src/lib/calendar-view/format';
import { hebrewFullDate } from '../src/lib/calendar-view/hebrew-date';
import { zoneLabel } from '../src/lib/calendar-view/home-client';
import type { ZmanOpinion } from '../src/lib/calendar-view/zman-spec';
import { fetchZmanimList, formatHalachicHour, isZmanimList, zmanWindowOf, type ZmanAt, type ZmanimCountedDay, type ZmanimListResponse, type ZmanimRangeOutcome } from '../src/lib/calendar-view/zmanim-list';
import { CITIES } from '../src/site/cities';
import { elements, fakeDocument, FakeElement, fakeTelegram, fakeWindow, installWindow, memoryStorage, mount, type FakeNode } from './lib/fake-dom';
import { openStage } from './lib/zman-stage';
import { ChevronDown, ChevronLeft, ChevronRight, LoaderCircle } from 'lucide-react';
import { pacedColour } from '../src/lib/sky/paced-colour';
import { lintCss } from './lib/css-lint';
import { cssBlocks, customProps, TEXT_PAIRS } from './lib/css-resolve';

const ROOT = path.resolve(__dirname, '..');
const ZONES = ['UTC', 'Asia/Jerusalem', 'America/New_York'] as const;
const CHILD = 'ZMANIM_SHEET_SMOKE_CHILD';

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

// ---- React must not warn; the app's own log lines are kept apart ----

const reactWarnings: string[] = [];
const appLogs: string[] = [];
for (const level of ['error', 'warn'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    const text = args.map(String).join(' ');
    if (text.startsWith('(node:')) return original(...args);
    if (text.startsWith('[zmanim-list]') || text.startsWith('[zmanim-sheet]') || text.startsWith('[zman-levels]') || text.startsWith('[sky-times]')) {
      appLogs.push(text.slice(0, 300));
      return;
    }
    reactWarnings.push(text.slice(0, 300));
  };
}

// ---- Rendering ----

const TZ = 'Asia/Jerusalem';
const noop = () => undefined;

function inIntl(locale: Locale, el: ReactElement): ReactElement {
  const provider = { locale, messages: messages[locale], timeZone: TZ } as ComponentProps<typeof NextIntlClientProvider>;
  return createElement(NextIntlClientProvider, provider, el);
}

const byClass = (node: FakeNode, cls: string): FakeElement[] => elements(node).filter((e) => e.className.split(' ').includes(cls));
const byLabel = (node: FakeNode, label: string): FakeElement => {
  const found = elements(node).filter((e) => e.getAttribute('aria-label') === label);
  assert(found.length === 1, `${found.length} elements labelled ${show(label)}`);
  return found[0];
};
/** The text a reader sees under a node (the markup's text nodes, joined). */
const textOf = (node: FakeNode): string => node.textContent.replace(/\s+/g, ' ').trim();
/** A message as textOf reads the page: Russian's no-break spaces (smoke-site-truth T6) read as plain ones. */
const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();
async function settle(): Promise<void> {
  await React.act(async () => {
    for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve));
  });
}

// ---- Fixtures: Harish on Wednesday 28 October 2026 (Israel is on standard time, UTC+2, since the 25th) ----

const TODAY = '2026-10-28';
/** A wall time in Israel in winter (UTC+2) as the instant the server sends. */
const il = (day: string, hhmm: string): string => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), h - 2, m)).toISOString();
};
const row = (day: string, key: string, hhmm: string | null, opinion: ZmanOpinion | null = null) => ({ key, opinion, at: hhmm === null ? null : il(day, hhmm) });

/** What the server really answers for Harish on 2026-10-28 (smoke-zmanim-api.ts pins them): 55:24 and 66:29, a second under Zmanei Yosef's 55:25 and 66:30. */
const HARISH_HOURS = { gra: { opinion: 'gra', ms: 3_324_000 }, mga: { opinion: 'mga', ms: 3_988_800 } } as const;

function harish(day = TODAY, o: Partial<ZmanimListResponse> = {}): ZmanimListResponse {
  return {
    day,
    tz: TZ,
    community: 'sephardi',
    place: { source: 'saved', name: 'חריש' },
    rows: [
      row(day, 'ALOT', '04:44'),
      row(day, 'NETZ', '05:54'),
      row(day, 'SOF_SHMA_MGA', '08:03', 'mga'),
      row(day, 'SOF_SHMA_GRA', '08:37', 'gra'),
      row(day, 'PLAG_YALKUT_YOSEF', '15:59', 'yalkutYosef'),
      row(day, 'SHKIA', '16:55'),
      row(day, 'TZEIT', '17:09'),
      row(day, 'CHATZOT_HALAYLA', '23:24'),
    ],
    hours: [HARISH_HOURS.gra, HARISH_HOURS.mga],
    ...o,
  };
}
/** That list as a day of a range: with what the drawing counts it by (nothing with no place). */
const counted = (list: ZmanimListResponse): ZmanimCountedDay => {
  const at = (key: string, hhmm: string) => list.rows.find((r) => r.key === key)?.at ?? il(list.day, hhmm);
  const hour = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 12;
  const [start, end, dawn, night] = [at('NETZ', '05:54'), at('SHKIA', '16:55'), at('ALOT', '04:44'), at('TZEIT', '17:59')];
  const mga = list.community === 'chabad' ? null : { start: dawn, end: night, hourMs: hour(dawn, night) };
  return { ...list, counts: list.place === null ? null : { start, end, hourMs: hour(start, end), mga, midday: il(list.day, '11:24'), midnight: il(list.day, '23:24'), heightCounted: list.community === 'sephardi', inIsrael: true } };
};
type DayAnswer = (day: string) => ZmanimListResponse;
type RangeAnswer = (from: string, days: number) => ZmanimRangeOutcome | Promise<ZmanimRangeOutcome>;
/** The days asked for, each made by `day`. */
const rangeOf = (day: DayAnswer): RangeAnswer => (from, days) => ({ kind: 'ok', days: Array.from({ length: days }, (_, i) => counted(day(addDaysToKey(from, i)))) });

/** What listens on the document (its own listeners, which the shared fake DOM drops). */
const onDocument: Array<{ type: string; fn: (e: Row) => void }> = [];
const fireDocument = (type: string) => React.act(async () => {
  for (const l of [...onDocument]) if (l.type === type) l.fn({ type });
});
function listenToTheDocument() {
  fakeDocument.addEventListener = (type: string, fn: (e: Row) => void) => void onDocument.push({ type, fn });
  fakeDocument.removeEventListener = (type: string, fn: (e: Row) => void) => {
    const i = onDocument.findIndex((l) => l.type === type && l.fn === fn);
    if (i >= 0) onDocument.splice(i, 1);
  };
}

/** The screen's clock: it stands still, and its timers run when a check says so. */
function fakeClock(at: number) {
  const clock = { at, timers: new Map<number, { at: number; run: () => void }>() };
  let id = 0;
  return Object.assign(clock, {
    now: () => clock.at,
    setTimer: (run: () => void, ms: number) => {
      const n = ++id;
      clock.timers.set(n, { at: clock.at + ms, run });
      return () => void clock.timers.delete(n);
    },
    /** Time passes, with the timers that fall due on the way. */
    pass: async (ms: number) => {
      const end = clock.at + ms;
      for (;;) {
        const due = [...clock.timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        clock.timers.delete(due[0]);
        clock.at = due[1].at;
        await React.act(async () => due[1].run());
      }
      clock.at = end;
      await settle();
    },
  });
}

listenToTheDocument();
const stage = openStage({ FakeElement, document: fakeDocument, window: fakeWindow });

interface OpenOptions {
  today?: string;
  /** The wall time it is there. */
  time?: string;
  props?: Partial<ZmanimSheetProps>;
  messages?: Row;
  /** In Telegram: the Bot API's version. */
  telegram?: string;
  /** The device keeps what it kept. */
  keep?: boolean;
}

/** The screen on a phone, open, with its answers in and its frames run. */
async function openScreen(locale: Locale, answer: RangeAnswer, o: OpenOptions = {}) {
  const today = o.today ?? TODAY;
  if (!o.keep) fakeWindow.localStorage = memoryStorage();
  const calls: string[] = [];
  const tg = o.telegram ? fakeTelegram(calls, o.telegram) : null;
  fakeWindow.Telegram = tg ? { WebApp: tg } : undefined;
  const asked: Array<[from: string, days: number]> = [];
  const events: string[] = [];
  const clock = fakeClock(Date.parse(il(today, o.time ?? '12:00')));
  const cancelRef: { current: (() => void) | null } = { current: null };
  const load: ZmanimSheetProps['load'] = (from, days) => {
    asked.push([from, days]);
    return Promise.resolve().then(() => answer(from, days));
  };
  const props: ZmanimSheetProps = {
    locale, today, weekStart: 0, hebrewDates: true, pickerMode: 'gregorian', load, clock,
    onOpenSettings: () => events.push('settings'), onClose: () => events.push('close'), onBroken: (error) => events.push(`broken: ${error instanceof Error ? error.message : String(error)}`), cancelRef, ...o.props,
  };
  const el = (over: Partial<ZmanimSheetProps> = {}) => {
    const provider = { locale, messages: o.messages ?? messages[locale], timeZone: TZ } as ComponentProps<typeof NextIntlClientProvider>;
    return createElement(NextIntlClientProvider, provider, createElement(AppScreen, null, createElement(ZmanimSheet, { ...props, ...over })));
  };
  const m = mount(el());
  const calm = async () => {
    for (let i = 0; i < 4; i++) {
      await settle();
      await stage.frames();
    }
  };
  await calm();
  await stage.resized(); // the screen's own Close and note are in the drawing now
  await calm();
  const one = (cls: string): FakeElement => {
    const found = byClass(m.container, cls);
    assert(found.length === 1, `${found.length} elements .${cls}`);
    return found[0];
  };
  return {
    m, asked, events, clock, cancelRef, calls, tg, calm, one,
    draw: (over: Partial<ZmanimSheetProps>) => m.render(el(over)),
    press: async (target: FakeElement) => {
      await stage.click(target);
      await calm();
    },
    /** The one arrow over the line, which must lead that way now. */
    arrow: (way: 'open' | 'back') => {
      const arrow = one('zl-arrow');
      assert(isTurned(arrow) === (way === 'back'), `the arrow does not lead ${way === 'back' ? 'back' : 'to the circle'}`);
      return arrow;
    },
    /** A finger down the list, let go standing: `by` px up the screen shows what is under. */
    scroll: async (by: number) => {
      const root = one('zl');
      const at = { pointerId: 7, clientX: 200 };
      const t = Date.now() - 5000; // over by the next press
      await stage.fire(root, 'pointerdown', { ...at, clientY: 700, timeStamp: t });
      for (let i = 1; i <= 10; i++) await stage.fire(root, 'pointermove', { ...at, clientY: 700 - (by * i) / 10, timeStamp: t + i * 16 });
      await stage.fire(root, 'pointerup', { ...at, clientY: 700 - by, timeStamp: t + 600 });
      await calm();
    },
    /** The date over the rows, from the button that opens the picker. */
    date: () => one('zl-date').getAttribute('aria-label') ?? '',
    title: () => textOf(one('zl-title')),
  };
}
type Screen = Awaited<ReturnType<typeof openScreen>>;
/** The arrow leads back to the list: the screen is on the circle, or on its way there. */
function isTurned(arrow: FakeElement): boolean {
  return arrow.className.split(' ').includes('zl-turned');
}

/** While `run` runs, a media query is answered by the stage's size, as a browser does (the fake window answers no to all). */
async function withMedia(run: () => Promise<void>): Promise<void> {
  const was = fakeWindow.matchMedia;
  const one = (query: string): boolean => [...query.matchAll(/\((min|max)-(width|height): ([\d.]+)px\)/g)].every(([, end, side, px]) => (end === 'min' ? stage.size[side as 'width'] >= Number(px) : stage.size[side as 'width'] <= Number(px)));
  fakeWindow.matchMedia = (query: string) => ({ ...was(query), matches: query.includes('width') || query.includes('height') ? query.split(',').some(one) : false });
  try {
    await run();
  } finally {
    fakeWindow.matchMedia = was;
  }
}
const isWhole = (s: Screen) => s.one('ch-zs-sheet').className.split(' ').includes('is-whole');

/** A row of the list as it is drawn and as it is read out. */
interface DrawnRow { said: string; time: string; name: string; under: string; accent: boolean; day: boolean }
const rowsOn = (s: Screen): DrawnRow[] =>
  elements(byClass(s.m.container, 'zl-rows')[0]).filter((e) => e.localName === 'li').map((li) => {
    const words = (cls: string) => byClass(li, cls).map((e) => textOf(e)).filter(Boolean).join(' ');
    const classes = li.className.split(' ');
    return { said: textOf(byClass(li, 'zl-said')[0]), time: words('zl-t'), name: words('zl-n'), under: words('zl-f') + words('zl-l'), accent: classes.includes('zl-w'), day: classes.includes('zl-day') };
  });
const drawn = (s: Screen, name: string): DrawnRow => {
  const found = rowsOn(s).filter((r) => !r.day && r.said.startsWith(`${name},`));
  assert(found.length > 0, `no row ${show(name)} in ${show(rowsOn(s).map((r) => r.said))}`);
  return found[0];
};
/** Where the screen is, by its arrow. */
const levelOf = (s: Screen): 'list' | 'circle' => (isTurned(s.one('zl-arrow')) ? 'circle' : 'list');
const dialogOf = (s: Screen) => elements(s.m.container).filter((e) => e.getAttribute('role') === 'dialog')[0];
const buttonNamed = (node: FakeNode, name: string) => elements(node).filter((e) => e.localName === 'button' && (e.getAttribute('aria-label') === name || textOf(e) === name));

/** How far the place's button answers over and under its words (its pseudo-element, css.ts), in px. */
const placeReach = (): [over: number, under: number] => {
  const m = /\.zl-place-pick::after \{[^}]*inset-block:\s*-(\d+)px -(\d+)px/.exec(ZMAN_LEVELS_CSS);
  assert(m, 'the place\'s button has no height of its own');
  return [Number(m[1]), Number(m[2])];
};

/** The public pages' rows, as their server draws them. */
const publicRows = (locale: Locale, list: ZmanimListResponse, from: Row = messages[locale]): FakeElement => {
  const t = createTranslator({ locale, messages: from, namespace: 'calendarHome' }) as unknown as ZmanWordsT;
  const m = mount(createElement('div', null, createElement(ZmanimRows, { list, locale, t })));
  const found = m.container;
  return found;
};
const rowsIn = (node: FakeNode) => byClass(node, 'ch-zl-row');
const rowIn = (node: FakeNode, key: string) => rowsIn(node).filter((r) => r.getAttribute('data-zman') === key)[0];
const nameIn = (row: FakeElement) => textOf(byClass(row, 'ch-zl-name')[0]);
const timeIn = (row: FakeElement) => textOf(byClass(row, 'ch-zl-time')[0]);
const hoursIn = (node: FakeNode) => textOf(byClass(node, 'ch-zl-hours')[0]);

async function runChecks(): Promise<void> {
  console.log(`process TZ=${process.env.TZ} (Intl: ${Intl.DateTimeFormat().resolvedOptions().timeZone})`);
  installWindow();

  // ================= The button =================

  await check('the zmanim button: no handler, no button; with one, a 44 px icon button after Send and before the menu, aria-haspopup="dialog" and aria-expanded following the sheet, the icon hidden from readers, labelled in each language', () => {
    const header = (locale: Locale, extra: Row) =>
      renderToString(inIntl(locale, createElement(HomeHeader, { today: null, hebrewDates: true, zone: null, sendOpen: false, menuOpen: false, onSend: noop, onMenu: noop, ...extra })));
    for (const locale of LOCALES) {
      const label = messages[locale].calendarHome.header.zmanim;
      const without = header(locale, {});
      assert(!without.includes(`aria-label="${label}"`) && (without.match(/<button/g) ?? []).length === 2, `${locale}: a zmanim button without a handler`);
      const closed = header(locale, { onZmanim: noop, zmanimOpen: false });
      const opened = header(locale, { onZmanim: noop, zmanimOpen: true });
      const sun = /<button([^>]*aria-label="([^"]*)"[^>]*)>(<svg[^>]*>[\s\S]*?<\/svg>)<\/button>/g;
      const buttons = [...closed.matchAll(sun)].map((m) => ({ attrs: m[1], label: m[2], icon: m[3] }));
      assert(buttons.length === 3 && buttons[1].label === label, `${locale}: ${show(buttons.map((b) => b.label))}`);
      assert(buttons[0].label === messages[locale].calendarHome.header.send && buttons[2].label === messages[locale].calendarHome.header.menu, `${locale}: the zmanim button sits between Send and the menu`);
      assert(/class="ch-icon-btn"/.test(buttons[1].attrs) && /aria-haspopup="dialog"/.test(buttons[1].attrs) && /aria-expanded="false"/.test(buttons[1].attrs) && /type="button"/.test(buttons[1].attrs), `${locale}: ${buttons[1].attrs}`);
      assert(/aria-hidden="true"/.test(buttons[1].icon) && /ch-zman-icon/.test(buttons[1].icon) && !/lucide-(?:sunset|clock)/.test(closed), `${locale}: the icon ${buttons[1].icon.slice(0, 120)}`);
      assert(/aria-expanded="true"/.test(opened.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? ''), `${locale}: expanded while open`);
    }
    assert(messages.en.calendarHome.header.zmanim === 'Zmanim' && messages.he.calendarHome.header.zmanim === 'זמני היום' && messages.ru.calendarHome.header.zmanim === 'Зманим', 'the labels');
  });

  await check('the zmanim button is a clock with a small sun (owner 2026-12-27): drawn in its box, in a plain 44 px icon button labelled "Zmanim" in each language, with or without Hebrew dates; the Hebrew date stays on its line under the title; no date tile, its label or its CSS remains', () => {
    const header = (locale: Locale, extra: Row) =>
      renderToString(inIntl(locale, createElement(HomeHeader, { today: TODAY, hebrewDates: true, zone: null, sendOpen: false, menuOpen: false, onSend: noop, onMenu: noop, onZmanim: noop, ...extra })));
    const FULL: Record<Locale, string> = { en: '17 Cheshvan 5787', he: 'י״ז בחשון תשפ״ז', ru: '17 хешвана 5787' };
    for (const locale of LOCALES) {
      const label = messages[locale].calendarHome.header.zmanim;
      for (const hebrewDates of [true, false]) {
        const html = header(locale, { hebrewDates });
        const button = new RegExp(`<button type="button" class="ch-icon-btn" aria-label="${label}" aria-haspopup="dialog" aria-expanded="false">([^]*?)</button>`).exec(html);
        // Drawn in the icon's 24 px box, its strokes' ends included: a ray past it is cut off
        const ends = [...(button?.[1] ?? '').matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].flatMap((m) => [Number(m[1]), Number(m[2])]);
        assert(ends.length > 12 && ends.every((v) => v >= 0.8 && v <= 23.2), `${locale}: the icon leaves its box: ${show(ends)}`);
        assert(button && /ch-zman-icon/.test(button[1]) && !/lucide-(?:sunset|clock)/.test(html), `${locale} ${hebrewDates}: the clock: ${button?.[1] ?? html.slice(0, 1600)}`);
        assert(!html.includes('ch-head-hdate'), `${locale}: no date tile`);
      }
      assert(header(locale, {}).includes(`<p class="ch-head-sub ch-head-line">${FULL[locale]}</p>`), `${locale}: the date on its line`);
      assert(!('zmanimOnDate' in messages[locale].calendarHome.header), `${locale}: the tile's label is gone`);
    }
    assert(!/ch-head-hdate/.test(HOME_SHELL_CSS), 'the tile\'s CSS is gone');
  });

  // ================= The rows: the public pages' and the screen's =================

  const NAMES: Record<Locale, string[]> = {
    en: ['Dawn (alot hashachar)', 'Sunrise', 'Latest time for Shema (MGA)', 'Latest time for Shema (GRA)', 'Plag hamincha (Yalkut Yosef)', 'Sunset', 'Nightfall (tzeit hakochavim)', 'Midnight (chatzot halayla)'],
    he: ['עלות השחר', 'הנץ החמה', 'סוף זמן קריאת שמע (מג״א)', 'סוף זמן קריאת שמע (גר״א)', 'פלג המנחה (ילקוט יוסף)', 'שקיעה', 'צאת הכוכבים', 'חצות הלילה'],
    ru: [],
  };
  const TIMES = ['04:44', '05:54', '08:03', '08:37', '15:59', '16:55', '17:09', '23:24'];
  const HOURS: Record<Locale, string> = {
    en: 'Halachic hour: 55:24 (GRA) · 66:29 (MGA)',
    he: 'שעה זמנית: 55:24 (גר״א) · 66:29 (מג״א)',
    ru: 'Галахический час: 55:24 (ГРА) · 66:29 (Маген Авраам)',
  };

  await check('the public pages\' rows in each language: every one named with its opinion, its time in 24 hours inside <bdi dir="ltr">, the hour line with each opinion, and no key left bare', () => {
    for (const locale of LOCALES) {
      const list = publicRows(locale, harish());
      const names = rowsIn(list).map(nameIn);
      if (locale !== 'ru') assert(show(names) === show(NAMES[locale]), `${locale}: ${show(names)}`);
      else assert(names[3] === 'Конец времени Шма (ГРА)' && names[2] === 'Конец времени Шма (Маген Авраам)', `names ${show(names)}`);
      assert(show(rowsIn(list).map(timeIn)) === show(TIMES), `${locale}: times`);
      for (const r of rowsIn(list)) {
        const bdi = elements(r).filter((e) => e.localName === 'bdi');
        assert(bdi.length === 1 && bdi[0].getAttribute('dir') === 'ltr', `${locale}: a time in <bdi dir="ltr">`);
      }
      assert(hoursIn(list) === HOURS[locale], `${locale}: ${hoursIn(list)}`);
      assert(!/zmanimList\.|calendarHome\./.test(textOf(list)), 'a key left bare');
      assert(rowsIn(list).every((r) => elements(r).every((e) => e.localName !== 'button' && e.localName !== 'a')), 'a control inside a row');
    }
  });

  await check('the screen in each language: a dialog named "Today\'s zmanim" with that title, the place and the set under it, the day in Gregorian and Hebrew (the year in gematriya; in Russian the month in the genitive), and today\'s rows in the server\'s order, each drawn and read out with its opinion and its time in 24 hours; no key left bare; Hebrew is drawn from the right', async () => {
    const WANT = {
      en: { place: 'Harish', title: 'Today’s zmanim', under: 'Harish · Sephardi', day: 'Wednesday, 28 October', hebrew: '17 Cheshvan 5787' },
      he: { place: 'חריש', title: 'זמני היום', under: 'חריש · ספרדי', day: formatDayLong(TODAY, 'he'), hebrew: hebrewFullDate(TODAY, 'he') },
      ru: { place: 'Хариш', title: 'Зманим на сегодня', under: 'Хариш · Сефардский', day: formatDayLong(TODAY, 'ru'), hebrew: hebrewFullDate(TODAY, 'ru', messages.ru.calendarHome.hebrewMonthGenitive as string[]) },
    };
    assert(/^י״ז בחשון.*תשפ״ז$/.test(WANT.he.hebrew) && /хешвана 5787$/.test(WANT.ru.hebrew), 'the Hebrew dates themselves');
    for (const locale of LOCALES) {
      const want = WANT[locale];
      const s = await openScreen(locale, rangeOf((day) => harish(day, { place: { source: 'saved', name: want.place } })));
      try {
        assert(dialogOf(s).getAttribute('aria-label') === want.title && s.title() === want.title, `${locale}: title ${s.title()}`);
        assert(textOf(s.one('zl-place')) === want.under, `${locale}: ${textOf(s.one('zl-place'))}`);
        const list = publicRows(locale, harish());
        const today = rowsOn(s).findIndex((r) => r.day && r.said === flat(`${want.day}, ${want.hebrew}`));
        assert(today >= 0, `${locale}: no ${want.day}, ${want.hebrew} in ${show(rowsOn(s).filter((r) => r.day))}`);
        const rows = rowsOn(s).slice(today + 1, today + 9);
        // The same words as the public pages': one place names a zman
        assert(show(rows.map((r) => r.said)) === show(rowsIn(list).map((r) => `${nameIn(r)}, ${timeIn(r)}`)), `${locale}: ${show(rows.map((r) => r.said))}`);
        assert(rows.every((r) => r.said.startsWith(r.name.slice(0, 5)) && r.said.endsWith(r.time)), `${locale}: what is drawn is what is read`);
        assert(!/zmanimList\.|calendarHome\.|zmanim\.levels/.test(textOf(s.m.container)), 'a key left bare');
        assert(s.one('zl').getAttribute('dir') === (locale === 'he' ? 'rtl' : 'ltr'), `${locale}: the direction`);
      } finally {
        s.m.unmount();
      }
    }
  });

  await check('the times are the person\'s zone\'s, not the device\'s: 20:56Z is 16:56 in New York and 22:56 in Israel, whatever zone this process runs in', async () => {
    for (const [zone, want] of [['America/New_York', '16:56'], ['Asia/Jerusalem', '22:56']] as const) {
      const list = (day: string) => harish(day, { tz: zone, rows: [{ key: 'NETZ', opinion: null, at: `${day}T11:00:00.000Z` }, { key: 'SHKIA', opinion: null, at: `${day}T20:56:00.000Z` }] });
      assert(timeIn(rowIn(publicRows('en', list(TODAY)), 'SHKIA')) === want, `${zone}: the public rows`);
      const s = await openScreen('en', rangeOf(list));
      try {
        assert(drawn(s, 'Sunset').time === want, `${zone}: ${show(drawn(s, 'Sunset'))}`);
      } finally {
        s.m.unmount();
      }
    }
  });

  await check('a Friday and a Saturday: the candle lighting, the candle lighting "not before" and the three ends (Shabbat, Yom Tov, Shabbat and Yom Tov) are in the accent, named in each language, on the public pages and on the screen; a plain row is not in the accent', async () => {
    const friday = '2026-10-30';
    const saturday = '2026-10-31';
    const expected = {
      en: ['Candle lighting', 'Shabbat ends', 'Yom Tov ends', 'Shabbat and Yom Tov end', 'Candle lighting after'],
      he: ['הדלקת נרות', 'צאת השבת', 'צאת החג', 'צאת השבת והחג', 'הדלקת נרות אחרי'],
      ru: ['Зажигание свечей', 'Исход Шаббата', 'Исход праздника', 'Исход Шаббата и праздника', 'Зажигание свечей после'],
    };
    const keys = ['SHABBAT_ENDS', 'YOM_TOV_ENDS', 'SHABBAT_YOM_TOV_ENDS', 'CANDLE_LIGHTING_NOT_BEFORE'];
    const list = (day: string) =>
      day === friday ? harish(day, { rows: [row(day, 'NETZ', '05:55'), row(day, 'CANDLE_LIGHTING', '16:33'), row(day, 'SHKIA', '16:53')] })
      : day === saturday ? harish(day, { rows: [row(day, 'NETZ', '05:56'), row(day, 'SHKIA', '16:52'), row(day, 'TZEIT', '17:07'), ...keys.map((k, i) => row(day, k, `17:2${i + 5}`))] })
      : harish(day);
    for (const locale of LOCALES) {
      const fri = publicRows(locale, list(friday));
      const isKey = (r: FakeElement) => r.className.split(' ').includes('is-key');
      assert(isKey(rowIn(fri, 'CANDLE_LIGHTING')) && nameIn(rowIn(fri, 'CANDLE_LIGHTING')) === expected[locale][0] && !isKey(rowIn(fri, 'SHKIA')), `${locale}: the public Friday`);
      const sat = publicRows(locale, list(saturday));
      assert(show(keys.map((k) => nameIn(rowIn(sat, k)))) === show(expected[locale].slice(1)) && keys.every((k) => isKey(rowIn(sat, k))) && !isKey(rowIn(sat, 'TZEIT')), `${locale}: the public Saturday`);
      const s = await openScreen(locale, rangeOf(list), { today: friday });
      try {
        for (const name of expected[locale]) assert(drawn(s, name).accent, `${locale}: ${name} is not in the accent`);
        const plain = rowsOn(s).filter((r) => !r.day && !expected[locale].some((name) => r.said.startsWith(`${name},`)));
        // The next zman is bold too, in the plain colour: the only plain row with the accent's class
        assert(plain.filter((r) => r.accent).length <= 1, `${locale}: ${show(plain.filter((r) => r.accent).map((r) => r.said))}`);
      } finally {
        s.m.unmount();
      }
    }
  });

  await check('no time that day (the sun does not make it): a dash for the eye, "No time this day" for a reader, no crash, and a hidden hour is a dash too; the rest of the rows keep their times; the screen keeps the row in its place and says it to the eye as well', async () => {
    const polar = (day: string) => harish(day, { rows: [row(day, 'ALOT', null), row(day, 'NETZ', '02:51'), row(day, 'SHKIA', '21:10'), row(day, 'TZEIT', null)], hours: [{ opinion: 'gra', ms: 6344500 }, { opinion: 'mga', ms: null }] });
    for (const locale of LOCALES) {
      const noTime = flat(messages[locale].calendarHome.zmanimList.noTime);
      const list = publicRows(locale, polar(TODAY));
      const alot = rowIn(list, 'ALOT');
      const time = byClass(alot, 'ch-zl-time')[0];
      const dash = elements(time).filter((e) => e.getAttribute('aria-hidden') === 'true')[0];
      assert(alot.className.includes('is-none') && dash.textContent === '—' && textOf(byClass(time, 'ch-visually-hidden')[0]) === noTime, `${locale}: ${textOf(alot)}`);
      assert(timeIn(rowIn(list, 'NETZ')).startsWith('02:51'), 'the rest keep their times');
      assert(hoursIn(list).includes('105:45') && hoursIn(list).includes('—'), `${locale}: the hour line ${hoursIn(list)}`);
      const s = await openScreen(locale, rangeOf((day) => ({ ...polar(day) })));
      try {
        const dawn = nameIn(alot);
        const drawnDawn = drawn(s, dawn);
        assert(drawnDawn.said === `${dawn}, ${noTime}` && drawnDawn.time === '–' && flat(drawnDawn.under).includes(noTime), `${locale}: ${show(drawnDawn)}`);
        const at = rowsOn(s).findIndex((r) => r.said === drawnDawn.said);
        assert(rowsOn(s)[at + 1].time === '02:51', `${locale}: the server's order`);
      } finally {
        s.m.unmount();
      }
    }
  });

  await check('Chabad names one hour, the Baal HaTanya\'s, and no Magen Avraham (en, he, ru); the screen names the set', async () => {
    const chabad = (day: string) => harish(day, { community: 'chabad', hours: [{ opinion: 'baalHatanya', ms: (56 * 60 + 2) * 1000 }] });
    const want = { en: 'Halachic hour: 56:02 (Baal HaTanya)', he: 'שעה זמנית: 56:02 (אדמו״ר הזקן)', ru: 'Галахический час: 56:02 (Баал а-Тания)' };
    for (const locale of LOCALES) {
      assert(hoursIn(publicRows(locale, chabad(TODAY))) === want[locale], hoursIn(publicRows(locale, chabad(TODAY))));
      const s = await openScreen(locale, rangeOf(chabad));
      try {
        assert(textOf(s.one('zl-place')).endsWith(messages[locale].calendarHome.zmanimList.community.chabad), 'the set');
      } finally {
        s.m.unmount();
      }
    }
  });

  await check('a zman and its opinion are worded by the editor\'s own message (calendarHome.zmanim.withOpinion), not by a format of its own, in the public hour line, the public rows and the screen: with that message changed, all three follow it in each language', async () => {
    for (const locale of LOCALES) {
      const changed = JSON.parse(JSON.stringify(messages[locale])) as Row;
      changed.calendarHome.zmanim.withOpinion = '{opinion} => {name}';
      const o = changed.calendarHome.zmanim.opinions;
      const want = `${changed.calendarHome.zmanimList.hourLabel} ${o.gra} => 55:24 · ${o.mga} => 66:29`;
      const list = publicRows(locale, harish(), changed);
      assert(hoursIn(list) === want, `${locale}: ${hoursIn(list)} (want ${want})`);
      assert(nameIn(rowsIn(list)[3]).includes('=>'), `${locale}: the rows follow it too`);
      const s = await openScreen(locale, rangeOf((day) => harish(day)), { messages: changed });
      try {
        assert(rowsOn(s).some((r) => r.said.includes(`${o.gra} =>`)), `${locale}: and the screen`);
      } finally {
        s.m.unmount();
      }
    }
  });

  await check('the icons are the kit\'s icon library\'s (lucide): the drawing\'s arrows are its chevrons and its loader line for line, Close its X, the spinner its Loader with the kit\'s .ch-spin', async () => {
    const pathOf = (html: string) => [...html.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]).join('|');
    const stageSource = fs.readFileSync(path.join(ROOT, 'src/lib/zman-levels/stage.ts'), 'utf8');
    for (const icon of [ChevronLeft, ChevronRight, LoaderCircle]) {
      const d = pathOf(renderToString(createElement(icon)));
      assert(d.length > 5 && stageSource.includes(`'${d}'`), `the drawing's icon is not lucide's: ${d}`);
    }
    const s = await openScreen('en', () => new Promise<ZmanimRangeOutcome>(() => undefined));
    try {
      const status = elements(s.m.container).filter((e) => e.getAttribute('role') === 'status')[0];
      const spinner = elements(status).filter((e) => e.localName === 'svg')[0];
      assert(spinner && spinner.className.split(' ').includes('ch-spin') && spinner.className.includes('lucide') && spinner.getAttribute('aria-hidden') === 'true', `spinner ${spinner ? spinner.className : 'none'}`);
      assert(elements(s.one('ch-zs-close')).some((e) => e.className.includes('lucide-x')), 'Close');
    } finally {
      s.m.unmount();
    }
  });

  // ================= The days =================

  await check('the days: one request for 14 days from 4 before the home\'s today; the answer brings more on the side the list is near; scrolled down, days ahead are asked 14 at a time and the title is no more "Today\'s"; the years\' end asks fewer and none past it', async () => {
    const s = await openScreen('en', rangeOf((day) => harish(day)));
    try {
      assert(show(s.asked[0]) === show(['2026-10-24', 14]), `the first request ${show(s.asked)}`);
      assert(s.asked.slice(1).every(([, n]) => n === 14) && s.asked.some(([from]) => from === '2026-10-10'), `the days before, 4 of which are not enough: ${show(s.asked)}`);
      for (let i = 0; i < 16; i++) await s.scroll(560);
      assert(/^Pick a date: \w+, \d+ November$/.test(s.date()) && s.title() === 'Zmanim', `${s.date()} | ${s.title()}`);
      assert(s.asked.some(([from]) => from === '2026-11-07') && s.asked.some(([from]) => from === '2026-11-21'), `days ahead: ${show(s.asked)}`);
      // Across the year, as the calendar counts
      const edge = await openScreen('en', rangeOf((day) => harish(day)), { today: '2026-12-31' });
      assert(edge.asked[0][0] === '2026-12-27' && rowsOn(edge).some((r) => r.day && r.said.includes('1 January')), `${show(edge.asked[0])}`);
      edge.m.unmount();
      const last = await openScreen('en', rangeOf((day) => harish(day)), { today: '2100-12-30' });
      assert(show(last.asked[0]) === show(['2100-12-18', 14]) && last.asked.every(([from, n]) => addDaysToKey(from, n - 1) <= '2100-12-31'), `the end of the years: ${show(last.asked)}`);
      last.m.unmount();
    } finally {
      s.m.unmount();
    }
  });

  await check('the date opens the home\'s date sheet over the screen (its label, the week from the home\'s first day, Hebrew dates, both calendars); a picked day is asked for and shown, "Back to now" stands and comes back; Escape and what Telegram\'s Back does close the date sheet first and the screen after', async () => {
    const s = await openScreen('en', rangeOf((day) => harish(day)), { props: { weekStart: 1, pickerMode: 'hebrew' } });
    const dialogs = () => elements(s.m.container).filter((e) => e.getAttribute('role') === 'dialog');
    try {
      await s.press(s.one('zl-date'));
      assert(dialogs().length === 2 && dialogs()[1].getAttribute('aria-label') === 'Pick a date', `dialogs ${show(dialogs().map((d) => d.getAttribute('aria-label')))}`);
      const heads = byClass(dialogs()[1], 'ch-picker-weekday').map((e) => textOf(e));
      assert(/^M/.test(heads[0] ?? ''), `the week starts on Monday: ${show(heads)}`);
      assert(/Cheshvan/.test(textOf(dialogs()[1])), 'it opens in the Month\'s calendar');
      // Back closes the picker, then the screen; so does Escape
      await React.act(async () => s.cancelRef.current?.());
      assert(dialogs().length === 1 && s.events.length === 0, 'Back closed the picker alone');
      await s.press(s.one('zl-date'));
      s.m.key(dialogs()[1], 'Escape');
      assert(dialogs().length === 1 && s.events.length === 0, 'Escape closed the picker alone');
      await s.press(s.one('zl-date'));
      const cell = elements(dialogs()[1]).filter((e) => e.getAttribute('data-day') === '2026-11-09')[0];
      assert(cell, 'no 9 November in the grid');
      s.m.click(cell);
      await s.calm();
      assert(dialogs().length === 1 && s.date() === 'Pick a date: Monday, 9 November' && s.title() === 'Zmanim', `${s.date()} ${s.title()}`);
      const back = s.one('zl-back');
      assert(!back.hasAttribute('hidden') && textOf(back) === 'Back to now', 'Back to now');
      await s.press(back);
      assert(s.date() === 'Pick a date: Wednesday, 28 October' && s.title() === 'Today’s zmanim' && s.one('zl-back').hasAttribute('hidden'), `now: ${s.date()}`);
      await React.act(async () => s.cancelRef.current?.());
      assert(show(s.events) === show(['close']), `Back closes the screen: ${show(s.events)}`);
    } finally {
      s.m.unmount();
    }
    assert(s.cancelRef.current === null, 'Back is let go with the screen');
  });

  await check('a far day on a slow server: the days there are stay with a status over them until it comes; a day picked after it wins though its answer lands first; one that fails says so with Retry, which asks for the same days; a touch on the drawing puts that away and the list goes on', async () => {
    const held = new Map<string, (o: ZmanimRangeOutcome) => void>();
    const good = rangeOf((day) => harish(day));
    let hold = false;
    const s = await openScreen('en', (from, days) => (hold ? new Promise<ZmanimRangeOutcome>((resolve) => held.set(from, resolve)) : good(from, days)));
    const next = async () => { // the next month's page, and its last cell but two
      await s.press(s.one('zl-date'));
      const sheet = elements(s.m.container).filter((e) => e.getAttribute('role') === 'dialog')[1];
      const forward = elements(sheet).filter((e) => e.localName === 'button' && /next/i.test(e.getAttribute('aria-label') ?? ''))[0];
      assert(forward, 'the page\'s arrow');
      for (let i = 0; i < 3; i++) s.m.click(forward);
      const cells = elements(sheet).filter((e) => e.getAttribute('data-day') !== null);
      return { cell: (n: number) => cells[n], day: (n: number) => cells[n].getAttribute('data-day') as string };
    };
    try {
      hold = true;
      const a = await next();
      const first = a.day(10);
      s.m.click(a.cell(10));
      await s.calm();
      assert(s.asked[s.asked.length - 1][0] === addDaysToKey(first, -4), `asked ${show(s.asked[s.asked.length - 1])} for ${first}`);
      const status = () => byClass(s.m.container, 'ch-zs-jump');
      assert(status().length === 1 && status()[0].getAttribute('role') === 'status' && textOf(status()[0]) === 'Loading zmanim…' && /28 October/.test(s.date()), `on its way: ${status().map(textOf)} ${s.date()}`);
      const b = await next();
      const second = b.day(20);
      s.m.click(b.cell(20));
      await s.calm();
      held.get(addDaysToKey(second, -4))?.(await good(addDaysToKey(second, -4), 14));
      hold = false;
      await s.calm();
      const shown = s.date();
      assert(shown === `Pick a date: ${formatDayLong(second, 'en')}` && status().length === 0, `the newest: ${shown}`);
      held.get(addDaysToKey(first, -4))?.(await good(addDaysToKey(first, -4), 14));
      await s.calm();
      assert(s.date() === shown, `an older window took its place: ${s.date()}`);
      // now a failure
      hold = true;
      const c = await next();
      const third = c.day(15);
      s.m.click(c.cell(15));
      await s.calm();
      const asked = s.asked.length;
      held.get(addDaysToKey(third, -4))?.({ kind: 'failed', status: 500 });
      await s.calm();
      const alert = () => status().filter((e) => e.getAttribute('role') === 'alert');
      assert(alert().length === 1 && textOf(alert()[0]).startsWith('Couldn’t load the zmanim') && s.date() === shown, 'the failure over the days there are');
      hold = false;
      await s.press(buttonNamed(alert()[0], 'Try again')[0] ?? elements(alert()[0]).filter((e) => e.localName === 'button')[0]);
      assert(show(s.asked[asked]) === show([addDaysToKey(third, -4), 14]) && s.date() === `Pick a date: ${formatDayLong(third, 'en')}` && status().length === 0, `Retry: ${show(s.asked.slice(asked))} ${s.date()}`);
      // and one that is let go
      hold = true;
      const d = await next();
      const fourth = d.day(12);
      s.m.click(d.cell(12));
      await s.calm();
      held.get(addDaysToKey(fourth, -4))?.({ kind: 'failed', status: null });
      await s.calm();
      hold = false;
      await s.scroll(200);
      assert(status().length === 0, 'a touch puts the failure away');
      for (let i = 0; i < 3; i++) await s.scroll(560);
      assert(s.date() < 'Pick a dates' && !s.date().includes(formatDayLong(fourth, 'en')), `the list went to the day that was given up: ${s.date()}`);
    } finally {
      s.m.unmount();
    }
  });

  await check('a far day on its way gives way to what is asked after it and is there already: "Back to now", and a day of the list, at each level; its answer, when it lands, moves nothing; the days before and after go on loading', async () => {
    const good = rangeOf((day) => harish(day));
    for (const level of [0, 1, 2]) for (const then of ['now', '2026-10-30'] as const) {
      let hold = false;
      const held: Array<() => void> = [];
      const s = await openScreen('en', (from, days) => (hold ? new Promise<ZmanimRangeOutcome>((resolve) => held.push(() => void Promise.resolve(good(from, days)).then(resolve))) : good(from, days)));
      const pick = async (months: number, day: string) => {
        await s.press(s.one('zl-date'));
        const sheet = elements(s.m.container).filter((e) => e.getAttribute('role') === 'dialog')[1];
        for (let i = 0; i < months; i++) s.m.click(elements(sheet).filter((e) => e.localName === 'button' && /next/i.test(e.getAttribute('aria-label') ?? ''))[0]);
        s.m.click(elements(sheet).filter((e) => e.getAttribute('data-day') === day)[0]);
        await s.calm();
      };
      const what = `level ${level}, then ${then}`;
      try {
        if (level) await s.press(s.arrow('open'));
        await pick(0, '2026-10-26');
        hold = true;
        await pick(3, '2027-01-18');
        assert(byClass(s.m.container, 'ch-zs-jump').length === 1 && /26 October/.test(s.date()), `${what}: on its way: ${s.date()}`);
        if (then === 'now') await s.press(s.one('zl-back'));
        else await pick(0, then);
        const want = then === 'now' ? /28 October/ : /30 October/;
        assert(want.test(s.date()) && byClass(s.m.container, 'ch-zs-jump').length === 0, `${what}: ${s.date()}, ${byClass(s.m.container, 'ch-zs-jump').length} still on its way`);
        hold = false;
        for (const land of held) land();
        await s.calm();
        assert(want.test(s.date()), `${what}: the far day took the screen when it landed: ${s.date()}`);
        if (level === 0) {
          for (let i = 0; i < 16; i++) await s.scroll(560);
          assert(/November/.test(s.date()), `${what}: no more days came: ${s.date()}`);
        }
      } finally {
        s.m.unmount();
      }
    }
  });

  await check('in the circle, a swipe into days that are on their way or did not load says so over the circle (a status, or the failure with Retry); pushed again a failed side asks again; a touch puts the failure away; the days there, it is gone, and the swipe goes on; the list says it in its own line', async () => {
    let how: 'good' | 'slow' | 'bad' = 'slow';
    const good = rangeOf((day) => harish(day));
    let release: (o: ZmanimRangeOutcome) => void = () => undefined;
    const s = await openScreen('en', (from, days) => (from < '2026-11-07' || how === 'good' ? good(from, days) : how === 'slow' ? new Promise<ZmanimRangeOutcome>((resolve) => { release = resolve; }) : { kind: 'failed', status: 502 }));
    const pill = () => byClass(s.m.container, 'ch-zs-jump');
    let at = Date.now() - 1e6;
    const swipe = async (by = 120) => {
      const root = s.one('zl');
      at += 2000;
      await stage.fire(root, 'pointerdown', { pointerId: 9, clientX: 300, clientY: 700, timeStamp: at });
      for (let i = 1; i <= 5; i++) await stage.fire(root, 'pointermove', { pointerId: 9, clientX: 300 - (by * i) / 5, clientY: 700, timeStamp: at + i * 16 });
      await stage.fire(root, 'pointerup', { pointerId: 9, clientX: 300 - by, clientY: 700, timeStamp: at + 500 });
      await s.calm();
    };
    try {
      await s.press(s.arrow('open'));
      for (let i = 0; i < 9; i++) await swipe();
      assert(/6 November/.test(s.date()) && pill().length === 0, `at the last day there is: ${s.date()}, ${pill().length}`);
      await swipe();
      assert(pill().length === 1 && pill()[0].getAttribute('role') === 'status' && textOf(pill()[0]) === 'Loading zmanim…' && /6 November/.test(s.date()), `pushed on: ${pill().map(textOf)} ${s.date()}`);
      how = 'bad';
      await React.act(async () => release({ kind: 'failed', status: 502 }));
      await s.calm();
      assert(pill().length === 1 && pill()[0].getAttribute('role') === 'alert' && textOf(pill()[0]).startsWith('Couldn’t load the zmanim'), `failed: ${pill().map(textOf)}`);
      const retry = async () => s.press(elements(pill()[0]).filter((e) => e.localName === 'button')[0]);
      const asked = s.asked.length;
      await retry();
      assert(s.asked.length === asked + 1 && show(s.asked[asked]) === show(['2026-11-07', 14]) && pill().length === 1, `Retry asked ${show(s.asked.slice(asked))}`);
      // A touch on the drawing puts it away; a push asks again
      await stage.fire(s.one('zl'), 'pointerdown', { pointerId: 9, clientX: 300, clientY: 700, timeStamp: at + 1000 });
      await stage.fire(s.one('zl'), 'pointerup', { pointerId: 9, clientX: 300, clientY: 700, timeStamp: at + 1040 });
      await s.calm();
      assert(pill().length === 0 && s.asked.length === asked + 1, 'a touch did not put it away');
      how = 'slow';
      await swipe();
      assert(s.asked.length === asked + 2 && pill()[0]?.getAttribute('role') === 'status', `pushed again: ${show(s.asked.slice(asked))} ${pill().map(textOf)}`);
      // Back on the list its own line says it, not this
      await s.press(s.arrow('back'));
      assert(pill().length === 0, 'over the list');
      await s.press(s.arrow('open'));
      await swipe();
      how = 'good';
      await React.act(async () => release(await good('2026-11-07', 14)));
      await s.calm();
      assert(pill().length === 0, 'the days are there');
      await swipe();
      assert(/7 November/.test(s.date()), `the swipe goes on: ${s.date()}`);
    } finally {
      s.m.unmount();
    }
  });

  await check('a picked day whose window failed and was let go: when the list is scrolled near it and its days come, the list stays where it is', async () => {
    let bad = false;
    const good = rangeOf((day) => harish(day));
    const s = await openScreen('en', (from, days) => (bad ? { kind: 'failed', status: 500 } : good(from, days)));
    try {
      await s.press(s.one('zl-date'));
      const sheet = elements(s.m.container).filter((e) => e.getAttribute('role') === 'dialog')[1];
      s.m.click(elements(sheet).filter((e) => e.localName === 'button' && /next/i.test(e.getAttribute('aria-label') ?? ''))[0]);
      bad = true;
      s.m.click(elements(sheet).filter((e) => e.getAttribute('data-day') === '2026-11-28')[0]);
      await s.calm();
      assert(byClass(s.m.container, 'ch-zs-jump').length === 1, 'the failure');
      bad = false;
      for (let i = 0; i < 20 && !s.asked.some(([from]) => from === '2026-11-21'); i++) await s.scroll(560);
      assert(s.asked.some(([from]) => from === '2026-11-21') && /1\d November/.test(s.date()), `the list went to ${s.date()}`);
    } finally {
      s.m.unmount();
    }
  });

  await check('an edge of the list: days on their way say so there, days that fail say so with Retry, which asks for those days again and nothing else; the rest of the list stays', async () => {
    let how: 'good' | 'slow' | 'bad' = 'good';
    const good = rangeOf((day) => harish(day));
    let release: (o: ZmanimRangeOutcome) => void = () => undefined;
    const s = await openScreen('en', (from, days) => (from < '2026-11-07' ? good(from, days) : how === 'slow' ? new Promise<ZmanimRangeOutcome>((resolve) => { release = resolve; }) : how === 'bad' ? { kind: 'failed', status: 502 } : good(from, days)));
    const after = () => byClass(s.m.container, 'zl-edge')[1];
    try {
      how = 'slow';
      for (let i = 0; i < 9; i++) await s.scroll(560);
      assert(!after().hasAttribute('hidden') && textOf(after()).startsWith('Loading zmanim…') && byClass(after(), 'zl-retry')[0].hasAttribute('hidden'), `slow: ${textOf(after())}`);
      const asked = s.asked.length;
      how = 'bad';
      await React.act(async () => release({ kind: 'failed', status: 502 }));
      await s.calm();
      assert(textOf(after()).startsWith('Couldn’t load the zmanim') && !byClass(after(), 'zl-retry')[0].hasAttribute('hidden') && rowsOn(s).length > 5, `failed: ${textOf(after())}`);
      await s.scroll(200);
      assert(s.asked.length === asked, 'scrolling asked the dead server again');
      how = 'good';
      await s.press(byClass(after(), 'zl-retry')[0]);
      assert(show(s.asked[asked]) === show(['2026-11-07', 14]), `Retry asked ${show(s.asked.slice(asked))}`);
      assert(after().hasAttribute('hidden'), 'the line is gone');
    } finally {
      s.m.unmount();
    }
  });

  await check('the place changed on the server while the screen was open: days counted by the new place never join the old ones; the list opens again on the day it was on, all by the new place, and goes on following now where it did', async () => {
    let name = 'Harish';
    const by = rangeOf((day) => harish(day, { place: { source: 'saved', name } }));
    let release: () => void = () => undefined;
    const s = await openScreen('en', (from, days) => (from === '2026-11-07' ? new Promise<ZmanimRangeOutcome>((resolve) => { release = () => void Promise.resolve(by(from, days)).then(resolve); }) : by(from, days)));
    try {
      for (let i = 0; i < 4; i++) await s.scroll(560);
      const was = s.date();
      assert(/\b[1-5] November/.test(was), `it is on ${was}`);
      name = 'Kyiv';
      release();
      await s.calm();
      assert(textOf(s.one('zl-place')) === 'Kyiv · Sephardi' && byClass(s.m.container, 'zl').length === 1, textOf(s.one('zl-place')));
      assert(s.date() === was, `it was on ${was}, and is on ${s.date()}`);
    } finally {
      s.m.unmount();
    }
    // The first answer's other side comes by another place while now is followed
    name = 'Harish';
    let calls = 0;
    const still = await openScreen('en', (from, days) => {
      if (++calls === 2) name = 'Kyiv';
      return rangeOf((day) => harish(day, { place: { source: 'saved', name } }))(from, days);
    });
    try {
      assert(textOf(still.one('zl-place')) === 'Kyiv · Sephardi' && /28 October/.test(still.date()) && still.one('zl-back').hasAttribute('hidden'), `${still.date()}`);
    } finally {
      still.m.unmount();
    }
  });

  // ================= The states =================

  await check('the first request on its way: the screen is there at once with its title and a status with the hidden "Loading zmanim…", no rows; and a tap on the home over it closes', async () => {
    const s = await openScreen('en', () => new Promise<ZmanimRangeOutcome>(() => undefined));
    try {
      const status = elements(s.m.container).filter((e) => e.getAttribute('role') === 'status');
      assert(status.length === 1 && textOf(status[0]) === 'Loading zmanim…' && byClass(status[0], 'ch-visually-hidden').length === 1, `loading: ${status.map(textOf)}`);
      assert(textOf(s.one('ch-zs-title')) === 'Today’s zmanim' && byClass(s.m.container, 'zl').length === 0, 'the title alone');
      s.m.click(s.one('ch-sheet-backdrop'));
      assert(show(s.events) === show(['close']), `the scrim: ${show(s.events)}`);
    } finally {
      s.m.unmount();
    }
  });

  await check('a first request that fails says so and offers Retry (en, he, ru): an answer that is not 200, or a request that throws (logged with its days, without a place), then Retry asks for the same days again and draws them', async () => {
    for (const locale of LOCALES) {
      for (const way of ['answer', 'throw'] as const) {
        let fail = true;
        appLogs.length = 0;
        const good = rangeOf((day) => harish(day));
        const s = await openScreen(locale, (from, days) => {
          if (!fail) return good(from, days);
          if (way === 'throw') throw new Error('the request blew up');
          return { kind: 'failed', status: 500 };
        });
        try {
          const copy = messages[locale].calendarHome;
          const card = byClass(s.m.container, 'ch-home-card')[0];
          assert(card && textOf(card).includes(flat(copy.zmanimList.failedTitle)) && textOf(card).includes(flat(copy.zmanimList.failedBody)), `${locale}: ${card ? textOf(card) : 'no card'}`);
          assert(byClass(s.m.container, 'zl').length === 0, 'a drawing with a failure');
          assert(way === 'answer' || appLogs.some((l) => l.startsWith('[zman-levels] 14 days from 2026-10-24 could not be read')), `logged: ${show(appLogs)}`);
          fail = false;
          await s.press(buttonNamed(card, copy.actions.retry)[0]);
          assert(show(s.asked[1]) === show(s.asked[0]) && rowsOn(s).length > 8 && byClass(s.m.container, 'ch-home-card').length === 0, `after Retry: ${show(s.asked)}`);
        } finally {
          s.m.unmount();
        }
      }
    }
  });

  await check('a browser that cannot draw (no 2d canvas) says the zmanim could not be loaded, with Retry and Close, and reports why once; Retry tries again', async () => {
    const real = Object.getOwnPropertyDescriptor(FakeElement.prototype, 'getContext') as PropertyDescriptor;
    Object.defineProperty(FakeElement.prototype, 'getContext', { configurable: true, value: () => null });
    appLogs.length = 0;
    const s = await openScreen('en', rangeOf((day) => harish(day)));
    try {
      const card = byClass(s.m.container, 'ch-home-card')[0];
      assert(card && buttonNamed(s.m.container, 'Close').length === 1 && byClass(s.m.container, 'zl').length === 0, 'the card');
      assert(show(s.events) === show(['broken: zman-levels: this browser gives no 2d canvas']), show(s.events));
      Object.defineProperty(FakeElement.prototype, 'getContext', real);
      await s.press(elements(card).filter((e) => e.localName === 'button')[0]);
      assert(rowsOn(s).length > 8, 'drawn after Retry');
    } finally {
      Object.defineProperty(FakeElement.prototype, 'getContext', real);
      s.m.unmount();
    }
  });

  await check('no saved place: the screen names the zone and the set, shows the editor\'s own note ("No location is saved…") with the way to Settings over the date, still lists the rows; a saved place shows no note; no place at all shows the other note, and no drawing', async () => {
    let dateTop = 0;
    const zoneOnly = await openScreen('en', rangeOf((day) => harish(day, { place: { source: 'zone' } })));
    try {
      assert(textOf(zoneOnly.one('zl-place')) === `${zoneLabel(TZ, 'en')} · Sephardi` && zoneLabel(TZ, 'en') !== TZ, textOf(zoneOnly.one('zl-place')));
      const note = byClass(zoneOnly.one('zl-head-note'), 'ch-notice')[0];
      assert(note && textOf(note).startsWith(messages.en.calendarHome.editor.zmanZoneOnly) && textOf(note).includes('Open Settings'), `note ${note ? textOf(note) : 'none'}`);
      assert(rowsOn(zoneOnly).length >= 8, 'the rows still show');
      dateTop = parseFloat(String(zoneOnly.one('zl-date').style.top));
      await zoneOnly.press(buttonNamed(note, 'Open Settings')[0]);
      assert(show(zoneOnly.events) === show(['settings']), 'Open Settings did not call onOpenSettings');
      // The circle has no room for it: it goes, for the eye and for the keyboard
      await zoneOnly.press(zoneOnly.arrow('open'));
      assert(zoneOnly.one('zl-head-note').style.visibility === 'hidden', 'the note over the circle');
    } finally {
      zoneOnly.m.unmount();
    }
    const saved = await openScreen('en', rangeOf((day) => harish(day)));
    try {
      assert(byClass(saved.m.container, 'ch-notice').length === 0, 'a note for a saved place');
      // The note is 90 px tall here: the date goes under it, and the rows under the date
      assert(Math.abs(dateTop - parseFloat(String(saved.one('zl-date').style.top)) - 96) < 0.01, `the date is ${dateTop} px down with the note`);
    } finally {
      saved.m.unmount();
    }
    for (const locale of LOCALES) {
      const none = await openScreen(locale, rangeOf((day) => harish(day, { place: null, rows: [], hours: [] })));
      try {
        const note = byClass(none.m.container, 'ch-notice')[0];
        assert(note && textOf(note).startsWith(messages[locale].calendarHome.editor.zmanNoPlace), `${locale}: ${note ? textOf(note) : 'none'}`);
        assert(byClass(none.m.container, 'zl').length === 0 && none.asked.length === 1, 'a drawing or more requests without a place');
        assert(none.one('ch-zs-sheet').className.split(' ').includes('is-note') && /\.ch-zs-sheet\.is-note \{[^}]*inset-block-start: auto;/.test(ZMAN_SCREEN_CSS), 'a whole empty sheet for one note');
      } finally {
        none.m.unmount();
      }
    }
  });

  // ================= Levels, closing, the clock, the device =================

  await check('the one arrow opens the circle and leads back to the list, and says which; a double tap on it is one press, and one that goes on where the arrow was in the circle does not close the screen; from both Escape, Close and what Telegram\'s Back does close the screen (never a level); a tap on the home over the list closes too, and one inside the sheet does not', async () => {
    const s = await openScreen('en', rangeOf((day) => harish(day)));
    const labels = () => byClass(s.m.container, 'zl-arrow').map((b) => `${b.getAttribute('aria-label')}${b.getAttribute('aria-disabled') === 'true' ? ' (dim)' : ''}`);
    try {
      const steps = [['Open the full day'], ['Back to the list']];
      for (const [i, want] of steps.entries()) {
        assert(show(labels()) === show(want), `level ${i}: ${show(labels())}`);
        s.events.length = 0;
        s.m.key(s.one('zl-rows'), 'Escape');
        await s.press(buttonNamed(s.one('zl-head-end'), 'Close')[0]);
        await React.act(async () => s.cancelRef.current?.());
        assert(show(s.events) === show(['close', 'close', 'close']) && show(labels()) === show(want), `level ${i}: ${show(s.events)}`);
        if (i < 1) await s.press(s.arrow('open'));
      }
      assert(byClass(s.m.container, 'zl-rows').length === 1 && elements(s.one('zl-rows')).some((e) => e.localName === 'button' && !e.hasAttribute('hidden')), 'a zman is a button in the circle');
      await s.press(s.arrow('back'));
      assert(show(labels()) === show(steps[0]), 'back on the list');
      /** A finger's tap in one spot, on the arrow or on what is there by then, `ms` after the last one. */
      let when = Date.now() - 60_000;
      const tapSpot = async (target: FakeElement, ms: number) => {
        when += ms;
        const at = { pointerId: 5, clientX: 1, clientY: 1 };
        await stage.fire(target, 'pointerdown', { ...at, timeStamp: when });
        await stage.fire(target, 'pointerup', { ...at, timeStamp: when + 40 });
        await stage.fire(target, 'click', { ...at, timeStamp: when + 45, detail: 1 });
        await s.calm();
      };
      await tapSpot(s.one('zl-arrow'), 0);
      assert(levelOf(s) === 'circle', 'a tap');
      await tapSpot(s.one('zl-arrow'), 200);
      assert(levelOf(s) === 'circle', 'the second tap of a double tap went back');
      await tapSpot(s.one('zl-arrow'), 1000);
      assert(levelOf(s) === 'list', 'a tap later');
      // Where the circle's arrow was is the home now: a finger still tapping there means the arrow; later on it means the home
      s.events.length = 0;
      for (const ms of [600, 1500, 1500]) await tapSpot(s.one('zl'), ms);
      assert(s.events.length === 0 && levelOf(s) === 'list', `still tapping where the arrow was: ${show(s.events)}`);
      await tapSpot(s.one('zl'), 4000);
      assert(show(s.events) === show(['close']), `a tap on the home later: ${show(s.events)}`);
      /** A tap as the browser tells it: the pointer, then (a finger's) touchend, then the click, unless the touchend was kept from it. */
      const tapAt = async (y: number, how: 'finger' | 'mouse') => {
        const at = { pointerId: 3, clientX: 200, clientY: y };
        const told: number[] = [];
        await stage.fire(s.one('zl'), 'pointerdown', at);
        await stage.fire(s.one('zl'), 'pointerup', at);
        told.push(s.events.length);
        const end = how === 'finger' ? await stage.fire(s.one('zl'), 'touchend') : null;
        told.push(s.events.length);
        const click = end?.defaultPrevented ? null : await stage.fire(s.one('zl'), 'click', at);
        return { told, end, click };
      };
      s.events.length = 0;
      for (const how of ['finger', 'mouse'] as const) {
        const inside = await tapAt(400, how);
        assert(s.events.length === 0 && !inside.end?.defaultPrevented, 'a tap in the list closed it');
      }
      // Closed as the pointer lifts, the drawing is gone when the click comes, and the click presses the home's button under the finger
      const mouse = await tapAt(20, 'mouse');
      assert(show(s.events) === show(['close']) && mouse.told[0] === 0 && mouse.click?.defaultPrevented && mouse.click.stopped, `a click on the home: ${show(s.events)}, before its click ${mouse.told[0]}`);
      s.events.length = 0;
      const finger = await tapAt(20, 'finger');
      assert(show(s.events) === show(['close']) && show(finger.told) === show([0, 1]) && finger.end?.defaultPrevented && finger.click === null, `a finger's tap on the home: ${show(s.events)}, ${show(finger.told)}, its click kept back: ${finger.end?.defaultPrevented}`);
    } finally {
      s.m.unmount();
    }
  });

  await check('Close stands at the end of the title\'s line at every level, labelled in each language, and only where Telegram has no Back button of its own: in a browser and on a Telegram too old for it, not in Telegram; the title keeps clear of it', async () => {
    for (const locale of LOCALES) {
      const s = await openScreen(locale, rangeOf((day) => harish(day)));
      assert(buttonNamed(s.one('zl-head-end'), messages[locale].calendarHome.actions.close).length === 1 && s.one('zl').style['--zl-end'] === '44px', `${locale}: ${String(s.one('zl').style['--zl-end'])}`);
      s.m.unmount();
    }
    const old = await openScreen('en', rangeOf((day) => harish(day)), { telegram: '6.0' });
    assert(buttonNamed(old.m.container, 'Close').length === 1, 'an old Telegram has no Back button');
    old.m.unmount();
    const tg = await openScreen('en', rangeOf((day) => harish(day)), { telegram: '8.0' });
    assert(buttonNamed(tg.m.container, 'Close').length === 0 && tg.one('zl').style['--zl-end'] === '0px', 'a second Close in Telegram');
    tg.m.unmount();
  });

  await check('a double tap on the clock button does not press what came under the finger: a press that starts within 300 ms of the screen opening does nothing, nor does the click it ends in; a later one does; a keyboard\'s click is never taken for one', async () => {
    const s = await openScreen('en', rangeOf((day) => harish(day)));
    try {
      const t = performance.now();
      const arrow = s.arrow('open');
      await stage.fire(arrow, 'pointerdown', { timeStamp: t - 1e6 });
      const at = (timeStamp: number) => ({ timeStamp, clientX: 1, clientY: 1 });
      // The sheet opened at some moment before `t`: a stamp long before it is "within 300 ms" of it, as a second tap is
      await stage.fire(arrow, 'pointerup', at(t - 1e6 + 40));
      await stage.fire(arrow, 'click', { ...at(t + 1e6), detail: 1 });
      await s.calm();
      assert(levelOf(s) === 'list', 'the second tap opened the circle');
      await stage.fire(arrow, 'click', { timeStamp: t + 1e6, detail: 0 });
      await s.calm();
      assert(levelOf(s) === 'circle', 'a keyboard\'s click did nothing');
    } finally {
      s.m.unmount();
    }
  });

  await check('the clock: the next zman\'s distance follows the minute; nothing is armed while the page is hidden and it is right at once when it shows again; midnight in the person\'s zone moves the title, the date and the day; after days asleep it asks for now\'s days and goes there', async () => {
    const s = await openScreen('en', rangeOf((day) => harish(day)), { time: '15:00' });
    const wait = () => rowsOn(s).map((r) => r.under).filter((u) => /^(in|less)/.test(u)).join('|');
    try {
      assert(wait() === 'in 59 min', wait());
      await s.clock.pass(60_000);
      await s.calm();
      assert(wait() === 'in 58 min', `a minute later: ${wait()}`);
      fakeDocument.visibilityState = 'hidden';
      await fireDocument('visibilitychange');
      assert(s.clock.timers.size === 0, `${s.clock.timers.size} timers while hidden`);
      s.clock.at += 20 * 60_000;
      fakeDocument.visibilityState = 'visible';
      await fireDocument('visibilitychange');
      await s.calm();
      assert(wait() === 'in 38 min', `shown again: ${wait()}`);
      s.clock.at = Date.parse(il(TODAY, '23:59'));
      await s.clock.pass(60_000);
      await s.calm();
      assert(s.date() === 'Pick a date: Thursday, 29 October' && s.title() === 'Today’s zmanim', `midnight: ${s.date()} ${s.title()}`);
      const asked = s.asked.length;
      s.clock.at = Date.parse(il('2026-12-20', '09:00'));
      await fireDocument('visibilitychange');
      await s.calm();
      assert(s.asked[asked]?.[0] === '2026-12-16' && s.date() === 'Pick a date: Sunday, 20 December' && s.title() === 'Today’s zmanim', `weeks later: ${show(s.asked.slice(asked))} ${s.date()}`);
    } finally {
      fakeDocument.visibilityState = 'visible';
      s.m.unmount();
    }
  });

  await check('a screen reader is told the middle of the circle when it says another zman, not each minute: the words in sight are no live region, and a status beside them is written when the zman or the chosen one changes', async () => {
    const s = await openScreen('en', rangeOf((day) => harish(day)), { time: '15:00' });
    try {
      const said = () => textOf(s.one('zl-status'));
      assert(s.one('zl-status').getAttribute('role') === 'status' && said() === '', `on the list ${show(said())}`);
      await s.press(s.arrow('open'));
      assert(!s.one('zl-middle').hasAttribute('aria-live') && textOf(s.one('zl-middle')).includes('in 59 min'), textOf(s.one('zl-middle')));
      const first = said();
      assert(/^Plag/.test(first) && first.includes('15:59') && first.includes('in 59 min'), first);
      for (let i = 0; i < 3; i++) {
        await s.clock.pass(60_000);
        await s.calm();
      }
      assert(said() === first && textOf(s.one('zl-middle')).includes('in 56 min'), `told each minute: ${said()}`);
      await s.clock.pass(57 * 60_000);
      await s.calm();
      assert(/^Sunset/.test(said()) && said().includes('16:55'), `the next zman: ${said()}`);
    } finally {
      s.m.unmount();
    }
  });

  await check('a device whose clock is days off: the screen opens on the home\'s today all the same', async () => {
    const s = await openScreen('en', rangeOf((day) => harish(day)), { props: { today: '2026-10-28' }, today: '2027-02-01' });
    try {
      assert(s.date() === 'Pick a date: Wednesday, 28 October', s.date());
    } finally {
      s.m.unmount();
    }
  });

  await check('the circle\'s view is remembered on the device: Watch the first time, then the one used last; a value of another form, no storage and one that throws all give Watch and break nothing', async () => {
    const view = (s: Screen) => byClass(s.m.container, 'zl-view').filter((b) => b.getAttribute('aria-checked') === 'true').map((b) => b.getAttribute('data-view')).join();
    const good = rangeOf((day) => harish(day));
    const toCircle = async (s: Screen) => {
      await s.press(s.arrow('open'));
    };
    const s = await openScreen('en', good);
    await toCircle(s);
    assert(view(s) === 'watch', `the first time ${view(s)}`);
    await s.press(byClass(s.m.container, 'zl-view').filter((b) => b.getAttribute('data-view') === 'study')[0]);
    assert(view(s) === 'study' && String(fakeWindow.localStorage.getItem(ZMAN_CIRCLE_KEY)).startsWith('study'), 'Study is not remembered');
    s.m.unmount();
    const again = await openScreen('en', good, { keep: true });
    await toCircle(again);
    assert(view(again) === 'study', 'the last one used');
    again.m.unmount();
    for (const storage of [memoryStorage(new Map([[ZMAN_CIRCLE_KEY, '{"view":']])), undefined, { getItem: () => { throw new Error('SecurityError'); }, setItem: () => { throw new Error('QuotaExceededError'); } }]) {
      fakeWindow.localStorage = storage;
      const odd = await openScreen('en', good, { keep: true });
      await toCircle(odd);
      assert(view(odd) === 'watch', 'Watch without a memory');
      await s.press(byClass(odd.m.container, 'zl-view')[1]);
      odd.m.unmount();
    }
    fakeWindow.localStorage = memoryStorage();
  });

  await check('Telegram\'s header takes the colour of the circle\'s sky while the circle covers the window, and the home\'s sky again on the way back to the list and when the screen closes in the circle; never in the list; in the card of a wide window it does not change', async () => {
    // The home's sky is the real clock's: held at night here, so it is another colour than the circle's at noon
    const realNow = Date.now;
    Date.now = () => Date.parse('2026-10-28T23:00:00Z');
    try {
      const headers = (s: Screen) => s.calls.filter((c) => c.startsWith('setHeaderColor')).map((c) => c.slice(15, -1));
      const s = await openScreen('en', rangeOf((day) => harish(day)), { telegram: '8.0', time: '12:00' });
      const home = headers(s)[headers(s).length - 1];
      assert(/^#[0-9a-f]{6}$/i.test(home), `the home's own: ${show(headers(s))}`);
      s.calls.length = 0;
      await s.scroll(300);
      assert(headers(s).length === 0, `in the list ${show(headers(s))}`);
      await s.press(s.arrow('open'));
      const circle = headers(s)[0];
      assert(headers(s).length === 1 && circle !== home, `in the circle ${show(headers(s))}, the home ${home}`);
      await s.press(s.arrow('back'));
      assert(show(headers(s)) === show([circle, home]), `back on the list ${show(headers(s))}`);
      await s.press(s.arrow('open'));
      s.m.render(createElement(NextIntlClientProvider, { locale: 'en', messages: messages.en, timeZone: TZ } as ComponentProps<typeof NextIntlClientProvider>, createElement(AppScreen, null, createElement('i'))));
      assert(show(headers(s)) === show([circle, home, circle, home]), `closed in the circle ${show(headers(s))}`);
      s.m.unmount();
      const matchMedia = fakeWindow.matchMedia;
      fakeWindow.matchMedia = (query: string) => ({ ...matchMedia(query), matches: query === '(min-width: 600px)' });
      const wide = await openScreen('en', rangeOf((day) => harish(day)), { telegram: '8.0', time: '12:00' });
      wide.calls.length = 0;
      await wide.press(wide.arrow('open'));
      assert(headers(wide).length === 0, `in a card ${show(headers(wide))}`);
      wide.m.unmount();
      fakeWindow.matchMedia = matchMedia;
    } finally {
      Date.now = realNow;
    }
  });

  await check('a colour that changes in every frame is told at most once in 120 ms, the last one always, and its going at once', () => {
    const told: Array<string | null> = [];
    const timers: Array<() => void> = [];
    let cancelled = 0;
    const paced = pacedColour((c) => told.push(c), (run) => { timers.push(run); return () => { cancelled++; }; }, 120);
    for (const c of ['#1', '#2', '#3']) paced.set(c);
    assert(show(told) === show(['#1']) && timers.length === 1, show(told));
    timers[0]();
    assert(show(told) === show(['#1', '#3']), show(told));
    paced.set('#4');
    paced.set(null);
    assert(show(told) === show(['#1', '#3', null]) && cancelled === 1, `gone at once: ${show(told)}`);
    paced.set(null);
    paced.set('#5');
    assert(show(told) === show(['#1', '#3', null, '#5']), show(told));
  });

  await check('the arrow points away from the line and turns round for the way back (Hebrew the other way); once it was pressed, the same spot answers again in the circle, clear of the date and of every label; pressed in mid-way it turns the screen back; a key held down is one press; the arrow keys and the mouse wheel move no list while the circle opens', async () => {
    for (const locale of LOCALES) {
      const s = await openScreen(locale, rangeOf((day) => harish(day)));
      const d = /d="([^"]+)"/.exec(renderToString(createElement(locale === 'he' ? ChevronLeft : ChevronRight)))?.[1];
      assert(elements(s.one('zl-arrow')).filter((e) => e.localName === 'path').map((e) => e.getAttribute('d')).join() === d, `${locale}: the arrow points the wrong way`);
      s.m.unmount();
    }
    assert(/\.zl-turned svg \{\s*transform: rotate\(180deg\);/.test(ZMAN_LEVELS_CSS) && /\.zl-still svg \{\s*transition: none;/.test(ZMAN_LEVELS_CSS), 'it does not turn round, or is seen turning where it was turned already');
    const was = stage.size;
    try {
      for (const [width, height] of [[390, 844], [430, 932], [360, 640]]) {
        stage.size = { width, height };
        const s = await openScreen('en', rangeOf((day) => harish(day)));
        const m = measureLevels({ width, height, top: 0, bottom: 0, endRoom: 44 });
        const px = (name: string) => Math.abs(parseFloat(String(s.one('zl-arrow').style[name])));
        assert(px('--zl-up') === 0, `${width}: over the list's sheet is the home`);
        await s.press(s.arrow('open'));
        const inList = m.sheetTop[0] + 10 + 22; // the middle of the arrow as it stood in the list
        const foot = m.titleY + 44 + px('--zl-down');
        assert(foot >= inList && foot <= Math.max(m.roof, m.titleY + 44), `${width}x${height}: it answers down to ${foot}, it stood at ${inList}, the labels begin at ${m.roof}`);
        s.m.unmount();
      }
    } finally {
      stage.size = was;
    }
    const s = await openScreen('en', rangeOf((day) => harish(day)));
    try {
      const arrow = s.one('zl-arrow');
      for (const frames of [6, 20, 34, 50]) {
        await stage.click(arrow);
        await stage.frames(frames);
        assert(levelOf(s) === 'circle', `${frames} frames on`);
        await stage.click(arrow);
        await s.calm();
        assert(levelOf(s) === 'list' && /28 October/.test(s.date()), `turned back after ${frames} frames: ${levelOf(s)} ${s.date()}`);
      }
      assert((await stage.fire(arrow, 'keydown', { key: 'Enter', repeat: true })).defaultPrevented && !(await stage.fire(arrow, 'keydown', { key: 'Enter', repeat: false })).defaultPrevented, 'Enter held down');
      await stage.click(arrow);
      await stage.frames(6);
      await stage.fire(s.one('zl-rows'), 'keydown', { key: 'ArrowDown' });
      await stage.fire(s.one('zl'), 'wheel', { deltaY: 900 });
      await s.calm();
      assert(levelOf(s) === 'circle' && s.one('zl-back').hasAttribute('hidden') && /28 October/.test(s.date()), `the list moved under it: ${s.date()}`);
    } finally {
      s.m.unmount();
    }
  });

  await check('"Back to now" and the arrow, one soon after the other: pressed while the circle opens on another day, or just before the arrow, it ends on today, and the circle is today\'s', async () => {
    for (const [first, frames] of [['arrow', 10], ['arrow', 34], ['arrow', 42], ['arrow', 60], ['now', 4], ['now', 18], ['now', 40]] as const) {
      const s = await openScreen('en', rangeOf((day) => harish(day)), { time: '07:00' });
      try {
        await s.scroll(-1100);
        assert(!/28 October/.test(s.date()) && !s.one('zl-back').hasAttribute('hidden'), `scrolled away: ${s.date()}`);
        const [one, other] = first === 'arrow' ? [s.one('zl-arrow'), s.one('zl-back')] : [s.one('zl-back'), s.one('zl-arrow')];
        /** A finger's press, which stops what moves. */
        const tap = async (target: FakeElement, t: number) => {
          for (const type of ['pointerdown', 'pointerup', 'click']) await stage.fire(target, type, { pointerId: 8, clientX: 1, clientY: 1, detail: 1, timeStamp: t });
        };
        const t = Date.now() - 5000;
        await tap(one, t);
        await stage.frames(frames);
        await tap(other, t + 1000);
        await s.calm();
        assert(levelOf(s) === 'circle' && /28 October/.test(s.date()) && s.title() === 'Today’s zmanim' && s.one('zl-back').hasAttribute('hidden'), `${first}, ${frames} frames, then the other: ${levelOf(s)} ${s.date()}`);
      } finally {
        s.m.unmount();
      }
    }
  });

  await check('in Study a hand stands in the sun\'s place, inside the ring, so no hour is covered: the sun is out of sight there and back in Watch, the slider is where the hand is, and a finger that takes it there moves the time as it moves the sun', async () => {
    const s = await openScreen('en', rangeOf((day) => harish(day)), { props: { circle: true }, time: '14:00' });
    try {
      const m = measureLevels({ width: 390, height: 844, top: 0, bottom: 0, endRoom: 44 });
      const sun = () => {
        const [, x, y] = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(String(s.one('zl-sun').style.transform)) ?? [];
        return { lit: Number(s.one('zl-sun').style['--zl-lit']), x: Number(x), y: Number(y), from: Math.hypot(Number(x) - m.cx, Number(y) - m.cy) };
      };
      const view = (name: string) => byClass(s.m.container, 'zl-view').filter((b) => b.getAttribute('data-view') === name)[0];
      const watch = sun();
      assert(watch.lit === 1 && Math.abs(watch.from - (m.radius - 3.5)) < 0.1, `Watch: ${show(watch)}`);
      await s.press(view('study'));
      const study = sun();
      assert(study.lit === 0 && Math.abs(study.from - m.handRadius) < 0.1 && study.from < m.radius - m.band, `Study: ${show(study)}, the hand is ${m.handRadius} from the middle, the ring's inner edge ${m.radius - m.band}`);
      const said = () => textOf(s.one('zl-middle'));
      assert(!said().includes('The sun at'), said());
      const at = (x: number, y: number, ms: number) => ({ pointerId: 6, clientX: x, clientY: y, timeStamp: Date.now() - 5000 + ms });
      await stage.fire(s.one('zl'), 'pointerdown', at(study.x, study.y, 0));
      for (let i = 1; i <= 6; i++) await stage.fire(s.one('zl'), 'pointermove', at(study.x + i * 6, study.y + i * 6, i * 16));
      await stage.frames(20);
      assert(said().startsWith('The sun at'), `the hand did not follow the finger: ${said()}`);
      await stage.fire(s.one('zl'), 'pointerup', at(study.x + 36, study.y + 36, 300));
      await s.calm();
      assert(!said().includes('The sun at') && Math.abs(sun().x - study.x) < 0.5, `let go it is back at now: ${said()}`);
      // The list keeps its sun, whatever view the circle was left in: on the way back, at rest there, and when the screen opens on it
      await s.press(s.arrow('back'));
      assert(levelOf(s) === 'list' && sun().lit === 1, `the list after Study: ${show(sun())}`);
      await s.press(s.arrow('open'));
      assert(sun().lit === 0, `Study again: ${show(sun())}`);
      await s.press(view('watch'));
      assert(sun().lit === 1 && Math.abs(sun().from - watch.from) < 0.1, `Watch again: ${show(sun())}`);
      assert(/\.zl-sun svg \{[^}]*opacity: var\(--zl-lit, 1\);/.test(ZMAN_LEVELS_CSS), 'the sun does not go by it');
    } finally {
      s.m.unmount();
    }
  });

  await check('the phone turned on its side while in the circle: the list, on the day the circle showed, the opening arrow dimmed; upright again it opens', async () => {
    const s = await openScreen('en', rangeOf((day) => harish(day)));
    try {
      await s.press(s.arrow('open'));
      stage.size = { width: 844, height: 390 };
      await stage.resized();
      await s.calm();
      assert(s.arrow('open').getAttribute('aria-disabled') === 'true' && /28 October/.test(s.date()), `sideways: ${s.date()}`);
      stage.size = { width: 390, height: 844 };
      await stage.resized();
      await s.calm();
      assert(s.arrow('open').getAttribute('aria-disabled') === 'false', 'upright');
    } finally {
      stage.size = { width: 390, height: 844 };
      s.m.unmount();
    }
  });

  await check('opened by a link (circle): the whole day\'s circle from the first frame, with no way there, today, Watch or the view used last, in each language; the arrow is turned already and leads back to the list; what Telegram\'s Back does closes it', async () => {
    const good = rangeOf((day) => harish(day));
    for (const locale of LOCALES) {
      const s = await openScreen(locale, good, { props: { circle: true }, telegram: '8.0' });
      try {
        assert(levelOf(s) === 'circle' && s.one('zl-back').hasAttribute('hidden'), `${locale}: ${levelOf(s)}`);
        assert(s.title() === flat(messages[locale].calendarHome.zmanimList.title), `${locale}: ${s.title()}`);
        assert(elements(s.m.container).some((e) => e.getAttribute('role') === 'radio' && e.getAttribute('data-view') === 'watch' && e.getAttribute('aria-checked') === 'true'), `${locale}: not Watch`);
        await s.press(s.arrow('back'));
        assert(levelOf(s) === 'list' && /28/.test(s.date()), `${locale}: back is ${levelOf(s)}, ${s.date()}`);
      } finally {
        s.m.unmount();
      }
    }
    // The first thing drawn is the circle: before any frame was asked for
    let answer: () => void = () => undefined;
    const first = await openScreen('en', (from, days) => new Promise<ZmanimRangeOutcome>((resolve) => { answer = () => void Promise.resolve(good(from, days)).then(resolve); }), { props: { circle: true }, telegram: '8.0' });
    first.calls.length = 0;
    answer();
    await settle();
    assert(levelOf(first) === 'circle' && first.calls.filter((c) => c.startsWith('setHeaderColor')).length === 1, `before the first frame: ${levelOf(first)}, ${show(first.calls)}`);
    first.cancelRef.current?.();
    assert(show(first.events) === show(['close']), `Back: ${show(first.events)}`);
    first.m.unmount();
    fakeWindow.localStorage = memoryStorage(new Map([[ZMAN_CIRCLE_KEY, 'study taught']]));
    const study = await openScreen('en', good, { props: { circle: true }, keep: true });
    assert(levelOf(study) === 'circle' && byClass(study.m.container, 'zl-view').filter((b) => b.getAttribute('aria-checked') === 'true')[0].getAttribute('data-view') === 'study', 'the view used last');
    study.m.unmount();
    fakeWindow.localStorage = memoryStorage();
  });

  await check('opened by a link where the circle cannot be: a low screen has the list, and the circle once it is tall enough (Telegram still growing, a phone turned upright), unless the person did something first (a scroll, a tap, a mouse wheel, a key); a day with no sunrise and no sunset has the list for good; after the first request failed Retry opens the circle', async () => {
    const good = rangeOf((day) => harish(day));
    const open: Screen[] = [];
    const opened = async (...args: Parameters<typeof openScreen>): Promise<Screen> => {
      const s = await openScreen(...args);
      open.push(s);
      return s;
    };
    const tall = async () => {
      stage.size = { width: 390, height: 844 };
      await stage.resized();
    };
    try {
      for (const first of ['nothing', 'a scroll', 'a tap', 'a key', 'a mouse wheel'] as const) {
        stage.size = { width: 390, height: 420 };
        const s = await opened('en', good, { props: { circle: true } });
        assert(levelOf(s) === 'list' && /28 October/.test(s.date()), `low: ${levelOf(s)}`);
        if (first === 'a scroll') await s.scroll(40);
        if (first === 'a tap') { // it moves nothing: now is still followed
          await stage.fire(s.one('zl'), 'pointerdown', { clientX: 200, clientY: 300 });
          await stage.fire(s.one('zl'), 'pointerup', { clientX: 200, clientY: 300 });
        }
        if (first === 'a mouse wheel') await stage.fire(s.one('zl'), 'wheel', { deltaY: 3 });
        if (first === 'a key') await stage.fire(s.one('zl-rows'), 'keydown', { key: 'ArrowDown' });
        await s.calm();
        await tall();
        await s.calm();
        assert(levelOf(s) === (first === 'nothing' ? 'circle' : 'list'), `${first}, then tall enough: ${levelOf(s)}`);
        // Once it was there it is the arrows' again: low and tall again leaves the list
        stage.size = { width: 844, height: 390 };
        await stage.resized();
        await s.calm();
        await tall();
        await s.calm();
        assert(levelOf(s) === 'list', `${first}, turned and turned back: ${levelOf(s)}`);
      }
      const dark = await opened('en', rangeOf((day) => ({ ...harish(day), rows: harish(day).rows.map((r) => (r.key === 'NETZ' || r.key === 'SHKIA' ? { ...r, at: null } : r)) })), { props: { circle: true } });
      assert(levelOf(dark) === 'list', `no sunrise: ${levelOf(dark)}`);
      let fail = true;
      const failed = await opened('en', (from, days) => (fail ? { kind: 'failed', status: 500 } : good(from, days)), { props: { circle: true } });
      fail = false;
      failed.m.click(buttonNamed(failed.m.container, messages.en.calendarHome.actions.retry)[0]);
      await failed.calm();
      assert(failed.asked.length > 1 && levelOf(failed) === 'circle', `after Retry: ${levelOf(failed)}`);
    } finally {
      for (const s of open) s.m.unmount();
      stage.size = { width: 390, height: 844 };
    }
  });

  await check('the wait of a link: the empty sheet covers the window as the circle will, with Telegram\'s header in its colour, and so does a first load that failed and the one Retry asks; a low screen, and the button, have the list\'s; not in a card for the header; closed in the wait, the header is the home\'s again', async () => {
    const realNow = Date.now;
    Date.now = () => Date.parse('2026-10-28T23:00:00Z'); // the home's sky is at night: another colour than the page's
    const headers = (s: Screen) => s.calls.filter((c) => c.startsWith('setHeaderColor')).map((c) => c.slice(15, -1));
    const never = () => new Promise<ZmanimRangeOutcome>(() => undefined);
    const at = (width: number, height: number) => { stage.size = { width, height }; };
    try {
      await withMedia(async () => {
        const s = await openScreen('en', never, { props: { circle: true }, telegram: '8.0' });
        const [home] = headers(s);
        assert(isWhole(s) && textOf(s.one('ch-zs-title')) === 'Today’s zmanim', s.one('ch-zs-sheet').className);
        assert(headers(s).at(-1) === APP_TOKENS.light.bg && home !== APP_TOKENS.light.bg, `the header in the wait: ${show(headers(s))}`);
        s.m.render(createElement(NextIntlClientProvider, { locale: 'en', messages: messages.en, timeZone: TZ } as ComponentProps<typeof NextIntlClientProvider>, createElement(AppScreen, null, createElement('i'))));
        assert(headers(s).at(-1) === home, `closed in the wait: ${show(headers(s))}`);
        s.m.unmount();

        let fail = true;
        let release: () => void = () => undefined;
        const good = rangeOf((day) => harish(day));
        const failed = await openScreen('en', (from, days) => (fail ? { kind: 'failed', status: 500 } : new Promise<ZmanimRangeOutcome>((resolve) => { release = () => void Promise.resolve(good(from, days)).then(resolve); })), { props: { circle: true }, telegram: '8.0' });
        assert(isWhole(failed) && byClass(failed.m.container, 'ch-home-card').length === 1 && headers(failed).at(-1) === APP_TOKENS.light.bg, `failed: ${failed.one('ch-zs-sheet').className}`);
        fail = false;
        failed.m.click(buttonNamed(failed.m.container, messages.en.calendarHome.actions.retry)[0]);
        await failed.calm();
        assert(isWhole(failed) && byClass(failed.m.container, 'ch-home-card').length === 0, 'Retry\'s wait');
        release();
        await failed.calm();
        await failed.clock.pass(200);
        assert(levelOf(failed) === 'circle' && ![home, APP_TOKENS.light.bg].includes(headers(failed).at(-1) as string), `then the circle's: ${show(headers(failed))}`);
        failed.m.unmount();

        const button = await openScreen('en', never, { telegram: '8.0' });
        assert(!isWhole(button) && show(headers(button)) === show([home]), 'the button\'s wait');
        button.m.unmount();
        at(844, 390);
        const low = await openScreen('en', never, { props: { circle: true }, telegram: '8.0' });
        assert(!isWhole(low) && show(headers(low)) === show([home]), 'the wait on a low screen');
        low.m.unmount();
        at(1280, 800);
        const card = await openScreen('en', never, { props: { circle: true }, telegram: '8.0' });
        assert(isWhole(card) && show(headers(card)) === show([home]), `the wait in a card: ${show(headers(card))}`);
        card.m.unmount();
      });
    } finally {
      at(390, 844);
      Date.now = realNow;
    }
  });

  await check('a link on a device whose clock is days off: the circle, on the home\'s today', async () => {
    const s = await openScreen('en', rangeOf((day) => harish(day)), { props: { today: '2026-10-28', circle: true }, today: '2027-02-01' });
    try {
      assert(levelOf(s) === 'circle' && s.date() === 'Pick a date: Wednesday, 28 October', `${levelOf(s)}, ${s.date()}`);
    } finally {
      s.m.unmount();
    }
  });

  await check('the place changed while the circle shows a day far from now: drawn again on that day, still the circle, with no way there', async () => {
    let name = 'Harish';
    const s = await openScreen('en', (from, days) => {
      if (from === '2026-10-22') name = 'Kyiv'; // the days before the picked one's
      return rangeOf((day) => harish(day, { place: { source: 'saved', name } }))(from, days);
    }, { props: { circle: true, pickerMode: 'hebrew' } });
    try {
      await s.press(s.one('zl-date'));
      s.m.click(elements(s.m.container).filter((e) => e.getAttribute('data-day') === '2026-11-09')[0]);
      // On every frame, from the first of the new drawing on, the title is that day's
      const seen = new Set<string>();
      for (let i = 0; i < 40; i++) {
        await settle();
        await stage.frames(1);
        if (byClass(s.m.container, 'zl').length && textOf(s.one('zl-place')).startsWith('Kyiv')) seen.add(`${levelOf(s)} ${s.date()}`);
      }
      await s.calm();
      assert(show([...seen]) === show(['circle Pick a date: Monday, 9 November']) && levelOf(s) === 'circle' && !s.one('zl-back').hasAttribute('hidden'), `${show([...seen])}, ${show(s.asked.map((a) => a[0]))}`);
    } finally {
      s.m.unmount();
    }
  });

  await check('a chosen zman is a pressed button for a screen reader, the others are not, and pressed again it is let go', async () => {
    const s = await openScreen('en', rangeOf((day) => harish(day)), { props: { circle: true } });
    const pressed = () => byClass(s.m.container, 'zl-rows').flatMap((r) => elements(r)).filter((e) => e.localName === 'button' && !e.hasAttribute('hidden')).map((e) => `${e.getAttribute('data-key')}:${e.getAttribute('aria-pressed')}`);
    try {
      assert(pressed().length >= 8 && pressed().every((p) => p.endsWith(':false')), show(pressed()));
      const shma = () => elements(s.m.container).find((e) => e.localName === 'button' && e.getAttribute('data-key') === 'SOF_SHMA_GRA' && !e.hasAttribute('hidden')) as FakeElement;
      await s.press(shma());
      assert(show(pressed().filter((p) => p.endsWith(':true'))) === show(['SOF_SHMA_GRA:true']), show(pressed()));
      await s.press(shma());
      assert(pressed().every((p) => p.endsWith(':false')), `let go: ${show(pressed())}`);
    } finally {
      s.m.unmount();
    }
  });

  await check('the place changed while a link\'s circle is open: drawn again by the new place, still the circle, on the day it was on; and still the list for a person who went back to it', async () => {
    let name = 'Harish';
    let calls = 0;
    const s = await openScreen('en', (from, days) => {
      if (++calls === 2) name = 'Kyiv';
      return rangeOf((day) => harish(day, { place: { source: 'saved', name } }))(from, days);
    }, { props: { circle: true } });
    try {
      assert(textOf(s.one('zl-place')) === 'Kyiv · Sephardi' && levelOf(s) === 'circle' && s.one('zl-back').hasAttribute('hidden'), `${textOf(s.one('zl-place'))}: ${levelOf(s)}`);
    } finally {
      s.m.unmount();
    }
    name = 'Harish';
    let release: () => void = () => undefined;
    const by = rangeOf((day) => harish(day, { place: { source: 'saved', name } }));
    const back = await openScreen('en', (from, days) => (from === '2026-11-07' ? new Promise<ZmanimRangeOutcome>((resolve) => { release = () => void Promise.resolve(by(from, days)).then(resolve); }) : by(from, days)), { props: { circle: true } });
    try {
      await back.press(back.arrow('back'));
      for (let i = 0; i < 4; i++) await back.scroll(560);
      name = 'Kyiv';
      release();
      await back.calm();
      assert(textOf(back.one('zl-place')) === 'Kyiv · Sephardi' && levelOf(back) === 'list', `after going back: ${textOf(back.one('zl-place'))}, ${levelOf(back)}`);
    } finally {
      back.m.unmount();
    }
  });

  await check('days that come while a finger swipes in the circle: the day under the finger stays that day, and the swipe ends on the next one', async () => {
    const good = rangeOf((day) => harish(day));
    let release: () => void = () => undefined;
    const s = await openScreen('en', (from, days) => (from < '2026-10-24' ? new Promise<ZmanimRangeOutcome>((resolve) => { release = () => void Promise.resolve(good(from, days)).then(resolve); }) : good(from, days)));
    try {
      await s.press(s.arrow('open'));
      const root = s.one('zl');
      const t = Date.now() - 5000;
      const at = (x: number, ms: number) => ({ pointerId: 5, clientX: x, clientY: 700, timeStamp: t + ms });
      await stage.fire(root, 'pointerdown', at(300, 0));
      for (const [x, ms] of [[285, 16], [270, 32], [250, 48]]) await stage.fire(root, 'pointermove', at(x, ms));
      await stage.frames(2);
      release();
      await settle();
      await stage.frames(2);
      for (const [x, ms] of [[235, 64], [215, 80], [200, 200]]) await stage.fire(root, 'pointermove', at(x, ms));
      await stage.fire(root, 'pointerup', at(200, 600));
      await s.calm();
      assert(s.date() === 'Pick a date: Thursday, 29 October', `the swipe ended on ${s.date()}`);
    } finally {
      s.m.unmount();
    }
  });

  await check('closed, nothing is left: no frame, no timer, no listener on the document or on a ResizeObserver, no drawing in the page; an answer that lands afterwards does nothing', async () => {
    const before = onDocument.length;
    let release: (o: ZmanimRangeOutcome) => void = () => undefined;
    let slow = false;
    const good = rangeOf((day) => harish(day));
    const s = await openScreen('en', (from, days) => (slow ? new Promise<ZmanimRangeOutcome>((resolve) => { release = resolve; }) : good(from, days)));
    slow = true;
    for (let i = 0; i < 3; i++) await s.scroll(560);
    const root = s.one('zl');
    s.m.unmount();
    release({ kind: 'failed', status: 500 });
    await settle();
    assert(stage.pending() === 0 && s.clock.timers.size === 0 && onDocument.length === before, `left: ${stage.pending()} frames, ${s.clock.timers.size} timers, ${onDocument.length - before} listeners`);
    assert(root.listeners.length === 0 && root.parentNode === null, `${root.listeners.length} listeners on the drawing`);
  });

  // ================= The visitor's page (spec 2026-12-26-zmanim-visitor-design.md) =================

  /** The page of someone without an account, and the days of the city it asks by. */
  const visit = async (locale: Locale, o: OpenOptions & { by?: string; answer?: (by: string, from: string, days: number) => ZmanimRangeOutcome | Promise<ZmanimRangeOutcome>; end?: { w: number; h: number } } = {}) => {
    let by = o.by ?? 'jerusalem';
    const [asks, told]: [string[], string[]] = [[], []];
    const visitor = (askedBy: string): NonNullable<ZmanimSheetProps['visitor']> => ({
      askedBy,
      onPickPlace: () => told.push('place'),
      end: createElement('button', { type: 'button', className: 'join', 'data-w': o.end?.w ?? 80, 'data-h': o.end?.h ?? 26 }, 'Join'),
      onPicking: (isOpen) => told.push(isOpen ? 'picking' : 'picked'),
    });
    const answer = o.answer ?? cityDays;
    const s = await openScreen(locale, (from, days) => (asks.push(`${by} ${from}`), answer(by, from, days)), { ...o, props: { circle: true, ...o.props, visitor: visitor(by), onClose: undefined, onOpenSettings: undefined } });
    return Object.assign(s, {
      asks, told,
      /** The person picks another city (or custom). */
      pick: async (to: string) => {
        by = to;
        s.draw({ visitor: visitor(to) });
        await s.calm();
      },
      place: () => textOf(s.one('zl-place')),
      placeButton: () => elements(s.one('zl-place')).filter((e) => e.localName === 'button')[0],
    });
  };
  /** "bnei-brak ashkenazi": the city's days, as GET /api/zmanim/city answers. */
  const cityDays = (by: string, from: string, days: number) => {
    const [slug, community = 'sephardi'] = by.split(' ');
    return rangeOf((day) => harish(day, { community: community as ZmanimListResponse['community'], place: { source: 'city', slug } }))(from, days);
  };
  /** Answers held back until they are let go, by what they were asked for. */
  const slowly = () => {
    const waiting = new Map<string, (fail?: boolean) => void>();
    let hold = false;
    return {
      waiting,
      hold: (on: boolean) => void (hold = on),
      answer: (by: string, from: string, days: number) => (hold
        ? new Promise<ZmanimRangeOutcome>((resolve) => waiting.set(`${by} ${from}`, (fail) => resolve(fail ? { kind: 'failed', status: 500 } : (cityDays(by, from, days) as ZmanimRangeOutcome))))
        : cityDays(by, from, days)),
    };
  };
  const pillOf = (s: Screen) => byClass(s.m.container, 'ch-zs-jump');

  await check('the visitor\'s page: the same layers and classes in the page\'s own <main>, on the circle, with no dialog, no scrim, no Close, and what the page gives in the title\'s line; Escape, a tap over the list and what Telegram\'s Back does close nothing and throw nothing; the home\'s own screen is still the dialog, and its place is plain words', async () => {
    for (const telegram of [undefined, '8.0']) {
      const s = await visit('en', { telegram });
      try {
        const main = elements(s.m.container).filter((e) => e.localName === 'main');
        assert(main.length === 1 && main[0].className === 'ch-sheet-layer ch-sheet-card' && (main[0].childNodes[0] as FakeElement).className === 'ch-sheet ch-sheet-clear', `the layers: ${main.map((e) => e.className)}`);
        assert(!elements(s.m.container).some((e) => e.getAttribute('role') === 'dialog' || e.hasAttribute('aria-modal')) && byClass(s.m.container, 'ch-sheet-backdrop').length === 0, 'a dialog, or a scrim');
        assert(levelOf(s) === 'circle' && s.title() === 'Today’s zmanim' && s.place() === 'Jerusalem · Sephardi', `${levelOf(s)}, ${s.place()}`);
        assert(buttonNamed(s.m.container, 'Close').length === 0 && textOf(s.one('zl-head-end')) === 'Join', `the corner: ${textOf(s.one('zl-head-end'))}`);
        for (let level = 1; level >= 0; level--) {
          const prevented = await stage.fire(s.one('zl-rows'), 'keydown', { key: 'Escape' });
          await fireDocument('keydown');
          await React.act(async () => s.cancelRef.current?.());
          assert(!prevented.defaultPrevented && !prevented.stopped && s.told.length === 0 && s.events.length === 0 && byClass(s.m.container, 'zl').length === 1, `level ${level}: ${show(s.told)}`);
          if (level) await s.press(s.arrow('back'));
        }
        await stage.fire(s.one('zl'), 'pointerdown', { clientX: 200, clientY: 20 });
        await stage.fire(s.one('zl'), 'pointerup', { clientX: 200, clientY: 20 });
        await stage.fire(s.one('zl'), 'click', { clientX: 200, clientY: 20 });
        assert(byClass(s.m.container, 'zl').length === 1 && s.told.length === 0, 'a tap over the list did something');
      } finally {
        s.m.unmount();
      }
    }
    const home = await openScreen('en', rangeOf((day) => harish(day)));
    assert(dialogOf(home) && byClass(home.m.container, 'ch-sheet-backdrop').length === 1 && elements(home.m.container).every((e) => e.localName !== 'main'), 'the home\'s screen');
    const line = home.one('zl-place');
    assert(line.className === 'zl-place' && line.childNodes.length === 1 && elements(line).length === 0, `the home's place: ${line.className}`);
    home.m.unmount();
  });

  await check('the visitor\'s place is a button in each language: the city\'s name and the custom from the messages, a lucide ChevronDown after them, a label that says what it does and then the place; pressed by a finger or by a key it asks for the place once, at every level, and a drag that starts on it moves nothing; the arrow keys on it are not the list\'s', async () => {
    const WANT = { en: ['Bnei Brak · Ashkenazi', 'Change the city or custom'], he: ['בני ברק · אשכנזי', 'שינוי העיר או המנהג'], ru: ['Бней-Брак · Ашкеназский', 'Сменить город или обычай'] } as const;
    for (const locale of LOCALES) {
      const s = await visit(locale, { by: 'bnei-brak ashkenazi' });
      try {
        for (const level of ['circle', 'list'] as const) {
          assert(levelOf(s) === level, `${levelOf(s)} for ${level}`);
          const button = s.placeButton();
          assert(button?.getAttribute('type') === 'button' || (button as Row | undefined)?.type === 'button', 'no button');
          assert(s.place() === WANT[locale][0] && button.getAttribute('aria-label') === `${WANT[locale][1]}: ${WANT[locale][0]}`, `${locale}: ${s.place()}, ${button.getAttribute('aria-label')}`);
          const icon = elements(button).filter((e) => e.localName === 'path').map((e) => e.getAttribute('d'));
          const lucide = /d="([^"]+)"/.exec(renderToString(createElement(ChevronDown)))?.[1];
          assert(show(icon) === show([lucide]) && elements(button).some((e) => e.localName === 'svg' && e.getAttribute('aria-hidden') === 'true'), `the icon ${show(icon)}, lucide's ${lucide}`);
          s.told.length = 0;
          const at = { pointerId: 4, clientX: 200, clientY: 88 };
          await stage.fire(button, 'pointerdown', at);
          await stage.fire(button, 'pointerup', at);
          await stage.fire(button, 'click', at);
          assert(show(s.told) === show(['place']), `${level}, a finger: ${show(s.told)}`);
          await s.press(button); // a key's click has no finger before it
          assert(show(s.told) === show(['place', 'place']), `${level}, a key: ${show(s.told)}`);
          // a finger that slides off it: no day, no scroll, no level
          const was = `${levelOf(s)} ${s.date()} ${rowsOn(s)[0]?.said}`;
          const t = Date.now() - 5000;
          await stage.fire(button, 'pointerdown', { ...at, timeStamp: t });
          for (let i = 1; i <= 8; i++) await stage.fire(s.one('zl'), 'pointermove', { ...at, clientX: 200 - i * 20, clientY: 88 + (level === 'circle' ? 0 : i * 40), timeStamp: t + i * 16 });
          await stage.fire(s.one('zl'), 'pointerup', { ...at, clientX: 40, timeStamp: t + 140 });
          for (const key of ['ArrowDown', 'ArrowRight']) assert(!(await stage.fire(button, 'keydown', { key })).defaultPrevented, `${key} was taken`);
          await s.calm();
          assert(`${levelOf(s)} ${s.date()} ${rowsOn(s)[0]?.said}` === was && s.one('zl-back').hasAttribute('hidden'), `a drag from it moved ${was} to ${levelOf(s)} ${s.date()}`);
          if (level !== 'list') await s.press(s.arrow('back'));
        }
      } finally {
        s.m.unmount();
      }
    }
  });

  await check('a short phone (360x640, 375x553) and one a little longer (390x664): in the circle the visitor\'s place stays in sight, in the title\'s line, with the title out of sight and still read out; on every frame there and back nothing leaps, the place never meets the title or the date, and its 44 px end where the date\'s begin; the home\'s place still goes out there', async () => {
    const was = stage.size;
    const num = (value: unknown) => Number(/-?[\d.]+/.exec(String(value ?? ''))?.[0] ?? 0);
    const [over, under] = placeReach();
    assert(19 + over + under >= 44, `the button answers in ${19 + over + under} px`);
    try {
      for (const [width, height] of [[360, 640], [375, 553], [390, 664]] as const) for (const locale of LOCALES) {
        stage.size = { width, height };
        const small = height < 660;
        const s = await visit(locale, { by: 'nizhny-novgorod ashkenazi' });
        try {
          /** From the head's top: the title's line is 10 to 35, the place's 35 to 54 (css.ts); the words' own height is a little less. */
          const look = () => {
            const top = num(/translateY\(([-\d.]+)px/.exec(String(s.one('zl-head').style.transform))?.[1]);
            const place = s.one('zl-place');
            const date = s.one('zl-date');
            const up = num(/translateY\(([-\d.]+)px/.exec(String(place.style.transform ?? ''))?.[1]);
            const name = byClass(s.m.container, 'zl-d').filter((e) => Number(e.style.opacity ?? 1) > 0.05).map((e) => num(/translate\([-\d.]+px,([-\d.]+)px/.exec(String(e.style.transform))?.[1]) - top);
            return { title: Number(s.one('zl-title').style.opacity || 1), place: 35 + up, seen: Number(place.style.opacity || 1), date: num(date.style.top) - top, dateEnd: num(date.style.top) + num(date.style.height) - top, name: Math.min(1e3, ...name.filter((y) => y > 0)) };
          };
          const ok = (f: ReturnType<typeof look>, what: string) => {
            assert(f.seen === 1, `${what}: the place is at ${f.seen}`);
            assert(f.title < 0.06 || f.place + 3 >= 31, `${what}: the place (${f.place.toFixed(1)}) in the title (${f.title.toFixed(2)})`);
            assert(f.name - 8 >= f.place + 16, `${what}: the place's words end at ${(f.place + 16).toFixed(1)}, the date's begin at ${(f.name - 8).toFixed(1)}`);
            assert(f.date >= f.place + 19 + under - 0.01, `${what}: the date answers from ${f.date.toFixed(1)}, the place to ${(f.place + 19 + under).toFixed(1)}`);
          };
          const where = `${width}x${height} ${locale}`;
          const circle = look();
          ok(circle, `${where} the circle`);
          assert(circle.dateEnd - circle.date >= 24, `${where}: ${(circle.dateEnd - circle.date).toFixed(1)} px of date to press`);
          assert(small ? circle.title === 0 && circle.place < 14 : circle.title === 1 && circle.place === 35, `${where}: ${show(circle)}`);
          assert(textOf(s.one('zl-title')) === flat(messages[locale].calendarHome.zmanimList.title) && !s.one('zl-title').hasAttribute('aria-hidden') && s.one('zl-title').style.visibility !== 'hidden', 'the title is not read out');
          assert(s.place().startsWith(flat(messages[locale].cities['nizhny-novgorod'])), s.place());
          for (const way of ['back', 'open'] as const) {
            await stage.click(s.arrow(way));
            let last = look();
            let frames = 0;
            for (; stage.pending() && frames < 200; frames++) {
              await stage.frames(1);
              const f = look();
              ok(f, `${where} ${way}, frame ${frames}`);
              assert(Math.abs(f.place - last.place) < 7 && Math.abs(f.title - last.title) < 0.5, `${where} ${way}: from ${show(last)} to ${show(f)} in a frame`);
              last = f;
            }
            assert(frames > 15 && (way === 'open' || (last.place === 35 && last.title === 1)), `${where} ${way}: ${frames} frames, ${show(last)}`);
          }
        } finally {
          s.m.unmount();
        }
        const home = await openScreen(locale, rangeOf((day) => harish(day)), { props: { circle: true } });
        assert(home.one('zl-place').style.opacity === (small ? '0' : '1') && !home.one('zl-place').style.transform && !home.one('zl-title').style.opacity && num(home.one('zl-date').style.height) === 44, `the home's at ${width}x${height}: ${show(home.one('zl-place').style.opacity)}`);
        home.m.unmount();
      }
    } finally {
      stage.size = was;
    }
  });

  await check('another city or custom while the screen is open: asked for at once, 14 days round the day on the screen; the old days, their place and a status over them stay until it answers; then the drawing is by the new one, on the same day, the same level and the same view; an answer for a city asked for before it is dropped, at whatever time it comes', async () => {
    for (const level of ['circle', 'list'] as const) {
      const net = slowly();
      const s = await visit('en', { answer: net.answer });
      try {
        if (level === 'circle') await s.press(byClass(s.m.container, 'zl-view').filter((b) => b.getAttribute('data-view') === 'study')[0]);
        if (level === 'list') await s.press(s.arrow('back'));
        await s.press(s.one('zl-date'));
        s.m.click(elements(s.m.container).filter((e) => e.getAttribute('data-day') === '2026-10-14')[0]);
        await s.calm();
        const day = 'Pick a date: Wednesday, 14 October';
        assert(s.date() === day && levelOf(s) === level, `${levelOf(s)} ${s.date()}`);
        net.hold(true);
        const asked = s.asks.length;
        await s.pick('haifa');
        assert(show(s.asks.slice(asked)) === show(['haifa 2026-10-10']), `${level}: asked ${show(s.asks.slice(asked))}`);
        assert(s.place() === 'Jerusalem · Sephardi' && s.date() === day && pillOf(s).length === 1 && pillOf(s)[0].getAttribute('role') === 'status', `${level}, on its way: ${s.place()} ${s.date()} ${pillOf(s).map(textOf)}`);
        // and another one before the first came: the first one's answer lands before, or after
        await s.pick('haifa ashkenazi');
        if (level === 'list') net.waiting.get('haifa 2026-10-10')?.();
        await s.calm();
        assert(s.place() === 'Jerusalem · Sephardi' && pillOf(s).length === 1, `${level}: a late answer was drawn: ${s.place()}`);
        const seen = new Set<string>();
        net.hold(false);
        net.waiting.get('haifa ashkenazi 2026-10-10')?.();
        for (let i = 0; i < 40; i++) {
          await settle();
          await stage.frames(1);
          seen.add(`${s.place()} ${levelOf(s)} ${s.date()}`);
        }
        await s.calm();
        if (level !== 'list') net.waiting.get('haifa 2026-10-10')?.();
        await s.calm();
        assert([...seen].every((x) => x.endsWith(`${level} ${day}`)) && s.place() === 'Haifa · Ashkenazi' && levelOf(s) === level && s.date() === day && pillOf(s).length === 0, `${level}: ${show([...seen])}, then ${s.place()}`);
        assert(level !== 'circle' || byClass(s.m.container, 'zl-view').filter((b) => b.getAttribute('aria-checked') === 'true')[0].getAttribute('data-view') === 'study', 'the view');
        await s.press(s.one('zl-back'));
        assert(/28 October/.test(s.date()) && s.asks.slice(asked + 2).every((a) => a.startsWith('haifa ashkenazi ')), `on with the new city: ${s.date()}, ${show(s.asks.slice(asked + 2))}`);
      } finally {
        s.m.unmount();
      }
    }
  });

  await check('another city while now is followed: asked for round now, and still followed after it; one whose days have the same count (its own custom named) moves nothing; a day picked while the city is on its way is the day it opens on', async () => {
    const net = slowly();
    const s = await visit('en', { answer: net.answer });
    try {
      await s.pick('haifa');
      assert(s.place() === 'Haifa · Sephardi' && /28 October/.test(s.date()) && s.one('zl-back').hasAttribute('hidden') && levelOf(s) === 'circle', `${s.place()} ${s.date()}`);
      assert(s.asks.includes('haifa 2026-10-24'), show(s.asks));
      const root = s.one('zl');
      await s.pick('haifa sephardi');
      assert(s.one('zl') === root && s.place() === 'Haifa · Sephardi' && pillOf(s).length === 0, 'the same days made another drawing');
      net.hold(true);
      await s.pick('eilat');
      await s.press(s.one('zl-date'));
      s.m.click(elements(s.m.container).filter((e) => e.getAttribute('data-day') === '2026-10-05')[0]);
      net.hold(false);
      await s.calm();
      for (const go of [...net.waiting.values()]) go();
      await s.calm();
      assert(s.place() === 'Eilat · Sephardi' && s.date() === 'Pick a date: Monday, 5 October' && pillOf(s).length === 0, `picked on the way: ${s.place()} ${s.date()}`);
    } finally {
      s.m.unmount();
    }
  });

  await check('another city whose days did not load says so with Retry over the old days, which a touch does not put away: they are another city\'s, and no more of them are asked for; Retry brings the new one; a first load that fails keeps its card, with what the page gives in the corner, and another city picked there is asked for', async () => {
    const net = slowly();
    const s = await visit('en', { answer: net.answer });
    try {
      net.hold(true);
      await s.pick('haifa');
      net.waiting.get('haifa 2026-10-24')?.(true);
      await s.calm();
      const alert = () => pillOf(s).filter((e) => e.getAttribute('role') === 'alert');
      assert(alert().length === 1 && textOf(alert()[0]).startsWith('Couldn’t load the zmanim') && s.place() === 'Jerusalem · Sephardi', `the failure: ${pillOf(s).map(textOf)}`);
      const asked = s.asks.length;
      await s.press(s.arrow('back'));
      for (let i = 0; i < 6; i++) await s.scroll(560);
      assert(alert().length === 1 && s.asks.length === asked, `after a touch: ${pillOf(s).length} pills, asked ${show(s.asks.slice(asked))}`);
      const day = s.date();
      net.hold(false);
      await s.press(byClass(alert()[0], 'ch-zs-retry')[0]);
      assert(s.asks[asked] === 'haifa 2026-10-24' && s.place() === 'Haifa · Sephardi' && s.date() === day && levelOf(s) === 'list' && pillOf(s).length === 0, `Retry: ${show(s.asks.slice(asked))} ${s.place()} ${s.date()} (${day})`);
    } finally {
      s.m.unmount();
    }
    const first = await visit('en', { answer: (by, from, days) => (by === 'jerusalem' ? { kind: 'failed', status: 500 } : cityDays(by, from, days)) });
    try {
      assert(byClass(first.m.container, 'ch-home-card').length === 1 && textOf(first.one('ch-zs-head')) === 'Today’s zmanimJoin' && buttonNamed(first.m.container, 'Close').length === 0, textOf(first.one('ch-zs-head')));
      await first.pick('haifa');
      assert(byClass(first.m.container, 'ch-home-card').length === 0 && first.place() === 'Haifa · Sephardi' && levelOf(first) === 'circle', 'another city after a failed one');
    } finally {
      first.m.unmount();
    }
  });

  await check('the visitor\'s date sheet: the page is told when it opens and when it closes, by a pick, by Escape and by what Telegram\'s Back does, which closes that and nothing else; focus stays where it was when the drawing is made again under a sheet of the page\'s', async () => {
    const s = await visit('en');
    try {
      for (const way of ['pick', 'escape', 'back'] as const) {
        s.told.length = 0;
        await s.press(s.one('zl-date'));
        assert(show(s.told) === show(['picking']) && dialogOf(s), `${way}, open: ${show(s.told)}`);
        if (way === 'pick') s.m.click(elements(dialogOf(s)).filter((e) => e.getAttribute('data-day') === '2026-10-29')[0]);
        else if (way === 'escape') s.m.key(dialogOf(s), 'Escape');
        else await React.act(async () => s.cancelRef.current?.());
        await s.calm();
        assert(show(s.told) === show(['picking', 'picked']) && !dialogOf(s) && byClass(s.m.container, 'zl').length === 1, `${way}, closed: ${show(s.told)}`);
      }
      const sheet = fakeDocument.createElement('button') as unknown as FakeElement;
      s.m.container.appendChild(sheet);
      (sheet as unknown as { focus: () => void }).focus();
      await s.pick('haifa');
      assert(fakeDocument.activeElement === sheet, 'the new drawing took the focus from the city sheet');
      s.m.container.removeChild(sheet);
      (s.placeButton() as unknown as { focus: () => void }).focus();
      await s.pick('eilat');
      assert(fakeDocument.activeElement === s.one('zl-rows'), 'the focus was on the drawing that went, and is nowhere');
    } finally {
      s.m.unmount();
    }
  });

  await check('the place\'s button in the drawing\'s CSS: 44 px high by a pseudo-element that takes no room, its words cut by an ellipsis, a ring for a key; every city of the list has a name in the messages in each language', () => {
    const rule = (sel: string) => cssBlocks(ZMAN_LEVELS_CSS).filter(([prelude]) => prelude.split(',').map((x) => x.trim()).includes(sel)).map(([, body]) => body).join(';');
    assert(/position:\s*absolute/.test(rule('.zl-place-pick::after')) && /position:\s*relative/.test(rule('.zl .zl-place-pick')), 'the pseudo-element');
    assert(/flex:\s*none/.test(rule('.zl .zl-place-pick span + span')), 'the custom is cut before the city');
    assert(/text-overflow:\s*ellipsis/.test(rule('.zl-place-pick span')) && /overflow:\s*hidden/.test(rule('.zl-place-pick span')) && /max-inline-size:\s*100%/.test(rule('.zl .zl-place-pick')), 'the ellipsis');
    assert(/overflow:\s*visible/.test(rule('.zl-place.zl-picks')), 'the line would cut the ring and the 44 px');
    assert(/outline:\s*2px solid currentColor/.test(rule('.zl button:focus-visible')), 'the ring');
    for (const locale of LOCALES) for (const { slug } of CITIES) assert(typeof messages[locale].cities[slug] === 'string' && messages[locale].cities[slug] !== '', `${locale}: ${slug}`);
  });

  await check('the visitor\'s title ends before what stands in the corner: a long one beside a wide button is drawn smaller (never under 14 px), a short one is as it was, and the home\'s is never touched', async () => {
    const was = stage.size;
    try {
      for (const width of [360, 390, 480]) for (const locale of LOCALES) {
        stage.size = { width, height: 640 };
        const s = await visit(locale, { end: { w: 90, h: 26 } });
        const px = Number(/[\d.]+/.exec(String(s.one('zl-title').style.fontSize ?? ''))?.[0] ?? 18);
        const words = s.title().length * 7.6 * (px / 15); // the smoke's own measure of a word
        const room = width - 108 - 16 - 90;
        assert(px >= 14 && px <= 18 && (words <= room + 0.1 || px === 14) && (px === 18 || words > room - 1 || px === 14), `${width} ${locale}: ${px} px, ${words} in ${room}`);
        assert(!(width === 360 && locale === 'ru') || px < 18, 'the long title kept its size');
        s.m.unmount();
        const home = await openScreen(locale, rangeOf((day) => harish(day)));
        assert(!home.one('zl-title').style.fontSize, 'the home\'s title');
        home.m.unmount();
      }
    } finally {
      stage.size = was;
    }
  });

  await check('the visitor\'s place is the city and the custom, each in its own part, so that only a long city is cut: the times differ by the custom, and no other word says which it is; in a narrow line both are drawn smaller first, 11 px at least; while the days are on their way the title keeps to one line, and Join waits where the circle of a short phone will have it', async () => {
    const was = stage.size;
    try {
      for (const locale of LOCALES) {
        const sizes: number[] = [];
        for (const width of [360, 430]) {
          stage.size = { width, height: 844 };
          const s = await visit(locale, { by: 'nizhny-novgorod ashkenazi', end: { w: 76, h: 36 } });
          const parts = elements(s.placeButton()).filter((e) => e.localName === 'span').map((e) => e.textContent);
          const m = messages[locale];
          assert(show(parts) === show([m.cities['nizhny-novgorod'], ` · ${m.calendarHome.zmanimList.community.ashkenazi}`]), `${locale}: ${show(parts)}`);
          sizes.push(Number(/[\d.]+/.exec(String(s.one('zl-place').style.fontSize))?.[0]));
          s.m.unmount();
        }
        assert(sizes.every((px) => px >= 11 && px <= 14) && sizes[0] <= sizes[1] && (locale !== 'ru' || sizes[0] === 11), `${locale}: ${show(sizes)} px`);
      }
    } finally {
      stage.size = was;
    }
    assert(/main \.ch-zs-sheet\.is-wait \.ch-zs-title \{[^}]*white-space: nowrap;/.test(ZMAN_SCREEN_CSS), 'the waiting title');
    assert(/main \.ch-zs-sheet\.is-whole \.ch-zs-head > a \{\s*transform: translateY\(clamp\(-14px,/.test(ZMAN_SCREEN_CSS), 'Join while the days are on their way');
  });

  await check('in the card of a wide window a visitor\'s sheet throws no shade, drawn or waiting (the card\'s edges would cut it off square on the page\'s sky); on a phone it does, and the home\'s does everywhere', async () => {
    await withMedia(async () => {
      const was = stage.size;
      try {
        for (const [width, isVisitor, isShaded] of [[390, true, true], [800, true, false], [390, false, true], [800, false, true]] as const) {
          stage.size = { width, height: 844 };
          const s = isVisitor ? await visit('en') : await openScreen('en', rangeOf((day) => harish(day)));
          stage.shades = 0;
          await s.press(s.arrow(isVisitor ? 'back' : 'open'));
          assert(stage.shades > 0 === isShaded, `${width} px, ${isVisitor ? 'a visitor' : 'the home'}: ${stage.shades} shades`);
          s.m.unmount();
        }
      } finally {
        stage.size = was;
      }
    });
    const wide = /@media \(min-width: 600px\) \{([\s\S]*)\}\s*$/.exec(ZMAN_SCREEN_CSS)?.[1] ?? '';
    assert(/main\.ch-sheet-card \.ch-zs-sheet:not\(\.is-whole\) \{\s*box-shadow: none;/.test(wide), 'the waiting sheet; the one that covers the card fills it up to its round top with that very shadow');
    // The brand takes no room from a low card, so there is a circle wherever CIRCLE_QUERY says there is one
    assert(/@media \(min-width: 600px\) and \(max-height: 620px\) \{\s*\.ch-zs-top \{\s*position: absolute;\s*block-size: 32px;/.test(ZMAN_SCREEN_CSS), 'the brand over a low card');
    assert(ZMAN_SCREEN_CSS.indexOf('(max-height: 620px)') > ZMAN_SCREEN_CSS.indexOf('main.ch-sheet-card > .ch-zs-top'), 'the low card\'s rule comes last');
  });

  await check('on a short phone the date keeps clear of what stands in the corner only where that reaches the date\'s line: beside a Close (44 px) it is cut to the room; under a button of up to 40 px (Join) it has the whole line, and in the circle the button stands as much higher as it is taller than 26 px, back in its place on the list', async () => {
    const was = stage.size;
    stage.size = { width: 360, height: 640 };
    try {
      const widths: number[] = [];
      for (const [h, up] of [[44, 0], [26, 0], [40, 14]]) {
        const s = await visit('en', { end: { w: 84, h } });
        widths.push(Number(/[\d.]+/.exec(String(s.one('zl-date').style.width))?.[0]));
        const higher = () => Number(/translateY\((-?[\d.]+)px\)/.exec(String(s.one('zl-head-end').style.transform ?? ''))?.[1] ?? 0);
        assert(higher() === -up, `${h} px: ${higher()} px higher`);
        await s.press(s.arrow('back'));
        assert(Math.abs(higher()) === 0, `${h} px on the list: ${higher()} px`);
        s.m.unmount();
      }
      assert(widths[0] <= 360 - 10 - 84 - 108 + 4 && widths[1] > widths[0] + 40 && widths[1] <= 360 - 10 - 108 + 0.5 && widths[2] === widths[1], `the date is ${show(widths)} px wide`);
    } finally {
      stage.size = was;
    }
  });

  await check('what a visitor\'s page has over the drawing stands in the page\'s <main> before the sheet, takes no tap but on itself, and is in the ink of the circle\'s own sky while it covers the window (night ink by night), in the page\'s sky ink elsewhere and in a card; without it there is no such box', async () => {
    await withMedia(async () => {
      const was = stage.size;
      try {
        for (const [width, time, ink] of [[390, '12:00', '#2B1F45'], [390, '21:00', '#FFF6EC'], [800, '21:00', undefined]] as const) {
          stage.size = { width, height: 844 };
          const s = await openScreen('en', (from, days) => cityDays('jerusalem', from, days), { time, props: { circle: true, onClose: undefined, visitor: { askedBy: 'x', onPickPlace: noop, end: 'Join', top: createElement('a', { href: '/' }, 'ZeHayom'), onPicking: noop } } });
          await s.clock.pass(200);
          const top = s.one('ch-zs-top');
          assert(top.parentElement === s.one('ch-sheet-layer') && top.nextSibling === s.one('ch-sheet-clear') && textOf(top) === 'ZeHayom', 'its place');
          assert(top.style.color === ink || (ink === undefined && !top.style.color), `${width} px at ${time}: ${top.style.color}`);
          await s.press(s.arrow('back'));
          assert(!top.style.color, `the list: ${top.style.color}`);
          s.m.unmount();
        }
      } finally {
        stage.size = was;
      }
    });
    const plain = await visit('en');
    assert(byClass(plain.m.container, 'ch-zs-top').length === 0, 'an empty box');
    plain.m.unmount();
    assert(/\.ch-zs-top \{[^}]*color: var\(--ch-sky-text\);\s*pointer-events: none;/.test(ZMAN_SCREEN_CSS), 'its CSS');
  });

  // ================= The request =================

  await check('the request: GET /api/zmanim with user_id and date, the init data in the header and never in the URL; 200 with a list is ok; every other outcome is failed and logged', async () => {
    const calls: Array<{ url: string; init: Row }> = [];
    let answer: () => Promise<Row> = async () => ({ status: 200, json: async () => harish() });
    (globalThis as Row).fetch = async (url: string, init: Row) => { calls.push({ url, init }); return answer(); };
    fakeWindow.Telegram = { WebApp: { initData: 'query_id=AAE&user=%7B%22id%22%3A5550001%7D&hash=abc' } };
    try {
      const good = await fetchZmanimList(5550001, '2026-10-28');
      assert(good.kind === 'ok' && good.list.day === TODAY, `ok: ${show(good).slice(0, 100)}`);
      const url = new URL(calls[0].url, 'https://famcal.test');
      assert(url.pathname === '/api/zmanim' && url.searchParams.get('user_id') === '5550001' && url.searchParams.get('date') === '2026-10-28' && !calls[0].url.includes('hash'), calls[0].url);
      assert(calls[0].init.method === 'GET' && calls[0].init.headers['X-Telegram-Init-Data'] === 'query_id=AAE&user=%7B%22id%22%3A5550001%7D&hash=abc' && calls[0].init.cache === 'no-store' && calls[0].init.credentials === 'same-origin', `init ${show(calls[0].init)}`);
      appLogs.length = 0;
      answer = async () => ({ status: 500, json: async () => ({ error: 'internal_error' }) });
      assert(show(await fetchZmanimList(1, TODAY)) === show({ kind: 'failed', status: 500 }), 'a 500');
      answer = async () => ({ status: 401, json: async () => ({ error: 'Unauthorized' }) });
      assert(show(await fetchZmanimList(1, TODAY)) === show({ kind: 'failed', status: 401 }), 'a 401');
      answer = async () => ({ status: 200, json: async () => ({ day: TODAY }) });
      assert(show(await fetchZmanimList(1, TODAY)) === show({ kind: 'failed', status: 200 }), 'a 200 that is not a list');
      answer = async () => ({ status: 502, json: async () => { throw new SyntaxError('not json'); } });
      assert(show(await fetchZmanimList(1, TODAY)) === show({ kind: 'failed', status: 502 }), 'an answer that is not JSON');
      answer = async () => { throw new TypeError('Failed to fetch'); };
      assert(show(await fetchZmanimList(1, TODAY)) === show({ kind: 'failed', status: null }), 'no answer at all');
      assert(appLogs.length >= 5 && appLogs.every((l) => l.startsWith('[zmanim-list]')), `logged: ${show(appLogs)}`);
    } finally {
      fakeWindow.Telegram = undefined;
    }
  });

  await check('the list\'s shape is checked before the sheet reads it: a real answer passes; a missing rows, an unknown opinion, a place of an unknown source, a time that is not a string or an hour that is not a number do not', () => {
    const good = harish();
    assert(isZmanimList(good) && isZmanimList({ ...good, place: null, rows: [], hours: [] }) && isZmanimList({ ...good, place: { source: 'zone' } }), 'a real answer');
    const bad: unknown[] = [
      null, 'x', [], { ...good, rows: undefined }, { ...good, community: 'reform' }, { ...good, place: { source: 'saved' } }, { ...good, place: { source: 'elsewhere', name: 'x' } },
      { ...good, rows: [{ key: 'NETZ', opinion: 'rambam', at: null }] }, { ...good, rows: [{ key: 'NETZ', opinion: null, at: 5 }] },
      { ...good, hours: [{ opinion: 'gra', ms: '55' }] }, { ...good, hours: [{ opinion: 'gra', ms: Number.NaN }] }, { ...good, tz: 5 },
    ];
    for (const value of bad) assert(!isZmanimList(value), `accepted ${show(value)}`);
  });

  await check('a halachic hour is minutes and seconds, not hours: 55:24 and 66:29 (Harish today), 55:25, 66:30 and 105:45 on a long day, whole seconds rounded, and a dash where the day has none', () => {
    const cases: Array<[number | null, string]> = [[3_324_000, '55:24'], [3_988_800, '66:29'], [3_325_000, '55:25'], [3_990_000, '66:30'], [6_344_500, '105:45'], [3_599_600, '60:00'], [3_324_400, '55:24'], [0, '0:00'], [59_000, '0:59'], [null, '—'], [-1, '—'], [Number.NaN, '—']];
    for (const [ms, want] of cases) assert(formatHalachicHour(ms) === want, `${String(ms)} -> ${formatHalachicHour(ms)} (want ${want})`);
  });

  // ================= The copy and the CSS =================

  await check('the copy: every new key is real text in en, he and ru, none is a copy of English in he or ru (apart from the plain "Zmanim" of the unchanged Hebrew title), the Russian and Hebrew community names match Settings\' own', () => {
    const keys = ['title', 'titleOther', 'shabbatEnds', 'yomTovEnds', 'shabbatYomTovEnds', 'candlesNotBefore', 'noTime', 'hourLabel', 'loading', 'failedTitle', 'failedBody'];
    for (const locale of LOCALES) {
      const list = messages[locale].calendarHome.zmanimList;
      for (const key of keys) assert(typeof list[key] === 'string' && list[key].length > 2, `${locale}.${key}`);
      for (const set of ['sephardi', 'ashkenazi', 'chabad']) assert(typeof list.community[set] === 'string' && list.community[set].length > 2, `${locale}.community.${set}`);
    }
    for (const locale of ['he', 'ru'] as const) {
      const list = messages[locale].calendarHome.zmanimList;
      for (const key of keys) assert(list[key] !== messages.en.calendarHome.zmanimList[key], `${locale}.${key} is English`);
    }
    // The set names are Settings' own short forms
    assert(messages.he.calendarHome.zmanimList.community.chabad === 'חב״ד' && messages.he.settings.zmanim.chabad === 'חב״ד', 'Hebrew Chabad');
    assert(messages.ru.settings.zmanim.sephardi.startsWith(messages.ru.calendarHome.zmanimList.community.sephardi) && messages.he.settings.zmanim.sephardi.startsWith(messages.he.calendarHome.zmanimList.community.sephardi), 'Sephardi');
    assert(messages.en.settings.zmanim.ashkenazi.startsWith(messages.en.calendarHome.zmanimList.community.ashkenazi), 'Ashkenazi');
  });

  await check('a fast on its row (spec 2026-12-20-fast-times): the row keeps its name and time and gains a second line naming the fast in the accent; fastOnly names it by the fast alone in the accent; the header names a marked row by the fast in the accent; an unmarked list has neither', () => {
    const assertSame = (got: unknown, want: unknown, label: string) => assert(show(got) === show(want), `${label}: got ${show(got)}, want ${show(want)}`);
    const FAST: Record<Locale, { begins: string; ends: string }> = {
      en: { begins: 'Fast begins', ends: 'Fast ends' },
      he: { begins: 'תחילת הצום', ends: 'צאת הצום' },
      ru: { begins: 'Начало поста', ends: 'Конец поста' },
    };
    const day = '2026-12-20';
    const ends = { ...row(day, 'TZEIT_LECHUMRA', '16:58'), fast: 'ends' as const };
    const begins = { ...row(day, 'ALOT', '05:33'), fast: 'begins' as const };
    const marked = harish(day, { rows: [begins, row(day, 'NETZ', '06:37'), row(day, 'TZEIT', '16:53'), ends] });
    const plain = harish(day, { rows: [row(day, 'ALOT', '05:33'), row(day, 'TZEIT_LECHUMRA', '16:58')] });
    const liOf = (html: string, key: string) => new RegExp(`<li class="([^"]*)" data-zman="${key}">([^]*?)</li>`).exec(html);
    for (const locale of LOCALES) {
      const t = createTranslator({ locale, messages: messages[locale], namespace: 'calendarHome' }) as unknown as ZmanWordsT;
      assertSame([fastName(t, 'begins'), fastName(t, 'ends')], [FAST[locale].begins, FAST[locale].ends], `${locale} names`);
      assertSame(zmanLineName(t, ends), FAST[locale].ends, `${locale}: a marked row's line`);
      assertSame(zmanLineName(t, row(day, 'TZEIT_LECHUMRA', '16:58')), zmanRowName(t, row(day, 'TZEIT_LECHUMRA', '16:58')), `${locale}: an unmarked row's line`);

      const sheet = renderToString(createElement(ZmanimRows, { list: marked, locale, t })).replace(/<!-- -->/g, '');
      const li = liOf(sheet, 'TZEIT_LECHUMRA');
      assert(li, `${locale}: no TZEIT_LECHUMRA row in ${sheet}`);
      assert(li[1].split(' ').includes('is-fast') && !li[1].split(' ').includes('is-key'), `${locale}: the row's classes ${li[1]}`);
      assert(li[2].includes(zmanRowName(t, ends)) && li[2].includes(`<span class="ch-zl-fast">${FAST[locale].ends}</span>`), `${locale}: the row's own name and the fast's line: ${li[2]}`);
      assert((li[2].match(/ch-zl-time/g) ?? []).length === 1 && li[2].includes('16:58'), `${locale}: one time`);
      assert(liOf(sheet, 'ALOT')?.[2].includes(`<span class="ch-zl-fast">${FAST[locale].begins}</span>`), `${locale}: the dawn row names the fast's start`);
      assert(!liOf(sheet, 'TZEIT')?.[1].includes('is-fast') && !liOf(sheet, 'TZEIT')?.[2].includes('ch-zl-fast'), `${locale}: the plain nightfall is unmarked`);

      const month = renderToString(createElement(ZmanimRows, { list: { ...marked, rows: [begins, ends] }, locale, t, fastOnly: true })).replace(/<!-- -->/g, '');
      const mEnds = liOf(month, 'TZEIT_LECHUMRA');
      assert(mEnds && mEnds[1].split(' ').includes('is-key') && mEnds[2].includes(`<span class="ch-zl-name">${FAST[locale].ends}</span>`) && !mEnds[2].includes('ch-zl-fast') && !mEnds[2].includes(zmanRowName(t, ends)), `${locale}: fastOnly: ${month}`);

      const unmarked = renderToString(createElement(ZmanimRows, { list: plain, locale, t })).replace(/<!-- -->/g, '');
      assert(!/ch-zl-fast|is-fast/.test(unmarked), `${locale}: an unmarked list drew a fast`);

      const head = renderToString(inIntl(locale, createElement(HomeHeader, { today: day, hebrewDates: true, zone: null, sendOpen: false, menuOpen: false, onSend: noop, onMenu: noop, onZmanim: noop, zmanWindow: { last: { row: { key: 'TZEIT', opinion: null, at: il(day, '16:53') }, tz: TZ, when: 'today' }, next: { row: { ...ends, at: il(day, '16:58') }, tz: TZ, when: 'today' } } })));
      assert(head.includes(`class="ch-head-zman-row is-next is-key" aria-hidden="true"><span class="ch-head-zman-name">${FAST[locale].ends}</span>`), `${locale}: the header's next line: ${head}`);
      assert(/aria-label="[^"]*"/.exec(head)?.[0].includes(FAST[locale].ends), `${locale}: the header's label names the fast`);
    }
    const rule = (sel: string) => cssBlocks(ZMANIM_SHEET_CSS).filter(([prelude]) => prelude.split(',').map((x) => x.trim()).includes(sel)).map(([, body]) => body).join(';');
    assert(/color:\s*var\(--ch-accent\)/.test(rule('.ch-zl-fast')) && /display:\s*block/.test(rule('.ch-zl-fast')), `the fast's line: ${rule('.ch-zl-fast')}`);
  });

  await check('the public pages\' rows are one plain component: components/app-ui/ZmanimRows.tsx has no "use client", no hook and no next-intl import, and its CSS lives in src/lib/calendar-view/zmanim-sheet-css.ts; the screen draws its own and holds no CSS and no counting: it imports nothing from src/services', () => {
    const plain = fs.readFileSync(path.join(ROOT, 'components/app-ui/ZmanimRows.tsx'), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    assert(!/['"]use client['"]/.test(plain) && !/\buse[A-Z]\w*\(/.test(plain) && !/from 'next-intl'/.test(plain), 'ZmanimRows is not a plain component');
    const sheet = fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/dashboard/ZmanimSheet.tsx'), 'utf8');
    assert(!/services\//.test(sheet.replace(/^\/\/.*$/gm, '')) && !/<style>\{`/.test(sheet) && !/Telegram\.WebApp|telegramWebApp\(/.test(sheet), 'the screen counts, styles or calls Telegram itself');
    assert(ZMANIM_SHEET_CSS.includes('.ch-zl-row {'), 'the rows\' CSS');
  });

  await check('the screen\'s CSS: the lint (nothing under 11 px, logical properties, no hover, no colour literal), only tokens that exist; the empty sheet before the drawing stands exactly where the drawing\'s list will: LIST_SHEET_TOP says what measureLevels counts, on phones of every height, under Telegram\'s buttons and without them, and in a card', () => {
    const problems = lintCss(ZMAN_SCREEN_CSS);
    assert(problems.length === 0, problems.join('; '));
    const defined = new Set([APP_THEME_CSS, SKY_CSS].flatMap((css) => cssBlocks(css)).flatMap(([, body]) => customProps(body).map(([name]) => name)));
    for (const [, token] of ZMAN_SCREEN_CSS.matchAll(/var\((--ch-[\w-]+)/g)) assert(defined.has(token), `${token} is not a theme token`);
    const css = (height: number, top: number, from = LIST_SHEET_TOP): number => {
      const js = from.replace(TOP_INSET, `${top}`)
        .replace(/calc\(/g, '(').replace(/(\d+)%/g, (_, n) => `${(Number(n) / 100) * height}`).replace(/px/g, '').replace(/clamp\(/g, 'clamp(').replace(/max\(/g, 'Math.max(');
      return new Function('clamp', `return ${js}`)((a: number, v: number, b: number) => Math.min(b, Math.max(a, v))) as number;
    };
    assert(ZMAN_SCREEN_CSS.includes(`inset-block: ${LIST_SHEET_TOP} 0;`), 'the empty sheet does not stand there');
    for (const [height, top] of [[640, 0], [640, 92], [700, 24], [844, 0], [844, 100], [932, 116], [768, 0], [860, 0]]) {
      const want = measureLevels({ width: 390, height, top, bottom: 0, endRoom: 0 }).sheetTop[0];
      assert(Math.abs(css(height, top) - want) < 0.01, `${height} px with ${top} at the top: ${css(height, top)} against ${want}`);
      // A link's covers the window: its title stands where the circle's does
      const circle = measureLevels({ width: 390, height, top, bottom: 0, endRoom: 0 }).sheetTop[1];
      assert(Math.abs(css(height, top, CIRCLE_HEAD_TOP) - circle) < 0.01, `the circle's: ${css(height, top, CIRCLE_HEAD_TOP)} against ${circle}`);
    }
    assert(/\.ch-zs-sheet\.is-whole \{\s*inset-block-start: /.test(ZMAN_SCREEN_CSS) && ZMAN_SCREEN_CSS.includes(`inset-block-start: ${CIRCLE_HEAD_TOP};`), 'a link\'s wait does not stand there');
  });


  await check('CIRCLE_QUERY, which says where a link\'s wait covers the window, agrees with the drawing\'s own rule (measureLevels fits) with nothing of Telegram\'s over it: on a phone, and in the card of a wide window', async () => {
    const was = stage.size;
    try {
      await withMedia(async () => {
        for (const width of [390, 599, 600, 1280]) for (const height of [390, 539, 540, 541, 571, 572, 573, 640, 844, 1000]) {
          stage.size = { width, height };
          const room = width >= 600 ? Math.min(860, height - 32) : height; // the card: theme.ts, 16 px over and under it
          assert(fakeWindow.matchMedia(CIRCLE_QUERY).matches === measureLevels({ width: Math.min(width, 480), height: room, top: 0, bottom: 0, endRoom: 44 }).fits, `${width}x${height}`);
        }
      });
    } finally {
      stage.size = was;
    }
  });

  await check('the sheet\'s CSS: nothing under 11 px, every size in px, logical properties only, no hover, no colour literal; every colour is a theme token that exists, and its text pairs are ones the design smoke holds to 4.5:1', () => {
    const problems = lintCss(ZMANIM_SHEET_CSS);
    assert(problems.length === 0, problems.join('; '));
    const defined = new Set(cssBlocks(APP_THEME_CSS).flatMap(([, body]) => customProps(body).map(([name]) => name)).concat(cssBlocks(APP_SCREEN_CSS).flatMap(([, body]) => customProps(body).map(([name]) => name))));
    const used = [...new Set([...ZMANIM_SHEET_CSS.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]))];
    assert(used.length >= 3, `tokens used: ${show(used)}`);
    for (const token of used) assert(defined.has(token), `${token} is not a theme token`);
    // Text colours the sheet uses sit on the sheet (--ch-section) or, in the note, on the surface
    const pairs: Array<[string, string]> = [['--ch-text', '--ch-section'], ['--ch-muted', '--ch-section'], ['--ch-accent', '--ch-section']];
    for (const [fg, bg] of pairs) assert(TEXT_PAIRS.some(([a, b]) => a === fg && b === bg), `${fg} on ${bg} is not a held pair`);
    const colours = [...ZMANIM_SHEET_CSS.matchAll(/(?:^|[;{\s])color:\s*(var\(--[\w-]+\))/g)].map((m) => m[1]);
    assert(colours.every((c) => ['var(--ch-muted)', 'var(--ch-accent)'].includes(c)), `colours ${show(colours)}`);
    assert(/\.ch-zl-row \{[^}]*min-block-size: 44px/.test(ZMANIM_SHEET_CSS), 'a row is at least 44 px');
    assert(/font-variant-numeric: tabular-nums/.test(ZMANIM_SHEET_CSS), 'times line up');
  });

  await check('zmanWindowOf: the zman that passed last over the earliest still ahead in today\'s list (a time exactly now has passed, a time the sun does not make is skipped, a tie keeps the list\'s order); before today\'s first, yesterday\'s last; after today\'s last, tomorrow\'s first; a day\'s list is wanted only then, and one that failed shows nothing for its line; nothing without a saved place', () => {
    const YESTERDAY = '2026-10-27';
    const TOMORROW = '2026-10-29';
    const at = (day: string, hhmm: string) => Date.parse(il(day, hhmm));
    const today = harish(TODAY, { rows: [row(TODAY, 'ALOT', '04:44'), row(TODAY, 'MISHEYAKIR', null), row(TODAY, 'SHKIA', '16:55'), row(TODAY, 'CANDLE_LIGHTING', '16:35'), row(TODAY, 'TZEIT', '17:09')] });
    const z = (n: ZmanAt | null) => (n === null ? null : `${n.row.key}@${n.row.at} ${n.when} ${n.tz}`);
    const w = (lists: Parameters<typeof zmanWindowOf>[0], now: number) => {
      const out = zmanWindowOf(lists, now);
      return { last: z(out.window?.last ?? null), next: z(out.window?.next ?? null), wants: out.wants, none: out.window === null };
    };
    let r = w({ today }, at(TODAY, '12:00'));
    // The list's order puts the sunset before the candle lighting here; the earlier instant wins
    assert(r.last === `ALOT@${il(TODAY, '04:44')} today ${TZ}` && r.next === `CANDLE_LIGHTING@${il(TODAY, '16:35')} today ${TZ}` && show(r.wants) === '[]', `noon ${show(r)}`);
    r = w({ today }, at(TODAY, '16:35'));
    assert(r.last?.startsWith('CANDLE_LIGHTING@') && r.next?.startsWith('SHKIA@'), `exactly at the candle lighting it has passed: ${show(r)}`);
    const tie = harish(TODAY, { rows: [row(TODAY, 'SHKIA', '16:55'), row(TODAY, 'SHABBAT_ENDS', '16:55')] });
    assert(w({ today: tie }, at(TODAY, '12:00')).next?.startsWith('SHKIA@') && w({ today: tie }, at(TODAY, '17:00')).last?.startsWith('SHABBAT_ENDS@'), 'a tie keeps the list\'s order');
    // Before today's first: yesterday's last
    r = w({ today }, at(TODAY, '03:00'));
    assert(r.last === null && r.next?.startsWith('ALOT@') && show(r.wants) === show(['yesterday']), `before dawn, yesterday not here yet: ${show(r)}`);
    r = w({ yesterday: harish(YESTERDAY), today }, at(TODAY, '03:00'));
    assert(r.last === `CHATZOT_HALAYLA@${il(YESTERDAY, '23:24')} yesterday ${TZ}` && show(r.wants) === '[]', `before dawn: ${show(r)}`);
    assert(w({ yesterday: null, today }, at(TODAY, '03:00')).last === null && w({ yesterday: null, today }, at(TODAY, '03:00')).next?.startsWith('ALOT@'), 'yesterday failed: the next alone');
    assert(w({ yesterday: harish(YESTERDAY, { place: { source: 'zone' } }), today }, at(TODAY, '03:00')).last === null, 'yesterday at the zone: no last');
    // After today's last: tomorrow's first
    r = w({ today }, at(TODAY, '17:10'));
    assert(r.last?.startsWith('TZEIT@') && r.next === null && show(r.wants) === show(['tomorrow']), `after the last, tomorrow not here yet: ${show(r)}`);
    r = w({ today, tomorrow: harish(TOMORROW) }, at(TODAY, '17:10'));
    assert(r.next === `ALOT@${il(TOMORROW, '04:44')} tomorrow ${TZ}` && show(r.wants) === '[]', `after the last: ${show(r)}`);
    assert(w({ today, tomorrow: null }, at(TODAY, '17:10')).next === null && !w({ today, tomorrow: null }, at(TODAY, '17:10')).none, 'tomorrow failed: the last alone');
    assert(w({ today, tomorrow: harish(TOMORROW, { rows: [row(TOMORROW, 'ALOT', null)] }) }, at(TODAY, '17:10')).next === null, 'tomorrow has no time: no next');
    // No list, no saved place: nothing, nothing wanted
    for (const [what, lists] of [['today failed', { today: null }], ['the zone', { today: harish(TODAY, { place: { source: 'zone' } }) }], ['no place', { today: harish(TODAY, { place: null, rows: [] }) }]] as const) {
      r = w(lists, at(TODAY, '03:00'));
      assert(r.none && show(r.wants) === '[]', `${what}: ${show(r)}`);
    }
  });

  await check('the header\'s two zman lines (en, he, ru): under the date lines, one button that opens the sun sheet (aria-haspopup="dialog", aria-expanded as the sheet) whose label says both; the zman that passed over the next, each named in the sheet\'s words with its time in 24 hours in the list\'s zone inside <bdi dir="ltr">, "Yesterday:" and "Tomorrow:" for the other day\'s, the accent class on a window row\'s line; one line when only one is known; none without the sun or without a window', () => {
    const header = (locale: Locale, extra: Row) =>
      renderToString(inIntl(locale, createElement(HomeHeader, { today: TODAY, hebrewDates: true, zone: null, sendOpen: false, menuOpen: false, onSend: noop, onMenu: noop, onZmanim: noop, ...extra })));
    const zman = (key: string, day: string, hhmm: string, when: ZmanAt['when'], opinion: ZmanOpinion | null = null): ZmanAt => ({ row: { key, opinion, at: il(day, hhmm) }, tz: TZ, when });
    const sunset = zman('SHKIA', TODAY, '16:55', 'today');
    const tzeit = zman('TZEIT', TODAY, '17:09', 'today');
    const midnight = zman('CHATZOT_HALAYLA', '2026-10-27', '23:24', 'yesterday');
    const dawn = zman('ALOT', '2026-10-29', '04:44', 'tomorrow');
    const WORDS: Record<Locale, { sunset: string; tzeit: string; label: string; yesterday: string; tomorrow: string; labelEdges: string }> = {
      en: { sunset: 'Sunset', tzeit: messages.en.calendarHome.zmanim.names.TZEIT, label: `Last zman: Sunset, 16:55. Next zman: ${messages.en.calendarHome.zmanim.names.TZEIT}, 17:09`, yesterday: `Yesterday: ${messages.en.calendarHome.zmanim.names.CHATZOT_HALAYLA}`, tomorrow: 'Tomorrow: Dawn (alot hashachar)', labelEdges: `Last zman: yesterday, ${messages.en.calendarHome.zmanim.names.CHATZOT_HALAYLA}, 23:24. Next zman: tomorrow, Dawn (alot hashachar), 04:44` },
      he: { sunset: 'שקיעה', tzeit: messages.he.calendarHome.zmanim.names.TZEIT, label: `הזמן הקודם: שקיעה, 16:55. הזמן הבא: ${messages.he.calendarHome.zmanim.names.TZEIT}, 17:09`, yesterday: `אתמול: ${messages.he.calendarHome.zmanim.names.CHATZOT_HALAYLA}`, tomorrow: 'מחר: עלות השחר', labelEdges: `הזמן הקודם: אתמול, ${messages.he.calendarHome.zmanim.names.CHATZOT_HALAYLA}, 23:24. הזמן הבא: מחר, עלות השחר, 04:44` },
      ru: { sunset: 'Закат (шкия)', tzeit: messages.ru.calendarHome.zmanim.names.TZEIT, label: `Предыдущий зман: Закат (шкия), 16:55. Ближайший зман: ${messages.ru.calendarHome.zmanim.names.TZEIT}, 17:09`, yesterday: `Вчера: ${messages.ru.calendarHome.zmanim.names.CHATZOT_HALAYLA}`, tomorrow: 'Завтра: Алот ха-шахар', labelEdges: `Предыдущий зман: вчера, ${messages.ru.calendarHome.zmanim.names.CHATZOT_HALAYLA}, 23:24. Ближайший зман: завтра, Алот ха-шахар, 04:44` },
    };
    const lineOf = (html: string) => /<button type="button" class="ch-head-zman"[^]*?<\/button>/.exec(html)?.[0] ?? '';
    for (const locale of LOCALES) {
      const words = WORDS[locale];
      const html = header(locale, { zmanWindow: { last: sunset, next: tzeit } });
      const want = `<button type="button" class="ch-head-zman" aria-label="${words.label}" aria-haspopup="dialog" aria-expanded="false"><span class="ch-head-zman-row is-last" aria-hidden="true"><span class="ch-head-zman-name">${words.sunset}</span><bdi dir="ltr" class="ch-head-zman-time">16:55</bdi></span><span class="ch-head-zman-row is-next" aria-hidden="true"><span class="ch-head-zman-name">${words.tzeit}</span><bdi dir="ltr" class="ch-head-zman-time">17:09</bdi></span></button>`;
      assert(lineOf(html) === want, `${locale}: ${lineOf(html)}`);
      // Inside the text column, after the date lines and before the side column
      assert(html.indexOf('class="ch-head-title"') >= 0 && html.indexOf('class="ch-head-zman"') > html.indexOf('class="ch-head-title"') && html.indexOf('class="ch-head-zman"') < html.indexOf('class="ch-head-side"'), `${locale}: the lines sit under the date lines`);
      const edges = lineOf(header(locale, { zmanWindow: { last: midnight, next: dawn }, zmanimOpen: true }));
      assert(edges.includes(`aria-label="${words.labelEdges}" aria-haspopup="dialog" aria-expanded="true"`) && edges.includes(`<span class="ch-head-zman-name">${words.yesterday}</span><bdi dir="ltr" class="ch-head-zman-time">23:24</bdi>`) && edges.includes(`<span class="ch-head-zman-name">${words.tomorrow}</span><bdi dir="ltr" class="ch-head-zman-time">04:44</bdi>`), `${locale} edges: ${edges}`);
      const one = lineOf(header(locale, { zmanWindow: { last: sunset, next: null } }));
      assert(one.includes('is-last') && !one.includes('is-next') && one.includes(`aria-label="${words.label.split('. ')[0]}"`), `${locale} the last alone: ${one}`);
      const keyed = lineOf(header(locale, { zmanWindow: { last: sunset, next: zman('CANDLE_LIGHTING', TODAY, '16:35', 'today') } }));
      assert(keyed.includes('class="ch-head-zman-row is-next is-key"') && keyed.includes('class="ch-head-zman-row is-last"'), `${locale}: the accent is the window row's line: ${keyed}`);
      assert(!header(locale, { zmanWindow: { last: sunset, next: tzeit }, onZmanim: undefined }).includes('ch-head-zman') && !header(locale, { zmanWindow: null }).includes('ch-head-zman') && !header(locale, {}).includes('ch-head-zman'), `${locale}: no lines without the zmanim button or a window`);
    }
    assert(lineOf(header('en', { zmanWindow: { last: null, next: zman('SOF_SHMA_GRA', TODAY, '08:37', 'today', 'gra') } })).includes('<span class="ch-head-zman-name">Latest time for Shema (GRA)</span>'), 'the name carries its opinion, as in the sheet');
  });

  await check('the zman lines open the sun sheet when tapped, and their CSS: a 44 px tap target, two lines of 14 px muted, each line running text so a name that wraps keeps its time after its last word (never a line of its own), the next one\'s time in the text colour and bold, a window row\'s in the accent, tabular figures, logical properties only, a visible focus ring, no hover', async () => {
    installWindow();
    let opened = 0;
    const lines = { last: { row: { key: 'SHKIA', opinion: null, at: il(TODAY, '16:55') }, tz: TZ, when: 'today' as const }, next: { row: { key: 'TZEIT', opinion: null, at: il(TODAY, '17:09') }, tz: TZ, when: 'today' as const } };
    const m = mount(inIntl('he', createElement(HomeHeader, { today: null, hebrewDates: false, zone: null, sendOpen: false, menuOpen: false, onSend: noop, onMenu: noop, onZmanim: () => void opened++, zmanWindow: lines })));
    try {
      m.click(byLabel(m.container, `הזמן הקודם: שקיעה, 16:55. הזמן הבא: ${messages.he.calendarHome.zmanim.names.TZEIT}, 17:09`));
      assert(opened === 1, `${opened} opens`);
    } finally {
      m.unmount();
    }
    const rule = (selector: string) => {
      const found = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(HOME_SHELL_CSS);
      assert(found, `no rule ${selector}`);
      return found[1];
    };
    const button = rule('.ch-head-zman');
    assert(/min-height:\s*44px/.test(button) && /flex-direction:\s*column/.test(button) && /font-size:\s*14px/.test(button) && /color:\s*var\(--ch-muted\)/.test(button) && /text-align:\s*start/.test(button), `.ch-head-zman: ${button}`);
    assert(/font-variant-numeric:\s*tabular-nums/.test(rule('.ch-head-zman-time')) && !/color/.test(rule('.ch-head-zman-time')), 'the time: tabular, muted unless the next');
    assert(/color:\s*var\(--ch-text\)/.test(rule('.ch-head-zman-row.is-next .ch-head-zman-time')) && /font-weight:\s*600/.test(rule('.ch-head-zman-row.is-next .ch-head-zman-time')), 'the next one\'s time');
    assert(/color:\s*var\(--ch-accent\)/.test(rule('.ch-head-zman-row.is-key .ch-head-zman-time')), 'the accent');
    assert(/outline:\s*2px solid var\(--ch-accent\)/.test(rule('.ch-head-zman:focus-visible')), 'the focus ring');
    // Running text, not a wrapping flex row (owner 2026-11-29): a flex row wraps whole items, so beside four buttons a name
    // wider than the text column ("סוף זמן קריאת שמע (גר״א)" on a 430 px phone) took a line of its own and its time a line
    // after it. The name and the time touch in the markup (no space, pinned by the HTML above), so the time stays glued to
    // the name's last word, and the gap is the name's end margin.
    const row = rule('.ch-head-zman-row');
    assert(/display:\s*block/.test(row) && !/flex|column-gap/.test(row), `.ch-head-zman-row: ${row}`);
    assert(/margin-inline-end:\s*0\.4em/.test(rule('.ch-head-zman-name')), 'the gap before the time');
    const zmanCss = HOME_SHELL_CSS.split('\n.').filter((b) => b.startsWith('ch-head-zman')).join('\n');
    assert(!/(?:^|[^-])(?:left|right|top|bottom|width)\s*:|(?:margin|padding)-(?:left|right)/m.test(zmanCss) && !/:hover/.test(zmanCss), `physical properties or hover: ${zmanCss}`);
  });

  await check('the header makes room for the fourth button: the day keeps 120 px beside the buttons, and the gaps (between the buttons, and between the day and the buttons) narrow with the header\'s width so four buttons stay beside the day from 348 px (a 360 px phone included); from 364 px the gaps are 8 and 12 px as before, and below 348 px, where two columns cannot fit, the buttons wrap to a row of their own with the same 8 and 12 px; the usual three never wrap on a phone of 320 px or more (128 px stay for the day, as before the zmanim button)', () => {
    const rule = (selector: string) => {
      const m = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(HOME_SHELL_CSS);
      assert(m, `no rule ${selector}`);
      return m[1];
    };
    assert(/flex-wrap:\s*wrap/.test(rule('.ch-head')), '.ch-head wraps');
    const basis = /flex:\s*1 1 (\d+)px/.exec(rule('.ch-head-text'));
    assert(basis && Number(basis[1]) === 120, `.ch-head-text: ${rule('.ch-head-text')}`);
    // A word wider than 120 px (Russian's "Воскресенье," and "Понедельник," at 22 px) keeps the day as wide as it, so the
    // buttons wrap instead of the word running into them; the one-line headers (the Month on a short phone, a phone held
    // sideways) shrink the day below its words, which they cut with an ellipsis.
    assert(/min-inline-size:\s*min-content;/.test(rule('.ch-head-text')) && !/min-width/.test(rule('.ch-head-text')), `the day is never narrower than its longest word: ${rule('.ch-head-text')}`);
    const indented = (from: number, selector: string) => {
      const at = HOME_SHELL_CSS.indexOf(`\n  ${selector} {`, from);
      assert(from >= 0 && at >= 0, `no indented ${selector}`);
      return HOME_SHELL_CSS.slice(at, HOME_SHELL_CSS.indexOf('}', at));
    };
    const shortMonth = indented(0, '.ch-home-top.is-month .ch-head-text');
    const sideways = indented(HOME_SHELL_CSS.indexOf('@media (max-height: 520px) and (orientation: landscape) {'), '.ch-head-text');
    assert(/min-inline-size:\s*0;/.test(shortMonth) && /min-inline-size:\s*0;/.test(sideways), `the one-line headers' day shrinks below its words: ${shortMonth} ${sideways}`);
    // The buttons and, under them, the weather block are one column (.ch-head-side): it is what sits at the end and wraps
    assert(/margin-inline-start:\s*auto/.test(rule('.ch-head-side')) && /flex:\s*none/.test(rule('.ch-head-side')), 'the wrapped side column sits at the end');
    assert(!/margin-inline-start|flex:\s*none/.test(rule('.ch-head-buttons')), 'the buttons row no longer wraps by itself');
    // The arithmetic the CSS makes, at a header (container) width W: padding 16 + 16, buttons of 44, and the two gaps, each
    // its least plus a quarter of the ease (0 px at 348 and narrower, up to 16 px at 364 and wider: 100cqi on .ch-home-top,
    // the header's wrapper), so between 348 and 364 px they fill exactly what the day's 120 px leave; below 348 px a
    // container query gives them back their full 12 and 8 px for the wrapped header.
    const head = rule('.ch-head');
    const ease = /--ch-head-ease:\s*clamp\(0px, 100cqi - (\d+)px, (\d+)px\);/.exec(head);
    assert(ease, `.ch-head: no ease: ${head}`);
    const [from, span] = [Number(ease[1]), Number(ease[2])];
    const fluid = (css: string, prop: string) => {
      const m = new RegExp(`(?:^|\\n|;)\\s*${prop}:\\s*calc\\((\\d+)px \\+ var\\(--ch-head-ease\\) \\/ (\\d+)\\);`).exec(css);
      assert(m, `no fluid ${prop}: ${css}`);
      return { least: Number(m[1]), share: Number(m[2]) };
    };
    const column = fluid(head, 'column-gap');
    const between = fluid(rule('.ch-head-buttons'), 'gap');
    assert(/row-gap:\s*12px;/.test(head) && !/(?:^|\s)gap:/.test(head), `the wrapped side column keeps 12 px above it, and no plain gap overrides the fluid one: ${head}`);
    const narrow = new RegExp(`\\n@container \\(inline-size < ${from}px\\) \\{\\n  \\.ch-head \\{\\n    column-gap: 12px;\\n  \\}\\n  \\.ch-head-buttons \\{\\n    gap: 8px;\\n  \\}\\n\\}\\n`).test(HOME_SHELL_CSS);
    assert(narrow, `the container query below ${from} px giving the gaps back: ${HOME_SHELL_CSS.slice(HOME_SHELL_CSS.indexOf('@container ('), HOME_SHELL_CSS.indexOf('@container (') + 160)}`);
    const pad = Number(/padding:\s*\d+px (\d+)px/.exec(head)![1]);
    const gaps = (w: number) => {
      if (w < from) return { column: 12, between: 8 };
      const e = Math.min(Math.max(w - from, 0), span);
      return { column: column.least + e / column.share, between: between.least + e / between.share };
    };
    const buttons = (w: number, n: number) => 44 * n + gaps(w).between * (n - 1);
    const dayRoom = (w: number, n: number) => w - 2 * pad - gaps(w).column - buttons(w, n);
    const fits = (w: number, n: number) => Number(basis[1]) <= dayRoom(w, n);
    for (const w of [320, 340, 347, 348, 352, 360, 375, 390]) assert(fits(w, 3) && fits(w, 2), `the usual three buttons stay beside the day at ${w} px`);
    assert(!fits(320, 4) && !fits(340, 4) && !fits(347, 4), 'four buttons wrap below 348 px, where two columns cannot fit');
    for (let w = 348; w <= 430; w++) assert(fits(w, 4), `four buttons stay beside the day at ${w} px (the day has ${dayRoom(w, 4)} px)`);
    assert(fits(360, 4) && dayRoom(360, 4) === 120 && gaps(360).column === 11 && gaps(360).between === 7, `a 360 px phone (the Galaxy S24): two columns, gaps ${show(gaps(360))}`);
    for (const w of [364, 375, 390, 430]) assert(show(gaps(w)) === show({ column: 12, between: 8 }), `at ${w} px the gaps are as before: ${show(gaps(w))}`);
    for (let w = 348; w < 430; w++) assert(gaps(w + 1).column >= gaps(w).column && gaps(w + 1).between >= gaps(w).between && gaps(w).between >= 4 && gaps(w).column >= 8, `the gaps never shrink as the header widens, nor go under 4 and 8 px: ${w}`);
    // The day's room beside the buttons: as before the zmanim button at 320 px
    assert(dayRoom(320, 3) >= Number(basis[1]), 'at 320 px the day keeps its room beside three buttons');
  });

  await check('the short header (a phone held sideways): one @media (max-height: 520px) and (orientation: landscape) block, last in HOME_SHELL_CSS with indented selectors, the header never wraps, the title one line of 17 px, the text children in a row with the zone on a line of its own, the holiday, zman lines, weather place, range and days hidden, the Hebrew date line and the temperature kept, the buttons still 44 px, logical properties only', () => {
    const open = '@media (max-height: 520px) and (orientation: landscape) {';
    assert(HOME_SHELL_CSS.split(open).length === 2, 'the short-header block exists once');
    const start = HOME_SHELL_CSS.indexOf(open);
    const block = HOME_SHELL_CSS.slice(start);
    assert(!block.slice(open.length).includes('@media') && /\n\}\n$/.test(block), 'the block is the last thing in the CSS');
    const rules = [...block.matchAll(/\n {2}([^{}/]+?) \{([^}]*)\}/g)].map((m) => ({ selectors: m[1].split(/,\s*/), body: m[2] }));
    const rule = (selector: string) => {
      const found = rules.find((r) => r.selectors.includes(selector));
      assert(found, `no indented rule ${selector} in the short block`);
      return found.body;
    };
    assert(/flex-wrap:\s*nowrap/.test(rule('.ch-head')), '.ch-head does not wrap');
    const title = rule('.ch-head-title');
    assert(/font-size:\s*17px/.test(title) && /white-space:\s*nowrap/.test(title), `the title: ${title}`);
    const text = rule('.ch-head-text');
    assert(/display:\s*flex/.test(text) && /flex-wrap:\s*wrap/.test(text), `.ch-head-text: ${text}`);
    assert(/flex-basis:\s*100%/.test(rule('.ch-head-zone')), 'the zone has a line of its own');
    for (const gone of ['.ch-head .ch-day-holiday', '.ch-head-zman', '.ch-head-next', '.ch-head-weather-place', '.ch-head-weather-range', '.ch-head-weather-days']) {
      assert(/display:\s*none/.test(rule(gone)), `${gone} is hidden`);
    }
    // The header's holiday line only (final review): a bare .ch-day-holiday would also hide the holiday names in the
    // Month's day list and the Agenda's day headers on a phone held sideways
    assert(!rules.some((r) => r.selectors.includes('.ch-day-holiday')), 'the holiday rule is scoped to the header');
    for (const kept of ['.ch-head-line', '.ch-head-weather-now', '.ch-icon-btn']) {
      assert(!rules.some((r) => r.selectors.some((x) => x.startsWith(kept)) && /display:\s*none/.test(r.body)), `${kept} stays visible`);
    }
    assert(!/(?:inline|block)-size:\s*(?:[0-9]|[1-3][0-9]|4[0-3])px/.test(block.replace(/\.ch-head-title[^}]*\}/, '')), 'no button shrinks below 44 px');
    assert(!/(?:^|[^-])(?:left|right|top|bottom|width|height)\s*:|(?:margin|padding)-(?:left|right|top|bottom)|min-height|max-height\s*:\s*\d/.test(block.replace(open, '')) && !/:hover/.test(block), `physical properties or hover: ${block}`);
  });

  await check('React logged no warning (keys, nesting, attributes, act), and the sheet\'s own logs are only the failures the checks caused', () => {
    assert(reactWarnings.length === 0, `React warned: ${show(reactWarnings.slice(0, 3))}`);
    assert(appLogs.every((l) => /^\[(zmanim-list|zmanim-sheet|zman-levels|sky-times)\]/.test(l)), `logs ${show(appLogs)}`);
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
