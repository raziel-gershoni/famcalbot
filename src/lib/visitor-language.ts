/**
 * The language of the zmanim screen for someone without an account who opened it in Telegram (spec
 * docs/superpowers/specs/2026-12-26-zmanim-visitor-design.md §1): BotFather's link opens /en for everybody, so the page goes once to
 * the language of the person's Telegram, when it is one of ours. In a browser the address's own language stays (the proxy's choice).
 *
 * Once in a launch, whatever the server answers there: a mark in the tab's sessionStorage names the launch and is written before the
 * move, and with a storage that does not keep it there is no move at all, so the page can never go round between two languages.
 */

import { localeOfTag, type Locale } from '@/src/utils/locale';
import { launchOf } from './home-link';
import { readInitData } from './read-init-data';
import { telegramWebApp } from './telegram-ui';

const MOVED_KEY = 'visitor-language-moved';

/** Marks this launch as moved. False when it was already, or when the tab cannot keep the mark. */
function markMoved(launch: string): boolean {
  try {
    const { sessionStorage } = window;
    if (sessionStorage.getItem(MOVED_KEY) === launch) return false;
    sessionStorage.setItem(MOVED_KEY, launch);
    return sessionStorage.getItem(MOVED_KEY) === launch;
  } catch (err) {
    console.warn('[visitor-language] the mark is unavailable; the page stays in its language:', err);
    return false;
  }
}

/**
 * The language to move to now, or null to stay: the Telegram user's, when it is one of ours and not the page's, once in a launch.
 * Asking uses the one move up, so the caller moves. Read from the SDK alone: without it the launch's data would not outlive the move.
 */
export function takeVisitorLanguage(pageLocale: string): Locale | null {
  const initData = readInitData();
  const language = localeOfTag(telegramWebApp()?.initDataUnsafe?.user?.language_code);
  if (initData === '' || language === null || language === pageLocale) return null;
  return markMoved(launchOf(initData)) ? language : null;
}
