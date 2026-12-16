// Smoke test for the bot's Telegram profile (rebrand spec 2026-12-16 "Bot identity"; plan 2026-12-16-rebrand-zehayom
// Task 7): its display name, short description and description per language come from the catalogue (bot.profile).
// The default (no language_code) carries the English texts; a language gets a dedicated text only where its own differs
// from the default (Hebrew everywhere, Russian's descriptions), else none, so it shows the default. Fewer setMyName
// calls: Telegram limits them tightly (a 429 can ask for hours).
//
//  - #1 a bot with only the old default: the default's three fields, Hebrew's three and Russian's two descriptions are
//       set (8 sets); no dedicated English text and no Russian name.
//  - #2 a dedicated text left from before (an English name "FamCal") is removed (set to an empty string).
//  - #3 an API that answers a language with no dedicated text with the default's (instead of an empty string) needs no
//       set for it either.
//  - #4 a profile that already says the catalogue's values: read only, nothing set (a restart sets nothing twice).
//  - #5 one read that fails: that field is logged as failed and reported, the others still checked and set.
//  - #6 a 429 on a name: the other names wait (no more setMyName in this run), the descriptions are still set, and one
//       retry is scheduled after Telegram's retry_after; the retry sets the names. It never throws.
//  - #7 the catalogue's texts fit Telegram's limits in every language: name 64, short description 120, description 512.
//
// A fake Bot API; no network. Run with the fake env (never the real one), from the repo root:
//   bash <scratchpad>/repro/run-env.sh scripts/smoke-bot-profile.ts

import { readFileSync } from 'node:fs';
import { syncBotProfile, type ProfileApi } from '../src/services/telegram/profile';

type Lang = 'en' | 'he' | 'ru';
type Field = 'name' | 'short' | 'desc';
const LANGS: Lang[] = ['en', 'he', 'ru'];
const catalogue = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(readFileSync(`messages/${l}.json`, 'utf8')).bot.profile])) as Record<Lang, { name: string; shortDescription: string; description: string }>;
const textOf = (field: Field, l: Lang) => (field === 'name' ? catalogue[l].name : field === 'short' ? catalogue[l].shortDescription : catalogue[l].description);

let failed = 0;
function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`);
  }
}

type Call = { method: string; params: Record<string, unknown> };
/**
 * A Bot API that holds a profile per language code ('' = the default) and records every call. `start` gives a field's
 * value before any set (default: the old "FamCal" for the default, nothing dedicated). With `fallback`, a language with
 * no dedicated text reads as the default's.
 */
function fakeApi(opts: { start?: (field: Field, code: string) => string; fallback?: boolean; fail?: (method: string, code: string) => Error | null } = {}) {
  const calls: Call[] = [];
  const held = new Map<string, string>();
  const start = opts.start ?? ((_f: Field, code: string) => (code === '' ? 'FamCal' : ''));
  const codeOf = (c: unknown) => (typeof c === 'string' ? c : '');
  const own = (field: Field, code: string) => held.get(`${field}:${code}`) ?? start(field, code);
  const value = (field: Field, c: unknown) => {
    const code = codeOf(c);
    const v = own(field, code);
    return v === '' && opts.fallback && code !== '' ? own(field, '') : v;
  };
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    calls.push({ method, params });
    const error = opts.fail?.(method, codeOf(params.language_code));
    if (error) throw error;
  };
  const set = (field: Field, c: unknown, v: string | undefined) => held.set(`${field}:${codeOf(c)}`, v ?? '');
  const api: ProfileApi = {
    getMyName: async (p = {}) => (await call('getMyName', p), { name: value('name', p.language_code) }),
    setMyName: async (p = {}) => (await call('setMyName', p), set('name', p.language_code, p.name), true),
    getMyShortDescription: async (p = {}) => (await call('getMyShortDescription', p), { short_description: value('short', p.language_code) }),
    setMyShortDescription: async (p = {}) => (await call('setMyShortDescription', p), set('short', p.language_code, p.short_description), true),
    getMyDescription: async (p = {}) => (await call('getMyDescription', p), { description: value('desc', p.language_code) }),
    setMyDescription: async (p = {}) => (await call('setMyDescription', p), set('desc', p.language_code, p.description), true),
  };
  return { api, calls, own };
}

/** A Bot API refusal as node-telegram-bot-api 2.x throws it (read by telegramErrorInfo). */
function refusal(status: number, retryAfter?: number): Error {
  return Object.assign(new Error(`ETELEGRAM: ${status}`), { code: 'ETELEGRAM', errorCode: status, description: status === 429 ? `Too Many Requests: retry after ${retryAfter}` : 'Bad Request', parameters: retryAfter ? { retry_after: retryAfter } : undefined });
}

const sets = (calls: Call[]) => calls.filter((c) => c.method.startsWith('set'));
const setOf = (calls: Call[], method: string, code: string) => sets(calls).filter((c) => c.method === method && (c.params.language_code ?? '') === code);
/** The catalogue's profile as the API would hold it once synced: the default English, a dedicated text where it differs. */
const synced = (field: Field, code: string) => (code === '' ? textOf(field, 'en') : textOf(field, code as Lang) === textOf(field, 'en') ? '' : textOf(field, code as Lang));

async function quietly<T>(fn: () => Promise<T>): Promise<{ result: T; lines: string[] }> {
  const lines: string[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
  try {
    return { result: await fn(), lines };
  } finally {
    Object.assign(console, saved);
  }
}

const never = () => {
  throw new Error('a retry was scheduled');
};

async function main() {
  await check('#1 a bot with only the old default: the default\'s three, Hebrew\'s three, Russian\'s two descriptions (8 sets)', async () => {
    const { api, calls, own } = fakeApi();
    await quietly(() => syncBotProfile(api, { retryLater: never }));
    assert(sets(calls).length === 8, `${sets(calls).length} sets: ${JSON.stringify(sets(calls))}`);
    for (const field of ['name', 'short', 'desc'] as Field[]) {
      for (const code of ['', 'he', 'ru', 'en']) assert(own(field, code) === synced(field, code), `${field} ${code || 'default'}: ${own(field, code)}`);
    }
    assert(setOf(calls, 'setMyName', '').length === 1 && setOf(calls, 'setMyName', 'he').length === 1, 'the two names');
    assert(setOf(calls, 'setMyName', 'en').length === 0 && setOf(calls, 'setMyName', 'ru').length === 0, 'a dedicated English or Russian name');
    assert(sets(calls).filter((c) => c.params.language_code === undefined).every((c) => !('language_code' in c.params)), 'the default carries no language_code');
  });

  await check('#2 a dedicated English name left from before is removed', async () => {
    const { api, calls, own } = fakeApi({ start: (f, code) => (code === '' || (f === 'name' && code === 'en') ? 'FamCal' : '') });
    await quietly(() => syncBotProfile(api, { retryLater: never }));
    const removed = setOf(calls, 'setMyName', 'en');
    assert(removed.length === 1 && removed[0].params.name === '' && own('name', 'en') === '', `en ${JSON.stringify(removed)}`);
  });

  await check('#3 an API that reads a language with no dedicated text as the default\'s: no set for it either', async () => {
    const { api, calls } = fakeApi({ fallback: true });
    await quietly(() => syncBotProfile(api, { retryLater: never }));
    assert(sets(calls).length === 8 && setOf(calls, 'setMyName', 'en').length === 0, `sets ${JSON.stringify(sets(calls))}`);
  });

  await check('#4 a profile that already says the catalogue: read only, nothing set', async () => {
    const { api, calls } = fakeApi({ start: synced });
    await quietly(() => syncBotProfile(api, { retryLater: never }));
    assert(sets(calls).length === 0, `sets ${JSON.stringify(sets(calls))}`);
    assert(calls.length === 12, `${calls.length} reads`);
  });

  await check('#5 a read that fails: that field logged as failed and reported, the others still set', async () => {
    const { api, calls } = fakeApi({ fail: (method, code) => (method === 'getMyName' && code === 'he' ? refusal(400) : null) });
    const { lines } = await quietly(() => syncBotProfile(api, { retryLater: never }));
    assert(sets(calls).length === 7 && setOf(calls, 'setMyName', 'he').length === 0, `${sets(calls).length} sets`);
    assert(lines.some((l) => l.includes('[bot-profile] name he: failed')), `lines ${lines.join(' | ')}`);
  });

  await check('#6 a 429 on a name: the other names wait, the descriptions are set, one retry after retry_after sets the names', async () => {
    let limited = true;
    const { api, calls, own } = fakeApi({ fail: (method) => (method === 'setMyName' && limited ? refusal(429, 30) : null) });
    const scheduled: { run: () => void; ms: number }[] = [];
    const { lines } = await quietly(() => syncBotProfile(api, { retryLater: (run, ms) => void scheduled.push({ run, ms }) }));
    assert(calls.filter((c) => c.method === 'setMyName').length === 1, `names tried ${JSON.stringify(calls.filter((c) => c.method === 'setMyName'))}`);
    assert(own('desc', 'he') === catalogue.he.description && own('short', '') === catalogue.en.shortDescription, 'the descriptions waited');
    assert(scheduled.length === 1 && scheduled[0].ms === 30_000, `scheduled ${JSON.stringify(scheduled.map((s) => s.ms))}`);
    assert(lines.filter((l) => l.includes('[bot-profile]') && l.includes('429')).length === 1, `lines ${lines.join(' | ')}`);
    limited = false;
    await quietly(async () => {
      scheduled[0].run();
      await new Promise((r) => setTimeout(r, 50));
    });
    assert(own('name', '') === catalogue.en.name && own('name', 'he') === catalogue.he.name, `names after the retry: ${own('name', '')}, ${own('name', 'he')}`);
  });

  await check('#7 the catalogue fits Telegram\'s limits: name 64, short description 120, description 512', async () => {
    for (const l of LANGS) {
      const p = catalogue[l];
      assert(p.name.length > 0 && p.name.length <= 64, `${l} name ${p.name.length}`);
      assert(p.shortDescription.length > 0 && p.shortDescription.length <= 120, `${l} short ${p.shortDescription.length}`);
      assert(p.description.length > 0 && p.description.length <= 512, `${l} description ${p.description.length}`);
    }
  });

  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll checks passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
