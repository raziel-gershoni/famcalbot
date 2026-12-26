/**
 * A move inside the Mini App that may land in another language (2026-12-21).
 *
 * React rebuilds <html> when a client move changes the [locale] segment, and on that rebuild it removes every attribute
 * <html> has, its style included (react-dom's commitHostSingletonAcquisition). Telegram's SDK and the launch theme script
 * (LAUNCH_THEME_SCRIPT, telegram-sdk.ts) keep their CSS variables there: the theme's colours, the viewport and the safe
 * areas under Telegram's fullscreen buttons; and Telegram sends them again only when they change. A client move to
 * another language left the page under Telegram's buttons in the fallback colours (the chat list's Open, BotFather's
 * /en/dashboard, for a Hebrew user). So a move to another language is a full page load, where the new document's SDK asks
 * Telegram for all of them at its start; a move within the page's language, or to a path outside [locale], stays the
 * router's. scripts/smoke-locale-move.ts fails on a router move in app/ or components/ that could change the language.
 */

import { routing } from '@/i18n/routing';
import { launchHash } from './read-init-data';

type AppRouter = { push: (href: string) => void; replace: (href: string) => void };

/** The language a Mini App path names in its first segment, or null when it names none. */
function languageOf(to: string): string | null {
  const first = to.split(/[/?#]/)[1] ?? '';
  return (routing.locales as readonly string[]).includes(first) ? first : null;
}

/** Moves to `to`: a full page load when it is in another language than the page's (`pageLocale`), else the router. */
export function moveInApp(router: AppRouter, to: string, pageLocale: string, how: 'push' | 'replace' = 'push'): void {
  const language = languageOf(to);
  if (language !== null && language !== pageLocale) {
    // Without Telegram's SDK the launch's signed data is in the address alone (read-init-data.ts)
    const hash = launchHash();
    if (how === 'replace') window.location.replace(to + hash);
    else window.location.assign(to + hash);
    return;
  }
  router[how](to);
}
