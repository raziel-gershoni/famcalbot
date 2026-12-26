// Smoke test for the sky on every screen (spec 2026-12-21-sky-revamp-design.md §6.2 and §6.3; plan Task 5): the band
// AppScreen draws at the top of every screen (components/app-ui/SkyBand.tsx, components/app-ui/sky-css.ts), the minute
// ticker that moves it (src/lib/sky/use-sky.ts) and the height ScreenHeader gives it.
//
// - ticker: one timer, armed to the next whole minute; none while the page is hidden; a return (visibilitychange,
//   Telegram's activated) recomputes at once and arms one again; unmount lets go of the timer and both listeners; the
//   server knows no clock.
// - every-screen: a bare AppScreen (the loader) draws one band, absolute at the screen's top, behind its content,
//   var(--ch-sky-h) high and the two top insets (a strip behind Telegram's buttons) by default.
// - screen-band: ScreenHeader puts its bottom edge (from the screen's top, the insets in CSS) and a sheet's radius under
//   it on the root as --ch-sky-h, follows its own resize, and takes it back when it goes; its title and back button read
//   the sky's ink.
// - horizon: the band's last stretch under a screen's header is the screen's own ground with the sheet's top corners
//   (plain and grouped, both looks), only while the band reaches under a header, never on the home.
// - head-ink: the header takes the sky's ink only while the band reaches under it (data-sky-head on the root, set with a
//   published height); a height that cannot be measured, at once or later, takes both back (the title in the page's ink).
// - fallback-sky: an AppScreen with fallbackSky (a page that is not the person's own) draws the fallback day and never
//   reads the device's stored times, which are there; the person's own screen on the same device draws them.
// - own-sky: an AppScreen with ownSky (the zmanim of someone without an account) draws those times, the fallback day while they
//   are null, follows a change of them, and neither reads the device's stored times nor listens for them.
// - fallback-pages: every screen of the connect pages and invite passes fallbackSky, and no other page does.
// - boundary: src/lib/sky imports nothing from components/; the band's top insets are the model's (SKY_TOP_INSETS).
// - stops: the band carries the stored sky's three stops, the root its ink (data-sky-ink and the --ch-sky-* tokens), the
//   band is aria-hidden and takes no taps, and Telegram's header takes the sky's top, again when the sky moves.
// - no-store: with nothing stored the band draws the fallback day.
// - one-band: a screen with a header, a card and a sheet draws exactly one band; the server's markup has one too, with no
//   colour and no ink (the client's first render matches it), and the page's own ink under the title.
// - no-sky: before the client knows the sky, Telegram gets the page's ground and no header colour.
// - css: the sky's sheet passes the CSS lint; the ink tokens are SKY_INK's.
// React must log no warning, and the sky none but head-ink's. No network, no DB, no Redis.
//
// Run with the fake env (no dotenv):
//   npx tsx scripts/smoke-sky-band.ts

import fs from 'fs';
import path from 'path';
import { act, createElement, type ComponentProps, type ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { lintCss } from './lib/css-lint';
import { cssBlocks } from './lib/css-resolve';
import { elements, FakeElement, FakeResizeObserver, fakeTelegram, fakeWindow, installWindow, memoryStorage, mount, type Row } from './lib/fake-dom';
import { wallTimeToInstant } from '../src/utils/wall-time';
import { skyAt, SKY_INK, type SkyTimes } from '../src/lib/sky/sky';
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
const INSETS = 'var(--tg-safe-area-inset-top, 0px) + var(--tg-content-safe-area-inset-top, 0px)';
/** The root of a screen whose band reaches under its header (publishSkyHeight marks it). */
const ON_SKY = '.ch-screen[data-sky-head]';
/** How far the band reaches under a screen's header: a sheet's top radius, behind the horizon's two corners (§6.3). */
const UNDER = 'var(--ch-r-sheet)';

const messages: Record<string, Row> = {
  en: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/en.json'), 'utf8')),
  he: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/he.json'), 'utf8')),
};
function inIntl(locale: string, el: ReactElement): ReactElement {
  return createElement(NextIntlClientProvider, { locale, messages: messages[locale], timeZone: TLV } as never, el);
}

// ---- React must not warn ----
const reactWarnings: string[] = [];
// The sky's own lines ([sky] ...): only head-ink expects them (it takes its own out); any other is a failure at the end.
const skyLogs: string[] = [];
for (const level of ['error', 'warn'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    const text = args.map(String).join(' ');
    if (text.startsWith('[telegram-ui]') || text.startsWith('(node:')) return original(...args);
    if (text.startsWith('[sky]')) return void skyLogs.push(text.slice(0, 300));
    reactWarnings.push(text.slice(0, 300));
  };
}

// The Tel Aviv day of 2026-12-21 as the device store keeps it.
const DAY = '2026-12-21';
const TIMES: SkyTimes = {
  dawn: at(`${DAY}T05:19`),
  sunrise: at(`${DAY}T06:37`),
  midday: at(`${DAY}T11:38`),
  sunset: at(`${DAY}T16:40`),
  nightfall: at(`${DAY}T17:20`),
};
const store = (times: SkyTimes | null = TIMES) => {
  fakeWindow.localStorage = memoryStorage(new Map([[SKY_STORAGE_KEY, JSON.stringify({ userId: 5, day: DAY, zone: TLV, times })]]));
  resetSkyTimesMemory();
};
const noStore = () => {
  fakeWindow.localStorage = memoryStorage();
  resetSkyTimesMemory();
};

/** Date.now held at `ms` while `fn` runs (the screen's clock reads it; React's scheduler does not). */
async function atClock<T>(ms: number | (() => number), fn: () => T | Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = typeof ms === 'number' ? () => ms : ms;
  try {
    return await fn();
  } finally {
    Date.now = real;
  }
}

/** The band's gradient as the stops give it. */
const gradient = (stops: readonly string[]) => `linear-gradient(180deg, ${stops[0]}, ${stops[1]}, ${stops[2]})`;
const minuteOf = (ms: number) => Math.floor(ms / MIN) * MIN;

/** Every .tsx file under `dir` (relative to the repo). */
function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...tsxFiles(rel));
    else if (entry.name.endsWith('.tsx')) out.push(rel);
  }
  return out;
}

/** The opening JSX tags `<Name ...>` of the named components in `src`, each up to its own `>` (braces skipped). */
function openingTags(src: string, names: readonly string[]): { name: string; tag: string }[] {
  const out: { name: string; tag: string }[] = [];
  for (const m of src.matchAll(new RegExp(`<(${names.join('|')})\\b`, 'g'))) {
    let depth = 0;
    let i = m.index + m[0].length;
    for (; i < src.length; i++) {
      const ch = src[i];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      else if (ch === '>' && depth === 0) break;
    }
    out.push({ name: m[1], tag: src.slice(m.index, i + 1) });
  }
  return out;
}

/** The rule whose selector is exactly `selector`, in `css`. */
function rule(css: string, selector: string): string {
  const m = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(css);
  assert(m, `no rule ${selector}`);
  return m[1];
}

async function main() {
  installWindow();
  const { AppScreen } = await import('../components/app-ui/AppScreen');
  const { ScreenHeader } = await import('../components/app-ui/ScreenHeader');
  const { MissingParameterCard, NotFoundCard } = await import('../components/app-ui/StateCard');
  const { BottomSheet } = await import('../components/app-ui/BottomSheet');
  const { PageLoader } = await import('../app/[locale]/(app)/PageGate');
  const { SKY_CSS } = await import('../components/app-ui/sky-css');
  const { APP_SCREEN_CSS } = await import('../components/app-ui/screen');
  const sky = (await import('../src/lib/sky/use-sky')) as Row;
  const { useTelegramTheme } = await import('../src/lib/telegram-ui');

  const Screen = AppScreen as unknown as (props: Omit<ComponentProps<typeof AppScreen>, 'children'>) => ReactElement;
  const Sheet = BottomSheet as unknown as (props: Omit<ComponentProps<typeof BottomSheet>, 'children'>) => ReactElement;
  const bands = (root: FakeElement) => elements(root).filter((e) => e.className.split(' ').includes('ch-sky-band'));
  const screenRoot = (root: FakeElement) => elements(root).find((e) => e.className.split(' ').includes('ch-screen'));

  // Inside Telegram (8.0: activated is there), light
  const telegram = (version = '8.0') => {
    const calls: string[] = [];
    const tg = fakeTelegram(calls, version);
    fakeWindow.Telegram = { WebApp: tg };
    return { calls, tg };
  };

  // ---- ticker ----
  await check('ticker: one timer to the next whole minute; none while hidden; a return (visibilitychange, Telegram\'s activated) recomputes at once and arms one; unmount lets go of all; the server knows no clock', async () => {
    assert(typeof sky.useSkyNow === 'function', 'useSkyNow is not exported from src/lib/sky/use-sky.ts');
    const { tg } = telegram();
    let now = at(`${DAY}T10:00:30`);
    let hidden = false;
    const timers: { run: () => void; ms: number; live: boolean }[] = [];
    const visibility = new Set<() => void>();
    const clock = {
      now: () => now,
      isHidden: () => hidden,
      setTimer: (run: () => void, ms: number) => {
        const t = { run, ms, live: true };
        timers.push(t);
        return () => {
          t.live = false;
        };
      },
      onVisibilityChange: (cb: () => void) => {
        visibility.add(cb);
        return () => visibility.delete(cb);
      },
    };
    const live = () => timers.filter((t) => t.live);
    const fire = (t: { run: () => void; live: boolean }) =>
      act(() => {
        t.live = false;
        t.run();
      });
    function Probe() {
      const minute = sky.useSkyNow(clock) as number | null;
      return createElement('i', { 'data-now': minute === null ? 'null' : String(minute) });
    }
    // The server: no clock, no timer
    const server = renderToString(createElement(Probe));
    assert(server.includes('data-now="null"') && timers.length === 0, `the server: ${server}, ${timers.length} timers`);

    const m = mount(createElement(Probe));
    const shown = () => elements(m.container).find((e) => e.localName === 'i')?.getAttribute('data-now');
    try {
      assert(shown() === String(minuteOf(now)), `the first minute: ${shown()}`);
      assert(live().length === 1 && live()[0].ms === 30_000, `one timer, 30 s to the next minute: ${show(live().map((t) => t.ms))}`);
      // The minute comes
      now = at(`${DAY}T10:01:00`);
      fire(live()[0]);
      assert(shown() === String(now), `after the tick: ${shown()}`);
      assert(live().length === 1 && live()[0].ms === 60_000, `one timer again, a whole minute: ${show(live().map((t) => t.ms))}`);
      // The timer comes as the page goes hidden (its visibilitychange not here yet): the sky moves, no timer is armed after it
      hidden = true;
      now = at(`${DAY}T10:02:00`);
      fire(live()[0]);
      assert(shown() === String(now), `the last tick: ${shown()}`);
      assert(live().length === 0, `a timer armed while hidden: ${show(live().map((t) => t.ms))}`);
      // Hidden: nothing is armed, and the sky stays
      for (const cb of [...visibility]) act(() => cb());
      assert(live().length === 0, `a timer while hidden: ${live().length}`);
      now = at(`${DAY}T10:07:10`);
      assert(shown() === String(at(`${DAY}T10:02:00`)), 'the sky moved while hidden');
      // A screen that opens while the page is hidden arms nothing either
      const hiddenOpen = mount(createElement(Probe));
      assert(live().length === 0, `a screen opened hidden armed a timer: ${show(live().map((t) => t.ms))}`);
      hiddenOpen.unmount();
      // Shown again: at once, and one timer to the next minute
      hidden = false;
      for (const cb of [...visibility]) act(() => cb());
      assert(shown() === String(at(`${DAY}T10:07:00`)), `on show: ${shown()}`);
      assert(live().length === 1 && live()[0].ms === 50_000, `one timer after the show: ${show(live().map((t) => t.ms))}`);
      // Telegram's activated (iOS froze the timer with the app): at once, still one timer
      now = at(`${DAY}T10:12:45`);
      const activated = (tg.eventHandlers.activated ?? []) as (() => void)[];
      assert(activated.length === 1, `one activated handler: ${activated.length}`);
      act(() => activated[0]());
      assert(shown() === String(at(`${DAY}T10:12:00`)), `on activated: ${shown()}`);
      assert(live().length === 1 && live()[0].ms === 15_000, `one timer after activated: ${show(live().map((t) => t.ms))}`);
    } finally {
      m.unmount();
    }
    assert(live().length === 0, `a timer outlived the screen: ${live().length}`);
    assert(visibility.size === 0, 'the visibility listener outlived the screen');
    assert(((tg.eventHandlers.activated ?? []) as unknown[]).length === 0, "Telegram's activated handler outlived the screen");
    fakeWindow.Telegram = undefined;
  });

  // ---- every-screen ----
  await check('every-screen: the loader (a bare AppScreen) draws one band: absolute at the top, full width, behind the content (the screen is its stacking context), takes no taps, var(--ch-sky-h) high and the two top insets by default', async () => {
    store();
    telegram();
    const m = await atClock(at(`${DAY}T09:00:00`), () => mount(inIntl('he', createElement(PageLoader, {}))));
    try {
      const root = screenRoot(m.container);
      assert(root, 'no screen root');
      const found = bands(m.container);
      assert(found.length === 1, `${found.length} bands`);
      assert(found[0].parentNode === root, 'the band is not the screen root\'s child');
      assert(root.style['--ch-sky-h'] === undefined, `the loader sets --ch-sky-h: ${root.style['--ch-sky-h']}`);
    } finally {
      m.unmount();
      fakeWindow.Telegram = undefined;
    }
    const band = rule(SKY_CSS, '.ch-sky-band');
    assert(band.includes(`block-size: var(--ch-sky-h, calc(${INSETS}));`), `the band's height: ${band}`);
    for (const decl of ['position: absolute;', 'inset-block-start: 0;', 'inset-inline: 0;', 'z-index: -1;', 'pointer-events: none;']) assert(band.includes(decl), `the band has no ${decl}: ${band}`);
    const frame = rule(APP_SCREEN_CSS, '.ch-screen');
    assert(/position:\s*relative;/.test(frame) && /isolation:\s*isolate;/.test(frame), `the screen is not the band's positioned stacking context: ${frame}`);
    assert(!/transform|filter/.test(frame), 'the frame takes a transform or a filter (the sheets are fixed)');
  });

  // ---- strip ----
  await check('strip: one fixed strip per screen with a band, the two top insets high, the band\'s gradient sized to the band, aria-hidden, no taps, above the content and below the sheets; the home\'s (sun) shows only while the page scrolls', async () => {
    store();
    telegram();
    const strips = (root: FakeElement) => elements(root).filter((e) => e.className.split(' ').includes('ch-sky-strip'));
    const full = inIntl('en', createElement(Screen, { ground: 'plain' }, createElement('section', null, 'card'), createElement(Sheet, { label: 'Sheet', onClose: () => undefined, closeLabel: 'Close' }, createElement('p', null, 'x'))));
    const m = await atClock(at(`${DAY}T12:00:00`), () => mount(full));
    try {
      const root = screenRoot(m.container);
      assert(root, 'no screen root');
      const found = strips(m.container);
      assert(found.length === 1, `${found.length} strips`);
      assert(found[0].parentNode === root, "the strip is not the screen root's child");
      const band = bands(m.container)[0];
      assert(band.style.backgroundImage && found[0].style.backgroundImage === band.style.backgroundImage, `gradient: strip ${found[0].style.backgroundImage} band ${band.style.backgroundImage}`);
      assert(found[0].getAttribute('aria-hidden') === 'true', 'the strip is not aria-hidden');
    } finally {
      m.unmount();
    }
    const n = renderToString(full).match(/class="ch-sky-strip"/g) ?? [];
    assert(n.length === 1, `the server's strips: ${n.length}`);
    const css = rule(SKY_CSS, '.ch-sky-strip');
    for (const decl of ['position: fixed;', 'inset-block-start: 0;', 'inset-inline: 0;', 'pointer-events: none;', `block-size: calc(${INSETS});`, `background-size: 100% var(--ch-sky-h, calc(${INSETS}));`, 'background-repeat: no-repeat;']) assert(css.includes(decl), `the strip has no ${decl}: ${css}`);
    const z = Number(/z-index:\s*(\d+);/.exec(css)?.[1]);
    const sheetZ = Number(/\.ch-sheet-layer\s*\{[^}]*z-index:\s*(\d+);/.exec((await import('../components/app-ui/theme')).APP_THEME_CSS)?.[1]);
    assert(Number.isFinite(z) && Number.isFinite(sheetZ) && z < sheetZ, `the strip's z-index ${z} is not under the sheets' ${sheetZ}`);
    // Every layer of the (app) screens and the shared app-ui, in any subfolder (the sheet layer in theme.ts and the strip's own sheet are the bounds above, not content)
    const zFiles = (rel: string): string[] =>
      fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true }).flatMap((e) => {
        const r = path.join(rel, e.name);
        return e.isDirectory() ? zFiles(r) : /\.(tsx?|css)$/.test(e.name) && r !== 'components/app-ui/theme.ts' && r !== 'components/app-ui/sky-css.ts' ? [r] : [];
      });
    let content = 0;
    for (const f of [...zFiles('app/[locale]/(app)'), ...zFiles('components/app-ui')]) {
      for (const x of fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/(?:^\s*z-index:|\bzIndex:)\s*(\d+)/gm)) content = Math.max(content, Number(x[1]));
    }
    assert(content > 0 && z > content, `the strip's z-index ${z} is not over the content's ${content}`);
    // The home's: the sun's glow reaches into the insets, so its strip is hidden at rest and fades in as the page scrolls
    const home = rule(SKY_CSS, ".ch-sky-strip[data-sun='true']");
    assert(/opacity:\s*0;/.test(home), `the home's strip is not hidden at rest: ${home}`);
    assert(/animation:\s*ch-sky-strip-in linear both;/.test(SKY_CSS) && /animation-range:\s*0 8px;/.test(SKY_CSS), "the home's strip fade is not 'linear both' over the first 8px");
    assert(/@supports \(animation-timeline: scroll\(\)\)/.test(SKY_CSS) && /animation-timeline:\s*scroll\(root block\);/.test(SKY_CSS), "the home's strip does not follow the page's scroll");
    const sunM = await atClock(at(`${DAY}T12:00:00`), () => mount(inIntl('en', createElement(Screen, { sun: true }, createElement('p', null, 'x')))));
    try {
      assert(strips(sunM.container).length === 1 && strips(sunM.container)[0].getAttribute('data-sun') === 'true', 'the home draws no single marked strip');
    } finally {
      sunM.unmount();
      fakeWindow.Telegram = undefined;
    }
  });

  // ---- strip-reduced-motion ----
  await check('strip-reduced-motion: under prefers-reduced-motion the home\'s strip keeps its scroll-linked fade (a fade tied to the scroll is no motion): resolved over the theme\'s sheet and the sky\'s, by importance, specificity and order, the strip\'s animation is ch-sky-strip-in on the root\'s scroll, where the scroll timeline is supported', async () => {
    const { APP_THEME_CSS } = await import('../components/app-ui/theme');
    // Every rule with the at-rules around it, in source order
    type Flat = { sel: string; body: string; media: string[]; supports: string[]; order: number };
    let flat: Flat[] = [];
    const walk = (css: string, media: string[], supports: string[]) => {
      for (const [prelude, body] of cssBlocks(css)) {
        if (prelude.startsWith('@media')) walk(body, [...media, prelude], supports);
        else if (prelude.startsWith('@supports')) walk(body, media, [...supports, prelude]);
        else if (!prelude.startsWith('@')) for (const sel of prelude.split(',')) flat.push({ sel: sel.trim(), body, media, supports, order: flat.length });
      }
    };
    // The strip: <div class="ch-sky-strip" data-sun="true"> inside the .ch-app root; the selectors that can reach it
    const MATCHES = new Set(['.ch-app *', '.ch-sky-strip', ".ch-sky-strip[data-sun='true']"]);
    const specificity = (sel: string) => (sel.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) ?? []).length * 100 + (sel.match(/(?:^|[\s>+~])[a-z][\w-]*|::[\w-]+/g) ?? []).length;
    const winner = (property: string, reduce: boolean, scrollTimeline: boolean) => {
      const applies = flat.filter((r) => MATCHES.has(r.sel) && r.media.every((m) => (m.includes('prefers-reduced-motion: reduce') ? reduce : m.includes('prefers-reduced-motion: no-preference') ? !reduce : true)) && r.supports.every((x) => (x.includes('animation-timeline') ? scrollTimeline : true)));
      const decls = applies.flatMap((r) =>
        [...r.body.matchAll(/([\w-]+)\s*:\s*([^;]+);/g)].flatMap(([, name, raw], i) => {
          const value = raw.replace(/!important\s*$/, '').trim();
          // The animation shorthand sets the name, and resets the timeline
          const v = name === property ? value : name !== 'animation' ? null : property === 'animation-name' ? value.split(/\s+/)[0] : property === 'animation-timeline' ? 'auto' : null;
          return v === null ? [] : [{ v, important: /!important\s*$/.test(raw), spec: specificity(r.sel), order: r.order * 100 + i }];
        }),
      );
      decls.sort((a, b) => Number(a.important) - Number(b.important) || a.spec - b.spec || a.order - b.order);
      return decls.at(-1)?.v ?? null;
    };
    // Whichever sheet comes first in the page: the strip's rule wins by its specificity, not by its place
    for (const [order, css] of [['theme first', APP_THEME_CSS + SKY_CSS], ['sky first', SKY_CSS + APP_THEME_CSS]] as const) {
      flat = [];
      walk(css, [], []);
      for (const reduce of [false, true]) {
        const name = winner('animation-name', reduce, true);
        const timeline = winner('animation-timeline', reduce, true);
        assert(name === 'ch-sky-strip-in' && timeline === 'scroll(root block)', `${order}, reduced motion ${reduce}: the strip's animation ${name} on ${timeline}`);
      }
      // With no scroll timeline the strip stays hidden at rest, reduced motion or not (as before: no time-based fade)
      for (const reduce of [false, true]) assert(winner('animation-name', reduce, false) === (reduce ? 'none' : null), `${order}, no scroll timeline, reduced motion ${reduce}: ${winner('animation-name', reduce, false)}`);
    }
  });

  // ---- screen-band ----
  await check('screen-band: ScreenHeader puts its bottom edge on the root as --ch-sky-h (the insets in CSS, its own part in px, and a sheet\'s radius under it, behind the horizon\'s corners), follows its resize, and takes it back when it goes; its title and back button read the sky\'s ink', async () => {
    store();
    telegram();
    const realGcs = fakeWindow.getComputedStyle;
    let headerBottom = 157; // the insets (93) + the header (64), from the screen's top
    fakeWindow.ResizeObserver = FakeResizeObserver;
    FakeResizeObserver.all = [];
    fakeWindow.getComputedStyle = (el: FakeElement) => ({ paddingTop: el.className.split(' ').includes('ch-screen') ? '93px' : '0px', getPropertyValue: () => '' });
    FakeElement.layout = (el) => (el.localName === 'header' ? { height: headerBottom, clientHeight: headerBottom } : null);
    const page = (withHeader: boolean) =>
      inIntl('en', createElement(Screen, { ground: 'grouped' }, withHeader ? createElement(ScreenHeader, { title: 'Settings', backLabel: 'Back', onBack: () => undefined }) : null, createElement('p', null, 'body')));
    const m = await atClock(at(`${DAY}T09:00:00`), () => mount(page(true)));
    try {
      const root = screenRoot(m.container);
      assert(root, 'no screen root');
      assert(root.style['--ch-sky-h'] === `calc(${INSETS} + 64px + ${UNDER})`, `--ch-sky-h: ${root.style['--ch-sky-h']}`);
      // The title grows (a font, a rotation): the ResizeObserver puts the new edge
      headerBottom = 93 + 80.4;
      const ro = FakeResizeObserver.all.find((o) => [...o.observed].some((e) => e.localName === 'header'));
      assert(ro, 'no ResizeObserver on the header');
      ro.trigger();
      assert(root.style['--ch-sky-h'] === `calc(${INSETS} + 81px + ${UNDER})`, `after the resize: ${root.style['--ch-sky-h']}`);
      // The header goes (the same screen, a state without it): the default strip again, and the observer is let go
      await atClock(at(`${DAY}T09:00:00`), () => m.render(page(false)));
      assert(root.style['--ch-sky-h'] === undefined, `after the header went: ${root.style['--ch-sky-h']}`);
      assert(ro.disconnected, 'the ResizeObserver outlived the header');
    } finally {
      m.unmount();
      FakeElement.layout = null;
      fakeWindow.ResizeObserver = undefined;
      fakeWindow.getComputedStyle = realGcs;
      fakeWindow.Telegram = undefined;
    }
    // The ink is the sky's only where the band reaches under the header (head-ink checks the scope)
    assert(/color:\s*var\(--ch-sky-text\);/.test(rule(SKY_CSS, `${ON_SKY} .ch-screen-head`)), `the title's ink: ${rule(SKY_CSS, `${ON_SKY} .ch-screen-head`)}`);
    assert(/color:\s*var\(--ch-sky-text\);/.test(rule(SKY_CSS, `${ON_SKY} .ch-screen-head .ch-icon-btn`)), "the back button's ink");
    assert(/outline-color:\s*var\(--ch-sky-text\);/.test(rule(SKY_CSS, `${ON_SKY} .ch-screen-head .ch-icon-btn:focus-visible`)), "the back button's focus ring on the sky");
  });

  // ---- horizon ----
  await check('horizon: under a screen\'s header the content rises over the sky as the home\'s sheet does (§6.3, the mockups\' rounded horizon): the band\'s last stretch (a sheet\'s radius, the reach the height publishes) is the screen\'s own ground with the sheet\'s two top corners, so the sky shows in the corners only, on the plain and the grouped ground in both looks; only while the band reaches under a header, and never on the home, which draws its own', async () => {
    const LIP = `${ON_SKY}:not(.ch-home) .ch-sky-band::after`;
    const lip = rule(SKY_CSS, LIP);
    for (const decl of ["content: '';", 'position: absolute;', 'inset-inline: 0;', 'inset-block-end: 0;', `block-size: ${UNDER};`, 'border-start-start-radius: var(--ch-r-sheet);', 'border-start-end-radius: var(--ch-r-sheet);', 'background: var(--ch-bg);']) assert(lip.includes(decl), `the lip has no ${decl}: ${lip}`);
    // The lip is the ground each screen paints (screen.ts): the grouped ground, and the page's own again in the dark
    const ground = (selector: string) => /background:\s*([^;]+);/.exec(rule(APP_SCREEN_CSS, selector))?.[1];
    const grouped = ground('.ch-screen.ch-grouped');
    const groupedDark = ground(".ch-app.ch-grouped[data-theme='dark']");
    assert(grouped === 'var(--ch-surface)' && groupedDark === 'var(--ch-bg)', `the screens' grounds: ${grouped} / ${groupedDark}`);
    assert(rule(SKY_CSS, `.ch-screen.ch-grouped[data-sky-head]:not(.ch-home) .ch-sky-band::after`).includes(`background: ${grouped};`), 'the grouped lip is not the grouped ground');
    assert(rule(SKY_CSS, `.ch-app.ch-grouped[data-theme='dark'][data-sky-head]:not(.ch-home) .ch-sky-band::after`).includes(`background: ${groupedDark};`), 'the dark grouped lip is not the dark ground');
    // Without a header (the strip behind Telegram's buttons) there is no horizon: every lip rule asks for data-sky-head
    const lips = cssBlocks(SKY_CSS).filter(([prelude]) => prelude.includes('.ch-sky-band::after'));
    assert(lips.length === 3 && lips.every(([prelude]) => prelude.split(',').every((sel) => /\[data-sky-head\]:not\(\.ch-home\) \.ch-sky-band::after$/.test(sel.trim()))), `the lip rules: ${show(lips.map(([p]) => p))}`);
  });

  // ---- head-ink ----
  await check('head-ink: the header takes the sky\'s ink only while the band reaches under it (the root\'s data-sky-head, set with a published height); a height that cannot be published, or no longer, takes both back, so a night ink never lands on a light page', async () => {
    store();
    telegram();
    const realGcs = fakeWindow.getComputedStyle;
    let broken = false;
    fakeWindow.ResizeObserver = FakeResizeObserver;
    FakeResizeObserver.all = [];
    fakeWindow.getComputedStyle = (el: FakeElement) => ({ paddingTop: el.className.split(' ').includes('ch-screen') ? '93px' : '0px', getPropertyValue: () => '' });
    FakeElement.layout = (el) => (el.localName === 'header' ? { height: 157, clientHeight: 157 } : null);
    // The header's box cannot be read while `broken` (its size still can: the observer's entry reads it)
    const realRect = FakeElement.prototype.getBoundingClientRect;
    FakeElement.prototype.getBoundingClientRect = function (this: FakeElement) {
      if (broken && this.localName === 'header') throw new Error('no box');
      return realRect.call(this);
    };
    const page = () => inIntl('en', createElement(Screen, {}, createElement(ScreenHeader, { title: 'Settings', backLabel: 'Back', onBack: () => undefined }), createElement('p', null, 'body')));
    const before = skyLogs.length;
    const night = at(`${DAY}T03:00:00`);
    try {
      const m = await atClock(night, () => mount(page()));
      try {
        const root = screenRoot(m.container);
        assert(root, 'no screen root');
        assert(root.getAttribute('data-sky-ink') === 'night', `the ink: ${root.getAttribute('data-sky-ink')}`);
        assert(root.style['--ch-sky-h'] === `calc(${INSETS} + 64px + ${UNDER})` && root.hasAttribute('data-sky-head'), `published: --ch-sky-h ${root.style['--ch-sky-h']}, data-sky-head ${root.getAttribute('data-sky-head')}`);
        // The header's box can no longer be read (a resize that fails): the band is the strip again and the title the page's
        broken = true;
        const ro = FakeResizeObserver.all.find((o) => [...o.observed].some((e) => e.localName === 'header'));
        assert(ro, 'no ResizeObserver on the header');
        ro.trigger();
        assert(root.style['--ch-sky-h'] === undefined && !root.hasAttribute('data-sky-head'), `after a failed publish: --ch-sky-h ${root.style['--ch-sky-h']}, data-sky-head ${root.getAttribute('data-sky-head')}`);
      } finally {
        m.unmount();
      }
      // A screen that opens while the box cannot be read never marks its header as on the sky
      const failing = await atClock(night, () => mount(page()));
      try {
        const root = screenRoot(failing.container);
        assert(root && root.style['--ch-sky-h'] === undefined && !root.hasAttribute('data-sky-head'), `opened failing: --ch-sky-h ${root?.style['--ch-sky-h']}, data-sky-head ${root?.getAttribute('data-sky-head')}`);
      } finally {
        failing.unmount();
      }
    } finally {
      FakeElement.prototype.getBoundingClientRect = realRect;
      FakeElement.layout = null;
      fakeWindow.ResizeObserver = undefined;
      fakeWindow.getComputedStyle = realGcs;
      fakeWindow.Telegram = undefined;
    }
    const logged = skyLogs.splice(before);
    assert(logged.length >= 2 && logged.every((l) => l.startsWith("[sky] the band's height could not be published")), `the failures' log lines: ${show(logged)}`);
    // Every rule of the sky's sheet that paints the header is scoped to a root whose band reaches under it
    const headRules = cssBlocks(SKY_CSS).flatMap(([prelude]) => prelude.split(',').map((s) => s.trim())).filter((s) => s.includes('.ch-screen-head'));
    assert(headRules.length >= 3, `the header's rules: ${show(headRules)}`);
    const loose = headRules.filter((s) => !s.startsWith(`${ON_SKY} `));
    assert(loose.length === 0, `the header takes the sky's ink with no band under it: ${show(loose)}`);
  });

  // ---- fallback-sky ----
  await check('fallback-sky: a page that is not the person\'s own (AppScreen fallbackSky) draws the fallback day and never reads the stored times, though the device holds them; the person\'s own screen still does', async () => {
    store();
    const saved = fakeWindow.localStorage as Row;
    let reads = 0;
    fakeWindow.localStorage = {
      ...saved,
      getItem: (k: string) => {
        if (k === SKY_STORAGE_KEY) reads++;
        return saved.getItem(k);
      },
    };
    const now = at(`${DAY}T09:00:40`);
    const fallback = skyAt(minuteOf(now), null, null);
    const own = skyAt(minuteOf(now), TIMES, TLV);
    assert(gradient(fallback.stops) !== gradient(own.stops), 'the fallback and the stored day agree here: a weak check');
    const { calls } = telegram();
    const m = await atClock(now, () => mount(inIntl('en', createElement(Screen, { fallbackSky: true }, createElement('p', null, 'x')))));
    try {
      const band = bands(m.container)[0];
      assert(band.style.backgroundImage === gradient(fallback.stops), `the band ${band.style.backgroundImage}, want the fallback ${gradient(fallback.stops)}`);
      assert(screenRoot(m.container)?.getAttribute('data-sky-ink') === fallback.ink, 'the fallback ink');
      assert(calls.includes(`setHeaderColor(${fallback.top})`), `Telegram's header: ${show(calls.filter((c) => c.startsWith('set')))}`);
      assert(reads === 0, `the stored times were read ${reads} times`);
    } finally {
      m.unmount();
    }
    // The card a connect page draws without its parameter passes it on to its own AppScreen
    const card = await atClock(now, () => mount(inIntl('en', createElement(MissingParameterCard, { fallbackSky: true }))));
    try {
      assert(bands(card.container)[0]?.style.backgroundImage === gradient(fallback.stops), `the missing-parameter card: ${bands(card.container)[0]?.style.backgroundImage}`);
      assert(reads === 0, `the card read the stored times ${reads} times`);
    } finally {
      card.unmount();
    }
    // The person's own screen on the same device reads them
    const mine = await atClock(now, () => mount(inIntl('en', createElement(Screen, {}, createElement('p', null, 'x')))));
    try {
      assert(bands(mine.container)[0].style.backgroundImage === gradient(own.stops), 'the own screen does not draw the stored day');
      assert(reads > 0, 'the own screen did not read the store');
    } finally {
      mine.unmount();
      fakeWindow.localStorage = saved;
      fakeWindow.Telegram = undefined;
    }
  });

  // ---- own-sky ----
  await check('own-sky: an AppScreen given its own times draws them, the fallback day while they are null, and another city\'s when they change; the device\'s stored times are neither read nor listened to, though they are there and change', async () => {
    store();
    const saved = fakeWindow.localStorage as Row;
    let reads = 0;
    fakeWindow.localStorage = { ...saved, getItem: (k: string) => (k === SKY_STORAGE_KEY ? (reads++, saved.getItem(k)) : saved.getItem(k)) };
    const listened: string[] = [];
    const realListen = fakeWindow.addEventListener;
    fakeWindow.addEventListener = (type: string, ...rest: unknown[]) => (listened.push(type), realListen?.call(fakeWindow, type, ...rest));
    const now = at(`${DAY}T09:00:40`);
    // Another city's day, hours later than the stored one's
    const later = (h: number) => Object.fromEntries(Object.entries(TIMES).map(([k, v]) => [k, v === null ? null : v + h * 3_600_000])) as typeof TIMES;
    const want = (times: typeof TIMES | null) => gradient(skyAt(minuteOf(now), times, times && TLV).stops);
    assert(new Set([want(null), want(TIMES), want(later(3)), want(later(7))]).size === 4, 'two of the days agree here: a weak check');
    const { calls } = telegram();
    const el = (ownSky: { times: typeof TIMES; zone: string } | null) => inIntl('en', createElement(Screen, { ownSky }, createElement('p', null, 'x')));
    const m = await atClock(now, () => mount(el(null)));
    try {
      const band = () => bands(m.container)[0].style.backgroundImage;
      assert(band() === want(null), `no times yet: ${band()}`);
      for (const h of [3, 7]) {
        const ownSky = { times: later(h), zone: TLV };
        await atClock(now, () => m.render(el(ownSky)));
        assert(band() === want(ownSky.times), `${h} hours later: ${band()}`);
        assert(calls.at(-1) !== undefined && calls.includes(`setHeaderColor(${skyAt(minuteOf(now), ownSky.times, TLV).top})`), `Telegram's header: ${show(calls)}`);
      }
      assert(reads === 0 && !listened.includes('storage'), `the store: read ${reads} times, listened to ${show(listened)}`);
    } finally {
      m.unmount();
      fakeWindow.localStorage = saved;
      fakeWindow.addEventListener = realListen;
      fakeWindow.Telegram = undefined;
    }
  });

  // ---- fallback-pages ----
  await check('fallback-pages: every screen of the connect pages and invite passes fallbackSky (an AppScreen, or a card that draws one), and no other page does', () => {
    const SCREENS = ['AppScreen', 'MissingParameterCard', 'NotFoundCard', 'PageLoader', 'PageGate'] as const;
    const notOwn = ['app/(connect)', 'app/[locale]/(app)/invite'];
    const tags = notOwn.flatMap((dir) => tsxFiles(dir)).flatMap((file) => openingTags(fs.readFileSync(path.join(ROOT, file), 'utf8'), SCREENS).map((t) => ({ file, ...t })));
    assert(tags.length >= 12, `the screens found: ${tags.length}`);
    const missing = tags.filter((t) => !/\sfallbackSky\b/.test(t.tag)).map((t) => `${t.file}: ${t.tag.slice(0, 80)}`);
    assert(missing.length === 0, `screens that read the person's stored sky: ${show(missing)}`);
    // Only those pages, and the two components that take the prop, name it
    const own = [...tsxFiles('app'), ...tsxFiles('components')].filter((f) => !notOwn.some((d) => f.startsWith(`${d}/`)));
    const named = own.filter((f) => /\bfallbackSky\b/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    assert(show(named.sort()) === show(['components/app-ui/AppScreen.tsx', 'components/app-ui/StateCard.tsx']), `fallbackSky outside the pages that are not the person's own: ${show(named)}`);
  });

  // ---- boundary ----
  await check('boundary: the sky\'s modules (src/lib/sky) import nothing from components/ (the band\'s sheet reads the model, never the reverse); the top insets are the model\'s', async () => {
    const dir = path.join(ROOT, 'src/lib/sky');
    const bad = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
      .flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((x) => `${f}: ${x[1]}`))
      .filter((s) => /(^|[\s/@])components\//.test(s));
    assert(bad.length === 0, `src/lib/sky imports from components/: ${show(bad)}`);
    const model = (await import('../src/lib/sky/sky')) as Row;
    assert(model.SKY_TOP_INSETS === INSETS, `the model's top insets: ${show(model.SKY_TOP_INSETS)}`);
  });

  // ---- stops ----
  await check('stops: the band carries the stored sky\'s three stops (a night and a day minute), the root its ink, the band is aria-hidden; Telegram\'s header takes the sky\'s top, and again when the sky moves', async () => {
    store();
    for (const [wall, ink] of [['03:00:20', 'night'], ['08:00:20', 'day']] as const) {
      const now = at(`${DAY}T${wall}`);
      const want = skyAt(minuteOf(now), TIMES, TLV);
      assert(want.ink === ink, `the model's ink at ${wall}: ${want.ink}`);
      const { calls } = telegram();
      const m = await atClock(now, () => mount(inIntl('he', createElement(Screen, {}, createElement('p', null, 'x')))));
      try {
        const root = screenRoot(m.container);
        const band = bands(m.container)[0];
        assert(root && band, 'the root and the band');
        assert(band.style.backgroundImage === gradient(want.stops), `${wall}: the band ${band.style.backgroundImage}, want ${gradient(want.stops)}`);
        assert(band.getAttribute('aria-hidden') === 'true', `${wall}: aria-hidden ${band.getAttribute('aria-hidden')}`);
        assert(root.getAttribute('data-sky-ink') === ink, `${wall}: data-sky-ink ${root.getAttribute('data-sky-ink')}`);
        assert(calls.includes(`setHeaderColor(${want.top})`), `${wall}: Telegram's header: ${show(calls.filter((c) => c.startsWith('set')))}`);
      } finally {
        m.unmount();
        fakeWindow.Telegram = undefined;
      }
    }
    // The sky moves while the screen is open: a return from the background (activated) draws the new one and tells Telegram once
    const { calls, tg } = telegram();
    let clock = at(`${DAY}T06:30:00`);
    await atClock(() => clock, async () => {
      const m = mount(inIntl('en', createElement(Screen, {}, createElement('p', null, 'x'))));
      try {
        const before = skyAt(minuteOf(clock), TIMES, TLV);
        assert(before.ink === 'night', 'before sunrise');
        calls.length = 0;
        clock = at(`${DAY}T06:40:00`);
        const after = skyAt(minuteOf(clock), TIMES, TLV);
        act(() => ((tg.eventHandlers.activated ?? []) as (() => void)[]).forEach((h) => h()));
        const band = bands(m.container)[0];
        assert(band.style.backgroundImage === gradient(after.stops), `after the move: ${band.style.backgroundImage}`);
        assert(screenRoot(m.container)?.getAttribute('data-sky-ink') === 'day', 'the ink after sunrise');
        const headers = calls.filter((c) => c.startsWith('setHeaderColor'));
        assert(show(headers) === show([`setHeaderColor(${after.top})`]), `one header call with the new top: ${show(headers)}`);
      } finally {
        m.unmount();
      }
    });
    fakeWindow.Telegram = undefined;
    // The ink's tokens are SKY_INK's, written on the root by its data-sky-ink
    for (const ink of ['day', 'night'] as const) {
      const body = rule(SKY_CSS, `.ch-screen[data-sky-ink='${ink}']`);
      const I = SKY_INK[ink];
      for (const [token, value] of [['--ch-sky-text', I.text], ['--ch-sky-text2', I.text2], ['--ch-sky-round', I.round], ['--ch-sky-plus-bg', I.plusBg], ['--ch-sky-plus-fg', I.plusFg]]) {
        assert(body.includes(`${token}: ${value};`), `${ink}: ${token} is not ${value}: ${body}`);
      }
    }
  });

  // ---- no-store ----
  await check('no-store: with nothing stored the band draws the fallback day (in the device zone)', async () => {
    noStore();
    telegram();
    const now = at(`${DAY}T09:00:40`);
    const want = skyAt(minuteOf(now), null, null);
    const m = await atClock(now, () => mount(inIntl('en', createElement(Screen, {}, createElement('p', null, 'x')))));
    try {
      const band = bands(m.container)[0];
      assert(band.style.backgroundImage === gradient(want.stops), `the band ${band.style.backgroundImage}, want ${gradient(want.stops)}`);
      assert(screenRoot(m.container)?.getAttribute('data-sky-ink') === want.ink, 'the fallback ink');
      // Not the stored day's (the fallback's morning is not Tel Aviv's)
      assert(gradient(want.stops) !== gradient(skyAt(minuteOf(now), TIMES, TLV).stops), 'the fallback and the stored day agree here: a weak check');
    } finally {
      m.unmount();
      fakeWindow.Telegram = undefined;
    }
  });

  // ---- one-band ----
  await check('one-band: a screen with a header, cards and an open sheet draws one band, and the not-found card one; the server draws one with no colour and no ink, the page\'s own ink under the title', async () => {
    store();
    telegram();
    const full = inIntl(
      'en',
      createElement(
        Screen,
        { ground: 'grouped' },
        createElement(ScreenHeader, { title: 'Settings', backLabel: 'Back', onBack: () => undefined }),
        createElement('section', { className: 'ch-form-card' }, 'card'),
        createElement(Sheet, { label: 'Sheet', onClose: () => undefined, closeLabel: 'Close' }, createElement('p', null, 'in the sheet')),
      ),
    );
    const m = await atClock(at(`${DAY}T12:00:00`), () => mount(full));
    try {
      assert(bands(m.container).length === 1, `${bands(m.container).length} bands with a sheet open`);
    } finally {
      m.unmount();
    }
    const card = await atClock(at(`${DAY}T12:00:00`), () => mount(inIntl('en', createElement(NotFoundCard))));
    try {
      assert(bands(card.container).length === 1, `${bands(card.container).length} bands on a state card`);
    } finally {
      card.unmount();
      fakeWindow.Telegram = undefined;
    }
    const html = renderToString(full);
    assert((html.match(/class="ch-sky-band"/g) ?? []).length === 1, `the server's bands: ${(html.match(/class="ch-sky-band"/g) ?? []).length}`);
    const bandTag = /<div class="ch-sky-band"[^>]*>/.exec(html)?.[0] ?? '';
    assert(bandTag.includes('aria-hidden="true"') && !bandTag.includes('style='), `the server's band: ${bandTag}`);
    const rootTag = /<div class="ch-app[^>]*>/.exec(html)?.[0] ?? '';
    assert(rootTag && !rootTag.includes('data-sky-ink'), `the server wrote an ink: ${rootTag}`);
    // With no ink the --ch-sky-* tokens are the page's own (the title reads on the ground, as before the sky)
    const base = rule(SKY_CSS, '.ch-screen');
    for (const [token, value] of [['--ch-sky-text', 'var(--ch-text)'], ['--ch-sky-text2', 'var(--ch-muted)'], ['--ch-sky-round', 'var(--ch-surface)'], ['--ch-sky-plus-bg', 'var(--ch-button)'], ['--ch-sky-plus-fg', 'var(--ch-button-text)']]) {
      assert(base.includes(`${token}: ${value};`), `with no ink ${token} is not ${value}: ${base}`);
    }
    // AppScreen draws the sky's sheet after the theme and the screen
    const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((x) => x[1]);
    assert(styles.length >= 3 && styles.some((s) => s.includes('.ch-sky-band')), 'the sky\'s sheet is not drawn');
  });

  // ---- no-sky ----
  await check('no-sky: before the client knows the sky (the server, a hydration), Telegram gets the page\'s ground and no header colour', async () => {
    const { calls } = telegram('7.10');
    function Probe() {
      useTelegramTheme('plain', null);
      return null;
    }
    const m = mount(createElement(Probe));
    try {
      const colours = calls.filter((c) => /^set\w+Color\(/.test(c));
      assert(show(colours) === show(['setBackgroundColor(#FCF9FB)', 'setBottomBarColor(#FCF9FB)']), `the calls: ${show(colours)}`);
    } finally {
      m.unmount();
      fakeWindow.Telegram = undefined;
    }
  });

  // ---- css ----
  await check('css: the sky\'s sheet passes the lint (no size under 11 px, logical properties, no hover, colours in token blocks)', () => {
    const problems = lintCss(SKY_CSS);
    assert(problems.length === 0, show(problems));
  });

  await check('React logged no warning, and the sky none outside head-ink', () => {
    assert(reactWarnings.length === 0, show(reactWarnings.slice(0, 5)));
    assert(skyLogs.length === 0, show(skyLogs.slice(0, 5)));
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
