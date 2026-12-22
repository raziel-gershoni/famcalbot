// Smoke test for the home's sky and sun (spec 2026-12-21-sky-revamp-design.md §5 and §7; plan Task 6): the logo's sun
// (components/app-ui/SunLayer.tsx) on the home's band, the band down to the sheet's horizon, the header and the tab bar
// in the sky's ink, and the region under them a sheet with a 28 px top.
//
// - start-side: the sun rises on the start side, the right in Hebrew and the left in English, and is in the middle
//   halfway through the day (the drawing is anchored by inset-inline-start, its move a transform signed by dir).
// - phases: by night it rests half under the horizon on the start side (its centre on it); after sunset it is at the end
//   side, sinking by SUN_LOOK.night.sink of its reach by nightfall; the logo's drawing (16 rays, long and short, and the
//   disc) day and night, the glow and the rays at SUN_LOOK's strength.
// - one-line: the sun's place never hangs on the header's height (no size rule: the 150 px one hid it in every header
//   with no weather and no zman lines, review 2026-12-22); the room check decides where it is drawn, and the sky stays.
// - reduced-motion: the glide is a transform transition of about a second, none under prefers-reduced-motion.
// - aria: the layer is aria-hidden and takes no taps; the server draws no sun.
// - night-fit: by night (setting and resting) the sun is the logo's whole sun scaled to the room under the header's text
//   on its side (fitNightSun, rects in, scale and box out): for rooms 0 to 80 px, both directions, both phases, what it
//   draws stays 2 px under the lowest text or icon box it meets, at the day sun's size when the room allows, and there is
//   no sun under the floor (SUN_GEOMETRY.floor). This is what keeps the night text at 4.5:1 (smoke-sky measures the text
//   over the plain band).
// - night-measure: the room is read from the layout (rects relative to the band) on mount, on the header's resize, after
//   the fonts load and on a change of phase or side; never while the page is hidden, never on a timer of its own; a night
//   that starts on a hidden page draws no sun (not last night's) until its room is read.
// - night-content: the room is read again when the header's content changes in a box that keeps its size (a text, a
//   class, a line arriving or leaving: a MutationObserver over the header), once per commit, never while hidden, not by day.
// - day-contrast: by day the sun's disc, rays and glow are lighter than every day sky, so the dark ink only gains.
// - ink: on the sky (the band under the header: data-sky-head, and the sky known: data-sky-ink) every colour the header,
//   its round buttons and the tab bar read is the sky's (the --ch-sky-* tokens), and their text holds 4.5:1 at every
//   minute over the round grounds; the buttons are round, the Add button filled.
// - sheet: the band reaches 28 px under the horizon, the region under the header has a 28 px top, and so has the lip
//   that gives every other state the sheet's top; the band reaches under the header only once its height is published.
// - room (owner 2026-12-22, spec §11 D2 option a): the home's header has the whole night sun's room under its last line
//   (SUN_ROOM: the drawing's highest reach over its centre, from SUN_GEOMETRY, and the margin), the least room the fit
//   draws the day sun's size in; it is the wrapper's own bottom padding, at every hour, in every layout with a sun, and
//   taken back in the one-line headers (the same media queries HOME_SHELL_CSS makes them one line by); no other screen
//   and no line of the header moves. The room and the sun follow one rule (review 2026-12-22): in every layout (the
//   viewports of tall and short phones upright and sideways, the narrow four-button header, tablets) the header keeps
//   the room if and only if the sun may be drawn, and there is no sun before the header's height is published.
// React must log no warning. No network, no DB, no Redis.
//
// Run with the fake env (no dotenv):
//   npx tsx scripts/smoke-sun-layer.ts

import fs from 'fs';
import path from 'path';
import { act, createElement, type ComponentProps, type ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { lintCss } from './lib/css-lint';
import { cssBlocks } from './lib/css-resolve';
import { elements, fakeDocument, FakeElement, FakeNode, FakeResizeObserver, FakeText, fakeTelegram, fakeWindow, installWindow, memoryStorage, mount, type Row } from './lib/fake-dom';
import { wallTimeToInstant } from '../src/utils/wall-time';
import { skyAt, SKY_INK, SKY_TOP_INSETS, SUN_LOOK, type SkyTimes } from '../src/lib/sky/sky';
import { SKY_STORAGE_KEY, resetSkyTimesMemory } from '../src/lib/sky/sky-times';
import { SHORT_QUERY, SHORT_UPRIGHT_QUERY, WIDE_QUERY } from '../src/lib/calendar-view/month-layout';

type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];
async function check(name: string, fn: () => void | Promise<void>) {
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

const ROOT = path.resolve(__dirname, '..');
const show = (value: unknown) => JSON.stringify(value);
const MIN = 60_000;
const TLV = 'Asia/Jerusalem';
const at = (wall: string) => wallTimeToInstant(wall, TLV).getTime();

const messages: Record<string, Row> = {
  en: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/en.json'), 'utf8')),
  he: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/he.json'), 'utf8')),
  ru: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/ru.json'), 'utf8')),
};
function inIntl(locale: string, el: ReactElement): ReactElement {
  return createElement(NextIntlClientProvider, { locale, messages: messages[locale], timeZone: TLV } as never, el);
}

// ---- React must not warn ----
const reactWarnings: string[] = [];
for (const level of ['error', 'warn'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    const text = args.map(String).join(' ');
    if (text.startsWith('[telegram-ui]') || text.startsWith('(node:')) return original(...args);
    reactWarnings.push(text.slice(0, 300));
  };
}

// The Tel Aviv day of 2026-12-21 (06:37 sunrise, 11:38 midday, 16:40 sunset, 17:20 nightfall) and June's, as the store keeps them.
const DAY = '2026-12-21';
const TIMES: SkyTimes = {
  dawn: at(`${DAY}T05:19`),
  sunrise: at(`${DAY}T06:37`),
  midday: at(`${DAY}T11:38`),
  sunset: at(`${DAY}T16:40`),
  nightfall: at(`${DAY}T17:20`),
};
const JUNE: SkyTimes = {
  dawn: at('2026-06-21T04:13'),
  sunrise: at('2026-06-21T05:33'),
  midday: at('2026-06-21T12:45'),
  sunset: at('2026-06-21T19:49'),
  nightfall: at('2026-06-21T20:23'),
};
const store = (times: SkyTimes | null = TIMES) => {
  fakeWindow.localStorage = memoryStorage(new Map([[SKY_STORAGE_KEY, JSON.stringify({ userId: 5, day: DAY, zone: TLV, times })]]));
  resetSkyTimesMemory();
};

/** Date.now held at `ms` while `fn` runs (the screen's clock reads it). */
async function atClock<T>(ms: number, fn: () => T | Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => ms;
  try {
    return await fn();
  } finally {
    Date.now = real;
  }
}

/** The rules of `css` (inside @media and @container too), with the at-rule each sits in ('' at the top). */
function rulesOf(css: string, within = ''): { at: string; selectors: string[]; body: string }[] {
  const out: { at: string; selectors: string[]; body: string }[] = [];
  for (const [prelude, body] of cssBlocks(css)) {
    if (prelude.startsWith('@')) out.push(...rulesOf(body, prelude));
    else out.push({ at: within, selectors: prelude.split(',').map((s) => s.trim()), body });
  }
  return out;
}
/** The body of the rule whose selector list holds exactly `selector`, in `css` (at the top, or in the at-rule `within`). */
function rule(css: string, selector: string, within = ''): string {
  const found = rulesOf(css).filter((r) => r.at === within && r.selectors.includes(selector));
  assert(found.length > 0, `no rule ${within ? `${within} ` : ''}${selector}`);
  return found.map((r) => r.body).join('\n');
}
/** A declaration's value in a rule body (the last one), or undefined. */
function decl(body: string, prop: string): string | undefined {
  const all = [...body.matchAll(new RegExp(`(?:^|[;{\\s])${prop.replace(/[-]/g, '\\-')}\\s*:\\s*([^;]+);`, 'g'))];
  return all.at(-1)?.[1].trim();
}

// ---- colour arithmetic (WCAG 2) ----
type Rgb = [number, number, number];
const rgbOf = (hex: string): Rgb => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const rgbaOf = (css: string): { rgb: Rgb; a: number } => {
  const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(css.replace(/\s+/g, ''));
  assert(m, `not an rgba(): ${css}`);
  return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], a: Number(m[4]) };
};
const over = (top: Rgb, a: number, under: Rgb): Rgb => [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)) as Rgb;
const lum = (c: Rgb) => {
  const ch = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
};
const ratio = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** The band's colour at `f` (0 its top, 1 its bottom): its three stops, evenly. */
const bandAt = (stops: readonly string[], f: number): Rgb => {
  const [a, b, c] = stops.map(rgbOf);
  const [from, to, t] = f <= 0.5 ? [a, b, f / 0.5] : [b, c, (f - 0.5) / 0.5];
  return [0, 1, 2].map((i) => from[i] + (to[i] - from[i]) * t) as Rgb;
};

// ---- a browser's layout for the night sun's measure, on the fake DOM ----
type Rect = { left: number; top: number; right: number; bottom: number };
type FakeRecord = { type: 'childList' | 'characterData' | 'attributes'; target: FakeNode; attributeName?: string };
/**
 * A MutationObserver over the fake DOM: what React does to the nodes (a child added or removed, a text's data, an
 * attribute) is queued for each observer whose options and target (with subtree, an ancestor) take it, and delivered
 * by `deliver`, one callback per observer with every record queued since: the microtask checkpoint a browser makes
 * after a commit.
 */
class FakeMutationObserver {
  static all: FakeMutationObserver[] = [];
  watched: { node: FakeNode; options: Row }[] = [];
  queue: FakeRecord[] = [];
  disconnected = false;
  constructor(public callback: (records: FakeRecord[], observer: FakeMutationObserver) => void) {
    FakeMutationObserver.all.push(this);
  }
  observe(node: FakeNode, options: Row = {}) {
    this.watched.push({ node, options });
  }
  disconnect() {
    this.disconnected = true;
    this.watched = [];
    this.queue = [];
  }
  takeRecords() {
    const q = this.queue;
    this.queue = [];
    return q;
  }
  note(record: FakeRecord) {
    for (const { node, options } of this.watched) {
      if (record.type === 'childList' && !options.childList) continue;
      if (record.type === 'characterData' && !options.characterData) continue;
      if (record.type === 'attributes' && !(options.attributes || options.attributeFilter)) continue;
      if (record.type === 'attributes' && options.attributeFilter && !options.attributeFilter.includes(record.attributeName)) continue;
      let inside = record.target === node;
      for (let p = record.target.parentNode; !inside && options.subtree && p; p = p.parentNode) inside = p === node;
      if (inside) {
        this.queue.push(record);
        return;
      }
    }
  }
}
/**
 * Each element's rect from `rectOf` (none: an empty box at the origin), a text's line box its parent's (what
 * Range.getClientRects gives), closest() by class, document.fonts with a ready promise the check resolves, the page's
 * visibility with its listeners, the fake ResizeObserver and the fake MutationObserver (fed by what React does to the
 * nodes). `measures` counts the ranges made: one per measure.
 */
function browserLayout(rectOf: (el: FakeElement) => Rect | null) {
  const proto = FakeElement.prototype as unknown as Row;
  const nodeProto = FakeNode.prototype as unknown as Row;
  const own = (o: object, k: string) => Object.getOwnPropertyDescriptor(o, k) as PropertyDescriptor;
  const saved = {
    rect: proto.getBoundingClientRect,
    closest: proto.closest,
    createRange: fakeDocument.createRange,
    fonts: fakeDocument.fonts,
    visibility: fakeDocument.visibilityState,
    add: fakeDocument.addEventListener,
    remove: fakeDocument.removeEventListener,
    observer: fakeWindow.ResizeObserver,
    mutations: fakeWindow.MutationObserver,
    appendChild: nodeProto.appendChild,
    insertBefore: nodeProto.insertBefore,
    removeChild: nodeProto.removeChild,
    nodeText: own(FakeNode.prototype, 'textContent'),
    textValue: own(FakeText.prototype, 'nodeValue'),
    textText: own(FakeText.prototype, 'textContent'),
    setAttribute: proto.setAttribute,
    removeAttribute: proto.removeAttribute,
  };
  // What React does to the nodes, to every live fake MutationObserver
  const tell = (record: FakeRecord) => {
    for (const o of FakeMutationObserver.all) if (!o.disconnected) o.note(record);
  };
  for (const k of ['appendChild', 'insertBefore', 'removeChild'] as const) {
    const original = saved[k];
    nodeProto[k] = function (this: FakeNode, ...args: unknown[]) {
      const out = original.apply(this, args);
      tell({ type: 'childList', target: this });
      return out;
    };
  }
  Object.defineProperty(FakeNode.prototype, 'textContent', {
    ...saved.nodeText,
    set(this: FakeNode, value: string) {
      saved.nodeText.set!.call(this, value);
      tell({ type: 'childList', target: this });
    },
  });
  for (const [k, d] of [['nodeValue', saved.textValue], ['textContent', saved.textText]] as const) {
    Object.defineProperty(FakeText.prototype, k, {
      ...d,
      set(this: FakeNode, value: string) {
        d.set!.call(this, value);
        tell({ type: 'characterData', target: this });
      },
    });
  }
  proto.setAttribute = function (this: FakeElement, name: string, value: unknown) {
    saved.setAttribute.call(this, name, value);
    tell({ type: 'attributes', target: this, attributeName: name });
  };
  proto.removeAttribute = function (this: FakeElement, name: string) {
    saved.removeAttribute.call(this, name);
    tell({ type: 'attributes', target: this, attributeName: name });
  };
  fakeWindow.MutationObserver = FakeMutationObserver;
  FakeMutationObserver.all = [];
  const box = (r: Rect | null) => {
    const b = r ?? { left: 0, top: 0, right: 0, bottom: 0 };
    return { ...b, x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top };
  };
  proto.getBoundingClientRect = function (this: FakeElement) {
    return box(rectOf(this));
  };
  proto.closest = function (this: FakeElement, selector: string) {
    const cls = /^\.([\w-]+)$/.exec(selector)?.[1];
    if (!cls) throw new Error(`closest(${selector}): the fake layout knows a class only`);
    const up = (e: FakeElement | null): FakeElement | null => (!e || e.className.split(' ').includes(cls) ? e : up(e.parentElement as FakeElement | null));
    return up(this);
  };
  let ranges = 0;
  fakeDocument.createRange = () => {
    ranges++;
    let node: Row | null = null;
    return {
      selectNodeContents: (n: Row) => void (node = n),
      getClientRects: () => {
        const r = node?.parentNode instanceof FakeElement ? rectOf(node.parentNode) : null;
        return r ? [box(r)] : [];
      },
      detach: () => undefined,
    };
  };
  let ready: () => void = () => undefined;
  fakeDocument.fonts = { ready: new Promise<void>((resolve) => (ready = resolve)) };
  const visibility = new Set<() => void>();
  fakeDocument.visibilityState = 'visible';
  fakeDocument.addEventListener = (type: string, fn: () => void) => void (type === 'visibilitychange' && visibility.add(fn));
  fakeDocument.removeEventListener = (type: string, fn: () => void) => void (type === 'visibilitychange' && visibility.delete(fn));
  fakeWindow.ResizeObserver = FakeResizeObserver;
  FakeResizeObserver.all = [];
  return {
    measures: () => ranges,
    listeners: () => visibility.size,
    /** The microtask checkpoint after a commit: each observer's records, in one callback. Returns how many there were. */
    deliver: () => {
      let count = 0;
      act(() => {
        for (const o of FakeMutationObserver.all) {
          const records = o.disconnected ? [] : o.takeRecords();
          count += records.length;
          if (records.length) o.callback(records, o);
        }
      });
      return count;
    },
    /** Every fake MutationObserver made, live or not. */
    mutationObservers: () => FakeMutationObserver.all,
    /** The fonts load: document.fonts.ready resolves (and its callbacks run). */
    fontsLoad: async () => {
      await act(async () => {
        ready();
        await new Promise((r) => setTimeout(r, 0));
      });
    },
    /** The page goes to the background or comes back, with its visibilitychange. */
    hidden: (yes: boolean) => {
      fakeDocument.visibilityState = yes ? 'hidden' : 'visible';
      act(() => {
        for (const fn of [...visibility]) fn();
      });
    },
    restore: () => {
      proto.getBoundingClientRect = saved.rect;
      proto.closest = saved.closest;
      fakeDocument.createRange = saved.createRange;
      fakeDocument.fonts = saved.fonts;
      fakeDocument.visibilityState = saved.visibility;
      fakeDocument.addEventListener = saved.add;
      fakeDocument.removeEventListener = saved.remove;
      fakeWindow.ResizeObserver = saved.observer;
      fakeWindow.MutationObserver = saved.mutations;
      nodeProto.appendChild = saved.appendChild;
      nodeProto.insertBefore = saved.insertBefore;
      nodeProto.removeChild = saved.removeChild;
      Object.defineProperty(FakeNode.prototype, 'textContent', saved.nodeText);
      Object.defineProperty(FakeText.prototype, 'nodeValue', saved.textValue);
      Object.defineProperty(FakeText.prototype, 'textContent', saved.textText);
      proto.setAttribute = saved.setAttribute;
      proto.removeAttribute = saved.removeAttribute;
    },
  };
}

/** The home's band in the fake layout: 390 px wide, the horizon (the header's bottom) at 248, the arc 32 px in, from 109. */
const BAND = { width: 390, horizon: 248, arcTop: 109, arcSide: 32 };
/** The fake layout's rects: the sun's layer and arc, the header (the zone the sun keeps clear of) and its two lines. */
function bandRects(lines: { start: number; end: number }, rtl: boolean) {
  const startX = rtl ? BAND.width - BAND.arcSide : BAND.arcSide;
  const endX = rtl ? BAND.arcSide : BAND.width - BAND.arcSide;
  // A line of text over the start side and an icon over the end side, each `gap` px over the horizon
  const over = (x: number, gap: number): Rect => ({ left: x - 50, right: x + 50, top: BAND.horizon - gap - 17, bottom: BAND.horizon - gap });
  return (el: FakeElement): Rect | null => {
    const cls = el.className.split(' ');
    if (cls.includes('ch-sun-sky')) return { left: 0, top: 0, right: BAND.width, bottom: BAND.horizon };
    if (cls.includes('ch-sun-arc')) return { left: BAND.arcSide, top: BAND.arcTop, right: BAND.width - BAND.arcSide, bottom: BAND.horizon };
    if (el.hasAttribute('data-sun-clear')) return { left: 0, top: 93, right: BAND.width, bottom: BAND.horizon };
    if (cls.includes('z-text')) return over(startX, lines.start);
    if (cls.includes('z-icon')) return over(endX, lines.end);
    return null;
  };
}
/** The header the night sun keeps clear of: a line of text and an icon (what HomeTop marks data-sun-clear). */
const zone = () =>
  createElement('div', { 'data-sun-clear': '' }, createElement('p', { className: 'z-text' }, 'Alot 05:19'), createElement('svg', { className: 'z-icon' }));

async function main() {
  installWindow();
  const sunModule = (await import('../components/app-ui/SunLayer')) as Row;
  const { SUN_CSS, SUN_GEOMETRY } = sunModule as { SUN_CSS: string; SUN_GEOMETRY: Row };
  const { SUN_DISC } = (await import('../src/lib/sky/sky')) as { SUN_DISC: Record<string, string> };
  const { AppScreen } = await import('../components/app-ui/AppScreen');
  const { APP_SCREEN_CSS, TG_SIDE_INSET } = await import('../components/app-ui/screen');
  const { HOME_SHELL_CSS } = await import('../app/[locale]/(app)/dashboard/home-shell');
  const { HOME_TOP_CSS, publishTopHeight } = await import('../app/[locale]/(app)/dashboard/CalendarHome');
  const { TABS_CSS } = await import('../app/[locale]/(app)/dashboard/HomeTabs');
  const { REGION_DECLS } = await import('../app/[locale]/(app)/dashboard/region-css');
  const { AGENDA_REGION_CSS } = await import('../app/[locale]/(app)/dashboard/AgendaRegion');
  const { MONTH_VIEW_CSS } = await import('../app/[locale]/(app)/dashboard/MonthView');

  const Screen = AppScreen as unknown as (props: Omit<ComponentProps<typeof AppScreen>, 'children'>) => ReactElement;
  const byClass = (root: FakeElement, c: string) => elements(root).filter((e) => e.className.split(' ').includes(c));
  const one = (root: FakeElement, c: string) => {
    const found = byClass(root, c);
    assert(found.length === 1, `${found.length} .${c}`);
    return found[0];
  };
  const telegram = () => {
    const calls: string[] = [];
    fakeWindow.Telegram = { WebApp: fakeTelegram(calls, '8.0') };
  };
  /**
   * The home's band with its sun, in `locale` at the clock `ms`: what the sun's elements carry. With `gap`, the band is
   * laid out as a browser would (browserLayout, bandRects): the header's lines `gap` px over the horizon on both sides,
   * which the night sun is measured against.
   */
  async function sunAt(locale: string, ms: number, times: SkyTimes = TIMES, gap?: number) {
    store(times);
    telegram();
    const layout = gap === undefined ? null : browserLayout(bandRects({ start: gap, end: gap }, locale === 'he'));
    const m = await atClock(ms, () => mount(inIntl(locale, createElement(Screen, { className: 'ch-home', sun: true }, layout ? zone() : createElement('p', null, 'x')))));
    try {
      const root = one(m.container, 'ch-screen');
      const band = one(m.container, 'ch-sky-band');
      const layer = one(m.container, 'ch-sun-sky');
      const sun = one(m.container, 'ch-sun');
      return {
        scale: sun.style['--ch-sun-scale'] as string | undefined,
        drop: sun.style['--ch-sun-drop'] as string | undefined,
        dir: root.getAttribute('dir'),
        bandSun: band.getAttribute('data-sun'),
        bandImage: String(band.style.backgroundImage ?? ''),
        layerParent: layer.parentNode === band,
        aria: layer.getAttribute('aria-hidden'),
        ink: layer.getAttribute('data-ink'),
        phase: layer.getAttribute('data-phase'),
        x: Number(sun.style['--ch-sun-x']),
        y: Number(sun.style['--ch-sun-y']),
        svg: elements(layer).filter((e) => e.localName === 'svg'),
        lines: elements(layer).filter((e) => e.localName === 'line'),
        circles: elements(layer).filter((e) => e.localName === 'circle'),
        stops: elements(layer).filter((e) => e.localName === 'stop'),
        glow: byClass(layer, 'ch-sun-glow').map((g) => String(g.style.backgroundImage ?? '')),
      };
    } finally {
      m.unmount();
      layout?.restore();
      fakeWindow.Telegram = undefined;
    }
  }

  // The CSS model of where the sun's centre is, from the arc box's left edge as a share of its width: the drawing sits on
  // the .ch-sun box's inline-start corner (the right in RTL), and the box moves by x × the sign × its own width.
  const sunCss = rulesOf(SUN_CSS);
  const signOf = (dir: string) => {
    const own = decl(rule(SUN_CSS, '.ch-sun'), '--ch-sun-sign');
    const rtl = sunCss.find((r) => r.at === '' && r.selectors.includes(".ch-screen[dir='rtl'] .ch-sun"));
    return Number(dir === 'rtl' ? decl(rtl?.body ?? '', '--ch-sun-sign') : own);
  };
  const centreFromLeft = (dir: string, x: number) => (dir === 'rtl' ? 1 : 0) + x * signOf(dir);

  // ---- start-side ----
  await check('start-side: the sun rises on the start side (Hebrew\'s right, English\'s and Russian\'s left) and is in the middle halfway: the drawing is anchored by inset-inline-start and moved by a transform signed by the root\'s dir', async () => {
    const move = decl(rule(SUN_CSS, '.ch-sun'), 'transform');
    assert(move === 'translate(calc(var(--ch-sun-x, 0) * var(--ch-sun-sign) * 100%), calc(var(--ch-sun-y, 0) * -100% + var(--ch-sun-drop, 0px)))', `the sun's move: ${move}`);
    assert(signOf('ltr') === 1 && signOf('rtl') === -1, `the signs: ltr ${signOf('ltr')}, rtl ${signOf('rtl')}`);
    for (const part of ['.ch-sun-glow', '.ch-sun-body']) {
      const body = rulesOf(SUN_CSS).filter((r) => r.at === '' && r.selectors.includes(part)).map((r) => r.body).join('\n');
      assert(/inset-inline-start:/.test(body) && /inset-block-end:/.test(body) && !/inset-inline-end:|inset-block-start:/.test(body), `${part} is not anchored on the start and bottom corner: ${body}`);
    }
    const rise = at(`${DAY}T06:37:00`);
    const half = at(`${DAY}T11:38:30`);
    for (const [locale, dir, edge] of [['he', 'rtl', 1], ['en', 'ltr', 0], ['ru', 'ltr', 0]] as const) {
      const r = await sunAt(locale, rise);
      assert(r.dir === dir && r.phase === 'arc' && r.ink === 'day', `${locale} at sunrise: ${show({ dir: r.dir, phase: r.phase, ink: r.ink })}`);
      assert(Math.abs(centreFromLeft(dir, r.x) - edge) < 1e-9 && Math.abs(r.y) < 1e-9, `${locale} at sunrise: x ${r.x}, y ${r.y}, the centre at ${centreFromLeft(dir, r.x)} of the width`);
      const h = await sunAt(locale, half);
      assert(Math.abs(centreFromLeft(dir, h.x) - 0.5) < 0.01 && Math.abs(h.y - 1) < 0.01, `${locale} halfway: x ${h.x}, y ${h.y}, the centre at ${centreFromLeft(dir, h.x)}`);
    }
  });

  // ---- phases ----
  await check('phases: by night the sun rests half under the horizon on the start side (its centre on it); after sunset it is at the end side, sinking by SUN_LOOK.night.sink of its reach; the logo\'s whole drawing (16 rays, long and short, the disc) day and night at SUN_LOOK\'s strength for the ink, scaled only by night, to the room', async () => {
    const sink = SUN_LOOK.night.sink;
    const reach = SUN_GEOMETRY.rayFade as number;
    // A header with 60 px under its text on both sides: room for the whole sun at the day sun's size
    const night = await sunAt('he', at(`${DAY}T03:00:20`), TIMES, 60);
    assert(night.phase === 'resting' && night.ink === 'night', `03:00: ${show({ phase: night.phase, ink: night.ink })}`);
    assert(night.x === 0 && night.y === 0 && night.drop === '0px' && night.scale === '1', `03:00 rests on the start side, its centre on the horizon, whole: ${show({ x: night.x, y: night.y, drop: night.drop, scale: night.scale })}`);
    assert(Math.abs(centreFromLeft('rtl', night.x) - 1) < 1e-9, 'in Hebrew the resting sun is on the right');
    const dusk = await sunAt('en', at(`${DAY}T17:00:00`), TIMES, 60);
    const drop = Number.parseFloat(dusk.drop ?? '');
    assert(dusk.phase === 'setting' && dusk.ink === 'night' && dusk.x === 1 && dusk.y === 0 && dusk.scale === '1', `17:00: ${show({ phase: dusk.phase, x: dusk.x, y: dusk.y, scale: dusk.scale })}`);
    assert(Math.abs(drop - (sink / 2) * reach) < 0.01 && /px$/.test(dusk.drop ?? ''), `17:00, halfway from sunset to nightfall, sunk ${dusk.drop} (want ${(sink / 2) * reach} px)`);
    assert(Math.abs(centreFromLeft('ltr', dusk.x) - 1) < 1e-9, 'in English the setting sun is on the right (the end side)');
    // Under the horizon: a positive drop moves the box down
    assert(/\+ var\(--ch-sun-drop, 0px\)\)\)$/.test(decl(rule(SUN_CSS, '.ch-sun'), 'transform') ?? ''), 'the drop is not under the horizon');
    // The drawing, whole by day and by night (no clip, no mask: the layer's own edge at the horizon hides the lower half)
    const nightLayer = rule(SUN_CSS, ".ch-sun-sky[data-ink='night']");
    assert(!/clip-path|mask/.test(nightLayer), `the night sun is cut: ${nightLayer}`);
    assert(decl(nightLayer, '--ch-sun-glow') === `${2 * reach}px`, `the night glow is the drawing's own size: ${decl(nightLayer, '--ch-sun-glow')}`);
    for (const part of ['.ch-sun-glow', '.ch-sun-body']) {
      const body = rule(SUN_CSS, part);
      assert(decl(body, 'transform') === 'scale(var(--ch-sun-scale, 1))' && decl(body, 'transform-origin') === 'center', `${part} is not scaled about the sun's centre: ${body}`);
    }
    const day = await sunAt('en', at(`${DAY}T10:00:00`));
    assert(day.scale === undefined && day.drop === undefined, `the day sun is scaled: ${show({ scale: day.scale, drop: day.drop })}`);
    for (const [label, r, ink] of [['night', night, 'night'], ['day', day, 'day']] as const) {
      assert(r.svg.length === 1 && r.svg[0].getAttribute('focusable') === 'false' && r.svg[0].getAttribute('aria-hidden') === 'true', `${label}: the drawing's svg`);
      assert(r.lines.length === 16, `${label}: ${r.lines.length} rays`);
      const lengths = r.lines.map((l) => Math.hypot(Number(l.getAttribute('x2')) - Number(l.getAttribute('x1')), Number(l.getAttribute('y2')) - Number(l.getAttribute('y1'))));
      const long = lengths.filter((d) => Math.abs(d - (SUN_GEOMETRY.rayLong - SUN_GEOMETRY.rayFrom)) < 0.2).length;
      const short = lengths.filter((d) => Math.abs(d - (SUN_GEOMETRY.rayShort - SUN_GEOMETRY.rayFrom)) < 0.2).length;
      assert(long === 8 && short === 8 && SUN_GEOMETRY.rayLong > SUN_GEOMETRY.rayShort, `${label}: ${long} long and ${short} short rays`);
      assert(r.circles.length === 1 && Number(r.circles[0].getAttribute('r')) === SUN_GEOMETRY.disc && r.circles[0].getAttribute('fill') === SUN_DISC[ink], `${label}: the disc ${show(r.circles.map((c) => [c.getAttribute('r'), c.getAttribute('fill')]))}`);
      const look = SUN_LOOK[ink];
      const opacities = r.stops.map((s) => Number(s.getAttribute('stop-opacity')));
      assert(r.stops.length === 2 && opacities[0] === look.rayAlpha && opacities[1] === 0 && r.stops.every((s) => s.getAttribute('stop-color') === look.glow), `${label}: the rays fade from ${look.rayAlpha}: ${show(r.stops.map((s) => [s.getAttribute('stop-color'), s.getAttribute('stop-opacity')]))}`);
      const [gr, gg, gb] = rgbOf(look.glow);
      assert(r.glow.length === 1 && r.glow[0].startsWith('radial-gradient(') && r.glow[0].includes(`rgba(${gr}, ${gg}, ${gb}, ${look.glowAlpha})`) && r.glow[0].includes(`rgba(${gr}, ${gg}, ${gb}, 0)`), `${label}: the glow at ${look.glowAlpha}: ${r.glow[0]}`);
    }
    // As bright as the logo by night: the disc as light as the day's, the rays at least as strong
    assert(lum(rgbOf(SUN_DISC.night)) >= lum(rgbOf(SUN_DISC.day)) - 0.02 && SUN_LOOK.night.rayAlpha >= SUN_LOOK.day.rayAlpha, `the night sun is dimmed: disc ${SUN_DISC.night}, rays ${SUN_LOOK.night.rayAlpha}`);
  });

  // ---- one-line ----
  await check('one-line: the sun\'s place never hangs on the header\'s height (the room check decides where it is drawn: the layouts that keep SUN_ROOM); the arc box is the header less its top gap, and the sky stays with a sun or none', async () => {
    const gap = SUN_GEOMETRY.arcTop as number;
    // The 150 px rule hid the sun in every header with no weather and no zman lines (an account with no saved place)
    // after D2 gave it the room (review 2026-12-22): no size rule, no size container, no threshold left behind
    assert(!('minBand' in SUN_GEOMETRY), `SUN_GEOMETRY still has a smallest header with a sun: ${show(SUN_GEOMETRY.minBand)}`);
    assert(!/@container\b/.test(SUN_CSS), `the sun's sheet has a size rule: ${SUN_CSS.slice(SUN_CSS.indexOf('@container'), SUN_CSS.indexOf('@container') + 80)}`);
    const layer = rule(SUN_CSS, '.ch-sun-sky');
    assert(decl(layer, 'block-size') === 'var(--ch-sky-horizon, 100%)' && decl(layer, 'inset-block-start') === '0' && decl(layer, 'overflow') === 'hidden', `the layer is the band down to the horizon: ${layer}`);
    const arc = rule(SUN_CSS, '.ch-sun-arc');
    assert(decl(arc, 'inset-block') === `calc(${SKY_TOP_INSETS} + ${gap}px) 0` && decl(arc, 'container-type') === undefined, `the arc box: ${arc}`);
    assert(decl(arc, 'inset-inline') === `calc(${TG_SIDE_INSET} + ${SUN_GEOMETRY.arcSide}px)`, `the arc's sides: ${decl(arc, 'inset-inline')}`);
    // The horizon is the header's bottom: the insets and --ch-top-h, so the arc box is --ch-top-h less the gap
    assert(decl(rule(HOME_TOP_CSS, '.ch-home'), '--ch-sky-horizon') === `calc(${SKY_TOP_INSETS} + var(--ch-top-h, 0px))`, `the horizon: ${rule(HOME_TOP_CSS, '.ch-home')}`);
    // The sky stays: the band keeps its colours with a sun or none
    const r = await sunAt('en', at(`${DAY}T10:00:00`));
    const sky = skyAt(at(`${DAY}T10:00:00`), TIMES, TLV);
    assert(r.bandSun === 'true' && r.layerParent && r.bandImage === `linear-gradient(180deg, ${sky.stops[0]}, ${sky.stops[1]}, ${sky.stops[2]})`, `the band: ${show({ sun: r.bandSun, image: r.bandImage, inBand: r.layerParent })}`);
  });

  // ---- reduced-motion ----
  await check('reduced-motion: the sun glides by a transform transition of about a second (nightfall\'s move to the start side), and not at all under prefers-reduced-motion: reduce', () => {
    const glide = decl(rule(SUN_CSS, '.ch-sun'), 'transition') ?? '';
    const ms = /^transform (\d+)ms ease-in-out$/.exec(glide);
    assert(ms && Number(ms[1]) === SUN_GEOMETRY.glideMs && Number(ms[1]) >= 800 && Number(ms[1]) <= 1200, `the glide: ${glide}`);
    assert(decl(rule(SUN_CSS, '.ch-sun', '@media (prefers-reduced-motion: reduce)'), 'transition') === 'none', 'the glide under reduced motion');
    assert(!/animation|@keyframes/.test(SUN_CSS), 'something in the sun animates on its own');
  });

  // ---- aria ----
  await check('aria: the sun\'s layer is aria-hidden and takes no taps, inside the band (aria-hidden, no taps); the server draws the band and no sun', async () => {
    const r = await sunAt('he', at(`${DAY}T10:00:00`));
    assert(r.aria === 'true' && r.layerParent, `the layer: aria-hidden ${r.aria}, in the band ${r.layerParent}`);
    assert(decl(rule(SUN_CSS, '.ch-sun-sky'), 'pointer-events') === 'none', 'the layer takes taps');
    store();
    const html = await atClock(at(`${DAY}T10:00:00`), () => renderToString(inIntl('en', createElement(Screen, { className: 'ch-home', sun: true }, createElement('p', null, 'x')))));
    assert(/<div class="ch-sky-band" aria-hidden="true" data-sun="true"><\/div>/.test(html) && !html.includes('ch-sun-sky'), `the server's band: ${html.slice(html.indexOf('ch-sky-band') - 12, html.indexOf('ch-sky-band') + 90)}`);
    // A screen without `sun` draws no sun
    telegram();
    const plain = await atClock(at(`${DAY}T10:00:00`), () => mount(inIntl('en', createElement(Screen, {}, createElement('p', null, 'x')))));
    try {
      assert(byClass(plain.container, 'ch-sun-sky').length === 0, 'a screen without sun draws one');
    } finally {
      plain.unmount();
      fakeWindow.Telegram = undefined;
    }
  });

  // ---- night-fit ----
  await check('night-fit: by night the sun is the logo\'s whole sun, scaled to the room under the header\'s text on its side: for rooms 0 to 80 px, both directions, both phases, what it draws (rays, disc, glow) stays 2 px under the lowest text or icon box it meets, at the day sun\'s size when the room allows, and no sun under the floor', () => {
    const { fitNightSun } = sunModule as { fitNightSun: (frame: Row, sun: { x: number; y: number }) => { scale: number; box: Rect } | null };
    assert(typeof fitNightSun === 'function', 'fitNightSun is not exported from components/app-ui/SunLayer.tsx');
    const reach = SUN_GEOMETRY.rayFade as number;
    const margin = SUN_GEOMETRY.margin as number;
    const floor = SUN_GEOMETRY.floor as number;
    assert(margin === 2, `the margin under the text: ${margin}`);
    assert(floor === 0.5, `the floor: ${floor}`);
    const sink = SUN_LOOK.night.sink;
    const H = BAND.horizon;
    /** Nothing the sun draws (its box) reaches into a box it meets, nor within the margin under it. */
    const clear = (drawn: Rect, boxes: Rect[]) =>
      boxes.every((b) => b.right <= b.left || b.bottom <= b.top || b.right <= drawn.left || b.left >= drawn.right || drawn.top >= b.bottom + margin - 1e-9);
    let drawnCount = 0;
    let noneCount = 0;
    for (const rtl of [false, true]) {
      const start = rtl ? BAND.width - BAND.arcSide : BAND.arcSide;
      const end = rtl ? BAND.arcSide : BAND.width - BAND.arcSide;
      for (const [phase, x, ys] of [['resting', 0, [0]], ['setting', 1, [0, -sink / 2, -sink]]] as const) {
        const cx = start + x * (end - start);
        for (let gap = 0; gap <= 80; gap += 0.25) {
          // A line of text over the sun, `gap` px over the horizon, another far higher, and a zero-size box (an empty text) low down
          const boxes: Rect[] = [
            { left: cx - 60, right: cx + 60, top: H - gap - 17, bottom: H - gap },
            { left: cx - 60, right: cx + 60, top: H - gap - 60, bottom: H - gap - 40 },
            { left: cx, right: cx, top: H - 3, bottom: H - 1 },
          ];
          for (const y of ys) {
            const label = `${rtl ? 'rtl' : 'ltr'} ${phase} y ${y} gap ${gap}`;
            const fit = fitNightSun({ horizon: H, ceiling: BAND.arcTop, start, end, boxes }, { x, y });
            const want = Math.min(1, (gap - margin) / reach);
            if (want < floor) {
              assert(fit === null, `${label}: a sun under the floor: ${show(fit)}`);
              noneCount++;
              continue;
            }
            assert(fit !== null, `${label}: no sun, want ${want}`);
            drawnCount++;
            assert(Math.abs(fit.scale - want) < 1e-6, `${label}: scale ${fit.scale}, want min(1, fit) = ${want}`);
            const r = reach * fit.scale;
            assert(fit.box.top >= H - gap + margin - 1e-6, `${label}: the drawn box's top ${fit.box.top} over the text's bottom ${H - gap} + ${margin}`);
            assert(Math.abs((fit.box.left + fit.box.right) / 2 - cx) < 1e-9 && Math.abs(fit.box.right - fit.box.left - 2 * r) < 1e-9, `${label}: the box ${show(fit.box)} is not the sun's at ${cx}`);
            assert(Math.abs(fit.box.top - (H - y * r - r)) < 1e-9 && Math.abs(fit.box.bottom - (H - y * r + r)) < 1e-9, `${label}: the box ${show(fit.box)} is not centred ${-y * r} px under the horizon`);
            assert(clear(fit.box, boxes), `${label}: the sun reaches a text box: ${show(fit.box)}`);
          }
        }
      }
    }
    assert(drawnCount > 500 && noneCount > 100, `${drawnCount} fits drawn, ${noneCount} none`);
    // A box beside the full-size sun: it shrinks only until it no longer meets it, and stays whole above the text over it
    const cx = BAND.arcSide;
    const beside: Rect[] = [
      { left: cx + 20, right: cx + 120, top: H - 27, bottom: H - 10 },
      { left: cx - 40, right: cx + 120, top: H - 57, bottom: H - 40 },
    ];
    const side = fitNightSun({ horizon: H, ceiling: BAND.arcTop, start: cx, end: BAND.width - cx, boxes: beside }, { x: 0, y: 0 });
    assert(side !== null && Math.abs(side.scale - 20 / reach) < 1e-6 && side.box.right <= cx + 20 + 1e-9 && clear(side.box, beside), `beside a low box 20 px from its centre: ${show(side)}`);
    // No text over it: the room up to the arc's top, the day sun's size
    const free = fitNightSun({ horizon: H, ceiling: BAND.arcTop, start: cx, end: BAND.width - cx, boxes: [] }, { x: 0, y: 0 });
    assert(free !== null && free.scale === 1, `an empty header: ${show(free)}`);
    const low = fitNightSun({ horizon: H, ceiling: H - 25, start: cx, end: BAND.width - cx, boxes: [] }, { x: 0, y: 0 });
    assert(low !== null && Math.abs(low.scale - 23 / reach) < 1e-6, `a ceiling 25 px over the horizon: ${show(low)}`);
    // A text that reaches under the horizon, or a frame that is not a number: no sun
    assert(fitNightSun({ horizon: H, ceiling: BAND.arcTop, start: cx, end: BAND.width - cx, boxes: [{ left: 0, right: 390, top: H - 10, bottom: H + 4 }] }, { x: 0, y: 0 }) === null, 'a sun under a text that crosses the horizon');
    assert(fitNightSun({ horizon: NaN, ceiling: BAND.arcTop, start: cx, end: BAND.width - cx, boxes: [] }, { x: 0, y: 0 }) === null, 'a sun with no horizon');
  });

  // ---- night-measure ----
  await check('night-measure: the room is read from the layout (the header\'s text and icon boxes relative to the band) on mount, on the header\'s resize, after the fonts load and when the phase or side changes; never while the page is hidden (a resize then is read on the return), never on a timer; the sun is drawn at the fitted scale on its side, and not at all under the floor', async () => {
    const reach = SUN_GEOMETRY.rayFade as number;
    const sink = SUN_LOOK.night.sink;
    // The start side's line 60 px over the horizon (room for the whole sun), the end side's icon 25 px (the icon decides)
    const gaps = { start: 60, end: 25 };
    const layout = browserLayout(bandRects(gaps, true));
    store();
    telegram();
    // The clock is held through the whole check: every render (a measure's, a return's) reads the sky's minute from it
    const realNow = Date.now;
    let nowMs = at(`${DAY}T03:00:20`);
    Date.now = () => nowMs;
    const tree = () => inIntl('he', createElement(Screen, { className: 'ch-home', sun: true }, zone()));
    const m = mount(tree());
    const sun = () => byClass(m.container, 'ch-sun')[0] as FakeElement | undefined;
    const scale = () => Number(sun()?.style['--ch-sun-scale'] ?? NaN);
    const want = (gap: number) => Math.min(1, (gap - 2) / reach);
    let ro: FakeResizeObserver | undefined;
    try {
      // Mount: measured once, before it is drawn; the whole sun at rest on the start side (the right in Hebrew)
      assert(layout.measures() === 1, `measures on mount: ${layout.measures()}`);
      assert(sun() && scale() === 1 && sun()!.style['--ch-sun-x'] === '0' && sun()!.style['--ch-sun-drop'] === '0px', `03:00: ${show(sun()?.style)}`);
      ro = FakeResizeObserver.all.find((o) => [...o.observed].some((e) => e.hasAttribute('data-sun-clear')));
      assert(ro && ro.observed.size === 1, 'the header is not observed for its resize');
      // The header's text comes down to 20 px over the horizon: the sun shrinks to the room
      gaps.start = 20;
      ro.trigger();
      assert(layout.measures() === 2 && Math.abs(scale() - want(20)) < 1e-3, `after a resize to 20 px: ${layout.measures()} measures, scale ${scale()} (want ${want(20)})`);
      // Under the floor: no sun, the arc stays
      gaps.start = 12;
      ro.trigger();
      assert(!sun() && byClass(m.container, 'ch-sun-arc').length === 1, `under the floor: ${show(sun()?.style)}`);
      // Hidden: a resize is not read; the return reads it once
      const before = layout.measures();
      layout.hidden(true);
      gaps.start = 60;
      ro.trigger();
      assert(layout.measures() === before && !sun(), `a measure while hidden: ${layout.measures() - before}`);
      layout.hidden(false);
      assert(layout.measures() === before + 1 && scale() === 1, `the return: ${layout.measures() - before} measures, scale ${scale()}`);
      // A return with nothing waiting reads nothing
      layout.hidden(true);
      layout.hidden(false);
      assert(layout.measures() === before + 1, `a return with nothing waiting measured: ${layout.measures() - before - 1}`);
      // The fonts load: read again
      gaps.start = 30;
      await layout.fontsLoad();
      assert(layout.measures() === before + 2 && Math.abs(scale() - want(30)) < 1e-3, `after the fonts: ${layout.measures() - before} measures, scale ${scale()} (want ${want(30)})`);
      // Sunset: the setting sun on the end side (the left in Hebrew), measured for it (the icon there 25 px over the horizon)
      // The same element moves (its transform's transition is the glide along the horizon, spec §7), drawn
      const n = layout.measures();
      const resting = sun();
      nowMs = at(`${DAY}T17:00:00`);
      m.render(tree());
      assert(layout.measures() === n + 1, `the side changed, measures: ${layout.measures() - n}`);
      const drop = Number.parseFloat(sun()?.style['--ch-sun-drop'] ?? '');
      assert(want(gaps.end) < 1 && sun()!.style['--ch-sun-x'] === '1' && Math.abs(scale() - want(gaps.end)) < 1e-3 && Math.abs(drop - (sink / 2) * reach * want(gaps.end)) < 0.01, `17:00: ${show(sun()?.style)} (want scale ${want(gaps.end)})`);
      assert(sun() === resting && !sun()!.style.visibility, `17:00: the sun was drawn anew (no glide) or left hidden: ${show(sun()?.style)}`);
      // Nightfall while the page is hidden: nothing is read; the element stays for the glide but shows nothing until the
      // return reads the start side's room
      const setting = sun();
      const h = layout.measures();
      layout.hidden(true);
      nowMs = at(`${DAY}T23:00:00`);
      m.render(tree());
      assert(layout.measures() === h && sun() === setting && sun()!.style.visibility === 'hidden' && sun()!.style['--ch-sun-x'] === '0', `nightfall while hidden: ${layout.measures() - h} measures, ${show(sun()?.style)}`);
      layout.hidden(false);
      assert(layout.measures() === h + 1 && sun() === setting && !sun()!.style.visibility && Math.abs(scale() - want(gaps.start)) < 1e-3, `the return at night: ${layout.measures() - h} measures, ${show(sun()?.style)}`);
      // The day: the day sun, whole, never measured (React clears a custom property it drops with '', which a browser removes)
      const d = layout.measures();
      nowMs = at(`${DAY}T10:00:00`);
      m.render(tree());
      assert(layout.measures() === d && sun() && !sun()!.style['--ch-sun-scale'] && !sun()!.style['--ch-sun-drop'] && !sun()!.style.visibility, `10:00: ${layout.measures() - d} measures, ${show(sun()?.style)}`);
      // The next night comes while the page is hidden, after the header changed (a rotation, a new language): last night's
      // fit is not drawn; no sun shows until the return reads the room
      gaps.start = 20;
      layout.hidden(true);
      nowMs = at(`${DAY}T23:30:00`);
      m.render(tree());
      assert(layout.measures() === d && (!sun() || sun()!.style.visibility === 'hidden'), `the next night while hidden: ${layout.measures() - d} measures, last night's sun drawn: ${show(sun()?.style)}`);
      layout.hidden(false);
      assert(layout.measures() === d + 1 && sun() && !sun()!.style.visibility && Math.abs(scale() - want(20)) < 1e-3, `the return the next night: ${layout.measures() - d} measures, ${show(sun()?.style)} (want scale ${want(20)})`);
    } finally {
      m.unmount();
      Date.now = realNow;
      fakeWindow.Telegram = undefined;
    }
    try {
      assert(ro?.disconnected && layout.listeners() === 0, `after unmount: observer disconnected ${ro?.disconnected}, ${layout.listeners()} visibility listeners`);
      // No timer of its own: the measure runs only on the events above
      const src = fs.readFileSync(path.join(ROOT, 'components/app-ui/SunLayer.tsx'), 'utf8');
      assert(!/setTimeout|setInterval|requestAnimationFrame/.test(src), 'SunLayer has a timer of its own');
      // The home's header is what the sun keeps clear of
      const home = fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/dashboard/CalendarHome.tsx'), 'utf8');
      assert(/<div ref=\{ref\} className=\{month \? 'ch-home-top is-month' : 'ch-home-top'\} data-sun-clear="">/.test(home), 'HomeTop is not marked data-sun-clear');
    } finally {
      layout.restore();
    }
  });

  // ---- night-content ----
  await check('night-content: by night the room is read again when the header\'s content changes inside a box that keeps its size (a label that changes and wraps, a class that shows a line, a line that arrives or leaves): once per change however many nodes it touches, never while the page is hidden (the return reads it), not by day; no observer outlives the sun', async () => {
    const reach = SUN_GEOMETRY.rayFade as number;
    const want = (gap: number) => Math.min(1, (gap - 2) / reach);
    const H = BAND.horizon;
    const x = BAND.width - BAND.arcSide; // the start side in Hebrew (the right)
    const line = (bottomGap: number): Rect => ({ left: x - 50, right: x + 50, top: H - bottomGap - 17, bottom: H - bottomGap });
    // The header's box never changes (no resize): only what is inside it moves. The label sits 40 px over the horizon and
    // wraps to a second line (17 px lower) past 20 letters; the pill is drawn only with is-on, 21.5 px over it; the late
    // line (a forecast arriving into its reserved room) 20 px over it.
    const base = bandRects({ start: 60, end: 60 }, true);
    const layout = browserLayout((el) => {
      const cls = el.className.split(' ');
      if (cls.includes('c-label')) return el.textContent.length > 20 ? { ...line(40), bottom: H - 23 } : line(40);
      if (cls.includes('c-pill')) return cls.includes('is-on') ? line(21.5) : null;
      if (cls.includes('c-late')) return line(20);
      return base(el);
    });
    store();
    telegram();
    const realNow = Date.now;
    let nowMs = at(`${DAY}T03:00:20`);
    Date.now = () => nowMs;
    type Head = { label: string; pill: boolean; late: boolean };
    // Everything inside a wrapper: the header marked data-sun-clear keeps its own children, so only a subtree sees them
    const header = (h: Head) =>
      createElement(
        'div',
        { 'data-sun-clear': '' },
        createElement(
          'div',
          { className: 'c-head' },
          createElement('p', { className: 'c-label' }, h.label),
          createElement('span', { className: h.pill ? 'c-pill is-on' : 'c-pill' }, 'Shabbat'),
          h.late ? createElement('p', { className: 'c-late' }, '17° 11°–18°') : null,
        ),
      );
    const tree = (h: Head) => inIntl('he', createElement(Screen, { className: 'ch-home', sun: true }, header(h)));
    const short: Head = { label: 'Alot 05:19', pill: false, late: false };
    const m = mount(tree(short));
    const sun = () => byClass(m.container, 'ch-sun')[0] as FakeElement | undefined;
    const scale = () => Number(sun()?.style['--ch-sun-scale'] ?? NaN);
    try {
      assert(layout.measures() === 1 && scale() === 1, `03:00: ${layout.measures()} measures, scale ${scale()}`);
      /** Render `h` (no resize: the header's box is the same), then the checkpoint after the commit: the measures it made. */
      const change = (h: Head) => {
        const n = layout.measures();
        m.render(tree(h));
        const before = layout.measures() - n;
        const records = layout.deliver();
        return { before, after: layout.measures() - n, records };
      };
      // A label that changes and wraps to a second line (a text's data, two levels under the header)
      const long: Head = { ...short, label: 'Alot hashachar 05:19 (16.1°)' };
      let c = change(long);
      assert(c.before === 0 && c.records > 0 && c.after === 1 && Math.abs(scale() - want(23)) < 1e-3, `the label wraps: ${show(c)}, scale ${scale()} (want ${want(23)})`);
      // A class that shows a line (an attribute)
      c = change({ ...long, pill: true });
      assert(c.records > 0 && c.after === 1 && Math.abs(scale() - want(21.5)) < 1e-3, `a class shows a line: ${show(c)}, scale ${scale()} (want ${want(21.5)})`);
      // A line that arrives (a child added)
      c = change({ ...long, pill: true, late: true });
      assert(c.records > 0 && c.after === 1 && Math.abs(scale() - want(20)) < 1e-3, `a line arrives: ${show(c)}, scale ${scale()} (want ${want(20)})`);
      // All of it undone in one commit: several records, one read
      c = change(short);
      assert(c.records >= 3 && c.after === 1 && scale() === 1, `one commit, several changes: ${show(c)}, scale ${scale()}`);
      // Hidden: a change is not read; the return reads it once
      layout.hidden(true);
      c = change(long);
      assert(c.records > 0 && c.after === 0 && scale() === 1, `a change while hidden: ${show(c)}, scale ${scale()}`);
      const n = layout.measures();
      layout.hidden(false);
      assert(layout.measures() === n + 1 && Math.abs(scale() - want(23)) < 1e-3, `the return: ${layout.measures() - n} measures, scale ${scale()} (want ${want(23)})`);
      // By day nothing is observed: a change is not read
      nowMs = at(`${DAY}T10:00:00`);
      m.render(tree(long));
      c = change(short);
      assert(c.after === 0, `a change by day: ${show(c)}`);
    } finally {
      m.unmount();
      Date.now = realNow;
      fakeWindow.Telegram = undefined;
    }
    try {
      const made = layout.mutationObservers();
      assert(made.length > 0 && made.every((o) => o.disconnected), `after unmount: ${made.length} observers made, ${made.filter((o) => !o.disconnected).length} still observing`);
    } finally {
      layout.restore();
    }
  });

  // ---- night-clip ----
  await check('night-clip: what an overflow-clipping box hides is no ink: a weather day wrapped onto the strip\'s hidden second line (below the horizon, inside a box whose overflow is hidden) neither hides nor shrinks the night sun, a day the strip cuts partway counts only to the strip\'s edge, and the same day outside a clipping box still counts', async () => {
    const reach = SUN_GEOMETRY.rayFade as number;
    const want = (gap: number) => Math.min(1, (gap - 2) / reach);
    const H = BAND.horizon;
    const x = BAND.width - BAND.arcSide; // the start side in Hebrew (the right), where the resting sun is
    // The strip: its box ends 60 px over the horizon; the day inside it is where the wrapping put it
    let day: Rect = { left: x - 15, right: x + 15, top: H + 4, bottom: H + 38 };
    let clips = true;
    const base = bandRects({ start: 60, end: 60 }, true);
    const layout = browserLayout((el) => {
      const cls = el.className.split(' ');
      if (cls.includes('c-strip')) return { left: x - 60, right: x + 60, top: H - 112, bottom: H - 60 };
      if (cls.includes('c-day')) return day;
      return base(el);
    });
    const savedStyle = fakeWindow.getComputedStyle;
    fakeWindow.getComputedStyle = (el: FakeElement) => {
      const hidden = clips && el.className.split(' ').includes('c-strip');
      return { overflowX: hidden ? 'hidden' : 'visible', overflowY: hidden ? 'hidden' : 'visible' };
    };
    store();
    telegram();
    const realNow = Date.now;
    Date.now = () => at(`${DAY}T03:00:20`);
    const tree = () =>
      inIntl(
        'he',
        createElement(
          Screen,
          { className: 'ch-home', sun: true },
          createElement('div', { 'data-sun-clear': '' }, createElement('p', { className: 'z-text' }, 'Alot 05:19'), createElement('div', { className: 'c-strip' }, createElement('span', { className: 'c-day' }, createElement('svg', { className: 'c-day' }), 'Thu 21°'))),
        ),
      );
    const scaleOf = () => {
      const m = mount(tree());
      try {
        const sun = byClass(m.container, 'ch-sun')[0] as FakeElement | undefined;
        return sun ? Number(sun.style['--ch-sun-scale']) : null;
      } finally {
        m.unmount();
      }
    };
    try {
      // The hidden day (its icon and its text) below the horizon: the whole sun
      let got = scaleOf();
      assert(got === 1, `a hidden wrapped day: scale ${got} (want 1)`);
      // A day the strip cuts: it counts to the strip's edge (60 px over the horizon), so still the whole sun
      day = { left: x - 15, right: x + 15, top: H - 80, bottom: H - 20 };
      got = scaleOf();
      assert(got === 1, `a day cut by the strip: scale ${got} (want 1)`);
      // The strip ending lower: the cut day's box reaches 30 px over the horizon, and the sun fits under it
      day = { left: x - 15, right: x + 15, top: H - 80, bottom: H - 30 };
      clips = false;
      got = scaleOf();
      assert(got !== null && Math.abs(got - want(30)) < 1e-3, `the same day, not clipped: scale ${got} (want ${want(30)})`);
      // Not clipped and below the horizon (a day that really shows there): no sun
      day = { left: x - 15, right: x + 15, top: H + 4, bottom: H + 38 };
      got = scaleOf();
      assert(got === null, `a day that shows below the horizon: scale ${got} (want no sun)`);
    } finally {
      Date.now = realNow;
      fakeWindow.getComputedStyle = savedStyle;
      fakeWindow.Telegram = undefined;
      layout.restore();
    }
  });

  // ---- palette ----
  await check('palette: SunLayer.tsx writes no colour of its own: its disc (SUN_DISC), glow and rays come from the sky\'s module (src/lib/sky/sky.ts, beside SUN_LOOK), so a palette change moves the sun with the sky', () => {
    const code = fs.readFileSync(path.join(ROOT, 'components/app-ui/SunLayer.tsx'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const literals = code.match(/#[0-9A-Fa-f]{3,8}\b/g) ?? [];
    assert(literals.length === 0, `SunLayer writes colours: ${show(literals)}`);
    assert(/SUN_DISC/.test(code) && /from '@\/src\/lib\/sky\/sky'/.test(code), 'SunLayer does not read SUN_DISC from the sky\'s module');
  });

  // ---- day-contrast ----
  await check('day-contrast: by day the sun\'s disc, rays and glow are lighter than every day sky, so the dark ink only gains', () => {
    // By day: the disc, the rays and the glow are lighter than every day sky (dark text over them only gains)
    const daySkies: string[] = [];
    for (const [times, date] of [[TIMES, DAY], [JUNE, '2026-06-21']] as const) {
      const base = at(`${date}T00:00`);
      for (let m = 0; m < 24 * 60; m++) {
        const s = skyAt(base + m * MIN, times, TLV);
        if (s.ink === 'day') daySkies.push(...s.stops);
      }
    }
    assert(daySkies.length > 1000, `${daySkies.length} day stops`);
    const darkest = Math.max(...daySkies.map((c) => lum(rgbOf(c))));
    for (const c of [SUN_DISC.day, SUN_LOOK.day.glow]) assert(lum(rgbOf(c)) > darkest, `${c} is not lighter than every day sky (${darkest.toFixed(3)})`);
    assert(SKY_INK.day.text === '#2B1F45', 'the day ink is not the dark one');
  });

  // ---- ink ----
  await check('ink: on the sky (the band under the header and the sky known) every colour the header, its round buttons and the tab bar read is the sky\'s; their text holds 4.5:1 over the round grounds at every minute; the buttons are round and the Add button filled', async () => {
    const ON_SKY = '.ch-screen.ch-home[data-sky-head][data-sky-ink] .ch-home-top';
    const remap = rule(HOME_SHELL_CSS, ON_SKY);
    const want: Record<string, string> = {
      '--ch-text': 'var(--ch-sky-text)',
      '--ch-muted': 'var(--ch-sky-text2)',
      '--ch-hint': 'var(--ch-sky-text2)',
      '--ch-accent': 'var(--ch-sky-text)',
      '--ch-surface': 'var(--ch-sky-round)',
      '--ch-accent-soft': 'var(--ch-sky-round)',
      '--ch-button': 'var(--ch-sky-plus-bg)',
      '--ch-button-text': 'var(--ch-sky-plus-fg)',
      '--ch-tab-track': 'var(--ch-sky-round)',
      '--ch-tab-on': 'var(--ch-sky-plus-bg)',
      '--ch-tab-on-text': 'var(--ch-sky-plus-fg)',
      '--ch-tab-shadow': 'none',
      color: 'var(--ch-sky-text)',
    };
    for (const [prop, value] of Object.entries(want)) assert(decl(remap, prop) === value, `on the sky ${prop}: ${decl(remap, prop)}, want ${value}`);
    // Every colour the header's rules, the tab bar's and the icon buttons' read is one the sky remaps
    const COLOUR = /^(?:color|background|background-color|outline|outline-color|border|border-color|box-shadow|fill|stroke)$/;
    const onSky: { from: string; selector: string; body: string }[] = [
      ...rulesOf(HOME_SHELL_CSS).filter((r) => r.selectors.some((s) => /\.ch-head|\.ch-day-holiday/.test(s)) && !r.selectors.includes(ON_SKY)).map((r) => ({ from: 'home-shell', selector: r.selectors.join(', '), body: r.body })),
      ...rulesOf(TABS_CSS).map((r) => ({ from: 'tabs', selector: r.selectors.join(', '), body: r.body })),
      ...rulesOf(APP_SCREEN_CSS).filter((r) => r.selectors.some((s) => /^\.ch-icon-btn/.test(s))).map((r) => ({ from: 'screen', selector: r.selectors.join(', '), body: r.body })),
    ];
    assert(onSky.length > 40, `${onSky.length} rules on the sky`);
    const loose: string[] = [];
    for (const r of onSky) {
      for (const m of r.body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)) {
        if (!COLOUR.test(m[1])) continue;
        for (const v of m[2].matchAll(/var\((--ch-[\w-]+)/g)) if (!(v[1] in want) && !v[1].startsWith('--ch-sky-')) loose.push(`${r.from} ${r.selector} { ${m[1]}: ${m[2]} }`);
        if (/#[0-9a-f]{3,8}\b|rgba?\(/i.test(m[2])) loose.push(`${r.from} ${r.selector} { ${m[1]}: ${m[2]} } (a literal)`);
      }
    }
    assert(loose.length === 0, `colours on the sky the sky does not decide: ${show(loose)}`);
    // Round buttons, the Add filled (its ground and icon are the remapped button tokens)
    assert(decl(rule(HOME_SHELL_CSS, '.ch-head-buttons .ch-icon-btn'), 'border-radius') === '50%', 'the header\'s buttons are not round');
    const add = rule(HOME_SHELL_CSS, '.ch-head-buttons .ch-head-add');
    assert(decl(add, 'background') === 'var(--ch-button)' && decl(add, 'color') === 'var(--ch-button-text)', `the Add button: ${add}`);
    const header = fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/dashboard/HomeHeader.tsx'), 'utf8');
    assert(/className="ch-icon-btn ch-head-add"[^>]*aria-label=\{t\('header\.add'\)\}/.test(header), 'the Add button has no ch-head-add');
    assert(!header.includes('ch-icon-btn-accent'), 'a header button keeps the accent look');
    // The text on the round grounds (the tab bar's labels) and the filled pill, at every minute, over the band down to 95 %
    // of it (a label is 45 px over the band's end: the 28 px under the horizon and the tab bar's 17; bands are under 900 px)
    let worst = 99;
    for (const [times, date] of [[TIMES, DAY], [JUNE, '2026-06-21'], [null, DAY]] as const) {
      const base = at(`${date}T00:00`);
      for (let m = 0; m < 24 * 60; m++) {
        const s = skyAt(base + m * MIN, times, TLV);
        const ink = SKY_INK[s.ink];
        const round = rgbaOf(ink.round);
        for (let k = 0; k <= 19; k++) {
          const ground = bandAt(s.stops, k * 0.05);
          const on = over(round.rgb, round.a, ground);
          for (const key of ['text', 'text2'] as const) {
            const r = ratio(rgbOf(ink[key]), on);
            worst = Math.min(worst, r);
            assert(r >= 4.5, `${date} ${times ? '' : 'fallback '}minute ${m} at ${k * 5}%: ${key} on the round ground ${r.toFixed(2)}:1 (${s.ink})`);
          }
          assert(ratio(rgbOf(ink.plusBg), ground) >= 3, `${date} minute ${m}: the filled button against the sky ${ratio(rgbOf(ink.plusBg), ground).toFixed(2)}:1`);
        }
        assert(ratio(rgbOf(ink.plusFg), rgbOf(ink.plusBg)) >= 4.5, `${s.ink}: the filled button's text`);
      }
    }
    assert(worst >= 4.5, `worst ${worst}`);
  });

  // ---- sheet ----
  await check('sheet: once the header\'s height is published (data-sky-head) the band reaches 28 px under the horizon, and the region under the header (the Agenda step, the Month) and the lip under the header (every other state, reaching past the band\'s end) have a 28 px top; publishTopHeight marks the root with the height', () => {
    assert(decl(rule(HOME_TOP_CSS, '.ch-home[data-sky-head]'), '--ch-sky-h') === 'calc(var(--ch-sky-horizon) + 28px)', `the band: ${rule(HOME_TOP_CSS, '.ch-home[data-sky-head]')}`);
    assert(rulesOf(HOME_TOP_CSS).every((r) => !/--ch-sky-h\s*:/.test(r.body) || r.selectors.includes('.ch-home[data-sky-head]')), 'the band reaches under the header before its height is known');
    for (const decls of [REGION_DECLS]) {
      assert(/border-start-start-radius:\s*var\(--ch-r-sheet\);/.test(decls) && /border-start-end-radius:\s*var\(--ch-r-sheet\);/.test(decls) && /background:\s*var\(--ch-bg\);/.test(decls) && /overflow:\s*hidden;/.test(decls), `the region: ${decls}`);
    }
    assert(AGENDA_REGION_CSS.includes(`.ch-agenda-region {${REGION_DECLS}}`) && MONTH_VIEW_CSS.includes(`.ch-mv {${REGION_DECLS}}`), 'a region without the sheet\'s declarations');
    const top = rule(HOME_TOP_CSS, '.ch-home-top');
    assert(decl(top, 'position') === 'relative' && decl(top, 'display') === 'flow-root' && decl(top, 'container-type') === 'inline-size', `the wrapper: ${top}`);
    const lip = rule(HOME_TOP_CSS, '.ch-home-top::after');
    for (const [p, v] of [
      ['content', "''"],
      ['position', 'absolute'],
      ['inset-block-start', '100%'],
      ['inset-inline', `calc(-1 * ${TG_SIDE_INSET})`],
      ['block-size', '32px'],
      ['border-start-start-radius', 'var(--ch-r-sheet)'],
      ['border-start-end-radius', 'var(--ch-r-sheet)'],
      ['background', 'var(--ch-bg)'],
      ['z-index', '-1'],
      ['pointer-events', 'none'],
    ]) {
      assert(decl(lip, p) === v, `the lip's ${p}: ${decl(lip, p)}, want ${v}`);
    }
    // The lip reaches past the band's end (28 px under the horizon, which comes from the height rounded up: up to a pixel
    // under the wrapper's own bottom), so no sliver of sky shows under it where the content has no ground of its own
    assert(Number.parseFloat(decl(lip, 'block-size') ?? '') >= 28 + 1, 'the lip ends above the band');
    // publishTopHeight: the height and the mark together; nothing marked with no height
    const fakeRoot = () => {
      const set: Record<string, string> = {};
      const attrs = new Set<string>();
      return { set, attrs, style: { getPropertyValue: (k: string) => set[k] ?? '', setProperty: (k: string, v: string) => void (set[k] = v) }, hasAttribute: (n: string) => attrs.has(n), setAttribute: (n: string) => void attrs.add(n) };
    };
    const asRef = (el: unknown) => ({ current: el }) as unknown as { current: HTMLElement | null };
    const root = fakeRoot();
    publishTopHeight({ parentElement: null, getBoundingClientRect: () => ({ height: 240.2 }) } as unknown as HTMLElement, asRef(root));
    assert(root.set['--ch-top-h'] === '241px' && root.attrs.has('data-sky-head'), `published: ${show(root.set)}, ${show([...root.attrs])}`);
    const none = fakeRoot();
    publishTopHeight(null, asRef(none));
    assert(Object.keys(none.set).length === 0 && none.attrs.size === 0, 'marked with no height');
  });

  // ---- room ----
  // The home's header has the whole night sun's room under its last line (SUN_ROOM: the highest of the rays, the disc and
  // the night glow over the centre, and the margin), the least room the fit draws the day sun's size in; it is the
  // wrapper's bottom padding, at every hour, in every layout with a sun, taken back in the one-line headers (the media
  // queries HOME_SHELL_CSS makes them one line by); no other screen and no line of the header moves.
  await check('room: SUN_ROOM (the whole night sun and its margin) under the home header\'s last line, in every layout with a sun; a layout keeps the room if and only if it may draw the sun (the one-line headers have neither), and there is no sun before the header\'s height is published', () => {
    const { SUN_ROOM, fitNightSun } = sunModule as { SUN_ROOM: unknown; fitNightSun: (frame: Row, sun: { x: number; y: number }) => { scale: number } | null };
    assert(typeof SUN_ROOM === 'number', `SUN_ROOM is not exported from components/app-ui/SunLayer.tsx: ${show(SUN_ROOM)}`);
    // The drawing's reach over its centre (which rests on the horizon by night): the rays fade out at rayFade, the disc is
    // its radius, the night glow half its size
    const nightGlow = Number.parseFloat(decl(rule(SUN_CSS, ".ch-sun-sky[data-ink='night']"), '--ch-sun-glow') ?? '');
    const reach = Math.max(SUN_GEOMETRY.rayFade as number, SUN_GEOMETRY.disc as number, nightGlow / 2);
    assert(Number.isFinite(reach) && SUN_ROOM === reach + (SUN_GEOMETRY.margin as number), `SUN_ROOM ${SUN_ROOM}, want the reach ${reach} and the margin ${SUN_GEOMETRY.margin}`);
    // The owner chose about 36 px of list for it (2026-12-22): a larger sun costs more list, which is the owner's call again
    assert(SUN_ROOM <= 40, `SUN_ROOM ${SUN_ROOM} px is more list than the owner approved (about 36)`);
    // The least room for the whole sun: a line of text SUN_ROOM over the horizon, over the sun, leaves it the day sun's
    // size on both sides in both directions; a quarter pixel less makes it smaller
    const H = BAND.horizon;
    for (const rtl of [false, true]) {
      const start = rtl ? BAND.width - BAND.arcSide : BAND.arcSide;
      const end = rtl ? BAND.arcSide : BAND.width - BAND.arcSide;
      for (const x of [0, 1]) {
        const cx = start + x * (end - start);
        const frame = (gap: number) => ({ horizon: H, ceiling: BAND.arcTop, start, end, boxes: [{ left: cx - 60, right: cx + 60, top: H - gap - 17, bottom: H - gap }] });
        const whole = fitNightSun(frame(SUN_ROOM), { x, y: 0 });
        const less = fitNightSun(frame(SUN_ROOM - 0.25), { x, y: 0 });
        assert(whole?.scale === 1, `${rtl ? 'rtl' : 'ltr'} x ${x}: with SUN_ROOM under the text the sun is ${show(whole)}, want scale 1`);
        assert(less !== null && less.scale < 1, `${rtl ? 'rtl' : 'ltr'} x ${x}: SUN_ROOM is more than the least room: ${show(less)}`);
      }
    }
    // The wrapper's bottom padding is the room, written from SUN_ROOM
    const home = rulesOf(HOME_TOP_CSS);
    const base = home.filter((r) => r.at === '' && r.selectors.includes('.ch-home-top'));
    assert(base.length === 1 && decl(base[0].body, 'padding-block-end') === `${SUN_ROOM}px`, `the wrapper's room: ${show(base.map((r) => r.body))}`);
    // Every rule that sets the wrapper's padding, in any sheet of the home: in HOME_TOP_CSS only, on the wrapper itself
    // (no ancestor, no attribute: it never waits for the sky, its ink or its phase, so nothing jumps at sunset, at
    // nightfall or when the sky becomes known), in no @container or @supports block
    const PADDING = /(?:^|[;{\s])padding(?:-block(?:-end)?|-bottom)?\s*:/;
    const wrapperRules = (css: string) => rulesOf(css).filter((r) => r.selectors.some((s) => /\.ch-home-top(?![\w-])/.test(s.split(/[\s>+~]+/).filter(Boolean).at(-1) ?? '')) && PADDING.test(r.body));
    for (const [name, css] of Object.entries({ APP_SCREEN_CSS, HOME_SHELL_CSS, TABS_CSS, REGION_DECLS: `.x {${REGION_DECLS}}`, AGENDA_REGION_CSS, MONTH_VIEW_CSS, SUN_CSS })) {
      assert(wrapperRules(css).length === 0, `${name} sets the wrapper's padding: ${show(wrapperRules(css))}`);
    }
    const padded = wrapperRules(HOME_TOP_CSS);
    for (const r of padded) {
      assert(r.at === '' || r.at.startsWith('@media '), `a padding rule for the wrapper in ${r.at}`);
      for (const s of r.selectors) assert(/^\.ch-home-top(?:\.is-month)?$/.test(s), `the wrapper's padding hangs on more than the wrapper: ${s}`);
    }
    /** A viewport (css px) and whether the home shows the Month there (the wrapper's is-month). */
    type Layout = { w: number; h: number; month: boolean };
    /** Whether one of the home's media queries (features joined by "and": a px min-/max- width or height, an orientation) holds. */
    const mediaHolds = (query: string, vp: Layout): boolean =>
      query.split(/\s+and\s+/).every((part) => {
        const size = /^\((min|max)-(width|height):\s*([\d.]+)px\)$/.exec(part.trim());
        if (size) {
          const v = size[2] === 'width' ? vp.w : vp.h;
          return size[1] === 'min' ? v >= Number(size[3]) : v <= Number(size[3]);
        }
        const turn = /^\(orientation:\s*(portrait|landscape)\)$/.exec(part.trim());
        assert(turn, `a media feature the room check cannot read: ${part}`);
        return (turn[1] === 'portrait') === vp.h >= vp.w;
      });
    /** Whether a rule's at-rule ('' at the top, or a @media) holds in the layout; nothing else may decide the room or the sun. */
    const atHolds = (at: string, vp: Layout): boolean => {
      if (at === '') return true;
      assert(at.startsWith('@media '), `the room or the sun hangs on ${at}`);
      return mediaHolds(at.slice('@media '.length), vp);
    };
    /** The wrapper's bottom padding in a layout: the media queries that hold, and the Month (is-month) or not. */
    const roomIn = (vp: Layout): string => {
      let won: { spec: number; value: string } | null = null;
      for (const r of padded) {
        if (!atHolds(r.at, vp)) continue;
        for (const s of r.selectors) {
          if (s.includes('is-month') && !vp.month) continue;
          const spec = (s.match(/\./g) ?? []).length;
          const value = decl(r.body, 'padding-block-end');
          assert(value !== undefined && !/(?:^|[;{\s])padding(?:-block|-bottom)?\s*:/.test(r.body), `the wrapper's padding other than padding-block-end: ${r.body}`);
          if (!won || spec >= won.spec) won = { spec, value };
        }
      }
      return won?.value ?? '0';
    };
    // Every rule that can hide the sun (a display on the sun, its arc or its layer), in any sheet of the home: each is
    // display: none, at the top or in a @media (never a size: a full header's sun never depends on how tall it is), on the
    // sun's own elements, scoped at most by the home's root, which it reads for the header's height being published
    // (data-sky-head) and the Month (its wrapper is-month)
    const SUN_PARTS = ['.ch-sun', '.ch-sun-arc', '.ch-sun-sky'];
    const sunRules = Object.entries({ HOME_TOP_CSS, SUN_CSS, APP_SCREEN_CSS, HOME_SHELL_CSS, TABS_CSS, AGENDA_REGION_CSS, MONTH_VIEW_CSS }).flatMap(([name, css]) =>
      rulesOf(css).flatMap((r) =>
        decl(r.body, 'display') === undefined ? [] : r.selectors.filter((s) => SUN_PARTS.includes(s.split(/[\s>+~]+/).filter(Boolean).at(-1) ?? '')).map((s) => ({ name, at: r.at, s, body: r.body })),
      ),
    );
    assert(sunRules.length > 0, 'no rule hides the sun anywhere');
    /** Whether a rule's selector for the sun holds: its scope on the home's root, read for the height's mark and the Month. */
    const scopeHolds = (selector: string, vp: Layout, skyHead: boolean): boolean => {
      const part = SUN_PARTS.find((p) => selector.endsWith(p))!;
      const scope = selector.slice(0, -part.length).trim();
      if (scope === '') return true;
      const m = /^\.ch-home((?::not\(\[data-sky-head\]\)|:has\(> \.ch-home-top(?:\.is-month)?\))*)$/.exec(scope);
      assert(m, `the sun hangs on more than the home's root: ${selector}`);
      return [...m[1].matchAll(/:(not|has)\(([^)]*)\)/g)].every(([, kind, arg]) => (kind === 'not' ? !skyHead : !arg.includes('is-month') || vp.month));
    };
    /** Whether the sun may be drawn in a layout (by night it is then the whole sun: the fit has the room). */
    const sunIn = (vp: Layout, skyHead: boolean): boolean =>
      !sunRules.some((r) => {
        assert(decl(r.body, 'display') === 'none', `${r.name}: the sun's display is not none: ${r.s} { ${r.body.trim()} }`);
        return atHolds(r.at, vp) && scopeHolds(r.s, vp, skyHead);
      });
    const room = `${SUN_ROOM}px`;
    const layouts: [string, Layout, string][] = [
      ['a tall phone upright, the Agenda', { w: 390, h: 844, month: false }, room],
      ['a tall phone upright, the Month', { w: 390, h: 844, month: true }, room],
      ['a phone just over the short threshold, the Month (the full header)', { w: 393, h: 701, month: true }, room],
      ['a short phone upright, the Agenda (the full header)', { w: 375, h: 667, month: false }, room],
      ['a short phone upright, the Month (the one-line header)', { w: 375, h: 667, month: true }, '0'],
      // The narrow header (four buttons on a row of their own under 348 px, owner 2026-12-08) is a full header: it keeps
      // the room and has the sun, like every width (review 2026-12-22)
      ['a narrow phone, the four-button header (340 px)', { w: 340, h: 844, month: false }, room],
      ['a narrow phone, the four-button header (320 px), the Month', { w: 320, h: 844, month: true }, room],
      ['a phone held sideways, wide (one line)', { w: 844, h: 390, month: false }, '0'],
      ['a phone held sideways, wide, the Month (one line)', { w: 844, h: 390, month: true }, '0'],
      ['a small phone held sideways, not wide (one line)', { w: 568, h: 320, month: false }, '0'],
      // The wide layout keeps the room too: the fit reads no tab bar, and without the room the resting sun sat behind the
      // selected tab's opaque pill and the setting one under the tab bar's track (review 2026-12-22)
      ['a tablet held sideways, the Agenda', { w: 1024, h: 768, month: false }, room],
      ['a tablet held sideways, the Month', { w: 1024, h: 768, month: true }, room],
      ['a small tablet held sideways, the Month', { w: 800, h: 600, month: true }, room],
      ['a tablet held upright', { w: 768, h: 1024, month: true }, room],
    ];
    // The layouts above cover every media query the home's one-line headers use
    assert(mediaHolds(SHORT_UPRIGHT_QUERY, layouts[4][1]) && mediaHolds(SHORT_QUERY, layouts[7][1]) && mediaHolds(WIDE_QUERY, layouts[7][1]) && !mediaHolds(WIDE_QUERY, layouts[9][1]) && !mediaHolds(SHORT_UPRIGHT_QUERY, layouts[2][1]), 'the layouts no longer cover the queries');
    for (const [name, vp, want] of layouts) {
      const got = roomIn(vp);
      assert(got === want, `${name}: the room under the header ${got}, want ${want}`);
      // The room and the sun follow one rule (review 2026-12-22): a layout pays for the room if and only if it may draw the
      // sun, so no header pays 36 px of list for an empty sky, and no sun is drawn without its room
      const sun = sunIn(vp, true);
      assert(sun === (got === room), `${name}: the room ${got} and the sun ${sun ? 'drawn' : 'hidden'}`);
      // Before the header's height is published the band is the strip behind Telegram's buttons: no sun there
      assert(!sunIn(vp, false), `${name}: a sun before the header's height is published`);
    }
    // The one-line headers are where HOME_SHELL_CSS makes the header one line (.ch-head flex-wrap: nowrap): the room is
    // taken back in exactly those media queries, for exactly the wrapper they scope (and the sun with it, above)
    const shell = rulesOf(HOME_SHELL_CSS);
    const oneLine = shell.filter((r) => r.at.startsWith('@media ') && decl(r.body, 'flex-wrap') === 'nowrap' && r.selectors.some((s) => /(?:^|\s)\.ch-head$/.test(s)));
    assert(show(oneLine.map((r) => r.at).sort()) === show([`@media ${SHORT_QUERY}`, `@media ${SHORT_UPRIGHT_QUERY}`].sort()), `the one-line headers: ${show(oneLine.map((r) => [r.at, r.selectors]))}`);
    for (const r of oneLine) {
      const scope = r.selectors.find((s) => /(?:^|\s)\.ch-head$/.test(s))!.replace(/\s*\.ch-head$/, '') || '.ch-home-top';
      const back = padded.filter((p) => p.at === r.at && p.selectors.includes(scope));
      assert(back.length === 1 && decl(back[0].body, 'padding-block-end') === '0', `${r.at}: the one-line header (${scope}) keeps the room: ${show(back)}`);
    }
    assert(padded.length === 1 + oneLine.length, `the wrapper's padding rules: ${show(padded.map((r) => [r.at, r.selectors]))}`);
    // No line of the header moves: the header keeps its own padding, the room is the wrapper's, under the tab bar too
    assert(decl(rule(HOME_SHELL_CSS, '.ch-head'), 'padding') === '16px 16px 12px', `the header's own padding: ${rule(HOME_SHELL_CSS, '.ch-head')}`);
    // Only the home: SUN_ROOM is read by the home's top and nothing else, and only HomeTop draws the wrapper
    const files = (dir: string): string[] =>
      fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? (d.name === 'node_modules' ? [] : files(path.join(dir, d.name))) : /\.(ts|tsx)$/.test(d.name) ? [path.join(dir, d.name)] : []));
    const sources = ['app', 'components', 'src'].flatMap(files);
    const readers = sources.filter((f) => /\bSUN_ROOM\b/.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))).sort();
    assert(show(readers) === show(['app/[locale]/(app)/dashboard/CalendarHome.tsx', 'components/app-ui/SunLayer.tsx']), `SUN_ROOM's readers: ${show(readers)}`);
    const drawers = sources.filter((f) => /className=\{?[^}\n]*['"`][^'"`\n]*\bch-home-top\b/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    assert(show(drawers) === show(['app/[locale]/(app)/dashboard/CalendarHome.tsx']), `the files that draw .ch-home-top: ${show(drawers)}`);
  });

  // ---- css ----
  await check('css: the sun\'s sheet, the home\'s top and the shell pass the lint (no size under 11 px, logical properties, no hover, colours in token blocks)', () => {
    for (const [name, css] of [['SUN_CSS', SUN_CSS], ['HOME_TOP_CSS', HOME_TOP_CSS], ['HOME_SHELL_CSS', HOME_SHELL_CSS]] as const) {
      const problems = lintCss(css);
      assert(problems.length === 0, `${name}: ${show(problems)}`);
    }
  });

  await check('the home asks for the sun: CalendarHome\'s AppScreen has sun', () => {
    const src = fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/dashboard/CalendarHome.tsx'), 'utf8');
    assert(/<AppScreen className="ch-home"[^>]*\ssun[\s>]/.test(src), 'the home\'s AppScreen has no sun');
  });

  await check('React logged no warning', () => {
    assert(reactWarnings.length === 0, show(reactWarnings.slice(0, 5)));
  });

  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : `: ${r.reason}`}`);
  console.log(`${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.log(`FAIL setup: ${err instanceof Error ? err.stack : String(err)}`);
  process.exit(1);
});
