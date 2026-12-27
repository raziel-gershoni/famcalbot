// Smoke test for what a Mini App page shows before its data arrives, and for the cards a
// page shows when nobody has proved who they are.
//
// Full height at once: PageGate renders only a loader until /api/page-data answers, and
// the page's own TelegramLayout, which called ready() and expand(), mounted only after
// that round trip. So the sheet sat at half height with Telegram's header colour for a
// whole request. PageGate now calls them on its first mount, before the fetch starts.
// share-story keeps ready() alone: it opens the story composer and closes.
//
// Ways back: the "open this from the bot" cards offered nothing to tap. In a browser the
// card now leads with a WhatsApp link that asks for a fresh magic link ("settings"; the
// landing pages' public number when the env names none), then the bot for Telegram users (a WhatsApp-only user who taps that would get a second,
// unlinked account, so it comes second and says who it is for). Inside Telegram it closes
// the Mini App, back to the chat whose buttons reopen it. A stale or used magic link used
// to land on /en/dashboard and a hard-coded English card with no link; it now gets the
// same card, in the link's language or the browser's, or that browser's own dashboard
// while its session cookie is still valid.
//
// The dashboard (calendar-home spec §7.1; Plan D, Task D7; #16-#19): always the calendar
// home, with exactly the props it takes. It loads behind the dashboard's own (app) loader,
// and its chunk starts loading while the data is in flight. The home's chunk sits inside
// PageGate's own boundary (spec §5); what it does with a failed import is the render
// smoke's #40, in real React (next/dynamic under tsx is the pages-router loadable, which
// never throws on a failed import).
//
// A link to the zmanim with nobody proved (spec 2026-12-26-zmanim-visitor; #21-#23): the zmanim screen of someone without an account
// in place of the card, for "nobody" and "no such account" only, and in Telegram once in the person's own language.
//
// The pages, PageGate's cards and its dashboard branch, the magic-link route and its
// service run for real. Faked at the boundaries: Redis (in memory), Prisma (the one user
// lookup the magic route makes), the calendar home (a placeholder that records its
// props), and the browser window. No network, no DB.
//
// Run with the fake env from the task brief (no dotenv):
//   npx tsx scripts/smoke-miniapp-gate.ts

import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const ROOT = path.resolve(__dirname, '..');
const nodeRequire = createRequire(__filename);

// Test values, used only when the fake env left them unset.
process.env.TELEGRAM_BOT_TOKEN ||= 'test';
process.env.SESSION_SECRET ||= 'test-session-secret';
process.env.CRON_SECRET ||= 'test-cron';

type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];
/** The browser's cookies, as next/headers gives them to a page; empty but where a check signs in. */
const jar = new Map<string, string>();

async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, reason: err instanceof Error ? err.message : String(err) });
  }
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const show = (value: unknown) => JSON.stringify(value);
const readSource = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const load = (rel: string): Promise<Row> => import(path.join(ROOT, rel));

// ---- Boundaries: stubs in require's cache, served to import() by a load hook ----

const Module = nodeRequire('module');
const stubs: Record<string, Row> = {};
(globalThis as Row).__smokeStubs = stubs;
if (typeof Module.registerHooks !== 'function') throw new Error('This smoke needs Node 22.15+ (module.registerHooks)');
Module.registerHooks({
  load(url: string, context: unknown, nextLoad: (u: string, c: unknown) => unknown) {
    const file = url.startsWith('file:') ? fileURLToPath(url.split('?')[0]) : '';
    if (!(file in stubs)) return nextLoad(url, context);
    const names = Object.keys(stubs[file]).filter(n => n !== 'default' && /^[A-Za-z_$][\w$]*$/.test(n));
    const source = [
      `const s = globalThis.__smokeStubs[${JSON.stringify(file)}];`,
      ...names.map(n => `export const ${n} = s[${JSON.stringify(n)}];`),
      'export default (s.__esModule ? s.default : s);',
    ].join('\n');
    return { format: 'module', source, shortCircuit: true };
  },
});

function stub(rel: string, exports: Row) {
  const filename = path.join(ROOT, rel);
  stubs[filename] = exports;
  const mod = new Module(filename);
  Object.assign(mod, { filename, loaded: true, exports });
  Module._cache[filename] = mod;
}

// ---- Fake Redis (Upstash parses JSON on read) ----

const redisStore = new Map<string, string>();
const decode = (raw: string | undefined) => {
  if (raw === undefined) return null;
  try { return JSON.parse(raw); } catch { return raw; }
};
const redisImpl: Row = {
  get: async (k: string) => decode(redisStore.get(k)),
  set: async (k: string, v: unknown) => { redisStore.set(k, typeof v === 'string' ? v : JSON.stringify(v)); return 'OK'; },
  // Reads and deletes in one tick, as GETDEL does.
  getdel: async (k: string) => { const raw = redisStore.get(k); redisStore.delete(k); return decode(raw); },
  del: async (k: string) => (redisStore.delete(k) ? 1 : 0),
};
const fakeRedis = new Proxy(redisImpl, {
  get: (t, p) => (typeof p !== 'string' || p === 'then' ? undefined : t[p] ?? (async () => null)),
});

/** What the gates rendered in place of the card for a link to the zmanim: the visitor's screen, a placeholder too (#21-#23). */
const visitors: Row[] = [];

/** What PageGate's dashboard branch rendered: the home's placeholder records its props (#16-#17). */
const rendered: { props: Row }[] = [];

function installStubs() {
  // The calendar home is a placeholder at its real path: it records the props PageGate
  // hands it and renders one marker line.
  stub('app/[locale]/(app)/dashboard/CalendarHome.tsx', {
    __esModule: true,
    default: function CalendarHome(props: Row) {
      rendered.push({ props });
      return 'smoke:CalendarHome';
    },
  });
  stub('app/[locale]/(app)/dashboard/ZmanimVisitor.tsx', {
    __esModule: true,
    default: function ZmanimVisitor(props: Row) {
      visitors.push(props);
      return 'smoke:ZmanimVisitor';
    },
  });
  stub('src/utils/redis.ts', { redis: fakeRedis });
  // next-intl/server is the request-scoped half of next-intl: outside Next its getTranslations refuses to run,
  // so the server pages' getTranslations reads the same messages through the library's own translator.
  const { createTranslator } = nodeRequire('next-intl');
  stub(path.relative(ROOT, nodeRequire.resolve('next-intl/server')), {
    __esModule: true,
    getTranslations: async ({ locale, namespace }: { locale: string; namespace: string }) =>
      createTranslator({ locale, namespace, messages: JSON.parse(readSource(`messages/${locale}.json`)) }),
  });
  // The magic route's only DB read: the account the link names (WhatsApp-only by BSUID, in Russian: no Telegram id or
  // number, so the blocklist has nothing to look up, and a link lands in the person's language).
  stub('src/utils/prisma.ts', {
    prisma: {
      user: {
        findUnique: async ({ where }: Row) => ({
          id: where.id, name: 'WA', language: 'ru', suspendedAt: null, telegramId: null, whatsappPhone: null,
          whatsappBsuid: 'IL.42', messagingPlatform: 'whatsapp', gender: 'male', googleRefreshToken: '',
          calendarAssignments: null, defaultReminderMinutes: null, sessionsValidAfter: null,
        }),
      },
      blockedIdentifier: { findFirst: async () => null },
      // signInRefusal reads the account's web sign-in ways (accountWays): this one has none
      signInIdentity: { findMany: async () => [] },
    },
  });
  // /dashboard with no user_id reads the session cookie through next/headers, which refuses outside a request: `jar`.
  stub(path.relative(ROOT, nodeRequire.resolve('next/headers')), {
    __esModule: true,
    cookies: async () => ({ get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined) }),
    headers: async () => new Headers(),
  });
}

const he = JSON.parse(readSource('messages/he.json'));

/** Server-render an element inside the providers the [locale] layout gives a client page. */
function renderHtml(el: unknown, locale: string): string {
  const React = nodeRequire('react');
  const { renderToString } = nodeRequire('react-dom/server');
  const { NextIntlClientProvider } = nodeRequire('next-intl');
  const messages = JSON.parse(readSource(`messages/${locale}.json`));
  return renderToString(React.createElement(NextIntlClientProvider, { locale, messages, timeZone: 'Asia/Jerusalem' }, el));
}

/** What a component returns (its hooks run inside a render), for reaching its handlers. */
function treeOf(component: (props: Row) => unknown, props: Row, locale: string): unknown {
  const React = nodeRequire('react');
  let tree: unknown;
  const Capture = () => { tree = component(props); return null; };
  renderHtml(React.createElement(Capture), locale);
  return tree;
}

/** Text as React writes it into HTML. */
const asHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

const LINKS = { whatsapp: 'https://wa.me/972500000000?text=settings', telegram: 'https://t.me/test_bot?start=dashboard', zmanim: 'https://t.me/test_bot?startapp=zmanim' };

/** Call a page server component as Next does. */
async function callPage(rel: string, locale: string, userId?: string): Promise<Row> {
  const page = (await load(rel)).default;
  return page({ params: Promise.resolve({ locale }), searchParams: Promise.resolve(userId ? { user_id: userId } : {}) });
}

/** A fake Telegram.WebApp that records every call; `throwOn` methods throw as old SDKs do; a `platform` adds 8.0's fullscreen members. */
function fakeWebApp(throwOn: string[] = [], version: string | null = null, platform: string | null = null) {
  const calls: string[] = [];
  const method = (name: string) => (...args: unknown[]) => {
    calls.push(args.length ? `${name}(${args.map(a => String(a)).join(',')})` : `${name}()`);
    if (throwOn.includes(name)) throw new Error(`${name}: this WebApp version rejects a hex colour`);
  };
  const webApp: Row = {
    initData: '',
    initDataUnsafe: {},
    ready: method('ready'),
    expand: method('expand'),
    close: method('close'),
    setHeaderColor: method('setHeaderColor'),
    setBackgroundColor: method('setBackgroundColor'),
    // Only a fake given a version has the 7.x members, so the existing checks see no new calls
    ...(version
      ? {
          isVersionAtLeast: (v: string) => {
            const a = version.split('.').map(Number);
            const b = v.split('.').map(Number);
            return a[0] !== b[0] ? a[0] > b[0] : (a[1] ?? 0) >= (b[1] ?? 0);
          },
          enableVerticalSwipes: method('enableVerticalSwipes'),
          disableVerticalSwipes: method('disableVerticalSwipes'),
        }
      : {}),
    ...(platform
      ? { platform, isFullscreen: false, requestFullscreen: method('requestFullscreen'), onEvent: () => undefined, offEvent: () => undefined }
      : {}),
  };
  return { webApp, calls };
}

/** Runs fn with a fake browser window (Telegram SDK included unless webApp is null). */
async function withWindow<T>(webApp: Row | null, fn: () => T | Promise<T>): Promise<T> {
  const g = globalThis as Row;
  const had = 'window' in g;
  const prev = g.window;
  g.window = {
    location: { hash: '' },
    sessionStorage: { getItem: () => null, setItem: () => undefined },
    ...(webApp ? { Telegram: { WebApp: webApp } } : {}),
  };
  try {
    return await fn();
  } finally {
    if (had) g.window = prev;
    else delete g.window;
  }
}

/** The bodies of the useEffect calls in PageGate's component, in declaration order. */
function pageGateEffects(src: string): string[] {
  const start = src.indexOf('export default function PageGate');
  assert(start >= 0, 'no PageGate component in PageGate.tsx');
  const body = src.slice(start);
  const end = body.indexOf('if (!outcome || outcome.key !== key)');
  const component = end > 0 ? body.slice(0, end) : body;
  return component.split('useEffect(').slice(1);
}

async function main() {
  installStubs();

  // ---- Full height at once ----

  await check('#1 PageGate calls ready() and expand() in an effect declared before its /api/page-data fetch effect', () => {
    const src = readSource('app/[locale]/(app)/PageGate.tsx');
    const effects = pageGateEffects(src);
    const fetchAt = effects.findIndex(e => e.includes("fetch('/api/page-data'"));
    assert(fetchAt >= 0, 'no effect fetches /api/page-data');
    // The effect either makes the calls itself or calls startMiniApp, which makes them through startTelegramView (#2 runs it)
    const helper = src.match(/export function startMiniApp\([\s\S]*?\n}\n/)?.[0] ?? '';
    const lifecycleAt = effects.findIndex(e => {
      const calls = e.includes('startMiniApp(') ? helper : e.slice(0, e.indexOf('}, ['));
      return calls.includes('startTelegramView()') || (calls.includes('.ready()') && calls.includes('.expand()'));
    });
    assert(lifecycleAt >= 0, 'no PageGate effect calls ready() and expand()');
    assert(lifecycleAt < fetchAt, `the ready/expand effect is #${lifecycleAt + 1}, the fetch effect #${fetchAt + 1}`);
  });

  await check('#2 startMiniApp: ready + expand always, swipes off on a 7.7+ client (startTelegramView, owner 2026-12-21), and never a colour: the page\'s AppScreen sets Telegram\'s header to the sky\'s top hex (6.9+) and its background and bottom bar to the app\'s ground hex (7.10 for the bar), so an 8.0 client gets no setHeaderColor, setBackgroundColor or setBottomBarColor from startMiniApp; no WebApp is no throw', async () => {
    const { startMiniApp } = await load('app/[locale]/(app)/PageGate.tsx');
    assert(typeof startMiniApp === 'function', 'PageGate exports no startMiniApp');

    const app = fakeWebApp([], '7.7');
    await withWindow(app.webApp, () => startMiniApp());
    assert(show(app.calls) === show(['ready()', 'expand()', 'disableVerticalSwipes()']), `7.7: ${show(app.calls)}`);
    const appOld = fakeWebApp();
    await withWindow(appOld.webApp, () => startMiniApp());
    assert(show(appOld.calls) === show(['ready()', 'expand()']), `without the 7.x members: ${show(appOld.calls)}`);
    // A client that takes every colour (8.0, the bottom bar's 7.10 included): startMiniApp sets none of them
    const modern = fakeWebApp([], '8.0', 'ios');
    modern.webApp.setBottomBarColor = (...args: unknown[]) => void modern.calls.push(`setBottomBarColor(${args.join(',')})`);
    await withWindow(modern.webApp, () => startMiniApp());
    assert(!modern.calls.some((c) => /^set(?:Header|Background|BottomBar)Color\(/.test(c)), `8.0: a colour from startMiniApp: ${show(modern.calls)}`);

    await withWindow(null, () => startMiniApp());

    // The purple look is gone: no header or background colour, no gradient, no purple card
    const src = readSource('app/[locale]/(app)/PageGate.tsx');
    const code = src.split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n');
    assert(!/setHeaderColor|setBackgroundColor|#667eea|#ffffff|linear-gradient|GateCard|GateActions|function GateAction\b|<GateAction\b|AlertTriangle|telegramLoader|\bLook\b|\bLOOK\b/.test(code), `a trace of the purple look is left in PageGate: ${code.match(/setHeaderColor|setBackgroundColor|#667eea|#ffffff|linear-gradient|GateCard|GateActions|function GateAction\b|<GateAction\b|AlertTriangle|telegramLoader|\bLook\b|\bLOOK\b/)?.[0]}`);
  });

  await check('#2b startMiniApp: a 7.7+ client gets disableVerticalSwipes() once and never enable; 7.6 gets none; a throw there is logged and costs nothing: a phone at 8.0 still gets its fullscreen request', async () => {
    const { startMiniApp } = await load('app/[locale]/(app)/PageGate.tsx');
    const modern = fakeWebApp([], '7.7');
    await withWindow(modern.webApp, () => startMiniApp());
    assert(modern.calls.filter(c => c === 'disableVerticalSwipes()').length === 1, `7.7: ${show(modern.calls)}`);
    assert(!modern.calls.includes('enableVerticalSwipes()'), `7.7 enabled swipes: ${show(modern.calls)}`);

    const old = fakeWebApp([], '7.6');
    await withWindow(old.webApp, () => startMiniApp());
    assert(!old.calls.some(c => c.includes('VerticalSwipes')), `7.6: ${show(old.calls)}`);

    const throws = fakeWebApp(['disableVerticalSwipes'], '8.0', 'ios');
    const logged = console.warn;
    const warned: string[] = [];
    console.warn = (...args: unknown[]) => void warned.push(args.map(a => (a instanceof Error ? a.message : String(a))).join(' '));
    try {
      await withWindow(throws.webApp, () => startMiniApp());
    } finally {
      console.warn = logged;
    }
    assert(show(throws.calls) === show(['ready()', 'expand()', 'disableVerticalSwipes()', 'requestFullscreen()']), `swipes threw: ${show(throws.calls)}`);
    assert(warned.some(w => w.startsWith('[telegram-ui] disableVerticalSwipes failed:')), `the throw was not logged: ${show(warned)}`);
  });

  await check('#3 share-story keeps ready() alone: no expand() anywhere in it', () => {
    const src = readSource('app/[locale]/(app)/share-story/page.tsx');
    assert(src.includes('tg.ready()'), 'share-story no longer calls ready()');
    assert(!/expand\s*\(/.test(src), 'share-story calls expand()');
  });

  await check("#4 the global menu button path (TelegramDashboardRedirect) is the dashboard's own, in the app look: it makes startMiniApp()'s calls (ready, expand, swipes off, and no colour) through PageGate's function, shows PageGate's app loader before its effect runs (no purple), and its gate card is the app's; the user is still pushed on", async () => {
    const src = readSource('app/[locale]/(app)/dashboard/TelegramDashboardRedirect.tsx');
    assert(src.includes('startMiniApp()'), 'it does not call startMiniApp()');
    assert(!/setHeaderColor|setBackgroundColor|#667eea|linear-gradient|Loader2/.test(src), 'a purple header, background or loader is still there');
    assert(src.includes('<PageLoader') && src.includes('<NoCredentialCard') && !/\blook=/.test(src), 'the loader and the card take a look again');
    // The first render, before any effect: the app loader inside its own AppScreen
    const { AppRouterContext } = nodeRequire('next/dist/shared/lib/app-router-context.shared-runtime');
    const React = nodeRequire('react');
    const { default: Redirect } = await load('app/[locale]/(app)/dashboard/TelegramDashboardRedirect.tsx');
    const html = renderHtml(React.createElement(AppRouterContext.Provider, { value: {} }, React.createElement(Redirect, { locale: 'he', links: LINKS })), 'he');
    assert(html.startsWith('<div class="ch-app ch-screen" data-theme="light" dir="rtl" lang="he">') && html.includes('class="ch-loader" role="status"') && html.includes(asHtml(he.pageGate.loading)), `the first render: ${html.slice(0, 160)}`);
    assert(!html.includes('#667eea') && !html.includes('linear-gradient'), 'the loader is purple');
  });

  // ---- Ways back from the "open this from the bot" cards ----

  await check('#5 gateLinks: wa.me with "settings" and t.me/<bot>?start=dashboard, and ?startapp=zmanim for the zmanim screen, from env; all fall back to the public number and bot the landing pages use', async () => {
    const { gateLinks } = await load('src/lib/gate-links.ts');
    process.env.TELEGRAM_BOT_USERNAME = 'test_bot';
    process.env.WHATSAPP_PHONE_NUMBER = '972500000000';
    const set = gateLinks();
    assert(show(set) === show(LINKS), `with env: ${show(set)}`);
    delete process.env.TELEGRAM_BOT_USERNAME;
    delete process.env.WHATSAPP_PHONE_NUMBER;
    const unset = gateLinks();
    // Without a WhatsApp line the card's only action would be the account-splitting Telegram one
    const landingNumber = readSource('src/site/config.ts').match(/const WA_PHONE = '(\d+)'/)?.[1];
    assert(landingNumber, 'the public site (src/site/config.ts) no longer names its WhatsApp number');
    assert(unset.whatsapp === `https://wa.me/${landingNumber}?text=settings`, `no WA number: ${show(unset)}`);
    assert(unset.telegram === 'https://t.me/family_calendar_telegram_bot?start=dashboard' && unset.zmanim === 'https://t.me/family_calendar_telegram_bot?startapp=zmanim', `no bot username: ${show(unset)}`);
  });

  await check('#6 every gated page hands PageGate the links from the server, and /dashboard with no user_id hands them to TelegramDashboardRedirect', async () => {
    process.env.TELEGRAM_BOT_USERNAME = 'test_bot';
    process.env.WHATSAPP_PHONE_NUMBER = '972500000000';
    const problems: string[] = [];
    for (const name of ['dashboard', 'settings', 'select-calendars', 'subscription', 'calendars', 'pair']) {
      const el = await callPage(`app/[locale]/(app)/${name}/page.tsx`, 'he', '5550001');
      if (el?.type?.name !== 'PageGate') problems.push(`${name} renders ${el?.type?.name ?? show(el)}`);
      else if (show(el.props.links) !== show(LINKS)) problems.push(`${name} links: ${show(el.props.links)}`);
    }
    const redirect = await callPage('app/[locale]/(app)/dashboard/page.tsx', 'he');
    if (redirect?.type?.name !== 'TelegramDashboardRedirect') problems.push(`dashboard without user_id renders ${redirect?.type?.name}`);
    else if (show(redirect.props.links) !== show(LINKS)) problems.push(`TelegramDashboardRedirect links: ${show(redirect.props.links)}`);
    assert(problems.length === 0, problems.join('; '));
  });

  await check('#7 the browser card (he): Sign in first, then the WhatsApp link, then the Telegram one labelled for Telegram users', async () => {
    const React = nodeRequire('react');
    const { NoCredentialCard } = await load('app/[locale]/(app)/PageGate.tsx');
    assert(typeof NoCredentialCard === 'function', 'PageGate exports no NoCredentialCard');
    const problems: string[] = [];
    {
      const html = renderHtml(React.createElement(NoCredentialCard, { inTelegram: false, links: LINKS }), 'he');
      const signIn = html.indexOf('href="/he/signin"');
      const wa = html.indexOf(`href="${LINKS.whatsapp}"`);
      const tg = html.indexOf(`href="${LINKS.telegram}"`);
      if (signIn < 0 || wa < 0 || tg < 0 || signIn > wa || wa > tg) problems.push(`Sign in link at ${signIn}, WhatsApp link at ${wa}, Telegram link at ${tg}`);
      for (const key of ['signInTitle', 'signInBody', 'signIn', 'openWhatsApp', 'openTelegram']) {
        if (!he.pageGate[key] || !html.includes(asHtml(he.pageGate[key]))) problems.push(`no pageGate.${key}`);
      }
    }
    assert(problems.length === 0, problems.join('; '));
  });

  await check('#8 the in-Telegram card: its first action opens the bot\'s chat (someone with no account presses Start there), its second closes the Mini App (back to the chat), when Telegram\'s SDK is there to do them, none without it (the SDK did not load: Telegram\'s own close is in its header), and it holds no link', async () => {
    const React = nodeRequire('react');
    const { NoCredentialCard } = await load('app/[locale]/(app)/PageGate.tsx');
    assert(typeof NoCredentialCard === 'function', 'PageGate exports no NoCredentialCard');
    const tg = fakeWebApp([], '7.7');
    tg.webApp.openTelegramLink = (url: string) => void tg.calls.push(`openTelegramLink(${url})`);
    const html = await withWindow(tg.webApp, () => renderHtml(React.createElement(NoCredentialCard, { inTelegram: true, links: LINKS }), 'he'));
    assert(html.includes(asHtml(he.pageGate.telegramBody)) && he.pageGate.close && html.includes(asHtml(he.pageGate.close)) && he.pageGate.openBotChat && html.includes(asHtml(he.pageGate.openBotChat)),
      `the card: ${html.slice(0, 300)}`);
    assert(!html.includes('wa.me') && !html.includes('t.me/') && !html.includes('/signin'), 'the in-Telegram card links out');
    // The card's action is data for the gate (Gate renders it as the card's button)
    {
      const card = (await withWindow(tg.webApp, () => treeOf(NoCredentialCard, { inTelegram: true, links: LINKS }, 'he'))) as Row;
      const clicks = (card.props.actions as Row[]).map(a => a.onClick).filter((f): f is () => void => typeof f === 'function');
      assert(clicks.length === 2 && card.props.actions.length === 2, `${clicks.length} click handlers`);
      await withWindow(tg.webApp, () => clicks.forEach((click) => click()));
      assert(show(tg.calls) === show([`openTelegramLink(${LINKS.telegram})`, 'close()']), `the clicks called ${show(tg.calls)}`);
    }
    // No SDK: the same words, no button
    const bare = await withWindow(null, () => renderHtml(React.createElement(NoCredentialCard, { inTelegram: true, links: LINKS }), 'he'));
    assert(bare.includes(asHtml(he.pageGate.telegramTitle)) && !bare.includes(asHtml(he.pageGate.close)) && !bare.includes('<button') && !bare.includes('<a '), `the card without the SDK: ${bare.slice(0, 300)}`);
  });

  await check('#9 PageGate\'s gate outcome renders the shared card with the page\'s links (or the visitor\'s zmanim: #21)', () => {
    const src = readSource('app/[locale]/(app)/PageGate.tsx');
    const gate = src.slice(src.indexOf("if (outcome.kind === 'gate')"), src.indexOf('const data = outcome.data'));
    assert(/<NoCredentialCard[^>]*inTelegram=\{outcome\.inTelegram\}[^>]*links=\{links\}/.test(gate), `the gate branch: ${gate.trim()}`);
  });

  await check('#10 the browser title no longer says the link expired (en/he/ru), and the new labels exist in all three', () => {
    const titles: Record<string, RegExp> = { en: /expired/i, he: /פג/, ru: /устарел|истек/i };
    const problems: string[] = [];
    for (const [locale, expired] of Object.entries(titles)) {
      const gate = JSON.parse(readSource(`messages/${locale}.json`)).pageGate;
      if (expired.test(gate.browserTitle)) problems.push(`${locale} title: ${gate.browserTitle}`);
      for (const key of ['signIn', 'openWhatsApp', 'openTelegram', 'openBotChat', 'close']) {
        if (typeof gate[key] !== 'string' || !gate[key].trim()) problems.push(`${locale} has no pageGate.${key}`);
      }
    }
    assert(problems.length === 0, problems.join('; '));
  });

  await check('#11 a stale or used magic link lands on /<locale>/dashboard (the link\'s locale, else Accept-Language among en/he/ru; English with its /en prefix too, so next-intl keeps it and pins it in its cookie), with no user_id and no cookie', async () => {
    const { NextRequest } = nodeRequire('next/server');
    const { GET } = await load('app/api/auth/magic/route.ts');
    const cases: [string, string | null, string][] = [
      ['token=stale&locale=he', 'ru-RU,ru;q=0.9', '/he/dashboard'],
      ['token=stale', 'ru-RU,ru;q=0.9,en;q=0.8', '/ru/dashboard'],
      ['token=stale', 'fr-FR,fr;q=0.9,he;q=0.5', '/he/dashboard'],
      ['token=stale', 'en;q=0.5, he', '/he/dashboard'],
      ['token=stale&locale=en', 'he-IL,he;q=0.9', '/en/dashboard'],
      ['token=stale&locale=xx', 'de-DE', '/en/dashboard'],
      ['token=stale', null, '/en/dashboard'],
    ];
    const problems: string[] = [];
    for (const [query, acceptLanguage, want] of cases) {
      const res: Response = await GET(new NextRequest(`http://localhost/api/auth/magic?${query}`, {
        headers: acceptLanguage ? { 'accept-language': acceptLanguage } : {},
      }));
      const to = new URL(res.headers.get('location') ?? 'http://x/none');
      if (to.pathname !== want || to.search) problems.push(`${query} + ${acceptLanguage}: ${to.pathname}${to.search} (want ${want})`);
      if (res.headers.get('set-cookie')) problems.push(`${query}: sets a cookie`);
    }
    assert(problems.length === 0, problems.join('; '));
  });

  await check('#12 a fresh magic link carries its locale, and still signs in: /<its locale>/dashboard?user_id=<id> with the session cookie', async () => {
    const { NextRequest } = nodeRequire('next/server');
    const { generateMagicLink } = await load('src/services/magic-link.ts');
    const { GET } = await load('app/api/auth/magic/route.ts');
    const link = new URL(await generateMagicLink(42, 'ru'));
    assert(link.searchParams.get('token') && link.searchParams.get('locale') === 'ru', `the link: ${link.pathname}${link.search.replace(/token=\w+/, 'token=…')}`);
    const res: Response = await GET(new NextRequest(`http://localhost${link.pathname}${link.search}`, { headers: { 'accept-language': 'he' } }));
    const to = new URL(res.headers.get('location') ?? 'http://x/none');
    assert(`${to.pathname}${to.search}` === '/ru/dashboard?user_id=42', `redirect: ${to.pathname}${to.search}`);
    assert((res.headers.get('set-cookie') ?? '').includes('__Host-famcal_session='), 'no session cookie');
  });

  await check('#13 TelegramDashboardRedirect shows the shared card when there is no Telegram user (no hard-coded English), and keeps pushing Telegram users on', () => {
    const src = readSource('app/[locale]/(app)/dashboard/TelegramDashboardRedirect.tsx');
    assert(src.includes('<NoCredentialCard'), 'it does not render NoCredentialCard');
    assert(src.includes('readInitData()'), 'it does not read initData to tell a browser from Telegram');
    assert(!/Please open this app|Type \/start in Telegram/.test(src), 'the hard-coded English card is still there');
    assert(src.includes('router.push(`/${locale}/dashboard?user_id=${userId}${link}`)'), 'Telegram users are no longer pushed to their dashboard, with the screen the link names');
  });

  await check('#15 a stale or used magic link in a browser still signed in (a valid session cookie) goes to that user\'s dashboard; a bad cookie still gets the card', async () => {
    const { NextRequest } = nodeRequire('next/server');
    const { createSessionToken, SESSION_COOKIE_NAME } = await load('src/lib/session-auth.ts');
    const { GET } = await load('app/api/auth/magic/route.ts');
    const call = async (cookie: string) => {
      const res: Response = await GET(new NextRequest('http://localhost/api/auth/magic?token=stale&locale=he', {
        headers: { 'accept-language': 'ru', cookie: `${SESSION_COOKIE_NAME}=${cookie}` },
      }));
      const to = new URL(res.headers.get('location') ?? 'http://x/none');
      return { to: `${to.pathname}${to.search}`, setCookie: res.headers.get('set-cookie') };
    };
    const signedIn = await call(createSessionToken(7, 'wa', Date.now()));
    assert(signedIn.to === '/he/dashboard?user_id=7', `valid session: ${signedIn.to}`);
    assert(!signedIn.setCookie, 'a stale link must not mint or touch a cookie');
    const [payload] = createSessionToken(7, 'wa', Date.now()).split('.');
    const forged = await call(`${payload}.forged`);
    assert(forged.to === '/he/dashboard', `forged session: ${forged.to}`);
  });

  // ---- The dashboard's two homes (spec §7.1) ----

  /** The dashboard's props as page-data sends them before the calendar home (the trial end as an ISO string). */
  const DASHBOARD: Row = {
    user: { id: 5550001, name: 'Dana', location: 'Tel Aviv', isAdmin: true },
    locale: 'he',
    sources: ['famcal'],
    googleConnected: false,
    googleState: 'none',
    trial: { isTrialing: true, daysRemaining: 5, trialEndsAt: '2026-10-21T12:00:00.000Z' },
    isEarlyAdopter: false,
    hints: { reminders: true, voiceEvents: false },
    lookahead7: false,
    jewish: false,
  };
  /** JSON with sorted keys, so a comparison ignores key order. */
  const canon = (value: unknown): string => JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v as Row).sort().map(k => [k, (v as Row)[k]]))
      : v);
  /**
   * renderPage('dashboard', props), server-rendered once the home's dynamic() chunk has
   * loaded. The first pass starts the import and shows the loader while the chunk is not
   * in yet; later passes wait for the placeholder to record its props.
   */
  const renderDashboard = async (props: Row): Promise<{ first: string; html: string }> => {
    const { renderPage } = await load('app/[locale]/(app)/PageGate.tsx');
    assert(typeof renderPage === 'function', 'PageGate exports no renderPage');
    rendered.length = 0;
    const el = renderPage('dashboard', props);
    const first = renderHtml(el, 'he');
    let html = first;
    for (let i = 0; i < 200 && rendered.length === 0; i++) {
      await new Promise(resolve => setTimeout(resolve, 5));
      html = renderHtml(el, 'he');
    }
    return { first, html };
  };

  await check('#16 the app\'s dashboard loader (the home\'s own background and a spinner, no purple) while the home loads, then CalendarHome with exactly CalendarHomeProps (user.id is the page\'s user_id)', async () => {
    // The first check that renders the home, so its chunk is not loaded yet
    const { first, html } = await renderDashboard(DASHBOARD);
    assert(first.startsWith('<div class="ch-app ch-screen" data-theme="light" dir="rtl" lang="he">') && first.includes('class="ch-loader" role="status"') && first.includes('ch-spin'), `the first pass: ${first.slice(0, 200)}`);
    assert(first.includes(asHtml(he.pageGate.loading)) && !first.includes('#667eea') && !first.includes('smoke:'), 'the loading text, no purple, no home yet');
    assert(html.includes('smoke:CalendarHome'), `rendered: ${html.slice(0, 200)}`);
    const want = {
      user: { id: 5550001, name: 'Dana', isAdmin: true },
      locale: 'he',
      sources: ['famcal'],
      googleConnected: false,
      googleState: 'none',
      hints: { reminders: true, voiceEvents: false },
      trialDaysLeft: 5,
      hasLocation: true,
      lookahead7: false,
      jewish: false,
      dafYomi: false,
      monthMode: 'gregorian',
      push: null,
    };
    assert(canon(rendered[0]?.props) === canon(want), `CalendarHome got ${canon(rendered[0]?.props)}`);
  });

  await check('#16a the calendar setting reaches the home: jewish true from the page\'s props is true on CalendarHome, and a page without it (an older server) reads as false', async () => {
    const yes = await renderDashboard({ ...DASHBOARD, jewish: true });
    assert(yes.html.includes('smoke:CalendarHome') && rendered[0]?.props.jewish === true, `jewish true: ${canon(rendered[0]?.props)}`);
    const { jewish: _gone, ...older } = DASHBOARD;
    const no = await renderDashboard(older);
    assert(no.html.includes('smoke:CalendarHome') && rendered[0]?.props.jewish === false, `no jewish: ${canon(rendered[0]?.props)}`);
  });

  await check('#16c the Daf Yomi switch reaches the home: dafYomi true from the page\'s props is true on CalendarHome, and a page without it reads as false', async () => {
    const yes = await renderDashboard({ ...DASHBOARD, dafYomi: true });
    assert(yes.html.includes('smoke:CalendarHome') && rendered[0]?.props.dafYomi === true, `dafYomi true: ${canon(rendered[0]?.props)}`);
    const no = await renderDashboard(DASHBOARD);
    assert(no.html.includes('smoke:CalendarHome') && rendered[0]?.props.dafYomi === false, `no dafYomi: ${canon(rendered[0]?.props)}`);
  });

  await check('#16b the page\'s push (6c-2: the key, the recent sign-in, the devices) reaches the home; a page without it reads as null', async () => {
    const push = { key: 'k', recentSignIn: true, devices: 2 };
    const yes = await renderDashboard({ ...DASHBOARD, push });
    assert(yes.html.includes('smoke:CalendarHome') && canon(rendered[0]?.props.push) === canon(push), `push: ${canon(rendered[0]?.props)}`);
    const no = await renderDashboard(DASHBOARD);
    assert(no.html.includes('smoke:CalendarHome') && rendered[0]?.props.push === null, `no push: ${canon(rendered[0]?.props)}`);
  });

  await check('#17 a user with Google connected: the sources and the Google facts pass through, the hints are the page\'s, and an early adopter with no location gets no trial days and hasLocation false', async () => {
    const { html } = await renderDashboard({
      ...DASHBOARD, sources: ['famcal', 'google'], googleConnected: true, googleState: 'choose',
      user: { ...DASHBOARD.user, location: '' }, isEarlyAdopter: true,
    });
    assert(html.includes('smoke:CalendarHome'), `rendered: ${html.slice(0, 200)}`);
    const got = rendered[0].props;
    assert(canon(got.sources) === canon(['famcal', 'google']) && got.googleConnected === true && got.googleState === 'choose', `CalendarHome got ${canon(got)}`);
    assert(!('calendarSource' in got) && !('needsOAuth' in got) && !('needsCalendars' in got), `no legacy fact: ${canon(got)}`);
    assert(canon(got.hints) === canon({ reminders: true, voiceEvents: false }), `hints ${canon(got.hints)}`);
    assert(got.trialDaysLeft === null && got.hasLocation === false, `trialDaysLeft ${show(got.trialDaysLeft)}, hasLocation ${show(got.hasLocation)}`);
  });

  await check('#18 PRELOAD.dashboard starts the home\'s chunk; every page is drawn in the app\'s look (there is no look to choose any more), and Settings\', Subscription\', Pair\'s, Calendars\' and Select calendars\' chunks load behind the app\'s loader on their own (grouped) ground, as GROUND says; no page or loader has the purple look or the old light look any more', () => {
    const src = readSource('app/[locale]/(app)/PageGate.tsx');
    const block = (name: string) => {
      const at = src.indexOf(`const ${name}`);
      return at < 0 ? '' : src.slice(at, src.indexOf('\n};', at));
    };
    const preload = block('PRELOAD');
    const entry = preload.slice(preload.indexOf('dashboard:'), preload.indexOf('settings:'));
    assert(entry.includes("import('./dashboard/CalendarHome')"), `no CalendarHome chunk in PRELOAD.dashboard: ${entry.trim() || '(not found)'}`);
    assert(!entry.includes('DashboardClient'), `PRELOAD.dashboard: ${entry.trim()}`);
    assert(/const groupedAppLoader = \(\) => <PageLoader ground="grouped" \/>;/.test(src) && /const appLoader = \(\) => <PageLoader \/>;/.test(src), 'the loaders draw the app look, the grouped one on the grouped ground');
    for (const page of ['Settings', 'Subscription', 'Pair', 'Calendars', 'SelectCalendars']) assert(new RegExp(`const ${page} = dynamic\\([^\\n]*loading: groupedAppLoader`).test(src), `${page}'s chunk loads behind the app's loader on its own (grouped) ground`);
    const ground = block('GROUND');
    for (const page of ['settings', 'subscription', 'pair', 'calendars', "'select-calendars'"]) assert(new RegExp(`\\n\\s*${page}: 'grouped',`).test(ground), `${page} is drawn on the grouped ground: ${ground}`);
    assert(!/\n\s*dashboard: 'grouped'/.test(ground), `the dashboard is plain: ${ground}`);
    // The light look (the Calendars page's own, Tailwind) and the purple one (Select calendars') are gone: the Look type, the loaders, the gate card and startMiniApp's branches
    assert(!/'light'|lightLoader|look === 'light'|bg-gradient-to-br|text-indigo|min-h-screen|export type Look|\blook\b/.test(src.replace(/data-theme|color-scheme|\blight theme\b/g, '').split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n')), 'a trace of a look is left in PageGate');
  });

  await check('#19 the calendar home\'s chunk sits inside PageGate\'s own boundary (the home\'s boundary lives inside that chunk), which reads the reload guard from the leaf reload-guard, never the home\'s code', async () => {
    const { renderPage, HomeChunkBoundary } = await load('app/[locale]/(app)/PageGate.tsx');
    assert(typeof HomeChunkBoundary === 'function', 'PageGate exports no HomeChunkBoundary');
    const on = renderPage('dashboard', DASHBOARD);
    assert(on?.type === HomeChunkBoundary, `the root is ${on?.type?.name ?? show(on?.type)}`);
    const home = on.props.children;
    assert(home?.props?.user?.id === 5550001 && home.props.hints?.reminders === true, `inside it, the home with its props: ${canon(home?.props)}`);
    const src = readSource('app/[locale]/(app)/PageGate.tsx');
    assert(src.includes("from '@/src/lib/calendar-view/reload-guard'"), 'the guard does not come from reload-guard');
    assert(!/calendar-view\/(?:home-client|home-loader|store|format)'|dashboard\/HomeErrorBoundary'/.test(src), 'PageGate imports the home\'s client code, which every page would then load');
    const leaf = readSource('src/lib/calendar-view/reload-guard.ts');
    assert(!/^import /m.test(leaf), 'reload-guard imports something');
  });

  await check("#20 a missing user_id gives the app's MissingParameterCard on all seven pages that had their own copy (settings, admin-panel, feedback, select-calendars, calendars, pair and refresh-token), in en, he and ru, with its text from messages and none of the old inline cards; subscription still answers notFound; select-calendars' three notices are StateCards in an AppScreen with their copy from messages in en, he and ru and nothing from the server (googleReconnect, a dead Google token, with Reconnect Google to /refresh-token and Disconnect Google under it)", async () => {
    const { renderToString } = nodeRequire('react-dom/server');
    const problems: string[] = [];
    const old = (html: string) => /Missing Parameter|user_id parameter is required|Missing user_id|#667eea|linear-gradient|text-rose-600/.test(html);
    for (const locale of ['en', 'he', 'ru']) {
      const copy = JSON.parse(readSource(`messages/${locale}.json`)).ui.missingParameter;
      for (const name of ['settings', 'admin-panel', 'feedback', 'select-calendars', 'calendars', 'pair']) {
        const el = await callPage(`app/[locale]/(app)/${name}/page.tsx`, locale);
        if (el?.type?.name !== 'MissingParameterCard') {
          problems.push(`${locale} ${name} renders ${el?.type?.name ?? show(el)}`);
          continue;
        }
        const html = renderHtml(el, locale);
        if (!html.includes(asHtml(copy.title)) || !html.includes(asHtml(copy.body)) || old(html)) problems.push(`${locale} ${name}: ${html.slice(html.indexOf('<h1'), html.indexOf('<h1') + 160)}`);
        if (!html.startsWith(`<div class="ch-app ch-screen" data-theme="light" dir="${locale === 'he' ? 'rtl' : 'ltr'}" lang="${locale}">`) || !html.includes('<h1 class="ch-home-card-title">')) problems.push(`${locale} ${name}: not an AppScreen with the card's h1`);
      }
      // refresh-token sits outside [locale]: its page brings its own provider, in English
      const refresh = await callPage('app/(connect)/refresh-token/page.tsx', locale);
      const html = renderToString(refresh);
      const en = JSON.parse(readSource('messages/en.json')).ui.missingParameter;
      if (!html.includes(asHtml(en.title)) || !html.includes(asHtml(en.body)) || old(html) || !html.includes('lang="en"')) problems.push(`refresh-token: ${html.slice(0, 200)}`);
    }
    let threw = false;
    try {
      await callPage('app/[locale]/(app)/subscription/page.tsx', 'en');
    } catch (err) {
      threw = /NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/.test(String((err as Row)?.digest ?? err));
    }
    if (!threw) problems.push('subscription without a user_id no longer calls notFound()');
    // The notices of select-calendars: their copy from messages in each language, no raw key, nothing from the server
    for (const locale of ['en', 'he', 'ru']) {
      const m = JSON.parse(readSource(`messages/${locale}.json`));
      const gate = await callPage('app/[locale]/(app)/select-calendars/page.tsx', locale, '5550001');
      const notices = gate.props.notices as Row;
      const root = `<div class="ch-app ch-screen" data-theme="light" dir="${locale === 'he' ? 'rtl' : 'ltr'}" lang="${locale}">`;
      const none = renderHtml(notices.noGoogleToken, locale);
      if (!none.startsWith(root) || !none.includes(asHtml(m.calendars.noGoogle.title)) || !none.includes(asHtml(m.calendars.noGoogle.body)) || old(none) || /calendars\.noGoogle|No Google Token/.test(none)) problems.push(`${locale} noGoogleToken: ${none.slice(none.indexOf('<h1'), none.indexOf('<h1') + 220)}`);
      const error = renderHtml(notices.error, locale);
      const retry = `<a class="ch-btn ch-btn-primary ch-home-card-action" href="/${locale}/select-calendars?user_id=5550001">${asHtml(m.pageGate.retry)}</a>`;
      if (!error.startsWith(root) || !error.includes(asHtml(m.pageGate.errorTitle)) || !error.includes(asHtml(m.pageGate.errorBody)) || !error.includes(retry) || old(error)) problems.push(`${locale} error: ${error.slice(error.indexOf('<h1'), error.indexOf('<h1') + 300)}`);
      // The server's message never reaches the page: no fallback text, and no detail in the wire type or in PageGate
      if (/Unknown error|Try Again|NoticeDetail/.test(error)) problems.push(`${locale} error notice shows server detail or old copy`);
      // A token Google refused (menu revamp §4): its own card, Reconnect Google as a full page load of /refresh-token, Disconnect under it
      const { AppRouterContext } = nodeRequire('next/dist/shared/lib/app-router-context.shared-runtime');
      const React = nodeRequire('react');
      const dead = renderHtml(React.createElement(AppRouterContext.Provider, { value: {} }, notices.googleReconnect), locale);
      const reconnect = `<a class="ch-btn ch-btn-primary ch-home-card-action" href="/refresh-token?user_id=5550001">${asHtml(m.selectCalendars.account.reconnect)}</a>`;
      if (!dead.startsWith(root.replace('ch-screen"', 'ch-screen ch-grouped"')) || !dead.includes(asHtml(m.selectCalendars.reconnectCard.title)) || !dead.includes(asHtml(m.selectCalendars.reconnectCard.body)) || !dead.includes(reconnect) || !dead.includes(asHtml(m.settings.googleDisconnect.button)) || dead.includes(asHtml(m.pageGate.retry)) || old(dead)) problems.push(`${locale} googleReconnect: ${dead.slice(0, 600)}`);
    }
    for (const rel of ['app/[locale]/(app)/PageGate.tsx', 'src/lib/page-data.ts']) {
      const code = readSource(rel).split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n');
      if (/NoticeDetail|\bdetail\b/.test(code)) problems.push(`${rel} still carries a notice detail`);
    }
    assert(problems.length === 0, problems.join('; '));
  });

  // ---- A link to the zmanim, and nobody proved ----

  const HASH = 'f00d';
  /** A launch's signed data; `language` is the person's in Telegram. */
  const launchOf = (o: { link?: string; user?: boolean; hash?: string } = {}) =>
    new URLSearchParams({ ...(o.user === false ? {} : { user: '{"id":5550001}' }), auth_date: '1792000000', ...(o.link === undefined ? {} : { start_param: o.link }), hash: o.hash ?? HASH }).toString();
  interface GateRun {
    page?: string;
    locale?: string;
    /** The answer of /api/page-data. */
    status?: number;
    search?: string;
    /** In Telegram: the launch's data, and the language of the person's Telegram; without its script `sdk` is false. */
    initData?: string;
    language?: string;
    sdk?: boolean;
    /** What Telegram's apps put on the window of a page: its bridge, under either name. */
    bridge?: 'TelegramWebviewProxy' | 'TelegramWebview';
    /** The address's hash, and the browser's own name. */
    hash?: string;
    agent?: string;
    /** The tab's own storage, which outlives a page; it can keep nothing. */
    tab?: Map<string, string>;
    keeps?: boolean;
  }
  const fakeDom = await import(path.join(ROOT, 'scripts/lib/fake-dom.ts')) as Row;
  /** PageGate, or with `redirect` /dashboard without a user, mounted as a page: what it draws, and where it moves. */
  const runGate = async (o: GateRun, redirect: boolean | 'zmanim' = false): Promise<{ text: string; moves: string[]; visitor: Row | null; lines: string[] }> => {
    const React = nodeRequire('react');
    const { NextIntlClientProvider } = nodeRequire('next-intl');
    const { AppRouterContext } = nodeRequire('next/dist/shared/lib/app-router-context.shared-runtime');
    const { default: PageGate } = await load('app/[locale]/(app)/PageGate.tsx');
    const { default: Redirect } = await load('app/[locale]/(app)/dashboard/TelegramDashboardRedirect.tsx');
    fakeDom.installWindow();
    const { fakeWindow } = fakeDom;
    const moves: string[] = [];
    const lines: string[] = [];
    const tab = o.tab ?? new Map<string, string>();
    const locale = o.locale ?? 'en';
    fakeWindow.sessionStorage = { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => void (o.keeps === false ? undefined : tab.set(k, v)), removeItem: (k: string) => void tab.delete(k) };
    for (const name of ['TelegramWebviewProxy', 'TelegramWebview']) delete fakeWindow[name];
    if (o.bridge) fakeWindow[o.bridge] = {};
    fakeWindow.navigator = { userAgent: o.agent ?? 'Mozilla/5.0 (iPhone) Version/19.0 Mobile/15E148 Safari/604.1' };
    delete fakeWindow.__zmanAppOpened;
    delete fakeWindow.__launch;
    fakeWindow.location = { hash: o.hash ?? '', search: o.search ?? '', replace: (to: string) => void moves.push(to), assign: (to: string) => void moves.push(`assign ${to}`) };
    // The page's closing is a move too, with how long it waited (the wait itself is cut short)
    let waited = 0;
    fakeWindow.setTimeout = (fn: () => void, ms = 0) => setTimeout(() => {
      waited = ms;
      fn();
    }, 1);
    fakeWindow.close = () => void moves.push(`close after ${waited}`);
    const tg = fakeDom.fakeTelegram([], '8.0');
    tg.initData = o.initData ?? '';
    tg.initDataUnsafe = o.initData?.includes('user=') ? { user: { id: 5550001, ...(o.language ? { language_code: o.language } : {}) } } : {};
    fakeWindow.Telegram = o.sdk === false ? undefined : { WebApp: tg };
    const kept = { fetch: globalThis.fetch, warn: console.warn, error: console.error };
    const keep = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
    Object.assign(console, { warn: keep, error: keep });
    globalThis.fetch = (async () => new Response('{"error":"no"}', { status: o.status ?? 401 })) as typeof fetch;
    visitors.length = 0;
    const router = { push: (to: string) => void moves.push(`push ${to}`), replace: (to: string) => void moves.push(`router ${to}`), prefetch: () => undefined, back: () => undefined, forward: () => undefined, refresh: () => undefined };
    const el = redirect
      ? React.createElement(Redirect, { locale, links: LINKS, ...(redirect === 'zmanim' ? { opens: 'zmanim' } : {}) })
      : React.createElement(PageGate, { page: o.page ?? 'dashboard', userId: 5550001, locale, links: LINKS });
    try {
      const m = fakeDom.mount(React.createElement(AppRouterContext.Provider, { value: router }, React.createElement(NextIntlClientProvider, { locale, messages: JSON.parse(readSource(`messages/${locale}.json`)), timeZone: 'Asia/Jerusalem' }, el)));
      await React.act(async () => {
        for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 2));
      });
      const text = m.container.textContent.replace(/<style>.*?<\/style>/g, '');
      m.unmount();
      return { text, moves, visitor: visitors.at(-1) ?? null, lines };
    } finally {
      globalThis.fetch = kept.fetch;
      Object.assign(console, { warn: kept.warn, error: kept.error });
      fakeWindow.Telegram = undefined;
      delete fakeWindow.setTimeout;
      delete fakeWindow.close;
      delete (globalThis as Row).window;
      delete (globalThis as Row).document;
    }
  };
  const en = JSON.parse(readSource('messages/en.json')).pageGate;
  const CARD = { browser: en.signInTitle, telegram: en.telegramTitle };
  const shows = (got: { text: string; visitor: Row | null }): string => (got.text.includes('smoke:ZmanimVisitor') ? 'visitor' : got.text.includes(CARD.browser) ? 'browser card' : got.text.includes(CARD.telegram) ? 'telegram card' : got.text.includes(en.errorTitle) ? 'error' : 'loader');

  await check('#21 PageGate, with a link to the zmanim: "nobody" (401) and "no such account" (404) show the visitor\'s screen, in Telegram and in a browser, with the page\'s language and links and whether it is Telegram; a 403 (a suspended account), a failure and every page but the dashboard keep their card, and so does everything with no link or an unknown one; looking uses nothing up, so a reload shows the screen again', async () => {
    const link = '?user_id=5550001&open=zmanim';
    const signed = launchOf({ link: 'zmanim' });
    const cases: [string, GateRun, string][] = [
      ['a browser, 401', { status: 401, search: link }, 'visitor'],
      ['a browser, 404', { status: 404, search: link }, 'visitor'],
      ['Telegram, 401', { status: 401, initData: signed }, 'visitor'],
      ['Telegram, 404, the address\'s link', { status: 404, initData: launchOf(), search: link }, 'visitor'],
      ['a browser, 403', { status: 403, search: link }, 'browser card'],
      ['Telegram, 403', { status: 403, initData: signed }, 'telegram card'],
      ['a failure', { status: 500, search: link }, 'error'],
      ['settings', { page: 'settings', status: 401, search: link }, 'browser card'],
      ['settings in Telegram', { page: 'settings', status: 404, initData: signed }, 'telegram card'],
      ['no link', { status: 401, search: '?user_id=5550001' }, 'browser card'],
      ['no link in Telegram', { status: 404, initData: launchOf() }, 'telegram card'],
      ['an unknown link', { status: 401, search: '?user_id=5550001&open=other' }, 'browser card'],
    ];
    const { VisitorZmanim, HomeChunkBoundary } = await load('app/[locale]/(app)/PageGate.tsx');
    assert(VisitorZmanim({ locale: 'en', inTelegram: false, links: LINKS }).type === HomeChunkBoundary, 'its chunk is outside the boundary that reloads once');
    for (const [name, o, want] of cases) {
      for (let visit = 0, tab = new Map<string, string>(); visit < 2; visit++) {
        const got = await runGate({ ...o, tab });
        assert(shows(got) === want && got.moves.length === 0, `${name}, visit ${visit + 1}: ${shows(got)} ${show(got.moves)}`);
        if (want === 'visitor') assert(show(got.visitor) === show({ locale: 'en', inTelegram: Boolean(o.initData), links: LINKS }), `${name}: ${show(got.visitor)}`);
        assert(got.lines.length === 0, `${name}: ${show(got.lines)}`);
      }
    }
  });

  await check('#22 /dashboard with no user to send on (TelegramDashboardRedirect): with a link to the zmanim the visitor\'s screen, in a browser and in a launch without a user; without one the card; a Telegram user goes on to the dashboard with the link as before', async () => {
    const at = async (o: GateRun) => runGate(o, true);
    const browser = await at({ search: '?open=zmanim', locale: 'en' });
    assert(shows(browser) === 'visitor' && show(browser.visitor) === show({ locale: 'en', inTelegram: false, links: LINKS }), `a browser: ${shows(browser)}`);
    const nobody = await at({ initData: launchOf({ link: 'zmanim', user: false }) });
    assert(shows(nobody) === 'visitor' && nobody.visitor?.inTelegram === true, `no user: ${shows(nobody)}`);
    assert(shows(await at({})) === 'browser card' && shows(await at({ initData: launchOf({ user: false }) })) === 'telegram card' && shows(await at({ search: '?open=other' })) === 'browser card', 'no link: always the card');
    const user = await at({ initData: launchOf({ link: 'zmanim' }), language: 'he' });
    assert(show(user.moves) === show(['push /en/dashboard?user_id=5550001&open=zmanim']) && user.visitor === null, `a user: ${show(user.moves)}`);
  });

  await check('#22a /zman, the one short address: a signed-in browser goes on to its own home on the circle; without a session the visitor\'s screen with nothing in the address, and a Telegram user on to the dashboard with the link; its preview is its own (title, words, the picture of the circle, the address it is shared by) in each language, and it is kept out of search', async () => {
    const { default: Page, generateMetadata } = await load('app/[locale]/(link)/zman/page.tsx');
    const S = await load('src/lib/session-auth.ts');
    for (const [locale, prefix] of [['he', '/he'], ['en', ''], ['ru', '/ru']]) {
      jar.set(S.SESSION_COOKIE_NAME, S.createSessionToken(42, 'google', Date.now() - 1000));
      let went = '';
      try {
        await Page({ params: Promise.resolve({ locale }) });
      } catch (err) {
        went = String((err as Row).digest ?? err);
      }
      assert(went.includes(`;${prefix}/dashboard?user_id=42&open=zmanim;`), `${locale}: ${went}`);
      jar.delete(S.SESSION_COOKIE_NAME);
      const el = await Page({ params: Promise.resolve({ locale }) });
      assert(el.props.opens === 'zmanim' && el.props.locale === locale && el.props.links.zmanim.endsWith('?startapp=zmanim'), `${locale}: ${show(el.props)}`);
      const words = JSON.parse(readSource(`messages/${locale}.json`)).zmanimSite.link;
      const meta = await generateMetadata({ params: Promise.resolve({ locale }) });
      const image = meta.openGraph.images[0];
      assert(meta.title.absolute === words.title && meta.openGraph.title === words.title && meta.openGraph.description === words.description, `${locale}: ${show(meta.title)}`);
      assert(image.url === `/og/zman-${locale}.png` && image.alt === words.imageAlt && image.width === 1200 && meta.twitter.images[0].url === image.url, `${locale}: ${show(image)}`);
      // Added to the Home Screen it opens here again, by a manifest of its own (the site's starts at the calendar)
      const { GET, generateStaticParams } = await load('app/zman-manifest/[file]/route.ts');
      const file = String(meta.manifest).split('/').pop() ?? '';
      const manifest = (await (await GET(new Request('https://zehayom.app'), { params: Promise.resolve({ file }) })).json()) as Row;
      assert(meta.manifest === `/zman-manifest/${locale}.webmanifest` && generateStaticParams().some((p: Row) => p.file === file), `${locale}: ${meta.manifest}`);
      assert(manifest.start_url === `/${locale}/zman` && manifest.id === manifest.start_url && manifest.name === JSON.parse(readSource(`messages/${locale}.json`)).calendarHome.zmanimList.titleOther && manifest.icons.length === 3 && manifest.display === 'standalone', `${locale}: ${show(manifest)}`);
      assert((await GET(new Request('https://zehayom.app'), { params: Promise.resolve({ file: 'fr.webmanifest' }) })).status === 404, 'a language that is not ours');
      assert(String(meta.metadataBase) === 'https://zehayom.app/' && meta.openGraph.url === `https://zehayom.app${prefix}/zman` && meta.alternates.canonical === meta.openGraph.url && meta.robots.index === false, `${locale}: ${show(meta.alternates)}`);
    }
    const browser = await runGate({ locale: 'en' }, 'zmanim');
    assert(shows(browser) === 'visitor' && browser.moves.length === 0 && browser.visitor?.inTelegram === false, `a browser: ${shows(browser)}, ${show(browser.moves)}`);
    const user = await runGate({ initData: launchOf(), language: 'he' }, 'zmanim');
    assert(show(user.moves) === show(['push /en/dashboard?user_id=5550001&open=zmanim']), `a Telegram user: ${show(user.moves)}`);
  });

  await check('#22c in Telegram\'s own browser (a link tapped in a chat; its bridge under the new name or the old one) the link moves into the app there, once in a tab, with the visitor\'s circle drawn under it; never from inside a Mini App, whose launch is told by its hash, by what its script kept or by Android\'s name for it, never in another browser, and never for a page without the link; and no browser is left under the app: on an iPhone by the word that keeps Telegram from minimising the page (and never by a closing, which leaves a bar there that nothing removes), on Android by the page closing itself after the move, and anywhere else the page is left alone', async () => {
    const plainApp = 'https://t.me/test_bot?startapp=zmanim';
    const app = `${plainApp}&domain=oauth`;
    const android = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36';
    for (const bridge of ['TelegramWebviewProxy', 'TelegramWebview'] as const) {
      const closes = await runGate({ bridge, agent: android }, 'zmanim');
      assert(show(closes.moves) === show([plainApp, 'close after 500']) && shows(closes) === 'visitor', `Android, ${bridge}: ${show(closes.moves)}`);
    }
    for (const agent of ['Mozilla/5.0 (iPad; CPU OS 19_0 like Mac OS X) Mobile/15E148', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/19.0 Safari/605.1.15']) {
      const left = await runGate({ bridge: 'TelegramWebviewProxy', agent }, 'zmanim');
      assert(show(left.moves) === show([plainApp]), `${agent}: ${show(left.moves)}`);
    }
    const reload = new Map<string, string>([['zman-app-opened', '1']]);
    assert((await runGate({ bridge: 'TelegramWebviewProxy', agent: android, tab: reload }, 'zmanim')).moves.length === 0, 'a page that does not move closes nothing');
    for (const bridge of ['TelegramWebviewProxy', 'TelegramWebview'] as const) {
      for (const [name, o, redirect] of [['/zman', {}, 'zmanim'], ['/dashboard?open=zmanim', { search: '?open=zmanim' }, true]] as [string, GateRun, true | 'zmanim'][]) {
        const tab = new Map<string, string>();
        const got = await runGate({ ...o, bridge, tab }, redirect);
        assert(show(got.moves) === show([app]) && shows(got) === 'visitor' && got.visitor?.inTelegram === false, `${name}, ${bridge}: ${show(got.moves)}, ${shows(got)}`);
        const again = await runGate({ ...o, bridge, tab }, redirect);
        assert(again.moves.length === 0 && shows(again) === 'visitor', `${name}: a reload moves again`);
      }
    }
    // A session that was ended comes here by way of the dashboard (the cookie looked good): page-data refuses it, and the move is the same
    const ended = await runGate({ bridge: 'TelegramWebviewProxy', status: 401, search: '?user_id=5550001&open=zmanim' });
    assert(show(ended.moves) === show([app]) && shows(ended) === 'visitor', `an ended session: ${show(ended.moves)}`);
    // A tab that keeps nothing moves all the same, once on this page
    assert((await runGate({ bridge: 'TelegramWebviewProxy', keeps: false }, 'zmanim')).moves.length === 1, 'a tab that keeps nothing');
    const stays: [string, GateRun, boolean | 'zmanim'][] = [
      ['another browser', {}, 'zmanim'],
      ['a launch in the hash', { bridge: 'TelegramWebviewProxy', hash: '#tgWebAppVersion=8.0&tgWebAppPlatform=ios' }, 'zmanim'],
      ['a launch its script kept', { bridge: 'TelegramWebviewProxy', tab: new Map([['__telegram__initParams', '{"tgWebAppVersion":"8.0"}']]) }, 'zmanim'],
      ['a Mini App on Android', { bridge: 'TelegramWebviewProxy', agent: 'Mozilla/5.0 (Linux; Android 16) Chrome/143.0 Mobile Safari/537.36 Telegram-Android/13.4.6 (Google Pixel; Android 16; SDK 36; HIGH)' }, 'zmanim'],
      ['no link', { bridge: 'TelegramWebviewProxy' }, true],
    ];
    for (const [name, o, redirect] of stays) {
      const got = await runGate(o, redirect);
      assert(got.moves.length === 0, `${name}: ${show(got.moves)}`);
    }
    // What the script writes on an ordinary page is no launch
    const plain = await runGate({ bridge: 'TelegramWebviewProxy', tab: new Map([['__telegram__initParams', '{}']]) }, 'zmanim');
    assert(show(plain.moves) === show([app]), `an ordinary page: ${show(plain.moves)}`);
  });

  await check('#22b in Telegram without its script the launch\'s signed data is in the address\'s hash alone: the page remembers it when the router takes the hash away, and a full page load into another language carries it on, so an account is not taken for nobody; with the script, or in a browser, no address carries it', async () => {
    const { readInitData, launchHash } = await load('src/lib/read-init-data.ts');
    const { moveInApp } = await load('src/lib/locale-move.ts');
    const signed = launchOf({ link: 'zmanim' });
    const hash = `#tgWebAppData=${encodeURIComponent(signed)}&tgWebAppVersion=8.0`;
    const moves: string[] = [];
    const location = { hash, replace: (to: string) => void moves.push(to), assign: (to: string) => void moves.push(to) };
    const older = JSON.stringify({ tgWebAppData: 'an=older&hash=launch' });
    const page: Row = { location, sessionStorage: { getItem: () => older } };
    (globalThis as Row).window = page;
    try {
      assert(readInitData() === signed, `from the hash: ${readInitData()}`);
      location.hash = '';
      assert(readInitData() === signed, `after the router's move: ${readInitData()}`);
      moveInApp({ push: () => undefined, replace: () => undefined }, '/he/dashboard?user_id=5550001', 'en', 'replace');
      page.Telegram = { WebApp: { initData: signed } };
      moveInApp({ push: () => undefined, replace: () => undefined }, '/he/dashboard?user_id=5550001', 'en', 'replace');
      assert(show(moves) === show([`/he/dashboard?user_id=5550001${hash}`, '/he/dashboard?user_id=5550001']) && launchHash() === '', `moves: ${show(moves)}`);
    } finally {
      delete (globalThis as Row).window;
    }
  });

  await check('#23 the visitor\'s language in Telegram: one full page load to the person\'s own (a region cut off, iw is Hebrew), before anything is drawn, with the user and the link; never a second in the launch, whatever language the server serves there; none to a language that is not ours, the page\'s own or an unknown one, in a browser, with no link, for a card, without Telegram\'s script, or in a tab that cannot remember it', async () => {
    const signed = launchOf({ link: 'zmanim' });
    for (const [language, to] of [['he', 'he'], ['iw', 'he'], ['he-IL', 'he'], ['ru', 'ru'], ['RU-ru', 'ru']]) {
      const tab = new Map<string, string>();
      const got = await runGate({ status: 404, initData: signed, language, tab });
      assert(show(got.moves) === show([`/${to}/dashboard?user_id=5550001&open=zmanim`]) && shows(got) === 'loader' && got.visitor === null, `${language}: ${show(got.moves)}, ${shows(got)}`);
      // The page after it: in that language, or in English again, or in the third one
      for (const locale of [to, 'en', to === 'ru' ? 'he' : 'ru']) {
        const next = await runGate({ status: 404, initData: launchOf(), search: '?user_id=5550001&open=zmanim', language, locale, tab });
        assert(next.moves.length === 0 && next.visitor?.locale === locale, `${language}, served in ${locale}: ${show(next.moves)}`);
      }
      const again = await runGate({ status: 404, initData: launchOf({ link: 'zmanim', hash: 'beef' }), language, tab });
      assert(again.moves.length === 1, `${language}: a new launch in the same tab stays in English`);
    }
    const stays: [string, GateRun, string][] = [
      ['French', { language: 'fr' }, 'visitor'],
      ['no language', {}, 'visitor'],
      ['the page\'s own', { language: 'en-GB' }, 'visitor'],
      ['a 403', { language: 'he', status: 403 }, 'telegram card'],
      ['no link', { language: 'he', initData: launchOf() }, 'telegram card'],
      ['a tab that keeps nothing', { language: 'he', keeps: false }, 'visitor'],
      ['no script', { language: 'he', sdk: false, search: '?open=zmanim', initData: undefined }, 'visitor'],
      ['a browser', { language: 'he', initData: '', search: '?open=zmanim' }, 'visitor'],
    ];
    for (const [name, o, want] of stays) {
      const got = await runGate({ status: 401, initData: signed, ...o });
      assert(got.moves.length === 0 && shows(got) === want, `${name}: ${show(got.moves)}, ${shows(got)}`);
    }
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
