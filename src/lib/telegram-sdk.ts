/**
 * Telegram's Mini App SDK (telegram-web-app.js) on the Mini App's pages: the theme before the first paint, and one more
 * try when the SDK did not load.
 *
 * Why: every colour of the app reads Telegram's --tg-theme-* variables, and only the SDK writes them. The SDK comes from
 * telegram.org through next/script's beforeInteractive (the (app) layout and ConnectShell), which Next loads only after
 * its own chunks and which, when it fails, Next reports to the console alone and hydrates without (app-bootstrap.js).
 * Until it runs, and for a whole open when it never does, every colour would take the brand fallback. (The whole opens
 * in purple the owner saw on an iPhone on 2026-12-21 were not this: the SDK had loaded, and Telegram itself hands a
 * different theme by where the app is opened, purple from the chat list and blue from inside the chat.)
 *
 * - LAUNCH_THEME_SCRIPT, inline in <head> as the first of the document's own head children (React puts charset, viewport,
 *   stylesheets, async chunks and the title ahead of those), so before the SDK's script and the body: it writes the theme
 *   the launch carries (the #tgWebAppThemeParams Telegram puts on the launch URL, or, on a full page load inside the
 *   webview, the SDK's own sessionStorage copies) as the SDK writes it, before the first paint, with no request: the same
 *   variables (--tg-color-scheme too, which colorSchemeNow reads while the SDK is missing, telegram-ui.ts), the same
 *   values, the same order. It reads nothing else (never the launch's initData), writes nothing but the style of <html>
 *   and its outcome (window.__tgLaunchTheme, for the report below), and never throws. The SDK, when it comes, writes the
 *   same values again and follows themeChanged.
 * - reportMissingTelegramSdk() (TelegramSdkCheck, every Mini App page): inside Telegram (a launch's initData,
 *   read-init-data.ts) with no SDK on the page, the load failed: one warning a page (Sentry, with the client's platform,
 *   Bot API version and the launch theme's outcome). It loads nothing: a page that drew without the SDK keeps that state,
 *   because its Back button and Telegram calls are set at mount (ScreenHeader, useTelegramBackButton).
 * - ensureTelegramSdk() (PageGate, TelegramDashboardRedirect: the pages that wait for it before drawing): the same report,
 *   then the SDK loaded once more, its outcome reported (a warning when it came, an error when it did not). One more try
 *   a page, shared by every caller; no timeout of ours: a load ends at its own load or error. Outside Telegram it loads
 *   nothing (the website's pages need no SDK).
 *
 * Client-safe: LAUNCH_THEME_SCRIPT is a static string (nothing from a request goes into the page), ensureTelegramSdk
 * touches window only when called.
 */

import { readInitData } from './read-init-data';

export const TELEGRAM_SDK_URL = 'https://telegram.org/js/telegram-web-app.js';

/**
 * The inline <head> script (ES5, one IIFE). It follows telegram-web-app.js (urlParseHashParams, urlSafeDecode,
 * setThemeParams, parseColorToHex, isColorDark): the hash's tgWebAppThemeParams, else the stored initParams' one, then the
 * stored themeParams on top. A key is lower-case letters, digits and underscores, and a colour is #rgb, #rrggbb or rgb()
 * with channels up to 255 (the SDK takes any rgb() number; a bigger one would make no colour), so the hash can set only
 * colours on Telegram's own variables. window.__tgLaunchTheme is one of LAUNCH_THEME_OUTCOMES: hash when the launch hash
 * brought colours, stored when only the stored copies did, none when nothing did, error when a theme did not parse or
 * anything threw.
 */
export const LAUNCH_THEME_SCRIPT = `(function () {
  var source = 'none', failed = false;
  try {
    var root = document.documentElement;
    if (!root || !root.style || typeof root.style.setProperty !== 'function') return;
    var decode = function (s) {
      try { return decodeURIComponent(String(s).replace(/\\+/g, '%20')); } catch (e) { return s; }
    };
    var stored = function (key) {
      try { return JSON.parse(window.sessionStorage.getItem('__telegram__' + key)); } catch (e) { return null; }
    };
    var hash = '';
    try { hash = String(window.location.hash || ''); } catch (e) { failed = true; }
    hash = hash.replace(/^#/, '');
    var q = hash.indexOf('?');
    if (q >= 0) hash = hash.substr(q + 1);
    var raw, inHash = false;
    if (hash.indexOf('=') >= 0) {
      var parts = hash.split('&');
      for (var i = 0; i < parts.length; i++) {
        var pair = parts[i].split('=');
        if (decode(pair[0]) === 'tgWebAppThemeParams') {
          inHash = true;
          raw = pair[1] == null ? null : decode(pair[1]);
        }
      }
    }
    if (!inHash) {
      var init = stored('initParams');
      if (init && typeof init === 'object') raw = init.tgWebAppThemeParams;
    }
    var hex = function (c) {
      c += '';
      var m = /^\\s*#([0-9a-f]{6})\\s*$/i.exec(c);
      if (m) return '#' + m[1].toLowerCase();
      m = /^\\s*#([0-9a-f])([0-9a-f])([0-9a-f])\\s*$/i.exec(c);
      if (m) return ('#' + m[1] + m[1] + m[2] + m[2] + m[3] + m[3]).toLowerCase();
      m = /^\\s*rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*(\\d+\\.{0,1}\\d*))?\\)\\s*$/.exec(c);
      if (m) {
        var out = '#';
        for (var j = 1; j <= 3; j++) {
          var n = parseInt(m[j], 10);
          if (n > 255) return false;
          out += (n < 16 ? '0' : '') + n.toString(16);
        }
        return out;
      }
      return false;
    };
    var dark = function (h) {
      var r = parseInt(h.substr(1, 2), 16), g = parseInt(h.substr(3, 2), 16), b = parseInt(h.substr(5, 2), 16);
      return Math.sqrt(0.299 * r * r + 0.587 * g * g + 0.114 * b * b) < 120;
    };
    var apply = function (theme) {
      var written = 0;
      if (!theme || typeof theme !== 'object') return written;
      if (theme.bg_color == '#1c1c1d' && theme.bg_color == theme.secondary_bg_color) theme.secondary_bg_color = '#2c2c2e';
      for (var key in theme) {
        if (!Object.prototype.hasOwnProperty.call(theme, key) || !/^[a-z0-9_]+$/.test(key)) continue;
        var color = hex(theme[key]);
        if (!color) continue;
        if (key === 'bg_color') root.style.setProperty('--tg-color-scheme', dark(color) ? 'dark' : 'light');
        root.style.setProperty('--tg-theme-' + key.split('_').join('-'), color);
        written++;
      }
      return written;
    };
    if (typeof raw === 'string' && raw.length) {
      var launch;
      try { launch = JSON.parse(raw); } catch (e) { failed = true; }
      if (apply(launch)) source = inHash ? 'hash' : 'stored';
    }
    if (apply(stored('themeParams')) && source === 'none') source = 'stored';
  } catch (e) {
    failed = true;
  } finally {
    window.__tgLaunchTheme = failed ? 'error' : source;
  }
})();`;

/** What LAUNCH_THEME_SCRIPT leaves on window.__tgLaunchTheme. */
export const LAUNCH_THEME_OUTCOMES = ['hash', 'stored', 'none', 'error'] as const;

/** What ensureTelegramSdk found: there all along, there after its one more try, or not there. */
export type TelegramSdkState = 'present' | 'loaded' | 'missing';

let retry: Promise<TelegramSdkState> | null = null;
let reported = false;

/**
 * A report to Sentry through error-capture, loaded on the first report (as CalendarHome's reportToSentry), so the
 * pages' graphs hold no @sentry/nextjs (it reaches OpenTelemetry; CalendarHome reaches this file through PageGate's
 * card). A warning names what happened; an error carries the error itself. A report that cannot be sent is logged.
 */
function report(kind: 'warning' | 'error', what: unknown, extra: Record<string, unknown>): void {
  import('./error-capture')
    .then((m) =>
      kind === 'warning' ? m.captureWarning(String(what), 'telegram-sdk', extra) : m.captureError(what, 'telegram-sdk', extra),
    )
    .catch((err: unknown) => console.error('[telegram-sdk] The report could not be sent:', err, what, extra));
}

/**
 * The client's platform and Bot API version from the launch, and what the launch theme script did (none of it personal:
 * 'ios', '8.0', 'hash'), for the report.
 */
function launchFacts(): { platform: string; version: string; launchTheme: string } {
  const read = (key: string): string => {
    try {
      const fromHash = new URLSearchParams(window.location.hash.slice(1)).get(key);
      if (fromHash) return fromHash;
    } catch {
      // No usable hash; the stored copy below
    }
    try {
      const stored: unknown = JSON.parse(window.sessionStorage.getItem('__telegram__initParams') ?? 'null');
      const value = (stored as Record<string, unknown> | null)?.[key];
      if (typeof value === 'string') return value;
    } catch {
      // sessionStorage blocked or not JSON
    }
    return 'unknown';
  };
  const outcome: unknown = (window as unknown as { __tgLaunchTheme?: unknown }).__tgLaunchTheme;
  const launchTheme = (LAUNCH_THEME_OUTCOMES as readonly unknown[]).includes(outcome) ? (outcome as string) : 'unknown';
  return { platform: read('tgWebAppPlatform').slice(0, 24), version: read('tgWebAppVersion').slice(0, 12), launchTheme };
}

/** Inside Telegram with no SDK on the page: the SDK did not load. Not in Telegram (no initData anywhere): false. */
function sdkMissingInTelegram(): boolean {
  return typeof window !== 'undefined' && !window.Telegram?.WebApp && readInitData() !== '';
}

/**
 * Inside Telegram with no SDK on the page: one warning a page (see the file's comment). Loads nothing. TelegramSdkCheck
 * calls it on every Mini App page; ensureTelegramSdk calls it before its try, so a page reports once either way.
 */
export function reportMissingTelegramSdk(): void {
  if (reported || !sdkMissingInTelegram()) return;
  reported = true;
  report('warning', 'The Telegram SDK did not load', { stage: 'first-load', ...launchFacts() });
}

/**
 * Resolves once Telegram's SDK is on the page or cannot be (see the file's comment): 'present' when it is there,
 * 'loaded' when its one more try brought it (the caller makes the calls it skipped), 'missing' outside Telegram and when
 * the try failed too. Never rejects. Only a caller that draws its page after it (PageGate, TelegramDashboardRedirect)
 * asks it: an SDK that comes under a page already drawn without it leaves that page with no Back button at all.
 */
export function ensureTelegramSdk(): Promise<TelegramSdkState> {
  if (typeof window === 'undefined') return Promise.resolve('missing');
  if (window.Telegram?.WebApp) return Promise.resolve('present');
  // The try under way, or its answer: one more try a page
  if (retry) return retry;
  // A browser: nothing of Telegram's to load (the SDK, where it did load, defines Telegram.WebApp there too)
  if (!sdkMissingInTelegram()) return Promise.resolve('missing');

  reportMissingTelegramSdk();
  const facts = launchFacts();
  retry = new Promise<TelegramSdkState>((resolve) => {
    try {
      const script = document.createElement('script');
      script.src = TELEGRAM_SDK_URL;
      script.onload = () => {
        if (window.Telegram?.WebApp) {
          report('warning', 'The Telegram SDK loaded on the second try', { stage: 'retry', ...facts });
          resolve('loaded');
        } else {
          report('error', new Error('The Telegram SDK loaded on the second try but defined no Telegram.WebApp'), { stage: 'retry', ...facts });
          resolve('missing');
        }
      };
      script.onerror = () => {
        report('error', new Error('The Telegram SDK did not load on the second try either'), { stage: 'retry', ...facts });
        resolve('missing');
      };
      (document.head ?? document.documentElement).appendChild(script);
    } catch (error) {
      report('error', error, { stage: 'retry', ...facts });
      resolve('missing');
    }
  });
  return retry;
}

/** Tests only: forget the page's report and its one more try. */
export function __resetTelegramSdkForTests(): void {
  retry = null;
  reported = false;
}
