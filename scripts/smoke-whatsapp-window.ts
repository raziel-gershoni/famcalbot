// Smoke test for the WhatsApp window (src/services/messaging/whatsapp-window.ts; spec
// docs/superpowers/specs/2026-12-20-whatsapp-window-sending-design.md):
//   - an inbound message's Meta timestamp + 24 h is stored per user, expiring by itself;
//   - a send goes direct only with at least 10 minutes of the window left; no key means the template;
//   - a timestamp that is missing or not a number counts from the receipt; one already older than 24 h stores nothing;
//   - a Redis failure never throws: it is logged, captured and means the template;
//   - the decision line names the user id and the kind only; a notice that never goes as a template says "email".
// And for the country mark (src/services/messaging/whatsapp-country-block.ts; spec
// docs/superpowers/specs/2026-12-23-cleanup-batch-design.md §4): it lives 7 days, a new refusal starts another 7, a
// skipped send is one line, and a Redis failure never throws and lets the send go.
// Faked: Redis and error capture. No network.
//
//   npx tsx scripts/smoke-whatsapp-window.ts

import Module from 'node:module';
import path from 'node:path';

type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];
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
const show = (value: unknown): string => JSON.stringify(value);

process.env.UPSTASH_REDIS_REST_URL = 'https://redis.invalid';
process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';
globalThis.fetch = (async () => { throw new Error('network is blocked in this smoke test'); }) as typeof fetch;

const realLog = console.log;
let logs: string[] = [];
const capture = (...args: unknown[]) => { logs.push(args.map(a => (typeof a === 'string' ? a : show(a))).join(' ')); };
console.log = capture;
console.warn = capture;
console.error = capture;

const store = new Map<string, { value: string; px?: number; ex?: number }>();
let failGet = false;
let failSet = false;
const fakeRedis = {
  get: async (key: string) => {
    if (failGet) throw new Error('redis down');
    return store.get(key)?.value ?? null;
  },
  set: async (key: string, value: string, opts?: { px?: number; ex?: number }) => {
    if (failSet) throw new Error('redis down');
    store.set(key, { value: String(value), px: opts?.px, ex: opts?.ex });
    return 'OK';
  },
  // A message heard also clears the undelivered summaries (smoke-whatsapp-undelivered.ts checks that)
  zremrangebyscore: async () => 0,
};
let captured: Array<{ context: unknown; tags: unknown }> = [];

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 21, 7, 0, 0);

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

  const { noteWhatsAppWindow, whatsAppDirect, whatsAppOrEmail, WINDOW_MS, SPARE_MS } = await import('../src/services/messaging/whatsapp-window');
  const { markCountryBlocked, whatsAppCountryBlocked } = await import('../src/services/messaging/whatsapp-country-block');
  const { REDIS_KEYS } = await import('../src/config/redis-keys');
  const reset = () => { store.clear(); logs = []; captured = []; failGet = false; failSet = false; };

  await check('the constants are 24 hours and 10 minutes', () => {
    assert(WINDOW_MS === 24 * HOUR && SPARE_MS === 10 * 60 * 1000, show({ WINDOW_MS, SPARE_MS }));
  });

  await check('a message an hour ago stores its timestamp + 24 h, expiring in 23 h', async () => {
    reset();
    const ts = Math.floor((NOW - HOUR) / 1000);
    await noteWhatsAppWindow(7, String(ts), NOW);
    const row = store.get(REDIS_KEYS.waWindow(7));
    assert(row?.value === String(ts * 1000 + 24 * HOUR), `value ${show(row)}`);
    assert(row?.px === ts * 1000 + 24 * HOUR - NOW, `px ${show(row)}`);
    assert(REDIS_KEYS.waWindow(7) === 'wa:window:7', REDIS_KEYS.waWindow(7));
  });

  await check('direct while 10 minutes or more are left, the template with 9', async () => {
    reset();
    const ts = Math.floor((NOW - HOUR) / 1000);
    await noteWhatsAppWindow(7, ts, NOW);
    const until = ts * 1000 + 24 * HOUR;
    assert(await whatsAppDirect(7, 'summary', NOW) === true, 'now');
    assert(await whatsAppDirect(7, 'summary', until - 10 * 60 * 1000) === true, '10 minutes left');
    assert(await whatsAppDirect(7, 'summary', until - 9 * 60 * 1000) === false, '9 minutes left');
  });

  await check('no key is the template', async () => {
    reset();
    assert(await whatsAppDirect(8, 'weather', NOW) === false, 'no key');
  });

  await check('a timestamp missing or not a number counts from the receipt', async () => {
    reset();
    await noteWhatsAppWindow(9, undefined, NOW);
    assert(store.get(REDIS_KEYS.waWindow(9))?.value === String(NOW + 24 * HOUR), show(store.get(REDIS_KEYS.waWindow(9))));
    await noteWhatsAppWindow(10, 'soon', NOW);
    assert(store.get(REDIS_KEYS.waWindow(10))?.value === String(NOW + 24 * HOUR), show(store.get(REDIS_KEYS.waWindow(10))));
  });

  await check('a timestamp in the future counts from the receipt, so the window never outlasts Meta\'s', async () => {
    reset();
    await noteWhatsAppWindow(15, Math.floor((NOW + HOUR) / 1000), NOW);
    assert(store.get(REDIS_KEYS.waWindow(15))?.value === String(NOW + 24 * HOUR), show(store.get(REDIS_KEYS.waWindow(15))));
  });

  await check('an older message handled after a newer one leaves the longer window; a newer one extends it', async () => {
    reset();
    const newer = Math.floor((NOW - HOUR) / 1000);
    const older = Math.floor((NOW - 5 * HOUR) / 1000);
    await noteWhatsAppWindow(16, newer, NOW);
    await noteWhatsAppWindow(16, older, NOW);
    assert(store.get(REDIS_KEYS.waWindow(16))?.value === String(newer * 1000 + 24 * HOUR), `kept: ${show(store.get(REDIS_KEYS.waWindow(16)))}`);
    await noteWhatsAppWindow(17, older, NOW);
    await noteWhatsAppWindow(17, newer, NOW);
    assert(store.get(REDIS_KEYS.waWindow(17))?.value === String(newer * 1000 + 24 * HOUR), `extended: ${show(store.get(REDIS_KEYS.waWindow(17)))}`);
  });

  await check('a timestamp older than 24 hours stores nothing', async () => {
    reset();
    await noteWhatsAppWindow(11, Math.floor((NOW - 25 * HOUR) / 1000), NOW);
    assert(!store.has(REDIS_KEYS.waWindow(11)), show([...store]));
  });

  await check('a Redis failure on read is the template, logged once and captured, never thrown', async () => {
    reset();
    failGet = true;
    assert(await whatsAppDirect(12, 'settings', NOW) === false, 'decision');
    assert(logs.filter(l => l.includes('[wa-window] user 12:') && l.includes('could not read')).length === 1, show(logs));
    assert(captured.length === 1, show(captured));
  });

  await check('a Redis failure on write is logged and captured, never thrown', async () => {
    reset();
    failSet = true;
    await noteWhatsAppWindow(13, Math.floor(NOW / 1000), NOW);
    assert(logs.some(l => l.includes('[wa-window] user 13:') && l.includes('could not record')), show(logs));
    assert(captured.length === 1, show(captured));
  });

  await check('the decision line names the user id and the kind only', async () => {
    reset();
    await noteWhatsAppWindow(7, Math.floor(NOW / 1000), NOW);
    await whatsAppDirect(7, 'summary', NOW);
    await whatsAppDirect(14, 'summary tmrw', NOW);
    assert(logs.includes('[wa-window] user 7: summary direct'), show(logs));
    assert(logs.includes('[wa-window] user 14: summary tmrw template'), show(logs));
  });

  await check('a notice that is never a template reads the same window and its line says direct or email', async () => {
    reset();
    await noteWhatsAppWindow(7, Math.floor(NOW / 1000), NOW);
    assert(await whatsAppOrEmail(7, 'sign-in notice', NOW) === true, 'open');
    assert(await whatsAppOrEmail(7, 'sign-in notice', NOW + 24 * HOUR - 9 * 60 * 1000) === false, '9 minutes left');
    assert(await whatsAppOrEmail(14, 'sign-in notice', NOW) === false, 'no window');
    assert(logs.includes('[wa-window] user 7: sign-in notice direct') && logs.includes('[wa-window] user 14: sign-in notice email'), show(logs));
    failGet = true;
    assert(await whatsAppOrEmail(7, 'sign-in notice', NOW) === false, 'Redis down');
    assert(captured.length === 1 && logs.some(l => l.includes('could not read') && l.endsWith('sign-in notice email')), show(logs));
  });

  await check('country: a refusal is kept for 7 days under its own key, and a new one starts another 7', async () => {
    reset();
    await markCountryBlocked(7);
    assert(show([...store]) === show([['wa:country-blocked:7', { value: '1', ex: 7 * 24 * 60 * 60 }]]), show([...store]));
    store.set('wa:country-blocked:7', { value: '1', ex: 60 });
    await markCountryBlocked(7);
    assert(store.get('wa:country-blocked:7')?.ex === 7 * 24 * 60 * 60, `not renewed: ${show([...store])}`);
  });

  await check('country: a marked person is blocked, with one line naming the id and the send; anyone else is not, with none', async () => {
    reset();
    await markCountryBlocked(7);
    logs = [];
    assert(await whatsAppCountryBlocked(7, 'daily summary') === true, 'marked');
    assert(show(logs) === show(['[wa-country] skipped daily summary on WhatsApp for user 7: Meta refuses their country (130497)']), show(logs));
    logs = [];
    assert(await whatsAppCountryBlocked(8, 'daily summary') === false && logs.length === 0, show(logs));
  });

  await check('country: Redis down never throws: the send goes, a mark is lost, each logged and captured', async () => {
    reset();
    failGet = true;
    failSet = true;
    assert(await whatsAppCountryBlocked(7, 'daily summary') === false, 'a Redis failure blocked the send');
    await markCountryBlocked(7);
    assert(captured.length === 2 && logs.filter(l => l.startsWith('[wa-country] user 7: could not')).length === 2, `${show(captured)} ${show(logs)}`);
  });

  console.log = realLog;
  const failed = results.filter(r => !r.ok);
  for (const r of results) realLog(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `: ${r.reason}`}`);
  realLog(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch(err => {
  realLog('smoke crashed:', err);
  process.exit(1);
});
