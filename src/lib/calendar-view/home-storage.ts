// The calendar home's memory on the device (spec §7.1 State; Plan E Ruling 2; owner 2026-12-06):
// - the view on screen (the Agenda, or the Month's week, split or grown month: the upright handle's
//   steps; on a wide screen the Agenda | Month buttons), in sessionStorage, so every open starts on
//   the Agenda (decision 2B) while a reload inside a session keeps the view;
// - the Connect Telegram banner's close (6c-1), in localStorage: closed on this device for this account.
// Both keys end with the page's own user_id as it is (a Telegram id or a DB id, never
// swapped for the other), so two accounts on one device keep their own. Every access is
// in try/catch: storage can be missing, blocked (private mode, a WebView's settings), full,
// or throw on the property read itself. A read then gives its default, and a write does
// nothing: the memory is a convenience.
//
// Pure, no React and no imports; nothing touches window at import, so the server render
// can import it (a read there gives the default).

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
