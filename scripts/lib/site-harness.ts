// The public site smokes' shared harness (plan docs/superpowers/plans/2026-10-29-public-website.md): the site's pages
// and layouts run as Next runs them on the server, with the boundaries stood in for.
//
// - next-intl/server is the real translator over messages/{en,he,ru}.json (createTranslator), with the request's locale
//   that setRequestLocale sets; getMessages gives the whole catalogue.
// - A style sheet import (`import '../../globals.css'`) is an empty module: Node has no CSS loader.
// - `render` is react-dom/static's prerender, which waits for async server components, so a page renders whole.
// - `stub` puts a module in require's cache and serves it to import() by a load hook.
// scripts/lib/ is not a smoke (ci-smokes.sh runs scripts/smoke-*.ts only).

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;
export type Locale = 'en' | 'he' | 'ru';

export const ROOT = path.resolve(__dirname, '../..');
export const LOCALES: Locale[] = ['en', 'he', 'ru'];
export const messages: Record<Locale, Row> = Object.fromEntries(
  LOCALES.map((l) => [l, JSON.parse(fs.readFileSync(path.join(ROOT, `messages/${l}.json`), 'utf8'))]),
) as Record<Locale, Row>;
export const readSource = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const nodeRequire = createRequire(__filename);
// Untyped on purpose: registerHooks and _cache are Node's, beyond @types/node's view of the module API
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const Module: any = nodeRequire('node:module');

// ---- Checks ----

type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];
export async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    const inner = (err as { errors?: unknown[] } | null)?.errors?.[0];
    const shown = inner instanceof Error ? inner : err;
    const reason = shown instanceof Error ? shown.message || String(shown.stack ?? shown).split('\n').slice(0, 6).join(' | ') : String(shown);
    results.push({ name, ok: false, reason });
  }
}
export function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}
export const show = (value: unknown) => JSON.stringify(value);
/** An emoji, but not the text symbols © ® ™ (Unicode counts them as pictographs). */
export const EMOJI = /(?![\u00a9\u00ae\u2122])\p{Extended_Pictographic}/u;
/**
 * The truth list (spec 2026-10-28-public-website §4): what no public string says, in any language. Each entry names
 * the claim and the pattern that finds it (case-insensitive).
 */
export const UNTRUE: [string, RegExp][] = [
  ['"never stored"', /never stored|לעולם לא נשמר|אף פעם לא נשמר|לא נשמר(?:ים|ת)? אף פעם|никогда не (?:хран|сохран)/i],
  ['"full feature parity"', /feature parity|full parity|אותם פיצ[׳']רים|одинаковые фич|всё одно и то же/i],
  ['early access', /early access|early adopter|גישה מוקדמת|תקופת ההשקה|ранн\S* доступ/i],
  ['OpenAI', /openai/i],
  ['OpenWeatherMap', /openweather/i],
  // "Sign in with Google" is true since web sign-in (6b): a Google account signs in on zehayom.app, and the Privacy
  // Policy says so. What stays untrue is Google as a step to start: connecting it is optional.
  ['Google as a step', /connect your google calendars?|מחברים את יומני Google|חברו את Google Calendar|подключаете google календари|подключите google calendar/i],
  ['two-way Google sync', /two-way|דו[- ]כיווני|двусторонн/i],
  ['events by zman', /events? by zman|אירועים לפי זמני היום|событи\S* по зманим/i],
  // Typed and forwarded events work on WhatsApp too (spec 2026-12-25-whatsapp-typed-events-design.md); a photo or a PDF does
  // not (the next one). What the Terms and the Privacy Policy say of it changes on the owner's word only (its §4)
  ['typed or forwarded events on Telegram only', /\b(?:type|typed|typing|forward|forwarded|forwarding) [^.]*\bevents?\b[^.]*\bonly (?:on|in) telegram|(?:מקלידים|כותבים|מעבירים|מוקלד\S*|מועבר\S*) [^.]*אירוע[^.]*(?:רק בטלגרם|בטלגרם בלבד)|(?:набира|пиш|пересыла|пересланн)\S* [^.]*событи[^.]*только в telegram/i],
  ['WhatsApp photo capture', /(?:photos?|pdfs?) (?:on|in|via|through) whatsapp|whatsapp (?:photos?|pdfs?)\b|תמונ\S* בוואטסאפ|фото в whatsapp/i],
  ['WhatsApp reminders', /reminders? (?:on|in|via) whatsapp|תזכורות בוואטסאפ|напоминания в whatsapp/i],
  ['auto-renewal', /auto-?renew|renews? automatically|מתחדש(?:ים)? אוטומטית|автоматически продлева|автопродлен/i],
  ['a scheduled weekly summary', /weekly summary every|every (?:sunday|week) (?:you get|it sends)|סיכום שבועי (?:בכל|כל)|еженедельн\S* сводк/i],
  // An account made on zehayom.app works in the browser, but the assistant, reminders and briefings stay in the bots (web
  // sign-up spec §2.16: nothing claims the browser does what the bots do)
  ['the browser doing what the bots do', /(?:everything|all) (?:that )?the bots? (?:does|do|can)|same as (?:in )?the bots?|כל מה ש(?:ה)?בוט(?:ים)? (?:עושה|עושים|יכול)|(?:всё|все) (?:то же|то,) (?:что|чт\S*) (?:и )?(?:в боте|умеет бот|делает бот)/i],
  // The zmanim button is no sun (a clock since 2026-11-26, with a small sun since 2026-12-27), and the yahrzeit repeat was withdrawn (owner 2026-10-21: only "every year on the
  // Hebrew date", by the birthday rule, which a yahrzeit in Adar does not follow in every custom)
  ['a sun button', /sun button|כפתור השמש|кнопк\S* с[\s\u00a0]солнцем/i],
  ['a yahrzeit repeat', /yahrzeit|אזכר(?:ה|ות)|יארצייט|йорцайт/i],
  // Gematriya is drawn only when FamCal speaks Hebrew (hebrew-date.ts), so only English and Russian can't promise it
  ['the Hebrew date in letters, in English or Russian', /\bin (?:hebrew )?letters\b|gematriya|буквами|гематри/i],
];

/**
 * What the site's own copy never offers, though the app has it (spec §4): event alerts. The Privacy Policy and the Terms
 * (owner-approved wording) name them, as they must for the data they read; nothing else on the site does.
 */
export const OFF_SITE: [string, RegExp][] = [
  ['event alerts', /event alerts?|alerts? before (?:an |the |your |each |every )?events?|התרא(?:ה|ות) לפני (?:ה)?אירוע|(?:оповещени|уведомлени)\S* (?:о|перед) событи/i],
];

/**
 * A message key left in rendered text (next-intl prints the key where a message is missing): a namespace and its path
 * (zmanimSite.city.back, cities.petah-tikva), or a country code (countries.IL, the one namespace keyed by capitals).
 * Every site smoke that renders pages checks its visible text against it.
 */
export const RAW_KEY = /\b(?:(?:landing|site|blog|share|legal|ui|zmanimSite|cities|calendarHome|holidays|zmanim)\.[a-z]+[A-Za-z.]*|countries\.[A-Z]{2})\b/;

/** HTML entities React writes in attributes and text, decoded. */
export const decodeEntities = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** Prints the results and exits 1 on any failure. */
export function finish(): never {
  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

// ---- React's warnings ----

// The smokes render with react-dom/static and mount with react-dom/client in one process, so React (in development) sees
// two renderers on next-intl's context and says so: that is the harness, not the page. Any other warning is printed.
for (const level of ['error', 'warn'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    if (String(args[0]).startsWith('Detected multiple renderers concurrently rendering the same context provider')) return;
    original(...args);
  };
}

// ---- Boundaries ----

const stubs: Record<string, Row> = {};
(globalThis as Row).__siteSmokeStubs = stubs;
if (typeof Module.registerHooks !== 'function') throw new Error('The site smokes need Node 22.15+ (module.registerHooks)');
// @hebcal/core ships ESM only (its exports have no require condition), and tsx compiles the smokes to CommonJS: a
// require() of it (the sample week's Yom Tov test, src/services/zmanim/compute.ts) is pointed at its ESM file, which
// Node 22 requires as a module.
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request: string, ...rest: unknown[]) {
  if (request === '@hebcal/core') return path.join(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, ...rest);
};
Module.registerHooks({
  load(url: string, context: unknown, nextLoad: (u: string, c: unknown) => unknown) {
    const file = url.startsWith('file:') ? fileURLToPath(url.split('?')[0]) : '';
    if (file.endsWith('.css')) return { format: 'commonjs', source: '', shortCircuit: true };
    if (!(file in stubs)) return nextLoad(url, context);
    const names = Object.keys(stubs[file]).filter((n) => n !== 'default' && /^[A-Za-z_$][\w$]*$/.test(n));
    const source = [
      `const s = globalThis.__siteSmokeStubs[${JSON.stringify(file)}];`,
      ...names.map((n) => `export const ${n} = s[${JSON.stringify(n)}];`),
      'export default (s.__esModule ? s.default : s);',
    ].join('\n');
    return { format: 'module', source, shortCircuit: true };
  },
});
// tsx compiles the smokes to CommonJS: a required style sheet is an empty module too.
(Module._extensions as Row)['.css'] = (mod: Row) => {
  mod.exports = {};
};

/** Serves `exports` for the module at `rel` (from the repo root, or a resolved absolute path). */
export function stub(rel: string, exports: Row) {
  const filename = path.isAbsolute(rel) ? rel : path.join(ROOT, rel);
  stubs[filename] = exports;
  const mod = new Module(filename);
  Object.assign(mod, { filename, loaded: true, exports });
  Module._cache[filename] = mod;
}

/** The request's locale, as setRequestLocale left it. */
export const request: { locale: Locale } = { locale: 'en' };

/** next-intl/server over the real messages: getTranslations, getMessages, getLocale, setRequestLocale. */
export function stubIntlServer() {
  const { createTranslator } = nodeRequire('next-intl');
  // An address that names no language of ours reads English, as i18n/request.ts answers it
  const known = (locale?: string): Locale => (LOCALES.includes(locale as Locale) ? (locale as Locale) : 'en');
  const translator = (asked: string, namespace?: string) => createTranslator({ locale: known(asked), namespace, messages: messages[known(asked)] });
  stub(nodeRequire.resolve('next-intl/server'), {
    __esModule: true,
    getTranslations: async (arg?: string | { locale?: string; namespace?: string }) => {
      if (typeof arg === 'string' || arg === undefined) return translator(request.locale, arg);
      return translator(arg.locale ?? request.locale, arg.namespace);
    },
    getMessages: async (arg?: { locale?: string }) => messages[known(arg?.locale ?? request.locale)],
    getLocale: async () => request.locale,
    setRequestLocale: (locale: string) => {
      request.locale = locale as Locale;
    },
  });
}

/** next-mdx-remote's renderer, whose MDX compiler is ESM-only past what tsx loads here: the post's source as text (its links show as written). */
export function stubMdx() {
  stub(path.join(ROOT, 'node_modules/next-mdx-remote/dist/rsc.js'), { __esModule: true, MDXRemote: ({ source }: { source: string }) => createElement('div', { 'data-mdx': '' }, source) });
}

/** Loads a module of the repo (after the stubs it needs are in place). */
export const load = (rel: string): Promise<Row> => import(path.join(ROOT, rel));

/**
 * The Redis client as a page that reads no Redis sees it: any use throws, so the render that made it fails. The
 * marketing pages import it only through the sign-up switch's modules (signup-open.ts → email-send.ts → limits.ts) and
 * never call it; stubbed, the fake env's empty Upstash address never reaches the real client either.
 */
export function stubNoRedis(): void {
  const refuse = new Proxy({}, {
    get: (_target, prop) => {
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      throw new Error(`a site page used Redis (${prop})`);
    },
  });
  stub('src/utils/redis.ts', { redis: refuse });
}

// ---- The sign-up switch ----

/** The variables that open web sign-up (src/services/web-signin/signup-open.ts reads them through its three checks). */
const SIGNUP_VARS = ['GOOGLE_SIGNIN_CLIENT_ID', 'GOOGLE_SIGNIN_CLIENT_SECRET', 'RESEND_API_KEY', 'TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET'] as const;

/**
 * Sets the sign-up variables to one state, fakes only: 'off' clears them (the fake env's own state); 'email' is email
 * codes with Turnstile; 'google' is Google sign-in with Resend; 'google-no-mail' is Google sign-in with no Resend, which
 * opens no sign-up (web sign-up spec §2.10: a browser-only account's notices go only by email). Google sign-in has its
 * own client id (oidc.ts refuses one equal to the fake env's calendar client 'fake').
 */
export function signUpEnv(state: 'off' | 'email' | 'google' | 'google-no-mail'): void {
  for (const name of SIGNUP_VARS) delete process.env[name];
  const set: Record<string, string> = {};
  if (state === 'google' || state === 'google-no-mail') Object.assign(set, { GOOGLE_SIGNIN_CLIENT_ID: 'smoke-signin-client', GOOGLE_SIGNIN_CLIENT_SECRET: 'smoke-only' });
  if (state === 'google' || state === 'email') set.RESEND_API_KEY = 're_smoke_only';
  if (state === 'email') Object.assign(set, { TURNSTILE_SITE_KEY: 'smoke-site-key', TURNSTILE_SECRET: 'smoke-only' });
  Object.assign(process.env, set);
}

// ---- Rendering ----

/** The whole HTML of `el`, async server components awaited (react-dom/static's prerender). */
export async function render(el: ReactElement): Promise<string> {
  const { prerender } = nodeRequire('react-dom/static');
  const { prelude } = await prerender(el, { onError: (err: unknown) => console.error('[render]', err) });
  const reader = (prelude as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let html = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    html += decoder.decode(value, { stream: true });
  }
  return html + decoder.decode();
}

/** An async component's element resolved one level: the element its function returns (for a layout's own tree). */
export async function expand(el: ReactElement): Promise<ReactElement> {
  const type = el.type as (props: unknown) => ReactElement | Promise<ReactElement>;
  return await type(el.props);
}

/** Every element in a tree that is already built (no component is called). */
export function elementsOf(node: ReactNode, out: ReactElement[] = []): ReactElement[] {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    out.push(child);
    elementsOf((child.props as Row).children, out);
  });
  return out;
}

/**
 * The visible text of server markup: no tags, no style or script bodies, entities decoded, spaces collapsed. A no-break
 * space stays (Russian binds its one-letter words with one), so the text matches the messages it came from.
 */
export const textOf = (html: string) =>
  html
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/g, ' ')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/[ \t\r\n\f\v]+/g, ' ')
    .trim();

/**
 * The bot commands (/paysupport) and @handles in server markup that sit outside a left-to-right isolate (<bdi>, <code>,
 * or a link, each kept left to right): in Hebrew, the slash or the @ of such a token jumps to the word's other side.
 */
export const strayLtrTokens = (html: string): string[] =>
  textOf(html.replace(/<(bdi|code|a)\b[^>]*>[\s\S]*?<\/\1>/g, ' ')).match(/(?<![\w.:/@+-])[/@][A-Za-z]\w*/g) ?? [];

export { createElement };
