/**
 * Telegram's own browser: where a link tapped in a chat opens by default, on iPhone and Android, unless the person chose Safari or
 * Chrome in its settings. A page there is an ordinary page, but Telegram opens a t.me link of ours in the app itself, with no tap
 * needed, so the zmanim link moves into the app where the person's own place is (spec docs/superpowers/specs/2026-12-27-zman-link-design.md).
 *
 * How it is told, read from both apps' source on 2026-12-27 (iOS 13.5 BrowserWebContent.swift, Android 13.4.6 BotWebViewContainer.java):
 * - Telegram puts its bridge on the window before the page's scripts run: TelegramWebviewProxy, on Android before 12.5 TelegramWebview.
 *   The browser's name (the user agent) says nothing of Telegram there, so the server cannot tell.
 * - A Mini App has the same bridge, and moving from there would lead the page to itself. Its launch is told by its parameters
 *   (tgWebApp…, in the hash, or as telegram-web-app.js kept them; that script writes {} on an ordinary page), and on Android by its user agent.
 *
 * The browser opens before the page can say anything, so the page also sees to it that none is left under the app (owner 2026-12-27: "when
 * i close the app there is a browser to close too"), each app in its own way, read from the same source:
 * - iPhone: for a t.me link Telegram first puts the browser down as a bar, except when the address holds the words domain=oauth (its own
 *   sign-in; BrowserWebContent.swift, decidePolicyFor). Then the browser stays an ordinary screen, and opening the bot's chat drops every
 *   screen but the chat list (NavigateToChatController.swift). The link's reader passes over the word. Were the exception gone, the bar
 *   would be there again and nothing else. Never window.close() there: once the page is a bar, Telegram forgets it without taking the bar
 *   away (MinimizedContainer.swift, removeController), and no tap closes that one.
 * - Android: window.close() slides the browser away, and the app is a window of its own (ArticleViewer.java, BotWebViewSheet.java). A page
 *   may close itself while it is the only one in its tab's history. The move is handed over before the page's script goes on, so the wait
 *   is for the eye alone: the app comes first, and no bare chat between them.
 * - Anywhere else (iPad, the Mac's app) the page is left as it is.
 */

import { readInitData } from './read-init-data';

const OPENED_KEY = 'zman-app-opened';
const KEEP_FROM_BAR = '&domain=oauth';
const CLOSE_AFTER_MS = 500;
const BRIDGES = ['TelegramWebviewProxy', 'TelegramWebview'] as const;

type WindowWithMark = Window & { __zmanAppOpened?: boolean };

/** Whether this page was launched as a Mini App, with its signed data or without it (a keyboard button's launch has none). */
function isMiniApp(): boolean {
  if (readInitData() !== '' || /[#&?]tgWebApp[A-Za-z]+=/.test(window.location.hash)) return true;
  if (/\bTelegram-Android\//.test(window.navigator.userAgent)) return true;
  try {
    const kept: unknown = JSON.parse(window.sessionStorage.getItem('__telegram__initParams') ?? '{}');
    return typeof kept === 'object' && kept !== null && Object.keys(kept).some((key) => key.startsWith('tgWebApp'));
  } catch (err) {
    console.warn('[telegram-browser] the launch parameters could not be read:', err);
    return false;
  }
}

/** Whether the page is open in Telegram's own browser, not as a Mini App and not in Safari or Chrome. Client only. */
export function isTelegramBrowser(): boolean {
  return BRIDGES.some((name) => name in window) && !isMiniApp();
}

/** True the first time in this tab: the page stays under the app, and a reload of it, or coming back to it, is not a new wish to go. */
function takeTurn(): boolean {
  const page = window as WindowWithMark;
  if (page.__zmanAppOpened) return false;
  page.__zmanAppOpened = true;
  try {
    if (window.sessionStorage.getItem(OPENED_KEY) !== null) return false;
    window.sessionStorage.setItem(OPENED_KEY, '1');
  } catch (err) {
    console.warn('[telegram-browser] the mark is unavailable; a reload can open the app again:', err);
  }
  return true;
}

/** In Telegram's own browser: moves into the app by its t.me link, once in a tab, and leaves no browser under it. Anywhere else nothing happens. */
export function moveIntoTelegram(appHref: string): void {
  if (!isTelegramBrowser() || !takeTurn()) return;
  const { userAgent } = window.navigator;
  if (/\biPhone\b/.test(userAgent)) {
    window.location.replace(`${appHref}${KEEP_FROM_BAR}`);
    return;
  }
  window.location.replace(appHref);
  if (/\bAndroid\b/.test(userAgent)) window.setTimeout(() => window.close(), CLOSE_AFTER_MS);
}
