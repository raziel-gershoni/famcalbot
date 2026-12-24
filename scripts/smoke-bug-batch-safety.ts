// Smoke test for the bug batch of 2026-10-28, Task 3 (docs/superpowers/plans/2026-10-28-bug-batch.md): errors, safety and
// data. One check family per fix:
//
//   1. A create, edit or delete that fails says so in the person's language on Telegram, on WhatsApp and in the bulk card:
//      never Prisma's or Google's English text, never a bare code. The Google provider names a Hebrew repeat by its code.
//   2. The admin's hard delete of a person revokes their Google token at Google first (Disconnect Google's own call), and
//      goes on when the revoke fails.
//   3. A saved platform that names a channel the person lacks no longer stops their summaries (deliveryPlatformFor narrows it
//      to the channels they have), Settings refuses such a platform, and shows the choice only to a person with both.
//   4. The kid-name "Yes" for a Google calendar that is no longer chosen says nothing was added (it used to say a rule was
//      added to the calendar's id), and a rule that was added names the calendar, never its id.
//   5. /api/set-menu-button, which resets the bot's default menu button for everyone, needs the operator's secret
//      (Authorization: Bearer <CRON_SECRET>); a failure does not echo the error.
//   6. A partner's calendar reaches the viewer's browser without the partner's private sorting (labels, rules, the person's
//      name, English name and gender), by the API and by the Calendars page's own data; its name, colour and access stay.
//   7. The admin's refund of one of a person's payments (Telegram Stars; the final review's I-1): Telegram is asked for the
//      refund with that payment's own charge id, and only when Telegram agrees is the payment marked refunded. Refunding the
//      payment that funds the current month ends the paid plan; refunding an earlier one leaves the plan as it is. A refusal
//      changes nothing in the database, and the person is told in their language which payment was refunded. The panel's
//      list (each payment within 14 days of it, with its plan, Stars and date, and its own Refund) is in
//      smoke-admin-render.ts, which has the admin panel's world.
//
// The real webhook handlers, voice callbacks, the bulk card, summary delivery, the providers and the routes run. Faked: Prisma
// (in memory), Redis (in memory), both messaging services and the bot (every send is recorded), the AI, the calendar
// lookups, analytics, error capture and Google. No network, no database.
//
// Run with the fake env (never the real one), from the repo root:
//   bash <scratchpad>/run-smoke.sh scripts/smoke-bug-batch-safety.ts

import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { format, inspect } from 'node:util';
import { MessagingPlatform, MessageFormat } from '../src/services/messaging/types';
import type { MessageOptions } from '../src/services/messaging/types';
import type { ParsedEvent } from '../src/services/event-parser';
import { REDIS_KEYS } from '../src/config/redis-keys';
import { tgNoAnswer, tgRefused } from './lib/fake-telegram';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

// Test values, used only when the fake env left them unset. Empty, not deleted: @prisma/client loads a .env into unset names.
process.env.TELEGRAM_BOT_TOKEN ||= 'test';
process.env.ENCRYPTION_KEY ||= '0'.repeat(64);
process.env.ENCRYPTION_KEY_PREVIOUS = '';
process.env.TELEGRAM_BOT_USERNAME = 'famcal_test_bot';
process.env.WHATSAPP_PHONE_NUMBER_ID = '';
process.env.WHATSAPP_APP_SECRET = '';
process.env.NEXT_PUBLIC_APP_URL = 'https://famcal.test';

// ---- Checks ----

type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];

async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  reset();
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

const show = (value: unknown): string => JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v));

function assertSame(got: unknown, want: unknown, label: string): void {
  assert(show(got) === show(want), `${label}\n     got  ${show(got)}\n     want ${show(want)}`);
}

// ---- The bot's texts, read from the files ----

type Lang = 'en' | 'he' | 'ru';
const LANGS: Lang[] = ['en', 'he', 'ru'];
const FILES: Record<Lang, Row> = Object.fromEntries(
  LANGS.map(l => [l, JSON.parse(fs.readFileSync(path.join(ROOT, `messages/${l}.json`), 'utf8'))])
) as Record<Lang, Row>;

/** A bot text by path in a language, failing the check by name when the key is missing. */
function botText(lang: Lang, keyPath: string): string {
  let cur: unknown = FILES[lang].bot;
  for (const key of keyPath.split('.')) cur = (cur as Row | undefined)?.[key];
  assert(typeof cur === 'string' && cur !== '', `bot.${keyPath} is missing in messages/${lang}.json`);
  return cur as string;
}

// ---- Fake Prisma: in-memory tables ----

const DB: Record<string, Row[]> = {};
let seq = 0;
const num = (x: unknown) => (x instanceof Date ? x.getTime() : Number(x));
const same = (a: unknown, b: unknown): boolean =>
  typeof a === 'bigint' || typeof b === 'bigint' ? a != null && b != null && String(a) === String(b) : a instanceof Date || b instanceof Date ? num(a) === num(b) : a === b;
const isPlain = (v: unknown): v is Row => v !== null && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) && typeof v !== 'bigint';

function matches(row: Row, where?: Row): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, cond]) => {
    if (cond === undefined) return true;
    if (k === 'OR') return (cond as Row[]).some(w => matches(row, w));
    if (k === 'AND') return (cond as Row[]).every(w => matches(row, w));
    const v = row[k];
    if (isPlain(cond)) {
      if ('equals' in cond && !same(v ?? null, cond.equals)) return false;
      if ('not' in cond && same(v ?? null, cond.not)) return false;
      if ('in' in cond && !(cond.in as unknown[]).some(x => same(v, x))) return false;
      if ('gte' in cond && !(v != null && num(v) >= num(cond.gte))) return false;
      if ('gt' in cond && !(v != null && num(v) > num(cond.gt))) return false;
      return true;
    }
    return same(v ?? null, cond);
  });
}

/** A model call that throws while listed ("subscription.findUnique"): the database failing. */
const failing = new Set<string>();

function model(name: string): Row {
  const table = () => (DB[name] ??= []);
  const guard = (method: string) => {
    if (failing.has(`${name}.${method}`)) throw new Error(`${name}.${method} failed (smoke)`);
  };
  return {
    findUnique: async (a: Row = {}) => { guard('findUnique'); const r = table().find(x => matches(x, a.where)); return r ? { ...r } : null; },
    findFirst: async (a: Row = {}) => { guard('findFirst'); const r = table().find(x => matches(x, a.where)); return r ? { ...r } : null; },
    findMany: async (a: Row = {}) => {
      guard('findMany');
      const rows = table().filter(x => matches(x, a.where)).map(x => ({ ...x }));
      // orderBy: { field: 'asc' | 'desc' } (one field), as the Payment list asks for
      const [field, dir] = Object.entries((a.orderBy as Row | undefined) ?? {})[0] ?? [];
      return field ? rows.sort((x, y) => (num(x[field]) - num(y[field])) * (dir === 'desc' ? -1 : 1)) : rows;
    },
    count: async (a: Row = {}) => { guard('count'); return table().filter(x => matches(x, a.where)).length; },
    create: async (a: Row) => {
      guard('create');
      const now = new Date();
      const id = name === 'user' ? Math.max(0, ...table().map(r => Number(r.id))) + 1 : `${name}-${++seq}`;
      const row: Row = { id, createdAt: now, updatedAt: now, ...a.data };
      table().push(row);
      return { ...row };
    },
    update: async (a: Row) => {
      guard('update');
      const r = table().find(x => matches(x, a.where));
      if (!r) throw Object.assign(new Error(`No ${name} record`), { code: 'P2025' });
      Object.assign(r, a.data);
      return { ...r };
    },
    updateMany: async (a: Row) => { guard('updateMany'); const rows = table().filter(x => matches(x, a.where)); rows.forEach(r => Object.assign(r, a.data)); return { count: rows.length }; },
    deleteMany: async (a: Row = {}) => {
      guard('deleteMany');
      const keep = table().filter(x => !matches(x, a.where));
      const count = table().length - keep.length;
      DB[name] = keep;
      return { count };
    },
    delete: async (a: Row) => {
      guard('delete');
      const r = table().find(x => matches(x, a.where));
      if (!r) throw Object.assign(new Error(`No ${name} record`), { code: 'P2025' });
      DB[name] = table().filter(x => x !== r);
      return { ...r };
    },
    upsert: async () => null,
    groupBy: async () => [],
    aggregate: async () => ({}),
  };
}
const models: Record<string, Row> = {};
/** Inside a transaction's own callback: Prisma would run a root-client call there on another connection, outside it. */
const inTx = new AsyncLocalStorage<boolean>();
function client(isTx: boolean): Row {
  return new Proxy({} as Row, {
    get(_t, prop) {
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      if (!isTx && inTx.getStore() && !prop.startsWith('$')) throw new Error(`prisma.${prop} used inside an interactive transaction (use tx)`);
      if (prop === '$transaction') {
        // All or nothing: a throw puts every table back as it was when the transaction began.
        return async (arg: unknown) => {
          const before = structuredClone(DB);
          try {
            return await (typeof arg === 'function' ? inTx.run(true, () => (arg as (tx: Row) => unknown)(txClient)) : Promise.all(arg as Promise<unknown>[]));
          } catch (err) {
            for (const k of Object.keys(DB)) delete DB[k];
            Object.assign(DB, before);
            throw err;
          }
        };
      }
      if (prop.startsWith('$')) return async () => undefined;
      return (models[prop] ??= model(prop));
    },
  });
}
const fakePrisma: Row = client(false);
const txClient: Row = client(true);

// ---- Fake Redis ----

const redisStore = new Map<string, unknown>();
const redisDeletes: string[] = [];
const redisImpl: Row = {
  get: async (k: string) => (redisStore.has(k) ? JSON.parse(JSON.stringify(redisStore.get(k))) : null),
  set: async (k: string, v: unknown, o?: Row) => {
    if (o?.nx && redisStore.has(k)) return null;
    redisStore.set(k, typeof v === 'string' ? v : JSON.parse(JSON.stringify(v)));
    return 'OK';
  },
  del: async (...ks: unknown[]) => { redisDeletes.push(...ks.flat().map(String)); return ks.flat().reduce((n: number, k) => n + (redisStore.delete(String(k)) ? 1 : 0), 0); },
  exists: async (...ks: string[]) => ks.filter(k => redisStore.has(k)).length,
  getdel: async (k: string) => { const v = redisStore.get(k) ?? null; redisStore.delete(k); return v; },
  incr: async (k: string) => { const n = Number(redisStore.get(k) ?? 0) + 1; redisStore.set(k, n); return n; },
  mget: async (...ks: unknown[]) => ks.flat().map(k => redisStore.get(String(k)) ?? null),
  expire: async () => 1,
  scan: async () => [0, []],
};
const fakeRedis = new Proxy(redisImpl, { get: (t, p) => (typeof p !== 'string' || p === 'then' ? undefined : t[p] ?? (async () => null)) });

// ---- What the fakes saw ----

type Sent = { via: 'telegram' | 'whatsapp' | 'bot'; method: string; chatId: unknown; text: string; options?: MessageOptions & Row };
const sent: Sent[] = [];
const logs: string[] = [];
const captured: string[] = [];
/** Each captured error as Sentry gets it: inspected whole, its cause chain and the context's fields included. */
const reported: string[] = [];
const tracked: { userId: number; action: string; metadata?: Row }[] = [];
/** The bot's card edits and answers on Telegram: what the person's card now says. */
const edits: { chatId: unknown; messageId: unknown; text: string; options?: Row }[] = [];
/** The toasts answering a tap (answerCallbackQuery). */
const toasts: string[] = [];
/** Telegram's answer to a refund: set by a check; the calls it saw (method, form) and what the database held at that moment. */
let telegramRefund: () => unknown = () => true;
const botCalls: { method: string; params: Row; planAtCall: unknown }[] = [];
let adminAsking = true;
const ADMIN_ID = 9;
/** The bot's default menu button calls, and whether the next one fails. */
const menuButtonCalls: unknown[] = [];
let menuButtonFails = false;
let voiceIntents: Row[] = [];
let voiceTranscription = '';

/** What the calendar provider answers to a create, edit or delete: `providerAnswer`, or the next of `providerScript` first. */
let providerAnswer: Row = { success: true, eventId: 'ev-1' };
const providerScript: Row[] = [];
const providerCalls: string[] = [];
/** The people whose copies to Google the hard delete carried out (the worker is faked). */
const carried: number[] = [];
/** The hard delete's Google steps in order (the worker is faked): the disconnect marker, then the copies carried out. */
const deleteSteps: string[] = [];
/** Set by a check: the fake marker throws, as a Redis that refuses the write would. */
let markFails = false;
/** The summary pass: who it is asked about, and what it did (generated, counted, marked sent, flagged unreachable). */
let scheduled: number[] = [];
const generated: string[] = [];
const usage: string[] = [];
const marks: { userId: number; type: string }[] = [];
const unreachable: number[] = [];
/** The calendar a new card goes to (a FamCal one unless a check says Google). */
let newCalendarId = 'native:home1';

const tgService = {
  sendMessage: async (chatId: unknown, text: string, options?: Row) => { sent.push({ via: 'telegram', method: 'sendMessage', chatId, text, options }); return 500 + sent.length; },
  updateMessage: async (chatId: unknown, _id: unknown, text: string, options?: Row) => { sent.push({ via: 'telegram', method: 'updateMessage', chatId, text, options }); },
  sendTypingIndicator: async () => {},
};
const waService = {
  sendMessage: async (chatId: unknown, text: string, options?: Row) => {
    sent.push({ via: 'whatsapp', method: 'sendMessage', chatId, text, options });
    return `wamid.out${sent.length}`;
  },
  sendTypingIndicator: async () => {},
  downloadMedia: async () => Buffer.from('OggS'),
};
/** The bot itself: the admin notifier's sends, and the card edits of the callbacks. */
const fakeBot = {
  sendMessage: async ({ chat_id: chatId, text, ...options }: Row) => { sent.push({ via: 'bot', method: 'sendMessage', chatId, text: text as string, options }); return { message_id: 1 }; },
  answerCallbackQuery: async (params: Row) => { toasts.push(String(params.text ?? '')); return true; },
  refundStarPayment: async (params: Row) => {
    botCalls.push({ method: 'refundStarPayment', params, planAtCall: DB.subscription?.find(r => r.userId === Number(params.user_id) - 3000)?.plan });
    return telegramRefund();
  },
  setChatMenuButton: async (options: unknown) => {
    menuButtonCalls.push(options);
    if (menuButtonFails) throw tgRefused(400, 'Bad Request: secret-detail-from-telegram');
    return true;
  },
  editMessageText: async (options: Row) => { edits.push({ chatId: options.chat_id, messageId: options.message_id, text: options.text as string, options }); return true; },
};

// ---- Fixtures ----

const DAY = 86_400_000;

function baseUser(o: Row): Row {
  return {
    name: 'Someone', englishName: '', gender: 'male', language: 'en', location: 'Tel Aviv', culture: 'default',
    messagingPlatform: 'telegram', googleRefreshToken: '', calendarAssignments: null, calendarSource: 'NATIVE', googleScopes: [],
    pairingId: null, remindersEnabled: false, suspendedAt: null, unreachableSince: null, whatsappPhone: null, whatsappBsuid: null,
    telegramId: null, isAdmin: false, globalRules: [], voiceInputEnabled: true, textSummaryEnabled: true, voiceSummaryEnabled: false,
    weatherEnabled: false, includeLookaheadInTomorrow: false, reminderTime: null, zmanimCommunity: 'sephardi', pauseOnShabbat: true,
    createdAt: new Date(Date.now() - 30 * DAY), updatedAt: new Date(Date.now() - DAY), elevationM: null, latitude: null, longitude: null,
    ...o,
  };
}

const TG_EN = 1001;
const TG_HE = 1002;
const TG_RU = 1003;
const WA_RU = '+972500000004';
const WA_HE = '+972500000005';

function reset() {
  for (const k of Object.keys(DB)) delete DB[k];
  redisStore.clear();
  redisDeletes.length = 0;
  failing.clear();
  for (const list of [sent, logs, captured, reported, tracked, edits, toasts, providerCalls, providerScript, menuButtonCalls]) list.length = 0;
  menuButtonFails = false;
  telegramRefund = () => true;
  botCalls.length = 0;
  adminAsking = true;
  newCalendarId = 'native:home1';
  fetchHandler = async url => { throw new Error(`network blocked in this smoke: ${url}`); };
  carried.length = 0;
  scheduled = [];
  for (const list of [generated, usage, marks, unreachable]) list.length = 0;
  voiceIntents = [];
  voiceTranscription = '';
  providerAnswer = { success: true, eventId: 'ev-1' };
  DB.user = [
    baseUser({ id: 1, name: 'Noa', telegramId: BigInt(TG_EN), language: 'en' }),
    baseUser({ id: 2, name: 'Dana', telegramId: BigInt(TG_HE), language: 'he' }),
    baseUser({ id: 3, name: 'Olga', telegramId: BigInt(TG_RU), language: 'ru' }),
    baseUser({ id: 4, name: 'Irina', messagingPlatform: 'whatsapp', whatsappPhone: WA_RU, language: 'ru' }),
    baseUser({ id: 5, name: 'Yael', messagingPlatform: 'whatsapp', whatsappPhone: WA_HE, language: 'he' }),
  ];
}

// ---- Boundaries: stubs served to require() and import() alike ----

const stubs: Record<string, object | ((real: Record<string, unknown>) => object)> = {};

const fakeOver = (real: Record<string, unknown>, fakes: Record<string, unknown>) =>
  new Proxy(real, { get: (target, key) => (typeof key === 'string' && key in fakes ? fakes[key] : Reflect.get(target, key)) });

const messagingFake = {
  MessagingPlatform,
  MessageFormat,
  getMessagingService: (platform: unknown) => (platform === MessagingPlatform.WHATSAPP ? waService : tgService),
  getTelegramService: () => tgService,
  getWhatsAppService: () => waService,
};

const answerNext = (call: string) => { providerCalls.push(call); return { ...(providerScript.shift() ?? providerAnswer) }; };
const provider = {
  name: 'native',
  createEvent: async () => answerNext('create'),
  updateEvent: async () => answerNext('update'),
  deleteEvent: async () => answerNext('delete'),
};

Object.assign(stubs, {
  [`${SRC}/utils/prisma.ts`]: { prisma: fakePrisma, withRetry: (fn: () => unknown) => fn() },
  [`${SRC}/utils/redis.ts`]: { redis: fakeRedis },
  [`${SRC}/lib/error-capture.ts`]: {
    captureError: (error: unknown, context: string, extra?: unknown) => {
      captured.push(`${context}: ${error instanceof Error ? error.message : String(error)}`);
      reported.push(inspect({ context, error, extra }, { depth: null }));
    },
    captureWarning: (message: string, context: string, extra?: unknown) => {
      captured.push(`${context}: ${message}`);
      reported.push(inspect({ context, message, extra }, { depth: null }));
    },
    captureInfo: () => undefined,
  },
  [`${SRC}/services/telegram/bot.ts`]: {
    getBot: () => fakeBot,
    getMessagingService: () => tgService,
    setUserMenuButton: async () => undefined,
  },
  [`${SRC}/services/messaging/index.ts`]: messagingFake,
  [`${SRC}/services/messaging/factory.ts`]: messagingFake,
  [`${SRC}/services/analytics-service.ts`]: {
    trackActivityAsync: (userId: number, action: string, metadata?: Row) => { tracked.push({ userId, action, metadata }); },
    trackActivity: async (userId: number, action: string, metadata?: Row) => { tracked.push({ userId, action, metadata }); },
    addBreadcrumb: () => undefined,
    setUserContext: () => undefined,
  },
  [`${SRC}/lib/user-moderation.ts`]: (real: Record<string, unknown>) => fakeOver(real, { isIdentifierBlocked: async () => false }),
  [`${SRC}/services/subscription-service.ts`]: (real: Record<string, unknown>) =>
    fakeOver(real, {
      checkFeatureAccess: async () => ({ allowed: true }),
      incrementUsage: async (userId: number, kind: string) => { usage.push(`${userId}:${kind}`); },
      getSubscriptionWithUsage: async () => null,
    }),
  // The admin's door: a check says who is asking
  [`${SRC}/lib/admin-auth.ts`]: {
    verifyAdminAccess: async () => (adminAsking ? { authorized: true, adminId: ADMIN_ID } : { authorized: false, error: 'Admin access required' }),
  },
  [`${SRC}/services/reminder-cache.ts`]: {
    removeUserFromCache: async () => undefined, syncReminderCacheEntry: async () => undefined, getVoiceAutoCreateHighConf: async () => false, getVoiceTtsOutcome: async () => false,
  },
  // The proved user is the one the URL names (the credential check has its own smokes)
  [`${SRC}/lib/rate-limit.ts`]: {
    settingsRateLimiter: {}, commandRateLimiter: {}, generalRateLimiter: {}, tokenPollRateLimiter: {},
    checkRateLimit: async () => ({ success: true, limit: 99, remaining: 99, reset: 0 }),
    getRateLimitHeaders: () => ({}),
  },
  [`${SRC}/lib/api-auth.ts`]: {
    verifyUserAuth: async (_req: unknown, userId: string | null) => {
      const { getUserById } = await import('../src/services/user-service');
      const user = await getUserById(Number(userId));
      return user ? { success: true, user } : { success: false, response: new Response('{}', { status: 404 }) };
    },
  },
  [`${SRC}/services/magic-link.ts`]: { generateMagicLink: async () => 'https://famcal.test/magic' },
  [`${SRC}/services/native-calendar/onboarding.ts`]: { ensurePrimaryNativeCalendar: async () => undefined, hasGoogleChoices: () => false },
  [`${SRC}/lib/user-reachability.ts`]: {
    clearUserUnreachable: async () => undefined,
    markUnreachableAfterSendFailure: async (user: { id: number }) => { unreachable.push(user.id); },
    markUnreachableAfterWhatsAppFailure: async () => false,
  },
  [`${SRC}/services/calendar-provider/index.ts`]: {
    getCalendarAssignmentsForUser: async () => [{ calendarId: 'native:home1', labels: ['yours'], name: 'Home', color: '#039BE5' }],
    hasUsableCalendar: async () => true,
    createCalendarFor: async (_user: unknown, event: { calendarId?: string }) => event.calendarId ?? newCalendarId,
    providerForCalendar: () => provider,
  },
  // The summary pass: the people it is asked about, and what it reads
  [`${SRC}/services/user-service.ts`]: (real: Record<string, unknown>) =>
    fakeOver(real, {
      getAllUsers: async () => {
        const { getUserById } = real as { getUserById: (id: number) => Promise<unknown> };
        return Promise.all(scheduled.map(id => getUserById(id)));
      },
    }),
  [`${SRC}/services/calendar-read/digest.ts`]: (real: Record<string, unknown>) => fakeOver(real, { readDigestDay: async () => [] }),
  [`${SRC}/services/native-reminders/open-reminders.ts`]: { addDigestReminders: async (_u: unknown, events: unknown[]) => ({ events, moreCount: 0 }) },
  [`${SRC}/services/week-lookahead.ts`]: { getWeekLookahead: async () => ({ events: [] }), formatTomorrowLookahead: () => '' },
  [`${SRC}/services/claude.ts`]: {
    generateSummary: async (...args: unknown[]) => { generated.push(String(args[3])); return 'AI summary'; },
    formatDateHeader: () => 'Date header',
  },
  [`${SRC}/services/telegram/voice.ts`]: { sendVoiceMessage: async () => undefined, sendWeeklyVoiceMessage: async () => undefined },
  [`${SRC}/services/kid-name-detection.ts`]: { sendKidNameFollowUp: async () => undefined },
  [`${SRC}/lib/summary-scheduling.ts`]: {
    filterUsersForSummary: async (users: unknown[]) => ({ eligible: users, skippedHour: 0, skippedDay: 0, skippedDedup: 0 }),
    markSummarySent: async (userId: number, type: string) => { marks.push({ userId, type }); },
  },
  // The hard delete carries out the copies in Google before it deletes: faked (it has its own smoke)
  [`${SRC}/services/google-sync/worker.ts`]: (real: Record<string, unknown>) => fakeOver(real, {
    markDisconnecting: async (userId: number) => {
      if (markFails) throw new Error('Redis refused the marker (smoke)');
      deleteSteps.push(`mark ${userId}`);
    },
    carryOutCopiesBeforeDelete: async (userId: number) => { carried.push(userId); deleteSteps.push(`carry ${userId}`); },
  }),
  [`${SRC}/lib/timezone.ts`]: { resolveUserTimezone: async () => 'Asia/Jerusalem', resolveLocation: async () => null, TIMEZONE_CACHE_TTL: 86_400 },
  [`${SRC}/services/zmanim/pause.ts`]: (real: Record<string, unknown>) => fakeOver(real, { isPaused: async () => false }),
  // The voice path
  [`${SRC}/services/native-reminders/support.ts`]: { getReminderSupport: async () => ({ supported: true }), canReceiveReminderPings: async () => false },
  [`${SRC}/services/voice/recent-events-store.ts`]: {
    pushRecentEvent: async () => undefined, removeRecentEvent: async () => undefined, getRecentEvents: async () => [], formatRecentEventsBlock: () => '',
  },
  [`${SRC}/services/voice/audio-retry.ts`]: { isInRetryMode: async () => false, readRetryAudio: async () => null, clearRetryMode: async () => undefined, stashFailedAudio: async () => undefined },
  [`${SRC}/services/voice/gemini-voice.ts`]: (real: Record<string, unknown>) =>
    fakeOver(real, {
      processVoiceWithGemini: async () => ({
        intentResult: voiceIntents[0], intentResults: voiceIntents, transcription: voiceTranscription,
        metrics: { model: 'fake', inputTokens: 0, outputTokens: 0, durationMs: 0 },
      }),
    }),
  [`${SRC}/services/native-reminders/resolve.ts`]: (real: Record<string, unknown>) =>
    fakeOver(real, {
      resolveReminderIntents: async (_user: unknown, intents: unknown[]) => ({ intents, failures: [] }),
      reminderPromptContext: async () => undefined,
    }),
});

const ModuleInternals = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown, isMain: boolean) => string;
};
const resolveFilename = ModuleInternals._resolveFilename;
ModuleInternals._resolveFilename = function (request, parent, isMain) {
  // @hebcal/core is ESM-only and tsx loads src/ as CommonJS: point it at its ESM build
  if (request === '@hebcal/core') return path.resolve(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, parent, isMain);
};

const built = new Map<string, object>();
const loadingReal = new Set<string>();
function fakeFor(file: string, loadReal: () => unknown): object {
  const stub = stubs[file];
  if (typeof stub !== 'function') return stub;
  if (!built.has(file)) {
    loadingReal.add(file);
    try {
      built.set(file, stub(loadReal() as Record<string, unknown>));
    } finally {
      loadingReal.delete(file);
    }
  }
  return built.get(file)!;
}
const realLoad = ModuleInternals._load;
ModuleInternals._load = function (request, parent, isMain) {
  let resolved = request;
  try {
    resolved = ModuleInternals._resolveFilename(request, parent, isMain);
  } catch {}
  if (!(resolved in stubs) || loadingReal.has(resolved)) return realLoad.call(this, request, parent, isMain);
  return fakeFor(resolved, () => realLoad.call(this, request, parent, isMain));
};
// import() goes through the ES module loader: the same fakes, served as ES modules.
(globalThis as { bugBatchFake?: (file: string) => object }).bugBatchFake = file => fakeFor(file, () => realLoad.call(Module, file, null, false));
if (typeof Module.registerHooks !== 'function') throw new Error('This smoke needs Node 22.15+ (module.registerHooks)');
Module.registerHooks({
  load(url, context, nextLoad) {
    const file = url.startsWith('file:') ? fileURLToPath(url.split('?')[0]) : '';
    if (!(file in stubs) || loadingReal.has(file)) return nextLoad(url, context);
    const fake = (globalThis as unknown as { bugBatchFake: (file: string) => object }).bugBatchFake(file);
    const names = Object.keys(fake).map(name => `export const ${name} = fake.${name};`).join('\n');
    return { format: 'module', shortCircuit: true, source: `const fake = globalThis.bugBatchFake(${JSON.stringify(file)});\n${names}\n` };
  },
});
/** Every request the code under test makes goes here; a check sets its own answer. Never the network. */
let fetchHandler: (url: string, init?: RequestInit) => Promise<Response> = async url => { throw new Error(`network blocked in this smoke: ${url}`); };
globalThis.fetch = (async (input: unknown, init?: RequestInit) => fetchHandler(String(input), init)) as typeof fetch;

// ---- Driving the webhooks ----

type Responded = { status: number; body: unknown };
function res(into: Responded[]) {
  return { status: (code: number) => ({ json: (body: unknown) => { into.push({ status: code, body }); } }) };
}

async function whatsappMessage(from: string, message: Row, profileName = 'Newcomer'): Promise<Responded[]> {
  const { handleWhatsAppWebhook } = await import('../src/services/webhook-handlers');
  const out: Responded[] = [];
  const wa = from.replace('+', '');
  await handleWhatsAppWebhook(
    {
      body: {
        object: 'whatsapp_business_account',
        entry: [{ changes: [{ value: { metadata: { phone_number_id: 'PN' }, contacts: [{ wa_id: wa, profile: { name: profileName } }], messages: [{ from: wa, id: `wamid.in${++seq}`, ...message }] } }] }],
      },
    },
    res(out)
  );
  return out;
}
const waText = (from: string, body: string, profileName?: string) => whatsappMessage(from, { type: 'text', text: { body } }, profileName);
const waAudio = (from: string) => whatsappMessage(from, { type: 'audio', audio: { id: `media-${++seq}` } });

const sentTo = (via: Sent['via']) => sent.filter(s => s.via === via);

/** Runs fn with the console lines kept in `logs` (the code under test logs a lot), as the real console prints them. */
async function withLogs<T>(fn: () => Promise<T>): Promise<T> {
  const kept = { log: console.log, warn: console.warn, error: console.error };
  // util.format inspects an error with everything it carries, its cause (where 2.x keeps the request URL) included
  const take = (...args: unknown[]) => { logs.push(format(...args)); };
  console.log = take; console.warn = take; console.error = take;
  try {
    return await fn();
  } finally {
    Object.assign(console, kept);
  }
}

// ---- Fix 1 ----

/** What the providers say when a write fails, as the real ones say it: Prisma's text, a rule parser's, Google's English. */
const PRISMA_TEXT = 'Invalid `prisma.nativeEvent.create()` invocation: Unique constraint failed on the fields: (`id`)';
const RAW_ID = 'native:cmgx9k1q50003abcd';

function person(id: number, o: Row = {}): Row {
  const row = DB.user.find(u => u.id === id)!;
  return { ...row, telegramId: row.telegramId == null ? null : Number(row.telegramId), ...o };
}

function sampleEvent(): ParsedEvent {
  const start = new Date(Date.now() + DAY);
  return { title: 'Dentist', startTime: start, endTime: new Date(start.getTime() + 3_600_000), allDay: false, confidence: 'high' } as ParsedEvent;
}

function calendarEvent() {
  const start = new Date(Date.now() + DAY);
  return { eventId: 'native:ev1', summary: 'Dentist', start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString(), calendarId: 'native:home1' };
}

/** A card waiting for its tap, as the voice flow leaves it in Redis. */
async function pending(kind: 'event' | 'edit' | 'delete', userId: number, calendarId = 'native:home1'): Promise<string> {
  const id = `p${++seq}`;
  // A person with a Google token when the card is for a Google calendar (the tap asks them to connect first otherwise);
  // sealed, as the setters leave it (an unsealed token reads as an expired card)
  const { encrypt } = await import('../src/utils/encryption');
  const user = person(userId, calendarId.startsWith('native:') ? {} : { googleRefreshToken: encrypt('google-token') });
  const value =
    kind === 'event' ? { event: { ...sampleEvent(), calendarId }, user, transcription: 'x' }
    : kind === 'edit' ? { originalEvent: calendarEvent(), calendarId, updates: { title: 'Dentist 2' }, user, transcription: 'x' }
    : { event: calendarEvent(), calendarId, user, transcription: 'x' };
  const key = kind === 'event' ? REDIS_KEYS.pendingEvent(id) : kind === 'edit' ? REDIS_KEYS.pendingEdit(id) : REDIS_KEYS.pendingDelete(id);
  await redisImpl.set(key, value);
  return id;
}

const lastEdit = () => edits[edits.length - 1]?.text ?? '';

/** The Telegram tap on a card's confirm button, and the card's final text. */
async function tapTelegram(kind: 'event' | 'edit' | 'delete', userId: number, calendarId?: string): Promise<string> {
  const callbacks = await import('../src/services/voice/callbacks');
  const id = await pending(kind, userId, calendarId);
  const chat = Number(DB.user.find(u => u.id === userId)!.telegramId);
  await withLogs(async () => {
    if (kind === 'event') await callbacks.handleEventCallback(chat, 10, 'q', 'create', id);
    else if (kind === 'edit') await callbacks.handleEditCallback(chat, 10, 'q', 'confirm', id);
    else await callbacks.handleDeleteCallback(chat, 10, 'q', 'confirm', id);
  });
  return lastEdit();
}

/** The WhatsApp tap on a card's confirm button, and what the person was sent. */
async function tapWhatsApp(kind: 'event' | 'edit' | 'delete', userId: number): Promise<Sent> {
  const id = await pending(kind, userId);
  const phone = DB.user.find(u => u.id === userId)!.whatsappPhone as string;
  const action = kind === 'event' ? 'event_create' : kind === 'edit' ? 'edit_confirm' : 'delete_confirm';
  sent.length = 0;
  await withLogs(() => waText(phone, `${action}:${id}`));
  const reply = sentTo('whatsapp').find(s => s.chatId === phone);
  assert(reply, `nothing was sent to ${phone}`);
  return reply;
}

/** Text the person must never see after a failed write: the provider's own words and the bare codes. */
const FORBIDDEN = [PRISMA_TEXT, 'Invalid `prisma', 'Unique constraint', 'Not a native calendar id', RAW_ID, 'UNKNOWN_ERROR', 'NOT_FOUND', 'NOT_CONNECTED', 'HEBREW_REPEAT', 'FIXED_DAYS'];
function assertClean(text: string, label: string): void {
  for (const bad of FORBIDDEN) assert(!text.includes(bad), `${label} shows "${bad}":\n${text}`);
}

const ACTIONS = ['create', 'update', 'delete'] as const;
const FAILED_KEY = { create: 'failedToCreate', update: 'failedToUpdate', delete: 'failedToDelete' } as const;

async function fix1() {
  await check('1: writeFailureText gives each failure its sentence in the person\'s language, and never the provider\'s own text', async () => {
    const { writeFailureText } = await import('../src/services/voice/write-failure');
    const { getBotMessages } = await import('../src/lib/bot-messages');
    for (const lang of LANGS) {
      const t = await getBotMessages(lang);
      for (const action of ACTIONS) {
        const text = (error: string | undefined, extra: Row = {}) => writeFailureText({ error: error as never, errorMessage: PRISMA_TEXT, ...extra }, t, action, { userId: 1 });
        assertSame(text('NOT_FOUND'), botText(lang, 'voice.eventNotFound'), `${lang} ${action}: NOT_FOUND`);
        assertSame(text('FIXED_DAYS'), botText(lang, 'voice.fixedDaysMove'), `${lang} ${action}: FIXED_DAYS`);
        assertSame(text('NOT_CONNECTED'), botText(lang, 'voice.googleNotConnected'), `${lang} ${action}: NOT_CONNECTED`);
        assertSame(text('HEBREW_REPEAT'), botText(lang, 'voice.googleNoHebrewRepeat'), `${lang} ${action}: HEBREW_REPEAT`);
        assertSame(text('UNKNOWN_ERROR', { retryable: true }), botText(lang, 'voice.writeRetry'), `${lang} ${action}: a retryable failure`);
        const generic = `${botText(lang, `voice.${FAILED_KEY[action]}`)}\n\n${botText(lang, 'voice.unknownError')}`;
        assertSame(text('UNKNOWN_ERROR'), generic, `${lang} ${action}: UNKNOWN_ERROR`);
        assertSame(text(undefined), generic, `${lang} ${action}: no code`);
        assertSame(text('FORBIDDEN'), generic, `${lang} ${action}: a code with no sentence of its own`);
        for (const error of ['NOT_FOUND', 'FIXED_DAYS', 'NOT_CONNECTED', 'HEBREW_REPEAT', 'UNKNOWN_ERROR', undefined]) assertClean(text(error), `${lang} ${action} ${error}`);
      }
    }
  });

  await check('1: writeFailureText logs "[voice-write] <action> failed code=<code> retryable=<bool>: <message>"', async () => {
    const { writeFailureText } = await import('../src/services/voice/write-failure');
    const { getBotMessages } = await import('../src/lib/bot-messages');
    const t = await getBotMessages('en');
    await withLogs(async () => { writeFailureText({ error: 'UNKNOWN_ERROR', errorMessage: PRISMA_TEXT, retryable: true }, t, 'update', { userId: 7, calendarId: 'native:home1' }); });
    const line = logs.find(l => l.startsWith('[voice-write]'));
    assert(line, `no [voice-write] line: ${show(logs)}`);
    assert(line.includes('update failed code=UNKNOWN_ERROR retryable=true') && line.includes(PRISMA_TEXT), `the line: ${line}`);
  });

  await check('1: Telegram: a failed create, edit or delete shows the translated text, not the provider\'s (he, ru, en)', async () => {
    for (const [lang, id] of [['he', 2], ['ru', 3], ['en', 1]] as [Lang, number][]) {
      for (const kind of ['event', 'edit', 'delete'] as const) {
        const action = kind === 'event' ? 'create' : kind === 'edit' ? 'update' : 'delete';
        providerAnswer = { success: false, error: 'UNKNOWN_ERROR', errorMessage: PRISMA_TEXT };
        const generic = await tapTelegram(kind, id);
        assertSame(generic, `${botText(lang, `voice.${FAILED_KEY[action]}`)}\n\n${botText(lang, 'voice.unknownError')}`, `${lang} ${action}: the card`);
        assertClean(generic, `${lang} ${action}`);
        providerAnswer = { success: false, error: 'NOT_FOUND', errorMessage: `Not a native calendar id: ${RAW_ID}` };
        const notFound = await tapTelegram(kind, id);
        assertSame(notFound, botText(lang, 'voice.eventNotFound'), `${lang} ${action}: NOT_FOUND`);
        providerAnswer = { success: false, error: 'UNKNOWN_ERROR', errorMessage: 'Rate Limit Exceeded', retryable: true };
        const retry = await tapTelegram(kind, id);
        assertSame(retry, botText(lang, 'voice.writeRetry'), `${lang} ${action}: a retryable failure`);
        providerAnswer = { success: false, error: 'NOT_CONNECTED', errorMessage: 'Cannot create event: Google Calendar is not connected.' };
        const gone = await tapTelegram(kind, id);
        assertSame(gone, botText(lang, 'voice.googleNotConnected'), `${lang} ${action}: NOT_CONNECTED`);
        assertClean(gone, `${lang} ${action} NOT_CONNECTED`);
      }
    }
  });

  await check('1: Telegram: the branches that carry a button stay (permission, expired token, refused)', async () => {
    const google = 'google-cal-id';
    providerAnswer = { success: false, error: 'PERMISSION_DENIED', errorMessage: 'insufficient scopes' };
    const card = await tapTelegram('event', 1, google);
    assertSame(card, `${botText('en', 'voice.permissionRequired')}\n\n${botText('en', 'voice.permissionMessage')}`, 'PERMISSION_DENIED on a Google calendar');
    assert(edits[edits.length - 1].options?.reply_markup, 'the grant-access button is gone');
    providerAnswer = { success: false, error: 'TOKEN_EXPIRED', errorMessage: 'invalid_grant' };
    const expired = await tapTelegram('edit', 1, google);
    assertSame(expired, `${botText('en', 'voice.accessExpired')}\n\n${botText('en', 'voice.accessExpiredMessage')}`, 'TOKEN_EXPIRED');
    assert(edits[edits.length - 1].options?.reply_markup, 'the re-authorize button is gone');
    providerAnswer = { success: false, error: 'FORBIDDEN', errorMessage: 'Forbidden' };
    assertSame(await tapTelegram('delete', 1, google), botText('en', 'nativeReminders.permissionDenied'), 'FORBIDDEN');
  });

  await check('1: WhatsApp: a failed create, edit or delete shows the translated text with no code (he, ru, en)', async () => {
    const { MessageFormat: Format } = await import('../src/services/messaging/types');
    for (const [lang, id] of [['he', 5], ['ru', 4]] as [Lang, number][]) {
      for (const kind of ['event', 'edit', 'delete'] as const) {
        const action = kind === 'event' ? 'create' : kind === 'edit' ? 'update' : 'delete';
        providerAnswer = { success: false, error: 'UNKNOWN_ERROR', errorMessage: PRISMA_TEXT };
        const reply = await tapWhatsApp(kind, id);
        assertSame(reply.text, `${botText(lang, `voice.${FAILED_KEY[action]}`)}\n\n${botText(lang, 'voice.unknownError')}`, `${lang} ${action}: the reply`);
        assert(reply.options?.format === Format.HTML, `${lang} ${action}: the reply is not sent as HTML (its <b> would show): ${show(reply.options)}`);
        assertClean(reply.text, `${lang} ${action}`);
        providerAnswer = { success: false, error: 'NOT_FOUND', errorMessage: 'Not a native calendar id' };
        assertSame((await tapWhatsApp(kind, id)).text, botText(lang, 'voice.eventNotFound'), `${lang} ${action}: NOT_FOUND`);
        providerAnswer = { success: false, error: 'UNKNOWN_ERROR', errorMessage: 'x', retryable: true };
        assertSame((await tapWhatsApp(kind, id)).text, botText(lang, 'voice.writeRetry'), `${lang} ${action}: a retryable failure`);
      }
    }
  });

  await check('1: WhatsApp: a high-confidence voice create that fails shows the translated text', async () => {
    providerAnswer = { success: false, error: 'UNKNOWN_ERROR', errorMessage: PRISMA_TEXT };
    voiceTranscription = 'dentist tomorrow';
    voiceIntents = [{ intent: 'create', confidence: 'high', event: sampleEvent() }];
    await withLogs(() => waAudio(WA_HE));
    const failure = sentTo('whatsapp').find(s => s.text.includes(botText('he', 'voice.failedToCreate')));
    assert(failure, `no failure reply: ${show(sentTo('whatsapp').map(s => s.text))}`);
    assertSame(failure.text, `${botText('he', 'voice.failedToCreate')}\n\n${botText('he', 'voice.unknownError')}`, 'the reply');
    assertClean(failure.text, 'the voice create');
  });

  await check('1: WhatsApp: a bulk auto-create where one fails lists that failure with a sentence, not a code', async () => {
    providerScript.push({ success: true, eventId: 'ev-1' }, { success: false, error: 'NOT_FOUND', errorMessage: 'Not a native calendar id' });
    voiceTranscription = 'two things tomorrow';
    voiceIntents = [
      { intent: 'create', confidence: 'high', event: { ...sampleEvent(), title: 'Dentist' } },
      { intent: 'create', confidence: 'high', event: { ...sampleEvent(), title: 'Haircut' } },
    ];
    await withLogs(() => waAudio(WA_HE));
    const summary = sentTo('whatsapp').map(s => s.text).find(text => text.includes('Haircut'));
    assert(summary, `no bulk summary: ${show(sentTo('whatsapp').map(s => s.text))}`);
    assert(summary.includes(botText('he', 'voice.eventNotFound')), `the failure has no sentence of its own:\n${summary}`);
    assertClean(summary, 'the WhatsApp bulk summary');
  });

  await check('1: the Telegram bulk card lists each failure with a sentence, not a code or an English reason', async () => {
    const { setPendingBatch } = await import('../src/services/voice/bulk-confirmations');
    const callbacks = await import('../src/services/voice/callbacks');
    // One create succeeds, one fails: the partial summary names the failure
    providerScript.push({ success: true, eventId: 'ev-1' }, { success: false, error: 'NOT_FOUND', errorMessage: `Not a native calendar id: ${RAW_ID}` });
    await setPendingBatch('b1', {
      user: person(2) as never,
      transcription: 'x',
      intents: [
        { intent: 'create', confidence: 'high', event: { ...sampleEvent(), title: 'Dentist' } },
        { intent: 'create', confidence: 'high', event: { ...sampleEvent(), title: 'Haircut' } },
      ] as never,
    });
    await withLogs(() => callbacks.handleBulkCallback(TG_HE, 10, 'q', 'confirm', 'b1'));
    const card = lastEdit();
    assert(card.includes('Haircut'), `the failed event is not named:\n${card}`);
    assert(card.includes(botText('he', 'voice.eventNotFound')), `the failure has no sentence of its own:\n${card}`);
    assertClean(card, 'the bulk card');
  });

  await check('1: the Google provider answers a Hebrew repeat with HEBREW_REPEAT', async () => {
    const { googleProvider } = await import('../src/services/calendar-provider/google-provider');
    const start = new Date(Date.now() + DAY);
    const result = await withLogs(() => googleProvider.createEvent(
      person(1) as never,
      'primary',
      { title: 'Yahrzeit', startTime: start, endTime: start, hebrewRule: 'anniversary', hebrewAnchor: '2026-10-29' } as never
    ));
    assert(result.success === false && result.error === 'HEBREW_REPEAT', `got ${show(result)}`);
  });

  await check('1: the native provider answers a calendar id that is not native with NOT_FOUND on create, update and delete', async () => {
    const { nativeProvider } = await import('../src/services/calendar-provider/native-provider');
    const start = new Date(Date.now() + DAY);
    const user = person(1) as never;
    const created = await nativeProvider.createEvent(user, 'google-cal-id', { title: 'x', startTime: start, endTime: start });
    const updated = await nativeProvider.updateEvent(user, 'google-cal-id', 'e', { title: 'y' });
    const deleted = await nativeProvider.deleteEvent(user, 'google-cal-id', 'e');
    for (const [name, result] of [['create', created], ['update', updated], ['delete', deleted]] as [string, Row][]) {
      assert(result.success === false && result.error === 'NOT_FOUND', `${name}: got ${show(result)}`);
    }
  });
}

// ---- Fix 2 ----

async function fix2() {
  const { encrypt } = await import('../src/utils/encryption');
  const REVOKE = 'https://oauth2.googleapis.com/revoke';
  const GOOGLE_USER = 6;
  const revokes: { token: string | null; carried: boolean; stillThere: boolean }[] = [];
  /** Google's answer to a revoke: set by the check. */
  let answer: () => Response = () => new Response('{}', { status: 200 });
  const watchGoogle = () => {
    revokes.length = 0;
    fetchHandler = async (url, init) => {
      assert(url === REVOKE, `a request to ${url}`);
      revokes.push({
        token: new URLSearchParams(String(init?.body)).get('token'),
        carried: carried.includes(GOOGLE_USER),
        stillThere: DB.user.some(u => u.id === GOOGLE_USER),
      });
      return answer();
    };
  };
  const addGoogleUser = (token: string) => {
    DB.user.push(baseUser({ id: GOOGLE_USER, name: 'Tal', telegramId: BigInt(1006), language: 'en', googleRefreshToken: token ? encrypt(token) : '' }));
  };

  await check('2: the hard delete revokes the person\'s Google token at Google, after carrying out their copies and before the row goes', async () => {
    addGoogleUser('refresh-token-6');
    answer = () => new Response('{}', { status: 200 });
    watchGoogle();
    const { hardDeleteUser } = await import('../src/lib/user-moderation');
    await withLogs(() => hardDeleteUser(GOOGLE_USER, { admin: 1 }));
    assertSame(revokes, [{ token: 'refresh-token-6', carried: true, stillThere: true }], 'the revoke call (the token, the copies carried out first, the row still there)');
    assert(!DB.user.some(u => u.id === GOOGLE_USER), 'the person was not deleted');
    assertSame(captured, [], 'something was captured');
  });

  await check('2: the hard delete also revokes a token a merged-away account left on a copy link, as Disconnect Google does', async () => {
    addGoogleUser('refresh-token-6');
    DB.googleSyncLink = [
      { id: 'link-merged', userId: GOOGLE_USER, unlinkToken: encrypt('merged-away-token') },
      { id: 'link-plain', userId: GOOGLE_USER, unlinkToken: null },
      { id: 'link-other', userId: 99, unlinkToken: encrypt('someone-elses-token') },
    ];
    answer = () => new Response('{}', { status: 200 });
    watchGoogle();
    try {
      const { hardDeleteUser } = await import('../src/lib/user-moderation');
      await withLogs(() => hardDeleteUser(GOOGLE_USER, { admin: 1 }));
      assertSame(revokes.map(r => r.token).sort(), ['merged-away-token', 'refresh-token-6'], 'the tokens revoked');
    } finally {
      DB.googleSyncLink = [];
    }
  });

  await check('2: a revoke Google refuses is logged and captured, and the delete goes on', async () => {
    addGoogleUser('refresh-token-6');
    answer = () => new Response(JSON.stringify({ error: 'invalid_request' }), { status: 400 });
    watchGoogle();
    const { hardDeleteUser } = await import('../src/lib/user-moderation');
    await withLogs(() => hardDeleteUser(GOOGLE_USER, { admin: 1 }));
    assert(revokes.length === 1, `expected one revoke call, got ${revokes.length}`);
    assert(!DB.user.some(u => u.id === GOOGLE_USER), 'the person was not deleted after the revoke failed');
    assert(captured.some(c => c.startsWith('google-disconnect-revoke')), `not captured: ${show(captured)}`);
    assert(logs.some(l => l.includes('revoking a token failed') && l.includes(`user ${GOOGLE_USER}`)), `not logged: ${show(logs)}`);
    assert(logs.some(l => l.includes('[Moderation]') && l.includes('could not be revoked')), `the delete does not say it went on: ${show(logs)}`);
  });

  await check('2: a revoke that gets no answer at all is logged and captured, and the delete goes on', async () => {
    addGoogleUser('refresh-token-6');
    watchGoogle();
    const handler = fetchHandler;
    fetchHandler = async (url, init) => { await handler(url, init); throw new Error('socket hang up'); };
    const { hardDeleteUser } = await import('../src/lib/user-moderation');
    await withLogs(() => hardDeleteUser(GOOGLE_USER, { admin: 1 }));
    assert(!DB.user.some(u => u.id === GOOGLE_USER), 'the person was not deleted');
    assert(captured.some(c => c.startsWith('google-disconnect-revoke')), `not captured: ${show(captured)}`);
  });

  await check('2: a person with no Google token is deleted without any call to Google', async () => {
    addGoogleUser('');
    watchGoogle();
    const { hardDeleteUser } = await import('../src/lib/user-moderation');
    await withLogs(() => hardDeleteUser(GOOGLE_USER, { admin: 1 }));
    assertSame(revokes, [], 'a call to Google');
    assert(!DB.user.some(u => u.id === GOOGLE_USER), 'the person was not deleted');
  });

  await check('2: the hard delete marks the Google disconnect before it carries out the copies (a copy run under way stops), and a marker Redis refuses is logged and reported while the delete goes on', async () => {
    addGoogleUser('');
    deleteSteps.length = 0;
    markFails = false;
    const { hardDeleteUser } = await import('../src/lib/user-moderation');
    await withLogs(() => hardDeleteUser(GOOGLE_USER, 'self'));
    assertSame(deleteSteps, [`mark ${GOOGLE_USER}`, `carry ${GOOGLE_USER}`], 'the order');
    assert(!DB.user.some(u => u.id === GOOGLE_USER), 'the person was not deleted');
    addGoogleUser('');
    markFails = true;
    try {
      await withLogs(() => hardDeleteUser(GOOGLE_USER, 'self'));
    } finally {
      markFails = false;
    }
    assert(!DB.user.some(u => u.id === GOOGLE_USER), 'a refused marker stopped the delete');
    assert(captured.some(c => c.startsWith('google-sync-hard-delete-marker')), `not captured: ${show(captured)}`);
    assert(logs.some(l => l.includes('marking the Google disconnect failed') && l.includes(`user ${GOOGLE_USER}`)), `not logged: ${show(logs)}`);
  });

  await check('2: Disconnect Google uses the same exported call (one revoke path)', async () => {
    const source = fs.readFileSync(path.join(SRC, 'services/google-disconnect.ts'), 'utf8');
    assert(/export async function revokeGoogleToken\(/.test(source), 'revokeGoogleToken is not exported');
    assert(!/\brevokeToken\(/.test(source), 'google-disconnect.ts still has its own revokeToken');
    const moderation = fs.readFileSync(path.join(SRC, 'lib/user-moderation.ts'), 'utf8');
    assert(/revokeGoogleToken/.test(moderation), 'the hard delete does not use revokeGoogleToken');
  });
}

// ---- Fix 3 ----

const WA_PHONE = (id: number) => `+9725000010${String(id).padStart(2, '0')}`;
const TG_OF = (id: number) => 2000 + id;

/** A person with the channels asked for and the platform they saved. */
function addDelivery(id: number, saved: string, channels: { telegram: boolean; whatsapp: boolean }, o: Row = {}): void {
  DB.user.push(baseUser({
    id, name: `Person ${id}`, language: 'en', messagingPlatform: saved,
    telegramId: channels.telegram ? BigInt(TG_OF(id)) : null,
    whatsappPhone: channels.whatsapp ? WA_PHONE(id) : null,
    ...o,
  }));
}

async function runBatch(tomorrow = false) {
  const summary = await import('../src/services/telegram/summary');
  return withLogs(() => (tomorrow ? summary.sendTomorrowSummaryToAll({ filterByHour: true }) : summary.sendDailySummaryToAll({ filterByHour: true })));
}
const templatesTo = (chatId: string) => sentTo('whatsapp').filter(s => s.options?.whatsappTemplate && s.chatId === chatId);

async function fix3() {
  await check('3: deliveryPlatformFor narrows the saved platform to the channels the person has', async () => {
    const { deliveryPlatformFor } = await import('../src/lib/delivery-platform');
    const TG = { telegramId: 1n };
    const WA = { whatsappPhone: '+972500000001' };
    const BSUID = { whatsappBsuid: 'IL.abc' };
    const cases: [string, Row, string | null][] = [
      ['telegram', { ...TG }, 'telegram'], ['telegram', { ...TG, ...WA }, 'telegram'], ['telegram', { ...WA }, 'whatsapp'], ['telegram', { ...BSUID }, 'whatsapp'],
      ['whatsapp', { ...WA }, 'whatsapp'], ['whatsapp', { ...BSUID, ...TG }, 'whatsapp'], ['whatsapp', { ...TG }, 'telegram'], ['whatsapp', { ...TG, ...WA }, 'whatsapp'],
      ['all', { ...TG, ...WA }, 'all'], ['all', { ...TG, ...BSUID }, 'all'], ['all', { ...TG }, 'telegram'], ['all', { ...WA }, 'whatsapp'],
      ['telegram', {}, null], ['whatsapp', {}, null], ['all', {}, null],
      ['', { ...TG }, 'telegram'], ['', { ...WA }, 'whatsapp'], ['', { ...TG, ...WA }, 'telegram'],
      ['whatsapp', { telegramId: 0n, whatsappPhone: '', whatsappBsuid: null }, null],
    ];
    for (const [saved, channels, want] of cases) {
      assertSame(deliveryPlatformFor({ messagingPlatform: saved, ...channels }), want, `saved ${show(saved)} with ${show(channels)}`);
    }
    assertSame(deliveryPlatformFor({ telegramId: 5 }), 'telegram', 'no platform saved at all');
    assertSame(deliveryPlatformFor({ messagingPlatform: null, whatsappPhone: '+1' }), 'whatsapp', 'null platform, WhatsApp only');
  });

  await check('3: platformAvailable accepts only a platform whose every channel the person has', async () => {
    const { platformAvailable } = await import('../src/lib/delivery-platform');
    const both = { telegramId: 1n, whatsappPhone: '+1' };
    const tgOnly = { telegramId: 1n };
    const waOnly = { whatsappBsuid: 'IL.x' };
    const cases: [unknown, Row, boolean][] = [
      ['telegram', both, true], ['whatsapp', both, true], ['all', both, true],
      ['telegram', tgOnly, true], ['whatsapp', tgOnly, false], ['all', tgOnly, false],
      ['telegram', waOnly, false], ['whatsapp', waOnly, true], ['all', waOnly, false],
      ['sms', both, false], ['', both, false], [undefined, both, false], [7, both, false],
    ];
    for (const [platform, user, want] of cases) assertSame(platformAvailable(platform, user), want, `${show(platform)} for ${show(user)}`);
  });

  await check('3: a scheduled summary reaches a Telegram person whose saved platform is whatsapp (generated once, counted once, marked sent)', async () => {
    addDelivery(11, 'whatsapp', { telegram: true, whatsapp: false });
    scheduled = [11];
    const result = await runBatch();
    assertSame(sentTo('telegram').filter(s => s.method === 'sendMessage').map(s => [s.chatId, s.text]), [[TG_OF(11), 'AI summary']], 'the Telegram text');
    assertSame(sentTo('whatsapp'), [], 'a WhatsApp send to a person with no WhatsApp');
    assertSame(generated.length, 1, 'summaries generated');
    assertSame(usage, ['11:textSummaries'], 'usage counted');
    assertSame(marks, [{ userId: 11, type: 'daily' }], 'the dedup mark');
    assert(result.processed === 1, `processed ${result.processed}`);
  });

  await check('3: a scheduled summary reaches a WhatsApp person whose saved platform is telegram, as the tap-to-open template alone (not generated, not counted)', async () => {
    addDelivery(12, 'telegram', { telegram: false, whatsapp: true });
    scheduled = [12];
    const result = await runBatch();
    // The summary template, its button the summary command with the day (smoke-bug-batch-commands pins which day)
    const sentTemplates = templatesTo(WA_PHONE(12)).map(s => s.options?.whatsappTemplate as Row);
    assert(sentTemplates.length === 1 && /^zehayom_summary_(en|he|ru)$/.test(String(sentTemplates[0].name)) && /^summary \d{4}-\d{2}-\d{2}$/.test(String(sentTemplates[0].buttonPayload)), `the template: ${show(sentTemplates)}`);
    assertSame(generated, [], 'the summary was generated');
    assertSame(usage, [], 'a summary was counted');
    assertSame(sentTo('telegram'), [], 'a Telegram send to a person with no Telegram');
    assertSame(marks, [{ userId: 12, type: 'daily' }], 'the dedup mark');
    assert(result.processed === 1, `processed ${result.processed}`);
  });

  await check('3: "all" with one channel delivers on that channel; with both it is unchanged (Telegram text and the WhatsApp template); a saved "telegram" with both stays Telegram only', async () => {
    addDelivery(13, 'all', { telegram: true, whatsapp: false });
    addDelivery(14, 'all', { telegram: false, whatsapp: true });
    addDelivery(15, 'telegram', { telegram: true, whatsapp: true });
    addDelivery(16, 'all', { telegram: true, whatsapp: true });
    scheduled = [13, 14, 15, 16];
    const result = await runBatch();
    const texts = sentTo('telegram').filter(s => s.method === 'sendMessage').map(s => s.chatId).sort();
    assertSame(texts, [TG_OF(13), TG_OF(15), TG_OF(16)].sort(), 'who got a Telegram text');
    const templates = sentTo('whatsapp').filter(s => s.options?.whatsappTemplate).map(s => s.chatId).sort();
    assertSame(templates, [WA_PHONE(14), WA_PHONE(16)].sort(), 'who got the WhatsApp template');
    assertSame(generated.length, 3, 'summaries generated (not for the WhatsApp-only person)');
    assertSame(usage.sort(), ['13:textSummaries', '15:textSummaries', '16:textSummaries'], 'usage counted');
    assert(result.processed === 4, `processed ${result.processed}`);
  });

  await check('3: a person with neither Telegram nor WhatsApp gets nothing, costs no generation, and is skipped with a log line', async () => {
    addDelivery(17, 'whatsapp', { telegram: false, whatsapp: false });
    scheduled = [17];
    const result = await runBatch();
    assertSame(sent.length, 0, 'sends');
    assertSame(generated, [], 'generated');
    assertSame(marks, [], 'marked');
    assert(result.processed === 0, `processed ${result.processed}`);
    assert(logs.some(l => l.includes('Skipping user 17') && l.includes('no Telegram and no WhatsApp')), `no log line: ${show(logs.slice(-6))}`);
  });

  await check('3: routeTextMessage with no platform given follows the narrowed platform (a saved whatsapp with only Telegram still gets the text)', async () => {
    addDelivery(18, 'whatsapp', { telegram: true, whatsapp: false });
    const { routeTextMessage } = await import('../src/services/telegram/summary');
    const { getUserById } = await import('../src/services/user-service');
    const user = (await getUserById(18))!;
    await withLogs(() => routeTextMessage(user.telegramId!, 'hello', user));
    assertSame(sentTo('telegram').filter(s => s.method === 'sendMessage').map(s => [s.chatId, s.text]), [[TG_OF(18), 'hello']], 'the Telegram send');
    addDelivery(19, 'telegram', { telegram: false, whatsapp: true });
    sent.length = 0;
    const waUser = (await getUserById(19))!;
    await withLogs(() => routeTextMessage(WA_PHONE(19), 'hello', waUser));
    assertSame(sentTo('whatsapp').map(s => [s.chatId, s.text]), [[WA_PHONE(19), 'hello']], 'the WhatsApp send');
  });

  await check('3: the inviter is told of an accepted invitation on the channel they have (a saved telegram with only WhatsApp)', async () => {
    addDelivery(20, 'telegram', { telegram: false, whatsapp: true });
    const { notifyInviterOfAccept } = await import('../src/services/telegram/pair-handler');
    await withLogs(() => notifyInviterOfAccept(20, 'Dana'));
    assertSame(templatesTo(WA_PHONE(20)).length, 1, 'the WhatsApp template to the inviter');
    assertSame(sentTo('telegram'), [], 'a Telegram send');
  });

  await check('3: /api/settings refuses a platform the person does not have with 400 platform_unavailable, writes nothing and logs it; a platform they have is saved', async () => {
    const { POST } = await import('../app/api/settings/route');
    const post = async (userId: number, body: Row) => {
      const request = new Request(`https://famcal.test/api/settings?user_id=${userId}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const response = await withLogs(() => POST(request as never));
      return { status: response.status, body: (await response.json()) as Row };
    };
    addDelivery(21, 'telegram', { telegram: true, whatsapp: false });
    addDelivery(22, 'whatsapp', { telegram: false, whatsapp: true });
    addDelivery(23, 'all', { telegram: true, whatsapp: true });
    const refused: [number, string][] = [[21, 'whatsapp'], [21, 'all'], [22, 'telegram'], [22, 'all'], [21, 'sms']];
    for (const [id, platform] of refused) {
      logs.length = 0;
      const answer = await post(id, { messagingPlatform: platform, weatherEnabled: true });
      assertSame([answer.status, answer.body], [400, { error: 'platform_unavailable' }], `${id} asking for ${platform}`);
      assert(DB.user.find(u => u.id === id)!.weatherEnabled === false, `${id} asking for ${platform}: the rest of the request was saved`);
      assert(logs.some(l => l.includes(`user ${id} asked for platform`) && l.includes('refused')), `${id} asking for ${platform}: no log line: ${show(logs)}`);
    }
    for (const [id, platform] of [[21, 'telegram'], [22, 'whatsapp'], [23, 'all'], [23, 'whatsapp'], [23, 'telegram']] as [number, string][]) {
      const answer = await post(id, { messagingPlatform: platform });
      assertSame([answer.status, answer.body], [200, { success: true }], `${id} asking for ${platform}`);
      assertSame(DB.user.find(u => u.id === id)!.messagingPlatform, platform, `${id}: the saved platform`);
    }
    // A save that sends no platform leaves the saved one alone, whatever it is
    const quiet = await post(21, { weatherEnabled: true });
    assertSame(quiet.status, 200, 'a save with no platform');
  });

  await check('3: the Settings page gets the platform the summaries really go to, and the choice only for a person with both channels', async () => {
    const { loadPageData } = await import('../src/lib/page-data');
    const open = async (id: number) => {
      const user = (await (await import('../src/services/user-service')).getUserById(id))!;
      const page = await withLogs(() => loadPageData('settings', user, id, 'en'));
      assert(page.kind === 'props', `the page: ${show(page)}`);
      const props = page.props as { currentSettings: { messagingPlatform: string }; bothChannels: boolean };
      return { platform: props.currentSettings.messagingPlatform, both: props.bothChannels };
    };
    addDelivery(24, 'whatsapp', { telegram: true, whatsapp: false });
    addDelivery(25, 'telegram', { telegram: false, whatsapp: true });
    addDelivery(26, 'all', { telegram: true, whatsapp: true });
    addDelivery(27, 'whatsapp', { telegram: true, whatsapp: true });
    assertSame(await open(24), { platform: 'telegram', both: false }, 'saved whatsapp, only Telegram');
    assertSame(await open(25), { platform: 'whatsapp', both: false }, 'saved telegram, only WhatsApp');
    assertSame(await open(26), { platform: 'all', both: true }, 'both channels, saved all');
    assertSame(await open(27), { platform: 'whatsapp', both: true }, 'both channels, saved whatsapp');
  });
}

// ---- Fix 4 ----

const GOOGLE_KIDS = 'kids-calendar-id@group.calendar.google.com';

async function fix4() {
  /** A "Yes" tap on the kid-name question for a Google calendar, for the person (Telegram) with the calendars asked for. */
  const yes = async (userId: number, language: Lang, chosen: Row[]) => {
    const row = DB.user.find(u => u.id === userId)!;
    Object.assign(row, { language, googleRefreshToken: 'google-token', calendarSource: 'GOOGLE', calendarAssignments: chosen });
    await redisImpl.set(REDIS_KEYS.kidNamePending('k1'), { name: 'Noam', calendarId: GOOGLE_KIDS, userId });
    const { handleKidNameCallback } = await import('../src/services/kid-name-callbacks');
    await withLogs(() => handleKidNameCallback(Number(row.telegramId), 10, 'q', 'kidname_yes', 'k1'));
    return { card: lastEdit(), toast: toasts[toasts.length - 1] ?? '', assignments: DB.user.find(u => u.id === userId)!.calendarAssignments as Row[] };
  };
  const other: Row = { calendarId: 'someone-else@gmail.com', labels: ['yours'], name: 'Work', color: '#039BE5' };

  for (const [lang, id] of [['he', 2], ['ru', 3], ['en', 1]] as [Lang, number][]) {
    await check(`4: ${lang}: a "Yes" for a Google calendar that is no longer chosen says nothing was added, writes nothing and names no id`, async () => {
      const before = JSON.stringify([other]);
      const { card, toast, assignments } = await yes(id, lang, [other]);
      assertSame(card, botText(lang, 'kidNameDetection.calendarGone'), 'the card');
      assert(!card.includes(GOOGLE_KIDS) && !toast.includes(GOOGLE_KIDS), `the calendar's id is shown: ${card} / ${toast}`);
      assertSame(toast, botText(lang, 'kidNameDetection.calendarGone'), 'the toast does not claim a rule');
      assertSame(JSON.stringify(assignments), before, 'the calendars were written');
      assert(logs.some(l => l.includes('[KidName]') && l.includes('no longer chosen')), `no log line: ${show(logs)}`);
    });
  }

  await check('4: a "Yes" for a FamCal calendar deleted since the question says nothing was added; one that is a partner\'s gets a plain thanks', async () => {
    const { encodeCalendarId } = await import('../src/services/native-calendar/event-store');
    const row = DB.user.find(u => u.id === 1)!;
    Object.assign(row, { language: 'en' });
    const kept = DB.nativeCalendar;
    DB.nativeCalendar = [
      { id: 'cal-deleted', ownerUserId: 1, isDeleted: true, labels: ['kids'], personName: null, name: 'Kids', rules: [] },
      { id: 'cal-partner', ownerUserId: 42, isDeleted: false, labels: ['kids'], personName: null, name: 'Their kids', rules: [] },
    ];
    try {
      const { handleKidNameCallback } = await import('../src/services/kid-name-callbacks');
      for (const [cuid, want] of [['cal-deleted', 'kidNameDetection.calendarGone'], ['cal-partner', 'kidNameDetection.declined']] as const) {
        await redisImpl.set(REDIS_KEYS.kidNamePending('k1'), { name: 'Noam', calendarId: encodeCalendarId(cuid), userId: 1 });
        await withLogs(() => handleKidNameCallback(Number(row.telegramId), 10, 'q', 'kidname_yes', 'k1'));
        assertSame(lastEdit(), botText('en', want), cuid);
      }
      assert(DB.nativeCalendar.every(c => (c.rules as unknown[]).length === 0 && !c.personName), 'a calendar was written');
    } finally {
      DB.nativeCalendar = kept;
    }
  });

  await check('4: a calendar name with HTML characters is escaped in the answer, so Telegram accepts the edit', async () => {
    const kids: Row = { calendarId: GOOGLE_KIDS, labels: ['kids'], name: 'Kids & <Family>', color: '#33B679' };
    const { card } = await yes(1, 'en', [other, kids]);
    assertSame(card, 'Added a rule to Kids &amp; &lt;Family&gt;: "Noam is my child"', 'the card');
  });

  await check('4: a "Yes" for a calendar that is still chosen adds the rule and names the calendar by its name, never its id', async () => {
    const kids: Row = { calendarId: GOOGLE_KIDS, labels: ['kids'], name: 'Kids', color: '#33B679' };
    const { card, assignments } = await yes(1, 'en', [other, kids]);
    assertSame(card, 'Added a rule to Kids: "Noam is my child"', 'the card');
    assert(!card.includes(GOOGLE_KIDS), `the calendar's id is shown: ${card}`);
    assertSame(assignments.find(a => a.calendarId === GOOGLE_KIDS)?.rules, ['Noam is my child'], 'the rule saved on the calendar');
    assertSame(assignments.find(a => a.calendarId === other.calendarId)?.rules, undefined, 'the other calendar was changed');
  });
}

// ---- Fix 5 ----

async function fix5() {
  const call = async (headers: Record<string, string>) => {
    const { GET } = await import('../app/api/set-menu-button/route');
    const response = await withLogs(() => GET(new Request('https://famcal.test/api/set-menu-button', { headers }) as never));
    return { status: response.status, body: (await response.json()) as Row };
  };
  const secret = process.env.CRON_SECRET;
  assert(secret, 'this smoke needs the fake CRON_SECRET of the runner');

  await check('5: /api/set-menu-button without the secret answers 401, logs the refusal and leaves the bot\'s menu button alone', async () => {
    const refused: Record<string, string>[] = [{}, { authorization: 'Bearer wrong-secret' }, { authorization: secret }, { authorization: 'Bearer ' }, { authorization: 'Basic abc' }];
    for (const headers of refused) {
      logs.length = 0;
      const answer = await call(headers);
      assertSame([answer.status, answer.body], [401, { error: 'Unauthorized' }], `with ${show(headers)}`);
      assert(logs.some(l => l.includes('[set-menu-button]') && l.includes('Refused')), `${show(headers)}: no log line: ${show(logs)}`);
    }
    assertSame(menuButtonCalls, [], 'the menu button was set without the secret');
  });

  await check('5: /api/set-menu-button with the secret sets the default menu button once', async () => {
    const answer = await call({ authorization: `Bearer ${secret}` });
    assert(answer.status === 200 && answer.body.success === true, `got ${show(answer)}`);
    assert(menuButtonCalls.length === 1, `expected one call, got ${menuButtonCalls.length}`);
  });

  await check('5: a CRON_SECRET that is not set opens nothing, not even for an empty Bearer', async () => {
    process.env.CRON_SECRET = '';
    try {
      const unset: Record<string, string>[] = [{ authorization: 'Bearer ' }, { authorization: 'Bearer anything' }, {}];
      for (const headers of unset) {
        assertSame((await call(headers)).status, 401, `with ${show(headers)} and no secret set`);
      }
      assertSame(menuButtonCalls, [], 'the menu button was set');
    } finally {
      process.env.CRON_SECRET = secret;
    }
  });

  await check("5: a failure answers 500 without Telegram's words or the error object, and is captured", async () => {
    menuButtonFails = true;
    const answer = await call({ authorization: `Bearer ${secret}` });
    assertSame(answer.status, 500, 'status');
    assert(!JSON.stringify(answer.body).includes('secret-detail-from-telegram') && !('details' in answer.body) && !('message' in answer.body), `the 500 body echoes the error: ${show(answer.body)}`);
    assert(captured.some(c => c.startsWith('set-menu-button')), `not captured: ${show(captured)}`);
  });
}

// ---- Fix 6 ----

async function fix6() {
  const seedCalendars = () => {
    DB.user.find(u => u.id === 1)!.pairingId = 'pair1';
    DB.user.find(u => u.id === 2)!.pairingId = 'pair1';
    DB.pairing = [{ id: 'pair1', status: 'ACTIVE', inviterUserId: 1, inviteeUserId: 2 }];
    const base = { isDeleted: false, createdAt: new Date('2026-01-01T00:00:00Z'), updatedAt: new Date('2026-01-01T00:00:00Z') };
    DB.nativeCalendar = [
      { id: 'cA', ownerUserId: 1, name: 'Noa', color: '#E67C73', labels: ['primary', 'yours'], rules: ['Dentist is always Tuesday'], personName: null, personEnglishName: null, personGender: null, privacy: 'SHARED_EDITOR', ...base },
      { id: 'cB', ownerUserId: 2, name: "Dana's kids", color: '#33B679', labels: ['kids', 'spouse'], rules: ['Noam is my child'], personName: 'נועם', personEnglishName: 'Noam', personGender: 'male', privacy: 'SHARED_VIEWER', ...base },
      { id: 'cC', ownerUserId: 2, name: 'Dana private', color: '#8E24AA', labels: ['birthdays'], rules: ['secret'], personName: 'Secret', personEnglishName: 'Secret', personGender: 'female', privacy: 'PRIVATE', ...base },
    ];
  };
  const TRIMMED = { labels: [], rules: [], personName: null, personEnglishName: null, personGender: null };
  const PRIVATE_FIELDS = ['labels', 'rules', 'personName', 'personEnglishName', 'personGender'] as const;
  const pick = (row: Row, keys: readonly string[]) => Object.fromEntries(keys.map(k => [k, row[k] ?? null]));

  /** The same calendars as two readers see them: the API's list and the Calendars page's own data. */
  const views = async (viewerId: number) => {
    const { GET } = await import('../app/api/native-calendars/route');
    const response = await withLogs(() => GET(new Request(`https://famcal.test/api/native-calendars?user_id=${viewerId}`) as never));
    assert(response.status === 200, `the API answered ${response.status}`);
    const api = ((await response.json()) as { calendars: Row[] }).calendars;
    const { loadPageData } = await import('../src/lib/page-data');
    const user = (await (await import('../src/services/user-service')).getUserById(viewerId))!;
    const page = await withLogs(() => loadPageData('calendars', user, viewerId, user.language ?? 'en'));
    assert(page.kind === 'props', `the page: ${show(page)}`);
    return { api, page: (page.props as unknown as { initialCalendars: Row[] }).initialCalendars };
  };

  await check("6: a partner's calendar reaches the viewer without labels, rules or the person's name, English name and gender, in the API and on the page", async () => {
    seedCalendars();
    for (const [name, rows] of Object.entries(await views(1))) {
      const partner = rows.find(r => r.rawId === 'cB');
      assert(partner, `${name}: the partner's calendar is missing from ${show(rows.map(r => r.rawId))}`);
      assertSame(pick(partner, PRIVATE_FIELDS), TRIMMED, `${name}: the partner's private fields`);
      assert(!JSON.stringify(partner).includes('Noam') && !JSON.stringify(partner).includes('נועם'), `${name}: the child's name is in the payload: ${show(partner)}`);
      assertSame(
        { rawId: partner.rawId, name: partner.name, color: partner.color, privacy: partner.privacy, ownerUserId: partner.ownerUserId, isOwner: partner.isOwner },
        { rawId: 'cB', name: "Dana's kids", color: '#33B679', privacy: 'SHARED_VIEWER', ownerUserId: 2, isOwner: false },
        `${name}: the partner's calendar keeps its name, colour, access and owner`
      );
      assert(!rows.some(r => r.rawId === 'cC'), `${name}: the partner's PRIVATE calendar is listed`);
    }
  });

  await check("6: the viewer's own calendar keeps everything, and each partner sees the other trimmed", async () => {
    seedCalendars();
    const noa = await views(1);
    for (const [name, rows] of Object.entries(noa)) {
      const own = rows.find(r => r.rawId === 'cA')!;
      assertSame(pick(own, PRIVATE_FIELDS), { labels: ['primary', 'yours'], rules: ['Dentist is always Tuesday'], personName: null, personEnglishName: null, personGender: null }, `${name}: Noa's own calendar`);
      assert(own.isOwner === true, `${name}: not marked as hers`);
    }
    const dana = await views(2);
    for (const [name, rows] of Object.entries(dana)) {
      assertSame(pick(rows.find(r => r.rawId === 'cB')!, PRIVATE_FIELDS), { labels: ['kids', 'spouse'], rules: ['Noam is my child'], personName: 'נועם', personEnglishName: 'Noam', personGender: 'male' }, `${name}: Dana's own calendar`);
      assertSame(pick(rows.find(r => r.rawId === 'cA')!, PRIVATE_FIELDS), TRIMMED, `${name}: Noa's calendar as Dana sees it`);
      assert(rows.some(r => r.rawId === 'cC' && r.isOwner === true), `${name}: Dana's own private calendar is missing`);
    }
  });

  await check("6: the API still names a partner's calendar for the screens that read it (id, rawId, createdAt)", async () => {
    seedCalendars();
    const partner = (await views(1)).api.find(r => r.rawId === 'cB')!;
    assert(typeof partner.id === 'string' && partner.id.includes('cB'), `id ${show(partner.id)}`);
    assert(typeof partner.createdAt === 'string', `createdAt ${show(partner.createdAt)}`);
  });
}

// ---- Fix 7 ----

async function fix7() {
  /** Telegram ids are 3000 + the database id here, so the fake bot can name whose payment was refunded. */
  const subscriptionOf = (userId: number) => DB.subscription.find(r => r.userId === userId)!;
  const paymentOf = (id: string) => DB.payment.find(r => r.id === id)!;
  const ago = (days: number) => new Date(Date.now() - days * DAY);
  const seedPayers = () => {
    // 2: Dana (he) paid Basic 8 days ago, then Pro 3 days ago (the Pro payment funds the month);
    // 3: Olga (ru) is on Basic from a payment 20 days ago;
    // 1: Noa is on a free Pro gift given over an old payment that left its charge id on the row; 5: Yael has never paid
    for (const user of DB.user) if (user.telegramId != null) user.telegramId = BigInt(3000 + Number(user.id));
    DB.subscription = [
      { id: 's2', userId: 2, plan: 'PRO', status: 'ACTIVE', telegramPaymentChargeId: 'charge-dana', currentPeriodStart: ago(3), currentPeriodEnd: new Date(Date.now() + 27 * DAY), cancelAtPeriodEnd: false, compedBy: null, compedAt: null, compReason: null, trialEndsAt: ago(20) },
      { id: 's3', userId: 3, plan: 'BASIC', status: 'ACTIVE', telegramPaymentChargeId: 'charge-olga', currentPeriodStart: ago(20), currentPeriodEnd: new Date(Date.now() + 10 * DAY), cancelAtPeriodEnd: false, compedBy: null, compedAt: null, compReason: null, trialEndsAt: ago(40) },
      { id: 's1', userId: 1, plan: 'PRO', status: 'ACTIVE', telegramPaymentChargeId: 'charge-old', currentPeriodStart: ago(2), currentPeriodEnd: null, cancelAtPeriodEnd: false, compedBy: 9, compedAt: new Date(), compReason: 'pilot', trialEndsAt: ago(20) },
    ];
    const payment = (id: string, userId: number, charge: string, plan: string, amount: number, paid: Date, refundedAt: Date | null = null) =>
      ({ id, userId, telegramPaymentChargeId: charge, plan, amount, currency: 'XTR', paidAt: paid, periodStart: paid, periodEnd: new Date(paid.getTime() + 30 * DAY), refundedAt, createdAt: paid });
    DB.payment = [
      payment('p-dana-basic', 2, 'charge-dana-basic', 'BASIC', 2500, ago(8)),
      payment('p-dana', 2, 'charge-dana', 'PRO', 5000, ago(3)),
      payment('p-olga', 3, 'charge-olga', 'BASIC', 2500, ago(20)),
      payment('p-noa-old', 1, 'charge-old', 'PRO', 5000, ago(60)),
      payment('p-noa-refunded', 1, 'charge-noa-refunded', 'PRO', 5000, ago(5), ago(4)),
    ];
    // The people's zones, as the cache holds them (the refund's message names the payment's day in it)
    for (const id of [1, 2, 3, 5]) redisStore.set(REDIS_KEYS.userTimezone(id), 'Asia/Jerusalem');
  };
  const refund = async (userId: number, paymentId: unknown, body: Row = {}) => {
    const { POST } = await import('../app/api/admin/subscription/route');
    const request = new Request('https://famcal.test/api/admin/subscription', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData: 'x', user_id: userId, action: 'refund', payment_id: paymentId, ...body }) });
    const response = await withLogs(() => POST(request as never));
    return { status: response.status, body: (await response.json()) as Row };
  };
  const unchanged = (before: Row) => assertSame(JSON.stringify({ subscription: DB.subscription, payment: DB.payment }), JSON.stringify(before), 'the database changed');
  const snapshot = () => JSON.parse(JSON.stringify({ subscription: DB.subscription, payment: DB.payment }));
  const refundedActivity = () => tracked.filter(t => t.action === 'subscription_refunded');
  /** Telegram refuses the way node-telegram-bot-api 2.x reports it: a TelegramApiError with the Bot API's description. */
  const refusal = (description: string, statusCode = 400) => tgRefused(statusCode, `Bad Request: ${description}`);
  const toPerson = () => sentTo('telegram').filter(s => s.method === 'sendMessage').map(s => [s.chatId, s.text]);
  const { paymentDay } = await import('../src/lib/plan-disclosure');
  const earlierText = (lang: Lang, plan: 'basic' | 'pro', paid: Date) =>
    botText(lang, 'subscription.refundedEarlier').replace('{plan}', FILES[lang].subscription.plans[plan].name).replace('{date}', paymentDay(paid, 'Asia/Jerusalem', lang));

  await check("7: refunding the payment that funds the month asks Telegram with the person's Telegram id and that payment's charge id, and only when Telegram agrees marks it refunded and ends the plan (FREE / EXPIRED, charge id and period cleared), clears the access cache, records it and tells the person in their language; the earlier payment is untouched", async () => {
    seedPayers();
    const answer = await refund(2, 'p-dana');
    assertSame([answer.status, answer.body], [200, { success: true }], 'the answer');
    assertSame(botCalls.map(c => [c.method, c.params]), [['refundStarPayment', { user_id: 3002, telegram_payment_charge_id: 'charge-dana' }]], 'the call to Telegram');
    assertSame(botCalls[0].planAtCall, 'PRO', 'the plan when Telegram was asked: the database changes only after Telegram agreed');
    const row = subscriptionOf(2);
    assertSame([row.plan, row.status, row.telegramPaymentChargeId, row.currentPeriodStart, row.currentPeriodEnd, row.cancelAtPeriodEnd, row.compedBy], ['FREE', 'EXPIRED', null, null, null, false, null], 'the subscription after');
    assert(paymentOf('p-dana').refundedAt instanceof Date, `the payment is not marked refunded: ${show(paymentOf('p-dana'))}`);
    assertSame(paymentOf('p-dana-basic').refundedAt, null, 'the earlier payment was marked');
    for (const feature of ['text_summary', 'voice_summary', 'reminders', 'voice_events', 'calendars', 'google_sync', 'ask_in_chat']) {
      assert(redisDeletes.includes(REDIS_KEYS.featureAccess(2, feature)), `the ${feature} access cache was not cleared: ${show(redisDeletes)}`);
    }
    assertSame(refundedActivity().map(t => [t.userId, t.metadata?.admin_id, t.metadata?.plan, t.metadata?.ended_plan]), [[2, ADMIN_ID, 'PRO', true]], 'the activity row');
    assertSame(toPerson(), [[3002, botText('he', 'subscription.refunded')]], 'the message to the person');
    assertSame(captured, [], 'something was captured');
    assert(subscriptionOf(3).plan === 'BASIC' && subscriptionOf(3).telegramPaymentChargeId === 'charge-olga', 'another person\'s subscription changed');
  });

  await check('7: refunding an earlier payment (Basic, 8 days ago, while Pro funds the month) refunds that charge, marks that payment only, leaves the plan as it is, and tells the person which payment was refunded', async () => {
    seedPayers();
    const before = JSON.parse(JSON.stringify(subscriptionOf(2)));
    const answer = await refund(2, 'p-dana-basic');
    assertSame([answer.status, answer.body], [200, { success: true }], 'the answer');
    assertSame(botCalls.map(c => c.params), [{ user_id: 3002, telegram_payment_charge_id: 'charge-dana-basic' }], 'the call to Telegram');
    assertSame(JSON.stringify(subscriptionOf(2)), JSON.stringify(before), 'the plan changed');
    assert(paymentOf('p-dana-basic').refundedAt instanceof Date && paymentOf('p-dana').refundedAt === null, `the payments: ${show(DB.payment.filter(p => p.userId === 2))}`);
    assertSame(refundedActivity().map(t => [t.userId, t.metadata?.plan, t.metadata?.ended_plan]), [[2, 'BASIC', false]], 'the activity row');
    assertSame(toPerson(), [[3002, earlierText('he', 'basic', paymentOf('p-dana-basic').paidAt)]], 'the message to the person');
    assert(!redisDeletes.some(k => k.startsWith('feature:access:2:')), `the access cache was cleared for an unchanged plan: ${show(redisDeletes)}`);
  });

  await check('7: the person is told in Russian too, and a payment older than 14 days is refundable by the route (Telegram decides; the panel offers 14 days)', async () => {
    seedPayers();
    const answer = await refund(3, 'p-olga');
    assertSame([answer.status, answer.body], [200, { success: true }], 'the answer');
    assertSame(toPerson(), [[3003, botText('ru', 'subscription.refunded')]], 'the message to the person');
  });

  await check("7: a refusal from Telegram (a charge it can't refund) answers 409 REFUND_REFUSED, logs Telegram's description, changes nothing in the database and tells the person nothing", async () => {
    seedPayers();
    const before = snapshot();
    telegramRefund = () => { throw refusal('CHARGE_NOT_FOUND'); };
    const answer = await refund(2, 'p-dana');
    assertSame([answer.status, answer.body], [409, { error: 'REFUND_REFUSED' }], 'the answer');
    unchanged(before);
    assertSame(refundedActivity(), [], 'an activity row was written');
    assertSame(toPerson(), [], 'the person was told');
    assert(logs.some(l => l.includes('CHARGE_NOT_FOUND')), `Telegram's description is not in the log: ${show(logs)}`);
  });

  await check('7: "already refunded" (a refund whose recording never happened: a lost answer, a failed second step) marks the payment and ends the plan now, as a success, so tapping Refund again finishes it', async () => {
    seedPayers();
    telegramRefund = () => { throw refusal('CHARGE_ALREADY_REFUNDED'); };
    const answer = await refund(2, 'p-dana');
    assertSame([answer.status, answer.body], [200, { success: true }], 'the answer');
    const row = subscriptionOf(2);
    assertSame([row.plan, row.status, row.telegramPaymentChargeId], ['FREE', 'EXPIRED', null], 'the subscription after');
    assert(paymentOf('p-dana').refundedAt instanceof Date, 'the payment is not marked');
    assertSame(refundedActivity().map(t => t.userId), [2], 'the activity row');
    assertSame(toPerson().map(([, text]) => text), [botText('he', 'subscription.refunded')], 'the person is told');
  });

  await check('7: two admins refunding the same payment at once: the second finds it refunded and recorded, and answers success without telling the person again', async () => {
    seedPayers();
    telegramRefund = () => {
      // The other admin's refund finishes in between: Telegram refunded once, the payment is marked, the plan ended
      Object.assign(paymentOf('p-dana'), { refundedAt: new Date() });
      Object.assign(subscriptionOf(2), { plan: 'FREE', status: 'EXPIRED', telegramPaymentChargeId: null });
      throw refusal('CHARGE_ALREADY_REFUNDED');
    };
    const answer = await refund(2, 'p-dana');
    assertSame([answer.status, answer.body], [200, { success: true }], 'the answer');
    assertSame(toPerson(), [], 'the person was told twice');
    assertSame(refundedActivity(), [], 'a second activity row');
    assertSame(captured, [], 'a false alarm went to Sentry');
  });

  await check('7: a payment the database already holds as refunded (a panel that was not reloaded) answers success and asks Telegram nothing', async () => {
    seedPayers();
    const before = snapshot();
    const answer = await refund(1, 'p-noa-refunded');
    assertSame([answer.status, answer.body], [200, { success: true }], 'the answer');
    assertSame(botCalls, [], 'Telegram was asked');
    unchanged(before);
    assertSame(toPerson(), [], 'the person was told');
  });

  await check('7: a rate limit or a Telegram server error is a failure to try again (500), not a refusal, and changes nothing', async () => {
    for (const statusCode of [429, 502]) {
      seedPayers();
      const before = snapshot();
      telegramRefund = () => { throw refusal('Too Many Requests: retry after 5', statusCode); };
      const answer = await refund(2, 'p-dana');
      assertSame(answer.status, 500, `status for ${statusCode}`);
      unchanged(before);
    }
  });

  await check('7: any other failure (Telegram unreachable) answers 500, changes nothing, is captured, and never logs the bot token', async () => {
    seedPayers();
    const before = snapshot();
    const token = process.env.TELEGRAM_BOT_TOKEN as string;
    telegramRefund = () => { throw tgNoAnswer('refundStarPayment', `getaddrinfo ENOTFOUND https://api.telegram.org/bot${token}/refundStarPayment`); };
    const answer = await refund(2, 'p-dana');
    assertSame(answer.status, 500, 'status');
    assert(!JSON.stringify(answer.body).includes(token), 'the token is in the answer');
    unchanged(before);
    assert(captured.some(c => c.startsWith('admin-refund')), `not captured: ${show(captured)}`);
    assert(logs.some(l => l.includes('[admin-refund]')), `not logged: ${show(logs)}`);
    assert(!logs.some(l => l.includes(token)) && !reported.some(r => r.includes(token)), 'the token is in a log or in Sentry');
  });

  await check("7: no payment to refund (an unknown payment, another person's payment, no payment named, no Telegram id, no such person) answers 409 NO_PAYMENT, 400 or 404 and never reaches Telegram", async () => {
    seedPayers();
    assertSame([(await refund(2, 'p-nope')).status, (await refund(2, 'p-nope')).body], [409, { error: 'NO_PAYMENT' }], 'an unknown payment');
    assertSame((await refund(2, 'p-olga')).body, { error: 'NO_PAYMENT' }, "another person's payment");
    assertSame((await refund(5, 'p-dana')).body, { error: 'NO_PAYMENT' }, 'a person who never paid, naming someone else\'s payment');
    assertSame((await refund(2, undefined)).status, 400, 'no payment named');
    assertSame((await refund(2, 42)).status, 400, 'a payment id that is not a string');
    DB.user.find(u => u.id === 2)!.telegramId = null;
    assertSame((await refund(2, 'p-dana')).body, { error: 'NO_PAYMENT' }, 'a person with no Telegram id');
    assertSame((await refund(999, 'p-dana')).status, 404, 'no such person');
    assertSame(botCalls, [], 'Telegram was asked');
  });

  await check('7: recordRefund itself marks a payment once (a second call records nothing), ends the plan only for the payment that funds the month, never for a free gift that kept an old charge id, and leaves the rest as it is', async () => {
    seedPayers();
    const { recordRefund } = await import('../src/services/subscription-service');
    const gift = JSON.parse(JSON.stringify(subscriptionOf(1)));
    const first = await withLogs(() => recordRefund('p-noa-old', ADMIN_ID));
    assert(first.ok && first.endedPlan === false && first.plan === 'PRO', `an old payment under a gift: ${show(first)}`);
    assertSame(JSON.stringify(subscriptionOf(1)), JSON.stringify(gift), 'the gift changed');
    assertSame(await withLogs(() => recordRefund('p-noa-old', ADMIN_ID)), { ok: false, code: 'ALREADY_RECORDED' }, 'a second call');
    let threw = '';
    await withLogs(() => recordRefund('p-nope', ADMIN_ID)).catch((e: Error) => { threw = e.message; });
    assert(/p-nope/.test(threw), `an unknown payment did not throw: ${show(threw)}`);
    const ended = await withLogs(() => recordRefund('p-olga', ADMIN_ID));
    assert(ended.ok && ended.endedPlan && subscriptionOf(3).plan === 'FREE', `the funding payment: ${show(ended)} ${show(subscriptionOf(3))}`);
    // A new payment that commits while a refund of the old one runs keeps its month: the plan ends only by one write
    // conditioned on the old charge id (Postgres checks it again under the row's lock), never a read and then a write
    const source = fs.readFileSync(path.join(SRC, 'services/subscription-service.ts'), 'utf8');
    const body = source.slice(source.indexOf('export async function recordRefund'), source.indexOf('/**', source.indexOf('export async function recordRefund')));
    assert(!/tx\.subscription\.(?:update|findUnique|findFirst)\(/.test(body) && /tx\.subscription\.updateMany\(\{\s*where: \{ userId: payment\.userId, telegramPaymentChargeId: payment\.telegramPaymentChargeId, compedBy: null \}/.test(body), 'recordRefund ends the plan by a read and then an unconditional write');
    // The refund's message names the payment's day in the person's zone, looked up from the person's config (the Google token decrypted), never the route's raw row
    const refundSource = fs.readFileSync(path.join(SRC, 'services/admin-refund.ts'), 'utf8');
    assert(/const person = await getUserById\(user\.id\);\s*const zone = person \? await paymentZone\(person\)/.test(refundSource), 'the zone lookup is not given the decrypted config');
    assertSame(refundedActivity().map(t => [t.userId, t.metadata?.ended_plan]), [[1, false], [3, true]], 'the activity rows');
  });

  await check('7: only an admin can refund: others get 403 and Telegram is not asked', async () => {
    seedPayers();
    adminAsking = false;
    const before = snapshot();
    const answer = await refund(2, 'p-dana');
    assertSame(answer.status, 403, 'status');
    assertSame(botCalls, [], 'Telegram was asked');
    unchanged(before);
  });

  await check('7: if the database cannot record a refund Telegram already made, it is logged and captured loudly, the answer is a failure, nothing half-recorded stays, and the person is not told', async () => {
    seedPayers();
    failing.add('subscription.updateMany');
    const answer = await refund(2, 'p-dana');
    assertSame(answer.status, 500, 'status');
    assert(botCalls.length === 1, 'Telegram was not asked');
    assertSame(paymentOf('p-dana').refundedAt, null, 'the payment stayed marked although the plan was not ended');
    assert(captured.some(c => c.startsWith('admin-refund')), `not captured: ${show(captured)}`);
    assert(logs.some(l => l.includes('[admin-refund]') && l.includes('refunded at Telegram') && l.includes('user 2') && l.includes('p-dana')), `the log does not say the money is back but nothing is recorded: ${show(logs)}`);
    assertSame(toPerson(), [], 'the person was told of a refund that is not recorded');
  });

  await check('7: a message to the person that fails to send does not undo the refund (logged and captured as a warning)', async () => {
    seedPayers();
    const original = tgService.sendMessage;
    tgService.sendMessage = async () => { throw new Error('Forbidden: bot was blocked by the user'); };
    try {
      const answer = await refund(2, 'p-dana');
      assertSame([answer.status, answer.body], [200, { success: true }], 'the answer');
    } finally {
      tgService.sendMessage = original;
    }
    assertSame(subscriptionOf(2).plan, 'FREE', 'the plan was not ended');
    assert(captured.some(c => c.startsWith('admin-refund-notify')), `not captured: ${show(captured)}`);
  });

  await check('7: a suspended person is refunded and it is recorded as for anyone, but they are told nothing (spec 2026-12-24 block-suspends §2.4); one line says so by user id', async () => {
    seedPayers();
    DB.user.find(u => u.id === 2)!.suspendedAt = new Date();
    for (const payment of ['p-dana-basic', 'p-dana']) {
      const before = logs.length;
      const answer = await refund(2, payment);
      assertSame([answer.status, answer.body], [200, { success: true }], `${payment}: the answer`);
      assert(paymentOf(payment).refundedAt instanceof Date, `${payment} is not marked refunded`);
      const lines = logs.slice(before).filter(l => /suspended/.test(l));
      assert(lines.length === 1 && lines[0].includes('[admin-refund]') && /user 2\b/i.test(lines[0]), `${payment}: lines ${show(lines)}`);
    }
    assertSame([subscriptionOf(2).plan, subscriptionOf(2).status], ['FREE', 'EXPIRED'], 'the plan after');
    assertSame(refundedActivity().length, 2, 'the activity rows');
    assertSame(toPerson(), [], 'a suspended person was sent a message');
    assertSame(captured, [], 'something was captured');
  });

  await check('7: the rule for a refund: a payment is refundable for 14 days, not a second longer (REFUND_WINDOW_DAYS, the one constant)', async () => {
    const { refundableNow, refundWindowStart, REFUND_WINDOW_DAYS } = await import('../src/lib/refund-eligibility');
    assertSame(REFUND_WINDOW_DAYS, 14, 'the window');
    const at = (iso: string) => new Date(iso);
    assert(refundableNow('2026-10-01T08:00:00Z', at('2026-10-15T08:00:00Z')), 'exactly 14 days later');
    assert(!refundableNow('2026-10-01T08:00:00Z', at('2026-10-15T08:00:01Z')), 'a second past 14 days');
    assert(refundableNow('2026-10-14T08:00:00Z', at('2026-10-15T08:00:00Z')), 'a day later');
    assert(!refundableNow(null, at('2026-10-15T08:00:00Z')) && !refundableNow('', at('2026-10-15T08:00:00Z')) && !refundableNow('not a date', at('2026-10-15T08:00:00Z')), 'no date');
    assertSame(refundWindowStart(at('2026-10-15T08:00:00Z')).toISOString(), '2026-10-01T08:00:00.000Z', 'the window\'s start');
  });

  await check('7: the overrides detail the panel reads lists the refundable payments (not refunded, within 14 days), newest first, with their id, plan, Stars and date, and never a charge id', async () => {
    seedPayers();
    const { GET } = await import('../app/api/admin/user-overrides/route');
    const detail = async (userId: number) => {
      const response = await withLogs(() => GET(new Request(`https://famcal.test/api/admin/user-overrides?user_id=${userId}`, { headers: { 'x-telegram-init-data': 'x' } }) as never));
      assert(response.status === 200, `the route answered ${response.status}`);
      return ((await response.json()) as { user: Row }).user as Row;
    };
    const dana = await detail(2);
    assertSame(dana.payments, [
      { id: 'p-dana', plan: 'PRO', amount: 5000, paidAt: paymentOf('p-dana').paidAt.toISOString() },
      { id: 'p-dana-basic', plan: 'BASIC', amount: 2500, paidAt: paymentOf('p-dana-basic').paidAt.toISOString() },
    ], 'Dana\'s payments');
    assertSame((await detail(3)).payments, [], 'a payment 20 days old');
    assertSame((await detail(1)).payments, [], 'a refunded payment and an old one');
    assert(!JSON.stringify(dana).includes('charge-'), 'a charge id reaches the browser');
    assert(!('paidAt' in (dana.subscription ?? {})), 'the old single payment date is still sent');
  });
}

async function main() {
  const original = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  const keep = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  Object.assign(console, { log: keep, warn: keep, error: keep, info: keep });
  try {
    await fix1();
    await fix2();
    await fix3();
    await fix4();
    await fix5();
    await fix6();
    await fix7();
  } finally {
    Object.assign(console, original);
  }

  const width = Math.max(...results.map(r => r.name.length));
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(width)}${r.ok ? '' : `\n       ${r.reason}`}`);
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
