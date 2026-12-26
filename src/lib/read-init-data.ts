type WindowOfLaunch = Window & { __launch?: { hash: string; initData: string } };

/**
 * The Mini App's signed initData, read in the browser (PageGate, /refresh-token). No
 * imports, so client components can use it. In order:
 *
 * 1. the Telegram SDK (window.Telegram.WebApp.initData), once telegram-web-app.js has run;
 * 2. the launch URL's hash (#tgWebAppData=...), where Telegram puts it on a direct launch;
 * 3. the SDK's own copy in sessionStorage ('__telegram__initParams'), which it writes on
 *    every page it runs on. A full page load inside the webview has no hash: the
 *    dashboard's push to /refresh-token (a different root layout), or /refresh-token's
 *    move on to select-calendars. This copy still has the launch initData.
 *
 * With no SDK (it did not load) there is only the hash, and the router's first move takes it away: the page remembers it
 * (before 3, which can be an older launch's), and launchHash() hands it to a full page load.
 *
 * '' outside Telegram, where the WhatsApp session cookie is the credential.
 */
export function readInitData(): string {
  if (typeof window === 'undefined') return '';
  const fromSdk = window.Telegram?.WebApp?.initData;
  if (fromSdk) return fromSdk;
  try {
    const fromHash = new URLSearchParams(window.location.hash.slice(1)).get('tgWebAppData');
    if (fromHash) {
      (window as WindowOfLaunch).__launch = { hash: window.location.hash, initData: fromHash };
      return fromHash;
    }
  } catch {
    // No usable hash; try what is kept
  }
  const kept = (window as WindowOfLaunch).__launch;
  if (kept) return kept.initData;
  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem('__telegram__initParams') ?? 'null');
    const fromStorage = (stored as { tgWebAppData?: unknown } | null)?.tgWebAppData;
    if (typeof fromStorage === 'string') return fromStorage;
  } catch {
    // sessionStorage blocked or not JSON
  }
  return '';
}

/**
 * The launch's hash as Telegram wrote it, for a full page load inside the webview while the SDK, which keeps it otherwise,
 * is not there; '' with the SDK or in a browser.
 */
export function launchHash(): string {
  if (typeof window === 'undefined' || window.Telegram?.WebApp) return '';
  readInitData();
  return (window as WindowOfLaunch).__launch?.hash ?? '';
}

/**
 * The Telegram user's id in a launch's initData (its `user` field), as the SDK's initDataUnsafe gives it: unverified,
 * only to say which page to ask for (the server proves the initData itself). null when there is none or it does not parse.
 */
export function initDataUserId(initData: string): number | null {
  try {
    const user: unknown = JSON.parse(new URLSearchParams(initData).get('user') ?? 'null');
    const id = (user as { id?: unknown } | null)?.id;
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
  } catch {
    // Not JSON: no user to read; the caller shows its card
    return null;
  }
}

/** The header that carries initData to our API. initData never goes in a URL. */
export const INIT_DATA_HEADER = 'X-Telegram-Init-Data';

/** fetch headers for our API: the initData header inside Telegram, none outside it. */
export function initDataHeaders(): Record<string, string> {
  const initData = readInitData();
  return initData ? { [INIT_DATA_HEADER]: initData } : {};
}
