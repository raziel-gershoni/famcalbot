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
//     welcomed by the next delivery, and a command that fails after the account was read is reported and answered;
//   - a voice note goes the way of a text (spec docs/superpowers/specs/2026-12-24-block-suspends-design.md §2.6): a new
//     person is registered and welcomed, an account found only by the contact's BSUID or phone number is served; and a
//     message with no phone number in it is checked by the number of the account it found;
//   - the WhatsApp id an account lacks (the BSUID or the number) is saved, before a suspended or blocked person's message is
//     dropped too, so a later message that carries only that id is known; a save that fails changes nothing else;
//   - a note or a text said to correct a card (a reply to it, or after a tap on a fix button) that cannot be read is
//     answered and reported, and is never handled as a new message;
//   - only the message that made the account is welcomed; and a payment of a suspended or blocked person reaches its handler,
//     told to be quiet, while their pre-checkout question is dropped.
// Faked: the guest handler, the bot, the user lookup, Prisma, Redis and the interval timers (one clock the checks move),
// the moderation lists, analytics and error capture. The webhook handler, its locks (src/utils/redis-lock.ts) and the
// route are the real ones. No network, no database.
//
//   npx tsx scripts/smoke-ask-in-chat-webhook.ts

import fs from 'node:fs';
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

type Row = Record<string, unknown>;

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
/** What the bot said in a chat, and a note said to correct a card: whether its download fails, its card is there, the answer goes out. */
let botTexts: string[] = [];
let downloadFails = false;
let cardThere = true;
let botSendFails = false;
let corrections: unknown[] = [];
let calendarsFail = false;

/** WhatsApp's people, by the id Meta names them with (no phone number here), and what a lookup or a send does while a check sets it. */
const WA_USER = 'XX.known';
const WA_SUSPENDED = 'XX.suspended';
const WA_BROKEN = 'XX.broken';
const WA_NEW = 'XX.new';
/** The number (made up, no digits) the contact card of a blocked person's message names. */
const WA_BLOCKED_PHONE = 'blocked';
/** An account known by its number alone, one whose message comes from a number it doesn't have, and one with a blocked number. */
const WA_PHONE = '+972500000031';
const WA_OTHER_PHONE = '+972500000032';
const WA_MOVED = 'XX.moved';
const WA_BLOCKED = 'XX.blocked';
const waUsers = (): Record<string, UserConfig> => ({
  [WA_PHONE]: makeUser(25, 0, { telegramId: null, whatsappPhone: WA_PHONE, voiceInputEnabled: false }),
  [WA_MOVED]: makeUser(26, 0, { telegramId: null, whatsappBsuid: WA_MOVED, whatsappPhone: '+972500000033', voiceInputEnabled: false }),
  [WA_BLOCKED]: makeUser(27, 0, { telegramId: null, whatsappBsuid: WA_BLOCKED, whatsappPhone: `+${WA_BLOCKED_PHONE}`, voiceInputEnabled: false }),
  [WA_USER]: makeUser(21, 0, { telegramId: null, whatsappBsuid: WA_USER, voiceInputEnabled: false }),
  [WA_BROKEN]: makeUser(23, 0, { telegramId: null, whatsappBsuid: WA_BROKEN }),
  [WA_SUSPENDED]: makeUser(22, 0, { telegramId: null, whatsappBsuid: WA_SUSPENDED, voiceInputEnabled: false, suspendedAt: new Date('2026-01-01T00:00:00Z') }),
});
let WA_USERS = waUsers();
const waUserBy = (column: 'whatsappPhone' | 'whatsappBsuid', id: string) => Object.values(WA_USERS).find(u => u[column] === id) ?? null;
let waLookupFails = (_id: string): boolean => false;
let waSendRun: (() => Promise<void>) | null = null;
/** The words of every WhatsApp send that was asked for. */
let waTexts: string[] = [];
/** Whether the message was already written down as a new person's when their account was made. */
let newPersonNoted = false;
let flagged: number[] = [];
/** The accounts looked up by a WhatsApp id, the numbers the blocklist was asked about, and the ids saved on accounts. */
let waLookups: string[] = [];
let blockAsks: unknown[] = [];
let savedIds: Array<[number, string]> = [];
/** Another account has the id a save is asked for (Prisma's P2002). */
let idTaken = false;
/** Another message made the sender's account a moment before this one did. */
let madeByAnother = false;
/** What the payment handler was told of each payment. */
let paymentCalls: unknown[][] = [];
function saveId(id: number, column: 'whatsappPhone' | 'whatsappBsuid', value: string) {
  if (idTaken) throw Object.assign(new Error(`Unique constraint failed on ${column}: ${value}`), { code: 'P2002' });
  savedIds.push([id, value]);
  Object.assign(Object.values(WA_USERS).find(u => u.id === id)!, { [column]: value });
}

function reset() {
  hashes.clear();
  waLookupFails = () => false;
  waSendRun = null;
  waTexts = [];
  WA_USERS = waUsers();
  flagged = [];
  waLookups = [];
  blockAsks = [];
  savedIds = [];
  idTaken = false;
  madeByAnother = false;
  paymentCalls = [];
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
  botTexts = [];
  downloadFails = false;
  cardThere = true;
  botSendFails = false;
  corrections = [];
  calendarsFail = false;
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
    getBot: () => ({
      sendMessage: async ({ text }: { text: string }) => {
        handlerCalls.push('bot.sendMessage');
        botTexts.push(text);
        if (botSendFails) throw new Error('smoke: Telegram did not answer');
      },
    }),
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
    getUserByWhatsAppPhone: async (phone: string) => {
      waLookups.push(phone);
      if (waLookupFails(phone)) throw new Error('smoke: the account could not be read');
      return waUserBy('whatsappPhone', phone);
    },
    getUserByWhatsAppId: async (id: string) => {
      waLookups.push(id);
      if (waLookupFails(id)) throw new Error('smoke: the account could not be read');
      return waUserBy('whatsappPhone', id) ?? waUserBy('whatsappBsuid', id);
    },
    getUserByWhatsAppBsuid: async (bsuid: string) => { waLookups.push(bsuid); return waUserBy('whatsappBsuid', bsuid); },
    updateWhatsAppBsuid: async (id: number, bsuid: string) => saveId(id, 'whatsappBsuid', bsuid),
    updateWhatsAppPhone: async (id: number, phone: string) => saveId(id, 'whatsappPhone', phone),
    getOrCreateUserByWhatsApp: async (id: string) => {
      handlerCalls.push('getOrCreateUserByWhatsApp');
      newPersonNoted = [...redisStore.keys()].some(k => k.startsWith('wa:new:'));
      WA_USERS[id] = makeUser(24, 0, { telegramId: null, whatsappBsuid: id, name: 'New', voiceInputEnabled: false });
      return { user: WA_USERS[id], created: !madeByAnother };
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
  stub('services/voice/event-resolution.ts', {
    downloadVoiceFile: async () => { if (downloadFails) throw new TypeError('fetch failed'); return Buffer.from('audio'); },
  });
  stub('services/voice/correction-handler.ts', { handleEventCorrection: async (...args: unknown[]) => { corrections.push(args[4]); } });
  stub('services/voice/confirmations.ts', {
    getPendingEvent: async () => (cardThere ? { event: { title: 'Dentist', startTime: new Date('2026-12-29T08:00:00Z'), endTime: new Date('2026-12-29T09:00:00Z') }, user: USERS[KNOWN], transcription: 'x', inputModality: 'voice' } : null),
    showCorrectedCard: async () => { handlerCalls.push('showCorrectedCard'); return 'shown'; },
  });
  stub('lib/timezone.ts', { resolveUserTimezone: async () => 'Asia/Jerusalem' });
  stub('services/calendar-provider/index.ts', { getCalendarAssignmentsForUser: async () => { if (calendarsFail) throw new Error('smoke: the calendars could not be read'); return []; } });
  stub('services/voice/speech-presence.ts', { NO_SPEECH: 'no_speech' });
  stub('services/payment-handler.ts', { handlePreCheckoutQuery: record('handlePreCheckoutQuery'), handleSuccessfulPayment: async (...args: unknown[]) => { handlerCalls.push('handleSuccessfulPayment'); paymentCalls.push(args); } });
  stub('lib/user-moderation.ts', {
    isIdentifierBlocked: async (args: { telegramId?: number; whatsappPhone?: string }) => {
      blockAsks.push(args.whatsappPhone ?? args.telegramId);
      return args.telegramId === BLOCKED || args.whatsappPhone === `+${WA_BLOCKED_PHONE}`;
    },
    isUserSuspended: (user: { suspendedAt?: Date | null }) => Boolean(user.suspendedAt),
  });

  const { handleTelegramWebhook } = await import('../src/services/webhook-handlers');
  const { REDIS_KEYS } = await import('../src/config/redis-keys');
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

  // ---- A message said or typed to correct a card (2026-12-28: a cut download left the first in silence, the second a new event) ----

  const en = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../messages/en.json'), 'utf8')).bot.voice as Record<string, string>;
  const note = { voice: { file_id: 'f', file_unique_id: 'file-9', duration: 2 } };
  const toCard = (updateId: number, content: Record<string, unknown>) => ({ update_id: updateId, message: { message_id: 9, from: { id: KNOWN }, chat: { id: KNOWN, type: 'private' }, ...content } });
  const quickKey = REDIS_KEYS.quickCorrection(KNOWN);
  const replyKey = REDIS_KEYS.pendingReply(KNOWN, 8);

  await check('a voice reply to a card whose download fails: the person is told, once, and it is reported; the reply is not handled as a new note', async () => {
    reset();
    redisStore.set(replyKey, { value: 'p1', expires: Infinity });
    downloadFails = true;
    assert(await deliver(toCard(90, { ...note, reply_to_message: { message_id: 8 } })) === '[200]', 'not answered 200');
    assert(show(botTexts) === show([en.correctionFailed]), `told ${show(botTexts)}`);
    assert(show(captured) === show(['event-correction']), `reported ${show(captured)}`);
    assert(corrections.length === 0 && !handlerCalls.includes('handleVoiceMessage'), show({ corrections, handlerCalls }));
  });

  await check('a voice reply to a card that comes down is the correction it is: nothing is said or reported here', async () => {
    reset();
    redisStore.set(replyKey, { value: 'p1', expires: Infinity });
    assert(await deliver(toCard(91, { ...note, reply_to_message: { message_id: 8 } })) === '[200]', 'not answered 200');
    assert(corrections.length === 1 && Buffer.isBuffer((corrections[0] as { audioBuffer: unknown }).audioBuffer), show(corrections));
    assert(botTexts.length === 0 && captured.length === 0, show({ botTexts, captured }));
  });

  await check('after a tap on a fix button, a note or a text that cannot be read is told to try again, and is never handled as a new message', async () => {
    for (const [i, content] of ([note, { text: 'at five' }] as Record<string, unknown>[]).entries()) {
      reset();
      redisStore.set(quickKey, { value: { pendingId: 'p1', field: 'time', messageId: 8 }, expires: Infinity });
      if (i === 0) downloadFails = true;
      else calendarsFail = true;
      assert(await deliver(toCard(92 + i, content)) === '[200]', 'not answered 200');
      assert(show(botTexts) === show([en.fixFailed]), `${show(content)}: told ${show(botTexts)}`);
      assert(show(captured) === show(['quick-correction']), `${show(content)}: reported ${show(captured)}`);
      assert(show(handlerCalls) === show(['bot.sendMessage']), `${show(content)}: handled as ${show(handlerCalls)}`);
      assert(!alive(quickKey), 'the tap still waits for a correction');
    }
  });

  await check('after a tap on a fix button whose card is gone, a note is a new note, as before', async () => {
    reset();
    redisStore.set(quickKey, { value: { pendingId: 'p1', field: 'time', messageId: 8 }, expires: Infinity });
    cardThere = false;
    assert(await deliver(toCard(94, note)) === '[200]', 'not answered 200');
    assert(handlerCalls.includes('handleVoiceMessage') && botTexts.length === 0 && captured.length === 0, show({ handlerCalls, botTexts, captured }));
  });

  await check('when the person cannot be told either, that is reported on its own and the update is still answered 200', async () => {
    reset();
    redisStore.set(quickKey, { value: { pendingId: 'p1', field: 'time', messageId: 8 }, expires: Infinity });
    downloadFails = true;
    botSendFails = true;
    assert(await deliver(toCard(95, note)) === '[200]', 'not answered 200');
    assert(show(captured) === show(['quick-correction', 'card-fix-failed-send']), `reported ${show(captured)}`);
    assert(botTexts.length === 1 && !handlerCalls.includes('handleVoiceMessage'), show({ botTexts, handlerCalls }));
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

  await check('a payment of a suspended or a blocked person reaches its handler, told to be quiet; anyone else\'s is not quiet; a pre-checkout question of theirs, and everything else, is still dropped', async () => {
    const charge = { telegram_payment_charge_id: 'ch' };
    const said: Row = {};
    for (const id of [KNOWN, SUSPENDED, BLOCKED]) {
      reset();
      assert(await deliver({ update_id: 93, message: { message_id: 6, from: { id }, chat: { id }, successful_payment: charge } }) === '[200]', `${id}: not 200`);
      assert(paymentCalls.length === 1 && show(paymentCalls[0].slice(0, 3)) === show([id, id, charge]), `${id}: ${show(paymentCalls)}`);
      said[id] = Boolean((paymentCalls[0][3] as { quiet?: boolean } | undefined)?.quiet);
    }
    assert(show(said) === show({ [KNOWN]: false, [SUSPENDED]: true, [BLOCKED]: true }), `quiet: ${show(said)}`);
    for (const id of [SUSPENDED, BLOCKED]) {
      reset();
      assert(await deliver({ update_id: 94, pre_checkout_query: { id: 'q', from: { id } } }) === '[200]', `${id}: not 200`);
      assert(await deliver({ ...summary(95), message: { ...summary(95).message, from: { id } } }) === '[200]' && handled() === 0, `${id}: ${show(handlerCalls)}`);
      assert(logs.filter(l => l.startsWith('[Moderation] Dropped Telegram update')).length === 2, `${id}: ${show(logs)}`);
    }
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

  const VOICE_NOTE = { type: 'audio', audio: { id: 'media-10' } };
  const voiceLocks = () => redisSets.filter(s => s.key.startsWith('voice:lock:')).length;
  const windows = () => [...redisStore.keys()].filter(k => k.startsWith('wa:window:'));

  await check('WhatsApp: a new person whose first message is a voice note gets one account, the welcome and the language question, and the note is not read; with no media in it too', async () => {
    for (const audio of [{ id: 'media-10' }, {}]) {
      reset();
      const note = { ...waMessage('first-voice'), from: WA_NEW, type: 'audio', text: undefined, audio };
      for (let i = 0; i < 2; i++) assert(await waPost(note) === 200, 'not 200');
      assert(handlerCalls.filter(c => c === 'getOrCreateUserByWhatsApp').length === 1 && newPersonNoted, `accounts: ${show(handlerCalls)}`);
      assert(waTexts.length === 2 && waTexts[0].includes('/privacy') && waTexts[1].includes('Choose your language'), `sent ${show(waTexts)}`);
      assert([...redisStore.keys()].some(k => k.startsWith('wa:onboard')) && show(windows()) === show(['wa:window:24']), `kept ${show([...redisStore.keys()])}`);
      assert(voiceLocks() === 0 && captured.length === 0, `read: ${show([redisSets, captured])}`);
    }
  });

  await check('WhatsApp: an account found only by the BSUID in the contact is served: its voice note, its text and its Google connect', async () => {
    const contacts = [{ user_id: WA_MOVED }];
    for (const [kind, content] of WA_KINDS) {
      reset();
      assert(await waPost({ ...waMessage('moved', content), from: WA_OTHER_PHONE }, { contacts }) === 200, `${kind}: not 200`);
      assert(handled() === 1 && !handlerCalls.includes('getOrCreateUserByWhatsApp') && show(windows()) === show(['wa:window:26']), `${kind}: ${show([handlerCalls, windows()])}`);
      assert(voiceLocks() === (kind === 'voice' ? 1 : 0), `${kind}: ${show(redisSets)}`);
    }
  });

  await check('WhatsApp: an account known by its number gets its BSUID saved by a voice note, once, and the note is answered', async () => {
    reset();
    const contacts = [{ wa_id: WA_PHONE.slice(1), user_id: 'XX.fresh' }];
    for (const id of ['save-1', 'save-2']) assert(await waPost({ ...waMessage(id, VOICE_NOTE), from: WA_PHONE.slice(1) }, { contacts }) === 200, 'not 200');
    assert(show(savedIds) === show([[25, 'XX.fresh']]) && handled() === 2, show([savedIds, handlerCalls]));
    assert(show(blockAsks) === show([WA_PHONE, WA_PHONE]), `the number in the message is asked about, and only once: ${show(blockAsks)}`);
  });

  await check('WhatsApp: a message with no phone number whose account has a blocked one is dropped, and so is one of a suspended person found by the contact\'s BSUID: a voice note, a text, a Google connect; one line with the user id, no window, nothing sent', async () => {
    const cases: Array<[string, Row, Row, string]> = [
      ['blocked', { from: WA_BLOCKED }, { contacts: [{ user_id: WA_BLOCKED }] }, '[Moderation] Dropped WhatsApp message from blocked user 27'],
      ['suspended', { from: WA_OTHER_PHONE }, { contacts: [{ user_id: WA_SUSPENDED }] }, '[Moderation] Dropped WhatsApp message from suspended user 22'],
    ];
    const missed: string[] = [];
    for (const [who, from, rest, line] of cases) {
      for (const [kind, content] of WA_KINDS) {
        reset();
        assert(await waPost({ ...waMessage('refused', content), ...from }, rest) === 200, `${who}, ${kind}: not 200`);
        const dropped = logs.filter(l => l === line).length === 1;
        if (!dropped || handled() > 0 || waTexts.length > 0 || windows().length > 0 || voiceLocks() > 0) missed.push(`${who}, ${kind}: line ${dropped}, ${show([handlerCalls, windows()])}`);
      }
    }
    assert(missed.length === 0, missed.join('; '));
  });

  await check('WhatsApp: a message from a BSUID is known by the phone number in its contact too: a voice note, a text, a Google connect and a photo, with no second account; the BSUID it came from is saved, so the next one, with no number in it, is known', async () => {
    const contacts = [{ wa_id: WA_PHONE.slice(1) }];
    for (const [kind, content] of [...WA_KINDS, ['photo', { type: 'image', image: {} }]] as Array<[string, Row]>) {
      reset();
      assert(await waPost({ ...waMessage('by-phone', content), from: 'XX.fresh' }, { contacts }) === 200, `${kind}: not 200`);
      assert(!handlerCalls.includes('getOrCreateUserByWhatsApp') && show(windows()) === show(['wa:window:25']) && handled() === 1, `${kind}: ${show([handlerCalls, windows()])}`);
      if (kind === 'photo') {
        // One line, that photos work on Telegram; its sender's id is not saved for it
        assert(waTexts.length === 1 && /Telegram/.test(waTexts[0]) && savedIds.length === 0, `${kind}: ${show([waTexts, savedIds])}`);
        continue;
      }
      assert(show(savedIds) === show([[25, 'XX.fresh']]), `${kind}: saved ${show(savedIds)}`);
      assert(await waPost({ ...waMessage('by-bsuid', content), from: 'XX.fresh' }) === 200 && handled() === 2 && savedIds.length === 1, `${kind}, the next: ${show([handlerCalls, savedIds])}`);
    }
    reset();
    assert(await waPost({ ...waMessage('same-number', { type: 'image', image: {} }), from: WA_OTHER_PHONE.slice(1) }, { contacts: [{ wa_id: WA_OTHER_PHONE.slice(1) }] }) === 200, 'not 200');
    assert(show(waLookups) === show([WA_OTHER_PHONE]), `a number that is the sender is asked for once: ${show(waLookups)}`);
  });

  await check('WhatsApp: an account known by its BSUID alone gets the phone number its message names saved, once', async () => {
    reset();
    const contacts = [{ wa_id: WA_OTHER_PHONE.slice(1), user_id: WA_USER }];
    for (const id of ['phone-1', 'phone-2']) assert(await waPost({ ...waMessage(id), from: WA_OTHER_PHONE.slice(1) }, { contacts }) === 200, 'not 200');
    assert(show(savedIds) === show([[21, WA_OTHER_PHONE]]) && handled() === 2, show([savedIds, handlerCalls]));
    reset();
    assert(await waPost(waMessage('no-phone')) === 200 && savedIds.length === 0 && handled() === 1, `no number in it: ${show(savedIds)}`);
  });

  await check('WhatsApp: an id another account has is not saved: one line and one report by the kind of the error, neither with the id, and the message is answered', async () => {
    const cases: Array<[string, Row, Row, number, string, string]> = [
      ['BSUID', { from: WA_PHONE }, { contacts: [{ user_id: 'XX.taken' }] }, 25, 'XX.taken', 'wa-bsuid-backfill'],
      ['phone number', { from: WA_USER }, { contacts: [{ wa_id: WA_OTHER_PHONE.slice(1) }] }, 21, WA_OTHER_PHONE.slice(1), 'wa-phone-backfill'],
    ];
    for (const [what, from, rest, id, value, report] of cases) {
      reset();
      idTaken = true;
      assert(await waPost({ ...waMessage('taken'), ...from }, rest) === 200 && handled() === 1, `${what}: ${show(handlerCalls)}`);
      assert(logs.filter(l => l.includes(`the ${what} of user ${id}`) && l.includes('P2002')).length === 1, `${what}: ${show(logs)}`);
      assert(show(captured) === show([report]) && show(capturedExtra) === show([{ user_id: id }]), `${what}: ${show([captured, capturedExtra])}`);
      assert(!show([logs, capturedMessages]).includes(value), `${what}: the id is told: ${show([logs, capturedMessages])}`);
    }
  });

  await check('WhatsApp: a suspended person known by one id has the other saved before the message is dropped, so a later one with only that id is dropped too, with no account made', async () => {
    const suspendedAt = new Date('2026-01-01T00:00:00Z');
    for (const [kind, content] of WA_KINDS) {
      reset();
      WA_USERS[WA_PHONE].suspendedAt = suspendedAt;
      assert(await waPost({ ...waMessage('drop-1', content), from: WA_PHONE }, { contacts: [{ user_id: 'XX.fresh' }] }) === 200, `${kind}: not 200`);
      assert(show(savedIds) === show([[25, 'XX.fresh']]) && handled() === 0, `${kind}: ${show([savedIds, handlerCalls])}`);
      assert(await waPost({ ...waMessage('drop-2', content), from: 'XX.fresh' }) === 200 && handled() === 0, `${kind}, the later one: ${show(handlerCalls)}`);
      assert(logs.filter(l => l === '[Moderation] Dropped WhatsApp message from suspended user 25').length === 2, `${kind}: ${show(logs)}`);
    }
  });

  await check('WhatsApp: a blocked phone\'s message that names a BSUID, in its contact or as its sender, has it saved on the account with that phone and is dropped, so a later one with only the BSUID is dropped too', async () => {
    const contact = { wa_id: WA_BLOCKED_PHONE };
    const cases: Array<[string, Row, Row]> = [
      ['in the contact', { from: '972500000034' }, { contacts: [{ ...contact, user_id: 'XX.late' }] }],
      ['as the sender', { from: 'XX.late' }, { contacts: [contact] }],
    ];
    for (const [where, from, rest] of cases) {
      for (const [kind, content] of WA_KINDS) {
        reset();
        WA_USERS[WA_BLOCKED].whatsappBsuid = null;
        assert(await waPost({ ...waMessage('blocked-1', content), ...from }, rest) === 200, `${where}, ${kind}: not 200`);
        assert(show(savedIds) === show([[27, 'XX.late']]) && handled() === 0 && waTexts.length === 0 && windows().length === 0, `${where}, ${kind}: ${show([savedIds, handlerCalls, windows()])}`);
        assert(await waPost({ ...waMessage('blocked-2', content), from: 'XX.late' }) === 200 && handled() === 0, `${where}, ${kind}, the later one: ${show(handlerCalls)}`);
        assert(logs.filter(l => l === '[Moderation] Dropped WhatsApp message from blocked user 27').length === 1, `${where}, ${kind}: ${show(logs)}`);
      }
    }
  });

  await check('WhatsApp: a blocked person who was deleted never signs up again: the message that names the blocked phone is dropped, with one look for the account when it names a BSUID and none when it doesn\'t', async () => {
    for (const [kind, content] of WA_KINDS) {
      for (const [contact, looks] of [[{ user_id: WA_NEW }, [`+${WA_BLOCKED_PHONE}`]], [{}, []]] as Array<[Row, string[]]>) {
        reset();
        delete WA_USERS[WA_BLOCKED];
        assert(await waPost({ ...waMessage('blocked-first', content), from: '972500000034' }, { contacts: [{ wa_id: WA_BLOCKED_PHONE, ...contact }] }) === 200, `${kind}: not 200`);
        assert(show(waLookups) === show(looks) && handled() === 0 && waTexts.length === 0 && savedIds.length === 0, `${kind}: ${show([waLookups, handlerCalls, savedIds])}`);
      }
    }
  });

  await check('WhatsApp: a blocked phone\'s message is dropped with a 200 when its account can\'t be read or the BSUID can\'t be saved, with one report', async () => {
    const contacts = [{ wa_id: WA_BLOCKED_PHONE, user_id: 'XX.late' }];
    for (const [what, fail, report] of [
      ['the lookup', () => { waLookupFails = () => true; }, 'wa-blocked-bsuid'],
      ['the save', () => { idTaken = true; }, 'wa-bsuid-backfill'],
    ] as Array<[string, () => void, string]>) {
      reset();
      WA_USERS[WA_BLOCKED].whatsappBsuid = null;
      fail();
      assert(await waPost(waMessage('blocked-fails'), { contacts }) === 200 && handled() === 0, `${what}: ${show(handlerCalls)}`);
      assert(show(captured) === show([report]) && logs.filter(l => l.includes('from a blocked phone')).length === 1, `${what}: ${show([captured, logs])}`);
    }
  });

  await check('WhatsApp: a first message whose account another message made a moment earlier is an existing person\'s: no welcome, its own mark of a new person is gone, and it is answered; a voice note is read', async () => {
    for (const [kind, content] of WA_KINDS.slice(0, 2)) {
      reset();
      madeByAnother = true;
      let marks = -1;
      waSendRun = async () => { marks = [...redisStore.keys()].filter(k => k.startsWith('wa:new:')).length; };
      assert(await waPost({ ...waMessage('second', content), from: WA_NEW }) === 200, `${kind}: not 200`);
      assert(newPersonNoted && marks === 0, `${kind}: marks when it is answered: ${marks}`);
      assert(waTexts.length === 1 && !waTexts[0].includes('/privacy') && voiceLocks() === (kind === 'voice' ? 1 : 0), `${kind}: ${show([waTexts, redisSets])}`);
      assert(logs.some(l => l.includes('from user 24 (existing)')), `${kind}: ${show(logs)}`);
    }
  });

  await check('WhatsApp: a voice note whose handling throws is a 500, never "something went wrong", its file\'s lock is released, and the next delivery is handled; one with no media is a 200 and nothing done', async () => {
    reset();
    const noa = WA_USERS[WA_USER];
    // The one thing the voice handler does not catch: its own words could not be loaded
    Object.defineProperty(noa, 'language', { configurable: true, enumerable: true, get: () => { throw new Error('smoke: no words'); } });
    try {
      assert(await waPost(waMessage('voice-throws', VOICE_NOTE)) === 500, 'not a 500');
    } finally {
      Object.defineProperty(noa, 'language', { configurable: true, enumerable: true, writable: true, value: 'en' });
    }
    assert(voiceLocks() === 1 && !alive('voice:lock:media-10') && timers.length === 0, `the lock: ${show([redisSets, timers.length])}`);
    assert(waTexts.length === 0 && !captured.includes('whatsapp-command'), show([waTexts, captured]));
    assert(await waPost(waMessage('voice-throws', VOICE_NOTE)) === 200 && handled() === 1, `the next delivery: ${show(handlerCalls)}`);
    reset();
    assert(await waPost(waMessage('no-media', { type: 'audio', audio: {} })) === 200 && handled() === 0 && voiceLocks() === 0, `no media: ${show([handlerCalls, redisSets])}`);
  });

  await check('WhatsApp: a voice note keeps its file\'s lock for as long as it is read, and the same file in another message is a 200 and not read', async () => {
    reset();
    let finish = () => {};
    waSendRun = () => new Promise<void>(resolve => { finish = resolve; });
    const first = startWa(waMessage('long-voice', VOICE_NOTE));
    await new Promise(r => setTimeout(r, 50));
    waSendRun = null;
    await advance(300);
    assert(alive('voice:lock:media-10'), 'the lock ran out while the note was read');
    assert(await waPost(waMessage('same-file', VOICE_NOTE)) === 200 && handled() === 1, `the same file: ${show(handlerCalls)}`);
    finish();
    assert(await (await first) === 200 && !alive('voice:lock:media-10'), 'after the end');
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
    const welcomes = () => waTexts.filter(w => w.includes('/privacy')).length;
    const languages = () => waTexts.filter(w => w.includes('Choose your language')).length;
    // A first message in words and a voice note, killed while the welcome is sent, and while the onboarding's question is
    for (const [kind, sendsBefore] of [['text', 0], ['text', 1], ['voice', 0], ['voice', 1]] as const) {
      const first = waMessage('hello', { from: WA_NEW, ...(kind === 'text' ? { type: 'text', text: { body: 'hello' } } : VOICE_NOTE) });
      reset();
      let sends = 0;
      waSendRun = () => (sends++ === sendsBefore ? never() : Promise.resolve());
      void waPost(first);
      for (let i = 0; i < 500 && waTexts.length <= sendsBefore; i++) await new Promise(r => setTimeout(r, 1));
      assert(waTexts.length === sendsBefore + 1 && WA_USERS[WA_NEW], `the check is empty: ${show(waTexts)}, ${kind}`);
      assert(newPersonNoted, 'the account was made before the message was written down as a new person\'s: a kill in between loses the welcome');
      await advance(1);
      kill();
      await advance(31);
      waSendRun = null;
      waTexts = [];
      assert(await waPost(first) === 200 && welcomes() === 1 && languages() === 1, `${kind}, killed at send ${sendsBefore + 1}, then: ${show(waTexts)}`);
      assert(handlerCalls.filter(c => c === 'getOrCreateUserByWhatsApp').length === 1 && waTexts.length === 2, `${kind}: ${show([handlerCalls, waTexts])}`);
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
