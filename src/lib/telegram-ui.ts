/**
 * The Telegram Mini App calls the calendar home makes (spec §7.1 Look, §7.6), and every
 * page's start (startTelegramView: swipe-down off, fullscreen on a phone; spec
 * 2026-12-21-fullscreen-no-swipe). Every SDK call newer than 6.0 is gated with
 * isVersionAtLeast (ready() and expand() are 6.0's own), and every call is wrapped in try/catch, so a 6.0 client, a plain browser (the SDK defines Telegram.WebApp
 * there too, at version 6.0) or a method that throws never breaks the page; in a browser
 * the in-page buttons do the same jobs.
 *
 * Client components only. Nothing here touches window at import, and while rendering on
 * the server the hooks make no call (the theme is 'light').
 */

import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react';
import { APP_TOKENS } from '@/components/app-ui/tokens';
import { readInitData } from './read-init-data';

/** The Bot API version each call needs. */
const BACK_BUTTON = '6.1';
/** A hex colour in setHeaderColor / setBackgroundColor (below 6.9 they take the theme's keywords only, and the app takes none from Telegram). */
const COLOURS = '6.9';
const BOTTOM_BAR = '7.10';
const OPEN_LINK = '6.1';
const HAPTIC = '6.1';
const VERTICAL_SWIPES = '7.7';
const SHARE_MESSAGE = '8.0';
const FULLSCREEN = '8.0';

/** Events newer than the first SDK (6.0). */
const EVENT_VERSION: Partial<Record<TelegramWebAppEventType, string>> = {
  backButtonClicked: '6.1',
  activated: '8.0',
  deactivated: '8.0',
  safeAreaChanged: '8.0',
  contentSafeAreaChanged: '8.0',
  shareMessageFailed: '8.0',
  fullscreenChanged: '8.0',
  fullscreenFailed: '8.0',
};

/** The SDK object once telegram-web-app.js has run, else null (server, script blocked). */
export function telegramWebApp(): TelegramWebApp | null {
  if (typeof window === 'undefined') return null;
  return window.Telegram?.WebApp ?? null;
}

/** Inside Telegram: the launch carried signed initData. The SDK object alone proves nothing. */
export function isInTelegram(): boolean {
  return readInitData() !== '';
}

/** Whether this client supports Bot API `version`. False with no SDK, or when the check throws. */
export function telegramSupports(version: string): boolean {
  const tg = telegramWebApp();
  if (!tg || typeof tg.isVersionAtLeast !== 'function') return false;
  try {
    return tg.isVersionAtLeast(version) === true;
  } catch {
    return false;
  }
}

/** Whether Telegram's own BackButton is there to use: inside Telegram, on a client that has it (Bot API 6.1). */
export function hasTelegramBackButton(): boolean {
  return isInTelegram() && telegramSupports(BACK_BUTTON);
}

/** Runs `call` when the client supports `version`. A throw is logged, never raised. True when it ran. */
function tgCall(version: string, what: string, call: (tg: TelegramWebApp) => void): boolean {
  const tg = telegramWebApp();
  if (!tg || !telegramSupports(version)) return false;
  try {
    call(tg);
    return true;
  } catch (err) {
    console.warn(`[telegram-ui] ${what} failed:`, err);
    return false;
  }
}

/**
 * Subscribes `handler` to a Telegram event when the client has that event (activated and
 * deactivated need Bot API 8.0). Returns the unsubscribe, a no-op when nothing subscribed.
 */
export function onTelegramEvent(event: TelegramWebAppEventType, handler: (...args: never[]) => void): () => void {
  const version = EVENT_VERSION[event] ?? '6.0';
  if (!tgCall(version, `onEvent(${event})`, (tg) => tg.onEvent(event, handler))) return () => {};
  return () => {
    tgCall(version, `offEvent(${event})`, (tg) => tg.offEvent(event, handler));
  };
}

/** The handler useTelegramBackButton has on the button now, for releaseTelegramBackButton. */
let liveBackHandler: (() => void) | null = null;

/**
 * Telegram's BackButton (Bot API 6.1+) while `active`; a tap calls the latest `onBack`.
 * - On mount it hides the button: the client keeps it across reloads.
 * - While active: one handler (onClick), then show().
 * - Whenever it stops being needed (`active` turns false, or unmount): offClick(that
 *   handler), then hide(), each on its own so a throw in one still runs the other.
 * The SDK calls every registered handler and any hide() hides the one button, so one
 * component owns it per screen: AppScreen (components/app-ui/AppScreen.tsx) makes the single
 * call and decides what a tap does.
 */
export function useTelegramBackButton(active: boolean, onBack: () => void): void {
  const back = useEffectEvent(onBack);

  useEffect(() => {
    tgCall(BACK_BUTTON, 'BackButton.hide', (tg) => tg.BackButton.hide());
  }, []);

  useEffect(() => {
    if (!active) return;
    const handler = () => back();
    tgCall(BACK_BUTTON, 'BackButton.show', (tg) => {
      tg.BackButton.onClick(handler);
      tg.BackButton.show();
    });
    liveBackHandler = handler;
    return () => {
      if (liveBackHandler === handler) liveBackHandler = null;
      tgCall(BACK_BUTTON, 'BackButton.offClick', (tg) => tg.BackButton.offClick(handler));
      tgCall(BACK_BUTTON, 'BackButton.hide', (tg) => tg.BackButton.hide());
    };
  }, [active]);
}

/**
 * Lets the BackButton go at once, outside React: offClick(the live handler, if any), then
 * hide(). For a page reload (spec §5: a chunk-load error), which runs no
 * React cleanup while the client keeps the button across it (§7.6): otherwise the page
 * after the reload would show a back button that does nothing.
 */
export function releaseTelegramBackButton(): void {
  const handler = liveBackHandler;
  liveBackHandler = null;
  if (handler) tgCall(BACK_BUTTON, 'BackButton.offClick', (tg) => tg.BackButton.offClick(handler));
  tgCall(BACK_BUTTON, 'BackButton.hide', (tg) => tg.BackButton.hide());
}

/** Telegram's swipe-down off on a 7.7+ client (never on again, never read: isVerticalSwipesEnabled is wrong after a reload); a throw is logged. */
function disableVerticalSwipes(): void {
  tgCall(VERTICAL_SWIPES, 'disableVerticalSwipes', (tg) => tg.disableVerticalSwipes());
}

/**
 * Lets Telegram's BackButton go at once, outside React, before a page reload (spec §5: a
 * chunk-load error): a reload runs no React cleanup and the client keeps the button, so
 * the page after it could otherwise show a back button that does nothing. Swipe-down needs
 * nothing here: it stays off, and the next page's start turns it off again.
 */
export function releaseTelegramControls(): void {
  releaseTelegramBackButton();
}

/** The platforms Telegram calls a phone (iPad included): fullscreen is asked there only (owner 2026-12-21). */
const PHONE_PLATFORMS = new Set(['ios', 'android', 'android_x']);
/** Set in the launch's sessionStorage once fullscreen was asked: another page or a reload in the same launch asks nothing. */
const FULLSCREEN_ASKED_KEY = 'tg-fullscreen-asked';
/**
 * This page load's own memory of the same (on window, which lives as long as the page load): read first, so a
 * sessionStorage that cannot read or cannot keep (setItem throws in a full storage) still asks once per page load.
 */
type WindowWithFlag = Window & { __tgFullscreenAsked?: boolean };

function fullscreenAsked(): boolean {
  if ((window as WindowWithFlag).__tgFullscreenAsked === true) return true;
  try {
    return window.sessionStorage.getItem(FULLSCREEN_ASKED_KEY) === '1';
  } catch (err) {
    console.warn('[telegram-ui] fullscreen flag unavailable:', err);
    return false;
  }
}

function markFullscreenAsked(): void {
  (window as WindowWithFlag).__tgFullscreenAsked = true;
  try {
    window.sessionStorage.setItem(FULLSCREEN_ASKED_KEY, '1');
  } catch (err) {
    console.warn('[telegram-ui] fullscreen flag unavailable:', err);
  }
}

/**
 * A refusal to Sentry (tag telegram-fullscreen) with its code, the platform and the Bot API version, nothing personal,
 * through error-capture loaded on the first report (as telegram-sdk.ts does), so the pages' graphs hold no Sentry.
 * ALREADY_FULLSCREEN is no refusal: the app was fullscreen without the launch saying so.
 */
function reportFullscreenRefusal(error: string | undefined, tg: TelegramWebApp): void {
  if (error === 'ALREADY_FULLSCREEN') return;
  const extra = { error: error ?? 'no error code', platform: tg.platform, version: tg.version };
  import('./error-capture')
    .then((m) => m.captureWarning('Telegram refused fullscreen', 'telegram-fullscreen', extra))
    .catch((err: unknown) => console.error('[telegram-ui] The fullscreen report could not be sent:', err, extra));
}

/**
 * One fullscreen request per launch, on a phone at Bot API 8.0+, when the app is not
 * fullscreen already (a fullscreen launch). It is never asked again in that launch, so a
 * person who left fullscreen stays out of it. A refusal is logged with its code, reported to
 * Sentry and never retried; both events are let go after the first answer.
 */
function requestPhoneFullscreen(tg: TelegramWebApp): void {
  if (!PHONE_PLATFORMS.has(tg.platform) || tg.isFullscreen === true || !telegramSupports(FULLSCREEN)) return;
  if (fullscreenAsked()) return;
  let stopFailed = () => {};
  let stopChanged = () => {};
  const letGo = () => {
    stopFailed();
    stopChanged();
  };
  stopFailed = onTelegramEvent('fullscreenFailed', (data?: { error?: string }) => {
    console.warn('[telegram-ui] fullscreen refused:', data?.error ?? 'no error code');
    reportFullscreenRefusal(data?.error, tg);
    letGo();
  });
  stopChanged = onTelegramEvent('fullscreenChanged', letGo);
  markFullscreenAsked();
  if (!tgCall(FULLSCREEN, 'requestFullscreen', (t) => t.requestFullscreen())) letGo();
}

/**
 * The one start of every Mini App page (spec docs/superpowers/specs/2026-12-21-fullscreen-no-swipe-design.md):
 * ready() and expand(), Telegram's swipe-down off (Bot API 7.7+, on every screen in both
 * orientations: owner 2026-12-21), then on a phone one fullscreen request per launch.
 * Every call is its own try: a throw is logged, never raised, and the next call still runs.
 * Swipes are only ever turned off, at every start, never read (isVerticalSwipesEnabled is
 * wrong after a reload) and never turned back on.
 */
export function startTelegramView(): void {
  const tg = telegramWebApp();
  if (!tg) return;
  for (const [what, call] of [['ready', () => tg.ready()], ['expand', () => tg.expand()]] as const) {
    try {
      call();
    } catch (err) {
      console.warn(`[telegram-ui] ${what} failed:`, err);
    }
  }
  disableVerticalSwipes();
  requestPhoneFullscreen(tg);
}

export type ColorScheme = 'light' | 'dark';

const DARK_QUERY = '(prefers-color-scheme: dark)';

/**
 * The scheme the launch's theme wrote on <html> before the first paint (--tg-color-scheme, LAUNCH_THEME_SCRIPT in
 * telegram-sdk.ts), as the SDK writes it; null when there is none.
 */
function launchColorScheme(): ColorScheme | null {
  try {
    const value = document.documentElement.style.getPropertyValue('--tg-color-scheme').trim();
    return value === 'dark' || value === 'light' ? value : null;
  } catch {
    // No document style to read: the device's scheme
    return null;
  }
}

/**
 * Telegram's colorScheme inside Telegram; there with no SDK (it did not load), the launch theme's scheme, so the page's
 * own shades match Telegram's colours; else prefers-color-scheme.
 */
function colorSchemeNow(): ColorScheme {
  if (isInTelegram()) {
    const tg = telegramWebApp();
    if (tg) return tg.colorScheme === 'dark' ? 'dark' : 'light';
    const launch = launchColorScheme();
    if (launch) return launch;
  }
  try {
    return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function subscribeColorScheme(onChange: () => void): () => void {
  if (telegramWebApp() && isInTelegram()) return onTelegramEvent('themeChanged', onChange);
  try {
    const query = window.matchMedia(DARK_QUERY);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  } catch {
    return () => {};
  }
}

const serverColorScheme = (): ColorScheme => 'light';

/** The page's own ground, as Telegram's background and bottom bar get it: the grouped one is the soft surface in a light page. */
export function groundHex(ground: 'plain' | 'grouped', scheme: ColorScheme): string {
  if (scheme === 'dark') return APP_TOKENS.dark.bg;
  return ground === 'grouped' ? APP_TOKENS.light.surface : APP_TOKENS.light.bg;
}

/** Telegram's header (and the status bar and floating buttons, which take their light or dark from it) in one hex colour, 6.9+. */
export function applyTelegramHeader(header: string): void {
  tgCall(COLOURS, `setHeaderColor(${header})`, (tg) => tg.setHeaderColor(header));
}

/**
 * Telegram's header, the area behind the page and, from 7.10, its bottom bar, in hex colours of the app's own (no
 * Telegram theme key), each call on its own. Below 6.9 no call.
 */
export function applyTelegramColours({ header, background }: { header: string; background: string }): void {
  applyTelegramHeader(header);
  applyTelegramBackground(background);
}

function applyTelegramBackground(background: string): void {
  tgCall(COLOURS, `setBackgroundColor(${background})`, (tg) => tg.setBackgroundColor(background));
  tgCall(BOTTOM_BAR, `setBottomBarColor(${background})`, (tg) => tg.setBottomBarColor(background));
}

/**
 * In a browser, the address bar's colour follows the sky's top (spec §8); inside Telegram its own header does.
 * `set` paints every theme-color meta (one is made when there is none); `restore` puts each back as it was and
 * removes the one it made, so a page outside the sky does not keep the sky's colour.
 */
function browserThemeColor(): { set: (colour: string) => void; restore: () => void } {
  const saved: { meta: Element; content: string | null }[] = [];
  let made: Element | null = null;
  return {
    set(colour) {
      try {
        const metas = document.querySelectorAll('meta[name="theme-color"]');
        if (metas.length === 0 && !made) {
          made = document.createElement('meta');
          made.setAttribute('name', 'theme-color');
          document.head.appendChild(made);
        }
        metas.forEach((meta) => {
          if (!saved.some((s) => s.meta === meta)) saved.push({ meta, content: meta.getAttribute?.('content') ?? null });
          meta.setAttribute('content', colour);
        });
        made?.setAttribute('content', colour);
      } catch (err) {
        console.warn('[telegram-ui] theme-color failed:', err);
      }
    },
    restore() {
      try {
        for (const { meta, content } of saved) {
          if (content === null) meta.removeAttribute('content');
          else meta.setAttribute('content', content);
        }
        made?.parentNode?.removeChild(made);
      } catch (err) {
        console.warn('[telegram-ui] theme-color restore failed:', err);
      }
    },
  };
}

/**
 * The page's colours for Telegram and the browser (spec 2026-12-21-sky-revamp §8). On mount, whenever `skyTop` changes
 * (at most once a minute) and on every themeChanged: the header takes the sky's top colour, the background and the
 * bottom bar the page's ground (the scheme is read when the event fires). Telegram gives light or dark only; no
 * colour of its theme is read. In a browser the theme-color meta follows `skyTop`. A null `skyTop` (the client does
 * not know the clock yet: a hydration of the server's markup) asks no header colour; the ground is asked as ever.
 * Returns the scheme to render: Telegram's colorScheme, following themeChanged, inside Telegram;
 * prefers-color-scheme in a browser; 'light' on the server.
 */
export function useTelegramTheme(ground: 'plain' | 'grouped', skyTop: string | null): ColorScheme {
  const latestSky = useRef(skyTop);
  const browserBar = useRef<ReturnType<typeof browserThemeColor> | null>(null);
  // The sky moves: only the header (and the browser's bar) is asked again
  useEffect(() => {
    latestSky.current = skyTop;
    if (skyTop === null) return;
    applyTelegramHeader(skyTop);
    if (!isInTelegram()) {
      browserBar.current ??= browserThemeColor();
      browserBar.current.set(skyTop);
    }
  }, [skyTop]);
  // Leaving the screen gives the browser's bar back what the page had
  useEffect(() => () => {
    browserBar.current?.restore();
    browserBar.current = null;
  }, []);
  useEffect(() => {
    // Its own handler: the SDK keys handlers by function, so a shared one would be
    // registered once and the first unmount would remove it for every other user.
    const background = () => groundHex(ground, colorSchemeNow());
    applyTelegramBackground(background());
    return onTelegramEvent('themeChanged', () => {
      const header = latestSky.current;
      if (header === null) applyTelegramBackground(background());
      else applyTelegramColours({ header, background: background() });
    });
  }, [ground]);
  return useSyncExternalStore(subscribeColorScheme, colorSchemeNow, serverColorScheme);
}

/**
 * Closes the Mini App: Telegram's close(), which every SDK has (Bot API 6.0). A throw is logged, never raised. Returns
 * whether it closed, so a caller can take the browser's way instead (no SDK, or a close that failed).
 */
export function closeMiniApp(): boolean {
  const tg = telegramWebApp();
  if (!tg || typeof tg.close !== 'function') return false;
  try {
    tg.close();
    return true;
  } catch (err) {
    // An error, not a warning: the person stays on a page that was meant to close
    console.error('[telegram-ui] close failed:', err);
    return false;
  }
}

/** Bot API 7.8: sharing to a story. */
const SHARE_TO_STORY = '7.8';
/** Shares `mediaUrl` to the person's story (Bot API 7.8+). A throw is logged, never raised. Returns whether it ran. */
export function shareTelegramStory(mediaUrl: string, params: Parameters<TelegramWebApp['shareToStory']>[1]): boolean {
  return tgCall(SHARE_TO_STORY, 'shareToStory', (tg) => tg.shareToStory(mediaUrl, params));
}

/**
 * Opens an http(s) link outside the Mini App (an event in Google Calendar): Telegram's
 * openLink on a 6.1+ client, else a new tab (a browser's SDK reports 6.0). Any other
 * link is refused. Returns whether it opened something.
 */
export function openExternalLink(url: string): boolean {
  let href: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    href = parsed.href;
  } catch {
    return false;
  }
  if (tgCall(OPEN_LINK, 'openLink', (tg) => tg.openLink(href))) return true;
  try {
    window.open(href, '_blank', 'noopener,noreferrer');
    return true;
  } catch {
    return false;
  }
}

/**
 * Opens a Telegram link (https://t.me/..., a person's profile) inside Telegram: the SDK's openTelegramLink on a 6.1+
 * client, else a new tab. Only an https://t.me/ link is opened (`tg://` links, other hosts, http and a look-alike host such as
 * t.me.example.com are refused). Returns whether it opened something.
 */
export function openTelegramLink(url: string): boolean {
  let href: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 't.me' || parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return false;
    href = parsed.href;
  } catch {
    return false;
  }
  if (tgCall(OPEN_LINK, 'openTelegramLink', (tg) => tg.openTelegramLink(href))) return true;
  try {
    window.open(href, '_blank', 'noopener');
    return true;
  } catch {
    return false;
  }
}

export type ShareMessageResult = 'sent' | 'closed' | 'unsupported' | 'failed';

/**
 * Telegram's chat picker for a prepared message (`shareMessage`, Bot API 8.0+). Resolves once, from whichever comes first:
 * - the callback: `sent`, or `closed` when the person left the picker (no error);
 * - `shareMessageFailed`: UNSUPPORTED is `unsupported`, USER_DECLINED is `closed`, any other error is `failed` (logged, the error's name only).
 * `unsupported` also when the client has no `shareMessage` (older than 8.0) or the call throws, so the caller can open the share link instead.
 */
export function shareTelegramMessage(msgId: string): Promise<ShareMessageResult> {
  const tg = telegramWebApp();
  if (!tg || typeof tg.shareMessage !== 'function' || !telegramSupports(SHARE_MESSAGE)) return Promise.resolve('unsupported');
  return new Promise<ShareMessageResult>((resolve) => {
    let off: () => void = () => {};
    let done = false;
    const finish = (result: ShareMessageResult) => {
      if (done) return;
      done = true;
      off();
      resolve(result);
    };
    off = onTelegramEvent('shareMessageFailed', (payload?: { error?: unknown }) => {
      const error = typeof payload?.error === 'string' ? payload.error : 'UNKNOWN_ERROR';
      if (error === 'UNSUPPORTED') return finish('unsupported');
      if (error === 'USER_DECLINED') return finish('closed');
      console.warn(`[telegram-ui] shareMessage failed: ${error}`);
      finish('failed');
    });
    // Telegram's script calls back with false first and fires shareMessageFailed right after, in the same turn: "closed" waits
    // a microtask, so the failure's reason (UNSUPPORTED, a send that failed) wins when there is one.
    const ran = tgCall(SHARE_MESSAGE, 'shareMessage', (webApp) =>
      webApp.shareMessage(msgId, (sent) => (sent ? finish('sent') : queueMicrotask(() => finish('closed')))),
    );
    if (!ran) finish('unsupported');
  });
}

/**
 * Telegram's own pop-up with one OK button; `onClose` runs once the person has dismissed it. True when it was shown.
 * False outside Telegram, or when the client throws (logged): the caller then says the same on its page.
 */
export function showTelegramAlert(message: string, onClose?: () => void): boolean {
  const tg = telegramWebApp();
  if (!tg || !isInTelegram()) return false;
  try {
    tg.showAlert(message, onClose);
    return true;
  } catch (err) {
    console.error('[telegram-ui] showAlert failed:', err);
    return false;
  }
}

/** The success tap after a reminder is marked done (Bot API 6.1+). Silent where the client has none. */
export function hapticSuccess(): void {
  tgCall(HAPTIC, 'HapticFeedback', (tg) => tg.HapticFeedback?.notificationOccurred('success'));
}

/** The tick when a day is tapped or a wheel settles (Bot API 6.1+). Silent where the client has none. */
export function hapticSelection(): void {
  tgCall(HAPTIC, 'HapticFeedback.selectionChanged', (tg) => tg.HapticFeedback?.selectionChanged());
}

/** The tap when an item is lifted to be dragged (Bot API 6.1+). Silent where the client has none. */
export function hapticImpact(): void {
  tgCall(HAPTIC, 'HapticFeedback.impactOccurred', (tg) => tg.HapticFeedback?.impactOccurred('medium'));
}

/** The tap for a drop that failed (Bot API 6.1+). Silent where the client has none. */
export function hapticError(): void {
  tgCall(HAPTIC, 'HapticFeedback', (tg) => tg.HapticFeedback?.notificationOccurred('error'));
}

/** The tap for something that can't be done: a lift of an item that can't move (Bot API 6.1+). Silent where the client has none. */
export function hapticWarning(): void {
  tgCall(HAPTIC, 'HapticFeedback', (tg) => tg.HapticFeedback?.notificationOccurred('warning'));
}
