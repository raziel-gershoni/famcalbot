/**
 * TEMPORARY diagnostic (2026-12-21): remove it, its component (components/app-ui/TelegramInsetsProbe.tsx), its line in
 * the (app) layout and scripts/smoke-telegram-insets-probe.ts once the chat-list header bug is fixed.
 *
 * On an iPhone, opened from the chat list, the page's top sat under Telegram's fullscreen buttons; opened from inside
 * the bot's chat it was right. The page clears them by --tg-safe-area-inset-top + --tg-content-safe-area-inset-top,
 * which telegram-web-app.js writes only when Telegram sends safe_area_changed / content_safe_area_changed. This records,
 * once per page load on a phone inside Telegram, what the page knew at its start, which of those events came, and what
 * it knew 3 s later; then asks Telegram for both safe areas again (does it answer when nothing changed?) and sends one
 * report 2 s after that to Sentry (tag telegram-insets): numbers, flags, the theme's three colours (they tell the
 * launch place apart), whether Telegram's bridge is on the page and the page's host and path, nothing personal.
 */

import { onTelegramEvent, telegramSupports, telegramWebApp } from './telegram-ui';
import { readInitData } from './read-init-data';

const PHONES = new Set(['ios', 'android', 'android_x']);
const WATCHED = ['safeAreaChanged', 'contentSafeAreaChanged', 'fullscreenChanged'] as const;

type WindowWithProbe = Window & {
  __tgInsetsProbed?: boolean;
  TelegramWebviewProxy?: unknown;
  Telegram?: { WebView?: { postEvent?: (event: string) => void } };
};
type Inset = { top?: number; bottom?: number; left?: number; right?: number } | undefined;

const n = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : -1);
const inset = (i: Inset): string => [i?.top, i?.bottom, i?.left, i?.right].map(n).join(',');

function cssVar(name: string): string {
  try {
    return document.documentElement.style.getPropertyValue(name).trim();
  } catch {
    return '?';
  }
}

/** The launch parameter `key` from the hash, else the SDK's stored copy of the launch's parameters. */
function launchParam(key: string): string | null {
  try {
    const fromHash = new URLSearchParams(window.location.hash.slice(1)).get(key);
    if (fromHash !== null) return fromHash;
  } catch {
    // No usable hash; the stored copy below
  }
  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem('__telegram__initParams') ?? 'null');
    const value = (stored as Record<string, unknown> | null)?.[key];
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

function storageFlag(key: string): boolean {
  try {
    return window.sessionStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function navigationType(): string {
  try {
    const entry = performance.getEntriesByType('navigation')[0] as { type?: string } | undefined;
    return entry?.type ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/** A hidden element whose height is env(safe-area-inset-top): what WebKit itself says the top inset is. */
function envProbe(): { read: () => number; remove: () => void } {
  try {
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:env(safe-area-inset-top,0px);visibility:hidden;pointer-events:none';
    document.body.appendChild(el);
    return {
      read: () => n(el.getBoundingClientRect().height),
      remove: () => {
        try {
          document.body.removeChild(el);
        } catch {
          // Already gone with the page
        }
      },
    };
  } catch {
    return { read: () => -1, remove: () => {} };
  }
}

export function probeTelegramInsets(schedule: (fn: () => void, ms: number) => void = (fn, ms) => void window.setTimeout(fn, ms)): void {
  if (typeof window === 'undefined') return;
  const w = window as WindowWithProbe;
  const tg = telegramWebApp();
  if (w.__tgInsetsProbed || !tg || !PHONES.has(tg.platform) || readInitData() === '' || !telegramSupports('8.0')) return;
  w.__tgInsetsProbed = true;

  const t0 = Date.now();
  const env = envProbe();
  const snapshot = (): string =>
    [
      `fs=${tg.isFullscreen === true ? 1 : 0}`,
      `safe=${inset(tg.safeAreaInset)}`,
      `content=${inset(tg.contentSafeAreaInset)}`,
      `css=${cssVar('--tg-safe-area-inset-top')}|${cssVar('--tg-content-safe-area-inset-top')}`,
      `env=${env.read()}`,
      `vh=${n(tg.viewportHeight)}`,
      `ih=${n(window.innerHeight)}`,
      `sh=${n(window.screen?.height)}`,
    ].join(' ');

  const events: string[] = [];
  const stops = WATCHED.map((name) => onTelegramEvent(name, () => void events.push(`${name}@${Date.now() - t0}`)));
  const facts = {
    platform: tg.platform,
    version: tg.version,
    launchFullscreen: launchParam('tgWebAppFullscreen') !== null,
    askedBefore: storageFlag('tg-fullscreen-asked'),
    navigation: navigationType(),
    // Telegram for iPhone installs its bridge only on the address it launched: false there means a page that moved
    proxy: typeof w.TelegramWebviewProxy !== 'undefined',
    // The host and path only: the query holds the user id
    page: `${window.location.host}${window.location.pathname}`.slice(0, 80),
    bg: tg.themeParams?.bg_color ?? '',
    header: tg.themeParams?.header_bg_color ?? '',
    button: tg.themeParams?.button_color ?? '',
    start: snapshot(),
  };

  schedule(() => {
    const settled = snapshot();
    let reRequested = false;
    const postEvent = w.Telegram?.WebView?.postEvent;
    if (typeof postEvent === 'function') {
      try {
        postEvent('web_app_request_safe_area');
        postEvent('web_app_request_content_safe_area');
        reRequested = true;
      } catch (err) {
        console.warn('[telegram-insets] The safe areas could not be asked again:', err);
      }
    }
    schedule(() => {
      const extra = { ...facts, settled, after: snapshot(), events: events.join(' '), reRequested };
      stops.forEach((stop) => stop());
      env.remove();
      import('./error-capture')
        .then((m) => m.captureWarning('Telegram insets at launch (temporary probe)', 'telegram-insets', extra))
        .catch((err: unknown) => console.error('[telegram-insets] The report could not be sent:', err, extra));
    }, 2000);
  }, 3000);
}
