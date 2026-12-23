// Smoke test for the pause of summaries that never arrive (src/services/messaging/whatsapp-undelivered.ts; spec
// docs/superpowers/specs/2026-12-23-cleanup-batch-design.md §10), on a clock of its own:
//   - paused after 3 full days with nothing delivered and at least 3 summaries sent, never before, and one a week goes out;
//   - a delivered or read message (also a late one, a repeated one, one that is no summary, one whose status came before
//     the send was written down) and the person's own message end it; a refused send is not counted;
//   - one retry a week for both kinds of summary together, also when both ask at the same moment;
//   - Redis failing at any step lets the summary go, never throws, and is logged and captured;
//   - no key, value or line holds a message id or a phone number.
// The sends themselves (who is left out, the Telegram copy, the pause for Shabbat) are in smoke-bug-batch-commands.ts.
// Faked: Redis and error capture. No network.
//
//   npx tsx scripts/smoke-whatsapp-undelivered.ts

import Module from 'node:module';
import path from 'node:path';
import { fakeMulti, fakeZsetCommands, type FakeZsets } from './lib/fake-zset';

type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];
function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}
const show = (value: unknown): string => JSON.stringify(value);
function assertSame(got: unknown, want: unknown, label: string): void {
  assert(show(got) === show(want), `${label}: got ${show(got)}, want ${show(want)}`);
}

process.env.UPSTASH_REDIS_REST_URL = 'https://redis.invalid';
process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';
globalThis.fetch = (async () => { throw new Error('network is blocked in this smoke test'); }) as typeof fetch;

const realLog = console.log;
let logs: string[] = [];
const keep = (...args: unknown[]) => { logs.push(args.map(a => (typeof a === 'string' ? a : show(a))).join(' ')); };
Object.assign(console, { log: keep, warn: keep, error: keep });

// ---- Fake Redis: a value answers parsed, as the client does (a user id comes back as a number), and expires on the clock ----

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** 08:00 in Israel, a Sunday. */
const D0 = Date.UTC(2026, 11, 27, 6, 0, 0);
let clock = D0;

const values = new Map<string, { value: string; until: number }>();
const sets: FakeZsets = new Map();
const setTtls = new Map<string, number>();
/** The commands that fail, by name; '*' is all of them. */
let failing = new Set<string>();
/** How many more requests Redis answers before it is gone. */
let requestsLeft = Infinity;
const live = (key: string) => { const row = values.get(key); return row && row.until > clock ? row : undefined; };
const impl: Record<string, (...args: never[]) => Promise<unknown>> = {
  get: async (key: string) => { const v = live(key)?.value; return v === undefined ? null : /^\d+$/.test(v) ? Number(v) : v; },
  set: async (key: string, value: string, o?: { nx?: boolean; ex?: number }) => {
    if (o?.nx && live(key)) return null;
    assert(o?.ex, `a value with no life: ${key}`);
    values.set(key, { value: String(value), until: clock + o.ex * 1000 });
    return 'OK';
  },
  expire: async (key: string, seconds: number) => { setTtls.set(key, seconds); return 1; },
  ...(fakeZsetCommands(sets) as unknown as Record<string, (...args: never[]) => Promise<unknown>>),
};
/** One request, of one command or a whole transaction: it fails before any of it is applied. */
async function request(queued: [string, ...unknown[]][]): Promise<unknown[]> {
  if (requestsLeft-- <= 0 || queued.some(([command]) => failing.has(command) || failing.has('*'))) throw new Error('redis down');
  const answers: unknown[] = [];
  for (const [command, ...args] of queued) {
    if (!impl[command]) throw new Error(`fake Redis has no ${command}`);
    answers.push(await (impl[command] as (...a: unknown[]) => Promise<unknown>)(...args));
  }
  return answers;
}
const fakeRedis = new Proxy(impl, {
  get: (_, p) => typeof p !== 'string' || p === 'then' ? undefined
    : p === 'multi' ? fakeMulti(request)
    : async (...args: unknown[]) => (await request([[p, ...args]]))[0],
});
let captured: { context: unknown; tags: unknown }[] = [];

function reset() {
  values.clear(); sets.clear(); setTtls.clear();
  logs = []; captured = []; failing = new Set(); requestsLeft = Infinity; clock = D0;
}

async function check(name: string, fn: () => void | Promise<void>) {
  reset();
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, reason: err instanceof Error ? err.message : String(err) });
  }
}

const NOA = 7;
const DANA = 8;
/** Meta's ids begin with the recipient's number in base64; this is a made-up one. */
const PHONE_B64 = 'HBgMOTcyNTAwMDAwMDA3';
const wamid = (n: number | string) => `wamid.${PHONE_B64}FQIAERgS${n}`;
const seconds = (ms: number) => String(Math.floor(ms / 1000));

async function main() {
  const Mod = Module as unknown as { new (id: string): { filename: string; loaded: boolean; exports: unknown }; _cache: Record<string, unknown> };
  const stub = (file: string, exports: Record<string, unknown>) => {
    const filename = path.resolve(__dirname, '../src', file);
    const mod = new Mod(filename);
    Object.assign(mod, { filename, loaded: true, exports });
    Mod._cache[filename] = mod;
  };
  stub('utils/redis.ts', { redis: fakeRedis });
  stub('lib/error-capture.ts', { captureError: (_e: unknown, context: unknown, tags: unknown) => { captured.push({ context, tags }); } });

  const u = await import('../src/services/messaging/whatsapp-undelivered');
  const { REDIS_KEYS } = await import('../src/config/redis-keys');

  const send = (n: number | string, at: number, who = NOA) => { clock = at; return u.noteWhatsAppSummarySent(who, wamid(n), at); };
  const ask = (at: number, kind = 'daily summary', who = NOA) => { clock = at; return u.whatsAppSummariesPaused(who, kind, at); };
  const arrived = (n: number | string, at: number, now = at) => { clock = now; return u.noteWhatsAppArrived(wamid(n), seconds(at), now); };
  const pending = (who = NOA) => sets.get(REDIS_KEYS.waUndelivered(who))?.size ?? 0;
  /** A summary asked for at `at`: sent and written down unless it is paused. */
  let next = 1000;
  const summary = async (at: number, kind = 'daily summary') => {
    if (await ask(at, kind)) return false;
    await send(next++, at);
    return true;
  };
  /** Three undelivered summaries on days 0, 1 and 2: paused from day 3. */
  const pausedNoa = async () => { for (const d of [0, 1, 2]) await send(d, D0 + d * DAY); };

  await check('the limits: 3 days and 3 summaries', () => {
    assertSame([u.PAUSE_AFTER_MS, u.MIN_SENDS], [3 * DAY, 3], 'the constants');
  });

  await check('a daily person nothing reaches gets 3 full days of summaries, then one a week, at the same hour', async () => {
    // The hour's run reaches the person a second later each day, or a second earlier (then day 3 is not yet 3 full days)
    for (const [drift, want] of [[1000, [0, 1, 2, 9, 16, 23, 30]], [-1000, [0, 1, 2, 3, 10, 17, 24, 31]]] as const) {
      reset();
      const days: number[] = [];
      for (let d = 0; d < 32; d++) if (await summary(D0 + d * (DAY + drift))) days.push(d);
      assertSame(days, want, `the days a summary went out, ${drift} ms a day`);
    }
  });

  await check('nobody is paused before 3 full days, however many were sent; nor after 3 days with 2 sent; nor with nothing written down (the first days after the deploy)', async () => {
    assert(!(await ask(D0)), 'nothing written down');
    for (let i = 0; i < 6; i++) await send(i, D0 + i * 12 * HOUR);
    assert(!(await ask(D0 + 3 * DAY - 1000)), 'a second before 3 days');
    assert(await ask(D0 + 3 * DAY), 'at 3 days');
    reset();
    await send('a', D0);
    await send('b', D0 + DAY);
    assert(!(await ask(D0 + 5 * DAY)), 'two sent');
  });

  await check('a delivered summary starts the count again; so does one that is only read', async () => {
    for (const _status of ['delivered', 'read']) {
      reset();
      await pausedNoa();
      assert(await ask(D0 + 3 * DAY), 'not paused to begin with');
      await arrived(2, D0 + 3 * DAY + HOUR);
      assertSame(pending(), 0, 'left in the count');
      assert(!(await ask(D0 + 4 * DAY)), 'the next summary was left out');
    }
  });

  await check('a delivered status days later, for an old summary, ends the pause: all that was sent before it arrived with it', async () => {
    await pausedNoa();
    await arrived(0, D0 + 6 * DAY);
    assert(!(await ask(D0 + 7 * DAY - 3 * HOUR)), 'still paused');
    assertSame(pending(), 0, 'left in the count');
    assert(logs.some(l => l === `[wa-undelivered] user ${NOA}: a message arrived; 3 undelivered summaries no longer counted`), `the line: ${show(logs)}`);
  });

  await check('a summary that arrives in time logs nothing of its own', async () => {
    await send(1, D0);
    await arrived(1, D0 + MIN);
    assertSame(logs, [], 'lines');
  });

  await check('the same delivered status again, days later, says nothing about what was sent since', async () => {
    await send('first', D0);
    await arrived('first', D0 + MIN);
    for (const d of [1, 2, 3]) await send(d, D0 + d * DAY);
    await arrived('first', D0 + MIN, D0 + 4 * DAY);
    assertSame(pending(), 3, 'the count');
    assert(await ask(D0 + 4 * DAY), 'not paused');
  });

  await check("a delivered status's own summary leaves the count, though Meta's clock is in whole seconds and a little behind ours", async () => {
    await send(1, D0 + 900);
    await arrived(1, D0);
    assertSame(pending(), 0, 'the count');
  });

  await check('a status with no timestamp, a wrong one or one in the future counts from now', () => {
    for (const bad of [undefined, null, '', 'x', '0', '-5', NaN, seconds(D0 + DAY)]) assertSame(u.metaInstant(bad, D0), D0, show(bad));
    assertSame(u.metaInstant(seconds(D0 - DAY), D0), D0 - DAY, 'a good one');
    assertSame(u.metaInstant((D0 - DAY) / 1000, D0), D0 - DAY, 'a number');
  });

  await check('any other message to the person that arrives ends it, and is not itself counted', async () => {
    await pausedNoa();
    clock = D0 + 3 * DAY;
    await u.noteWhatsAppSent(NOA, wamid('notice'));
    assertSame(pending(), 3, 'the notice was counted');
    await arrived('notice', D0 + 3 * DAY + MIN);
    assert(!(await ask(D0 + 4 * DAY)), 'still paused');
  });

  await check("a status for a message nobody wrote down (a reply) touches no one's count, and its mark is gone in minutes", async () => {
    await pausedNoa();
    await arrived('reply', D0 + 3 * DAY);
    await arrived('reply', D0 + 3 * DAY + 1000);
    assert(await ask(D0 + 3 * DAY + HOUR), 'the pause ended');
    assertSame([...values].filter(([, v]) => v.until > clock && v.value !== String(NOA)).length, 0, 'marks left after an hour');
  });

  await check('delivered before the send was written down: not counted, and the later "read" still finds the person', async () => {
    await pausedNoa();
    const at = D0 + 3 * DAY;
    await arrived('quick', at);
    await send('quick', at + 500);
    assertSame(pending(), 0, 'the count');
    for (const d of [4, 5, 6]) await send(d, D0 + d * DAY);
    await arrived('quick', D0 + 7 * DAY);
    assertSame(pending(), 0, 'the count after the read');
  });

  await check('a refused send in the middle of a count is not counted, also when the refusal comes before the send was written down', async () => {
    await pausedNoa();
    await u.noteWhatsAppRefused(wamid(1));
    assertSame(pending(), 2, 'the count');
    assert(!(await ask(D0 + 3 * DAY)), 'paused on 2');
    await u.noteWhatsAppRefused(wamid('early'));
    await send('early', D0 + 3 * DAY);
    assertSame(pending(), 2, 'the count with an early refusal');
    await send(3, D0 + 3 * DAY + HOUR);
    assert(await ask(D0 + 4 * DAY), 'a third taken one does not pause');
    // Not proof that anything arrives
    await u.noteWhatsAppRefused(wamid('early'));
    assertSame(pending(), 3, 'a refusal cleared the count');
  });

  await check('their own message ends it; what was sent after that message still counts', async () => {
    await pausedNoa();
    await u.noteWhatsAppHeardFrom(NOA, D0 + DAY + MIN);
    assertSame(pending(), 1, 'the count');
    await u.noteWhatsAppHeardFrom(NOA, D0 + 3 * DAY);
    assert(!(await ask(D0 + 3 * DAY + HOUR)) && pending() === 0, 'still paused');
  });

  await check("noteWhatsAppWindow hears them at the message's own time, also when a newer window is stored or the message is a day old", async () => {
    const { noteWhatsAppWindow } = await import('../src/services/messaging/whatsapp-window');
    impl.set = (real => async (key: string, value: string, o?: { px?: number; ex?: number; nx?: boolean }) =>
      (real as (...a: unknown[]) => Promise<unknown>)(key, value, { ...o, ex: o?.ex ?? (o?.px ?? 0) / 1000 }))(impl.set) as never;
    await pausedNoa();
    clock = D0 + 3 * DAY;
    await noteWhatsAppWindow(NOA, seconds(D0 + 2 * DAY + MIN), clock);
    assertSame(pending(), 0, 'the count after a message of 24 h less a minute ago');
    await send('x', D0 + 3 * DAY);
    await send('y', D0 + 5 * DAY);
    await noteWhatsAppWindow(NOA, seconds(D0 + 3 * DAY + MIN), D0 + 5 * DAY);
    assertSame(pending(), 1, 'the count after a message handled 2 days late');
  });

  await check("one retry a week, not one of each kind, also when both kinds ask at once or the first send isn't written down yet", async () => {
    await pausedNoa();
    const due = D0 + 9 * DAY;
    const both = await Promise.all([ask(due, 'daily summary'), ask(due, 'tomorrow summary')]);
    assertSame(both.filter(paused => !paused).length, 1, 'summaries that went out');
    await send('retry', due + 5000);
    const out: string[] = [];
    for (let d = 9; d <= 24; d++) for (const [kind, hour] of [['daily summary', 0], ['tomorrow summary', 11]] as const) {
      const at = D0 + d * DAY + hour * HOUR + MIN;
      if (await summary(at, kind)) out.push(`${d}:${kind}`);
    }
    assertSame(out, ['16:daily summary', '23:daily summary'], 'the retries');
  });

  await check('a retry that never left (refused at once, nothing to send) is tried again the next day, not a week later', async () => {
    await pausedNoa();
    assert(!(await ask(D0 + 9 * DAY)), 'no retry');
    assert(!(await ask(D0 + 10 * DAY)), 'not tried again');
  });

  await check('a summary on one weekday only: one missed message pauses nobody, and none of the weeks is ever left out, the summer clock included', async () => {
    let sent = 0;
    for (let week = 0; week < 10; week++) if (await summary(D0 + week * 7 * DAY - (week === 5 ? HOUR : 0) - week * 1000)) sent++;
    assertSame(sent, 10, 'weeks with a summary');
  });

  await check('what is older than 30 days is out of the count, and the count lives 30 days from the last summary', async () => {
    for (const d of [0, 1, 2]) await send(d, D0 + d * DAY);
    assert(!(await ask(D0 + 31.5 * DAY)), 'counted after 30 days');
    assertSame(pending(), 1, 'kept past 30 days by a summary asked for');
    await send(9, D0 + 33 * DAY);
    assertSame(pending(), 1, 'kept past 30 days by a summary sent');
    assertSame(setTtls.get(REDIS_KEYS.waUndelivered(NOA)), 30 * DAY / 1000, "the count's life");
  });

  await check('a count never exists without its life, whichever request to Redis is the last one it answers', async () => {
    let lives = 0;
    for (let answered = 0; answered < 6; answered++) {
      reset();
      requestsLeft = answered;
      await send(1, D0);
      if (pending() === 0) continue;
      lives++;
      assertSame(setTtls.get(REDIS_KEYS.waUndelivered(NOA)), 30 * DAY / 1000, `the count's life when Redis answered ${answered} requests`);
    }
    assert(lives > 0, 'nothing was ever counted');
  });

  await check('a paused summary logs its one line, the retry its own, and anyone else none', async () => {
    await pausedNoa();
    logs = [];
    await ask(D0 + 3 * DAY, 'tomorrow summary');
    await ask(D0 + 3 * DAY, 'daily summary', DANA);
    assertSame(logs, [`[wa-undelivered] skipped tomorrow summary on WhatsApp for user ${NOA}: 3 sent, none delivered`], 'the skip');
    logs = [];
    await ask(D0 + 9 * DAY);
    assertSame(logs, [`[wa-undelivered] user ${NOA}: daily summary goes out as the week's retry`], 'the retry');
  });

  await check('Redis failing at each step: the summary goes, nothing throws, and each failure is logged and captured once', async () => {
    const steps: [string, () => Promise<unknown>][] = [
      ['zrange', () => ask(D0 + 3 * DAY)],
      ['set', () => ask(D0 + 9 * DAY)],
      ['zadd', () => send('n1', D0 + 3 * DAY)],
      ['set', () => send('n2', D0 + 3 * DAY)],
      ['set', () => u.noteWhatsAppSent(NOA, wamid('n3'))],
      ['set', () => arrived(1, D0 + 3 * DAY)],
      ['get', () => arrived(1, D0 + 3 * DAY)],
      ['zremrangebyscore', () => arrived(1, D0 + 3 * DAY)],
      ['zrem', () => u.noteWhatsAppRefused(wamid(1))],
      ['zremrangebyscore', () => u.noteWhatsAppHeardFrom(NOA, D0 + 3 * DAY)],
    ];
    for (const [command, run] of steps) {
      reset();
      await pausedNoa();
      logs = [];
      failing = new Set([command]);
      const answer = await run();
      assert(answer !== true, `${command}: the summary was left out`);
      assert(captured.length === 1 && logs.filter(l => l.includes('could not')).length === 1, `${command}: ${show(captured)} ${show(logs)}`);
    }
  });

  await check('a summary whose send gave no id is not counted (nothing could ever clear it), and says so', async () => {
    await u.noteWhatsAppSummarySent(NOA, '', D0);
    await u.noteWhatsAppSummarySent(NOA, undefined as never, D0);
    assertSame([pending(), values.size, logs.length], [0, 0, 2], 'counted, stored, logged');
    logs = [];
    await u.noteWhatsAppSent(NOA, '');
    assertSame([values.size, logs.length], [0, 0], 'another message: stored, logged');
  });

  await check('no key, value or line holds a message id, a piece of one or a phone number; the id is a whole SHA-256', async () => {
    await pausedNoa();
    await u.noteWhatsAppSent(NOA, wamid('notice'));
    await arrived('early', D0 + 3 * DAY);
    await u.noteWhatsAppRefused(wamid('refused'));
    await ask(D0 + 3 * DAY);
    failing = new Set(['*']);
    await arrived(1, D0 + 3 * DAY);
    await send(5, D0 + 3 * DAY);
    const all = show([[...values], [...sets].map(([k, s]) => [k, [...s]]), logs, captured]);
    assert(!/wamid|HBgM|OTcy|97250/.test(all), `leaks: ${all}`);
    const hashed = [...values.keys()].filter(k => k.startsWith('wa:sent:'));
    assert(hashed.length === 6 && hashed.every(k => /^wa:sent:[0-9a-f]{64}$/.test(k)), show(hashed));
  });

  Object.assign(console, { log: realLog });
  const failed = results.filter(r => !r.ok);
  for (const r of results) realLog(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `: ${r.reason}`}`);
  realLog(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch(err => {
  realLog('smoke crashed:', err);
  process.exit(1);
});
