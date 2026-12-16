// Smoke test for the bot's Telegram profile (rebrand spec 2026-12-16 "Bot identity"; plan 2026-12-16-rebrand-zehayom
// Task 7): its display name, short description and description per language come from the catalogue (bot.profile).
//
//  - #1 a profile that still says the old values: each of the three fields is set for en, he and ru (with their
//       language_code) and for the default (no language_code, the English values): 12 sets, each with the catalogue's
//       text.
//  - #2 a profile that already says the catalogue's values: read only, nothing set (a restart sets nothing twice).
//  - #3 one read that fails: that field is logged as failed and reported, the other 11 are still checked and set.
//  - #4 a 429 from Telegram: the run stops there (no more calls), logged once; it never throws.
//  - #5 the catalogue's texts fit Telegram's limits in every language: name 64, short description 120, description 512.
//
// A fake Bot API; no network. Run with the fake env (never the real one), from the repo root:
//   bash <scratchpad>/repro/run-env.sh scripts/smoke-bot-profile.ts

import { readFileSync } from 'node:fs';
import { syncBotProfile, type ProfileApi } from '../src/services/telegram/profile';

type Lang = 'en' | 'he' | 'ru';
const LANGS: Lang[] = ['en', 'he', 'ru'];
const catalogue = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(readFileSync(`messages/${l}.json`, 'utf8')).bot.profile])) as Record<Lang, { name: string; shortDescription: string; description: string }>;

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
/** A Bot API that holds a profile per language code ('' = the default) and records every call. */
function fakeApi(start: (field: 'name' | 'short' | 'desc', code: string) => string, fail?: (method: string, code: string) => Error | null) {
  const calls: Call[] = [];
  const held = new Map<string, string>();
  const key = (field: string, code: unknown) => `${field}:${typeof code === 'string' ? code : ''}`;
  const value = (field: 'name' | 'short' | 'desc', code: unknown) => held.get(key(field, code)) ?? start(field, typeof code === 'string' ? code : '');
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    calls.push({ method, params });
    const error = fail?.(method, typeof params.language_code === 'string' ? params.language_code : '');
    if (error) throw error;
  };
  const api: ProfileApi = {
    getMyName: async (p = {}) => (await call('getMyName', p), { name: value('name', p.language_code) }),
    setMyName: async (p = {}) => (await call('setMyName', p), held.set(key('name', p.language_code), p.name ?? ''), true),
    getMyShortDescription: async (p = {}) => (await call('getMyShortDescription', p), { short_description: value('short', p.language_code) }),
    setMyShortDescription: async (p = {}) => (await call('setMyShortDescription', p), held.set(key('short', p.language_code), p.short_description ?? ''), true),
    getMyDescription: async (p = {}) => (await call('getMyDescription', p), { description: value('desc', p.language_code) }),
    setMyDescription: async (p = {}) => (await call('setMyDescription', p), held.set(key('desc', p.language_code), p.description ?? ''), true),
  };
  return { api, calls };
}

/** A Bot API refusal as node-telegram-bot-api 2.x throws it (read by telegramErrorInfo). */
function refusal(status: number, retryAfter?: number): Error {
  return Object.assign(new Error(`ETELEGRAM: ${status}`), { code: 'ETELEGRAM', errorCode: status, description: status === 429 ? 'Too Many Requests: retry after 30' : 'Bad Request', parameters: retryAfter ? { retry_after: retryAfter } : undefined });
}

const sets = (calls: Call[]) => calls.filter((c) => c.method.startsWith('set'));
const wanted = (code: string) => catalogue[(code || 'en') as Lang];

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

async function main() {
  await check('#1 the old profile: 12 sets, each field in en, he, ru and the default, with the catalogue\'s text', async () => {
    const { api, calls } = fakeApi(() => 'FamCal');
    await quietly(() => syncBotProfile(api));
    const s = sets(calls);
    assert(s.length === 12, `${s.length} sets: ${JSON.stringify(s)}`);
    for (const code of ['en', 'he', 'ru', '']) {
      const mine = s.filter((c) => (c.params.language_code ?? '') === code);
      const w = wanted(code);
      assert(mine.find((c) => c.method === 'setMyName')?.params.name === w.name, `name ${code || 'default'}`);
      assert(mine.find((c) => c.method === 'setMyShortDescription')?.params.short_description === w.shortDescription, `short ${code || 'default'}`);
      assert(mine.find((c) => c.method === 'setMyDescription')?.params.description === w.description, `description ${code || 'default'}`);
      if (code === '') assert(mine.every((c) => !('language_code' in c.params)), 'the default carries no language_code');
    }
  });

  await check('#2 a profile that already says the catalogue: read only, nothing set', async () => {
    const { api, calls } = fakeApi((field, code) => {
      const w = wanted(code);
      return field === 'name' ? w.name : field === 'short' ? w.shortDescription : w.description;
    });
    await quietly(() => syncBotProfile(api));
    assert(sets(calls).length === 0, `sets ${JSON.stringify(sets(calls))}`);
    assert(calls.length === 12, `${calls.length} reads`);
  });

  await check('#3 a read that fails: that field logged as failed and reported, the other 11 still set', async () => {
    const { api, calls } = fakeApi(() => 'FamCal', (method, code) => (method === 'getMyName' && code === 'he' ? refusal(400) : null));
    const { lines } = await quietly(() => syncBotProfile(api));
    assert(sets(calls).length === 11, `${sets(calls).length} sets`);
    assert(lines.some((l) => l.includes('[bot-profile] name he: failed')), `lines ${lines.join(' | ')}`);
  });

  await check('#4 a 429 stops the run (no more calls) and never throws', async () => {
    const { api, calls } = fakeApi(() => 'FamCal', (method) => (method === 'setMyName' ? refusal(429, 30) : null));
    const { lines } = await quietly(() => syncBotProfile(api));
    assert(calls.length === 2 && calls[1].method === 'setMyName', `calls ${JSON.stringify(calls)}`);
    assert(lines.filter((l) => l.includes('[bot-profile]') && l.includes('429')).length === 1, `lines ${lines.join(' | ')}`);
  });

  await check('#5 the catalogue fits Telegram\'s limits: name 64, short description 120, description 512', async () => {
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
