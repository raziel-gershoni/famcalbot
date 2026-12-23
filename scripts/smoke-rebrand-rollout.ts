// Smoke test for the rebrand's one-time rollout (rebrand spec 2026-12-16 decision 6 and "Menu buttons"; plan
// 2026-12-16-rebrand-zehayom Task 8): after the cutover every Telegram user's menu button points at zehayom.app, and
// each one who was there before it hears the new name once.
//
//  - #1 the first 10 minutes of uptime: nothing (no Redis, no database, no Telegram).
//  - #2 the first run: the cutover is stamped at the process's start (set once), the default button is set once, and
//       each user gets their own button (chat = their Telegram id, their dashboard in their language with
//       ?user_id=<telegramId>) and the notice in their language; both marks are kept.
//  - #3 a user who joined after the cutover: no button call, no notice.
//  - #4 a user paused for Shabbat: the button is set, the notice waits (unmarked); a later run outside the pause sends
//       it once; a run after a restart (a fresh module) sends nothing again: the marks decide.
//  - #5 failures: a 429 ends the run there with that user unmarked; an unreachable chat is marked without a report;
//       any other refusal is reported and marked (never sent twice).
//  - #6 everyone marked: done is stored, and the next run, in this process or a new one, reads no database and sends
//       nothing.
//  - #7 only the paused are left: the next hour's runs read nothing.
//  - #8 a run while another container holds the lock does nothing.
//  - #9 more users than one run takes: the next run takes the ones not yet marked, then done.
//  - #10 outside production (a local run on the dev bot): nothing at all.
//  - #11 a run still stuck in a Telegram call when the lock runs out: the next tick in the same process does nothing.
//  - #12 no answer from Telegram on a menu button (safe to repeat): the run stops there, that user unmarked, nothing
//        reported; the next run sets it and sends the notice.
//  - #13 more paused users than one page (120) before an unpaused one: the run pages past them and reaches it.
// The other checks run as production (the rollout's own gate), so the built links are https://zehayom.app's.
//
// Fakes for Redis, the user list, the Bot API and the send; no network. Run with the fake env (never the real one):
//   bash <scratchpad>/repro/run-env.sh scripts/smoke-rebrand-rollout.ts

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import type { RolloutDeps, RolloutUser } from '../src/services/rebrand/rollout';

const nodeRequire = createRequire(__filename);
const ROLLOUT = '../src/services/rebrand/rollout';
type Rollout = typeof import('../src/services/rebrand/rollout');
/** The module as a new process loads it (its in-memory state gone). */
function freshModule(): Rollout {
  delete nodeRequire.cache[nodeRequire.resolve(ROLLOUT)];
  return nodeRequire(ROLLOUT) as Rollout;
}

const notice = (l: string) => JSON.parse(readFileSync(`messages/${l}.json`, 'utf8')).bot.rebrandNotice as string;
const MIN = 60_000;
const START = new Date('2026-12-20T08:00:00Z');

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

/** A length read fresh (an earlier assert's narrowing of `.length` does not carry over). */
const count = (list: unknown[]): number => list.length;

function refusal(status: number, description: string, retryAfter?: number): Error {
  return Object.assign(new Error(`ETELEGRAM: ${status} ${description}`), { code: 'ETELEGRAM', errorCode: status, description, parameters: retryAfter ? { retry_after: retryAfter } : undefined });
}

function user(id: number, opts: Partial<RolloutUser> & { createdAt?: Date } = {}): RolloutUser & { createdAt: Date } {
  return { id, telegramId: BigInt(1000 + id), language: 'he', pauseOnShabbat: false, googleRefreshToken: '', createdAt: new Date(START.getTime() - 86_400_000), ...opts };
}

/** One world: Redis in memory (its JSON values as Upstash returns them), the users, and every outside call recorded. */
function world(users: (RolloutUser & { createdAt: Date })[], opts: { paused?: (u: RolloutUser, at: Date) => boolean; menuFails?: (chat: number | undefined) => Error | null; sendFails?: (chat: string) => Error | null } = {}) {
  const store = new Map<string, unknown>();
  const calls = { redis: 0, db: 0, menu: [] as { chat_id?: number; url: string; text: string }[], sent: [] as { chat: string; text: string }[], captured: [] as string[] };
  const redis: RolloutDeps['redis'] = {
    get: async <T>(k: string) => (calls.redis++, (store.get(k) ?? null) as T | null),
    set: async (k: string, v: unknown, o?: { nx?: boolean; px?: number }) => {
      calls.redis++;
      if (o?.nx && store.has(k)) return null;
      store.set(k, v);
      return 'OK';
    },
    del: async (k: string) => (calls.redis++, store.delete(k) ? 1 : 0),
    sadd: async (k: string, ...members: number[]) => {
      calls.redis++;
      const set = (store.get(k) as Set<number> | undefined) ?? new Set<number>();
      let added = 0;
      for (const m of members) {
        if (set.has(m)) continue;
        set.add(m);
        added++;
      }
      store.set(k, set);
      return added;
    },
    smembers: async (k: string) => (calls.redis++, [...((store.get(k) as Set<number> | undefined) ?? [])]),
  };
  const deps: RolloutDeps = {
    redis,
    candidates: async (at, exclude, afterId, take) => (calls.db++, users.filter((u) => u.createdAt < at && !exclude.includes(u.id) && u.id > afterId).sort((a, b) => a.id - b.id).slice(0, take)),
    setMenuButton: async (p) => {
      const error = opts.menuFails?.(p.chat_id);
      if (error) throw error;
      calls.menu.push({ chat_id: p.chat_id, url: p.menu_button.web_app.url, text: p.menu_button.text });
      return true;
    },
    send: async (chat, text) => {
      const error = opts.sendFails?.(chat);
      if (error) throw error;
      calls.sent.push({ chat, text });
      return 1;
    },
    paused: async (u, at) => opts.paused?.(u, at) ?? false,
    capture: (_e, context) => void calls.captured.push(context),
  };
  return { store, calls, deps };
}

async function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const saved = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => undefined;
  try {
    return await fn();
  } finally {
    Object.assign(console, saved);
  }
}

async function main() {
  await check('#10 outside production: nothing at all', async () => {
    const w = world([user(1)]);
    const r = await quietly(() => freshModule().runRebrandRollout({ deps: w.deps, now: START, uptimeSeconds: 900 }));
    assert(r === null && w.calls.redis === 0 && w.calls.db === 0 && w.calls.menu.length === 0, JSON.stringify(w.calls));
  });
  (process.env as Record<string, string>).NODE_ENV = 'production';

  await check('#1 under 10 minutes of uptime: nothing at all', async () => {
    const w = world([user(1)]);
    const r = await quietly(() => freshModule().runRebrandRollout({ deps: w.deps, now: START, uptimeSeconds: 599 }));
    assert(r === null && w.calls.redis === 0 && w.calls.db === 0 && w.calls.menu.length === 0 && w.calls.sent.length === 0, JSON.stringify(w.calls));
  });

  await check('#2 the first run: the cutover stamped at the process start, the default button once, each user their button and the notice', async () => {
    const w = world([user(1, { language: 'he' }), user(2, { language: 'en' }), user(3, { language: 'ru' })]);
    const mod = freshModule();
    await quietly(() => mod.runRebrandRollout({ deps: w.deps, now: START, uptimeSeconds: 900 }));
    assert(w.store.get('rebrand:v1:at') === START.getTime() - 900_000, `at ${String(w.store.get('rebrand:v1:at'))}`);
    const global = w.calls.menu.filter((m) => m.chat_id === undefined);
    assert(global.length === 1 && global[0].url === 'https://zehayom.app/en/dashboard', `global ${JSON.stringify(global)}`);
    const mine = w.calls.menu.filter((m) => m.chat_id !== undefined);
    assert(mine.length === 3, `buttons ${JSON.stringify(mine)}`);
    assert(mine.some((m) => m.chat_id === 1001 && m.url === 'https://zehayom.app/he/dashboard?user_id=1001'), 'Hebrew user 1');
    assert(mine.some((m) => m.chat_id === 1002 && m.url === 'https://zehayom.app/en/dashboard?user_id=1002'), 'English user 2');
    assert(w.calls.sent.length === 3, `sent ${JSON.stringify(w.calls.sent)}`);
    assert(w.calls.sent.some((s) => s.chat === '1001' && s.text === notice('he')) && w.calls.sent.some((s) => s.chat === '1003' && s.text === notice('ru')), 'the notice per language');
    // a second run in the same process: done, nothing again
    w.calls.menu.length = 0;
    w.calls.sent.length = 0;
    await quietly(() => mod.runRebrandRollout({ deps: w.deps, now: new Date(START.getTime() + 10 * MIN), uptimeSeconds: 1500 }));
    assert(w.calls.menu.length === 0 && w.calls.sent.length === 0, 'the second run sent again');
  });

  await check('#3 a user who joined after the cutover gets neither', async () => {
    const late = user(5, { createdAt: new Date(START.getTime() - 60_000) }); // after the cutover (the process start, START - 15 min)
    const w = world([user(4), late]);
    await quietly(() => freshModule().runRebrandRollout({ deps: w.deps, now: START, uptimeSeconds: 900 }));
    assert(!w.calls.menu.some((m) => m.chat_id === 1005) && !w.calls.sent.some((s) => s.chat === '1005'), JSON.stringify(w.calls));
    assert(w.calls.sent.some((s) => s.chat === '1004'), 'the earlier user');
  });

  await check('#4 a paused user: the button now, the notice once after the pause, never again after a restart', async () => {
    const pauseEnds = START.getTime() + 30 * MIN;
    const w = world([user(6, { pauseOnShabbat: true })], { paused: (_u, at) => at.getTime() < pauseEnds });
    await quietly(() => freshModule().runRebrandRollout({ deps: w.deps, now: START, uptimeSeconds: 900 }));
    assert(w.calls.menu.some((m) => m.chat_id === 1006) && w.calls.sent.length === 0, `in the pause ${JSON.stringify(w.calls)}`);
    const after = new Date(START.getTime() + 2 * 60 * MIN);
    await quietly(() => freshModule().runRebrandRollout({ deps: w.deps, now: after, uptimeSeconds: 900 }));
    assert(count(w.calls.sent) === 1 && w.calls.sent[0].chat === '1006', `after the pause ${JSON.stringify(w.calls.sent)}`);
    assert(w.calls.menu.filter((m) => m.chat_id === 1006).length === 1, 'the button was set twice');
    await quietly(() => freshModule().runRebrandRollout({ deps: w.deps, now: new Date(after.getTime() + 10 * MIN), uptimeSeconds: 900 }));
    assert(count(w.calls.sent) === 1, 'sent again after a restart');
  });

  await check('#5 a 429 stops the run with that user unmarked; unreachable is marked quietly; another refusal is reported and marked', async () => {
    let limited = true;
    const w = world([user(7), user(8), user(9), user(10)], {
      sendFails: (chat) => (chat === '1008' && limited ? refusal(429, 'Too Many Requests: retry after 5', 5) : chat === '1009' ? refusal(403, 'Forbidden: bot was blocked by the user') : null),
      menuFails: (chat) => (chat === 1010 ? refusal(400, 'Bad Request: chat not found') : null),
    });
    await quietly(() => freshModule().runRebrandRollout({ deps: w.deps, now: START, uptimeSeconds: 900 }));
    assert(w.calls.sent.map((s) => s.chat).join() === '1007', `sent ${JSON.stringify(w.calls.sent)}`);
    assert(!w.calls.menu.some((m) => m.chat_id === 1009), 'the run went on after the 429');
    limited = false;
    await quietly(() => freshModule().runRebrandRollout({ deps: w.deps, now: new Date(START.getTime() + 10 * MIN), uptimeSeconds: 900 }));
    assert(w.calls.sent.map((s) => s.chat).join() === '1007,1008,1010', `after ${JSON.stringify(w.calls.sent)}`);
    const notices = [...((w.store.get('rebrand:v1:notice') as Set<number>) ?? [])].sort((a, b) => a - b);
    assert(notices.join() === '7,8,9,10', `notice marks ${notices.join()}`);
    assert(w.calls.captured.length === 1, `reports ${w.calls.captured.join()}`);
  });

  await check('#6 everyone marked: done, and later runs (this process or a new one) read no database and send nothing', async () => {
    const w = world([user(11)]);
    const mod = freshModule();
    await quietly(() => mod.runRebrandRollout({ deps: w.deps, now: START, uptimeSeconds: 900 }));
    assert(w.store.get('rebrand:v1:done') !== undefined, 'done not stored');
    const before = { db: w.calls.db, redis: w.calls.redis };
    await quietly(() => mod.runRebrandRollout({ deps: w.deps, now: new Date(START.getTime() + 10 * MIN), uptimeSeconds: 1500 }));
    assert(w.calls.db === before.db && w.calls.redis === before.redis, 'the same process read again');
    await quietly(() => freshModule().runRebrandRollout({ deps: w.deps, now: new Date(START.getTime() + 20 * MIN), uptimeSeconds: 900 }));
    assert(w.calls.db === before.db && w.calls.redis === before.redis + 1, `a new process: db ${w.calls.db - before.db}, redis ${w.calls.redis - before.redis}`);
  });

  await check('#7 only the paused left: the next hour reads nothing', async () => {
    const w = world([user(12, { pauseOnShabbat: true })], { paused: () => true });
    const mod = freshModule();
    await quietly(() => mod.runRebrandRollout({ deps: w.deps, now: START, uptimeSeconds: 900 }));
    const db = w.calls.db;
    await quietly(() => mod.runRebrandRollout({ deps: w.deps, now: new Date(START.getTime() + 50 * MIN), uptimeSeconds: 900 }));
    assert(w.calls.db === db, 'read within the hour');
    await quietly(() => mod.runRebrandRollout({ deps: w.deps, now: new Date(START.getTime() + 61 * MIN), uptimeSeconds: 900 }));
    assert(w.calls.db === db + 1, 'did not read after the hour');
  });

  await check('#8 another container holds the lock: nothing', async () => {
    const w = world([user(13)]);
    w.store.set('rebrand:v1:lock', 'someone-else');
    await quietly(() => freshModule().runRebrandRollout({ deps: w.deps, now: START, uptimeSeconds: 900 }));
    assert(w.calls.db === 0 && w.calls.menu.length === 0 && w.calls.sent.length === 0, JSON.stringify(w.calls));
  });

  await check('#9 more than one run\'s worth (150 users): the second run takes the next ones, then done', async () => {
    const w = world(Array.from({ length: 150 }, (_, i) => user(100 + i)));
    await quietly(() => freshModule().runRebrandRollout({ deps: w.deps, now: START, uptimeSeconds: 900 }));
    assert(w.calls.sent.length === 100 && w.store.get('rebrand:v1:done') === undefined, `first run ${w.calls.sent.length}`);
    await quietly(() => freshModule().runRebrandRollout({ deps: w.deps, now: new Date(START.getTime() + 10 * MIN), uptimeSeconds: 900 }));
    assert(count(w.calls.sent) === 150 && new Set(w.calls.sent.map((x) => x.chat)).size === 150, `second run ${w.calls.sent.length}`);
    assert(w.store.get('rebrand:v1:done') !== undefined, 'not done');
  });

  await check('#11 a run stuck in a Telegram call past the lock: the next tick in the same process does nothing', async () => {
    let release: () => void = () => undefined;
    const stuck = new Promise<void>((r) => (release = r));
    const w = world([user(20), user(21)]);
    const send = w.deps.send;
    let first = true;
    w.deps.send = async (chat, text) => {
      if (first) {
        first = false;
        await stuck;
      }
      return send(chat, text);
    };
    const mod = freshModule();
    const running = quietly(() => mod.runRebrandRollout({ deps: w.deps, now: START, uptimeSeconds: 900 }));
    await new Promise((r) => setTimeout(r, 20));
    w.store.delete('rebrand:v1:lock'); // the lock ran out (5 minutes)
    const second = await quietly(() => mod.runRebrandRollout({ deps: w.deps, now: new Date(START.getTime() + 10 * MIN), uptimeSeconds: 1500 }));
    release();
    await running;
    assert(second === null, 'the second run ran');
    assert(w.calls.sent.map((x) => x.chat).sort().join() === '1020,1021', `sent ${JSON.stringify(w.calls.sent)}`);
  });

  await check('#12 no answer on a menu button: the run stops, that user unmarked and unreported; the next run sets it and sends', async () => {
    let down = true;
    const noAnswer = () => Object.assign(new Error('EFETCH: socket hang up'), { code: 'EFETCH' });
    const w = world([user(30), user(31)], { menuFails: (chat) => (chat === 1031 && down ? noAnswer() : null) });
    await quietly(() => freshModule().runRebrandRollout({ deps: w.deps, now: START, uptimeSeconds: 900 }));
    const menus = [...((w.store.get('rebrand:v1:menu') as Set<number>) ?? [])];
    assert(!menus.includes(31) && w.calls.captured.length === 0 && w.calls.sent.map((x) => x.chat).join() === '1030', `menus ${menus.join()}, captured ${w.calls.captured.join()}, sent ${JSON.stringify(w.calls.sent)}`);
    down = false;
    await quietly(() => freshModule().runRebrandRollout({ deps: w.deps, now: new Date(START.getTime() + 10 * MIN), uptimeSeconds: 900 }));
    assert(w.calls.menu.some((m) => m.chat_id === 1031) && w.calls.sent.some((x) => x.chat === '1031'), `after ${JSON.stringify(w.calls)}`);
  });

  await check('#13 120 paused users before an unpaused one: the next run pages past them (their buttons set) and reaches it, then waits an hour', async () => {
    const paused = Array.from({ length: 120 }, (_, i) => user(200 + i, { pauseOnShabbat: true }));
    const w = world([...paused, user(400)], { paused: (u) => u.pauseOnShabbat === true });
    const mod = freshModule();
    await quietly(() => mod.runRebrandRollout({ deps: w.deps, now: START, uptimeSeconds: 900 }));
    assert(w.calls.menu.filter((m) => m.chat_id !== undefined).length === 100 && w.calls.sent.length === 0, `first run: menus ${w.calls.menu.length}, sent ${w.calls.sent.length}`);
    await quietly(() => mod.runRebrandRollout({ deps: w.deps, now: new Date(START.getTime() + 10 * MIN), uptimeSeconds: 1500 }));
    assert(count(w.calls.sent) === 1 && w.calls.sent[0].chat === '1400', `sent ${JSON.stringify(w.calls.sent)}`);
    const db = w.calls.db;
    await quietly(() => mod.runRebrandRollout({ deps: w.deps, now: new Date(START.getTime() + 20 * MIN), uptimeSeconds: 2100 }));
    assert(w.calls.db === db, 'read again within the hour');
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
