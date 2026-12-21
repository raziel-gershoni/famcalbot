// Smoke test for Telegram's theme before the first paint and the SDK's one more try (src/lib/telegram-sdk.ts).
//
// The owner saw whole opens of the app in purple on an iPhone (2026-12-21): every colour reads Telegram's --tg-theme-*
// variables, only telegram-web-app.js writes them, and Next hydrates without it when its load fails (and paints the
// server's HTML before it either way). So:
// - LAUNCH_THEME_SCRIPT, inline in the Mini App documents' <head> before the SDK and the body, writes the launch's theme as
//   the SDK does and leaves what it did for the report (T1-T5b, run in a vm with a fake document: what ships is the string);
// - ensureTelegramSdk() reports a failed load and loads the SDK once more (T6-T9); TelegramSdkCheck only reports (T12);
// - the documents carry the script and no other file writes the SDK's URL (T10), and the pages that draw a person's page
//   wait for the try (T11; the behaviour is in smoke-app-ui #9b and #9c).
//
//   bash <scratchpad>/smoke1v.sh scripts/smoke-telegram-launch.ts

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import Module from 'node:module';

const ROOT = path.resolve(__dirname, '..');

type Row = Record<string, unknown>;
const reports: { kind: 'warning' | 'error'; message: string; context: string; extra: Row }[] = [];
/** A module served to require() from its cache, before anything loads the real one. */
function fake(relative: string, exports: Record<string, unknown>): void {
  const filename = path.join(ROOT, relative);
  const ModuleClass = Module as unknown as new (id: string) => Record<string, unknown>;
  const mod = new ModuleClass(filename);
  Object.assign(mod, { filename, loaded: true, exports });
  (Module as unknown as { _cache: Record<string, unknown> })._cache[filename] = mod;
}
fake('src/lib/error-capture.ts', {
  captureWarning: (message: string, context: string, extra: Row = {}) => void reports.push({ kind: 'warning', message, context, extra }),
  captureError: (error: unknown, context: string, extra: Row = {}) => void reports.push({ kind: 'error', message: error instanceof Error ? error.message : String(error), context, extra }),
  captureInfo: () => undefined,
});
/* eslint-disable @typescript-eslint/no-require-imports */
const sdk = require('../src/lib/telegram-sdk') as typeof import('../src/lib/telegram-sdk');
/* eslint-enable @typescript-eslint/no-require-imports */

const results: { name: string; ok: boolean; reason?: string }[] = [];
async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, reason: err instanceof Error ? err.message : String(err) });
  }
}
const show = (v: unknown) => JSON.stringify(v);
function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}
function assertSame(got: unknown, want: unknown, what: string): void {
  if (show(got) !== show(want)) throw new Error(`${what}:\n  got  ${show(got)}\n  want ${show(want)}`);
}
const readSource = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
/** Source without comment lines. */
const code = (src: string) => src.split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n');

/** sessionStorage over a Map; `throws` makes every call throw (storage blocked). */
function storage(entries: Record<string, unknown> = {}, throws = false): Row {
  const saved = new Map(Object.entries(entries).map(([k, v]) => [k, JSON.stringify(v)]));
  const guard = () => {
    if (throws) throw new Error('SecurityError');
  };
  return {
    getItem: (k: string) => (guard(), saved.get(k) ?? null),
    setItem: (k: string, v: string) => (guard(), void saved.set(k, v)),
  };
}

/** What the last runLaunchScript left on window for the report (window.__tgLaunchTheme). */
let lastOutcome: unknown;
/** Runs LAUNCH_THEME_SCRIPT as a browser would, in <head>: returns the setProperty calls in order. */
function runLaunchScript(hash: string, session: Row = storage(), root: Row | null = null): [string, string][] {
  const calls: [string, string][] = [];
  const documentElement = root ?? { style: { setProperty: (name: string, value: string) => void calls.push([name, value]) } };
  const window: Row = { location: { hash }, sessionStorage: session };
  window.window = window;
  vm.runInNewContext(sdk.LAUNCH_THEME_SCRIPT, { window, document: { documentElement }, location: window.location, sessionStorage: session });
  lastOutcome = window.__tgLaunchTheme;
  return calls;
}

/** A launch URL hash as Telegram writes it: the params URL-encoded, the theme as JSON. */
function launchHash(theme: Row | null, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams({ tgWebAppData: 'query_id=AAE&user=%7B%22id%22%3A1%7D&hash=abc', tgWebAppVersion: '8.0', tgWebAppPlatform: 'ios', ...extra });
  if (theme) params.set('tgWebAppThemeParams', JSON.stringify(theme));
  // Telegram encodes spaces as %20, never '+'
  return `#${params.toString().replace(/\+/g, '%20')}`;
}

/** iPhone's default light theme, as Telegram for iOS sends it (blue). */
const IOS_LIGHT = {
  bg_color: '#ffffff',
  text_color: '#000000',
  hint_color: '#8e8e93',
  link_color: '#007aff',
  button_color: '#007aff',
  button_text_color: '#ffffff',
  secondary_bg_color: '#efeff4',
  accent_text_color: '#007aff',
};

// ---- A fake page for ensureTelegramSdk ----

type FakeScript = { src?: string; onload?: () => void; onerror?: () => void };
const appended: FakeScript[] = [];
function installPage(hash: string, telegram: Row | undefined, session: Row = storage(), launchTheme?: string): void {
  appended.length = 0;
  reports.length = 0;
  sdk.__resetTelegramSdkForTests();
  const head = { appendChild: (el: FakeScript) => void appended.push(el) };
  const g = globalThis as Row;
  g.window = { location: { hash }, sessionStorage: session, Telegram: telegram, __tgLaunchTheme: launchTheme };
  g.document = { head, documentElement: head, createElement: (tag: string) => (assert(tag === 'script', `created a <${tag}>`), {} as FakeScript) };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));
/** The reports, once the queued work has run: a report loads error-capture with import() first (no server module in the pages' graphs). */
async function reported(): Promise<typeof reports> {
  for (let i = 0; i < 20; i++) await flush();
  return reports;
}
/** A promise's value once the queued work has run, or 'pending': a check never waits on one that does not settle. */
async function settled<T>(promise: Promise<T>): Promise<T | 'pending'> {
  let value: T | 'pending' = 'pending';
  void promise.then((v) => (value = v));
  await flush();
  return value;
}
const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const info = console.info;
  console.info = () => undefined;
  try {
    return await fn();
  } finally {
    console.info = info;
  }
};

// A check left waiting on a promise that never settles would end the process quietly with exit 0: that is a failure
let finished = false;
process.on('beforeExit', () => {
  if (finished) return;
  console.log('FAIL the smoke stopped early: a check waited on a promise that never settled');
  process.exit(1);
});

async function main() {
  // ---- The theme before the first paint ----

  await check('T1 the launch hash\'s theme is written as the SDK writes it: --tg-theme-<key with dashes> = the colour in lower-case #rrggbb, in the theme\'s order, --tg-color-scheme before bg_color (light here)', () => {
    const calls = runLaunchScript(launchHash(IOS_LIGHT));
    assertSame(calls, [
      ['--tg-color-scheme', 'light'],
      ['--tg-theme-bg-color', '#ffffff'],
      ['--tg-theme-text-color', '#000000'],
      ['--tg-theme-hint-color', '#8e8e93'],
      ['--tg-theme-link-color', '#007aff'],
      ['--tg-theme-button-color', '#007aff'],
      ['--tg-theme-button-text-color', '#ffffff'],
      ['--tg-theme-secondary-bg-color', '#efeff4'],
      ['--tg-theme-accent-text-color', '#007aff'],
    ], 'the variables');
  });

  await check('T2 the SDK\'s colour rules: #ABC → #aabbcc, rgb()/rgba() → hex, upper case → lower; not a colour, a channel over 255, an object, or a key that is not lower-case letters, digits and _ sets nothing; a dark bg is dark; iOS\'s dark fix (bg #1c1c1d equal to the secondary → #2c2c2e)', () => {
    const calls = runLaunchScript(launchHash({
      bg_color: '#1c1c1d',
      secondary_bg_color: '#1c1c1d',
      button_color: '#ABC',
      link_color: 'rgb(0, 122, 255)',
      hint_color: 'rgba(142, 142, 147, 0.5)',
      text_color: 'red',
      accent_text_color: 'rgb(300, 0, 0)',
      'Bad-Key': '#123456',
      'x;color:red': '#123456',
      section_bg_color: { nested: '#123456' },
      destructive_text_color: '#ff3b30',
    }));
    assertSame(calls, [
      ['--tg-color-scheme', 'dark'],
      ['--tg-theme-bg-color', '#1c1c1d'],
      ['--tg-theme-secondary-bg-color', '#2c2c2e'],
      ['--tg-theme-button-color', '#aabbcc'],
      ['--tg-theme-link-color', '#007aff'],
      ['--tg-theme-hint-color', '#8e8e93'],
      ['--tg-theme-destructive-text-color', '#ff3b30'],
    ], 'the variables');
  });

  await check('T3 a full page load inside the webview (no hash): the stored initParams\' theme, then the stored themeParams on top, as the SDK applies them; a hash theme wins over the stored initParams\' one', () => {
    const session = storage({
      __telegram__initParams: { tgWebAppData: 'x', tgWebAppThemeParams: JSON.stringify({ bg_color: '#ffffff', button_color: '#007aff' }) },
      __telegram__themeParams: { button_color: '#5856d6' },
    });
    assertSame(runLaunchScript('', session), [
      ['--tg-color-scheme', 'light'],
      ['--tg-theme-bg-color', '#ffffff'],
      ['--tg-theme-button-color', '#007aff'],
      ['--tg-theme-button-color', '#5856d6'],
    ], 'no hash');
    const onlyInit = storage({ __telegram__initParams: { tgWebAppThemeParams: JSON.stringify({ button_color: '#007aff' }) } });
    assertSame(runLaunchScript(launchHash({ button_color: '#34c759' }), onlyInit), [['--tg-theme-button-color', '#34c759']], 'the hash first');
    // A path before the query, as the SDK reads it (#/path?tgWebAppThemeParams=...)
    assertSame(runLaunchScript(`#/settings?${launchHash({ button_color: '#34c759' }).slice(1)}`), [['--tg-theme-button-color', '#34c759']], 'a path before ?');
  });

  await check('T4 no theme anywhere (a browser: no hash, nothing stored) sets nothing; a broken theme, blocked storage, a hash with no theme value, or a document without style.setProperty never throws', () => {
    assertSame(runLaunchScript(''), [], 'a browser');
    assertSame(runLaunchScript('#section-2'), [], 'an anchor');
    assertSame(runLaunchScript('#tgWebAppThemeParams=%7Bnot-json'), [], 'broken JSON');
    assertSame(runLaunchScript('#tgWebAppThemeParams&tgWebAppVersion=8.0'), [], 'a key without a value');
    assertSame(runLaunchScript(launchHash(null), storage({}, true)), [], 'storage blocked');
    assertSame(runLaunchScript(launchHash(IOS_LIGHT), storage(), { style: {} }), [], 'no setProperty');
    const throwing = { style: { setProperty: () => { throw new Error('nope'); } } };
    assertSame(runLaunchScript(launchHash(IOS_LIGHT), storage(), throwing), [], 'setProperty throws');
  });

  await check('T5 the script is static and private: no interpolation, it never reads the launch\'s initData (tgWebAppData), writes no storage and nothing but the style of <html> and its outcome (window.__tgLaunchTheme)', () => {
    const src = sdk.LAUNCH_THEME_SCRIPT;
    assert(!src.includes('${'), 'it interpolates');
    assert(!/tgWebAppData|initData\b/.test(src), 'it reads initData');
    assert(!/setItem|cookie|fetch|XMLHttpRequest|innerHTML|appendChild|createElement|eval\(/.test(src), `it does more than set styles: ${src.match(/setItem|cookie|fetch|XMLHttpRequest|innerHTML|appendChild|createElement|eval\(/)?.[0]}`);
    assert((src.match(/setProperty\(/g) ?? []).length === 2, 'setProperty is called somewhere else');
    const globals = src.match(/window\.[A-Za-z_$][\w$]*\s*=(?!=)/g) ?? [];
    assertSame(globals.map((g) => g.replace(/\s*=$/, '')), ['window.__tgLaunchTheme'], 'what it writes on window');
  });

  await check('T5b it leaves what it did for the report (window.__tgLaunchTheme, never a colour or a value from the launch): hash when the launch hash brought colours, stored when only the SDK\'s stored copies did, none when nothing did, error when a theme did not parse or anything threw', () => {
    const cases: [string, () => unknown, string][] = [
      ['the hash', () => runLaunchScript(launchHash(IOS_LIGHT)), 'hash'],
      ['a full load (initParams)', () => runLaunchScript('', storage({ __telegram__initParams: { tgWebAppThemeParams: JSON.stringify({ bg_color: '#ffffff' }) } })), 'stored'],
      ['the stored themeParams only', () => runLaunchScript(launchHash(null), storage({ __telegram__themeParams: { button_color: '#007aff' } })), 'stored'],
      ['a hash theme of no colour, then stored ones', () => runLaunchScript(launchHash({ text_color: 'red' }), storage({ __telegram__themeParams: { button_color: '#007aff' } })), 'stored'],
      ['a browser', () => runLaunchScript(''), 'none'],
      ['broken JSON', () => runLaunchScript('#tgWebAppThemeParams=%7Bnot-json'), 'error'],
      ['broken JSON, stored colours after it', () => runLaunchScript('#tgWebAppThemeParams=%7Bnot-json', storage({ __telegram__themeParams: { button_color: '#007aff' } })), 'error'],
      ['setProperty throws', () => runLaunchScript(launchHash(IOS_LIGHT), storage(), { style: { setProperty: () => { throw new Error('nope'); } } }), 'error'],
      ['no setProperty', () => runLaunchScript(launchHash(IOS_LIGHT), storage(), { style: {} }), 'none'],
    ];
    const got = cases.map(([name, run]) => (run(), [name, lastOutcome]));
    assertSame(got, cases.map(([name, , want]) => [name, want]), 'the outcomes');
  });

  // ---- One more try for the SDK ----

  await check('T6 the SDK there: present, nothing loaded, nothing reported; a browser without it (no initData anywhere): missing, nothing loaded, nothing reported', async () => {
    installPage(launchHash(IOS_LIGHT), { WebApp: {} });
    assertSame(await settled(sdk.ensureTelegramSdk()), 'present', 'with the SDK');
    installPage('', undefined);
    assertSame(await settled(sdk.ensureTelegramSdk()), 'missing', 'a browser');
    assertSame([appended.length, (await reported()).length], [0, 0], 'loads and reports');
  });

  await check('T7 inside Telegram without the SDK: one warning (platform, version and the launch theme\'s outcome, no initData), one more load of the SDK\'s URL shared by every caller, and loaded once it defines Telegram.WebApp, reported as a warning too; after that it is present', async () => {
    installPage(launchHash(IOS_LIGHT), undefined, storage(), 'hash');
    const first = sdk.ensureTelegramSdk();
    const second = sdk.ensureTelegramSdk();
    assertSame(appended.map((s) => s.src), [sdk.TELEGRAM_SDK_URL], 'the scripts added');
    const facts = { platform: 'ios', version: '8.0', launchTheme: 'hash' };
    assertSame(await reported(), [{ kind: 'warning', message: 'The Telegram SDK did not load', context: 'telegram-sdk', extra: { stage: 'first-load', ...facts } }], 'the report');
    assert(!show(reports).includes('query_id'), 'initData in the report');
    ((globalThis as Row).window as Row).Telegram = { WebApp: {} };
    await quiet(async () => appended[0].onload?.());
    assertSame([await settled(first), await settled(second)], ['loaded', 'loaded'], 'both callers');
    assertSame(await settled(sdk.ensureTelegramSdk()), 'present', 'a later call');
    assertSame(appended.length, 1, 'loads after');
    assertSame((await reported()).slice(1), [{ kind: 'warning', message: 'The Telegram SDK loaded on the second try', context: 'telegram-sdk', extra: { stage: 'retry', ...facts } }], 'the second try\'s report');
  });

  await check('T8 the second load fails too: one error, missing for every caller, and no third load on that page; a full page load inside the webview (initData only in the SDK\'s stored copy) counts as Telegram', async () => {
    installPage('', undefined, storage({ __telegram__initParams: { tgWebAppData: 'query_id=AAE&hash=abc', tgWebAppPlatform: 'android', tgWebAppVersion: '7.10' } }));
    const first = sdk.ensureTelegramSdk();
    assertSame(appended.length, 1, 'the second load');
    appended[0].onerror?.();
    assertSame(await settled(first), 'missing', 'after the error');
    assertSame(await settled(sdk.ensureTelegramSdk()), 'missing', 'a later call');
    assertSame(appended.length, 1, 'a third load');
    assertSame((await reported()).map((r) => [r.kind, r.message, r.extra]), [
      ['warning', 'The Telegram SDK did not load', { stage: 'first-load', platform: 'android', version: '7.10', launchTheme: 'unknown' }],
      ['error', 'The Telegram SDK did not load on the second try either', { stage: 'retry', platform: 'android', version: '7.10', launchTheme: 'unknown' }],
    ], 'the reports');
  });

  await check('T9 the second load runs but defines no Telegram.WebApp: an error and missing; nothing in the page that throws makes it reject', async () => {
    installPage(launchHash(IOS_LIGHT), undefined);
    const pending = sdk.ensureTelegramSdk();
    appended[0].onload?.();
    assertSame(await settled(pending), 'missing', 'after the load');
    assertSame((await reported()).map((r) => r.kind), ['warning', 'error'], 'the reports');
    installPage(launchHash(IOS_LIGHT), undefined);
    (globalThis as Row).document = { createElement: () => { throw new Error('no DOM'); } };
    assertSame(await settled(sdk.ensureTelegramSdk()), 'missing', 'a DOM that throws');
  });

  // ---- The documents and the pages ----

  await check('T10 the Mini App\'s document and /refresh-token\'s have the theme script as the first of their own <head> children (React puts charset, viewport, stylesheets, async chunks and the title ahead of those), before the SDK, and check the SDK on every page; no file but telegram-sdk.ts writes the SDK\'s URL; the website\'s layout and the connect pages\' browser documents have neither', () => {
    const appLayout = code(readSource('app/[locale]/(app)/layout.tsx'));
    const shell = code(readSource('app/(connect)/ConnectShell.tsx'));
    for (const [name, src] of [['the (app) layout', appLayout], ['ConnectShell', shell]] as const) {
      const head = src.slice(src.indexOf('<head>'), src.indexOf('</head>'));
      const themeAt = head.indexOf('__html: LAUNCH_THEME_SCRIPT');
      const sdkAt = head.indexOf('TELEGRAM_SDK_URL');
      assert(themeAt >= 0, `${name}: no launch theme script in <head>`);
      assert(sdkAt > themeAt, `${name}: the theme script is not before the SDK`);
      assert(/<head>\s*(?:\{telegram \? \(\s*<>\s*)?<script dangerouslySetInnerHTML=\{\{ __html: LAUNCH_THEME_SCRIPT \}\}/.test(src), `${name}: the theme script is not the first of <head>'s own children`);
      assert(/<TelegramSdkCheck \/>/.test(src), `${name}: no TelegramSdkCheck`);
      assert(!src.includes('telegram-web-app.js'), `${name} writes the SDK's URL itself`);
    }
    assert(/\{telegram \? <TelegramSdkCheck \/> : null\}/.test(shell), 'ConnectShell: the check is not for the Telegram page only');
    const site = code(readSource('app/[locale]/(site)/layout.tsx'));
    assert(!/LAUNCH_THEME_SCRIPT|TelegramSdkCheck/.test(site), 'the website loads them');
    const writers: string[] = [];
    const walk = (rel: string): void => {
      const full = path.join(ROOT, rel);
      if (fs.statSync(full).isDirectory()) {
        for (const entry of fs.readdirSync(full)) walk(path.join(rel, entry));
      } else if (/\.(?:ts|tsx|js|mjs|cjs)$/.test(rel) && rel !== path.join('src', 'lib', 'telegram-sdk.ts')) {
        if (/telegram\.org\/js\/|telegram-web-app\.js/.test(code(readSource(rel)))) writers.push(rel);
      }
    };
    for (const rel of ['app', 'components', 'src', 'i18n', 'proxy.ts', 'next.config.js', 'instrumentation.ts', 'instrumentation-client.ts']) {
      if (fs.existsSync(path.join(ROOT, rel))) walk(rel);
    }
    assertSame(writers, [], 'files that write the SDK\'s URL themselves');
  });

  await check('T11 PageGate starts the SDK\'s try and its /api/page-data fetch together and draws after both, making the calls it skipped when the try brought it (startMiniApp) unless the request went away meanwhile; TelegramDashboardRedirect waits for it instead of polling, and still goes on at once when the SDK is there; TelegramSdkCheck only reports', () => {
    const gate = code(readSource('app/[locale]/(app)/PageGate.tsx'));
    const at = (needle: string) => gate.indexOf(needle);
    const order = [at('const sdk = ensureTelegramSdk();'), at("fetch('/api/page-data'"), at('const sdkState = await sdk;'), at('if (cancelled) return;\n      if (sdkState === \'loaded\') startMiniApp();'), at('setOutcome(next);')];
    assert(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])), `PageGate: the try, the fetch, the wait, the calls and the draw at ${show(order)}`);
    const redirect = code(readSource('app/[locale]/(app)/dashboard/TelegramDashboardRedirect.tsx'));
    assert(/ensureTelegramSdk\(\)/.test(redirect), 'TelegramDashboardRedirect does not wait for the try');
    assert(!/setInterval|attempts|location\.reload/.test(redirect), 'TelegramDashboardRedirect still polls for the SDK');
    const check = readSource('components/app-ui/TelegramSdkCheck.tsx');
    assert(/^'use client';/.test(check) && /useEffect\(\(\) => \{\s*reportMissingTelegramSdk\(\);\s*\}, \[\]\);/.test(check) && /return null;/.test(check), 'TelegramSdkCheck does not report once on mount');
    assert(!/ensureTelegramSdk/.test(code(check)), 'TelegramSdkCheck loads the SDK again on a page that does not wait for it');
  });

  await check('T12 TelegramSdkCheck\'s report (every Mini App page): inside Telegram without the SDK one warning a page and no load (a page that drew without the SDK keeps that state: its Back button and Telegram calls are set at mount); a page that waits then loads it once more with no second warning; with the SDK there or in a browser, nothing', async () => {
    installPage(launchHash(IOS_LIGHT), undefined, storage(), 'stored');
    sdk.reportMissingTelegramSdk();
    sdk.reportMissingTelegramSdk();
    assertSame([appended.length, (await reported()).map((r) => [r.kind, r.message, r.extra])], [0, [['warning', 'The Telegram SDK did not load', { stage: 'first-load', platform: 'ios', version: '8.0', launchTheme: 'stored' }]]], 'the report alone');
    const pending = sdk.ensureTelegramSdk();
    assertSame([appended.length, (await reported()).length], [1, 1], 'the waiting page\'s try');
    appended[0].onerror?.();
    assertSame(await settled(pending), 'missing', 'after the error');
    assertSame((await reported()).map((r) => r.kind), ['warning', 'error'], 'the reports');
    installPage(launchHash(IOS_LIGHT), { WebApp: {} });
    sdk.reportMissingTelegramSdk();
    installPage('', undefined);
    sdk.reportMissingTelegramSdk();
    assertSame([appended.length, (await reported()).length], [0, 0], 'with the SDK, and in a browser');
  });

  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : `\n     ${r.reason}`}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  finished = true;
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
