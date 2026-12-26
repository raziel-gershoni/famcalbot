// Smoke test for the calendar home's Telegram calls (src/lib/telegram-ui.ts, spec §7.1
// Look and §7.6), and the SDK members they need in src/types/telegram-webapp.d.ts.
//
// - useTelegramBackButton(active, onBack): hide() on mount, since the client keeps the
//   button across reloads; while active, one handler and show(); whenever it stops
//   being needed (inactive, unmount), offClick(that handler) and hide().
// - useTelegramTheme(ground, skyTop): setHeaderColor(<the sky's top hex>), setBackgroundColor(<the page's ground hex>) and, from
//   7.10, setBottomBarColor(<the ground>) on mount and on every themeChanged; a new skyTop asks the header only; no colour
//   call below 6.9; the scheme follows Telegram's colorScheme inside
//   Telegram and prefers-color-scheme in a browser.
// - onTelegramEvent and openExternalLink, for the home's foreground refetch and
//   "Open in Google Calendar".
// - startTelegramView() (spec 2026-12-21-fullscreen-no-swipe): ready, expand, swipe-down off
//   (Bot API 7.7) at every start and never back on, then on a phone (ios, android, android_x)
//   at 8.0 one fullscreen request per launch; no other file calls Telegram's swipe or
//   fullscreen methods. releaseTelegramControls(), before a reload: the BackButton let go.
// Every SDK call newer than 6.0 is gated with isVersionAtLeast (ready() and expand() are 6.0's own), and every call is
// wrapped in try/catch: a 6.0 client,
// a browser (the SDK defines Telegram.WebApp there too, at 6.0) or a throwing method
// never breaks the page.
//
// The hooks run in real React (react-dom/client with act), mounted into a fake container
// that renders nothing. Faked at the boundaries: the browser window (just enough DOM for
// React to mount a component that renders null) and the Telegram SDK (records every
// call, keeps event handlers as the SDK does). No network.
//
// Check #1 is compile-time: tsc fails on it until the d.ts additions land.
//
// Run with the fake env from the task brief (no dotenv):
//   npx tsx scripts/smoke-telegram-ui.ts

import fs from 'fs';
import path from 'path';
import Module, { createRequire } from 'module';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const ROOT = path.resolve(__dirname, '..');
const nodeRequire = createRequire(__filename);

/** What telegram-ui sent to Sentry: its error-capture is served from the module cache before anything loads the real one. */
const reports: { message: string; context: string; extra: Row }[] = [];
{
  const filename = path.join(ROOT, 'src/lib/error-capture.ts');
  const ModuleClass = Module as unknown as new (id: string) => Row;
  const mod = new ModuleClass(filename);
  Object.assign(mod, {
    filename,
    loaded: true,
    exports: {
      captureWarning: (message: string, context: string, extra: Row = {}) => void reports.push({ message, context, extra }),
      captureError: (error: unknown, context: string, extra: Row = {}) => void reports.push({ message: String(error), context, extra }),
      captureInfo: () => undefined,
    },
  });
  (Module as unknown as { _cache: Row })._cache[filename] = mod;
}
/** The reports, once the queued work has run (a report loads error-capture with import() first). */
async function reportsNow() {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  return reports.splice(0);
}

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

const show = (value: unknown) => JSON.stringify(value);
const load = (rel: string): Promise<Row> => import(path.join(ROOT, rel));
const ui = () => load('src/lib/telegram-ui.ts');

const INIT_DATA = 'query_id=AAE&user=%7B%22id%22%3A5550001%7D&auth_date=1792000000&hash=abc';

// ---- Compile-time: the SDK members the home uses are typed (spec §7.6) ----

function typedMembers(tg: TelegramWebApp): unknown[] {
  const event: TelegramWebAppEventType = 'activated';
  const fullscreenEvents: TelegramWebAppEventType[] = ['fullscreenChanged', 'fullscreenFailed'];
  const inset: TelegramWebAppSafeAreaInset = tg.safeAreaInset;
  return [
    tg.requestFullscreen,
    tg.exitFullscreen,
    tg.isFullscreen,
    fullscreenEvents,
    tg.isVersionAtLeast('8.0'),
    tg.disableVerticalSwipes,
    tg.enableVerticalSwipes,
    tg.onEvent,
    tg.offEvent,
    event,
    inset.top + inset.bottom + inset.left + inset.right,
    tg.contentSafeAreaInset.top,
    tg.themeParams.section_bg_color,
    tg.themeParams.section_header_text_color,
    tg.themeParams.section_separator_color,
    tg.themeParams.subtitle_text_color,
    tg.BackButton.offClick,
    tg.openLink,
  ];
}

// ---- The fake window: one object for the whole run (react-dom reads it when loaded) ----

const g = globalThis as Row;
const noop = () => undefined;
const fakeDocument: Row = {
  nodeType: 9,
  activeElement: null,
  documentElement: {},
  addEventListener: noop,
  removeEventListener: noop,
  createElement: () => ({ setAttribute: noop, style: {} }),
};
const fakeWindow: Row = {
  document: fakeDocument,
  HTMLIFrameElement: class {},
  addEventListener: noop,
  removeEventListener: noop,
  location: { hash: '' },
  sessionStorage: { getItem: () => null, setItem: noop },
};
fakeDocument.defaultView = fakeWindow;
g.window = fakeWindow;
g.document = fakeDocument;
g.IS_REACT_ACT_ENVIRONMENT = true;

const React = nodeRequire('react');
const { createRoot } = nodeRequire('react-dom/client');
const { renderToString } = nodeRequire('react-dom/server');

/** A React root in a container that never gets a DOM node (the probes render null). */
function mount(element: unknown) {
  const container: Row = {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: fakeDocument,
    firstChild: null,
    childNodes: [],
    textContent: '',
    addEventListener: noop,
    removeEventListener: noop,
    removeChild: noop,
  };
  const root = createRoot(container);
  React.act(() => root.render(element));
  return {
    render: (next: unknown) => React.act(() => root.render(next)),
    unmount: () => React.act(() => root.unmount()),
  };
}

const act = (fn: () => void) => React.act(fn);

/** Bot API versions compared as the SDK does: part by part, missing parts 0. */
function versionAtLeast(have: string, want: string): boolean {
  const a = have.split('.').map(Number);
  const b = want.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

/**
 * A fake Telegram.WebApp that records every call (handlers as fn1, fn2… so offClick can
 * be matched to its onClick) and keeps event handlers in a set per event, as the SDK
 * does. Methods named in `throwOn` throw after recording. Its isVerticalSwipesEnabled is
 * a getter that counts the read and throws: the home must never read it (spec §7.6).
 * `swipes()` is what the calls left them at (null before any call).
 */
function fakeTelegram(o: { version: string; initData?: string; colorScheme?: 'light' | 'dark'; throwOn?: string[]; platform?: string; isFullscreen?: boolean }) {
  const calls: string[] = [];
  let swipes: boolean | null = null;
  let flagReads = 0;
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  const ids = new Map<unknown, string>();
  const label = (a: unknown) => {
    if (typeof a !== 'function') return String(a);
    if (!ids.has(a)) ids.set(a, `fn${ids.size + 1}`);
    return ids.get(a) as string;
  };
  const on = (type: string, h: () => void) => {
    if (!handlers.has(type)) handlers.set(type, new Set());
    handlers.get(type)?.add(h);
  };
  const off = (type: string, h: () => void) => handlers.get(type)?.delete(h);
  const rec = (name: string, effect?: (...args: Row[]) => void) => (...args: Row[]) => {
    calls.push(`${name}(${args.map(label).join(',')})`);
    if (o.throwOn?.includes(name)) throw new Error(`${name} threw`);
    effect?.(...args);
  };
  const webApp: Row = {
    initData: o.initData ?? INIT_DATA,
    initDataUnsafe: {},
    version: o.version,
    platform: o.platform ?? 'unknown',
    isFullscreen: o.isFullscreen ?? false,
    colorScheme: o.colorScheme ?? 'light',
    ready: rec('ready'),
    expand: rec('expand'),
    requestFullscreen: rec('requestFullscreen'),
    isVersionAtLeast: (v: string) => versionAtLeast(o.version, v),
    setHeaderColor: rec('setHeaderColor'),
    setBackgroundColor: rec('setBackgroundColor'),
    setBottomBarColor: rec('setBottomBarColor'),
    onEvent: rec('onEvent', (type, h) => on(String(type), h as unknown as () => void)),
    offEvent: rec('offEvent', (type, h) => off(String(type), h as unknown as () => void)),
    openLink: rec('openLink'),
    enableVerticalSwipes: rec('enableVerticalSwipes', () => { swipes = true; }),
    disableVerticalSwipes: rec('disableVerticalSwipes', () => { swipes = false; }),
    BackButton: {
      isVisible: false,
      onClick: rec('BackButton.onClick', h => on('backButtonClicked', h as unknown as () => void)),
      offClick: rec('BackButton.offClick', h => off('backButtonClicked', h as unknown as () => void)),
      show: rec('BackButton.show', () => { webApp.BackButton.isVisible = true; }),
      hide: rec('BackButton.hide', () => { webApp.BackButton.isVisible = false; }),
    },
  };
  Object.defineProperty(webApp, 'isVerticalSwipesEnabled', {
    get() {
      flagReads++;
      throw new Error('isVerticalSwipesEnabled was read');
    },
  });
  return {
    webApp,
    calls,
    fire: (type: string, ...args: unknown[]) => [...(handlers.get(type) ?? [])].forEach(h => h(...args)),
    count: (type: string) => handlers.get(type)?.size ?? 0,
    swipes: () => swipes,
    flagReads: () => flagReads,
  };
}

/** A fake prefers-color-scheme query whose `matches` can change, with its listeners. */
function fakeMatchMedia(dark: boolean) {
  const listeners = new Set<() => void>();
  const query: Row = {
    matches: dark,
    addEventListener: (_t: string, l: () => void) => listeners.add(l),
    removeEventListener: (_t: string, l: () => void) => listeners.delete(l),
  };
  return {
    matchMedia: (q: string) => {
      assert(q === '(prefers-color-scheme: dark)', `matchMedia(${q})`);
      return query;
    },
    set: (next: boolean) => {
      query.matches = next;
      listeners.forEach(l => l());
    },
    count: () => listeners.size,
  };
}

/** Runs fn with this Telegram SDK (null: none), launch hash and matchMedia; console.warn collected. */
async function withEnv(
  o: { webApp?: Row | null; hash?: string; matchMedia?: (q: string) => Row; storage?: Row },
  fn: (warnings: string[]) => void | Promise<void>
) {
  const warnings: string[] = [];
  const prevWarn = console.warn;
  if (o.webApp) fakeWindow.Telegram = { WebApp: o.webApp };
  else delete fakeWindow.Telegram;
  fakeWindow.location = { hash: o.hash ?? '' };
  fakeWindow.sessionStorage = o.storage ?? { getItem: () => null, setItem: noop };
  delete fakeWindow.__tgFullscreenAsked; // a new page load: its own memory starts empty
  delete fakeWindow.__launch; // and so does what it remembers of a launch without the SDK (read-init-data.ts)
  if (o.matchMedia) fakeWindow.matchMedia = o.matchMedia;
  else delete fakeWindow.matchMedia;
  delete fakeWindow.open;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(a => (a instanceof Error ? a.message : String(a))).join(' '));
  };
  try {
    await fn(warnings);
  } finally {
    console.warn = prevWarn;
    delete fakeWindow.Telegram;
    delete fakeWindow.matchMedia;
    delete fakeWindow.open;
    fakeWindow.location = { hash: '' };
    fakeWindow.sessionStorage = { getItem: () => null, setItem: noop };
    delete fakeWindow.__tgFullscreenAsked;
    delete fakeWindow.__launch;
  }
}

/** A sessionStorage that keeps what is set, as a launch's does (a reload or another page keeps it). */
function launchStorage() {
  const kept = new Map<string, string>();
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, String(v)) };
}

async function main() {
  const { useTelegramBackButton, useTelegramTheme, releaseTelegramControls, startTelegramView } = await ui().catch(() => ({} as Row));

  function BackProbe(props: { active: boolean; onBack: () => void }) {
    useTelegramBackButton(props.active, props.onBack);
    return null;
  }
  const back = (active: boolean, onBack: () => void) => React.createElement(BackProbe, { active, onBack });


  // The sky's top and the pages' grounds, written out here (tokens: light #FCF9FB, grouped light #F4ECF3, dark #1D1736)
  const SKY = '#E9C3D9';
  function ThemeProbe(props: { seen: string[]; sky?: string; ground?: 'plain' | 'grouped' }) {
    props.seen.push(useTelegramTheme(props.ground ?? 'plain', props.sky ?? SKY));
    return null;
  }

  await check('#1 [types] isVersionAtLeast, vertical swipes, fullscreen (Bot API 8.0), onEvent/offEvent, the safe-area insets and the section colours are typed', () => {
    const typed = typedMembers({
      isVersionAtLeast: () => true,
      safeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
      contentSafeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
      themeParams: {},
      BackButton: {},
    } as unknown as TelegramWebApp);
    assert(typed.length === 18, `${typed.length} members`);
  });

  await check('#2 BackButton (8.0 client): mounted inactive it only hides; active, one handler and show(); a tap calls onBack', async () => {
    await ui();
    const tg = fakeTelegram({ version: '8.0' });
    await withEnv({ webApp: tg.webApp }, () => {
      const taps: string[] = [];
      const view = mount(back(false, () => taps.push('a')));
      assert(show(tg.calls) === show(['BackButton.hide()']), `mounted inactive: ${show(tg.calls)}`);
      view.render(back(true, () => taps.push('a')));
      assert(show(tg.calls.slice(1)) === show(['BackButton.onClick(fn1)', 'BackButton.show()']), `active: ${show(tg.calls)}`);
      assert(tg.webApp.BackButton.isVisible && tg.count('backButtonClicked') === 1, `visible ${tg.webApp.BackButton.isVisible}, ${tg.count('backButtonClicked')} handlers`);
      act(() => tg.fire('backButtonClicked'));
      assert(show(taps) === show(['a']), `taps ${show(taps)}`);
      view.unmount();
    });
  });

  await check('#3 BackButton: a new onBack on re-render is used without re-registering; inactive → offClick(that handler), hide(), and a tap reaches nobody', async () => {
    await ui();
    const tg = fakeTelegram({ version: '7.10' });
    await withEnv({ webApp: tg.webApp }, () => {
      const taps: string[] = [];
      const view = mount(back(true, () => taps.push('first')));
      const before = tg.calls.length;
      view.render(back(true, () => taps.push('second')));
      assert(tg.calls.length === before, `re-render called ${show(tg.calls.slice(before))}`);
      act(() => tg.fire('backButtonClicked'));
      assert(show(taps) === show(['second']), `taps ${show(taps)}`);
      view.render(back(false, () => taps.push('third')));
      assert(show(tg.calls.slice(before)) === show(['BackButton.offClick(fn1)', 'BackButton.hide()']), `inactive: ${show(tg.calls)}`);
      assert(!tg.webApp.BackButton.isVisible && tg.count('backButtonClicked') === 0, 'still shown or still registered');
      act(() => tg.fire('backButtonClicked'));
      assert(show(taps) === show(['second']), `taps after: ${show(taps)}`);
      view.unmount();
    });
  });

  await check('#4 BackButton: mounted active → hide() first, then onClick + show(); unmount → offClick + hide()', async () => {
    await ui();
    const tg = fakeTelegram({ version: '6.1' });
    await withEnv({ webApp: tg.webApp }, () => {
      const view = mount(back(true, noop));
      assert(show(tg.calls) === show(['BackButton.hide()', 'BackButton.onClick(fn1)', 'BackButton.show()']), `mount: ${show(tg.calls)}`);
      view.unmount();
      assert(show(tg.calls.slice(3)) === show(['BackButton.offClick(fn1)', 'BackButton.hide()']), `unmount: ${show(tg.calls)}`);
      assert(!tg.webApp.BackButton.isVisible && tg.count('backButtonClicked') === 0, 'left shown or registered');
    });
  });

  await check('#5 BackButton under StrictMode (effects run twice): shown with exactly one handler; unmount leaves none', async () => {
    await ui();
    const tg = fakeTelegram({ version: '8.0' });
    await withEnv({ webApp: tg.webApp }, () => {
      const taps: string[] = [];
      const view = mount(React.createElement(React.StrictMode, null, back(true, () => taps.push('x'))));
      assert(tg.webApp.BackButton.isVisible && tg.count('backButtonClicked') === 1, `visible ${tg.webApp.BackButton.isVisible}, ${tg.count('backButtonClicked')} handlers: ${show(tg.calls)}`);
      act(() => tg.fire('backButtonClicked'));
      assert(show(taps) === show(['x']), `taps ${show(taps)}`);
      view.unmount();
      assert(!tg.webApp.BackButton.isVisible && tg.count('backButtonClicked') === 0, 'left shown or registered');
    });
  });

  await check('#6 BackButton on a 6.0 client and in a browser (SDK at 6.0, no initData): no SDK call at all; with no SDK nothing throws', async () => {
    await ui();
    for (const tg of [fakeTelegram({ version: '6.0' }), fakeTelegram({ version: '6.0', initData: '' })]) {
      await withEnv({ webApp: tg.webApp }, () => {
        const view = mount(back(false, noop));
        view.render(back(true, noop));
        view.render(back(false, noop));
        view.unmount();
        assert(tg.calls.length === 0, `${tg.webApp.initData ? '6.0 client' : 'browser'}: ${show(tg.calls)}`);
      });
    }
    await withEnv({ webApp: null }, () => {
      const view = mount(back(true, noop));
      view.render(back(false, noop));
      view.unmount();
    });
  });

  await check('#7 BackButton: a hide() that throws on mount still lets it show later; an offClick that throws still hides; both logged', async () => {
    await ui();
    const hides = fakeTelegram({ version: '8.0', throwOn: ['BackButton.hide'] });
    await withEnv({ webApp: hides.webApp }, warnings => {
      const view = mount(back(false, noop));
      view.render(back(true, noop));
      assert(hides.webApp.BackButton.isVisible, `not shown: ${show(hides.calls)}`);
      assert(warnings.some(w => w.includes('BackButton.hide threw')), `warnings ${show(warnings)}`);
      view.unmount();
    });
    const offs = fakeTelegram({ version: '8.0', throwOn: ['BackButton.offClick'] });
    await withEnv({ webApp: offs.webApp }, warnings => {
      const view = mount(back(true, noop));
      view.render(back(false, noop));
      assert(!offs.webApp.BackButton.isVisible, `still shown: ${show(offs.calls)}`);
      assert(warnings.some(w => w.includes('BackButton.offClick threw')), `warnings ${show(warnings)}`);
      view.unmount();
    });
  });

  await check('#8 theme (8.0 client): setHeaderColor(<sky hex>), setBackgroundColor(<ground hex>) and setBottomBarColor(<ground hex>) on mount; Telegram\'s colorScheme; themeChanged re-applies and re-renders; unmount unsubscribes', async () => {
    await ui();
    const tg = fakeTelegram({ version: '8.0', colorScheme: 'dark' });
    await withEnv({ webApp: tg.webApp }, () => {
      const seen: string[] = [];
      const view = mount(React.createElement(ThemeProbe, { seen }));
      const colours = () => tg.calls.filter(c => c.startsWith('set'));
      assert(show(colours()) === show([`setHeaderColor(${SKY})`, 'setBackgroundColor(#1D1736)', 'setBottomBarColor(#1D1736)']), `mount: ${show(tg.calls)}`);
      assert(seen[seen.length - 1] === 'dark', `scheme ${show(seen)}`);
      assert(tg.count('themeChanged') === 2, `${tg.count('themeChanged')} themeChanged handlers (colours + scheme)`);
      tg.webApp.colorScheme = 'light';
      act(() => tg.fire('themeChanged'));
      assert(seen[seen.length - 1] === 'light', `after themeChanged: ${show(seen)}`);
      assert(show(colours().slice(3)) === show([`setHeaderColor(${SKY})`, 'setBackgroundColor(#FCF9FB)', 'setBottomBarColor(#FCF9FB)']), `colours after themeChanged (the other ground): ${show(colours())}`);
      view.unmount();
      assert(tg.count('themeChanged') === 0, `${tg.count('themeChanged')} handlers left`);
    });
  });

  await check('#8b theme: two mounted users register their own handlers; the first unmount leaves the other re-applying the colours', async () => {
    await ui();
    const tg = fakeTelegram({ version: '8.0' });
    await withEnv({ webApp: tg.webApp }, () => {
      const a = mount(React.createElement(ThemeProbe, { seen: [] }));
      const b = mount(React.createElement(ThemeProbe, { seen: [] }));
      assert(tg.count('themeChanged') === 4, `${tg.count('themeChanged')} themeChanged handlers for two users (colours + scheme each)`);
      a.unmount();
      assert(tg.count('themeChanged') === 2, `${tg.count('themeChanged')} handlers after one unmount`);
      const before = tg.calls.filter(c => c.startsWith('set')).length;
      act(() => tg.fire('themeChanged'));
      const after = tg.calls.filter(c => c.startsWith('set')).slice(before);
      assert(show(after) === show([`setHeaderColor(${SKY})`, 'setBackgroundColor(#FCF9FB)', 'setBottomBarColor(#FCF9FB)']), `after the first unmount: ${show(after)}`);
      b.unmount();
      assert(tg.count('themeChanged') === 0, `${tg.count('themeChanged')} handlers left`);
    });
  });

  await check('#9 theme below 6.9 (6.0 and 6.8): no colour call (the scheme still follows colorScheme); a setHeaderColor that throws still lets setBackgroundColor run', async () => {
    await ui();
    const old = fakeTelegram({ version: '6.0', colorScheme: 'dark' });
    await withEnv({ webApp: old.webApp }, () => {
      const seen: string[] = [];
      const view = mount(React.createElement(ThemeProbe, { seen }));
      assert(!old.calls.some(c => c.startsWith('set')), `6.0: ${show(old.calls)}`);
      assert(seen[seen.length - 1] === 'dark', `6.0 scheme ${show(seen)}`);
      view.unmount();
    });
    const mid = fakeTelegram({ version: '6.8', colorScheme: 'dark' });
    await withEnv({ webApp: mid.webApp }, () => {
      const view = mount(React.createElement(ThemeProbe, { seen: [] }));
      assert(!mid.calls.some(c => c.startsWith('set')), `6.8: ${show(mid.calls)}`);
      view.unmount();
    });
    const throws = fakeTelegram({ version: '6.9', throwOn: ['setHeaderColor'] });
    await withEnv({ webApp: throws.webApp }, warnings => {
      const view = mount(React.createElement(ThemeProbe, { seen: [] }));
      assert(throws.calls.includes('setBackgroundColor(#FCF9FB)'), `after a throw: ${show(throws.calls)}`);
      assert(warnings.some(w => w.includes('setHeaderColor threw')), `warnings ${show(warnings)}`);
      view.unmount();
    });
  });

  await check('#8d theme: a new skyTop asks the header once and nothing else; a themeChanged re-applies the header with the latest sky; 7.0 has no bottom bar call, 7.10 has; a grouped light page\'s ground is the soft surface; no \'bg_color\' key is asked', async () => {
    await ui();
    const tg = fakeTelegram({ version: '7.10', colorScheme: 'light' });
    await withEnv({ webApp: tg.webApp }, () => {
      const seen: string[] = [];
      const view = mount(React.createElement(ThemeProbe, { seen, ground: 'grouped' }));
      const colours = () => tg.calls.filter(c => c.startsWith('set'));
      assert(show(colours()) === show([`setHeaderColor(${SKY})`, 'setBackgroundColor(#F4ECF3)', 'setBottomBarColor(#F4ECF3)']), `mount: ${show(colours())}`);
      tg.calls.length = 0;
      view.render(React.createElement(ThemeProbe, { seen, ground: 'grouped', sky: '#3B2C70' }));
      assert(show(colours()) === show(['setHeaderColor(#3B2C70)']), `a new sky: ${show(colours())}`);
      tg.calls.length = 0;
      view.render(React.createElement(ThemeProbe, { seen, ground: 'grouped', sky: '#3B2C70' }));
      assert(colours().length === 0, `the same sky again: ${show(colours())}`);
      tg.webApp.colorScheme = 'dark';
      act(() => tg.fire('themeChanged'));
      assert(show(colours()) === show(['setHeaderColor(#3B2C70)', 'setBackgroundColor(#1D1736)', 'setBottomBarColor(#1D1736)']), `themeChanged: ${show(colours())}`);
      assert(!tg.calls.some(c => /bg_color/.test(c)), `a theme key: ${show(tg.calls)}`);
      view.unmount();
    });
    const seven = fakeTelegram({ version: '7.0' });
    await withEnv({ webApp: seven.webApp }, () => {
      const view = mount(React.createElement(ThemeProbe, { seen: [] }));
      assert(show(seven.calls.filter(c => c.startsWith('set'))) === show([`setHeaderColor(${SKY})`, 'setBackgroundColor(#FCF9FB)']), `7.0: ${show(seven.calls)}`);
      view.unmount();
    });
  });

  await check('#8d2 the bottom bar gate compares segment by segment: a 7.9 client gets the header and background, no bottom bar (7.9 is below 7.10)', async () => {
    await ui();
    const tg = fakeTelegram({ version: '7.9' });
    await withEnv({ webApp: tg.webApp }, () => {
      const view = mount(React.createElement(ThemeProbe, { seen: [] }));
      const colours = tg.calls.filter(c => c.startsWith('set'));
      assert(colours.some(c => c.startsWith('setHeaderColor')) && colours.some(c => c.startsWith('setBackgroundColor')), `7.9: ${show(colours)}`);
      assert(!colours.some(c => c.startsWith('setBottomBarColor')), `7.9 bottom bar: ${show(colours)}`);
      view.unmount();
    });
  });

  await check('#8e theme in a browser (no initData): the <meta name="theme-color"> tags follow the sky\'s top, one is made when there is none, and unmounting restores or removes them; inside Telegram they are left alone', async () => {
    await ui();
    const metas: Row[] = [];
    const mk = (content: string) => ({
      content: content as string | null,
      parentNode: null as Row | null,
      setAttribute(k: string, v: string) { if (k === 'content') this.content = v; },
      getAttribute(k: string) { return k === 'content' ? this.content : null; },
      removeAttribute(k: string) { if (k === 'content') this.content = null; },
    });
    fakeDocument.querySelectorAll = () => ({ length: metas.length, forEach: (f: (m: Row) => void) => metas.forEach(f) });
    fakeDocument.createElement = () => mk('');
    const head = {
      appendChild: (m: Row) => { m.parentNode = head; metas.push(m); },
      removeChild: (m: Row) => { metas.splice(metas.indexOf(m), 1); m.parentNode = null; },
    };
    fakeDocument.head = head;
    try {
      await withEnv({}, () => {
        const view = mount(React.createElement(ThemeProbe, { seen: [] }));
        assert(metas.length === 1 && metas[0].content === SKY, `made: ${show(metas.map(m => m.content))}`);
        const own = mk('#000000');
        metas.push(own);
        view.render(React.createElement(ThemeProbe, { seen: [], sky: '#3B2C70' }));
        assert(metas.every(m => m.content === '#3B2C70'), `followed: ${show(metas.map(m => m.content))}`);
        view.unmount();
        assert(metas.length === 1 && metas[0] === own && own.content === '#000000', `left behind: ${show(metas.map(m => m.content))}`);
      });
      metas.length = 0;
      metas.push(mk('#222222'));
      await withEnv({}, () => {
        const view = mount(React.createElement(ThemeProbe, { seen: [] }));
        assert(metas[0].content === SKY, `painted: ${metas[0].content}`);
        view.unmount();
        assert(metas[0].content === '#222222', `restored: ${metas[0].content}`);
      });
      metas.length = 0;
      metas.push(mk('#111111'));
      const tg = fakeTelegram({ version: '8.0' });
      await withEnv({ webApp: tg.webApp }, () => {
        const view = mount(React.createElement(ThemeProbe, { seen: [] }));
        assert(metas[0].content === '#111111', `touched inside Telegram: ${metas[0].content}`);
        view.unmount();
      });
    } finally {
      delete fakeDocument.querySelectorAll;
      delete fakeDocument.createElement;
      delete fakeDocument.head;
    }
  });

  await check('#8f no theme key is left in the app\'s code: nothing hands Telegram \'bg_color\' or \'secondary_bg_color\' (only the launch script reads them, to write the variables)', () => {
    const root = path.join(__dirname, '..');
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(e.name) && !full.endsWith(path.join('src', 'lib', 'telegram-sdk.ts')) && !full.endsWith('telegram-webapp.d.ts')) {
          const code = fs.readFileSync(full, 'utf8').split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n');
          if (/['"`](?:secondary_)?bg_color['"`]/.test(code)) hits.push(path.relative(root, full));
        }
      }
    };
    for (const d of ['src', 'app', 'components']) walk(path.join(root, d));
    assert(hits.length === 0, `a theme key: ${show(hits)}`);
  });

  await check('#8c theme inside Telegram with no SDK (it did not load): the scheme is the launch theme\'s (--tg-color-scheme on <html>, written by LAUNCH_THEME_SCRIPT), not the device\'s; with no launch scheme, and in a browser, the device\'s', async () => {
    await ui();
    const root = fakeDocument.documentElement as Row;
    let launch = 'dark';
    root.style = { getPropertyValue: (name: string) => (name === '--tg-color-scheme' ? launch : '') };
    const scheme = async (hash: string, deviceDark: boolean) => {
      let last = '';
      await withEnv({ webApp: null, hash, matchMedia: fakeMatchMedia(deviceDark).matchMedia }, () => {
        const seen: string[] = [];
        const view = mount(React.createElement(ThemeProbe, { seen }));
        last = seen[seen.length - 1];
        view.unmount();
      });
      return last;
    };
    const telegram = '#tgWebAppData=query_id%3DAAE%26hash%3Dabc';
    try {
      const got = [await scheme(telegram, false)];
      launch = 'light';
      got.push(await scheme(telegram, true));
      launch = '';
      got.push(await scheme(telegram, true));
      launch = 'dark';
      got.push(await scheme('', false));
      assert(show(got) === show(['dark', 'light', 'dark', 'light']), `launch dark/device light, launch light/device dark, no launch/device dark, browser: ${show(got)}`);
    } finally {
      delete root.style;
    }
  });

  await check('#10 theme in a browser (SDK at 6.0, no initData): prefers-color-scheme and its changes, never Telegram\'s colorScheme; unmount removes the listener', async () => {
    await ui();
    const tg = fakeTelegram({ version: '6.0', initData: '', colorScheme: 'dark' });
    const media = fakeMatchMedia(false);
    await withEnv({ webApp: tg.webApp, matchMedia: media.matchMedia }, () => {
      const seen: string[] = [];
      const view = mount(React.createElement(ThemeProbe, { seen }));
      assert(seen[seen.length - 1] === 'light', `browser light: ${show(seen)}`);
      assert(media.count() === 1, `${media.count()} media listeners`);
      act(() => media.set(true));
      assert(seen[seen.length - 1] === 'dark', `browser dark: ${show(seen)}`);
      view.unmount();
      assert(media.count() === 0, `${media.count()} media listeners left`);
      assert(!tg.calls.some(c => c.startsWith('set')), `colour calls in a browser: ${show(tg.calls)}`);
    });
    await withEnv({ webApp: null }, () => {
      const seen: string[] = [];
      const view = mount(React.createElement(ThemeProbe, { seen }));
      assert(seen[seen.length - 1] === 'light', `no SDK, no matchMedia: ${show(seen)}`);
      view.unmount();
    });
  });

  await check('#11 server render: the theme is light and neither hook calls the SDK while rendering', async () => {
    await ui();
    const tg = fakeTelegram({ version: '8.0', colorScheme: 'dark' });
    await withEnv({ webApp: tg.webApp }, () => {
      const seen: string[] = [];
      renderToString(React.createElement(React.Fragment, null, React.createElement(ThemeProbe, { seen }), back(true, noop)));
      assert(show(seen) === show(['light']), `server scheme ${show(seen)}`);
      assert(tg.calls.length === 0, `calls during a server render: ${show(tg.calls)}`);
    });
  });

  await check('#12 onTelegramEvent: activated needs Bot API 8.0 (7.10: no subscription, a no-op unsubscribe); on 8.0 the same handler on and off', async () => {
    const { onTelegramEvent } = await ui();
    const old = fakeTelegram({ version: '7.10' });
    await withEnv({ webApp: old.webApp }, () => {
      const off = onTelegramEvent('activated', noop);
      off();
      assert(old.calls.length === 0, `7.10: ${show(old.calls)}`);
    });
    const tg = fakeTelegram({ version: '8.0' });
    await withEnv({ webApp: tg.webApp }, () => {
      let hits = 0;
      const off = onTelegramEvent('activated', () => { hits++; });
      tg.fire('activated');
      off();
      tg.fire('activated');
      assert(show(tg.calls) === show(['onEvent(activated,fn1)', 'offEvent(activated,fn1)']), `8.0: ${show(tg.calls)}`);
      assert(hits === 1, `${hits} hits`);
    });
  });

  await check('#13 openExternalLink: Telegram → openLink; a browser → a new tab; javascript: and relative links refused; a throwing openLink falls back to a tab', async () => {
    const { openExternalLink } = await ui();
    const link = 'https://www.google.com/calendar/event?eid=abc123';
    const tg = fakeTelegram({ version: '8.0' });
    await withEnv({ webApp: tg.webApp }, () => {
      const opened: string[] = [];
      fakeWindow.open = (...a: unknown[]) => { opened.push(a.join(' ')); return null; };
      assert(openExternalLink(link) === true, 'not opened');
      assert(show(tg.calls) === show([`openLink(${link})`]) && opened.length === 0, `telegram: ${show(tg.calls)} ${show(opened)}`);
      assert(['javascript:alert(1)', 'data:text/html,x', 'vbscript:msgbox(1)', '/en/settings'].every((u) => openExternalLink(u) === false), 'a bad link was accepted');
      assert(tg.calls.length === 1 && opened.length === 0, `bad links opened: ${show(tg.calls)} ${show(opened)}`);
    });
    const browser = fakeTelegram({ version: '6.0', initData: '' });
    await withEnv({ webApp: browser.webApp }, () => {
      const opened: string[] = [];
      fakeWindow.open = (...a: unknown[]) => { opened.push(a.join(' ')); return null; };
      assert(openExternalLink(link) === true, 'not opened');
      assert(show(opened) === show([`${link} _blank noopener,noreferrer`]) && browser.calls.length === 0, `browser: ${show(opened)} ${show(browser.calls)}`);
    });
    const throws = fakeTelegram({ version: '8.0', throwOn: ['openLink'] });
    await withEnv({ webApp: throws.webApp }, () => {
      const opened: string[] = [];
      fakeWindow.open = (...a: unknown[]) => { opened.push(a.join(' ')); return null; };
      assert(openExternalLink(link) === true && opened.length === 1, `after a throw: ${show(opened)}`);
    });
  });

  await check('#14 isInTelegram: the SDK alone is not Telegram; initData from the SDK or the launch hash is', async () => {
    const { isInTelegram } = await ui();
    const got: Row = {};
    await withEnv({ webApp: fakeTelegram({ version: '6.0', initData: '' }).webApp }, () => { got.browserSdk = isInTelegram(); });
    await withEnv({ webApp: null }, () => { got.noSdk = isInTelegram(); });
    await withEnv({ webApp: fakeTelegram({ version: '8.0' }).webApp }, () => { got.sdk = isInTelegram(); });
    await withEnv({ webApp: null, hash: `#tgWebAppData=${encodeURIComponent(INIT_DATA)}` }, () => { got.hash = isInTelegram(); });
    assert(show(got) === show({ browserSdk: false, noSdk: false, sdk: true, hash: true }), show(got));
  });

  await check('#19 releaseTelegramControls, before a reload (outside React): offClick(the live handler) and hide(), and no swipe call (swipes stay off: owner 2026-12-21); a throwing hide() is logged, nothing raised; with no SDK nothing throws', async () => {
    await ui();
    assert(typeof releaseTelegramControls === 'function', 'releaseTelegramControls is not exported');
    const tg = fakeTelegram({ version: '8.0' });
    await withEnv({ webApp: tg.webApp }, () => {
      const view = mount(back(true, noop));
      const before = tg.calls.length;
      releaseTelegramControls();
      assert(show(tg.calls.slice(before)) === show(['BackButton.offClick(fn1)', 'BackButton.hide()']), `release: ${show(tg.calls)}`);
      assert(!tg.webApp.BackButton.isVisible && tg.count('backButtonClicked') === 0 && tg.swipes() === null, 'the button still shown or registered, or a swipe call');
      view.unmount();
    });
    const old = fakeTelegram({ version: '7.6' });
    await withEnv({ webApp: old.webApp }, () => {
      releaseTelegramControls();
      assert(show(old.calls) === show(['BackButton.hide()']), `7.6: ${show(old.calls)}`);
    });
    const hides = fakeTelegram({ version: '7.7', throwOn: ['BackButton.hide'] });
    await withEnv({ webApp: hides.webApp }, warnings => {
      releaseTelegramControls();
      assert(show(hides.calls) === show(['BackButton.hide()']), `after a throwing hide(): ${show(hides.calls)}`);
      assert(warnings.some(w => w.includes('BackButton.hide threw')), `warnings ${show(warnings)}`);
    });
    await withEnv({ webApp: null }, () => releaseTelegramControls());
  });

  const START = ['ready()', 'expand()', 'disableVerticalSwipes()'];
  const ASK = ['onEvent(fullscreenFailed,fn1)', 'onEvent(fullscreenChanged,fn2)', 'requestFullscreen()'];
  const started = () => assert(typeof startTelegramView === 'function', 'startTelegramView is not exported');

  await check('#20 startTelegramView on a phone (ios, android, android_x) at 8.0: ready, expand, swipes off, then one fullscreen request with its two events watched', async () => {
    await ui();
    started();
    for (const platform of ['ios', 'android', 'android_x']) {
      const tg = fakeTelegram({ version: '8.0', platform });
      await withEnv({ webApp: tg.webApp, storage: launchStorage() }, warnings => {
        startTelegramView();
        assert(show(tg.calls) === show([...START, ...ASK]), `${platform}: ${show(tg.calls)}`);
        assert(warnings.length === 0, `${platform} warnings ${show(warnings)}`);
      });
    }
  });

  await check('#21 startTelegramView asks no fullscreen off a phone (tdesktop, macos, weba, webk, unknown) or below 8.0; a 7.6 client gets no swipe call; no SDK throws nothing', async () => {
    await ui();
    started();
    for (const platform of ['tdesktop', 'macos', 'weba', 'webk', 'unknown']) {
      const tg = fakeTelegram({ version: '8.0', platform });
      await withEnv({ webApp: tg.webApp, storage: launchStorage() }, () => {
        startTelegramView();
        assert(show(tg.calls) === show(START), `${platform}: ${show(tg.calls)}`);
      });
    }
    const seven = fakeTelegram({ version: '7.10', platform: 'ios' });
    await withEnv({ webApp: seven.webApp, storage: launchStorage() }, () => {
      startTelegramView();
      assert(show(seven.calls) === show(START), `7.10 ios: ${show(seven.calls)}`);
    });
    const old = fakeTelegram({ version: '7.6', platform: 'ios' });
    await withEnv({ webApp: old.webApp, storage: launchStorage() }, () => {
      startTelegramView();
      assert(show(old.calls) === show(['ready()', 'expand()']), `7.6 ios: ${show(old.calls)}`);
    });
    await withEnv({ webApp: null }, () => startTelegramView());
  });

  await check('#22 fullscreen is asked once per launch: another page or a reload in the same launch asks nothing, nor after the person left fullscreen; swipes go off at every start', async () => {
    await ui();
    started();
    const storage = launchStorage();
    const tg = fakeTelegram({ version: '8.0', platform: 'ios' });
    await withEnv({ webApp: tg.webApp, storage }, () => {
      startTelegramView();
      tg.webApp.isFullscreen = true;
      tg.fire('fullscreenChanged');
      assert(tg.count('fullscreenChanged') === 0 && tg.count('fullscreenFailed') === 0, 'the events still watched after the change');
      tg.webApp.isFullscreen = false; // the person left fullscreen
      const before = tg.calls.length;
      startTelegramView(); // the next page in the same load
      startTelegramView();
      assert(show(tg.calls.slice(before)) === show([...START, ...START]), `later starts: ${show(tg.calls.slice(before))}`);
    });
    // A reload: a new page load (its memory empty) in the same launch, the same sessionStorage
    const reloaded = fakeTelegram({ version: '8.0', platform: 'ios' });
    await withEnv({ webApp: reloaded.webApp, storage }, () => {
      startTelegramView();
      assert(show(reloaded.calls) === show(START), `after a reload: ${show(reloaded.calls)}`);
    });
  });

  await check('#23 an app opened already fullscreen (isFullscreen true) asks nothing', async () => {
    await ui();
    started();
    const tg = fakeTelegram({ version: '8.0', platform: 'ios', isFullscreen: true });
    await withEnv({ webApp: tg.webApp, storage: launchStorage() }, () => {
      startTelegramView();
      assert(show(tg.calls) === show(START), show(tg.calls));
    });
  });

  await check('#24 a refusal (fullscreenFailed) is logged once with its code and reported to Sentry (telegram-fullscreen: the code, the platform and the version, nothing personal), both events let go, never retried; ALREADY_FULLSCREEN is no refusal and is not reported; a throwing requestFullscreen is logged, its events let go, nothing raised', async () => {
    await ui();
    started();
    await reportsNow();
    const tg = fakeTelegram({ version: '8.0', platform: 'android' });
    await withEnv({ webApp: tg.webApp, storage: launchStorage() }, warnings => {
      startTelegramView();
      tg.fire('fullscreenFailed', { error: 'UNSUPPORTED' });
      assert(warnings.filter(w => w.startsWith('[telegram-ui] fullscreen refused:') && w.includes('UNSUPPORTED')).length === 1, `warnings ${show(warnings)}`);
      assert(tg.count('fullscreenFailed') === 0 && tg.count('fullscreenChanged') === 0, 'the events still watched');
      assert(tg.calls.filter(c => c === 'requestFullscreen()').length === 1, `retried: ${show(tg.calls)}`);
      startTelegramView();
      assert(tg.calls.filter(c => c === 'requestFullscreen()').length === 1, `asked again: ${show(tg.calls)}`);
    });
    const sent = await reportsNow();
    assert(
      show(sent) === show([{ message: 'Telegram refused fullscreen', context: 'telegram-fullscreen', extra: { error: 'UNSUPPORTED', platform: 'android', version: '8.0' } }]),
      `reports ${show(sent)}`,
    );
    const already = fakeTelegram({ version: '8.0', platform: 'ios' });
    await withEnv({ webApp: already.webApp, storage: launchStorage() }, warnings => {
      startTelegramView();
      already.fire('fullscreenFailed', { error: 'ALREADY_FULLSCREEN' });
      assert(warnings.some(w => w.startsWith('[telegram-ui] fullscreen refused:') && w.includes('ALREADY_FULLSCREEN')), `warnings ${show(warnings)}`);
    });
    assert((await reportsNow()).length === 0, 'ALREADY_FULLSCREEN was reported');
    const throws = fakeTelegram({ version: '8.0', platform: 'ios', throwOn: ['requestFullscreen'] });
    await withEnv({ webApp: throws.webApp, storage: launchStorage() }, warnings => {
      startTelegramView();
      assert(warnings.some(w => w.startsWith('[telegram-ui] requestFullscreen failed:')), `warnings ${show(warnings)}`);
      assert(throws.count('fullscreenFailed') === 0 && throws.count('fullscreenChanged') === 0, 'the events still watched after a throw');
    });
  });

  await check('#25 a sessionStorage that throws: the first start asks, the next asks nothing, the failure is logged, nothing raised', async () => {
    await ui();
    started();
    const broken = { getItem: () => { throw new Error('storage blocked'); }, setItem: () => { throw new Error('storage blocked'); } };
    const tg = fakeTelegram({ version: '8.0', platform: 'ios' });
    await withEnv({ webApp: tg.webApp, storage: broken }, warnings => {
      startTelegramView();
      startTelegramView();
      assert(tg.calls.filter(c => c === 'requestFullscreen()').length === 1, `requests: ${show(tg.calls)}`);
      assert(warnings.some(w => w.startsWith('[telegram-ui] fullscreen flag unavailable:') && w.includes('storage blocked')), `warnings ${show(warnings)}`);
    });
  });

  await check('#25b a sessionStorage that reads but cannot keep (setItem throws, a full storage): the next page in the same load asks nothing, so a person who left fullscreen stays out; the failure is logged', async () => {
    await ui();
    started();
    const full = { getItem: () => null, setItem: () => { throw new Error('quota exceeded'); } };
    const tg = fakeTelegram({ version: '8.0', platform: 'android' });
    await withEnv({ webApp: tg.webApp, storage: full }, warnings => {
      startTelegramView();
      tg.webApp.isFullscreen = false; // the person left fullscreen
      startTelegramView();
      startTelegramView();
      assert(tg.calls.filter(c => c === 'requestFullscreen()').length === 1, `requests: ${show(tg.calls)}`);
      assert(warnings.some(w => w.startsWith('[telegram-ui] fullscreen flag unavailable:') && w.includes('quota exceeded')), `warnings ${show(warnings)}`);
    });
  });

  await check('#26 Telegram\'s swipe and fullscreen methods are called only in src/lib/telegram-ui.ts (startTelegramView): no screen locks or unlocks swipe-down, nothing turns it back on, no per-screen hook is left', () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(rel);
        else if (/\.(?:ts|tsx)$/.test(entry.name)) {
          const code = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
          for (const name of ['enableVerticalSwipes', 'disableVerticalSwipes', 'requestFullscreen', 'exitFullscreen', 'useTelegramVerticalSwipes', 'enableTelegramVerticalSwipes']) {
            if (new RegExp(`\\b${name}\\b`).test(code)) found.push(`${rel}: ${name}`);
          }
        }
      }
    };
    for (const dir of ['app', 'components', 'src']) walk(dir);
    const allowed = ['src/lib/telegram-ui.ts: disableVerticalSwipes', 'src/lib/telegram-ui.ts: requestFullscreen', 'src/types/telegram-webapp.d.ts: enableVerticalSwipes', 'src/types/telegram-webapp.d.ts: disableVerticalSwipes', 'src/types/telegram-webapp.d.ts: requestFullscreen', 'src/types/telegram-webapp.d.ts: exitFullscreen'];
    const stray = found.filter(f => !allowed.includes(f));
    assert(stray.length === 0, `swipe or fullscreen calls outside telegram-ui.ts: ${show(stray)}`);
  });

  await check('#27 every call to a method of Telegram\'s WebApp is made in src/lib/telegram-ui.ts (or telegram-sdk.ts), through its version gate and its log: no screen calls one on window.Telegram.WebApp, on telegramWebApp() or on a name it holds (close, openLink, shareToStory...); share-story\'s own ready() is the one exception (CLAUDE.md)', () => {
    const SDK = String.raw`(?:Telegram\??\.WebApp|telegramWebApp\(\))`;
    /** The WebApp methods `code` calls: on the SDK object itself, or on a name that holds it (`const tg = … window.Telegram?.WebApp`). */
    const callsIn = (code: string): string[] => {
      const aliases = [...code.matchAll(/(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*([^;\n]*)/g)].filter((m) => new RegExp(`${SDK}\\s*(?:$|\\?\\?|:|\\|\\|)`).test(m[2].trim())).map((m) => m[1]);
      const holders = [SDK, ...aliases.map((a) => `\\b${a}`)];
      return holders.flatMap((h) => [...code.matchAll(new RegExp(`${h}\\??\\.(\\w+)(?:\\?\\.)?\\(`, 'g'))].map((m) => `${m[1]}()`));
    };
    // The scan sees each way a screen held the SDK, and takes no read for a call
    for (const code of ['window.Telegram?.WebApp?.close?.()', 'window.Telegram.WebApp.openLink(u)', 'const tg = window.Telegram?.WebApp;\n tg.close();', "const tg = readInitData() !== '' ? window.Telegram?.WebApp : undefined;\n tg.close();", 'telegramWebApp()?.close()']) {
      assert(callsIn(code).length === 1, `the scan misses ${show(code)}`);
    }
    assert(callsIn('const tg = window.Telegram?.WebApp;\n const id = tg.initDataUnsafe?.user?.id;').length === 0, 'the scan takes a read for a call');
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(rel);
        else if (/\.(?:ts|tsx)$/.test(entry.name) && !/\.d\.ts$/.test(entry.name) && rel !== 'src/lib/telegram-ui.ts' && rel !== 'src/lib/telegram-sdk.ts') {
          const code = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
          for (const call of new Set(callsIn(code))) found.push(`${rel}: ${call}`);
        }
      }
    };
    for (const dir of ['app', 'components', 'src']) walk(dir);
    const allowed = ['app/[locale]/(app)/share-story/page.tsx: ready()'];
    const stray = found.filter((f) => !allowed.includes(f));
    assert(stray.length === 0, `Telegram WebApp methods called outside telegram-ui.ts: ${show(stray)}`);
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})`);
  process.exit(failed ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
