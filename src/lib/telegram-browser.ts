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
 */

import { readInitData } from './read-init-data';

const OPENED_KEY = 'zman-app-opened';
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

/** In Telegram's own browser: moves into the app by its t.me link, once in a tab. The page goes on as it is, there and everywhere else. */
export function moveIntoTelegram(appHref: string): void {
  if (isTelegramBrowser() && takeTurn()) window.location.replace(appHref);
}
