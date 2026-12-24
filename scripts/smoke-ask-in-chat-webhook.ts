// Smoke test for routing a Guest Mode update (handleTelegramWebhook, src/services/webhook-handlers.ts; spec
// docs/superpowers/specs/2026-11-07-ask-in-chat-design.md §3):
//   - a guest_message goes to handleGuestMessage once, with the message and the account the gate looked up by the
//     sender's telegramId (null for a stranger), before every other dispatch: no message, payment or callback handler,
//     no account made, no database, and the breadcrumb says guest_message;
//   - a blocked or suspended caller is dropped by the moderation gate first;
//   - a guest message never clears the unreachable flag (it proves nothing about the person's own chat);
//   - a normal update still reaches its handler and never the guest handler;
//   - an update Telegram delivers again is handled once: a claim of 30 s, renewed while the work runs, then a done mark
//     of 5 minutes. After the mark a delivery is answered 200; while a live process works it gets a 503 (through the real
//     route, app/api/webhook/route.ts, with a Retry-After of 5 s) and Telegram asks again; when the process was killed the claim runs out and a later
//     delivery is handled in full, the locks its handlers left behind included. A failure gives the claim back, and a
//     payment is never claimed;
//   - a WhatsApp message goes through the same claim (src/services/webhook-claim.ts), with a done mark of 7 days, as long
//     as Meta asks again; its statuses are read on every delivery and act once; and a message that still fails a day after
//     it was sent is given up, answered 200; one that says no time is not. A new person whose first run was killed is
//     welcomed by the next delivery, and a command that fails after the account was read is reported and answered.
// Faked: the guest handler, the bot, the user lookup, Prisma, Redis and the interval timers (one clock the checks move),
// the moderation lists, analytics and error capture. The webhook handler, its locks (src/utils/redis-lock.ts) and the
// route are the real ones. No network, no database.
//
//   npx tsx scripts/smoke-ask-in-chat-webhook.ts

import Module from 'node:module';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { createHash, createHmac } from 'node:crypto';
import type { UserConfig } from '../src/types';
import { fakeHashCommands, fakeMulti, type FakeHashes } from './lib/fake-hash';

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

process.env.TELEGRAM_BOT_TOKEN = '123456:test-token';
process.env.ENCRYPTION_KEY = '0'.repeat(64);
process.env.DATABASE_URL = 'postgresql://test@db.invalid/test';
process.env.UPSTASH_REDIS_REST_URL = 'https://redis.invalid';
process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';
process.env.TELEGRAM_WEBHOOK_SECRET = 'tg-secret';
process.env.WHATSAPP_APP_SECRET = 'wa-secret';
process.env.WHATSAPP_PHONE_NUMBER_ID = 'PN';
process.env.WHATSAPP_ACCESS_TOKEN = 'wa-token';

const networkAttempts: string[] = [];
globalThis.fetch = (async (input: unknown) => {
  networkAttempts.push(String(input));
  throw new Error('network is blocked in this smoke test');
}) as typeof fetch;

const realLog = console.log;
let logs: string[] = [];
const capture = (...args: unknown[]) => { logs.push(args.map(a => (typeof a === 'string' ? a : show(a))).join(' ')); };
console.log = capture;
console.warn = capture;
console.error = capture;
console.info = capture;

let handlerCalls: string[] = [];
const record = (name: string) => async () => { handlerCalls.push(name); };
let guestCalls: Array<{ message: unknown; user: UserConfig | null }> = [];
let breadcrumbs: Array<Record<string, unknown>> = [];
let reachabilityCleared: number[] = [];

const KNOWN = 4001;
const BLOCKED = 4004;
const SUSPENDED = 4005;
const UNREACHABLE = 4006;
const STRANGER = 4009;

function makeUser(id: number, telegramId: number, extra: Record<string, unknown> = {}): UserConfig {
  return { id, telegramId, language: 'en', suspendedAt: null, unreachableSince: null, ...extra } as unknown as UserConfig;
}
const USERS: Record<number, UserConfig> = {
  [KNOWN]: makeUser(1, KNOWN),
  [SUSPENDED]: makeUser(5, SUSPENDED, { suspendedAt: new Date('2026-01-01T00:00:00Z') }),
  [UNREACHABLE]: makeUser(6, UNREACHABLE, { unreachableSince: new Date('2026-01-01T00:00:00Z') }),
};
let lookups: number[] = [];

const prismaCalls: string[] = [];
const fakePrisma: unknown = new Proxy(() => undefined, {
  get: (_t, prop) => new Proxy(() => undefined, {
    get: (_t2, prop2) => (...args: unknown[]) => { prismaCalls.push(`${String(prop)}.${String(prop2)}(${args.length})`); return Promise.resolve(null); },
  }),
});

/** The checks' clock, in seconds: Redis's expiries and the interval timers read it, and only `advance` moves it. */
let clock = 0;
type Timer = { fn: () => void; everyS: number; next: number };
let timers: Timer[] = [];
async function advance(seconds: number) {
  for (let i = 0; i < seconds; i++) {
    clock++;
    for (const t of [...timers]) if (timers.includes(t) && clock >= t.next) { t.next = clock + t.everyS; t.fn(); }
    await new Promise(r => setImmediate(r));
  }
}
/** The process is killed: its timers are gone, and whatever its handlers were awaiting never settles. */
const kill = () => { timers = []; };

/** Redis with expiries on the clock; `redisFails` names the commands that throw. */
const redisStore = new Map<string, { value: unknown; expires: number }>();
let redisFails = (_command: string, _key: string, _value?: unknown): boolean => false;
/** While a check sets it, a renewal is on its way: it reaches Redis only once this settles. */
let renewalsHeld: Promise<void> | null = null;
let redisSets: Array<{ key: string; value: unknown; ex?: number; nx?: boolean }> = [];
const hashes: FakeHashes = new Map();
const alive = (key: string) => { const v = redisStore.get(key); if (v && v.expires <= clock) redisStore.delete(key); return redisStore.get(key); };
const failing = (command: string, key: string, value?: unknown) => { if (redisFails(command, key, value)) throw new Error('smoke: Redis is down'); };
const fakeRedis = {
  ...fakeHashCommands(hashes),
  multi: fakeMulti(async queued => {
    const out: unknown[] = [];
    for (const [command, ...args] of queued) out.push(await (fakeRedis as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[command](...args));
    return out;
  }),
  set: async (key: string, value: unknown, options: { nx?: boolean; ex?: number } = {}) => {
    failing('set', key, value);
    redisSets.push({ key, value, ...options });
    if (options.nx && alive(key)) return null;
    redisStore.set(key, { value, expires: options.ex ? clock + options.ex : Infinity });
    return 'OK';
  },
  get: async (key: string) => { failing('get', key); return alive(key)?.value ?? null; },
  del: async (key: string) => { failing('del', key); return redisStore.delete(key) ? 1 : 0; },
  expire: async (key: string, seconds: number, option?: string) => {
    failing('expire', key);
    await renewalsHeld;
    const held = alive(key);
    // GT, as Redis: only a later expiry is taken, and a key that never expires counts as the latest
    if (!held || (option?.toUpperCase() === 'GT' && clock + seconds <= held.expires)) return 0;
    held.expires = clock + seconds;
    return 1;
  },
};
let captured: string[] = [];
let capturedMessages: string[] = [];
let capturedExtra: Array<Record<string, unknown> | undefined> = [];
/** What /summary and a voice note do while a check sets it (a slow run, a failure). */
let summaryRun: (() => Promise<void>) | null = null;
let voiceRun: (() => Promise<void>) | null = null;

/** WhatsApp's people, by the id Meta names them with (no phone number here), and what a lookup or a send does while a check sets it. */
const WA_USER = 'XX.known';
const WA_SUSPENDED = 'XX.suspended';
const WA_BROKEN = 'XX.broken';
const WA_NEW = 'XX.new';
/** The number (made up, no digits) the contact card of a blocked person's message names. */
const WA_BLOCKED_PHONE = 'blocked';
const WA_USERS: Record<string, UserConfig> = {
  [WA_USER]: makeUser(21, 0, { telegramId: null, whatsappBsuid: WA_USER, voiceInputEnabled: false }),
  [WA_BROKEN]: makeUser(23, 0, { telegramId: null, whatsappBsuid: WA_BROKEN }),
  [WA_SUSPENDED]: makeUser(22, 0, { telegramId: null, whatsappBsuid: WA_SUSPENDED, voiceInputEnabled: false, suspendedAt: new Date('2026-01-01T00:00:00Z') }),
};
let waLookupFails = (_id: string): boolean => false;
let waSendRun: (() => Promise<void>) | null = null;
/** The words of every WhatsApp send that was asked for. */
let waTexts: string[] = [];
/** Whether the message was already written down as a new person's when their account was made. */
let newPersonNoted = false;
let flagged: number[] = [];

function reset() {
  hashes.clear();
  waLookupFails = () => false;
  waSendRun = null;
  waTexts = [];
  delete WA_USERS[WA_NEW];
  flagged = [];
  redisStore.clear();
  redisFails = () => false;
  renewalsHeld = null;
  redisSets = [];
  captured = [];
  capturedMessages = [];
  capturedExtra = [];
  timers = [];
  summaryRun = null;
  voiceRun = null;
  logs = [];
  handlerCalls = [];
  guestCalls = [];
  breadcrumbs = [];
  reachabilityCleared = [];
  lookups = [];
  prismaCalls.length = 0;
}

const guestUpdate = (fromId: number) => ({
  update_id: 900,
  guest_message: {
    message_id: 77,
    guest_query_id: 'gq-1',
    date: 1_800_000_000,
    chat: { id: -100, type: 'supergroup' },
    from: { id: fromId, is_bot: false, first_name: 'Someone' },
    text: '@famcal_bot Friday?',
    entities: [{ type: 'mention', offset: 0, length: 11 }],
  },
});

function makeRes() {
  const statuses: number[] = [];
  return { statuses, res: { status: (code: number) => { statuses.push(code); return { json: () => {} }; } } };
}

async function main() {
  const Mod = Module as unknown as { new (id: string): { filename: string; loaded: boolean; exports: unknown }; _cache: Record<string, unknown> };
  const stub = (file: string, exports: Record<string, unknown>) => {
    const filename = path.resolve(__dirname, '../src', file);
    const mod = new Mod(filename);
    Object.assign(mod, { filename, loaded: true, exports });
    Mod._cache[filename] = mod;
  };
  const telegram = {
    getBot: () => ({ sendMessage: record('bot.sendMessage') }),
    getMessagingService: () => ({ sendMessage: record('messaging.sendMessage') }),
    handleStartCommand: record('handleStartCommand'),
    handleSummaryCommand: async () => { handlerCalls.push('handleSummaryCommand'); await summaryRun?.(); },
    handleWeatherCommand: record('handleWeatherCommand'),
    handleFeedbackCommand: record('handleFeedbackCommand'),
    handleSupportCommand: record('handleSupportCommand'),
    handleConnectCommand: record('handleConnectCommand'),
  };
  stub('utils/prisma.ts', { prisma: fakePrisma });
  stub('utils/redis.ts', { redis: fakeRedis });
  stub('services/telegram/bot.ts', telegram);
  stub('services/telegram/index.ts', telegram);
  stub('services/ask-in-chat/handler.ts', {
    handleGuestMessage: async (message: unknown, user: UserConfig | null) => { guestCalls.push({ message, user }); },
  });
  stub('services/user-service.ts', {
    getUserByTelegramId: async (telegramId: number | bigint) => { lookups.push(Number(telegramId)); return USERS[Number(telegramId)] ?? null; },
    getUserByWhatsAppPhone: record('getUserByWhatsAppPhone'),
    getUserByWhatsAppId: async (id: string) => {
      if (waLookupFails(id)) throw new Error('smoke: the account could not be read');
      return WA_USERS[id] ?? null;
    },
    getUserByWhatsAppBsuid: async () => null,
    getOrCreateUserByWhatsApp: async (id: string) => {
      handlerCalls.push('getOrCreateUserByWhatsApp');
      newPersonNoted = [...redisStore.keys()].some(k => k.startsWith('wa:new:'));
      return (WA_USERS[id] = makeUser(24, 0, { telegramId: null, whatsappBsuid: id, name: 'New' }));
    },
    createAccount: record('createAccount'),
  });
  stub('lib/user-reachability.ts', {
    clearUserUnreachable: async (id: number) => { reachabilityCleared.push(id); },
    markUnreachableAfterWhatsAppFailure: async (user: { id: number }) => { flagged.push(user.id); return true; },
  });
  stub('services/google-connect.ts', {
    findGoogleConnectId: (text: string) => (text.includes('gc_') ? 'pending' : null),
    handleGoogleConnectWhatsApp: record('handleGoogleConnectWhatsApp'),
  });
  stub('lib/error-capture.ts', { captureError: (error: unknown, context: string, extra?: Record<string, unknown>) => { captured.push(context); capturedExtra.push(extra); capturedMessages.push((error as Error).message); }, captureWarning: () => {}, captureInfo: () => {} });
  stub('services/analytics-service.ts', {
    trackActivityAsync: () => {},
    setUserContext: () => {},
    addBreadcrumb: (_message: string, data: Record<string, unknown>) => { breadcrumbs.push(data); },
  });
  stub('services/voice/index.ts', {
    handleVoiceMessage: async () => { handlerCalls.push('handleVoiceMessage'); await voiceRun?.(); },
    handleEventCallback: record('handleEventCallback'),
    handleEditCallback: record('handleEditCallback'),
    handleDeleteCallback: record('handleDeleteCallback'),
  });
  stub('services/voice/speech-presence.ts', { NO_SPEECH: 'no_speech' });
  stub('services/payment-handler.ts', { handlePreCheckoutQuery: record('handlePreCheckoutQuery'), handleSuccessfulPayment: record('handleSuccessfulPayment') });
  stub('lib/user-moderation.ts', {
    isIdentifierBlocked: async (args: { telegramId?: number; whatsappPhone?: string }) => args.telegramId === BLOCKED || args.whatsappPhone === `+${WA_BLOCKED_PHONE}`,
    isUserSuspended: (user: { suspendedAt?: Date | null }) => Boolean(user.suspendedAt),
  });

  const { handleTelegramWebhook } = await import('../src/services/webhook-handlers');
  const send = async (update: Record<string, unknown>) => {
    reset();
    const { statuses, res } = makeRes();
    await handleTelegramWebhook({ body: update }, res);
    return statuses;
  };

  await check('a guest message from an account goes to handleGuestMessage once, with the message and the gate\'s account', async () => {
    const update = guestUpdate(KNOWN);
    const statuses = await send(update);
    assert(show(statuses) === '[200]', `statuses ${show(statuses)}`);
    assert(guestCalls.length === 1 && guestCalls[0].message === update.guest_message && guestCalls[0].user === USERS[KNOWN], show(guestCalls));
    assert(show(lookups) === show([KNOWN]), `lookups ${show(lookups)}`);
    assert(breadcrumbs.length === 1 && breadcrumbs[0].type === 'guest_message', show(breadcrumbs));
  });

  await check('a stranger\'s guest message goes to handleGuestMessage with no account, and none is made', async () => {
    await send(guestUpdate(STRANGER));
    assert(guestCalls.length === 1 && guestCalls[0].user === null, show(guestCalls));
    assert(!handlerCalls.includes('createAccount'), show(handlerCalls));
  });

  await check('the guest branch comes before every other dispatch: no message, payment or callback handler, no database, no network', async () => {
    const update = { ...guestUpdate(STRANGER), pre_checkout_query: { id: 'q', from: { id: STRANGER } }, callback_query: { id: 'c', from: { id: STRANGER }, data: 'event_create:x', message: { chat: { id: 1 }, message_id: 2 } } };
    await send(update);
    assert(guestCalls.length === 1 && handlerCalls.length === 0, `handlers ${show(handlerCalls)}`);
    assert(prismaCalls.length === 0 && networkAttempts.length === 0, `database ${show(prismaCalls)} network ${show(networkAttempts)}`);
  });

  await check('a blocked caller and a suspended one are dropped by the gate before the guest handler', async () => {
    assert(show(await send(guestUpdate(BLOCKED))) === '[200]' && guestCalls.length === 0, `blocked ${show(guestCalls)}`);
    assert(logs.some(l => l.includes('[Moderation] Dropped Telegram update from blocked id')), show(logs));
    assert(show(await send(guestUpdate(SUSPENDED))) === '[200]' && guestCalls.length === 0, `suspended ${show(guestCalls)}`);
  });

  await check('a guest message never clears the unreachable flag', async () => {
    await send(guestUpdate(UNREACHABLE));
    assert(guestCalls.length === 1 && reachabilityCleared.length === 0, `cleared ${show(reachabilityCleared)}`);
  });

  await check('control: a pre-checkout query reaches its handler and never the guest handler', async () => {
    await send({ update_id: 1, pre_checkout_query: { id: 'q', from: { id: STRANGER } } });
    assert(show(handlerCalls) === show(['handlePreCheckoutQuery']) && guestCalls.length === 0, show({ handlerCalls, guestCalls }));
  });

  // From here the interval timers run on the checks' clock (keepLockAlive's renewal)
  globalThis.setInterval = ((fn: () => void, ms: number) => {
    const timer: Timer = { fn, everyS: ms / 1000, next: clock + ms / 1000 };
    timers.push(timer);
    return timer;
  }) as unknown as typeof setInterval;
  globalThis.clearInterval = ((timer: unknown) => { timers = timers.filter(t => t !== timer); }) as typeof clearInterval;

  const summary = (updateId: number) => ({ update_id: updateId, message: { message_id: 5, from: { id: KNOWN }, chat: { id: KNOWN, type: 'private' }, text: '/summary' } });
  const deliver = async (update: Record<string, unknown>) => {
    const { statuses, res } = makeRes();
    await handleTelegramWebhook({ body: update }, res);
    return show(statuses);
  };

  const handled = () => handlerCalls.length;
  const never = () => new Promise<void>(() => {});
  /** Starts a delivery whose handler never ends, and waits until the handler runs. */
  const start = async (update: Record<string, unknown>) => {
    const before = handled();
    void deliver(update);
    for (let i = 0; i < 200 && handled() === before; i++) await new Promise(r => setTimeout(r, 1));
    assert(handled() === before + 1, 'the delivery never reached its handler');
  };
  const claimLines = (updateId: number) => logs.filter(l => l.includes(`update ${updateId} `));
  const { POST } = await import('../app/api/webhook/route');
  const answerOf = (body: unknown, headers: Record<string, string> = { 'x-telegram-bot-api-secret-token': 'tg-secret' }) =>
    POST(new NextRequest('http://localhost/api/webhook', { method: 'POST', headers, body: JSON.stringify(body) }));
  const post = async (body: unknown, headers?: Record<string, string>) => (await answerOf(body, headers)).status;

  await check('case 1: an update handled to the end is answered 200 and dropped when it comes again, for 5 minutes from its end; the next update is handled', async () => {
    reset();
    summaryRun = () => advance(100); // the 5 minutes count from the end, not from the claim
    assert(await deliver(summary(71)) === '[200]' && handled() === 1, show(handlerCalls));
    summaryRun = null;
    await advance(299);
    assert(await deliver(summary(71)) === '[200]' && handled() === 1, `after 299 s: ${show(handlerCalls)}`);
    assert(claimLines(71).length === 1 && claimLines(71)[0].includes('again'), `lines ${show(logs)}`);
    await advance(1);
    assert(!alive('tg:update:71'), 'the done mark outlived 5 minutes');
    await deliver(summary(72));
    assert(handled() === 2, `the next update: ${show(handlerCalls)}`);
    assert(timers.length === 0, 'a renewal still runs after the end');
  });

  await check('case 1: a renewal sent before the end that reaches Redis after the done mark does not shorten it: 60 s later the update is still dropped', async () => {
    reset();
    let arrive = () => {};
    let sent = 0;
    renewalsHeld = new Promise<void>(resolve => { arrive = resolve; });
    redisFails = command => { if (command === 'expire') sent++; return false; };
    summaryRun = () => advance(15);
    assert(await deliver(summary(70)) === '[200]' && handled() === 1, show(handlerCalls));
    summaryRun = null;
    assert(sent === 1 && redisStore.get('tg:update:70')?.value === 'done', `the check is empty: ${sent} renewals, ${show([...redisStore])}`);
    arrive();
    await advance(60);
    assert(await deliver(summary(70)) === '[200]' && handled() === 1, `handled ${handled()} times`);
  });

  await check('case 2: while a live process works, however long, the route answers a second delivery 503 with a Retry-After of 5 s, one line, no report and no second handling; once it ended the answer is 200', async () => {
    reset();
    let finish = () => {};
    summaryRun = () => new Promise<void>(resolve => { finish = resolve; });
    const first = post(summary(73));
    for (let i = 0; i < 200 && handled() === 0; i++) await new Promise(r => setTimeout(r, 1));
    summaryRun = null; // only the first run is held
    for (const seconds of [0, 45, 400]) {
      await advance(seconds);
      logs = [];
      const answer = await answerOf(summary(73));
      assert(answer.status === 503, `the second delivery after ${seconds} s more was answered ${answer.status}`);
      assert(answer.headers.get('Retry-After') === '5', `Retry-After ${answer.headers.get('Retry-After')}`);
      assert(handled() === 1, `handled again: ${show(handlerCalls)}`);
      assert(claimLines(73).length === 1 && captured.length === 0, `lines ${show(logs)}, reports ${show(captured)}`);
    }
    finish();
    assert(await first === 200, `the first delivery was answered ${await first}`);
    const done = await answerOf(summary(73));
    assert(done.status === 200 && !done.headers.has('Retry-After') && handled() === 1, `after the end: ${done.status}, ${show(handlerCalls)}`);
  });

  await check('case 2: a claim that is held but cannot be read is a 503 too, never a second handling', async () => {
    reset();
    summaryRun = never;
    await start(summary(74));
    summaryRun = null;
    await advance(1);
    redisFails = command => command === 'get';
    assert(await deliver(summary(74)) === '[503]' && handled() === 1, show(handlerCalls));
    assert(show(captured) === show(['telegram-update-claim']), `reports ${show(captured)}`);
  });

  await check('case 2: a claim that is gone by the time it is read (its process died, or gave it back) is a 503, never a 200 for a message nobody handled; the next delivery is handled', async () => {
    reset();
    summaryRun = never;
    await start(summary(82));
    kill();
    summaryRun = null;
    redisFails = (command, key) => { if (command === 'get' && key === 'tg:update:82') redisStore.delete(key); return false; };
    assert(await deliver(summary(82)) === '[503]' && handled() === 1, show(handlerCalls));
    assert(!redisStore.has('tg:update:82'), 'the check is empty: the claim was not read');
    redisFails = () => false;
    assert(await deliver(summary(82)) === '[200]' && handled() === 2, `the next delivery: ${show(handlerCalls)}`);
  });

  await check('case 3: the process is killed mid-update: its claim is gone within 30 s, and the delivery after that is handled in full', async () => {
    reset();
    summaryRun = never;
    await start(summary(75));
    await advance(100); // it lived this long, renewing
    kill();
    summaryRun = null;
    const early = await post(summary(75));
    assert(early === 503, `right after the kill: ${early}`);
    await advance(30);
    assert(await post(summary(75)) === 200 && handled() === 2, `after 30 s: ${show(handlerCalls)}`);
    assert(await post(summary(75)) === 200 && handled() === 2, `after the full handling: ${show(handlerCalls)}`);
  });

  await check('case 3: a voice note whose process was killed is handled by the later delivery, though the lock of its file is still held; the same file in another update is still a duplicate while it runs', async () => {
    reset();
    const voice = (updateId: number) => ({ update_id: updateId, message: { message_id: 7, from: { id: KNOWN }, chat: { id: KNOWN, type: 'private' }, voice: { file_id: 'f', file_unique_id: 'file-1', duration: 3 } } });
    voiceRun = never;
    await start(voice(76));
    voiceRun = null; // only the first run hangs
    assert(await deliver(voice(77)) === '[200]' && handled() === 1, `another update with the file: ${show(handlerCalls)}`);
    kill();
    await advance(31);
    assert(alive('voice:lock:file-1'), 'the check is empty: the file\'s lock is gone');
    assert(await deliver(voice(76)) === '[200]' && handled() === 2, `the later delivery: ${show(handlerCalls)}`);
    assert(!alive('voice:lock:file-1'), 'the lock of the file was not released');
  });

  await check('case 3: every lock a handler takes by message (a question, typed text, a guest query) is taken again by the same update and by no other', async () => {
    reset();
    const { acquireVoiceLock } = await import('../src/utils/redis-lock');
    const taken: boolean[][] = [];
    const takeAll = async () => { taken.push([await acquireVoiceLock('ask:1:5'), await acquireVoiceLock('typed:1:5'), await acquireVoiceLock('ask:guest', 3600)]); };
    summaryRun = async () => { await takeAll(); await never(); };
    await start(summary(78));
    await advance(1);
    kill();
    await advance(31);
    summaryRun = takeAll;
    await deliver(summary(79)); // another update
    await deliver(summary(78));
    await takeAll(); // no update: WhatsApp, a check of ours
    assert(show(taken) === show([[true, true, true], [false, false, false], [true, true, true], [false, false, false]]), show(taken));
  });

  await check('a done mark that cannot be written is logged and reported, and the update is answered 200', async () => {
    reset();
    redisFails = (command, _key, value) => command === 'set' && value === 'done';
    assert(await deliver(summary(80)) === '[200]' && handled() === 1, show(handlerCalls));
    assert(claimLines(80).length === 1 && show(captured) === show(['telegram-update-claim']), `lines ${show(logs)}, reports ${show(captured)}`);
    assert(timers.length === 0, 'a renewal still runs');
  });

  await check('an update whose handling throws gives its claim back, so the delivery Telegram makes after the 500 is handled', async () => {
    reset();
    summaryRun = async () => { throw new Error('smoke: the handler failed'); };
    let thrown = '';
    assert(timers.length === 0, 'timers of an earlier check');
    try { await deliver(summary(81)); } catch (e) { thrown = (e as Error).message; }
    assert(thrown === 'smoke: the handler failed', `the failure did not reach the route: ${thrown || 'nothing thrown'}`);
    assert(!alive('tg:update:81') && timers.length === 0, `the claim was not given back: ${show([...redisStore])}, ${timers.length} renewals`);
    assert(await post(summary(81)) === 500, 'the route did not answer a failure 500');
    summaryRun = null;
    assert(await deliver(summary(81)) === '[200]' && handled() === 3, `the next delivery: ${show(handlerCalls)}`);
  });

  await check('a failed update whose claim cannot be given back: the route still sees the handler\'s own error, one line and one report say so, and after 30 s the update is handled', async () => {
    reset();
    summaryRun = async () => { throw new Error('smoke: the handler failed'); };
    redisFails = command => command === 'del';
    assert(await post(summary(83)) === 500, 'the route did not answer a failure 500');
    assert(show(captured) === show(['telegram-update-claim', 'webhook']) && capturedMessages[1] === 'smoke: the handler failed', `reports ${show(captured)}: ${show(capturedMessages)}`);
    assert(claimLines(83).length === 1 && claimLines(83)[0].includes('could not give its claim back'), `lines ${show(logs)}`);
    assert(timers.length === 0, 'a renewal still runs');
    redisFails = () => false;
    summaryRun = null;
    assert(await post(summary(83)) === 503 && handled() === 1, `before its claim ran out: ${show(handlerCalls)}`);
    await advance(30);
    assert(await post(summary(83)) === 200 && handled() === 2, `after 30 s: ${show(handlerCalls)}`);
  });

  await check('a payment and its pre-checkout question are never claimed: a repeated delivery reaches the handler, which credits a charge once', async () => {
    reset();
    const paid = { update_id: 91, message: { message_id: 6, from: { id: KNOWN }, chat: { id: KNOWN }, successful_payment: { telegram_payment_charge_id: 'ch' } } };
    await deliver(paid);
    await deliver(paid);
    await deliver({ update_id: 92, pre_checkout_query: { id: 'q', from: { id: KNOWN } } });
    assert(show(handlerCalls) === show(['handleSuccessfulPayment', 'handleSuccessfulPayment', 'handlePreCheckoutQuery']) && redisStore.size === 0, `${show(handlerCalls)}, claims ${show([...redisStore.keys()])}`);
  });

  await check('with Redis down the update is handled, and a line says it could not be claimed', async () => {
    reset();
    redisFails = command => command !== 'get'; // the handlers' own reads are not this check's
    assert(await deliver(summary(95)) === '[200]' && handled() === 1, `${show(handlerCalls)}`);
    assert(logs.filter(l => l.includes('update 95')).length === 1 && logs.some(l => l.includes('could not be claimed')), show(logs));
    assert(show(captured) === show(['telegram-update-claim']) && timers.length === 0, `reports ${show(captured)}, ${timers.length} renewals`);
  });

  // ---- WhatsApp (handleWhatsAppWebhook), through the real route: the same claim ----

  const { WhatsAppAdapter } = await import('../src/services/messaging/whatsapp-adapter');
  WhatsAppAdapter.prototype.sendMessage = async (_to, text) => { handlerCalls.push('whatsapp.sendMessage'); waTexts.push(text); await waSendRun?.(); return 'wamid.sent'; };
  const DAY_S = 24 * 60 * 60;
  type Row = Record<string, unknown>;
  const secondsAgo = (seconds: number) => String(Math.floor(Date.now() / 1000) - seconds);
  const waBody = (rest: Row, phoneId = 'PN') => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { metadata: { phone_number_id: phoneId }, ...rest } }] }] });
  const waMessage = (id: string, extra: Row = { type: 'text', text: { body: 'menu' } }): Row => ({ id: `wamid.${id}`, from: WA_USER, timestamp: secondsAgo(5), ...extra });
  const waAnswer = (body: unknown) => answerOf(body, { 'x-hub-signature-256': `sha256=${createHmac('sha256', 'wa-secret').update(JSON.stringify(body)).digest('hex')}` });
  const waPost = async (message: Row, rest: Row = {}) => (await waAnswer(waBody({ ...rest, messages: [message] }))).status;
  const waClaim = (id: string) => `wa:dedup:${createHash('sha256').update(`wamid.${id}`).digest('hex')}`;
  const waLines = (id: string) => logs.filter(l => l.includes(`WhatsApp message #${createHash('sha256').update(`wamid.${id}`).digest('hex').slice(0, 8)} `));
  const WA_KINDS: Array<[string, Row]> = [
    ['text', { type: 'text', text: { body: 'menu' } }],
    ['voice', { type: 'audio', audio: { id: 'media-1' } }],
    ['Google connect', { type: 'text', text: { body: 'connect gc_x' } }],
  ];
  const startWa = async (message: Row) => {
    const before = handled();
    const answer = waPost(message);
    for (let i = 0; i < 200 && handled() === before; i++) await new Promise(r => setTimeout(r, 1));
    assert(handled() === before + 1, 'the delivery never reached its handler');
    return answer;
  };

  for (const [kind, content] of WA_KINDS) {
    await check(`WhatsApp, ${kind}: a message whose account lookup fails is answered 500 and its claim given back, so Meta's next delivery is handled, once`, async () => {
      reset();
      const message = waMessage('fail', content);
      waLookupFails = () => true;
      assert(await waPost(message) === 500 && handled() === 0, `the failure: ${show(handlerCalls)}`);
      assert(!alive(waClaim('fail')) && timers.length === 0, `the claim was not given back: ${show([...redisStore])}`);
      waLookupFails = () => false;
      assert(await waPost(message) === 200 && handled() === 1, `the next delivery: ${show(handlerCalls)}`);
      assert(await waPost(message) === 200 && handled() === 1, `the one after: ${show(handlerCalls)}`);
      assert(waLines('fail').filter(l => l.includes('skipped')).length === 1, show(logs));
    });
  }

  await check('WhatsApp: while a message is handled, however long, Meta gets 503 and asks again; once it ended, 200', async () => {
    reset();
    let finish = () => {};
    waSendRun = () => new Promise<void>(resolve => { finish = resolve; });
    const first = startWa(waMessage('slow'));
    await new Promise(r => setTimeout(r, 50));
    waSendRun = null;
    for (const seconds of [0, 45, 400]) {
      await advance(seconds);
      const answer = await waAnswer(waBody({ messages: [waMessage('slow')] }));
      assert(answer.status === 503 && answer.headers.get('Retry-After') === '5' && handled() === 1, `after ${seconds} s more: ${answer.status}, ${show(handlerCalls)}`);
    }
    finish();
    assert(await (await first) === 200 && await waPost(waMessage('slow')) === 200 && handled() === 1, `after the end: ${show(handlerCalls)}`);
  });

  await check('WhatsApp: a message handled to the end is dropped for 7 days, as long as Meta asks again, not for 5 minutes', async () => {
    reset();
    assert(await waPost(waMessage('done')) === 200 && handled() === 1, show(handlerCalls));
    clock += 7 * DAY_S - 1;
    assert(await waPost(waMessage('done')) === 200 && handled() === 1, `after 7 days less a second: ${show(handlerCalls)}`);
    clock += 1;
    assert(!alive(waClaim('done')), 'the mark outlived 7 days');
  });

  await check('WhatsApp: the process is killed mid-voice-note: 503 until its claim is gone, then the delivery is handled in full, the lock of its file taken over', async () => {
    reset();
    const note = waMessage('killed', { type: 'audio', audio: { id: 'media-2' } });
    waSendRun = never;
    void startWa(note);
    await new Promise(r => setTimeout(r, 50));
    await advance(15);
    kill();
    waSendRun = null;
    assert(handled() === 1 && await waPost(note) === 503, `right after the kill: ${show(handlerCalls)}`);
    await advance(30);
    assert(alive('voice:lock:media-2'), 'the check is empty: the lock of the file is gone');
    assert(await waPost(note) === 200 && handled() === 2, `after 30 s: ${show(handlerCalls)}`);
    assert(!alive('voice:lock:media-2'), 'the lock of the file was not released');
  });

  await check('WhatsApp: the claim is keyed by the whole hash of the message id, and no key, value or line holds the id or the sender', async () => {
    reset();
    await waPost(waMessage('secret', { type: 'audio', audio: { id: 'media-3' } }));
    await waPost(waMessage('secret', { type: 'audio', audio: { id: 'media-3' } }));
    waLookupFails = () => true;
    await waPost(waMessage('secret2'));
    assert(redisSets.some(s => s.key === waClaim('secret') && s.nx && s.ex === 30) && alive(waClaim('secret')), show(redisSets));
    const all = show([redisSets, [...redisStore], logs, capturedMessages]);
    assert(!all.includes('wamid.') && !all.includes(WA_USER), all);
  });

  await check('WhatsApp: a payload with statuses and a message that fails twice: the statuses act once, and undo nothing that came in between', async () => {
    reset();
    const undelivered = await import('../src/services/messaging/whatsapp-undelivered');
    const at = Date.now();
    await undelivered.noteWhatsAppSummarySent(21, 'wamid.early', at - 3_600_000);
    const statuses = [
      { id: 'wamid.early', status: 'delivered', recipient_id: WA_USER, timestamp: secondsAgo(1800) },
      { id: 'wamid.refused', status: 'failed', recipient_id: WA_USER, timestamp: secondsAgo(1800), errors: [{ code: 131026, title: 'Message undeliverable' }] },
      { id: 'wamid.country', status: 'failed', recipient_id: WA_USER, timestamp: secondsAgo(1800), errors: [{ code: 130497, title: 'Restricted country' }] },
    ];
    const failedReports = () => captured.filter(c => c === 'whatsapp-status-failed').length;
    const broken = waMessage('with-statuses', { from: WA_BROKEN, type: 'text', text: { body: 'menu' } });
    waLookupFails = id => id === WA_BROKEN;
    assert(await waPost(broken, { statuses }) === 500, 'the first delivery');
    const left = () => Object.keys(Object.fromEntries(hashes.get('wa:undelivered:21') ?? []));
    assert(left().length === 0 && show(flagged) === '[21]' && failedReports() === 2 && alive('wa:country-blocked:21'), `the check is empty: ${show({ left: left(), flagged, captured })}`);
    // In between: a newer summary, the person writes (which lifts the flag), and the country's mark ends
    await undelivered.noteWhatsAppSummarySent(21, 'wamid.newer', at);
    redisStore.delete('wa:country-blocked:21');
    await advance(11 * 60);
    for (let i = 0; i < 2; i++) assert(await waPost(broken, { statuses }) === 500, 'a later delivery');
    assert(left().length === 1, `the newer summary: ${show(left())}`);
    assert(show(flagged) === '[21]' && failedReports() === 2 && !alive('wa:country-blocked:21'), `acted again: ${show({ flagged, captured })}`);
    waLookupFails = () => false;
    assert(await waPost(broken, { statuses }) === 200 && handled() === 1, `the message at last: ${show(handlerCalls)}`);
  });

  await check('WhatsApp: a message that still fails a day after it was sent is given up: 200, one line and one report, and other messages are handled; before that it is a 500 each time', async () => {
    reset();
    waLookupFails = () => true;
    assert(await waPost(waMessage('stuck', { type: 'text', text: { body: 'menu' }, timestamp: secondsAgo(DAY_S - 60) })) === 500, 'a minute before its day ended');
    captured = [];
    logs = [];
    assert(await waPost(waMessage('stuck', { type: 'text', text: { body: 'menu' }, timestamp: secondsAgo(DAY_S + 1) })) === 200, 'after a day');
    assert(waLines('stuck').length === 1 && waLines('stuck')[0].includes('given up') && show(captured) === show(['whatsapp-message-given-up']), `lines ${show(logs)}, reports ${show(captured)}`);
    waLookupFails = () => false;
    assert(await waPost(waMessage('other')) === 200 && handled() === 1, show(handlerCalls));
    assert(await waPost(waMessage('late', { type: 'text', text: { body: 'menu' }, timestamp: secondsAgo(3 * DAY_S) })) === 200 && handled() === 2, `an old message that can be handled is: ${show(handlerCalls)}`);
  });

  await check('WhatsApp: what is answered 200 on purpose still is, and is asked for once: no words, another number, a suspended person, a blocked phone, no message', async () => {
    reset();
    waLookupFails = () => true; // a message with no words has nothing to redo
    assert(await waPost(waMessage('sticker', { type: 'sticker', sticker: {} })) === 200 && show(captured) === show(['whatsapp-wordless-message']), show(captured));
    waLookupFails = () => false;
    assert(await waPost({ ...waMessage('suspended'), from: WA_SUSPENDED }) === 200, 'suspended');
    assert((await waAnswer(waBody({ messages: [waMessage('elsewhere')] }, 'OTHER'))).status === 200 && !alive(waClaim('elsewhere')), 'another number');
    assert((await waAnswer(waBody({ statuses: [{ id: 'wamid.s', status: 'sent', recipient_id: WA_USER, timestamp: secondsAgo(1) }] }))).status === 200, 'a status alone');
    const contacts = [{ wa_id: WA_BLOCKED_PHONE }];
    for (let i = 0; i < 2; i++) assert(await waPost(waMessage('blocked'), { contacts }) === 200, 'a blocked phone');
    assert(logs.filter(l => l.includes('from a blocked phone')).length === 1 && waLines('blocked').length === 1, `the blocked phone: ${show(logs)}`);
    assert(handled() === 0, show(handlerCalls));
    assert(await waPost(waMessage('sticker', { type: 'sticker', sticker: {} })) === 200 && waLines('sticker').length === 1, show(logs));
  });

  await check('WhatsApp: a voice note from a suspended person or a blocked phone is dropped as their words are: 200, nothing read or answered, no window opened, one line; anyone else\'s is answered', async () => {
    const note = { type: 'audio', audio: { id: 'media-9' } };
    reset();
    assert(await waPost({ ...waMessage('suspended-voice', note), from: WA_SUSPENDED }) === 200, 'suspended');
    assert(handled() === 0 && waTexts.length === 0, `suspended: ${show([handlerCalls, waTexts])}`);
    assert(![...redisStore.keys()].some(k => k.startsWith('wa:window:')), `suspended: ${show([...redisStore.keys()])}`);
    assert(logs.filter(l => l === '[Moderation] Dropped WhatsApp message from suspended user 22').length === 1, `suspended: ${show(logs)}`);
    reset();
    assert(await waPost(waMessage('blocked-voice', note), { contacts: [{ wa_id: WA_BLOCKED_PHONE }] }) === 200, 'blocked');
    assert(handled() === 0 && waTexts.length === 0 && logs.filter(l => l.includes('from a blocked phone')).length === 1, `blocked: ${show([handlerCalls, logs])}`);
    reset();
    assert(await waPost(waMessage('voice', note)) === 200 && handled() === 1, `anyone else: ${show(handlerCalls)}`);
  });

  await check('WhatsApp: a message with no id is handled, each time it comes: there is nothing to claim it by', async () => {
    reset();
    const nameless = { ...waMessage('x'), id: undefined };
    assert(await waPost(nameless) === 200 && show(handlerCalls) === show(['whatsapp.sendMessage']), show(handlerCalls));
    assert(await waPost(nameless) === 200 && handled() === 2 && ![...redisStore.keys()].some(k => k.startsWith('wa:dedup:')), `again: ${show([handlerCalls, ...redisStore.keys()])}`);
  });

  await check('WhatsApp: a failing message that says no time is a 500, so it is asked for again: its age is unknown, not a day', async () => {
    reset();
    waLookupFails = () => true;
    for (const timestamp of [undefined, 'soon']) {
      assert(await waPost({ ...waMessage('timeless'), timestamp }) === 500, `timestamp ${show(timestamp)}`);
      assert(!captured.includes('whatsapp-message-given-up') && !alive(waClaim('timeless')), show(captured));
    }
  });

  const SORRY = 'Something went wrong. Please try again.';
  await check('WhatsApp: a command that fails after the account was read, at once or after the answer to Meta: 200, no second run, one report with the user id, and the person is told', async () => {
    const failsOnce = () => { waSendRun = async () => { waSendRun = null; throw new Error('smoke: the send failed'); }; };
    const cases: Array<[string, Row, () => void]> = [
      ['the menu', { type: 'interactive', interactive: { button_reply: { id: 'other' } } }, failsOnce],
      ['a summary', { type: 'text', text: { body: 'summary' } }, () => { summaryRun = async () => { throw new Error('smoke: the summary failed'); }; }],
    ];
    for (const [what, content, fail] of cases) {
      reset();
      fail();
      assert(await waPost(waMessage('failing', content)) === 200, `${what}: not 200`);
      for (let i = 0; i < 200 && waTexts.at(-1) !== SORRY; i++) await new Promise(r => setTimeout(r, 1));
      assert(waTexts.filter(w => w === SORRY).length === 1 && waTexts.at(-1) === SORRY, `${what}: the person was sent ${show(waTexts)}`);
      assert(show(captured) === show(['whatsapp-command']) && show(capturedExtra) === show([{ user_id: 21, command: capturedExtra[0]?.command }]), `${what}: reports ${show([captured, capturedExtra])}`);
      const before = handled();
      assert(await waPost(waMessage('failing', content)) === 200 && handled() === before, `${what}: handled again`);
    }
  });

  await check('WhatsApp: when the person cannot be told of the failure either, that is reported too, and Meta still gets 200', async () => {
    reset();
    waSendRun = async () => { throw new Error('smoke: the send failed'); };
    assert(await waPost(waMessage('mute', { type: 'text', text: { body: 'menu' } })) === 200, 'not 200');
    assert(show(captured) === show(['whatsapp-command', 'wa-command-error-send']) && show(waTexts.slice(1)) === show([SORRY]), show([captured, waTexts]));
  });

  await check('WhatsApp: the process is killed after a new person\'s account was made: the next delivery still welcomes them and starts the onboarding, and only that message does', async () => {
    const first = waMessage('hello', { from: WA_NEW, type: 'text', text: { body: 'hello' } });
    const welcomes = () => waTexts.filter(w => w.includes('/privacy')).length;
    const languages = () => waTexts.filter(w => w.includes('Choose your language')).length;
    // Killed while the welcome is sent, and while the onboarding's question is
    for (const sendsBefore of [0, 1]) {
      reset();
      let sends = 0;
      waSendRun = () => (sends++ === sendsBefore ? never() : Promise.resolve());
      void waPost(first);
      for (let i = 0; i < 500 && waTexts.length <= sendsBefore; i++) await new Promise(r => setTimeout(r, 1));
      assert(waTexts.length === sendsBefore + 1 && WA_USERS[WA_NEW], `the check is empty: ${show(waTexts)}`);
      assert(newPersonNoted, 'the account was made before the message was written down as a new person\'s: a kill in between loses the welcome');
      await advance(1);
      kill();
      await advance(31);
      waSendRun = null;
      waTexts = [];
      assert(await waPost(first) === 200 && welcomes() === 1 && languages() === 1, `killed at send ${sendsBefore + 1}, then: ${show(waTexts)}`);
      assert(handlerCalls.filter(c => c === 'getOrCreateUserByWhatsApp').length === 1, show(handlerCalls));
      waTexts = [];
      assert(await waPost(waMessage('next', { from: WA_NEW, type: 'text', text: { body: 'menu' } })) === 200 && welcomes() === 0, `their next message: ${show(waTexts)}`);
      assert(![...redisStore.keys()].some(k => k.startsWith('wa:new:')), `left behind: ${show([...redisStore.keys()])}`);
    }
  });

  await check('WhatsApp: a new person is welcomed with Redis failing at the mark, and one line says it could not be kept', async () => {
    reset();
    redisFails = (_command, key) => key.startsWith('wa:new:');
    assert(await waPost(waMessage('hello2', { from: WA_NEW, type: 'text', text: { body: 'hello' } })) === 200, 'not 200');
    assert(waTexts.some(w => w.includes('/privacy')) && waTexts.some(w => w.includes('Choose your language')), show(waTexts));
    assert(show(captured) === show(['wa-new-person', 'wa-new-person']), show(captured));
    waTexts = [];
    captured = [];
    assert(await waPost(waMessage('known')) === 200 && waTexts.length === 1 && show(captured) === show(['wa-new-person']), `someone known: ${show([waTexts, captured])}`);
  });

  await check('WhatsApp: with Redis down a message is handled and answered, and a line says it could not be claimed', async () => {
    reset();
    redisFails = () => true;
    assert(await waPost(waMessage('no-redis')) === 200 && show(handlerCalls) === show(['whatsapp.sendMessage']), show(handlerCalls));
    assert(waLines('no-redis').length === 1 && waLines('no-redis')[0].includes('could not be claimed') && captured.includes('whatsapp-message-claim') && timers.length === 0, `lines ${show(logs)}, reports ${show(captured)}`);
    const failedStatus = { id: 'wamid.x', status: 'failed', recipient_id: WA_USER, timestamp: secondsAgo(1), errors: [{ code: 131026, title: 'Message undeliverable' }] };
    assert((await waAnswer(waBody({ statuses: [failedStatus] }))).status === 200 && show(flagged) === '[21]', `a refusal: ${show(flagged)}`);
  });

  console.log = realLog;
  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(err => {
  console.log = realLog;
  console.error('smoke crashed:', err);
  process.exit(1);
});
