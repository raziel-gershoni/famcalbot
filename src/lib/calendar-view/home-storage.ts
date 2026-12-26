// The calendar home's memory on the device (spec §7.1 State; Plan E Ruling 2; owner 2026-12-06):
// - the view on screen (the Agenda, or the Month's week, split or grown month: the upright handle's
//   steps; on a wide screen the Agenda | Month buttons), in sessionStorage, so every open starts on
//   the Agenda (decision 2B) while a reload inside a session keeps the view;
// - the Connect Telegram banner's close (6c-1), in localStorage: closed on this device for this account;
// - the zmanim screen's circle (zmanim-levels spec §1), in localStorage: Watch or Study, the one used last on this device, and
//   that the first example in Study was shown. It is the device's, for whoever uses it, so its key has no user_id;
// - the city and the custom someone without an account picked for that screen (zmanim-visitor spec §1), in localStorage: kept
//   here only, never on the server, and with no user_id either.
// The first two keys end with the page's own user_id as it is (a Telegram id or a DB id, never
// swapped for the other), so two accounts on one device keep their own. Every access is
// in try/catch: storage can be missing, blocked (private mode, a WebView's settings), full,
// or throw on the property read itself. A read then gives its default, and a write does
// nothing: the memory is a convenience.
//
// Pure, no React and no imports but types; nothing touches window at import, so the server render
// can import it (a read there gives the default).

import type { CityAsk } from './zmanim-list';

/** The calendar home's two panels: the Agenda and the Month (the wide buttons; the loader's windows). */
export type HomeTab = 'agenda' | 'month';

/**
 * The Month's layouts on the upright split: collapsed, the month grown over the list, or the selected
 * day's week over it (owner 2026-12-06). month-layout.ts's SplitLayout.
 */
export type MonthSplit = 'split' | 'grown' | 'week';

/** The view on screen: the Agenda, or one of the Month's layouts (the upright handle's four steps). */
export type HomeView = 'agenda' | MonthSplit;

/** The sessionStorage key for the view on screen. */
export function homeViewKey(userId: number): string {
  return 'famcal:homeView:v1:' + userId;
}

/** The localStorage key for the zmanim screen's circle. */
export const ZMAN_CIRCLE_KEY = 'zehayom:zmanCircle:v1';

/** The localStorage key for the city and the custom a visitor picked for the zmanim screen. */
export const ZMAN_PLACE_KEY = 'zehayom:zmanPlace:v1';

/** The localStorage key for the Connect Telegram banner's close. */
export function connectBannerKey(userId: number): string {
  return 'famcal:connectBanner:v1:' + userId;
}

type Area = 'sessionStorage' | 'localStorage';

/** The string under `key`, or null: no window, no storage, a throw, or nothing stored. */
function readKey(area: Area, key: string): string | null {
  try {
    if (typeof window === 'undefined') return null;
    const value: unknown = window[area].getItem(key);
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/** Stores `value` under `key`; never throws. */
function writeKey(area: Area, key: string, value: string): void {
  try {
    if (typeof window === 'undefined') return;
    window[area].setItem(key, value);
  } catch {
    // Blocked or full: the view just isn't remembered.
  }
}

/** The view this session last showed; the Agenda with no window, a throw or an unknown value. */
export function readHomeView(userId: number): HomeView {
  const view = readKey('sessionStorage', homeViewKey(userId));
  return view === 'week' || view === 'split' || view === 'grown' ? view : 'agenda';
}

/** Remembers the view on screen for this session. Never throws. */
export function writeHomeView(userId: number, view: HomeView): void {
  writeKey('sessionStorage', homeViewKey(userId), view);
}

/** Whether this device closed the Connect Telegram banner for this account; false with no window, a throw or nothing stored. */
export function readConnectBannerClosed(userId: number): boolean {
  return readKey('localStorage', connectBannerKey(userId)) === '1';
}

/** Remembers on this device that the Connect Telegram banner was closed for this account. Never throws. */
export function writeConnectBannerClosed(userId: number): void {
  writeKey('localStorage', connectBannerKey(userId), '1');
}

/** How the zmanim screen's circle opens on this device. */
export interface ZmanCircleMemory {
  view: 'watch' | 'study';
  /** The first example in Study was shown. */
  taught: boolean;
}

/** The circle as this device last had it; Watch, and nothing shown yet, with no window, a throw or a value of another form. */
export function readZmanCircle(): ZmanCircleMemory {
  const [view, taught] = (readKey('localStorage', ZMAN_CIRCLE_KEY) ?? '').split(' ');
  return { view: view === 'study' ? 'study' : 'watch', taught: taught === 'taught' };
}

/** Remembers how the circle was left. Never throws. */
export function writeZmanCircle({ view, taught }: ZmanCircleMemory): void {
  writeKey('localStorage', ZMAN_CIRCLE_KEY, taught ? `${view} taught` : view);
}

/**
 * The city a visitor last picked on this device and the custom, null if none was picked (the city's default); null with no
 * window, a throw or a value of another form. Whether the city is still a listed one is the caller's to check.
 */
export function readZmanPlace(): CityAsk | null {
  const [slug, community, ...rest] = (readKey('localStorage', ZMAN_PLACE_KEY) ?? '').split(' ');
  if (!/^[a-z\d-]+$/i.test(slug) || rest.length > 0) return null;
  if (community === undefined) return { slug, community: null };
  return community === 'sephardi' || community === 'ashkenazi' || community === 'chabad' ? { slug, community } : null;
}

/** Remembers the city and the custom on this device. Never throws. */
export function writeZmanPlace({ slug, community }: CityAsk): void {
  writeKey('localStorage', ZMAN_PLACE_KEY, community ? `${slug} ${community}` : slug);
}
