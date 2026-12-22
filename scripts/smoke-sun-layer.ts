// Smoke test for the home's sky and sun (spec 2026-12-21-sky-revamp-design.md §5 and §7; plan Task 6): the logo's sun
// (components/app-ui/SunLayer.tsx) on the home's band, the band down to the sheet's horizon, the header and the tab bar
// in the sky's ink, and the region under them a sheet with a 28 px top.
//
// - start-side: the sun rises on the start side, the right in Hebrew and the left in English, and is in the middle
//   halfway through the day (the drawing is anchored by inset-inline-start, its move a transform signed by dir).
// - phases: by night it rests on the start side, under the horizon by SUN_LOOK.night.discBelow; after sunset it is at
//   the end side, sinking; 16 rays, long and short, and the disc; the glow and the rays at SUN_LOOK's strength.
// - small-band: under a 150 px header (the one-line headers) no sun, and the sky stays.
// - reduced-motion: the glide is a transform transition of about a second, none under prefers-reduced-motion.
// - aria: the layer is aria-hidden and takes no taps; the server draws no sun.
// - night-contrast: by night the sun shows only in the strip above the horizon that no text reaches (the header's
//   bottom padding, the tab bar's margin and padding), and its disc's top shows there; by day it is lighter than the sky.
// - ink: on the sky (the band under the header: data-sky-head, and the sky known: data-sky-ink) every colour the header,
//   its round buttons and the tab bar read is the sky's (the --ch-sky-* tokens), and their text holds 4.5:1 at every
//   minute over the round grounds; the buttons are round, the Add button filled.
// - sheet: the band reaches 28 px under the horizon, the region under the header has a 28 px top, and so has the lip
//   that gives every other state the sheet's top; the band reaches under the header only once its height is published.
// React must log no warning. No network, no DB, no Redis.
//
// Run with the fake env (no dotenv):
//   npx tsx scripts/smoke-sun-layer.ts

import fs from 'fs';
import path from 'path';
import { createElement, type ComponentProps, type ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { lintCss } from './lib/css-lint';
import { cssBlocks } from './lib/css-resolve';
import { elements, FakeElement, fakeTelegram, fakeWindow, installWindow, memoryStorage, mount, type Row } from './lib/fake-dom';
import { wallTimeToInstant } from '../src/utils/wall-time';
import { skyAt, SKY_INK, SKY_TOP_INSETS, SUN_LOOK, type SkyTimes } from '../src/lib/sky/sky';
import { SKY_STORAGE_KEY, resetSkyTimesMemory } from '../src/lib/sky/sky-times';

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

async function main() {
  installWindow();
  const sunModule = (await import('../components/app-ui/SunLayer')) as Row;
  const { SUN_CSS, SUN_GEOMETRY, SUN_DISC } = sunModule as { SUN_CSS: string; SUN_GEOMETRY: Row; SUN_DISC: Record<string, string> };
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
  /** The home's band with its sun, in `locale` at the clock `ms`: what the sun's elements carry. */
  async function sunAt(locale: string, ms: number, times: SkyTimes = TIMES) {
    store(times);
    telegram();
    const m = await atClock(ms, () => mount(inIntl(locale, createElement(Screen, { className: 'ch-home', sun: true }, createElement('p', null, 'x')))));
    try {
      const root = one(m.container, 'ch-screen');
      const band = one(m.container, 'ch-sky-band');
      const layer = one(m.container, 'ch-sun-sky');
      const sun = one(m.container, 'ch-sun');
      return {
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
    assert(move === 'translate(calc(var(--ch-sun-x, 0) * var(--ch-sun-sign) * 100%), calc(var(--ch-sun-y, 0) * -100%))', `the sun's move: ${move}`);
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
  await check('phases: by night the sun rests on the start side, under the horizon by SUN_LOOK.night.discBelow; after sunset it is at the end side, sinking; the logo\'s drawing (16 rays, long and short, the disc) at SUN_LOOK\'s strength for the ink', async () => {
    const below = SUN_LOOK.night.discBelow;
    const night = await sunAt('he', at(`${DAY}T03:00:20`));
    assert(night.phase === 'resting' && night.ink === 'night', `03:00: ${show({ phase: night.phase, ink: night.ink })}`);
    assert(night.x === 0 && Math.abs(night.y + below) < 1e-9, `03:00 rests at the start side, ${below} under: x ${night.x}, y ${night.y}`);
    assert(Math.abs(centreFromLeft('rtl', night.x) - 1) < 1e-9, 'in Hebrew the resting sun is on the right');
    const dusk = await sunAt('en', at(`${DAY}T17:00:00`));
    assert(dusk.phase === 'setting' && dusk.ink === 'night' && dusk.x === 1 && dusk.y < 0 && dusk.y > -below, `17:00: ${show({ phase: dusk.phase, x: dusk.x, y: dusk.y })}`);
    assert(Math.abs(centreFromLeft('ltr', dusk.x) - 1) < 1e-9, 'in English the setting sun is on the right (the end side)');
    // Under the horizon: a negative y moves the box down (the transform's -100% of a negative share)
    assert(/calc\(var\(--ch-sun-y, 0\) \* -100%\)/.test(decl(rule(SUN_CSS, '.ch-sun'), 'transform') ?? ''), 'a negative y is not under the horizon');
    // The drawing
    for (const [label, r, ink] of [['night', night, 'night'], ['day', await sunAt('en', at(`${DAY}T10:00:00`)), 'day']] as const) {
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
  });

  // ---- small-band ----
  await check('small-band: in a header under 150 px (the one-line headers) the sun is not drawn and the sky stays: the arc box is the header less its top gap, a size container, and under 150 px less that gap its sun is display: none', async () => {
    const gap = SUN_GEOMETRY.arcTop as number;
    const min = SUN_GEOMETRY.minBand as number;
    assert(min === 150, `the smallest header with a sun: ${min}`);
    const layer = rule(SUN_CSS, '.ch-sun-sky');
    assert(decl(layer, 'block-size') === 'var(--ch-sky-horizon, 100%)' && decl(layer, 'inset-block-start') === '0' && decl(layer, 'overflow') === 'hidden', `the layer is the band down to the horizon: ${layer}`);
    const arc = rule(SUN_CSS, '.ch-sun-arc');
    assert(decl(arc, 'inset-block') === `calc(${SKY_TOP_INSETS} + ${gap}px) 0` && decl(arc, 'container-type') === 'size', `the arc box: ${arc}`);
    assert(decl(arc, 'inset-inline') === `calc(${TG_SIDE_INSET} + ${SUN_GEOMETRY.arcSide}px)`, `the arc's sides: ${decl(arc, 'inset-inline')}`);
    const hide = rule(SUN_CSS, '.ch-sun', `@container (block-size < ${min - gap}px)`);
    assert(decl(hide, 'display') === 'none', `under ${min - gap} px of arc: ${hide}`);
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

  // ---- night-contrast ----
  await check('night-contrast: by night the sun shows only in the strip above the horizon no text reaches (the header\'s bottom padding, the tab bar\'s margin, padding and the pill\'s room under its label), with its disc\'s top in it; by day its disc, rays and glow are lighter than every day sky, so the dark ink only gains', () => {
    const strip = SUN_GEOMETRY.nightWindow as number;
    const nightLayer = rule(SUN_CSS, ".ch-sun-sky[data-ink='night']");
    assert(decl(nightLayer, 'clip-path') === `inset(calc(100% - ${strip}px) 0 0 0)`, `the night strip: ${nightLayer}`);
    // Its top fades (no hard edge on the glow), inside the strip: opaque at the horizon, nothing at the strip's top
    const fade = `linear-gradient(to top, black 0, black ${strip - 5}px, transparent ${strip}px)`;
    assert(decl(nightLayer, 'mask-image') === fade && decl(nightLayer, '-webkit-mask-image') === fade, `the night strip's fade: ${nightLayer}`);
    // The header's bottom padding
    const pad = decl(rule(HOME_SHELL_CSS, '.ch-head'), 'padding') ?? '';
    const bottom = Number(/^(\d+)px \d+px (\d+)px$/.exec(pad)?.[2] ?? NaN);
    assert(bottom >= strip, `the header's bottom padding ${pad} under the ${strip} px strip`);
    // The tab bar (the wide header's last row): its margin, the tab's padding and the room the pill leaves under the label
    const tabs = rule(TABS_CSS, '.ch-tabs');
    const tab = rule(TABS_CSS, '.ch-tab');
    const margin = Number(/^0 (\d+)px$/.exec(decl(tabs, 'margin-block') ?? '')?.[1] ?? NaN);
    const padBlock = Number(/^(\d+)px$/.exec(decl(tab, 'padding-block') ?? '')?.[1] ?? NaN);
    const minH = Number(/^(\d+)px$/.exec(decl(tab, 'min-height') ?? '')?.[1] ?? NaN);
    const font = Number(/^(\d+)px$/.exec(decl(tab, 'font-size') ?? '')?.[1] ?? NaN);
    const line = Number(decl(tab, 'line-height'));
    const underLabel = margin + padBlock + (minH - 2 * padBlock - font * line) / 2;
    assert(Number.isFinite(underLabel) && underLabel >= strip, `the tab bar's room under its labels: ${underLabel} px, the strip ${strip} px`);
    // The disc's top shows in the strip at every arc height a sun is drawn for (150 px header and up)
    const below = SUN_LOOK.night.discBelow;
    for (let h = SUN_GEOMETRY.minBand - SUN_GEOMETRY.arcTop; h <= 420; h++) {
      const top = SUN_GEOMETRY.disc - below * h;
      assert(top >= 2 && top <= strip, `an arc of ${h} px: the resting disc's top ${top.toFixed(1)} px over the horizon (want 2 to ${strip})`);
    }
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
      assert(/border-start-start-radius:\s*28px;/.test(decls) && /border-start-end-radius:\s*28px;/.test(decls) && /background:\s*var\(--ch-bg\);/.test(decls) && /overflow:\s*hidden;/.test(decls), `the region: ${decls}`);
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
      ['border-start-start-radius', '28px'],
      ['border-start-end-radius', '28px'],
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
