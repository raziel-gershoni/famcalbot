// Smoke test for the TEMPORARY launch-insets probe (src/lib/telegram-insets-probe.ts, 2026-12-21): on a phone inside
// Telegram it records once per page load what Telegram told the page about the space its fullscreen buttons and the
// status bar take, asks Telegram for both safe areas again after 3 s, and sends one report to Sentry 2 s later (tag
// telegram-insets) with numbers, flags and the theme's colours only. Delete this file with the probe.
//
// Faked at the boundaries: the window (Telegram.WebApp and Telegram.WebView, the hash, sessionStorage, the screen),
// the document (the SDK's CSS variables on <html>, the env() probe element), the timers (a manual queue) and
// error-capture (served from the module cache). No network.
// It also records whether Telegram's bridge to the page (window.TelegramWebviewProxy, which Telegram for iPhone installs
// only on the address it launched) is there, and the page's host and path (never the query: it holds the user id).
//
// Run with the fake env (no dotenv):
//   npx tsx scripts/smoke-telegram-insets-probe.ts

import path from 'path';
import Module from 'module';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const ROOT = path.resolve(__dirname, '..');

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

const INIT_DATA = 'query_id=AAE&user=%7B%22id%22%3A5550001%7D&auth_date=1792000000&hash=abc';

/** A fake SDK: insets and CSS variables the test moves, event handlers kept per event, postEvent recorded. */
function fakeTelegram(o: { platform: string; version?: string; isFullscreen?: boolean; initData?: string }) {
  const handlers = new Map<string, Set<() => void>>();
  const posted: string[] = [];
  const webApp: Row = {
    initData: o.initData ?? INIT_DATA,
    version: o.version ?? '8.0',
    platform: o.platform,
    isFullscreen: o.isFullscreen ?? false,
    viewportHeight: 700,
    safeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
    contentSafeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
    themeParams: { bg_color: '#ffffff', header_bg_color: '#efeff4', button_color: '#7e57c2' },
    isVersionAtLeast: (v: string) => Number(o.version ?? '8.0') >= Number(v),
    onEvent: (type: string, h: () => void) => {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type)?.add(h);
    },
    offEvent: (type: string, h: () => void) => handlers.get(type)?.delete(h),
  };
  return {
    webApp,
    webView: { postEvent: (name: string) => void posted.push(name) },
    posted,
    fire: (type: string) => [...(handlers.get(type) ?? [])].forEach((h) => h()),
    count: (type: string) => handlers.get(type)?.size ?? 0,
  };
}

/** A fresh window and document per case; returns the CSS variables, the timer queue and the appended probe elements. */
function setUp(tg: ReturnType<typeof fakeTelegram> | null, storage: Record<string, string> = {}) {
  const css: Record<string, string> = {};
  const appended: Row[] = [];
  const g = globalThis as Row;
  g.window = {
    Telegram: tg ? { WebApp: tg.webApp, WebView: tg.webView } : undefined,
    location: { hash: '', host: 'zehayom.app', pathname: '/he/dashboard' },
    TelegramWebviewProxy: { postEvent: () => undefined },
    sessionStorage: { getItem: (k: string) => storage[k] ?? null, setItem: (k: string, v: string) => void (storage[k] = v) },
    innerHeight: 852,
    screen: { height: 852 },
  };
  g.document = {
    documentElement: { style: { getPropertyValue: (k: string) => css[k] ?? '' } },
    body: {
      appendChild: (el: Row) => void appended.push(el),
      removeChild: (el: Row) => void (el.removed = true),
    },
    createElement: () => {
      const el: Row = { style: {}, getBoundingClientRect: () => ({ height: el.envHeight ?? 0 }) };
      return el;
    },
  };
  const timers: { ms: number; fn: () => void }[] = [];
  const schedule = (fn: () => void, ms: number) => void timers.push({ ms, fn });
  /** Runs the queued timers in time order, each once, including those a timer queues. */
  const runTimers = () => {
    while (timers.length) {
      timers.sort((a, b) => a.ms - b.ms);
      timers.shift()?.fn();
    }
  };
  return { css, appended, timers, schedule, runTimers };
}

const probe = async () => (await import(path.join(ROOT, 'src/lib/telegram-insets-probe.ts'))) as Row;

const KEYS = [
  'platform', 'version', 'launchFullscreen', 'askedBefore', 'navigation', 'bg', 'header', 'button',
  'start', 'settled', 'after', 'events', 'reRequested', 'proxy', 'page',
].sort();

async function main() {
  await check('#1 off a phone, outside Telegram, below 8.0 or with no SDK it schedules nothing and reports nothing', async () => {
    const { probeTelegramInsets } = await probe();
    const cases: [string, ReturnType<typeof fakeTelegram> | null][] = [
      ['tdesktop', fakeTelegram({ platform: 'tdesktop' })],
      ['weba', fakeTelegram({ platform: 'weba' })],
      ['no initData', fakeTelegram({ platform: 'ios', initData: '' })],
      ['7.10', fakeTelegram({ platform: 'ios', version: '7.10' })],
      ['no SDK', null],
    ];
    for (const [what, tg] of cases) {
      const env = setUp(tg);
      probeTelegramInsets(env.schedule);
      assert(env.timers.length === 0, `${what}: scheduled ${env.timers.length}`);
    }
    const got = await reportsNow();
    assert(got.length === 0, `reports: ${show(got)}`);
  });

  await check('#2 on an iPhone: snapshot at start, events watched, both safe areas asked again at 3 s, one report at 5 s with numbers and colours only, events let go', async () => {
    const { probeTelegramInsets } = await probe();
    const tg = fakeTelegram({ platform: 'ios' });
    const env = setUp(tg, { 'tg-fullscreen-asked': '1' });
    probeTelegramInsets(env.schedule);
    assert(env.timers.map((t) => t.ms).join(',') === '3000', `timers: ${show(env.timers.map((t) => t.ms))}`);
    for (const e of ['safeAreaChanged', 'contentSafeAreaChanged', 'fullscreenChanged']) assert(tg.count(e) === 1, `${e} handlers: ${tg.count(e)}`);

    // Telegram goes fullscreen and sends only the content safe area
    tg.webApp.isFullscreen = true;
    tg.fire('fullscreenChanged');
    tg.webApp.contentSafeAreaInset = { top: 60, bottom: 0, left: 0, right: 0 };
    env.css['--tg-content-safe-area-inset-top'] = '60px';
    tg.fire('contentSafeAreaChanged');
    env.appended.forEach((el) => (el.envHeight = 0));

    env.timers.shift()?.fn(); // 3 s
    assert(show(tg.posted) === show(['web_app_request_safe_area', 'web_app_request_content_safe_area']), `posted: ${show(tg.posted)}`);
    assert(env.timers.map((t) => t.ms).join(',') === '2000', `second timer: ${show(env.timers.map((t) => t.ms))}`);
    tg.webApp.safeAreaInset = { top: 59, bottom: 34, left: 0, right: 0 };
    env.css['--tg-safe-area-inset-top'] = '59px';
    tg.fire('safeAreaChanged');
    env.timers.shift()?.fn(); // 5 s

    const got = await reportsNow();
    assert(got.length === 1, `reports: ${show(got)}`);
    const [r] = got;
    assert(r.message === 'Telegram insets at launch (temporary probe)' && r.context === 'telegram-insets', `report: ${show(r)}`);
    assert(show(Object.keys(r.extra).sort()) === show(KEYS), `keys: ${show(Object.keys(r.extra).sort())}`);
    const x = r.extra;
    assert(x.platform === 'ios' && x.version === '8.0' && x.launchFullscreen === false && x.askedBefore === true, `facts: ${show(x)}`);
    assert(x.proxy === true && x.page === 'zehayom.app/he/dashboard', `page: ${show(x)}`);
    assert(x.bg === '#ffffff' && x.header === '#efeff4' && x.button === '#7e57c2', `colours: ${show(x)}`);
    assert(x.start === 'fs=0 safe=0,0,0,0 content=0,0,0,0 css=| env=0 vh=700 ih=852 sh=852', `start: ${x.start}`);
    assert(x.settled === 'fs=1 safe=0,0,0,0 content=60,0,0,0 css=|60px env=0 vh=700 ih=852 sh=852', `settled: ${x.settled}`);
    assert(x.after === 'fs=1 safe=59,34,0,0 content=60,0,0,0 css=59px|60px env=0 vh=700 ih=852 sh=852', `after: ${x.after}`);
    assert(/^fullscreenChanged@\d+ contentSafeAreaChanged@\d+ safeAreaChanged@\d+$/.test(x.events), `events: ${x.events}`);
    assert(x.reRequested === true, 'reRequested');
    for (const e of ['safeAreaChanged', 'contentSafeAreaChanged', 'fullscreenChanged']) assert(tg.count(e) === 0, `${e} still watched`);
    assert(env.appended.length === 1 && env.appended[0].removed === true, `env probe element: ${show(env.appended)}`);
    assert(!show(x).includes('5550001') && !show(x).includes('query_id'), 'nothing of the initData');
  });

  await check('#3 once per page load: a second call (another page) does nothing', async () => {
    const { probeTelegramInsets } = await probe();
    const tg = fakeTelegram({ platform: 'android' });
    const env = setUp(tg);
    probeTelegramInsets(env.schedule);
    probeTelegramInsets(env.schedule);
    assert(env.timers.length === 1, `timers: ${env.timers.length}`);
    env.runTimers();
    const got = await reportsNow();
    assert(got.length === 1, `reports: ${got.length}`);
    assert(got[0].extra.launchFullscreen === false && got[0].extra.askedBefore === false, `facts: ${show(got[0].extra)}`);
  });

  await check('#4 a launch that came fullscreen (tgWebAppFullscreen in the hash) says so; a WebView with no postEvent still reports, reRequested false', async () => {
    const { probeTelegramInsets } = await probe();
    const tg = fakeTelegram({ platform: 'ios', isFullscreen: true });
    const env = setUp(tg);
    (globalThis as Row).window.location.hash = '#tgWebAppVersion=8.0&tgWebAppFullscreen=1';
    (globalThis as Row).window.Telegram.WebView = {};
    delete (globalThis as Row).window.TelegramWebviewProxy;
    probeTelegramInsets(env.schedule);
    env.runTimers();
    const got = await reportsNow();
    assert(got.length === 1, `reports: ${got.length}`);
    assert(got[0].extra.launchFullscreen === true && got[0].extra.reRequested === false, `facts: ${show(got[0].extra)}`);
    assert(got[0].extra.proxy === false, `proxy: ${show(got[0].extra)}`);
    assert(got[0].extra.start.startsWith('fs=1 '), `start: ${got[0].extra.start}`);
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})`);
  process.exit(failed ? 1 : 0);
}

void main();
