// Smoke test for the home's sun sheet (the zmanim list): the header's zmanim button (HomeHeader, a clock), the sheet
// (app/[locale]/(app)/dashboard/ZmanimSheet.tsx, its rows drawn by components/app-ui/ZmanimRows.tsx and its CSS in
// src/lib/calendar-view/zmanim-sheet-css.ts) and its request (src/lib/calendar-view/zmanim-list.ts), with the real
// messages in en, he (RTL) and ru, in real React (react-dom/client with act on scripts/lib/fake-dom.ts). The route behind
// it is smoke-zmanim-api.ts's; the container's gate (the button only for the Jewish calendar, the sheet opened from it) is
// smoke-calendar-home-render.ts's #126-#128.
//
// What it pins:
//   - the button: only when the home gives it a handler, beside Send and before the menu, with the dialog's aria
//     attributes, the clock icon hidden from readers, and its label in each language;
//   - the sheet in each language: the title (today's, else the plain one), the place and the set ("חריש · ספרדי"), the
//     Gregorian and the Hebrew date (gematriya in Hebrew), every row named with its opinion, its time in 24 hours in the
//     person's zone (not the device's) and left to right inside Hebrew, the candle lighting, the candle lighting "not
//     before" and the three ends (of Shabbat, of Yom Tov, of both) in the accent, a dash and a reader's text where the
//     sun makes no such zman, and the halachic hour line (worded by the editor's own "name (opinion)" message);
//   - the arrows: the sheet opens on the home's today, each tap asks the server for that day (previous and next, the
//     title following), the date follows at once, the list shows a loading state meanwhile, an older answer that lands
//     after a newer tap is dropped, and the arrows flip in RTL; the arrows and the spinner are the kit's icon library's
//     (lucide), not copies of an inline drawing;
//   - the states: a request that fails (an answer, a network error, a thrown error) says so with Retry, which asks again;
//     no saved place shows the editor's note with its way to Settings; no place at all shows the other note and no rows;
//   - the request: the URL, the init data in the header only, and every way it can fail read as `failed` and logged;
//   - the rows are one plain component (no 'use client', no hook), shared with the public city pages: rendered with a
//     server's translator it gives the sheet's own markup, and the sheet re-exports the CSS module's string;
//   - the header's two zman lines (zmanWindowOf and its button): the zman that passed last (yesterday's last before today's
//     first) over the earliest still ahead (tomorrow's first after today's last), a time the sun does not make skipped, a
//     day's list asked only when needed, nothing without a saved place; each line names it with the sheet's own words, its
//     time in the list's zone, "Yesterday:" or "Tomorrow:" for the other day's, the accent for a window row; the button
//     opens the sun sheet (no lines without the zmanim button);
//   - the sheet's CSS: nothing under 11 px, logical properties only, no hover, no colour literal, and only the contrast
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
import { ZMANIM_SHEET_CSS, ZmanimSheet } from '../app/[locale]/(app)/dashboard/ZmanimSheet';
import { ZmanimRows } from '../components/app-ui/ZmanimRows';
import { ZMANIM_SHEET_CSS as PLAIN_SHEET_CSS } from '../src/lib/calendar-view/zmanim-sheet-css';
import { fastName, zmanLineName, zmanRowName, type ZmanWordsT } from '../src/lib/calendar-view/zman-words';
import { APP_THEME_CSS } from '../components/app-ui/theme';
import { APP_SCREEN_CSS } from '../components/app-ui/screen';
import { formatDayLong } from '../src/lib/calendar-view/format';
import { hebrewFullDate } from '../src/lib/calendar-view/hebrew-date';
import { zoneLabel } from '../src/lib/calendar-view/home-client';
import type { ZmanOpinion } from '../src/lib/calendar-view/zman-spec';
import { fetchZmanimList, formatHalachicHour, isZmanimList, zmanWindowOf, type ZmanAt, type ZmanimListOutcome, type ZmanimListResponse } from '../src/lib/calendar-view/zmanim-list';
import { elements, fakeWindow, installWindow, mount, type FakeElement, type FakeNode, type Mounted } from './lib/fake-dom';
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
    if (text.startsWith('[zmanim-list]') || text.startsWith('[zmanim-sheet]')) {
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
const ok = (list: ZmanimListResponse): ZmanimListOutcome => ({ kind: 'ok', list });

/** A load function that records its calls and answers from `answer`. */
function loader(answer: (day: string) => ZmanimListOutcome | Promise<ZmanimListOutcome>) {
  const calls: Array<[number, string]> = [];
  // A throw inside the answer is a rejected promise, as the real request's async function makes it.
  return { calls, load: (userId: number, day: string) => { calls.push([userId, day]); return Promise.resolve().then(() => answer(day)); } };
}

type Sheet = Mounted & { closed: number[]; settings: number[] };
async function openSheet(locale: Locale, answer: (day: string) => ZmanimListOutcome | Promise<ZmanimListOutcome>, today = TODAY) {
  installWindow();
  const l = loader(answer);
  const closed: number[] = [];
  const settings: number[] = [];
  const m = mount(inIntl(locale, createElement(ZmanimSheet, { userId: 5550001, locale, today, load: l.load, onOpenSettings: () => settings.push(1), onClose: () => closed.push(1) })));
  await settle();
  return { m: Object.assign(m, { closed, settings }) as Sheet, ...l };
}
const rowsOf = (m: Mounted) => byClass(m.container, 'ch-zl-row');
/** React's escaping in renderToString, for text and attribute values. */
const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
/** A mounted node as markup, in the form renderToString writes it (attributes in the order React set them). */
const markupOfNode = (node: FakeNode): string => {
  if (node.nodeType === 3) return escapeHtml(node.textContent);
  const e = node as FakeElement;
  const attributes = [...e.attributes].map(([name, value]) => ` ${name}="${escapeHtml(value)}"`).join('');
  return `<${e.localName}${attributes}>${e.childNodes.map(markupOfNode).join('')}</${e.localName}>`;
};
const rowKeys = (m: Mounted) => rowsOf(m).map((r) => r.getAttribute('data-zman'));
const dateLine = (m: Mounted) => textOf(byClass(m.container, 'ch-zl-date')[0]);
const titleOf = (m: Mounted) => textOf(elements(m.container).filter((e) => e.localName === 'h2')[0]);
const timeOfRow = (m: Mounted, key: string) => textOf(byClass(rowsOf(m).filter((r) => r.getAttribute('data-zman') === key)[0], 'ch-zl-time')[0]);

async function runChecks(): Promise<void> {
  console.log(`process TZ=${process.env.TZ} (Intl: ${Intl.DateTimeFormat().resolvedOptions().timeZone})`);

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
      assert(/aria-hidden="true"/.test(buttons[1].icon) && /lucide-clock/.test(buttons[1].icon) && !/lucide-sunset/.test(closed), `${locale}: the icon ${buttons[1].icon.slice(0, 120)}`);
      assert(/aria-expanded="true"/.test(opened.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? ''), `${locale}: expanded while open`);
    }
    assert(messages.en.calendarHome.header.zmanim === 'Zmanim' && messages.he.calendarHome.header.zmanim === 'זמני היום' && messages.ru.calendarHome.header.zmanim === 'Зманим', 'the labels');
  });

  await check('the zmanim button is the clock (owner 2026-11-26: a date on a button reads as one that opens a calendar): lucide Clock in a plain 44 px icon button labelled "Zmanim" in each language, with or without Hebrew dates; the Hebrew date stays on its line under the title; no date tile, its label or its CSS remains', () => {
    const header = (locale: Locale, extra: Row) =>
      renderToString(inIntl(locale, createElement(HomeHeader, { today: TODAY, hebrewDates: true, zone: null, sendOpen: false, menuOpen: false, onSend: noop, onMenu: noop, onZmanim: noop, ...extra })));
    const FULL: Record<Locale, string> = { en: '17 Cheshvan 5787', he: 'י״ז בחשון תשפ״ז', ru: '17 хешвана 5787' };
    for (const locale of LOCALES) {
      const label = messages[locale].calendarHome.header.zmanim;
      for (const hebrewDates of [true, false]) {
        const html = header(locale, { hebrewDates });
        const button = new RegExp(`<button type="button" class="ch-icon-btn" aria-label="${label}" aria-haspopup="dialog" aria-expanded="false">([^]*?)</button>`).exec(html);
        assert(button && /lucide-clock/.test(button[1]) && !/lucide-sunset/.test(html), `${locale} ${hebrewDates}: the clock: ${button?.[1] ?? html.slice(0, 1600)}`);
        assert(!html.includes('ch-head-hdate'), `${locale}: no date tile`);
      }
      assert(header(locale, {}).includes(`<p class="ch-head-sub ch-head-line">${FULL[locale]}</p>`), `${locale}: the date on its line`);
      assert(!('zmanimOnDate' in messages[locale].calendarHome.header), `${locale}: the tile's label is gone`);
    }
    assert(!/ch-head-hdate/.test(HOME_SHELL_CSS), 'the tile\'s CSS is gone');
  });

  // ================= The sheet in each language =================

  await check('English: "Today\'s zmanim" under a dialog of that name, "Harish..." place line with the set, the day in Gregorian and Hebrew, every row named with its opinion, times in 24 hours in the person\'s zone inside <bdi dir="ltr">, the hour line "Halachic hour: 55:24 (GRA) · 66:29 (MGA)", and no key left bare', async () => {
    const { m, calls } = await openSheet('en', (day) => ok(harish(day, { place: { source: 'saved', name: 'Harish' } })));
    try {
      assert(calls.length === 1 && calls[0][0] === 5550001 && calls[0][1] === TODAY, `the request ${show(calls)}`);
      const dialog = elements(m.container).filter((e) => e.getAttribute('role') === 'dialog')[0];
      assert(dialog.getAttribute('aria-label') === 'Today’s zmanim' && titleOf(m) === 'Today’s zmanim', `title ${titleOf(m)}`);
      assert(textOf(byClass(m.container, 'ch-zl-place')[0]) === 'Harish · Sephardi', textOf(byClass(m.container, 'ch-zl-place')[0]));
      const day = textOf(byClass(m.container, 'ch-zl-day')[0]);
      const hebrewDate = textOf(byClass(m.container, 'ch-zl-hebrew')[0]);
      assert(day === formatDayLong(TODAY, 'en') && day === 'Wednesday, 28 October' && hebrewDate === hebrewFullDate(TODAY, 'en') && hebrewDate === '17 Cheshvan 5787', `date ${day} | ${hebrewDate}`);
      const names = rowsOf(m).map((r) => textOf(byClass(r, 'ch-zl-name')[0]));
      assert(show(names) === show(['Dawn (alot hashachar)', 'Sunrise', 'Latest time for Shema (MGA)', 'Latest time for Shema (GRA)', 'Plag hamincha (Yalkut Yosef)', 'Sunset', 'Nightfall (tzeit hakochavim)', 'Midnight (chatzot halayla)']), `names ${show(names)}`);
      assert(show(rowsOf(m).map((r) => textOf(byClass(r, 'ch-zl-time')[0]))) === show(['04:44', '05:54', '08:03', '08:37', '15:59', '16:55', '17:09', '23:24']), 'times');
      for (const r of rowsOf(m)) {
        const bdi = elements(r).filter((e) => e.localName === 'bdi');
        assert(bdi.length === 1 && bdi[0].getAttribute('dir') === 'ltr', 'a time in <bdi dir="ltr">');
      }
      const hours = byClass(m.container, 'ch-zl-hours')[0];
      assert(textOf(hours) === 'Halachic hour: 55:24 (GRA) · 66:29 (MGA)', textOf(hours));
      assert(!/zmanimList\.|calendarHome\./.test(textOf(m.container)), 'a key left bare');
    } finally {
      m.unmount();
    }
  });

  await check('Hebrew (RTL): "זמני היום", the place line "חריש · ספרדי", the date with the Hebrew year in gematriya, the names of the editor, the times left to right, the hour line "שעה זמנית: 55:24 (גר״א) · 66:29 (מג״א)"', async () => {
    const { m } = await openSheet('he', (day) => ok(harish(day)));
    try {
      assert(titleOf(m) === 'זמני היום', titleOf(m));
      assert(textOf(byClass(m.container, 'ch-zl-place')[0]) === 'חריש · ספרדי', textOf(byClass(m.container, 'ch-zl-place')[0]));
      const hebrew = textOf(byClass(m.container, 'ch-zl-hebrew')[0]);
      assert(hebrew === hebrewFullDate(TODAY, 'he') && /תשפ״ז$/.test(hebrew) && /^י״ז בחשון/.test(hebrew), `Hebrew date ${hebrew}`);
      assert(textOf(byClass(m.container, 'ch-zl-day')[0]) === formatDayLong(TODAY, 'he'), 'the Gregorian day in Hebrew');
      const names = rowsOf(m).map((r) => textOf(byClass(r, 'ch-zl-name')[0]));
      assert(names[2] === 'סוף זמן קריאת שמע (מג״א)' && names[3] === 'סוף זמן קריאת שמע (גר״א)' && names[4] === 'פלג המנחה (ילקוט יוסף)' && names[6] === 'צאת הכוכבים', `names ${show(names)}`);
      for (const r of rowsOf(m)) {
        const t = byClass(r, 'ch-zl-time')[0];
        assert(/^\d\d:\d\d$/.test(textOf(t)) && elements(t).some((e) => e.localName === 'bdi' && e.getAttribute('dir') === 'ltr'), 'a time left to right');
      }
      assert(textOf(byClass(m.container, 'ch-zl-hours')[0]) === 'שעה זמנית: 55:24 (גר״א) · 66:29 (מג״א)', textOf(byClass(m.container, 'ch-zl-hours')[0]));
      // The arrows flip in RTL: the previous day's points the way the reading goes back
      const arrows = byClass(m.container, 'ch-icon-btn').map((b) => elements(b).filter((e) => e.localName === 'svg')[0].className.split(' '));
      assert(arrows.length === 2 && arrows.every((classes) => classes.includes('ch-flip')), `arrows ${show(arrows)}`);
      assert(byLabel(m.container, 'היום הקודם') && byLabel(m.container, 'היום הבא'), 'the arrows\' labels');
    } finally {
      m.unmount();
    }
  });

  await check('Russian: "Зманим на сегодня", the place line with "Сефардский", the day with the Hebrew date in the genitive, the names of the editor, the hour line with "ГРА" and "Маген Авраам"', async () => {
    const { m } = await openSheet('ru', (day) => ok(harish(day, { place: { source: 'saved', name: 'Хариш' } })));
    try {
      assert(titleOf(m) === 'Зманим на сегодня', titleOf(m));
      assert(textOf(byClass(m.container, 'ch-zl-place')[0]) === 'Хариш · Сефардский', textOf(byClass(m.container, 'ch-zl-place')[0]));
      const genitive = messages.ru.calendarHome.hebrewMonthGenitive as string[];
      assert(textOf(byClass(m.container, 'ch-zl-hebrew')[0]) === hebrewFullDate(TODAY, 'ru', genitive) && /хешвана 5787$/.test(textOf(byClass(m.container, 'ch-zl-hebrew')[0])), `Hebrew date ${textOf(byClass(m.container, 'ch-zl-hebrew')[0])}`);
      const names = rowsOf(m).map((r) => textOf(byClass(r, 'ch-zl-name')[0]));
      assert(names[3] === 'Конец времени Шма (ГРА)' && names[2] === 'Конец времени Шма (Маген Авраам)', `names ${show(names)}`);
      assert(textOf(byClass(m.container, 'ch-zl-hours')[0]) === 'Галахический час: 55:24 (ГРА) · 66:29 (Маген Авраам)', textOf(byClass(m.container, 'ch-zl-hours')[0]));
      assert(!/zmanimList\.|calendarHome\./.test(textOf(m.container)), 'a key left bare');
    } finally {
      m.unmount();
    }
  });

  await check('the times are the person\'s zone\'s, not the device\'s: 20:56Z is 16:56 in New York and 22:56 in Israel, whatever zone this process runs in', async () => {
    const answer = (zone: string) => (day: string) => ok(harish(day, { tz: zone, rows: [{ key: 'SHKIA', opinion: null, at: '2026-10-28T20:56:00.000Z' }] }));
    const ny = await openSheet('en', answer('America/New_York'));
    try {
      assert(timeOfRow(ny.m, 'SHKIA') === '16:56', timeOfRow(ny.m, 'SHKIA'));
    } finally {
      ny.m.unmount();
    }
    const il2 = await openSheet('en', answer('Asia/Jerusalem'));
    try {
      assert(timeOfRow(il2.m, 'SHKIA') === '22:56', timeOfRow(il2.m, 'SHKIA'));
    } finally {
      il2.m.unmount();
    }
  });

  await check('a Friday and a Saturday: the candle lighting, the candle lighting "not before" and the three ends (Shabbat, Yom Tov, Shabbat and Yom Tov) are rows in the accent (is-key), named in each language; a plain row is not in the accent', async () => {
    const friday = '2026-10-30';
    const saturday = '2026-10-31';
    const expected = {
      en: ['Candle lighting', 'Shabbat ends', 'Yom Tov ends', 'Shabbat and Yom Tov end', 'Candle lighting after'],
      he: ['הדלקת נרות', 'צאת השבת', 'צאת החג', 'צאת השבת והחג', 'הדלקת נרות אחרי'],
      ru: ['Зажигание свечей', 'Исход Шаббата', 'Исход праздника', 'Исход Шаббата и праздника', 'Зажигание свечей после'],
    };
    for (const locale of LOCALES) {
      const fri = await openSheet(locale, (day) => ok(harish(day, { rows: [row(day, 'SHKIA', '16:53'), row(day, 'CANDLE_LIGHTING', '16:33')] })), friday);
      try {
        const candle = rowsOf(fri.m).filter((r) => r.getAttribute('data-zman') === 'CANDLE_LIGHTING')[0];
        assert(candle.className.split(' ').includes('is-key') && textOf(byClass(candle, 'ch-zl-name')[0]) === expected[locale][0], `${locale}: ${candle.className} ${textOf(candle)}`);
        const sunset = rowsOf(fri.m).filter((r) => r.getAttribute('data-zman') === 'SHKIA')[0];
        assert(!sunset.className.split(' ').includes('is-key'), 'a plain row in the accent');
      } finally {
        fri.m.unmount();
      }
      const keys = ['SHABBAT_ENDS', 'YOM_TOV_ENDS', 'SHABBAT_YOM_TOV_ENDS', 'CANDLE_LIGHTING_NOT_BEFORE'];
      const sat = await openSheet(locale, (day) => ok(harish(day, { rows: [row(day, 'TZEIT', '17:07'), ...keys.map((k, i) => row(day, k, `17:2${i + 5}`))] })), saturday);
      try {
        const named = keys.map((k) => rowsOf(sat.m).filter((r) => r.getAttribute('data-zman') === k)[0]);
        assert(show(named.map((r) => textOf(byClass(r, 'ch-zl-name')[0]))) === show(expected[locale].slice(1)), `${locale}: ${show(named.map(textOf))}`);
        assert(named.every((r) => r.className.includes('is-key')), `${locale}: the window rows are in the accent`);
        const tzeit = rowsOf(sat.m).filter((r) => r.getAttribute('data-zman') === 'TZEIT')[0];
        assert(!tzeit.className.includes('is-key'), `${locale}: a plain row in the accent`);
      } finally {
        sat.m.unmount();
      }
    }
  });

  await check('no time that day (the sun does not make it): a dash for the eye, "No time this day" for a reader, no crash, and a hidden hour is a dash too; the rest of the rows keep their times', async () => {
    const polar = (day: string) => ok(harish(day, { rows: [row(day, 'ALOT', null), row(day, 'NETZ', '02:51'), row(day, 'TZEIT', null)], hours: [{ opinion: 'gra', ms: 6344500 }, { opinion: 'mga', ms: null }] }));
    for (const locale of LOCALES) {
      const { m } = await openSheet(locale, polar);
      try {
        const alot = rowsOf(m).filter((r) => r.getAttribute('data-zman') === 'ALOT')[0];
        const time = byClass(alot, 'ch-zl-time')[0];
        const dash = elements(time).filter((e) => e.getAttribute('aria-hidden') === 'true')[0];
        const spoken = byClass(time, 'ch-visually-hidden')[0];
        assert(alot.className.includes('is-none') && dash.textContent === '—' && textOf(spoken) === flat(messages[locale].calendarHome.zmanimList.noTime), `${locale}: ${textOf(alot)}`);
        assert(timeOfRow(m, 'NETZ').startsWith('02:51'), 'the rest keep their times');
        const hours = textOf(byClass(m.container, 'ch-zl-hours')[0]);
        assert(hours.includes('105:45') && hours.includes('—'), `${locale}: the hour line ${hours}`);
      } finally {
        m.unmount();
      }
    }
  });

  await check('Chabad names one hour, the Baal HaTanya\'s, and no Magen Avraham (en, he, ru)', async () => {
    const chabad = (day: string) => ok(harish(day, { community: 'chabad', hours: [{ opinion: 'baalHatanya', ms: (56 * 60 + 2) * 1000 }] }));
    const want = { en: 'Halachic hour: 56:02 (Baal HaTanya)', he: 'שעה זמנית: 56:02 (אדמו״ר הזקן)', ru: 'Галахический час: 56:02 (Баал а-Тания)' };
    for (const locale of LOCALES) {
      const { m } = await openSheet(locale, chabad);
      try {
        assert(textOf(byClass(m.container, 'ch-zl-hours')[0]) === want[locale], textOf(byClass(m.container, 'ch-zl-hours')[0]));
        assert(textOf(byClass(m.container, 'ch-zl-place')[0]).endsWith(messages[locale].calendarHome.zmanimList.community.chabad), 'the set');
      } finally {
        m.unmount();
      }
    }
  });

  await check('the hour line is worded by the editor\'s own "name (opinion)" message (calendarHome.zmanim.withOpinion), not by a format of its own: with that message changed, the line follows it in each language', async () => {
    for (const locale of LOCALES) {
      const changed = JSON.parse(JSON.stringify(messages[locale])) as Row;
      changed.calendarHome.zmanim.withOpinion = '{opinion} => {name}';
      installWindow();
      const l = loader((day) => ok(harish(day)));
      const provider = { locale, messages: changed, timeZone: TZ } as ComponentProps<typeof NextIntlClientProvider>;
      const m = mount(createElement(NextIntlClientProvider, provider, createElement(ZmanimSheet, { userId: 5550001, locale, today: TODAY, load: l.load, onOpenSettings: noop, onClose: noop })));
      await settle();
      try {
        const o = changed.calendarHome.zmanim.opinions;
        const want = `${changed.calendarHome.zmanimList.hourLabel} ${o.gra} => 55:24 · ${o.mga} => 66:29`;
        assert(textOf(byClass(m.container, 'ch-zl-hours')[0]) === want, `${locale}: ${textOf(byClass(m.container, 'ch-zl-hours')[0])} (want ${want})`);
        // The rows' names are worded by the same message, as before
        assert(textOf(byClass(rowsOf(m)[3], 'ch-zl-name')[0]).includes('=>'), `${locale}: the rows follow it too`);
      } finally {
        m.unmount();
      }
    }
  });

  await check('the sheet draws no icon of its own: the arrows are the kit\'s icon library\'s chevrons (lucide) flipped in RTL, the spinner is its Loader with the kit\'s .ch-spin', async () => {
    const { m } = await openSheet('en', (day) => ok(harish(day)));
    try {
      const arrows = byClass(m.container, 'ch-icon-btn').map((b) => elements(b).filter((e) => e.localName === 'svg')[0].className.split(' '));
      assert(arrows[0].includes('lucide-chevron-left') && arrows[1].includes('lucide-chevron-right') && arrows.every((c) => c.includes('ch-flip')), `arrows ${show(arrows)}`);
    } finally {
      m.unmount();
    }
    const loading = await openSheet('en', () => new Promise<ZmanimListOutcome>(() => undefined));
    try {
      const status = elements(loading.m.container).filter((e) => e.getAttribute('role') === 'status')[0];
      const spinner = elements(status).filter((e) => e.localName === 'svg')[0];
      assert(spinner && spinner.className.split(' ').includes('ch-spin') && spinner.className.includes('lucide') && spinner.getAttribute('aria-hidden') === 'true', `spinner ${spinner ? spinner.className : 'none'}`);
    } finally {
      loading.m.unmount();
    }
  });

  // ================= The arrows =================

  await check('the arrows: the sheet opens on the home\'s today; Next asks for the next day, Previous for the one before, the date and the title follow ("Zmanim" on another day, "Today\'s zmanim" on today), the places stay on the sheet, and each day shows its own rows', async () => {
    const { m, calls } = await openSheet('en', (day) => ok(harish(day, { rows: [row(day, 'NETZ', day === TODAY ? '05:54' : '05:55')] })));
    try {
      const next = byLabel(m.container, 'Next day');
      const previous = byLabel(m.container, 'Previous day');
      m.click(next);
      await settle();
      assert(show(calls.map((c) => c[1])) === show([TODAY, '2026-10-29']), `calls ${show(calls)}`);
      assert(dateLine(m).startsWith('Thursday, 29 October') && titleOf(m) === 'Zmanim' && timeOfRow(m, 'NETZ') === '05:55', `${dateLine(m)} | ${titleOf(m)} | ${timeOfRow(m, 'NETZ')}`);
      assert(textOf(byClass(m.container, 'ch-zl-place')[0]) === 'חריש · Sephardi', 'the place stays');
      m.click(previous);
      await settle();
      assert(calls[calls.length - 1][1] === TODAY && titleOf(m) === 'Today’s zmanim' && timeOfRow(m, 'NETZ') === '05:54', `back on today: ${show(calls)} ${titleOf(m)}`);
      m.click(previous);
      await settle();
      assert(calls[calls.length - 1][1] === '2026-10-27' && dateLine(m).startsWith('Tuesday, 27 October') && titleOf(m) === 'Zmanim', `yesterday: ${dateLine(m)}`);
      // The month and year boundaries: the day arithmetic is the calendar's
      const edge = await openSheet('en', (day) => ok(harish(day)), '2026-12-31');
      try {
        edge.m.click(byLabel(edge.m.container, 'Next day'));
        await settle();
        assert(edge.calls[1][1] === '2027-01-01', `across the year ${show(edge.calls)}`);
      } finally {
        edge.m.unmount();
      }
    } finally {
      m.unmount();
    }
  });

  await check('a tap shows the new date at once and a loading state until the day arrives (a status with the hidden "Loading zmanim…", no rows, no stale day\'s times under the new date), and the arrows still work meanwhile', async () => {
    const held: Array<(o: ZmanimListOutcome) => void> = [];
    const { m, calls } = await openSheet('en', (day) => (day === TODAY ? ok(harish(day)) : new Promise<ZmanimListOutcome>((resolve) => held.push(resolve))));
    try {
      m.click(byLabel(m.container, 'Next day'));
      await settle();
      assert(dateLine(m).startsWith('Thursday, 29 October'), `the date at once: ${dateLine(m)}`);
      assert(rowsOf(m).length === 0 && byClass(m.container, 'ch-zl-hours').length === 0, 'the old rows are gone');
      const status = elements(m.container).filter((e) => e.getAttribute('role') === 'status');
      assert(status.length === 1 && textOf(status[0]) === 'Loading zmanim…' && byClass(status[0], 'ch-visually-hidden').length === 1, `loading: ${status.map(textOf)}`);
      // Another tap while it loads: the first answer, landing late, is dropped.
      m.click(byLabel(m.container, 'Next day'));
      await settle();
      assert(calls.length === 3 && calls[2][1] === '2026-10-30', `calls ${show(calls)}`);
      held[0](ok(harish('2026-10-29', { rows: [{ key: 'NETZ', opinion: null, at: il('2026-10-29', '05:55') }] })));
      await settle();
      assert(rowsOf(m).length === 0 && dateLine(m).startsWith('Friday, 30 October'), `a late answer for an older day was shown: ${rowKeys(m)} ${dateLine(m)}`);
      held[1](ok(harish('2026-10-30', { rows: [{ key: 'NETZ', opinion: null, at: il('2026-10-30', '05:56') }] })));
      await settle();
      assert(rowsOf(m).length === 1 && timeOfRow(m, 'NETZ') === '05:56', 'the newest day shows');
      // The other order: the newest day's answer lands first, the older one after it, and must not take the sheet's place
      m.click(byLabel(m.container, 'Next day'));
      m.click(byLabel(m.container, 'Next day'));
      await settle();
      assert(calls.length > 4 && calls[4][1] === '2026-11-01' && calls[3][1] === '2026-10-31', `calls ${show(calls)}`);
      held[3](ok(harish('2026-11-01', { rows: [{ key: 'NETZ', opinion: null, at: il('2026-11-01', '05:58') }] })));
      await settle();
      assert(timeOfRow(m, 'NETZ') === '05:58', 'the newest day shows first');
      held[2](ok(harish('2026-10-31', { rows: [{ key: 'NETZ', opinion: null, at: il('2026-10-31', '05:57') }] })));
      await settle();
      assert(rowsOf(m).length === 1 && timeOfRow(m, 'NETZ') === '05:58' && dateLine(m).includes('Sunday, 1 November'), `an older answer landing after the newest took its place: ${rowKeys(m)} ${dateLine(m)}`);
    } finally {
      m.unmount();
    }
  });

  // ================= The states =================

  await check('a failed request says so and offers Retry (en, he, ru): an answer that is not 200, then Retry asks for the same day again and shows it; the date stays', async () => {
    for (const locale of LOCALES) {
      let fail = true;
      const { m, calls } = await openSheet(locale, (day) => (fail ? { kind: 'failed', status: 500 } : ok(harish(day))));
      try {
        const copy = messages[locale].calendarHome;
        const card = byClass(m.container, 'ch-home-card')[0];
        assert(card && textOf(card).includes(flat(copy.zmanimList.failedTitle)) && textOf(card).includes(flat(copy.zmanimList.failedBody)), `${locale}: ${card ? textOf(card) : 'no card'}`);
        assert(rowsOf(m).length === 0, 'rows with a failure');
        const retry = elements(card).filter((e) => e.localName === 'button' && textOf(e) === copy.actions.retry)[0];
        assert(retry, 'no Retry');
        fail = false;
        m.click(retry);
        await settle();
        assert(show(calls.map((c) => c[1])) === show([TODAY, TODAY]) && rowsOf(m).length === 8 && byClass(m.container, 'ch-home-card').length === 0, `after Retry: ${show(calls)} ${rowsOf(m).length}`);
      } finally {
        m.unmount();
      }
    }
  });

  await check('a request that throws is a failure too (logged by the sheet), and a failure on the next day leaves the arrows working: the day before shows again', async () => {
    appLogs.length = 0;
    const { m } = await openSheet('en', (day) => {
      if (day === TODAY) return ok(harish(day));
      throw new Error('the request blew up');
    });
    try {
      m.click(byLabel(m.container, 'Next day'));
      await settle();
      assert(byClass(m.container, 'ch-home-card').length === 1 && dateLine(m).startsWith('Thursday, 29 October'), 'the failure card for the new day');
      assert(appLogs.some((l) => l.startsWith('[zmanim-sheet] the list for 2026-10-29 could not be read')), `logged: ${show(appLogs)}`);
      m.click(byLabel(m.container, 'Previous day'));
      await settle();
      assert(byClass(m.container, 'ch-home-card').length === 0 && rowsOf(m).length === 8, 'today again');
    } finally {
      m.unmount();
    }
  });

  await check('no saved place: the sheet names the zone and the set, shows the editor\'s own note ("No location is saved…") with the way to Settings, still lists the rows; a saved place shows no note; no place at all shows the other note, no rows', async () => {
    const zoneOnly = await openSheet('en', (day) => ok(harish(day, { place: { source: 'zone' } })));
    try {
      assert(textOf(byClass(zoneOnly.m.container, 'ch-zl-place')[0]) === `${zoneLabel(TZ, 'en')} · Sephardi` && zoneLabel(TZ, 'en') !== TZ, textOf(byClass(zoneOnly.m.container, 'ch-zl-place')[0]));
      const note = byClass(zoneOnly.m.container, 'ch-notice')[0];
      assert(note && textOf(note).startsWith(messages.en.calendarHome.editor.zmanZoneOnly) && textOf(note).includes('Open Settings'), `note ${note ? textOf(note) : 'none'}`);
      assert(rowsOf(zoneOnly.m).length === 8, 'the rows still show');
      const link = elements(note).filter((e) => e.localName === 'button')[0];
      zoneOnly.m.click(link);
      assert(zoneOnly.m.settings.length === 1, 'Open Settings did not call onOpenSettings');
    } finally {
      zoneOnly.m.unmount();
    }
    const saved = await openSheet('en', (day) => ok(harish(day)));
    try {
      assert(byClass(saved.m.container, 'ch-notice').length === 0, 'a note for a saved place');
    } finally {
      saved.m.unmount();
    }
    for (const locale of LOCALES) {
      const none = await openSheet(locale, (day) => ok(harish(day, { place: null, rows: [], hours: [] })));
      try {
        const note = byClass(none.m.container, 'ch-notice')[0];
        assert(note && textOf(note).startsWith(messages[locale].calendarHome.editor.zmanNoPlace), `${locale}: ${note ? textOf(note) : 'none'}`);
        assert(rowsOf(none.m).length === 0 && byClass(none.m.container, 'ch-zl-hours').length === 0 && byClass(none.m.container, 'ch-zl-place').length === 0, 'rows or hours without a place');
      } finally {
        none.m.unmount();
      }
    }
  });

  await check('the sheet closes like every sheet of the kit: the Close button and Escape call onClose; a list is a plain list (no button in a row creates anything)', async () => {
    const { m } = await openSheet('en', (day) => ok(harish(day)));
    try {
      assert(rowsOf(m).every((r) => elements(r).every((e) => e.localName !== 'button' && e.localName !== 'a')), 'a control inside a row');
      m.click(elements(m.container).filter((e) => e.localName === 'button' && textOf(e) === 'Close')[0]);
      const closes = () => m.closed.length;
      assert(closes() === 1, 'Close');
      const dialog = elements(m.container).filter((e) => e.getAttribute('role') === 'dialog')[0];
      m.key(dialog, 'Escape');
      assert(closes() === 2, 'Escape');
    } finally {
      m.unmount();
    }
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
    const keys = ['title', 'titleOther', 'previousDay', 'nextDay', 'shabbatEnds', 'yomTovEnds', 'shabbatYomTovEnds', 'candlesNotBefore', 'noTime', 'hourLabel', 'loading', 'failedTitle', 'failedBody'];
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
    const rule = (sel: string) => cssBlocks(PLAIN_SHEET_CSS).filter(([prelude]) => prelude.split(',').map((x) => x.trim()).includes(sel)).map(([, body]) => body).join(';');
    assert(/color:\s*var\(--ch-accent\)/.test(rule('.ch-zl-fast')) && /display:\s*block/.test(rule('.ch-zl-fast')), `the fast's line: ${rule('.ch-zl-fast')}`);
  });

  await check('the rows are one plain component, shared with the public city pages: components/app-ui/ZmanimRows.tsx has no "use client", no hook and no next-intl import, the sheet draws its rows only through it, the CSS lives in src/lib/calendar-view/zmanim-sheet-css.ts (the sheet re-exports the same string), and rendered on a server with createTranslator over calendarHome it gives the markup the sheet shows (a window row, a dash, the hour line) in en, he and ru', async () => {
    const plain = fs.readFileSync(path.join(ROOT, 'components/app-ui/ZmanimRows.tsx'), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    assert(!/['"]use client['"]/.test(plain) && !/\buse[A-Z]\w*\(/.test(plain) && !/from 'next-intl'/.test(plain), 'ZmanimRows is not a plain component');
    const sheet = fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/dashboard/ZmanimSheet.tsx'), 'utf8');
    assert(/<ZmanimRows list=\{current\.list\} locale=\{locale\} t=\{t\} \/>/.test(sheet), 'the sheet does not draw ZmanimRows');
    assert(!/ch-zl-rows|ch-zl-row\b|ch-zl-hours|zmanName\(/.test(sheet) && !/`\n\.ch-zl-/.test(sheet), 'the sheet still draws rows or holds CSS of its own');
    assert(ZMANIM_SHEET_CSS === PLAIN_SHEET_CSS && PLAIN_SHEET_CSS.includes('.ch-zl-row {'), 'the sheet re-exports another string');
    const friday = '2026-10-30';
    const list = harish(friday, { rows: [row(friday, 'ALOT', null), row(friday, 'SOF_SHMA_GRA', '08:37', 'gra'), row(friday, 'CANDLE_LIGHTING', '16:33'), row(friday, 'SHKIA', '16:53')] });
    for (const locale of LOCALES) {
      const t = createTranslator({ locale, messages: messages[locale], namespace: 'calendarHome' }) as unknown as ZmanWordsT;
      const server = renderToString(createElement(ZmanimRows, { list, locale, t })).replace(/<!-- -->/g, '');
      const { m } = await openSheet(locale, () => ok(list), friday);
      try {
        const rows = byClass(m.container, 'ch-zl-rows')[0];
        const hours = byClass(m.container, 'ch-zl-hours')[0];
        const mounted = markupOfNode(rows) + markupOfNode(hours);
        assert(server === mounted, `${locale}: the server's rows differ from the sheet's:\n${server}\n${mounted}`);
        assert(/data-zman="CANDLE_LIGHTING"/.test(server) && /is-none/.test(server) && /ch-zl-hours/.test(server), `${locale}: the probe lacks a window row, a dash or the hour line`);
      } finally {
        m.unmount();
      }
    }
  });

  await check('the sheet\'s CSS: nothing under 11 px, every size in px, logical properties only, no hover, no colour literal; every colour is a theme token that exists, and its text pairs are ones the design smoke holds to 4.5:1', () => {
    const problems = lintCss(ZMANIM_SHEET_CSS);
    assert(problems.length === 0, problems.join('; '));
    const defined = new Set(cssBlocks(APP_THEME_CSS).flatMap(([, body]) => customProps(body).map(([name]) => name)).concat(cssBlocks(APP_SCREEN_CSS).flatMap(([, body]) => customProps(body).map(([name]) => name))));
    const used = [...new Set([...ZMANIM_SHEET_CSS.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]))];
    assert(used.length >= 4, `tokens used: ${show(used)}`);
    for (const token of used) assert(defined.has(token), `${token} is not a theme token`);
    // Text colours the sheet uses sit on the sheet (--ch-section) or, in the note, on the surface
    const pairs: Array<[string, string]> = [['--ch-text', '--ch-section'], ['--ch-muted', '--ch-section'], ['--ch-accent', '--ch-section']];
    for (const [fg, bg] of pairs) assert(TEXT_PAIRS.some(([a, b]) => a === fg && b === bg), `${fg} on ${bg} is not a held pair`);
    const colours = [...ZMANIM_SHEET_CSS.matchAll(/(?:^|[;{\s])color:\s*(var\(--[\w-]+\))/g)].map((m) => m[1]);
    assert(colours.every((c) => ['var(--ch-muted)', 'var(--ch-accent)'].includes(c)), `colours ${show(colours)}`);
    assert(/\.ch-zl-note \.ch-notice \{\s*background: var\(--ch-surface\)/.test(ZMANIM_SHEET_CSS), 'the note sits on the surface, not on its own colour');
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
    assert(appLogs.every((l) => /^\[zmanim-(list|sheet)\]/.test(l)), `logs ${show(appLogs)}`);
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
