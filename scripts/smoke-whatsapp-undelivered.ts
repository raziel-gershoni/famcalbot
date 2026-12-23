// Smoke test for the pause of summaries that never arrive (src/services/messaging/whatsapp-undelivered.ts; spec
// docs/superpowers/specs/2026-12-23-cleanup-batch-design.md §10), on a clock of its own:
//   - paused after 3 full days with nothing delivered and at least 3 summaries sent, never before, and one a week goes out;
//   - a delivered or read message (also a late one, a repeated one, one that is no summary, one whose status came before
//     the send was written down) and the person's own message end it; a refused send is not counted;
//   - one retry a week for both kinds of summary together, also when both ask at the same moment, and week after week
//     through every Shabbat and Yom Tov pause of a year (the real windows of three cities);
//   - nothing is held past 30 days, whatever is sent or asked meanwhile (the Privacy Policy's limit);
//   - Redis failing at any step lets the summary go, never throws, and is logged and captured;
//   - no key, value or line holds a message id or a phone number.
// The sends themselves (who is left out, the Telegram copy, the pause for Shabbat) are in smoke-bug-batch-commands.ts.
// Faked: Redis and error capture. No network.
//
//   npx tsx scripts/smoke-whatsapp-undelivered.ts

import Module from 'node:module';
import path from 'node:path';
import { fakeHashCommands, fakeMulti, type FakeHashes } from './lib/fake-hash';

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
const hashes: FakeHashes = new Map();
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
  ...(fakeHashCommands(hashes, () => clock) as unknown as Record<string, (...args: never[]) => Promise<unknown>>),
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
  values.clear(); hashes.clear();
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

// @hebcal/core is ESM-only and tsx loads src/ as CommonJS: point it at its ESM build before the module under test loads.
const internals = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
const resolveFilename = internals._resolveFilename;
internals._resolveFilename = function (request: string, ...rest: unknown[]) {
  if (request === '@hebcal/core') return path.resolve(__dirname, '../node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, ...rest);
};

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
  const rowsOf = (who = NOA) => [...hashes.get(REDIS_KEYS.waUndelivered(who))?.values() ?? []].filter(row => row.until > clock);
  const pending = (who = NOA) => rowsOf(who).length;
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

  await check('an entry is gone 30 days after its own send, never later: the sends, the questions and the refusals after it change nothing', async () => {
    const LIFE = 30 * DAY;
    for (const d of [0, 1, 2, 9, 16, 23]) await send(d, D0 + d * DAY);
    await ask(D0 + 29 * DAY);
    await u.noteWhatsAppRefused(wamid(9));
    clock = D0 + LIFE - 1000;
    assertSame(pending(), 5, 'a second before the first is 30 days old');
    // Nobody asks or sends any more
    for (const [i, d] of [0, 1, 2, 16, 23].entries()) {
      clock = D0 + d * DAY + LIFE;
      assertSame(pending(), 4 - i, `30 days after day ${d}`);
      assertSame(values.get([...values.keys()][[0, 1, 2, 4, 5][i]])!.until, clock, `whose message day ${d}'s is`);
    }
  });

  await check('an entry never exists without its life, whichever request to Redis is the last one it answers', async () => {
    let lives = 0;
    for (let answered = 0; answered < 6; answered++) {
      reset();
      requestsLeft = answered;
      await send(1, D0);
      if (pending() === 0) continue;
      lives++;
      assertSame(rowsOf().map(row => row.until), [D0 + 30 * DAY], `the entry's end when Redis answered ${answered} requests`);
    }
    assert(lives > 0, 'nothing was ever counted');
  });

  await check("a status that comes before its send is written down doesn't stretch the id's life: from its mark on, 30 days at most", async () => {
    for (const early of ['delivered', 'failed'] as const) {
      reset();
      if (early === 'delivered') await arrived('quick', D0);
      else await u.noteWhatsAppRefused(wamid('quick'));
      const [mark] = [...values.values()];
      assertSame(mark.until, D0 + 10 * MIN, `${early}: the mark`);
      await send('quick', D0 + 10 * MIN - 1000);
      const [owner] = [...values.values()];
      assert(owner.value === String(NOA) && owner.until <= D0 + 30 * DAY && owner.until > D0 + 28 * DAY, `${early}: ${show(owner)}`);
    }
  });

  await check('a person nothing reaches gets exactly one retry a week, 20 weeks long from every fifth day of a year: a morning and an evening summary, one of them, or both at one hour, with the Shabbat and Yom Tov pause of Jerusalem, New York and London or with none', async () => {
    const { shabbatYomTovWindows } = await import('../src/services/zmanim/compute');
    const { wallTimeToInstant } = await import('../src/utils/wall-time');
    const WEEK = 7 * DAY - 2 * HOUR;
    const cities = [[31.78, 35.22, 'Asia/Jerusalem'], [40.7, -74, 'America/New_York'], [51.5, -0.12, 'Europe/London']] as const;
    let retries = 0;
    let late = 0;
    for (const [latitude, longitude, timeZone] of cities) {
      const windows = shabbatYomTovWindows({ from: new Date(D0), to: new Date(D0 + 510 * DAY) }, { latitude, longitude, elevationM: 0, timeZone }, 'sephardi', { quiet: true });
      for (const [hours, rests] of [[[8, 19], true], [[8], true], [[19], true], [[21], true], [[19, 19], true], [[8, 19], false]] as const) {
        /** The runs that ask, each with how many summaries it asks for. */
        const runs: [number, number][] = [];
        for (let d = 0; d < 505; d++) {
          const day = new Date(D0 + d * DAY).toISOString().slice(0, 10);
          for (const hour of new Set(hours)) {
            const at = wallTimeToInstant(`${day}T${String(hour).padStart(2, '0')}:00:00`, timeZone).getTime() + (d % 7) * 1000;
            if (!rests || !windows.some(([from, to]) => from.getTime() <= at && at < to.getTime())) runs.push([at, hours.filter(h => h === hour).length]);
          }
        }
        for (let start = 0; start < 365; start += 5) {
          reset();
          const from = runs.findIndex(([at]) => at >= D0 + start * DAY);
          let last = 0;
          for (const [at, asked] of runs.slice(from)) {
            if (at > runs[from][0] + 140 * DAY) break;
            clock = at;
            const went = (await Promise.all(Array.from({ length: asked }, (_, i) => ask(at, `summary ${i}`)))).filter(paused => !paused).length;
            const where = `${timeZone}, hours ${show(hours)}, rests ${rests}, from ${new Date(runs[from][0]).toISOString()}, at ${new Date(at).toISOString()}`;
            // The first summaries, up to the first one left out, are pinned above
            if (last) {
              assertSame(went, at - last >= WEEK ? 1 : 0, `${where}, ${((at - last) / DAY).toFixed(1)} days after the last: summaries that went out`);
              if (went) retries++;
              if (at - last > 8 * DAY) late++;
            }
            for (let i = 0; i < went; i++) await send(next++, at);
            if (last || went < asked) last = Math.max(...rowsOf().map(row => Number(row.value)));
            assert(rowsOf().every(row => row.until === Number(row.value) + 30 * DAY), `${where}: an entry lives past its 30 days`);
          }
        }
      }
    }
    assert(retries > 20_000 && late > 100, `${retries} retries, ${late} of them put off by more than a day`);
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
      ['hgetall', () => ask(D0 + 3 * DAY)],
      ['set', () => ask(D0 + 9 * DAY)],
      ['hset', () => send('n0', D0 + 3 * DAY)],
      ['hexpire', () => send('n1', D0 + 3 * DAY)],
      ['set', () => send('n2', D0 + 3 * DAY)],
      ['set', () => u.noteWhatsAppSent(NOA, wamid('n3'))],
      ['set', () => arrived(1, D0 + 3 * DAY)],
      ['get', () => arrived(1, D0 + 3 * DAY)],
      ['hgetall', () => arrived(1, D0 + 3 * DAY)],
      ['hdel', () => arrived(1, D0 + 3 * DAY)],
      ['hdel', () => u.noteWhatsAppRefused(wamid(1))],
      ['hgetall', () => u.noteWhatsAppHeardFrom(NOA, D0 + 3 * DAY)],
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
    const all = show([[...values], [...hashes].map(([k, h]) => [k, [...h]]), logs, captured]);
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
