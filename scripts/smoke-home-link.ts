// Smoke test for the links that open a screen of the calendar home (src/lib/home-link.ts; spec
// docs/superpowers/specs/2026-12-25-zmanim-levels-design.md §5): t.me/<bot>?startapp=zmanim in Telegram and
// /dashboard?open=zmanim in a browser.
//
// - one fixed list (zmanim); anything else is ignored and logged by its length only;
// - the order: the launch's signed start_param first, then the address (?open, ?tgWebAppStartParam, the hash's);
// - once per launch: not after Close, Back, a reload or the full page load of a language move, and again in a new launch
//   (Telegram Web keeps one sessionStorage for the tab, so the mark names the launch); with a sessionStorage that cannot
//   keep it, once per page load; in a browser the address itself is used up;
// - the proxy keeps the query on every language redirect.
// - someone without an account (spec 2026-12-26-zmanim-visitor §1): their Telegram's language is taken once a launch, and only where
//   the tab keeps the mark (src/lib/visitor-language.ts), and the link outlives the move.
// Which answers show them the zmanim in place of the card: smoke-miniapp-gate #21-#23.
// The other steps on the way: page.tsx's session redirect (smoke-web-session #8b), TelegramDashboardRedirect and PageGate's
// language move (smoke-app-ui #9e, #9f), the home itself (smoke-calendar-home-render #127z).
//
//   bash <scratchpad>/smoke1v.sh scripts/smoke-home-link.ts

import path from 'node:path';
import { NextRequest } from 'next/server';

const ROOT = path.resolve(__dirname, '..');
type Row = Record<string, unknown>;

const results: { name: string; ok: boolean; reason?: string }[] = [];
async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, reason: err instanceof Error ? err.message : String(err) });
  }
}
const show = (v: unknown) => JSON.stringify(v);
function assertSame(got: unknown, want: unknown, what: string): void {
  if (show(got) !== show(want)) throw new Error(`${what}: got ${show(got)}, want ${show(want)}`);
}
const load = () => import(path.join(ROOT, 'src/lib/home-link.ts')) as Promise<typeof import('../src/lib/home-link')>;

/** Runs fn and returns what it logged, on any level. */
async function logged(fn: () => unknown): Promise<string[]> {
  const lines: string[] = [];
  const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  const take = (...args: unknown[]) => void lines.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '));
  Object.assign(console, { log: take, info: take, warn: take, error: take });
  try {
    await fn();
  } finally {
    Object.assign(console, saved);
  }
  return lines;
}

/** A tab's sessionStorage; 'full' reads but cannot keep, 'blocked' throws on every call. */
function storage(mode: 'ok' | 'full' | 'blocked' = 'ok', entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries));
  return {
    map,
    getItem: (k: string) => {
      if (mode === 'blocked') throw new Error('SecurityError');
      return map.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (mode !== 'ok') throw new Error('QuotaExceededError');
      map.set(k, v);
    },
  };
}

/** A launch's signed data as Telegram writes it. */
const launch = (hash: string, startParam?: string) =>
  new URLSearchParams({ user: JSON.stringify({ id: 5550001 }), auth_date: '1792000000', ...(startParam === undefined ? {} : { start_param: startParam }), hash }).toString();

/** A new document: its address, the tab's storage, the SDK's initData ('' in a browser, undefined with no SDK). */
function page(url: string, o: { store?: ReturnType<typeof storage>; initData?: string; replaceThrows?: boolean } = {}) {
  const u = new URL(url, 'https://zehayom.app');
  const location: Row = { href: u.href, pathname: u.pathname, search: u.search, hash: u.hash };
  const win: Row = {
    location,
    sessionStorage: o.store ?? storage(),
    history: {
      replaceState: (_state: unknown, _title: string, to: string) => {
        if (o.replaceThrows) throw new Error('SecurityError');
        const next = new URL(to, String(location.href));
        Object.assign(location, { href: next.href, pathname: next.pathname, search: next.search, hash: next.hash });
      },
    },
    ...(o.initData === undefined ? {} : { Telegram: { WebApp: { initData: o.initData } } }),
  };
  (globalThis as Row).window = win;
  return { address: () => `${location.pathname}${location.search}${location.hash}` };
}

async function main() {
  await check('#1 the fixed list is zmanim alone, exactly as written; anything else (another case, a path, an address, a list, nothing) is no link', async () => {
    const { HOME_LINKS, homeLinkOf, homeLinkQuery } = await load();
    assertSame(HOME_LINKS, ['zmanim'], 'the list');
    assertSame(homeLinkOf('zmanim'), 'zmanim', 'zmanim');
    for (const other of ['Zmanim', 'zmanim ', '/settings', 'https://x.y', 'constructor', '__proto__', '', ['zmanim'], null, undefined, 5]) assertSame(homeLinkOf(other), null, `for ${show(other)}`);
    assertSame([homeLinkQuery('zmanim'), homeLinkQuery(null)], ['&open=zmanim', ''], 'the query it travels in');
  });

  await check('#2 an unknown value is logged once by its length, never by its words; no value and a known one log nothing', async () => {
    const { readHomeLink } = await load();
    const secret = 'dana-cohen-0541234567';
    const lines = await logged(() => assertSame(readHomeLink(secret), null, 'the unknown value'));
    assertSame(lines, [`[home-link] unknown value ignored (${secret.length} characters)`], 'the line');
    assertSame(await logged(() => [readHomeLink('zmanim'), readHomeLink(''), readHomeLink(undefined), readHomeLink(null)]), [], 'known or none');
  });

  await check('#3 the launch\'s signed start_param, wherever the page has it: the SDK\'s initData, the launch hash with no SDK, the SDK\'s stored copy after a full page load', async () => {
    const { pendingHomeLink } = await load();
    page('/he/dashboard?user_id=5550001', { initData: launch('a1', 'zmanim') });
    assertSame(pendingHomeLink(), 'zmanim', 'the SDK');
    page(`/dashboard#tgWebAppData=${encodeURIComponent(launch('a1', 'zmanim'))}&tgWebAppVersion=8.0`);
    assertSame(pendingHomeLink(), 'zmanim', 'the hash');
    page('/he/dashboard?user_id=5550001', { store: storage('ok', { __telegram__initParams: show({ tgWebAppData: launch('a1', 'zmanim') }) }) });
    assertSame(pendingHomeLink(), 'zmanim', 'the stored copy');
    page('/he/dashboard?user_id=5550001', { initData: launch('a1') });
    assertSame(pendingHomeLink(), null, 'a launch with no start_param (the menu button)');
  });

  await check('#4 the signed value is preferred: with one the address is not read, even when the signed one is unknown; with none, ?open, then ?tgWebAppStartParam, then the hash\'s', async () => {
    const { pendingHomeLink, takeHomeLink } = await load();
    page('/dashboard?open=zmanim&tgWebAppStartParam=zmanim', { initData: launch('a1', 'other') });
    assertSame(pendingHomeLink(), null, 'an unknown signed value');
    assertSame(await logged(() => assertSame(takeHomeLink(), null, 'taken')), ['[home-link] unknown value ignored (5 characters)'], 'its line');
    for (const address of ['/dashboard?open=zmanim', '/dashboard?tgWebAppStartParam=zmanim', '/dashboard#tgWebAppVersion=8.0&tgWebAppStartParam=zmanim']) {
      page(address, { initData: launch('a1') });
      assertSame(pendingHomeLink(), 'zmanim', address);
    }
  });

  await check('#5 a start parameter the SDK kept from an earlier launch in the same tab (it merges its stored copy) is not read: the menu button after a link opens the normal home', async () => {
    const { pendingHomeLink } = await load();
    const store = storage('ok', { __telegram__initParams: show({ tgWebAppData: launch('b2'), tgWebAppStartParam: 'zmanim' }) });
    page('/he/dashboard?user_id=5550001', { store, initData: launch('b2') });
    assertSame(pendingHomeLink(), null, 'the kept parameter');
  });

  await check('#6 once per launch in Telegram: a second ask (Close, Back, the home drawn again), a reload and the page after a language move get nothing, the address\'s copy included; a new launch in the same tab opens it again', async () => {
    const { takeHomeLink, pendingHomeLink } = await load();
    const store = storage();
    page('/he/dashboard?user_id=5550001&open=zmanim', { store, initData: launch('a1', 'zmanim') });
    assertSame([pendingHomeLink(), takeHomeLink(), takeHomeLink(), pendingHomeLink()], ['zmanim', 'zmanim', null, null], 'the first page');
    page('/he/dashboard?user_id=5550001&open=zmanim', { store, initData: launch('a1', 'zmanim') });
    assertSame([pendingHomeLink(), takeHomeLink()], [null, null], 'a reload, or back to an address that still says it');
    page('/ru/dashboard?tgWebAppStartParam=zmanim', { store, initData: launch('a1', 'zmanim') });
    assertSame(pendingHomeLink(), null, 'back to the launch\'s first page');
    page('/dashboard?tgWebAppStartParam=zmanim', { store, initData: launch('c3', 'zmanim') });
    assertSame([pendingHomeLink(), takeHomeLink(), takeHomeLink()], ['zmanim', 'zmanim', null], 'a new launch in the tab');
  });

  await check('#7 asking what is pending uses nothing up: the launch\'s first page and the language move only carry it, and the page after the full load still opens it', async () => {
    const { takeHomeLink, pendingHomeLink } = await load();
    const store = storage();
    page('/en/dashboard?tgWebAppStartParam=zmanim', { store, initData: launch('a1') });
    assertSame([pendingHomeLink(), pendingHomeLink()], ['zmanim', 'zmanim'], 'before the move');
    page('/he/dashboard?user_id=5550001&open=zmanim', { store, initData: launch('a1') });
    assertSame(takeHomeLink(), 'zmanim', 'after it');
  });

  await check('#8 a sessionStorage that cannot keep the mark, or is blocked: still once per page load, and the failure is logged without the launch', async () => {
    const { takeHomeLink } = await load();
    for (const mode of ['full', 'blocked'] as const) {
      page('/he/dashboard?user_id=5550001', { store: storage(mode), initData: launch('a1b2c3d4', 'zmanim') });
      const lines = await logged(() => assertSame([takeHomeLink(), takeHomeLink()], ['zmanim', null], mode));
      if (lines.length === 0 || !lines.every((l) => l.startsWith('[home-link] the mark is unavailable:'))) throw new Error(`${mode}: ${show(lines)}`);
      if (/a1b2c3d4|5550001|zmanim/.test(lines.join('\n'))) throw new Error(`${mode}: a line holds the launch: ${show(lines)}`);
    }
  });

  await check('#9 in a browser the address is used up: ?open goes, the rest of the address stays, so a reload opens the normal home, and the same link pressed again in the tab opens it again', async () => {
    const { takeHomeLink, pendingHomeLink } = await load();
    const store = storage();
    for (let visit = 0; visit < 2; visit++) {
      const at = page('/he/dashboard?user_id=42&open=zmanim#x', { store, initData: '' });
      assertSame([pendingHomeLink(), takeHomeLink()], ['zmanim', 'zmanim'], `visit ${visit + 1}`);
      assertSame(at.address(), '/he/dashboard?user_id=42#x', 'the address after');
      assertSame([pendingHomeLink(), takeHomeLink()], [null, null], 'asked again');
    }
    assertSame([...store.map.keys()], [], 'nothing kept in the tab');
    page('/he/dashboard?user_id=42&open=zmanim', { initData: '', replaceThrows: true });
    const lines = await logged(() => assertSame([takeHomeLink(), takeHomeLink(), pendingHomeLink()], ['zmanim', null, null], 'an address that cannot be changed'));
    assertSame(lines, ['[home-link] the address could not be changed: SecurityError'], 'its line');
  });

  await check('#10 no link in the address and none in the launch: nothing is marked, logged or changed, and nothing throws with no window', async () => {
    const { takeHomeLink, pendingHomeLink } = await load();
    const store = storage();
    const at = page('/he/dashboard?user_id=5550001', { store, initData: launch('a1') });
    assertSame(await logged(() => assertSame([takeHomeLink(), pendingHomeLink()], [null, null], 'no link')), [], 'the lines');
    assertSame([[...store.map.keys()], at.address()], [[], '/he/dashboard?user_id=5550001'], 'the tab');
    delete (globalThis as Row).window;
    assertSame([takeHomeLink(), pendingHomeLink()], [null, null], 'on the server');
  });

  await check('#11 the proxy keeps the link on every language redirect, and serves BotFather\'s /en/dashboard where it is, with the ?tgWebAppStartParam Telegram adds to it', async () => {
    const proxy = (await import(path.join(ROOT, 'proxy.ts'))).default as (request: NextRequest) => Response;
    const to = (address: string, language: string) => proxy(new NextRequest(`https://zehayom.app${address}`, { headers: { 'accept-language': language } })).headers.get('location');
    assertSame(to('/dashboard?open=zmanim', 'he'), 'https://zehayom.app/he/dashboard?open=zmanim', 'the web link, Hebrew');
    assertSame(to('/dashboard?open=zmanim', 'ru'), 'https://zehayom.app/ru/dashboard?open=zmanim', 'the web link, Russian');
    assertSame(to('/dashboard?open=zmanim', 'en'), null, 'the web link, English: no redirect');
    assertSame(to('/en/dashboard?tgWebAppStartParam=zmanim', 'he'), null, 'Telegram\'s: no redirect');
    assertSame(to('/en/dashboard?user_id=5&open=zmanim', 'he'), null, 'an English account\'s: no redirect');
  });

  await check('#12 the language of a person without an account: once a launch, by a mark that names it, written before the move; nothing without a mark that stays, outside Telegram, without its script, or for a language that is not ours or is the page\'s; the link is not used up by it, and still there on the page after', async () => {
    const { takeVisitorLanguage } = (await import(path.join(ROOT, 'src/lib/visitor-language.ts'))) as typeof import('../src/lib/visitor-language');
    const { pendingHomeLink } = await load();
    /** The page of a launch by a person whose Telegram is in `language`. */
    const open = (hash: string, language: string | undefined, store = storage()) => {
      page('/en/dashboard?user_id=5550001', { store, initData: launch(hash, 'zmanim') });
      const { Telegram } = (globalThis as Row).window as { Telegram: { WebApp: Row } };
      Telegram.WebApp.initDataUnsafe = { user: { id: 5550001, ...(language === undefined ? {} : { language_code: language }) } };
      return store;
    };
    const store = open('a1', 'he');
    assertSame([takeVisitorLanguage('en'), pendingHomeLink(), [...store.map]], ['he', 'zmanim', [['visitor-language-moved', 'a1']]], 'the first page');
    open('a1', 'he', store);
    assertSame([takeVisitorLanguage('en'), takeVisitorLanguage('ru'), pendingHomeLink()], [null, null, 'zmanim'], 'the page after the move, wherever it is');
    open('b2', 'he', store);
    assertSame(takeVisitorLanguage('en'), 'he', 'a new launch in the tab');
    for (const language of ['en', 'en-US', 'fr', 'uk', '', undefined, 'hebrew']) {
      const at = open('a1', language);
      assertSame([takeVisitorLanguage('en'), at.map.size], [null, 0], `for ${language}`);
    }
    for (const mode of ['full', 'blocked'] as const) {
      open('a1', 'he', storage(mode));
      const lines = await logged(() => assertSame(takeVisitorLanguage('en'), null, mode));
      if (lines.length !== 1 || !lines[0].startsWith('[visitor-language] the mark is unavailable') || /a1|5550001/.test(lines[0])) throw new Error(`${mode}: ${show(lines)}`);
    }
    page('/dashboard?open=zmanim', { initData: '' });
    assertSame(takeVisitorLanguage('en'), null, 'a browser');
    page(`/dashboard?open=zmanim#tgWebAppData=${encodeURIComponent(launch('a1', 'zmanim'))}`);
    assertSame(takeVisitorLanguage('en'), null, 'without Telegram\'s script');
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

void main();
