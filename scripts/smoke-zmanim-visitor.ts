// Smoke test for the zmanim screen of someone without an account (app/[locale]/(app)/dashboard/ZmanimVisitor.tsx and its city sheet,
// ZmanPlaceSheet.tsx; spec docs/superpowers/specs/2026-12-26-zmanim-visitor-design.md): the real page in real React over
// scripts/lib/fake-dom.ts, with the real drawing (scripts/lib/zman-stage.ts), the real messages, and a fetch that answers
// GET /api/zmanim/city with the days the server counts (cityDayRange). When it is shown at all, and in which language, is
// smoke-miniapp-gate.ts's and smoke-home-link.ts's; the screen itself smoke-zmanim-sheet.ts's; the route smoke-zmanim-city-days.ts's.
//
//  - V1 the guess: the city of the device's zone in its default custom, on the circle, in the three languages, from the city's own
//    day; the request names no custom and carries nothing of the person; nothing is kept.
//  - V2 the city kept on the device, with its custom; one that is not listed any more is a guess again.
//  - V3 no guess: the card with the city sheet open over it and no request; a custom before a city is kept with the city picked.
//  - V4 a city: asked for round the day on the screen, kept on the device, marked the next time the sheet opens.
//  - V5 a custom: at once, with the sheet left open; it goes along to the next city.
//  - V6 near me: picked within 30 km, named as a button to 100 km, every other answer in its words (a refusal in Telegram its own),
//    nothing once the sheet is closed, and the position nowhere.
//  - V7 the search: the name in any of the three languages, however it is typed; nothing by that name; its X.
//  - V8 the search on a phone: alone over its results, in what the keyboard leaves of the window.
//  - V9 Telegram's Back: only while the city sheet or the date sheet is open, and it closes that.
//  - V10 Join and the brand, in Telegram and in a browser.
//  - V11 the sky: the city's own, the device's stored one never read; the next day's after midnight.
//  - V12 a 429 and a request that never arrives: said, with Retry; another city picked there is asked for.
//  - V13 the words, the names' table, the CSS, and that nothing of the server or of a whole catalogue is in the page's chunk.
//  - V14 no console line names a city, a custom, a day or a position, and React warned of nothing.
//
// No network, no DB. Run with the fake env (never the real one), from the repo root, as ci-smokes.sh does.

import { compute } from './lib/zman-world'; // first: it lets @hebcal/core load
import fs from 'node:fs';
import path from 'node:path';
import React, { createElement, type ComponentProps } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import ZmanimVisitor from '../app/[locale]/(app)/dashboard/ZmanimVisitor';
import { APP_SCREEN_CSS } from '../components/app-ui/screen';
import { SKY_CSS } from '../components/app-ui/sky-css';
import { APP_THEME_CSS } from '../components/app-ui/theme';
import { ZMAN_PLACE_KEY } from '../src/lib/calendar-view/home-storage';
import { addDaysToKey } from '../src/lib/calendar-view/store';
import { ZMAN_PLACE_CSS, ZMAN_VISITOR_CSS } from '../src/lib/calendar-view/zman-visitor-css';
import { SKY_STORAGE_KEY } from '../src/lib/sky/sky-times';
import { CITIES, cityBySlug } from '../src/site/cities';
import { cityDayRange } from '../src/site/zmanim/city-days';
import { searchCities } from '../src/site/zmanim/city-search';
import { cityNamesSource } from './build-city-names';
import { lintCss } from './lib/css-lint';
import { cssBlocks, customProps } from './lib/css-resolve';
import { elements, fakeDocument, FakeElement, fakeTelegram, fakeWindow, installWindow, memoryStorage, mount, type FakeNode } from './lib/fake-dom';
import { openStage } from './lib/zman-stage';

const ROOT = path.resolve(__dirname, '..');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const LOCALES = ['en', 'he', 'ru'] as const;
type Locale = (typeof LOCALES)[number];
const readSource = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const messages = Object.fromEntries(LOCALES.map((l) => [l, JSON.parse(readSource(`messages/${l}.json`))])) as Record<Locale, Row>;
const words = (locale: Locale): Row => messages[locale].calendarHome.zmanim.visitor;
const customs = (locale: Locale): Row => messages[locale].calendarHome.zmanimList.community;

const results: { name: string; ok: boolean; reason?: string }[] = [];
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
const show = (v: unknown): string => JSON.stringify(v);

// ---- Every console line is kept: the app's to be looked at (V14), React's must not be ----

const lines: string[] = [];
const print = console.log.bind(console);
for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
  console[level] = (...args: unknown[]) => {
    lines.push(args.map((a) => (a instanceof Error ? `${a.name} ${a.message}` : typeof a === 'string' ? a : (show(a) ?? String(a)))).join(' '));
  };
}

// ---- The server: the days the route counts, unless a check says otherwise ----

const server = { asked: [] as { url: URL; init: Row }[], status: 200, down: false, held: null as Promise<void> | null };
/** The server answers nothing until what this returns is called. */
function hold(): () => Promise<void> {
  let open = () => undefined as void;
  server.held = new Promise((resolve) => (open = resolve));
  return () => React.act(async () => {
    server.held = null;
    open();
  });
}
globalThis.fetch = (async (input: unknown, init: Row = {}) => {
  const url = new URL(String(input), 'https://zehayom.app');
  server.asked.push({ url, init });
  if (server.held) await server.held;
  if (server.down) throw new TypeError(`Failed to fetch ${url}`);
  if (server.status !== 200) return new Response('{"error":"rate_limited"}', { status: server.status });
  const q = url.searchParams;
  const city = cityBySlug(q.get('city') ?? '');
  assert(url.pathname === '/api/zmanim/city' && city, `asked ${url}`);
  const days = cityDayRange(city, q.get('community') as Parameters<typeof cityDayRange>[1], q.get('from') ?? '', Number(q.get('days')));
  return new Response(JSON.stringify({ days }), { status: 200 });
}) as typeof fetch;
/** The requests since the last look: "<city> <custom or -> <first day>+<days>". */
const asked = (): string[] => server.asked.splice(0).map(({ url: { searchParams: q } }) => `${q.get('city')} ${q.get('community') ?? '-'} ${q.get('from')}+${q.get('days')}`);

// ---- The device ----

/** The device's own zone while `run` runs: what Intl answers when it is asked for none. */
async function inZone(zone: string, run: () => Promise<void>): Promise<void> {
  const Real = Intl.DateTimeFormat;
  Intl.DateTimeFormat = function (locales?: string | string[], options: Intl.DateTimeFormatOptions = {}) {
    return new Real(locales, options.timeZone === undefined ? { ...options, timeZone: zone } : options);
  } as unknown as typeof Intl.DateTimeFormat;
  try {
    await run();
  } finally {
    Intl.DateTimeFormat = Real;
  }
}
const setNavigator = (value: Row) => Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
/** The answer the device gives to the next question for its position. */
const position = (latitude: number, longitude: number) => ({ geolocation: { getCurrentPosition: (ok: (p: Row) => void) => ok({ coords: { latitude, longitude } }) } });
const refusal = (code: number) => ({ geolocation: { getCurrentPosition: (_ok: unknown, no: (e: Row) => void) => no({ code }) } });

installWindow();
// eslint-disable-next-line @typescript-eslint/no-require-imports
require('react-dom/client'); // reads the real navigator once, before the stand-ins
fakeDocument.visibilityState = 'visible';
const stage = openStage({ FakeElement, document: fakeDocument, window: fakeWindow });
// A browser answers a media query by the window's size
fakeWindow.matchMedia = (media: string) => {
  const one = (query: string) => [...query.matchAll(/\((min|max)-(width|height): ([\d.]+)px\)/g)].every(([, end, side, px]) => (end === 'min' ? stage.size[side as 'width'] >= Number(px) : stage.size[side as 'width'] <= Number(px)));
  return { media, matches: /width|height/.test(media) && media.split(',').some(one), addEventListener: () => undefined, removeEventListener: () => undefined };
};

const TELEGRAM = 'https://t.me/test_bot?start=dashboard';
const IN_TELEGRAM = 'https://t.me/test_bot?startapp=zmanim';
/** 14:00 in Israel on Wednesday 28 October 2026 (UTC+2 since the 25th), 08:00 in New York, 23:00 in Sydney. */
const NOON = Date.UTC(2026, 9, 28, 12, 0, 0);
const TODAY = '2026-10-28';

const byClass = (node: FakeNode, cls: string): FakeElement[] => elements(node).filter((e) => e.className.split(' ').includes(cls));
const textOf = (node: FakeNode): string => node.textContent.replace(/\s+/g, ' ').trim();
const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();

function fakeClock(at: number) {
  const timers = new Map<number, { at: number; run: () => void }>();
  let id = 0;
  const clock = {
    at,
    now: () => clock.at,
    setTimer: (run: () => void, ms: number) => {
      const n = ++id;
      timers.set(n, { at: clock.at + ms, run });
      return () => void timers.delete(n);
    },
    isHidden: () => false,
    onVisibilityChange: () => () => undefined,
    /** The clock jumps, and what was due runs once there. */
    pass: async (ms: number) => {
      clock.at += ms;
      const due = [...timers].filter(([, t]) => t.at <= clock.at);
      await React.act(async () => {
        for (const [n, t] of due) if (timers.delete(n)) t.run();
      });
    },
  };
  return clock;
}

interface OpenOptions {
  /** What the device kept. */
  kept?: Record<string, string>;
  /** In Telegram: the Bot API's version; 'no-sdk' without its script. */
  telegram?: string;
  at?: number;
  /** Before the page is drawn: another storage, a keyboard. */
  before?: () => void;
}

async function open(locale: Locale, o: OpenOptions = {}) {
  const storage = new Map(Object.entries(o.kept ?? {}));
  fakeWindow.localStorage = memoryStorage(storage);
  fakeWindow.visualViewport = undefined;
  const calls: string[] = [];
  const tg = o.telegram && o.telegram !== 'no-sdk' ? fakeTelegram(calls, o.telegram) : null;
  fakeWindow.Telegram = tg ? { WebApp: tg } : undefined;
  o.before?.();
  server.asked.length = 0;
  const clock = fakeClock(o.at ?? NOON);
  const provider = { locale, messages: messages[locale], timeZone: 'Asia/Jerusalem' } as ComponentProps<typeof NextIntlClientProvider>;
  const page = () => createElement(NextIntlClientProvider, provider, createElement(ZmanimVisitor, { locale, links: { telegram: TELEGRAM, whatsapp: 'https://wa.me/1', zmanim: IN_TELEGRAM }, inTelegram: o.telegram !== undefined, clock }));
  const m = mount(page());
  const calm = async () => {
    for (let i = 0; i < 4; i++) {
      await React.act(async () => {
        for (let n = 0; n < 6; n++) await new Promise((resolve) => setImmediate(resolve));
      });
      await stage.frames();
    }
  };
  await calm();
  const all = (cls: string) => byClass(m.container, cls);
  const one = (cls: string): FakeElement => {
    const found = all(cls);
    assert(found.length === 1, `${found.length} elements .${cls}`);
    return found[0];
  };
  const press = async (el: FakeElement | undefined) => {
    assert(el, 'nothing to press');
    const event = await stage.click(el);
    await calm();
    return event;
  };
  const named = (name: string): FakeElement => {
    const found = elements(m.container).filter((e) => (e.localName === 'button' || e.localName === 'a') && (e.getAttribute('aria-label') === name || textOf(e) === flat(name)));
    assert(found.length === 1, `${found.length} called ${show(name)}`);
    return found[0];
  };
  return {
    m, page, storage, clock, calls, tg, calm, all, one, press, named,
    kept: () => storage.get(ZMAN_PLACE_KEY) ?? null,
    place: () => textOf(one('zl-place')),
    /** The day over the rows. */
    date: () => one('zl-date').getAttribute('aria-label') ?? '',
    isCircle: () => all('zl-arrow')[1]?.getAttribute('aria-disabled') === 'true',
    arrow: (way: 'back' | 'open') => all('zl-arrow')[way === 'open' ? 1 : 0],
    /** The city sheet, opened from the place's line. */
    openSheet: () => press(one('zl-place-pick')),
    sheet: () => all('ch-zp')[0],
    rows: () => all('ch-zp-row').map((r) => textOf(byClass(r, 'ch-zp-name')[0])),
    city: (name: string) => press(all('ch-zp-row').find((r) => textOf(byClass(r, 'ch-zp-name')[0]) === name)),
    custom: (name: string) => press(all('ch-segment').find((r) => textOf(r) === name)),
    /** The custom that is marked. */
    marked: () => all('ch-segment').filter((e) => e.getAttribute('aria-checked') === 'true').map(textOf).join(),
    type: async (text: string) => {
      m.input(one('ch-zp-input'), text);
      await calm();
    },
    root: () => one('ch-screen'),
    /** Another day, by the date sheet. */
    goTo: async (day: string) => {
      await press(one('zl-date'));
      const cell = () => elements(m.container).find((e) => e.getAttribute('data-day') === day);
      for (let i = 0; i < 4 && !cell(); i++) await press(all('ch-picker-nav')[1]);
      await press(cell());
    },
    close: () => {
      m.unmount();
      fakeWindow.Telegram = undefined;
    },
  };
}
type Page = Awaited<ReturnType<typeof open>>;
async function visit(locale: Locale, o: OpenOptions, run: (p: Page) => Promise<void>): Promise<void> {
  const p = await open(locale, o);
  try {
    await run(p);
  } finally {
    p.close();
  }
}
const isBackShown = (p: Page) => p.calls.filter((c) => /^BackButton\.(show|hide)/.test(c)).at(-1) === 'BackButton.show()';
/** Since the last look this was asked for first, and then only more days on a side of the same city and custom. */
function assertAsked(want: string, what: string): void {
  const got = asked();
  const by = want.slice(0, want.lastIndexOf(' ') + 1);
  assert(got[0] === want && got.length <= 2 && got.every((g) => g.startsWith(by)), `${what}: asked ${show(got)}, not ${want}`);
}
/** The first request of a page that opens on `day`: 14 days from 4 before it. */
const first = (day: string) => `${addDaysToKey(day, -4)}+14`;

async function main() {
  assert(typeof compute === 'object', 'the calculator did not load');

  await check('V1 the guess: the listed city of the device\'s zone in its default custom, straight on the circle, named in each language, from the city\'s own day (Sydney is a day on at 23:30 UTC); one request that names no custom and carries no init data and no cookie; nothing kept on the device', async () => {
    const cases: [string, string, string, number, string][] = [
      ['Asia/Jerusalem', 'jerusalem', 'sephardi', NOON, TODAY],
      ['America/New_York', 'new-york', 'ashkenazi', NOON, TODAY],
      ['Australia/Sydney', 'sydney', 'ashkenazi', Date.UTC(2026, 9, 28, 23, 30), '2026-10-29'],
    ];
    for (const [zone, slug, community, at, day] of cases) {
      await inZone(zone, async () => {
        for (const locale of LOCALES) {
          await visit(locale, { at, telegram: locale === 'he' ? '8.0' : undefined }, async (p) => {
            assert(p.isCircle() && p.place() === flat(`${messages[locale].cities[slug]} · ${customs(locale)[community]}`), `${zone} ${locale}: ${p.place()}`);
            assert(!p.sheet() && p.kept() === null && p.storage.size === 0, `${zone}: kept ${show([...p.storage])}`);
            const { init } = server.asked[0];
            assertAsked(`${slug} - ${first(day)}`, `${zone}: the requests`);
            assert(init.credentials === 'omit' && !init.headers, `the request: ${show(init)}`);
          });
        }
      });
    }
  });

  await check('V2 the city kept on the device wins over the guess, with its custom or with none; one that is not listed, or a value of another form, is a guess again and is left as it is', async () => {
    await inZone('Asia/Jerusalem', async () => {
      for (const [value, want, place] of [
        ['haifa chabad', 'haifa chabad', 'Haifa · Chabad'],
        ['moscow', 'moscow -', 'Moscow · Ashkenazi'],
        ['atlantis sephardi', 'jerusalem -', 'Jerusalem · Sephardi'],
        ['<b>', 'jerusalem -', 'Jerusalem · Sephardi'],
      ]) {
        await visit('en', { kept: { [ZMAN_PLACE_KEY]: value } }, async (p) => {
          assert(p.place() === place && p.kept() === value, `${value}: ${p.place()}, kept ${p.kept()}`);
          assertAsked(`${want} ${first(TODAY)}`, `${value}: the requests`);
        });
      }
    });
  });

  await check('V3 no guess (a zone no listed city is in, a device with none): a card that asks for a city with the city sheet already open over it, no custom marked and no request; closed, the card\'s button opens it again; a custom picked first is kept only with the city, which then opens on the circle', async () => {
    for (const zone of ['Asia/Kabul', 'Asia/Tehran']) {
      await inZone(zone, async () => {
        for (const locale of LOCALES) {
          await visit(locale, { telegram: locale === 'ru' ? '8.0' : undefined }, async (p) => {
            const w = words(locale);
            assert(p.sheet() && p.all('zl').length === 0 && asked().length === 0 && p.marked() === '', `${locale}: the sheet ${Boolean(p.sheet())}, marked ${p.marked()}`);
            assert(textOf(p.one('ch-home-card-title')) === flat(w.pickTitle) && textOf(p.one('ch-home-card-body')) === flat(w.pickBody), `${locale}: the card`);
            assert(p.all('ch-zv-brand').length === (locale === 'ru' ? 0 : 1), 'the brand over the card');
            await p.press(p.one('ch-sheet-close'));
            assert(!p.sheet(), 'it does not close');
            await p.press(p.named(w.pickButton));
            assert(p.sheet(), 'the button opens nothing');
            await p.custom(customs(locale).chabad);
            assert(p.marked() === customs(locale).chabad && p.kept() === null && asked().length === 0 && p.sheet(), `${locale}: a custom alone: kept ${p.kept()}`);
            await p.city(messages[locale].cities.moscow);
            assert(!p.sheet() && p.isCircle() && p.kept() === 'moscow chabad', `${locale}: kept ${p.kept()}`);
            assertAsked(`moscow chabad ${first(TODAY)}`, locale);
          });
        }
      });
    }
  });

  await check('V4 a city picked: the sheet closes, the days are asked for round the day on the screen (one gone to by the date sheet too), the level stays, the choice is kept on the device, and the next time the sheet opens it is the one row marked, with a check', async () => {
    await inZone('Asia/Jerusalem', async () => visit('en', {}, async (p) => {
      assert(p.date().includes('28 October'), `opened on ${p.date()}`);
      await p.press(p.one('zl-date'));
      await p.press(elements(p.m.container).find((e) => e.getAttribute('role') === 'gridcell' && textOf(e).startsWith('30')));
      assert(p.date().includes('30 October'), `gone to ${p.date()}`);
      await p.press(p.arrow('back')); // the wheel
      asked();
      await p.openSheet();
      const chosen = () => p.all('ch-zp-row').filter((r) => r.hasAttribute('aria-current'));
      assert(chosen().length === 1 && textOf(chosen()[0]) === 'Jerusalem' && chosen()[0].getAttribute('aria-current') === 'true' && elements(chosen()[0]).some((e) => /lucide-check/.test(e.className)), 'the guess is not marked');
      assert(p.rows().length === CITIES.length && textOf(byClass(p.sheet(), 'ch-section-label')[0]) === 'Israel', `${p.rows().length} cities`);
      await p.city('Moscow');
      assert(!p.sheet() && p.place() === 'Moscow · Ashkenazi' && p.kept() === 'moscow', `${p.place()}, kept ${p.kept()}`);
      assert(p.date().includes('30 October') && !p.isCircle() && p.arrow('back').getAttribute('aria-disabled') !== 'true', `then ${p.date()}`);
      assertAsked(`moscow - ${first('2026-10-30')}`, 'the requests');
      await p.openSheet();
      assert(chosen().length === 1 && textOf(chosen()[0]) === 'Moscow', 'the choice is not marked');
    }));
  });

  await check('V5 a custom: applied at once with the sheet left open and marked; the default is marked by what the server answered; what was picked is kept with the city and goes along to the next one', async () => {
    await inZone('Asia/Jerusalem', async () => {
      for (const locale of LOCALES) {
        await visit(locale, {}, async (p) => {
          const c = customs(locale);
          await p.openSheet();
          const group = elements(p.sheet()).find((e) => e.getAttribute('role') === 'radiogroup');
          assert(group?.getAttribute('aria-label') === words(locale).custom && p.all('ch-segment').map(textOf).join() === [c.sephardi, c.ashkenazi, c.chabad].join(), `${locale}: the three customs`);
          assert(p.marked() === c.sephardi, `${locale}: marked ${p.marked()}`);
          asked();
          await p.custom(c.ashkenazi);
          assert(p.sheet() && p.marked() === c.ashkenazi && p.place() === flat(`${messages[locale].cities.jerusalem} · ${c.ashkenazi}`) && p.kept() === 'jerusalem ashkenazi', `${locale}: ${p.place()}, kept ${p.kept()}`);
          assertAsked(`jerusalem ashkenazi ${first(TODAY)}`, 'the request');
          await p.city(messages[locale].cities.haifa);
          assert(p.kept() === 'haifa ashkenazi' && p.place().endsWith(c.ashkenazi), `${locale}: the next city, kept ${p.kept()}`);
          // A custom draws the screen again under the open sheet, so the button that opened the sheet is gone when it closes
          await p.openSheet();
          await p.custom(c.chabad);
          const before = p.one('zl-place-pick');
          await p.press(p.one('ch-sheet-close'));
          assert(!p.sheet() && p.one('zl-place-pick') === before && fakeDocument.activeElement === before, `${locale}: the focus after the sheet`);
        });
      }
    });
  });

  const navigatorWas = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  await check('V6 near me: the line that the position stays on the device; within 30 km the city is picked and the sheet closes; to 100 km it is named as a button that picks it; far away, unavailable and unsupported in the public pages\' words, a refusal in its own words inside Telegram; an answer after the sheet was closed changes nothing; no request carries a position', async () => {
    try {
      await inZone('Asia/Jerusalem', async () => {
        for (const locale of LOCALES) {
          const near = messages[locale].zmanimSite.near;
          for (const telegram of [undefined, '8.0']) {
            await visit(locale, { telegram }, async (p) => {
              await p.openSheet();
              assert(textOf(p.one('ch-zp-privacy')) === flat(words(locale).privacy) && textOf(p.one('ch-zp-near')) === flat(near.button), `${locale}: the button`);
              const answer = async (device: Row) => {
                setNavigator(device);
                await p.press(p.one('ch-zp-near'));
                return textOf(p.one('ch-zp-answer'));
              };
              for (const [what, device, want] of [
                ['refused', refusal(1), telegram ? words(locale).deniedTelegram : near.denied],
                ['unavailable', refusal(2), near.unavailable],
                ['unsupported', {}, near.unsupported],
                ['the middle of the sea', position(34, 25), near.none],
              ] as const) {
                const said = await answer(device);
                assert(said === flat(want) && p.sheet(), `${locale} ${what}: ${said}`);
              }
              // Mitzpe Ramon: Dimona is the nearest, 56 km away
              const said = await answer(position(30.6103, 34.8015));
              assert(said === flat(near.near.replace('{city}', messages[locale].cities.dimona).replace('{km}', '56')) && p.kept() === null, `${locale}: ${said}`);
              await p.press(p.one('ch-zp-city'));
              assert(!p.sheet() && p.kept() === 'dimona', `${locale}: the named city, kept ${p.kept()}`);
              await p.openSheet();
              setNavigator(position(32.79, 35.0));
              await p.press(p.one('ch-zp-near'));
              assert(!p.sheet() && p.kept() === 'haifa', `${locale}: the nearest, kept ${p.kept()}`);
            });
          }
        }
        await visit('en', {}, async (p) => {
          await p.openSheet();
          let found: ((at: Row) => void) | null = null;
          setNavigator({ geolocation: { getCurrentPosition: (ok: (at: Row) => void) => { found = ok; } } });
          await p.press(p.one('ch-zp-near'));
          const button = p.one('ch-zp-near');
          assert(button.hasAttribute('disabled') && button.getAttribute('aria-busy') === 'true' && textOf(button) === messages.en.zmanimSite.near.locating, 'no loading state');
          await p.press(p.one('ch-sheet-close'));
          assert(found, 'it was not asked');
          await React.act(async () => found?.({ coords: { latitude: 55.75, longitude: 37.61 } }));
          await p.calm();
          assert(p.kept() === null && p.place() === 'Jerusalem · Sephardi', `after the sheet was closed: ${p.place()}`);
        });
        // A custom picked while the device still looks for its place goes along with the city it finds
        await visit('en', {}, async (p) => {
          await p.openSheet();
          let found: ((at: Row) => void) | null = null;
          setNavigator({ geolocation: { getCurrentPosition: (ok: (at: Row) => void) => { found = ok; } } });
          await p.press(p.one('ch-zp-near'));
          await p.custom('Chabad');
          await React.act(async () => found?.({ coords: { latitude: 32.79, longitude: 35.0 } }));
          await p.calm();
          assert(p.place() === 'Haifa · Chabad' && p.kept() === 'haifa chabad', `a custom picked meanwhile: ${p.place()}, kept ${p.kept()}`);
        });
      });
      assert(server.asked.every(({ url }) => !/lat|lon|\d\.\d/.test(url.search)), 'a request with a position');
    } finally {
      if (navigatorWas) Object.defineProperty(globalThis, 'navigator', navigatorWas);
    }
  });

  await check('V7 the search: a city by its name in English, Hebrew or Russian on a page in any of them; case, accents, ё and й, apostrophes, Hebrew quotes, hyphens, dots and spaces do not matter; names that begin with it first, a word that does next, and inside a word only when there is nothing else; every city is found by each of its names; no match says so', async () => {
    const order = CITIES.map(({ slug }) => ({ slug }));
    const slugs = (typed: string) => searchCities(order, typed)?.map((c) => c.slug) ?? null;
    for (const [typed, want] of [
      ['ירוש', ['jerusalem']], ['JERUSALEM', ['jerusalem']], ['иерус', ['jerusalem']],
      ['telaviv', ['tel-aviv']], ['тель авив', ['tel-aviv']], ['тель-а', ['tel-aviv']],
      ['york', ['new-york']], ['נובגורוד', ['nizhny-novgorod']], ["ניז'ני", ['nizhny-novgorod']], ['ניז׳ני נ', ['nizhny-novgorod']], ['нижнии', ['nizhny-novgorod']],
      ['Modiin I', ['modiin-illit']], ['São', ['sao-paulo']], ["ma'ale", ['maale-adumim']], ['Ma’ale', ['maale-adumim']], ['washington dc', ['washington-dc']], ['Zichron-Ya', ['zichron-yaakov']],
      ['erusal', ['jerusalem']], ['qqq', []],
    ] as const) {
      assert(show(slugs(typed)) === show(want), `${typed}: ${show(slugs(typed))}`);
    }
    assert(slugs('') === null && slugs(' -"') === null, 'nothing typed is a search');
    // Dimona, Kiryat Shmona and Baltimore only have it inside; Kiryat Motzkin has it at a word's start, after the ones that begin with it
    assert(show(slugs('мо')) === show(['modiin', 'modiin-illit', 'monsey', 'montreal', 'montevideo', 'moscow', 'kiryat-motzkin']), `the order: ${show(slugs('мо'))}`);
    assert(show(slugs('chisinau')) === show(['chisinau']) && show(slugs('sao p')) === show(['sao-paulo']) && show(slugs('opaulo')) === show(['sao-paulo']) && !slugs('sao')?.includes('chisinau'), 'accents');
    for (const { slug } of CITIES) for (const locale of LOCALES) assert(slugs(messages[locale].cities[slug])?.[0] === slug, `${slug} is not found by its name in ${locale}`);
    await inZone('Asia/Jerusalem', async () => {
      for (const locale of LOCALES) {
        await visit(locale, {}, async (p) => {
          const name = (slug: string) => messages[locale].cities[slug];
          await p.openSheet();
          const input = p.one('ch-zp-input');
          assert(input.getAttribute('aria-label') === words(locale).search && input.getAttribute('placeholder') === words(locale).search, `${locale}: the field`);
          for (const typed of ['נתני', 'netan', 'НЕТАН']) {
            await p.type(typed);
            assert(show(p.rows()) === show([name('netanya')]) && textOf(p.one('ch-zp-country')) === messages[locale].countries.IL, `${locale} ${typed}: ${show(p.rows())}`);
          }
          await p.type('צצצ');
          assert(p.rows().length === 0 && textOf(p.one('ch-zp-none')) === flat(words(locale).noMatch) && p.one('ch-zp-none').getAttribute('role') === 'status', `${locale}: no match`);
          await p.press(p.one('ch-zp-cancel'));
          assert(p.rows().length === CITIES.length && input.value === '' && p.all('ch-zp-cancel').length === 0, `${locale}: the X leaves ${p.rows().length} rows`);
          await p.type('netan');
          await p.city(name('netanya'));
          assert(p.kept() === 'netanya' && !p.sheet(), `${locale}: kept ${p.kept()}`);
        });
      }
    });
  });

  await check('V8 the search on a phone: from the first touch the customs and near me are out of its way (CSS), also when the keyboard closes and until the X; with the keyboard open the sheet stands in the part of the window in sight, without its Close, and goes back when it closes; the results begin at the top; a browser with no visual viewport is left alone', async () => {
    const listeners = new Map<string, () => void>();
    const view = { height: 844, offsetTop: 0, scale: 1, addEventListener: (type: string, fn: () => void) => void listeners.set(type, fn), removeEventListener: (type: string) => void listeners.delete(type) };
    const keyboard = (height: number, offsetTop = 0) => React.act(async () => {
      Object.assign(view, { height, offsetTop });
      listeners.get('resize')?.();
    });
    await inZone('Asia/Jerusalem', async () => visit('en', { before: () => Object.assign(fakeWindow, { visualViewport: view, innerHeight: 844 }) }, async (p) => {
      await p.openSheet();
      const box = () => p.one('ch-zp-view');
      assert(box().className === 'ch-zp-view', `at first: ${box().className}`);
      p.m.fire(p.one('ch-zp-input'), 'focusin');
      assert(box().className === 'ch-zp-view is-searching' && p.all('ch-zp-cancel').length === 1, `a touch: ${box().className}`);
      await keyboard(508, 12);
      assert(box().className === 'ch-zp-view is-searching has-keyboard' && box().style['--zp-height'] === '508px' && box().style['--zp-top'] === '12px', `the keyboard: ${box().className} ${show(box().style)}`);
      p.one('ch-zp').scrollTop = 900;
      await p.type('ha');
      assert(p.one('ch-zp').scrollTop === 0, `the results begin at ${p.one('ch-zp').scrollTop}`);
      assert(p.m.key(p.one('ch-zp-input'), 'Enter').defaultPrevented === false && p.rows().includes('Haifa'), 'Enter lost the results');
      await keyboard(790);
      assert(box().className === 'ch-zp-view is-searching', `a browser's own bar is no keyboard: ${box().className}`);
      Object.assign(view, { scale: 1.4 });
      await keyboard(844 / 1.4, 100);
      assert(box().className === 'ch-zp-view is-searching', `a page zoomed in is no keyboard: ${box().className}`);
      Object.assign(view, { scale: 1 });
      await p.press(p.one('ch-zp-cancel'));
      assert(box().className === 'ch-zp-view', `after the X: ${box().className}`);
      await p.press(p.one('ch-sheet-close'));
      assert(listeners.size === 0, 'still listening');
    }));
    delete fakeWindow.innerHeight;
    const css = ZMAN_PLACE_CSS;
    assert(/@media \(max-width: 599px\) \{\s*\.ch-zp-view\.is-searching \.ch-zp-choices \{\s*display: none;/.test(css), 'the choices stay over the results');
    assert(/\.has-keyboard > \.ch-sheet-layer \{\s*inset-block: var\(--zp-top\) auto;\s*block-size: var\(--zp-height\);/.test(css) && /\.has-keyboard \.ch-sheet-close \{\s*display: none;/.test(css), 'the sheet over the keyboard');
    assert(/\.ch-zp-search \{\s*position: sticky;\s*inset-block-start: 0;/.test(css) && /\.ch-zp \{[^}]*overscroll-behavior: contain;/.test(css), 'the search leaves the sheet\'s top, or the page moves with the list');
    assert(/\.ch-zp-input \{[^}]*font-size: 16px;/.test(css) && /\.ch-zp-row \{[^}]*min-block-size: 48px;/.test(css), 'iOS zooms in, or a row is low');
  });

  await check('V9 Telegram\'s Back: not there on the page, at any level; there while the city sheet is open, and it closes that; there while the date sheet is open, and it closes that and leaves the page; nothing closes the page', async () => {
    await inZone('Asia/Jerusalem', async () => visit('he', { telegram: '8.0' }, async (p) => {
      const back = async () => {
        await React.act(async () => [...p.tg?.backHandlers ?? []].forEach((fn: () => void) => fn()));
        await p.calm();
      };
      assert(!isBackShown(p), 'Back on the circle');
      await p.openSheet();
      assert(isBackShown(p), 'no Back over the city sheet');
      await back();
      assert(!p.sheet() && !isBackShown(p) && p.all('zl').length === 1, 'Back over the city sheet');
      await p.press(p.one('zl-date'));
      const picker = () => p.all('ch-picker').length;
      assert(isBackShown(p) && picker() === 1, `no Back over the date sheet (${picker()})`);
      await back();
      assert(picker() === 0 && !isBackShown(p) && p.isCircle(), 'Back over the date sheet');
      await p.press(p.arrow('back'));
      assert(!isBackShown(p) && !p.calls.includes('close()'), 'Back on the wheel');
    }));
  });

  await check('V10 Join, in the corner at every level: in Telegram the bot\'s chat through openTelegramLink (without Telegram\'s script a plain link to it), and no brand; in a browser a plain link to the website\'s home in the page\'s language, and the brand over the drawing, a link to the same page, at every level', async () => {
    await inZone('Asia/Jerusalem', async () => {
      for (const locale of LOCALES) {
        const home = locale === 'en' ? '/' : `/${locale}/`;
        for (const telegram of ['8.0', 'no-sdk', undefined]) {
          await visit(locale, { telegram }, async (p) => {
            for (let level = 2; level >= 0; level--) {
              const join = p.named(words(locale).join);
              assert(join.localName === 'a' && join.parentElement === p.one('zl-head-end') && join.getAttribute('href') === (telegram ? TELEGRAM : home), `${locale} ${telegram}: ${join.getAttribute('href')}`);
              const pressed = await stage.click(join);
              const opened = p.calls.splice(0).filter((c) => c.startsWith('openTelegramLink'));
              assert(pressed.defaultPrevented === (telegram === '8.0') && show(opened) === show(telegram === '8.0' ? [`openTelegramLink(${TELEGRAM})`] : []), `${locale} ${telegram}: ${show(opened)}`);
              const brands = p.all('ch-zv-brand');
              assert(brands.length === (telegram ? 0 : 1) && brands.every((b) => b.getAttribute('href') === home && textOf(b) === messages[locale].common.appName && b.parentElement === p.one('ch-zs-top')), `${locale} ${telegram}: ${brands.length} brands`);
              if (level > 0) await p.press(p.arrow('back'));
            }
          });
        }
      }
    });
    assert(/\.ch-zv-join \{[^}]*block-size: 36px;/.test(ZMAN_VISITOR_CSS) && /\.ch-zv-join::after \{[^}]*inset-block: -8px 0;/.test(ZMAN_VISITOR_CSS), 'Join is 36 px tall and answers in 44');
  });

  await check('V10b a person who has an account in Telegram finds the way to it where a wrong city brings them: one line in the city sheet, in a browser only, a plain link to this screen there', async () => {
    await inZone('Asia/Jerusalem', async () => {
      for (const locale of LOCALES) {
        await visit(locale, {}, async (p) => {
          assert(p.all('ch-zp-app').length === 0, `${locale}: on the circle`);
          await p.openSheet();
          const line = p.one('ch-zp-app');
          assert(line.localName === 'a' && line.getAttribute('href') === IN_TELEGRAM && textOf(line) === flat(`${words(locale).hasAccount} ${words(locale).openInTelegram}`), `${locale}: ${textOf(line)} ${line.getAttribute('href')}`);
        });
        await visit(locale, { telegram: '8.0' }, async (p) => {
          await p.openSheet();
          assert(p.all('ch-zp-app').length === 0, `${locale}: inside Telegram`);
        });
      }
    });
  });

  await check('V11 the sky is the city\'s own: day over New York while it is night in Sydney at the same moment, the city picked next turns it, and after midnight it is the next day\'s; the person\'s times another account left on the device are never read or changed', async () => {
    const stored = show({ userId: 7, day: TODAY, zone: 'Asia/Jerusalem', times: { dawn: 1, sunrise: 2, midday: 3, sunset: 4, nightfall: 5 } });
    const read: string[] = [];
    const before = () => {
      const storage = fakeWindow.localStorage;
      fakeWindow.localStorage = { ...storage, getItem: (k: string) => (read.push(k), storage.getItem(k)) };
    };
    const realNow = Date.now;
    await inZone('America/New_York', async () => visit('en', { kept: { [SKY_STORAGE_KEY]: stored }, before }, async (p) => {
      // The screen's own clock (AppScreen) is the device's
      Date.now = () => p.clock.at;
      p.m.render(p.page());
      const ink = () => p.root().getAttribute('data-sky-ink');
      assert(ink() === 'day', `New York at 08:00: ${ink()}`);
      await p.openSheet();
      await p.city('Sydney');
      assert(ink() === 'night', `Sydney at 23:00: ${ink()}`);
      await p.clock.pass(8 * 3600_000);
      await p.calm();
      assert(ink() === 'day', `Sydney at 07:00 the next day: ${ink()}`);
      assert(!read.includes(SKY_STORAGE_KEY) && p.storage.get(SKY_STORAGE_KEY) === stored, `read: ${show(read)}`);
    }).finally(() => {
      Date.now = realNow;
    }));
  });

  await check('V11b a city picked while a far day is on the screen: its custom is marked in the city sheet and the sky is its own, though its today is not among the days that came: today alone is asked for once', async () => {
    const realNow = Date.now;
    await inZone('America/New_York', async () => visit('en', {}, async (p) => {
      Date.now = () => p.clock.at;
      await p.goTo('2026-11-25');
      asked();
      await p.openSheet();
      await p.city('Sydney');
      assert(p.date().includes('25 November') && p.place() === 'Sydney · Ashkenazi', `${p.date()}, ${p.place()}`);
      assert(asked().filter((a) => a === 'sydney - 2026-10-28+1').length === 1, 'its today');
      assert(p.root().getAttribute('data-sky-ink') === 'night', `the sky: ${p.root().getAttribute('data-sky-ink')}`);
      await p.openSheet();
      assert(p.marked() === 'Ashkenazi', `marked ${show(p.marked())}`);
    }).finally(() => {
      Date.now = realNow;
    }));
  });

  await check('V11c the day on the screen stays when the days are asked for again: the default custom picked by hand while the person goes on to another day, and "Back to now" pressed while another city is on its way', async () => {
    await inZone('Asia/Jerusalem', async () => {
      await visit('en', {}, async (p) => {
        for (const day of ['2026-11-10', '2026-11-20', '2026-11-10']) await p.goTo(day);
        await p.openSheet();
        const release = hold();
        await p.custom('Sephardi');
        await p.press(p.one('ch-sheet-close'));
        await p.goTo('2026-11-25');
        await release();
        await p.calm();
        assert(p.date().includes('25 November'), `the same city again: ${p.date()}`);
      });
      await visit('en', {}, async (p) => {
        await p.press(p.arrow('back'));
        await p.press(p.arrow('back')); // the list
        await p.goTo('2026-10-31');
        await p.openSheet();
        const release = hold();
        await p.city('Haifa');
        const back = p.one('zl-back');
        assert(!back.hasAttribute('hidden'), 'no way back to now');
        await stage.click(back);
        await stage.frames(4);
        await release();
        await p.calm();
        assert(p.place().startsWith('Haifa') && p.date().includes('28 October') && p.one('zl-back').hasAttribute('hidden'), `back to now: ${p.place()}, ${p.date()}`);
      });
    });
  });

  await check('V12 too many requests (429), a server that failed and a request that never arrives: the screen says the times did not load, with Retry and Join; Retry brings the circle; another city picked meanwhile stays asked for until it comes', async () => {
    await inZone('Asia/Jerusalem', async () => {
      for (const fail of [{ status: 429 }, { status: 500 }, { down: true }]) {
        Object.assign(server, fail);
        try {
          await visit('ru', {}, async (p) => {
            assert(p.all('zl').length === 0 && textOf(p.one('ch-home-card-title')) === flat(messages.ru.calendarHome.zmanimList.failedTitle), `${show(fail)}: ${textOf(p.root()).slice(-200)}`);
            p.named(words('ru').join);
            Object.assign(server, { status: 200, down: false });
            await p.press(p.named(messages.ru.calendarHome.actions.retry));
            assert(p.isCircle() && p.place().startsWith('Иерусалим'), 'Retry');
            Object.assign(server, fail);
            await p.openSheet();
            await p.city('Хайфа');
            assert(p.place().startsWith('Иерусалим') && p.all('is-failed').length === 1 && p.kept() === 'haifa', `another city: ${p.place()}`);
            Object.assign(server, { status: 200, down: false });
            await p.press(p.one('ch-zs-retry'));
            assert(p.place().startsWith('Хайфа') && p.all('is-failed').length === 0, `after Retry: ${p.place()}`);
          });
        } finally {
          Object.assign(server, { status: 200, down: false });
        }
      }
    });
  });

  await check('V13 the words are the spec\'s table (§4) in the three languages, Russian with its no-break spaces; the names\' table is what the messages say (scripts/build-city-names.ts writes it); the CSS: the lint, and only tokens that exist; the page\'s own files import nothing of the server\'s zmanim and no message catalogue', () => {
    const spec = readSource('docs/superpowers/specs/2026-12-26-zmanim-visitor-design.md');
    const table = [...spec.matchAll(/^\| (\w+) \| ([^|]+) \| ([^|]+) \| ([^|]+) \|$/gm)].filter(([, key]) => key !== 'Key');
    assert(table.length === 13, `${table.length} rows in the spec`);
    for (const [, key, he, en, ru] of table) {
      assert(words('he')[key] === he.trim() && words('en')[key] === en.trim() && words('ru')[key].replace(/\u00a0/g, ' ') === ru.trim(), `${key}: ${show([words('he')[key], words('en')[key], words('ru')[key]])}`);
      assert(!/(?<!\S)[вскоуиая] /iu.test(words('ru')[key]), `${key}: a one-letter word can end a line`);
    }
    assert(show(Object.keys(words('en')).sort()) === show(table.map(([, key]) => key).sort()), 'other words than the spec\'s');
    assert(readSource('src/site/city-names.ts') === cityNamesSource(), 'src/site/city-names.ts is not what the messages say: npx tsx scripts/build-city-names.ts');
    const defined = new Set([APP_THEME_CSS, APP_SCREEN_CSS, SKY_CSS, ZMAN_VISITOR_CSS].flatMap((css) => cssBlocks(css)).flatMap(([, body]) => customProps(body).map(([name]) => name)));
    for (const css of [ZMAN_VISITOR_CSS, ZMAN_PLACE_CSS]) {
      assert(lintCss(css).length === 0, show(lintCss(css)));
      for (const [, name] of css.matchAll(/var\((--(?:ch|zl)-[\w-]+)/g)) assert(defined.has(name), `${name} is no token`);
    }
    for (const file of ['app/[locale]/(app)/dashboard/ZmanimVisitor.tsx', 'app/[locale]/(app)/dashboard/ZmanPlaceSheet.tsx', 'src/site/zmanim/city-search.ts', 'src/site/zmanim/use-near-me.ts', 'src/site/zmanim/city-groups.ts', 'src/site/city-guess.ts']) {
      assert(!/from '[^']*(?:services\/|messages\/|city-view|city-days)[^']*'/.test(readSource(file)), `${file} imports the server's or a catalogue`);
    }
  });

  await check('V14 in all of that no console line named a city, a custom, a day or a position, and React warned of nothing', () => {
    const secrets = [...CITIES.flatMap(({ slug }) => [slug, ...LOCALES.map((l) => messages[l].cities[slug])]), 'sephardi', 'ashkenazi', 'chabad', '2026-', 'from='].map((s: string) => s.toLowerCase());
    const strange = lines.filter((line) => !/^\[(?:zmanim-list|near-me)\] /.test(line));
    assert(strange.length === 0, `other lines: ${show(strange.slice(0, 3).map((l) => l.slice(0, 300)))}`);
    assert(lines.length > 0, 'the failures were not logged');
    for (const line of lines) assert(!secrets.some((s) => line.toLowerCase().includes(s)) && !/\d\d\.\d/.test(line), `a line that tells: ${line}`);
  });

  let failed = 0;
  for (const r of results) {
    print(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  print(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  print(err);
  process.exit(1);
});
