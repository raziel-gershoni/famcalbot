// Smoke test for the sky on every screen (spec 2026-12-21-sky-revamp-design.md §6.2 and §6.3; plan Task 5): the band
// AppScreen draws at the top of every screen (components/app-ui/SkyBand.tsx, components/app-ui/sky-css.ts), the minute
// ticker that moves it (src/lib/sky/use-sky.ts) and the height ScreenHeader gives it.
//
// - ticker: one timer, armed to the next whole minute; none while the page is hidden; a return (visibilitychange,
//   Telegram's activated) recomputes at once and arms one again; unmount lets go of the timer and both listeners; the
//   server knows no clock.
// - every-screen: a bare AppScreen (the loader) draws one band, absolute at the screen's top, behind its content,
//   var(--ch-sky-h) high and the two top insets (a strip behind Telegram's buttons) by default.
// - screen-band: ScreenHeader puts its bottom edge (from the screen's top, the insets in CSS) on the root as --ch-sky-h,
//   follows its own resize, and takes it back when it goes; its title and back button read the sky's ink.
// - stops: the band carries the stored sky's three stops, the root its ink (data-sky-ink and the --ch-sky-* tokens), the
//   band is aria-hidden and takes no taps, and Telegram's header takes the sky's top, again when the sky moves.
// - no-store: with nothing stored the band draws the fallback day.
// - one-band: a screen with a header, a card and a sheet draws exactly one band; the server's markup has one too, with no
//   colour and no ink (the client's first render matches it), and the page's own ink under the title.
// - no-sky: before the client knows the sky, Telegram gets the page's ground and no header colour.
// - css: the sky's sheet passes the CSS lint; the ink tokens are SKY_INK's.
// React must log no warning. No network, no DB, no Redis.
//
// Run with the fake env (no dotenv):
//   npx tsx scripts/smoke-sky-band.ts

import fs from 'fs';
import path from 'path';
import { act, createElement, type ComponentProps, type ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { lintCss } from './lib/css-lint';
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

const messages: Record<string, Row> = {
  en: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/en.json'), 'utf8')),
  he: JSON.parse(fs.readFileSync(path.join(ROOT, 'messages/he.json'), 'utf8')),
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
  const { NotFoundCard } = await import('../components/app-ui/StateCard');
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

  // ---- screen-band ----
  await check('screen-band: ScreenHeader puts its bottom edge on the root as --ch-sky-h (the insets in CSS, its own part in px), follows its resize, and takes it back when it goes; its title and back button read the sky\'s ink', async () => {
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
      assert(root.style['--ch-sky-h'] === `calc(${INSETS} + 64px)`, `--ch-sky-h: ${root.style['--ch-sky-h']}`);
      // The title grows (a font, a rotation): the ResizeObserver puts the new edge
      headerBottom = 93 + 80.4;
      const ro = FakeResizeObserver.all.find((o) => [...o.observed].some((e) => e.localName === 'header'));
      assert(ro, 'no ResizeObserver on the header');
      ro.trigger();
      assert(root.style['--ch-sky-h'] === `calc(${INSETS} + 81px)`, `after the resize: ${root.style['--ch-sky-h']}`);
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
    assert(/color:\s*var\(--ch-sky-text\);/.test(rule(SKY_CSS, '.ch-screen-head')), `the title's ink: ${rule(SKY_CSS, '.ch-screen-head')}`);
    assert(/color:\s*var\(--ch-sky-text\);/.test(rule(SKY_CSS, '.ch-screen-head .ch-icon-btn')), "the back button's ink");
    assert(/outline-color:\s*var\(--ch-sky-text\);/.test(rule(SKY_CSS, '.ch-screen-head .ch-icon-btn:focus-visible')), "the back button's focus ring on the sky");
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
