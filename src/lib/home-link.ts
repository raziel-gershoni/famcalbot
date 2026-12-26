/**
 * A link that opens a screen of the calendar home (spec docs/superpowers/specs/2026-12-25-zmanim-levels-design.md §5):
 * t.me/<bot>?startapp=zmanim in Telegram, /dashboard?open=zmanim in a browser: the zmanim, on the whole day's circle.
 * What a link may open is one fixed list; an unknown value is ignored and logged by its length only.
 *
 * Where the value is, on the page that asks:
 * - Telegram puts the start parameter in the launch's signed initData (start_param), which every page of the launch can
 *   read (readInitData), and in the address of the launch's first page (?tgWebAppStartParam). The signed one is preferred;
 *   the address is read only when the signed data has none. The SDK's stored tgWebAppStartParam is never read: it stays in
 *   the tab after a later launch without one (Telegram Web).
 * - ?open=zmanim is the web link, and how the value travels between our own pages: /dashboard's redirects (page.tsx,
 *   TelegramDashboardRedirect) and the page gate's language move add homeLinkQuery().
 *
 * Once per launch: pendingHomeLink() only looks, takeHomeLink() (the calendar home, when it is ready to open the screen)
 * uses the link up. In Telegram a mark in sessionStorage names the launch by its initData's hash, so Close, Back, a reload
 * and a full page load find it used, and a new launch in the same tab does not. As with tg-fullscreen-asked
 * (telegram-ui.ts), window keeps it too, for a sessionStorage that cannot. In a browser there is no launch: the value is
 * taken out of the address, so a reload opens the normal home and pressing the link again opens the screen again.
 *
 * homeLinkOf, readHomeLink and homeLinkQuery run on the server too; the other two answer null there.
 */

import { readInitData } from './read-init-data';

/** What a link may open. */
export const HOME_LINKS = ['zmanim'] as const;
export type HomeLink = (typeof HOME_LINKS)[number];

const OPEN_PARAM = 'open';
const START_PARAM = 'tgWebAppStartParam';
const USED_KEY = 'home-link-used';

type WindowWithMark = Window & { __homeLinkUsed?: string };

/** The screen a value names, or null (none, or not on the list). */
export function homeLinkOf(value: unknown): HomeLink | null {
  return HOME_LINKS.find((link) => link === value) ?? null;
}

/** homeLinkOf, with a line for a value that is not on the list (its length only: anyone can write one). */
export function readHomeLink(value: unknown): HomeLink | null {
  const link = homeLinkOf(value);
  if (link === null && typeof value === 'string' && value !== '') console.warn(`[home-link] unknown value ignored (${value.length} characters)`);
  return link;
}

/** The link as a page's address carries it on, after its ?user_id=…; '' for none. */
export function homeLinkQuery(link: HomeLink | null): string {
  return link === null ? '' : `&${OPEN_PARAM}=${link}`;
}

/** The value the launch or the address carries, as written; null for none. */
function linkValue(initData: string): string | null {
  const signed = new URLSearchParams(initData).get('start_param');
  if (signed) return signed;
  const query = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams((window.location.hash || '').slice(1));
  // Telegram's own parameter means something only inside Telegram
  return query.get(OPEN_PARAM) || (initData !== '' && (query.get(START_PARAM) || hash.get(START_PARAM))) || null;
}

/** What a once-a-launch mark names: the launch, by its initData's hash, or the browser's page. */
export function launchOf(initData: string): string {
  return initData === '' ? 'browser' : new URLSearchParams(initData).get('hash') || 'telegram';
}

function isUsed(initData: string): boolean {
  const launch = launchOf(initData);
  if ((window as WindowWithMark).__homeLinkUsed === launch) return true;
  if (initData === '') return false;
  try {
    return window.sessionStorage.getItem(USED_KEY) === launch;
  } catch (err) {
    console.warn('[home-link] the mark is unavailable:', err);
    return false;
  }
}

function markUsed(initData: string): void {
  (window as WindowWithMark).__homeLinkUsed = launchOf(initData);
  try {
    window.sessionStorage.setItem(USED_KEY, launchOf(initData));
  } catch (err) {
    console.warn('[home-link] the mark is unavailable:', err);
  }
}

/** Takes the link out of the browser's address, the rest kept. Next's router follows it with no request (history state null). */
function clearAddress(): void {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete(OPEN_PARAM);
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  } catch (err) {
    // The address still says it: this page load remembers instead
    (window as WindowWithMark).__homeLinkUsed = launchOf('');
    console.warn('[home-link] the address could not be changed:', err);
  }
}

/** The screen this launch (or this address) still has to open, for a page that only passes it on. Uses nothing up. */
export function pendingHomeLink(): HomeLink | null {
  if (typeof window === 'undefined') return null;
  const initData = readInitData();
  const link = homeLinkOf(linkValue(initData));
  return link !== null && !isUsed(initData) ? link : null;
}

/** The same, used up: the calendar home asks it once it can open the screen (or knows it never will). An unknown value is logged here. */
export function takeHomeLink(): HomeLink | null {
  if (typeof window === 'undefined') return null;
  const initData = readInitData();
  const value = linkValue(initData);
  if (value === null || isUsed(initData)) return null;
  if (initData === '') clearAddress();
  else markUsed(initData);
  return readHomeLink(value);
}
