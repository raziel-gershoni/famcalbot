// Smoke test for "a later step's failure is its own" (docs/superpowers/specs/2026-12-24-late-step-failures-design.md),
// the questions after a card and the scheduled sends: numbers 10, 11, 12, 13, 0, 28, 29, 30 and 36.
//
//   - 10, 11, 12: a question about another reminder that can't be sent after a card (or a created event) is reported on
//     its own; the person isn't told that the note failed, and the next question is still asked. A question that is the
//     whole answer still fails as a failure.
//   - 13: the reply-to-correct mapping that can't be written loses only that; the card stands.
//   - 0: each channel of the subscription reminder on its own; marked and recorded once either took it.
//   - 28: the upgrade notice's mark is claimed before the send and given back only when nothing can have arrived.
//   - 29: a setup nudge counts as sent whatever its mark does.
//   - 30: a throw between a reminder's claim and its send gives the claim back.
//   - 36: the reconnect message's stamp is on its own, and a disconnect that lands meanwhile ends the run quietly.
//
// The nine modules run for real over fakes at their edges (Prisma, Redis, Telegram, WhatsApp, web push, the model, error
// capture). No network, no DB.
//
//   npx tsx scripts/smoke-late-step-passes.ts

import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REDIS_KEYS } from '../src/config/redis-keys';
import { nodeFailure, tgFetchFailed, tgNoAnswer, tgRefused, tgUnreadable } from './lib/fake-telegram';
import type { UserConfig } from '../src/types';

process.env.ENCRYPTION_KEY ||= '0'.repeat(64);
process.env.ENCRYPTION_KEY_PREVIOUS = '';
process.env.VAPID_PUBLIC_KEY = 'smoke-vapid-public';
process.env.VAPID_PRIVATE_KEY = 'smoke-vapid-private';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];
let logs: string[] = [];

async function check(name: string, fn: () => Promise<void>): Promise<void> {
  const { log, warn, error } = console;
  const keep = (...args: unknown[]) => { logs.push(args.map(a => (a instanceof Error ? a.message : String(a))).join(' ')); };
  console.log = keep;
  console.warn = keep;
  console.error = keep;
  reset();
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, reason: err instanceof Error ? err.message : String(err) });
  } finally {
    Object.assign(console, { log, warn, error });
  }
}
function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}
const show = (value: unknown): string => JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v));

// ---- What the fakes saw, and what they are told to do ----

type Failure = (key: string) => Error | null;
const never: Failure = () => null;
let store = new Map<string, unknown>();
let setFails: Failure = never;
let delFails: Failure = never;
/** Every message that reached a person, in order: a card, a service message, WhatsApp, the upgrade notice. */
let shown: string[] = [];
/** Whether a service message (by its text) fails. */
let sendFails: Failure = never;
let cardEdits = 0;
let captured: { context: string; severity: string; message: string; extra: Row }[] = [];
let tracked: string[] = [];
let stashed = 0;
/** The voice note's download and the keeping of its recording: what they do while a check sets it. */
let downloadFails: Error | null = null;
let keeps = true;
/** The recording kept from an earlier note, how often it was let go, and what was kept since. */
let prior: Buffer | null = null;
let cleared = 0;
let stash: string[] = [];
let paused = false;
/** Runs as a message goes out: what lands meanwhile. */
let duringSend: (() => void) | null = null;

// ---- Fake Redis ----

const fakeRedis = {
  get: async (key: string) => store.get(key) ?? null,
  set: async (key: string, value: unknown, options?: { nx?: boolean; ex?: number }) => {
    const failure = setFails(key);
    if (failure) throw failure;
    if (options?.nx && store.has(key)) return null;
    store.set(key, value);
    if (options?.ex) ttl.set(key, options.ex);
    return 'OK';
  },
  del: async (key: string) => {
    const failure = delFails(key);
    if (failure) throw failure;
    return store.delete(key) ? 1 : 0;
  },
  exists: async (key: string) => (store.has(key) ? 1 : 0),
  eval: async () => 1,
  mget: async (...keys: string[]) => keys.flat().map(k => store.get(k) ?? null),
};
const ttl = new Map<string, number>();

// ---- Fake Telegram, WhatsApp and web push ----

let nextMessageId = 500;
const fakeBot = {
  sendMessage: async ({ text }: { text: string }) => {
    const failure = sendFails(text);
    if (failure) throw failure;
    shown.push(text);
    return { message_id: nextMessageId++ };
  },
  editMessageText: async () => { cardEdits++; return true; },
};
const fakeService = {
  sendMessage: async (_chatId: number | string, text: string) => {
    const failure = sendFails(text);
    if (failure) throw failure;
    shown.push(text);
    duringSend?.();
    return nextMessageId++;
  },
  deleteMessage: async () => {},
};
let whatsAppFails: Error | null = null;
let whatsAppNoted: number[] = [];
const fakeWhatsApp = {
  sendMessage: async () => {
    if (whatsAppFails) throw whatsAppFails;
    shown.push('WA template');
    return 'wamid.smoke';
  },
};
let noticeFails: Error | null = null;
/** The upgrade notice's mark in Redis at the moment each send began. */
let markedAtSend: boolean[] = [];
let pushAnswer = { sent: 1, total: 1, retriable: false };
let adminNotes: string[] = [];

// ---- Fake Prisma ----

let subscriptions: Row[] = [];
let setupUsers: Row[] = [];
let unreachable: number[] = [];
let userUpdates: Row[] = [];
let userUpdateFails: Error | null = null;
/** The native reminder pass: its one series, its recipient, and that person's ping row (null: none yet). */
let series: Row | null = null;
let people: Row[] = [];
let pingRow: Row | null = null;
let seriesReadFails: Error | null = null;
let seriesReadTouched = false;
/** Failures of the writes that give a claim back, in order. */
let giveBackFails: Error[] = [];
const giveBack = () => {
  const failure = giveBackFails.shift();
  if (failure) throw failure;
};
let links: Row[] = [];
let syncUser: Row | null = null;

const fakePrisma = {
  subscription: {
    findMany: async ({ where }: Row) => subscriptions.filter(s => {
      const end = where.currentPeriodEnd;
      const at = s.currentPeriodEnd.getTime();
      return (!end.gt || at > end.gt.getTime()) && (!end.lte || at <= end.lte.getTime()) && (!end.lt || at < end.lt.getTime());
    }),
  },
  usageCounter: { findMany: async () => [] },
  adminSettings: { findUnique: async () => ({ nativeRemindersEnabled: true }) },
  user: {
    findMany: async ({ where }: Row) => (where.id ? (syncUser ? [syncUser] : []) : where.location === '' ? setupUsers : []),
    findUnique: async ({ where }: Row) => people.find(p => p.id === where.id) ?? (syncUser?.id === where.id ? { ...syncUser } : null),
    updateMany: async ({ where }: Row) => { unreachable.push(where.id); return { count: 1 }; },
    update: async ({ where, data }: Row) => {
      if (userUpdateFails) throw userUpdateFails;
      userUpdates.push({ id: where.id, ...data });
      if (syncUser?.id === where.id) Object.assign(syncUser!, data);
      return {};
    },
  },
  nativeEvent: {
    findMany: async () => (series ? [{ ...series }] : []),
    findUnique: async () => {
      if (seriesReadFails) throw seriesReadFails;
      return series ? { ...series, ...(seriesReadTouched ? { updatedAt: new Date() } : {}) } : null;
    },
  },
  nativeEventInstance: { findMany: async () => [] },
  nativeReminderState: { findMany: async () => (pingRow ? [{ id: 'state1', seriesEventId: series!.id, originalStartsAt: series!.startsAt, doneAt: null, pings: [{ ...pingRow }] }] : []) },
  nativeReminderPing: {
    findMany: async () => [],
    findFirst: async () => (pingRow ? { lastPingedAt: pingRow.lastPingedAt } : null),
    deleteMany: async () => { giveBack(); const count = pingRow ? 1 : 0; pingRow = null; return { count }; },
    updateMany: async ({ data }: Row) => { giveBack(); if (!pingRow) return { count: 0 }; Object.assign(pingRow, data); return { count: 1 }; },
    update: async ({ data }: Row) => { Object.assign(pingRow!, data); return { state: { doneAt: null, doneByUserId: null, doneBy: null } }; },
  },
  // claimOccurrence's one statement: the ping row made or claimed again
  $queryRaw: async () => {
    const now = new Date();
    pingRow = { id: 'ping1', stateId: 'state1', userId: people[0].id, doneAt: null, snoozedUntil: null, ...(pingRow ?? {}), lastPingedAt: now, pingAttempts: (pingRow?.pingAttempts ?? 0) + 1 };
    return [{ id: 'ping1', stateId: 'state1', lastPingedAt: now, pingAttempts: pingRow.pingAttempts }];
  },
  googleSyncLink: {
    fields: { pushedSeq: 'pushedSeq' },
    findMany: async () => links,
    updateMany: async ({ data }: Row) => { for (const l of links) Object.assign(l, data); return { count: links.length }; },
  },
  googleSyncItem: { fields: { pushedSeq: 'pushedSeq' }, groupBy: async () => [], findMany: async () => [] },
};

// ---- What the reader answers ----

let intents: Row[] = [];
let failures: Row[] = [];
let autoCreate = false;
const SRC = path.resolve(__dirname, '../src');

const stubs: Record<string, object> = {
  [`${SRC}/utils/redis.ts`]: { redis: fakeRedis },
  [`${SRC}/utils/prisma.ts`]: { prisma: fakePrisma, withRetry: (fn: () => unknown) => fn() },
  [`${SRC}/lib/error-capture.ts`]: {
    captureError: (error: unknown, context: string, extra: Row = {}, severity = 'error') => {
      captured.push({ context, severity, message: error instanceof Error ? error.message : String(error), extra });
    },
    captureWarning: () => {},
  },
  [`${SRC}/lib/timezone.ts`]: {
    resolveUserTimezone: async () => 'Asia/Jerusalem', resolveUserTimezoneById: async () => 'Asia/Jerusalem', loadStoredGoogleToken: async () => '',
  },
  [`${SRC}/lib/user-moderation.ts`]: { isIdentifierBlocked: async () => false },
  [`${SRC}/services/zmanim/pause.ts`]: { isPaused: async () => paused },
  [`${SRC}/services/zmanim/reminder-clock.ts`]: { zmanClockFor: async () => null },
  [`${SRC}/services/telegram/index.ts`]: {
    getBot: () => fakeBot,
    getMessagingService: () => fakeService,
    sendReminderDowngradeNotification: async () => {
      markedAtSend.push(store.has(REDIS_KEYS.reminderDowngradeNotified(1)));
      if (noticeFails) throw noticeFails;
      shown.push('upgrade notice');
    },
  },
  [`${SRC}/services/telegram/command-pipeline.ts`]: { startTypingInterval: () => () => {} },
  [`${SRC}/services/messaging/factory.ts`]: { getTelegramService: () => fakeService, getWhatsAppService: () => fakeWhatsApp },
  [`${SRC}/services/messaging/whatsapp-undelivered.ts`]: { noteWhatsAppSent: async (userId: number) => { whatsAppNoted.push(userId); } },
  [`${SRC}/services/messaging/whatsapp-country-block.ts`]: { whatsAppCountryBlocked: async () => false },
  [`${SRC}/services/web-push/send.ts`]: { sendWebPush: async (_user: Row, input: Row) => { if (pushAnswer.sent > 0) shown.push(`push: ${input.title}`); return pushAnswer; } },
  [`${SRC}/services/analytics-service.ts`]: {
    trackActivity: async (userId: number, action: string) => { tracked.push(`${userId}:${action}`); },
    trackActivityAsync: (userId: number, action: string) => { tracked.push(`${userId}:${action}`); },
    addBreadcrumb: () => {}, setUserContext: () => {},
  },
  [`${SRC}/services/user-service.ts`]: { getUserByTelegramId: async () => DANA },
  [`${SRC}/services/subscription-service.ts`]: {
    checkFeatureAccess: async (_userId: number, feature: string) => ({ allowed: feature !== 'reminders' }),
    peekFeatureAccess: async () => ({ allowed: true }),
    incrementUsage: async () => {}, invalidateFeatureAccessCache: async () => {},
  },
  [`${SRC}/services/reminder-cache.ts`]: { getEarlyAdoptionMode: async () => false },
  [`${SRC}/services/calendar.ts`]: { scrubbedGoogleError: (e: unknown) => e },
  [`${SRC}/services/calendar-provider/index.ts`]: {
    hasUsableCalendar: async () => true, getCalendarAssignmentsForUser: async () => [], fetchEventsInRange: async () => [],
  },
  [`${SRC}/services/native-reminders/support.ts`]: { getReminderSupport: async () => ({ supported: true }), isNativeRemindersEnabled: async () => true },
  [`${SRC}/services/native-reminders/resolve.ts`]: {
    resolveReminderIntents: async () => ({ intents, failures }),
    primaryIntent: (r: { intents: Row[] }) => r.intents[0],
    reminderPromptContext: async () => ({}),
    refreshReminderNotice: async (event: Row) => event,
    withZmanChoice: () => null,
  },
  [`${SRC}/services/voice/gemini-voice.ts`]: {
    notAddressedTelemetry: () => null,
    processVoiceWithGemini: async () => ({
      transcription: 'a note', metrics: { model: 'fake', inputTokens: 1, outputTokens: 1, durationMs: 1 },
      intentResult: intents[0] ?? { intent: 'create', confidence: 'high', error: 'none' }, intentResults: intents,
    }),
  },
  [`${SRC}/services/forward-event/read-text.ts`]: {
    readForwardedText: async () => ({
      intentResult: intents[0] ?? { intent: 'create', confidence: 'high' }, intentResults: intents, failures,
      metrics: { model: 'fake', inputTokens: 1, outputTokens: 1, durationMs: 1 },
    }),
  },
  [`${SRC}/services/forward-event/gemini-text.ts`]: {
    processTextWithGemini: async () => ({ intentResults: intents, metrics: { model: 'fake', inputTokens: 1, outputTokens: 1, durationMs: 1 } }),
  },
  [`${SRC}/services/voice/event-resolution.ts`]: {
    downloadVoiceFile: async () => { if (downloadFails) throw downloadFails; return Buffer.from('audio'); }, convertEditRequestToUpdates: async () => null, UNAVAILABLE: {}, daysBetween: () => 0, describeEdit: () => ({}),
  },
  [`${SRC}/services/voice/intent-target.ts`]: { findIntentTarget: async () => ({ error: 'none' }) },
  [`${SRC}/services/voice/index.ts`]: { handleEditIntent: async () => {}, handleDeleteIntent: async () => {} },
  [`${SRC}/services/voice/calendar-list.ts`]: { readCalendarList: async () => null },
  [`${SRC}/services/voice/recent-events-store.ts`]: { getRecentEvents: async () => [], formatRecentEventsBlock: () => '' },
  [`${SRC}/services/voice/audio-retry.ts`]: {
    isInRetryMode: async () => prior !== null, readRetryAudio: async () => prior, clearRetryMode: async () => { cleared++; }, stashFailedAudio: async (_chat: number, audio: Buffer) => { stashed++; stash.push(audio.toString()); return keeps; },
  },
  [`${SRC}/services/voice/auto-create.ts`]: {
    isAutoCreateEnabled: async () => autoCreate, autoCreateEvent: async () => { shown.push('CREATED'); return true; },
  },
  [`${SRC}/services/voice/bulk-confirmations.ts`]: { showBulkConfirmation: async () => { shown.push('BULK CARD'); return 'bulk:1'; } },
  [`${SRC}/services/calendar-questions/answer.ts`]: { answerVoiceQuestion: async () => false, isQuestionOnly: () => false },
  [`${SRC}/utils/redis-lock.ts`]: { acquireVoiceLock: async () => true },
  [`${SRC}/utils/error-notifier.ts`]: { notifyAdminNotice: async (_title: string, line: string, details: string) => { adminNotes.push(`${line}\n${details}`); } },
};

// Static imports compile to require() and pass through Module._load.
const ModuleInternals = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown, isMain: boolean) => string;
};
const resolveFilename = ModuleInternals._resolveFilename;
ModuleInternals._resolveFilename = function (request, parent, isMain) {
  if (request === '@hebcal/core') return path.resolve(__dirname, '../node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, parent, isMain);
};
const realLoad = ModuleInternals._load;
ModuleInternals._load = function (request, parent, isMain) {
  let resolved = request;
  try {
    resolved = ModuleInternals._resolveFilename(request, parent, isMain);
  } catch {}
  return stubs[resolved] ?? realLoad.call(this, request, parent, isMain);
};
// import() goes through the ES module loader instead: the same fake, served as an ES module.
(globalThis as { smokeStubs?: typeof stubs }).smokeStubs = stubs;
(Module as unknown as { registerHooks: (hooks: unknown) => void }).registerHooks({
  load(url: string, context: unknown, nextLoad: (u: string, c: unknown) => unknown) {
    const file = url.startsWith('file:') ? fileURLToPath(url) : '';
    const stub = stubs[file];
    if (!stub) return nextLoad(url, context);
    const names = Object.keys(stub).map(name => `export const ${name} = fake.${name};`).join('\n');
    return { format: 'module', shortCircuit: true, source: `const fake = globalThis.smokeStubs[${JSON.stringify(file)}];\n${names}\n` };
  },
});
globalThis.fetch = (async () => { throw new Error('the smoke reached the network'); }) as typeof fetch;

// ---- Scenario helpers ----

const DANA = {
  id: 1, telegramId: 1001, name: 'Dana', language: 'en', isAdmin: false, voiceInputEnabled: true, remindersEnabled: true,
  googleRefreshToken: '', calendarAssignments: [], calendars: [], location: 'somewhere', whatsappPhone: null, whatsappBsuid: null,
} as unknown as UserConfig;

function reset(): void {
  logs = [];
  store = new Map();
  ttl.clear();
  setFails = never;
  delFails = never;
  sendFails = never;
  shown = [];
  cardEdits = 0;
  captured = [];
  tracked = [];
  stashed = 0;
  downloadFails = null;
  keeps = true;
  prior = null;
  cleared = 0;
  stash = [];
  paused = false;
  duringSend = null;
  whatsAppFails = null;
  whatsAppNoted = [];
  noticeFails = null;
  markedAtSend = [];
  pushAnswer = { sent: 1, total: 1, retriable: false };
  adminNotes = [];
  subscriptions = [];
  setupUsers = [];
  unreachable = [];
  userUpdates = [];
  userUpdateFails = null;
  series = null;
  people = [];
  pingRow = null;
  seriesReadFails = null;
  seriesReadTouched = false;
  giveBackFails = [];
  links = [];
  syncUser = null;
  intents = [];
  failures = [];
  autoCreate = false;
}

const DAY = 24 * 60 * 60 * 1000;
const event = (title: string): Row => {
  const startTime = new Date('2027-01-05T10:00:00Z');
  return { intent: 'create', confidence: 'high', event: { title, startTime, endTime: new Date('2027-01-05T11:00:00Z'), allDay: false, confidence: 'high', calendarId: 'native:cal' } };
};
const lost = (description: string): Row => ({ error: 'anchor_not_found', description });
/** Read through a function, so a check may compare it twice. */
const sentCount = () => shown.length;
const contexts = () => captured.map(c => `${c.context}/${c.severity}`).join(',');
const failing = (part: string, error: Error): Failure => (text => (text.includes(part) ? error : null));
const CARD = /Swimming/;

async function main(): Promise<void> {
  const messages = (await import('../messages/en.json')).default as Row;
  const { handleVoiceMessage } = await import('../src/services/voice/handler');
  const { handleForwardedMessage } = await import('../src/services/forward-event/handler');
  const { handleTypedReminderText } = await import('../src/services/native-reminders/typed-route');
  const { showEventConfirmation } = await import('../src/services/voice/confirmations');
  const { processSubscriptionReminders } = await import('../src/services/subscription-reminders');
  const { processUserReminders } = await import('../src/services/reminders');
  const { handleSetupReminders } = await import('../src/cron/handlers');
  const { runNativeReminderPass } = await import('../src/services/native-reminders/pass');
  const { runGoogleSyncPass, __resetSyncWorkerForTests } = await import('../src/services/google-sync/worker');

  // ---- 10, 11, 12: the questions after a card ----

  // ---- What a voice note that failed is told ----

  await check('a voice note that never came down is told so, with no offer to combine a clarification with a recording nobody has', async () => {
    downloadFails = new TypeError('fetch failed');
    await handleVoiceMessage(7, 1001, { file_id: 'f', duration: 3 } as never);
    assert(show(shown) === show([messages.bot.voice.geminiError]), `told ${show(shown)}`);
    assert(stashed === 0 && contexts() === 'voice-handler/error', `stashed ${stashed}, reported ${contexts()}`);
  });
  await check('a voice note that came down and then failed keeps its recording and offers the clarification; one that could not be kept does not', async () => {
    for (const kept of [true, false]) {
      shown.length = 0;
      keeps = kept;
      stashed = 0;
      intents = [];
      failures = [lost('dentist')];
      sendFails = failing('dentist', tgNoAnswer());
      await handleVoiceMessage(7, 1001, { file_id: 'f', duration: 3 } as never);
      assert(stashed === 1, `stashed ${stashed}`);
      const said = shown.filter(s => s.includes(messages.bot.voice.geminiError));
      assert(show(said) === show([messages.bot.voice.geminiError + (kept ? messages.bot.voice.retryHint : '')]), `kept ${kept}: told ${show(said)}`);
    }
  });

  await check('a clarification that fails too puts the first recording back, for the next one to be combined with', async () => {
    prior = Buffer.from('the first note');
    failures = [lost('dentist')];
    sendFails = failing('dentist', tgNoAnswer());
    await handleVoiceMessage(7, 1001, { file_id: 'f', duration: 3 } as never);
    assert(cleared === 1 && show(stash) === show(['the first note']), show({ cleared, stash }));
    assert(shown.some(s => s.includes(messages.bot.voice.retryHint)), show(shown));
  });

  const routes: { n: number; name: string; run: () => Promise<void>; said: string; context: string; activity: string | null }[] = [
    { n: 10, name: 'voice', run: () => handleVoiceMessage(7, 1001, { file_id: 'f', duration: 3 } as never), said: messages.bot.voice.geminiError, context: 'voice-handler', activity: '1:voice_event_failed' },
    { n: 11, name: 'forwarded', run: () => handleForwardedMessage(7, 1001, 'a message'), said: messages.bot.voice.forwardNotUnderstood, context: 'forward-handler', activity: '1:forward_event_failed' },
    { n: 12, name: 'typed', run: () => handleTypedReminderText(DANA, 7, 'remind me', 3), said: messages.bot.nativeReminders.typed.notUnderstood, context: 'native-reminders-typed', activity: null },
  ];
  for (const r of routes) {
    const cases: { label: string; set: () => void; card: (s: string) => boolean }[] = [
      { label: 'one card', set: () => { intents = [event('Swimming')]; }, card: s => CARD.test(s) },
      { label: 'the bulk card', set: () => { intents = [event('Swimming'), event('Piano')]; }, card: s => s === 'BULK CARD' },
      ...(r.n === 10 ? [{ label: 'an auto-created event', set: () => { intents = [event('Swimming')]; autoCreate = true; }, card: (s: string) => s === 'CREATED' }] : []),
    ];
    for (const c of cases) {
      await check(`#${r.n} ${r.name}, after ${c.label}: a question that can't be sent is reported on its own, the next one is asked, and nobody is told the message failed`, async () => {
        c.set();
        failures = [lost('dentist'), lost('plumber')];
        sendFails = failing('dentist', tgNoAnswer());
        await r.run();
        assert(shown.some(c.card), `no card: ${show(shown)}`);
        assert(!shown.some(s => s.includes(r.said)), `said it failed: ${show(shown)}`);
        assert(shown.some(s => s.includes('plumber')), `the second question was not asked: ${show(shown)}`);
        assert(contexts() === 'reminder-question/warning' && captured[0].extra.user_id === 1, `reported ${show(captured)}`);
        assert(!show(captured.map(x => x.extra)).includes('dentist'), 'the report names the reminder');
        assert(stashed === 0 && !(r.activity && tracked.includes(r.activity)), `stashed ${stashed}, tracked ${tracked}`);
      });
    }
    await check(`#${r.n} ${r.name}: a question that is the whole answer and can't be sent is still a failure`, async () => {
      intents = [];
      failures = [lost('dentist')];
      sendFails = failing('dentist', tgNoAnswer());
      await r.run();
      assert(shown.some(s => s.includes(r.said)), `not told: ${show(shown)}`);
      assert(contexts() === `${r.context}/error`, `reported ${contexts()}`);
      assert(!r.activity || tracked.includes(r.activity), `tracked ${tracked}`);
    });
    await check(`#${r.n} ${r.name}: of several questions that are the answer, one that fails after another went out is reported on its own`, async () => {
      intents = [];
      failures = [lost('dentist'), lost('plumber'), lost('library')];
      sendFails = failing('plumber', tgNoAnswer());
      await r.run();
      assert(!shown.some(s => s.includes(r.said)), `said it failed: ${show(shown)}`);
      assert(shown.some(s => s.includes('dentist')) && shown.some(s => s.includes('library')), `asked ${show(shown)}`);
      assert(contexts() === 'reminder-question/warning' && captured[0].extra.user_id === 1, `reported ${show(captured)}`);
    });
  }

  // ---- 13: the reply-to-correct mapping ----

  for (const messageId of [undefined, 44]) {
    await check(`#13 a card ${messageId ? 'edited in place' : 'sent'} stands when its reply-to-correct mapping can't be written`, async () => {
      setFails = key => (key.startsWith('pending:reply:') ? new Error('redis refused the write') : null);
      await showEventConfirmation(7, messageId, event('Swimming').event, 'a note', DANA);
      assert(messageId ? cardEdits === 1 : shown.length === 1, `card: ${cardEdits} edits, ${shown.length} sent`);
      assert(contexts() === 'pending-reply-mapping/warning' && captured[0].extra.user_id === 1, `reported ${show(captured)}`);
    });
  }

  // ---- 0: the subscription reminder ----

  const paid = (user: Row): Row => ({
    userId: 1, plan: 'PRO', status: 'ACTIVE', currentPeriodEnd: new Date(Date.now() + 3 * DAY),
    user: { telegramId: BigInt(1001), whatsappPhone: '10000000001', whatsappBsuid: null, messagingPlatform: 'all', language: 'en', name: 'Dana', ...user },
  });
  const waRefused = () => new Error('WhatsApp API error: {"error":{"message":"Unable to deliver message","code":131026}}');
  const reminderMarked = () => [...store.keys()].some(k => k.includes('3day'));

  await check('#0 Telegram took the reminder and WhatsApp refused it: marked and recorded, WhatsApp reported on its own, not flagged unreachable, and the next run sends nothing', async () => {
    subscriptions = [paid({})];
    whatsAppFails = waRefused();
    await processSubscriptionReminders();
    assert(shown.length === 1, `sent ${shown.length}`);
    assert(reminderMarked(), 'not marked sent');
    assert(tracked.join() === '1:subscription_reminder_sent', `tracked ${tracked}`);
    assert(contexts() === 'subscription-reminder-whatsapp/warning', `reported ${contexts()}`);
    assert(unreachable.length === 0, 'flagged unreachable while Telegram works');
    await processSubscriptionReminders();
    assert(shown.length === 1, `the second run sent it again: ${shown.length}`);
  });
  await check('#0 WhatsApp takes the reminder although Telegram failed: marked and recorded once, and the next run sends nothing', async () => {
    subscriptions = [paid({})];
    sendFails = () => tgNoAnswer();
    await processSubscriptionReminders();
    assert(shown.join() === 'WA template' && whatsAppNoted.join() === '1', `sent ${show(shown)}, noted ${whatsAppNoted}`);
    assert(reminderMarked() && tracked.length === 1, `marked ${reminderMarked()}, tracked ${tracked}`);
    assert(contexts() === 'subscription-reminder-send/error', `reported ${contexts()}`);
    await processSubscriptionReminders();
    assert(shown.length === 1, 'the second run sent it again');
  });
  await check('#0 neither channel took it: not marked, nothing recorded, and the next run tries again', async () => {
    subscriptions = [paid({})];
    sendFails = () => tgNoAnswer();
    whatsAppFails = new Error('WhatsApp API error: {"error":{"code":131000}}');
    await processSubscriptionReminders();
    assert(!reminderMarked() && tracked.length === 0, `marked ${reminderMarked()}, tracked ${tracked}`);
    assert(contexts() === 'subscription-reminder-send/error,subscription-reminder-whatsapp/error', `reported ${contexts()}`);
    sendFails = never;
    whatsAppFails = null;
    await processSubscriptionReminders();
    assert(shown.length === 2 && reminderMarked(), `the next run: ${show(shown)}`);
  });
  await check('#0 a WhatsApp-only person whom WhatsApp refuses for good is flagged unreachable, and nothing is marked', async () => {
    subscriptions = [paid({ telegramId: null })];
    whatsAppFails = waRefused();
    await processSubscriptionReminders();
    assert(!reminderMarked() && tracked.every(t => !t.includes('subscription_reminder_sent')), `marked ${reminderMarked()}, tracked ${tracked}`);
    assert(unreachable.join() === '1' && contexts() === 'subscription-reminder-whatsapp/error', `flagged ${unreachable}, reported ${contexts()}`);
  });

  await check('#0 a suspended person is sent no reminder, on either channel, and it is not marked or recorded: skipped, not failed', async () => {
    subscriptions = [paid({ suspendedAt: new Date() })];
    await processSubscriptionReminders();
    assert(shown.length === 0 && whatsAppNoted.length === 0, `sent ${show(shown)}, noted ${whatsAppNoted}`);
    assert(!reminderMarked() && tracked.length === 0, `marked ${reminderMarked()}, tracked ${tracked}`);
    assert(captured.length === 0 && unreachable.length === 0, `reported ${contexts()}, flagged ${unreachable}`);
  });

  // ---- 28: the upgrade notice ----

  const noticeKey = REDIS_KEYS.reminderDowngradeNotified(1);
  const alertPass = () => processUserReminders(DANA, 5, { famcal: false, tick: new Date() });

  await check('#28 the upgrade notice is marked before it is sent, for 30 days, and goes out once', async () => {
    await alertPass();
    await alertPass();
    assert(shown.length === 1, `sent ${shown.length}`);
    assert(markedAtSend.join() === 'true', 'sent before its mark was claimed');
    assert(ttl.get(noticeKey) === 30 * 24 * 60 * 60, `kept ${ttl.get(noticeKey)} s`);
  });
  await check('#28 a mark Redis refuses means no notice, not the same one every five minutes', async () => {
    setFails = key => (key === noticeKey ? new Error('redis refused the write') : null);
    await alertPass();
    await alertPass();
    assert(shown.length === 0, `sent ${shown.length} with no mark`);
    assert(contexts() === 'reminders-downgrade-notify/warning,reminders-downgrade-notify/warning', `reported ${contexts()}`);
  });
  await check('#28 two passes at once send one notice', async () => {
    await Promise.all([alertPass(), alertPass()]);
    assert(shown.length === 1, `sent ${shown.length}`);
  });
  await check('#28 a notice that can\'t have arrived (refused, never connected, failed before the send) gives its mark back, and the next pass sends it', async () => {
    for (const error of [tgRefused(429, 'Too Many Requests: retry after 3', 3), tgFetchFailed(nodeFailure('connect', 'ECONNREFUSED')), new Error('no words for it')]) {
      reset();
      noticeFails = error;
      await alertPass();
      assert(!store.has(noticeKey), `the mark stayed with nothing sent: ${error.message}`);
      assert(contexts() === 'reminders-downgrade-notify/warning', `reported ${contexts()}`);
      noticeFails = null;
      await alertPass();
      assert(sentCount() === 1 && store.has(noticeKey), `the next pass: ${sentCount()} sent`);
    }
  });
  await check('#28 a notice whose answer was lost may have arrived: the mark stays, and the next pass sends nothing', async () => {
    for (const error of [tgNoAnswer(), tgFetchFailed(nodeFailure('read', 'ECONNRESET')), tgUnreadable()]) {
      reset();
      noticeFails = error;
      await alertPass();
      assert(store.has(noticeKey), `the mark was given back: ${error.message}`);
      assert(contexts() === 'reminders-downgrade-notify/warning', `reported ${contexts()}`);
      await alertPass();
      assert(markedAtSend.length === 1, `tried ${markedAtSend.length} times`);
    }
  });
  await check('#28 a mark that can\'t be given back is reported beside the send\'s own failure', async () => {
    noticeFails = tgRefused(400, 'Bad Request: chat not found');
    delFails = () => new Error('redis refused the delete');
    await alertPass();
    assert(contexts() === 'reminders-downgrade-unmark/warning,reminders-downgrade-notify/warning' && captured[1].message === noticeFails.message, `reported ${show(captured)}`);
  });
  await check('#28 in the pause nothing is claimed and nothing is sent', async () => {
    paused = true;
    await alertPass();
    assert(shown.length === 0 && !store.has(noticeKey), `sent ${shown.length}, claimed ${store.has(noticeKey)}`);
  });

  // ---- 29: the setup nudge ----

  const newcomer = (): Row => ({ id: 1, telegramId: BigInt(1001), language: 'en', name: 'Dana', createdAt: new Date(Date.now() - 6 * DAY), reminderStartAt: null, location: '' });

  await check('#29 a nudge that went out counts as sent when its mark can\'t be written: in the counts and in the admins\' note', async () => {
    setupUsers = [newcomer()];
    setFails = () => new Error('redis refused the write');
    const result = await handleSetupReminders() as Row;
    assert(shown.length === 1 && result.remindersSent === 1 && result.remindersFailed === 0, `sent ${shown.length}, counted ${show(result)}`);
    assert(adminNotes.length === 1 && adminNotes[0].includes('user 1 Dana (attempt 1)'), `the note: ${show(adminNotes)}`);
    assert(contexts() === 'cron-setup-reminders-mark/warning' && captured[0].extra.user_id === 1, `reported ${show(captured)}`);
  });
  await check('#29 a nudge that failed counts as failed, once, and isn\'t marked', async () => {
    setupUsers = [newcomer()];
    sendFails = () => tgNoAnswer();
    const result = await handleSetupReminders() as Row;
    assert(result.remindersSent === 0 && result.remindersFailed === 1 && result.details.location === 1 && store.size === 0, `counted ${show(result)}, ${store.size} marks`);
  });

  // ---- 30: the native reminder's claim ----

  const due = (channel: 'telegram' | 'push') => {
    const startsAt = new Date(Date.now() - 60_000);
    series = {
      id: 'series1', kind: 'REMINDER', calendarId: 'cal', creatorUserId: 1, forUserId: null, forBoth: false, eachMarksDone: false, title: 'Water the plants',
      startsAt, endsAt: startsAt, allDay: false, timeZone: 'Asia/Jerusalem', rrule: null, hebrewRule: null, hebrewAnchor: null, exdates: [], zmanSpec: null,
      armedAt: new Date(startsAt.getTime() - DAY), isDeleted: false, updatedAt: new Date(startsAt.getTime() - DAY),
    };
    people = [{
      id: 1, name: 'Dana', language: 'en', telegramId: channel === 'telegram' ? BigInt(1001) : null, whatsappPhone: null, whatsappBsuid: null,
      _count: { pushDevices: channel === 'push' ? 1 : 0 }, location: '', reminderTime: null, pairingId: null, suspendedAt: null, unreachableSince: null,
    }];
  };
  const soon = (r: { nextDue: Date | null }, now: Date) => r.nextDue?.getTime() === now.getTime() + 60_000;

  for (const channel of ['telegram', 'push'] as const) {
    await check(`#30 ${channel}: the read between the claim and the send throws: the claim is given back with its attempt, and the next pass pings`, async () => {
      due(channel);
      seriesReadFails = new Error('database blip');
      const now = new Date();
      const first = await runNativeReminderPass(now);
      assert(shown.length === 0 && pingRow === null, `sent ${shown.length}, the claim stayed: ${show(pingRow)}`);
      assert(first.failed === 1 && soon(first, now), `result ${show(first)}`);
      assert(contexts() === 'native-reminders-before-send/warning' && captured[0].message === 'database blip', `reported ${show(captured)}`);
      seriesReadFails = null;
      const second = await runNativeReminderPass(new Date(now.getTime() + 60_000));
      assert(second.sent === 1 && sentCount() === 1, `the next pass: ${show(second)}`);
      assert((pingRow as Row | null)?.pingAttempts === 1, `attempts ${show(pingRow)}`);
    });
    await check(`#30 ${channel}: a send that failed and a give-back that failed too are both reported`, async () => {
      due(channel);
      giveBackFails = [new Error('give-back failed')];
      if (channel === 'telegram') sendFails = () => tgRefused(500, 'Internal Server Error');
      else pushAnswer = { sent: 0, total: 1, retriable: true };
      const now = new Date();
      const result = await runNativeReminderPass(now);
      assert(result.failed === 1 && soon(result, now), `result ${show(result)}`);
      assert(contexts() === 'native-reminders-send/error,native-reminders-release/error', `reported ${contexts()}`);
      assert(captured[1].message === 'give-back failed', `reported ${show(captured)}`);
    });
  }
  await check('#30 the claim that can\'t be given back is reported after the first error, which stays the first', async () => {
    due('telegram');
    seriesReadFails = new Error('database blip');
    giveBackFails = [new Error('give-back failed')];
    await runNativeReminderPass(new Date());
    assert(captured.map(c => c.message).join() === 'database blip,give-back failed', `reported ${show(captured)}`);
    assert(contexts() === 'native-reminders-before-send/warning,native-reminders-release/error', `reported ${contexts()}`);
  });
  await check('#30 a series edited during the pass whose claim is not given back at the first try is given back at the second', async () => {
    due('telegram');
    seriesReadTouched = true;
    giveBackFails = [new Error('give-back failed')];
    const now = new Date();
    const result = await runNativeReminderPass(now);
    assert(pingRow === null && soon(result, now), `the claim stayed: ${show(pingRow)} ${show(result)}`);
  });

  // ---- 36: the reconnect message's stamp ----

  const outage = () => {
    __resetSyncWorkerForTests();
    (globalThis as unknown as { __googleSyncWorker: { hebrewCheckedAt: number } }).__googleSyncWorker.hebrewCheckedAt = Date.now();
    syncUser = { id: 1, name: 'Dana', language: 'en', telegramId: BigInt(1001), whatsappPhone: null, whatsappBsuid: null, suspendedAt: null, unreachableSince: null, googleRefreshToken: '', googleScopes: [], googleSyncNotifiedAt: null, _count: { pushDevices: 0 } };
    links = [{
      id: 'link1', userId: 1, nativeCalendarId: 'cal', googleCalendarId: 'copy', googleAccount: null, enabled: true, state: 'ok', unlinkChoice: null, unlinkToken: null,
      dirtySeq: 1, pushedSeq: 0, pushedName: 'x', pushedBrand: 'zehayom', backfilledAt: new Date(), lastError: null, nativeCalendar: { name: 'x', ownerUserId: 1, isDeleted: false },
    }];
  };
  const sentLine = () => logs.some(l => l === '[google-sync] user 1: reconnect message sent (token)');

  await check('#36 the reconnect message went out and its stamp failed: said to be sent, the stamp reported on its own', async () => {
    outage();
    userUpdateFails = new Error('database blip');
    await runGoogleSyncPass(new Date());
    assert(shown.length === 1 && sentLine(), `sent ${shown.length}, logged ${show(logs)}`);
    assert(contexts() === 'google-sync-outage/warning,google-sync-reconnect-stamp/warning', `reported ${contexts()}`);
  });
  await check('#36 a disconnect that lands as the message goes out ends the run quietly: no stamp, no report of a failed message', async () => {
    outage();
    duringSend = () => { store.set(REDIS_KEYS.googleSyncDisconnect(1), `busy:${Date.now()}`); };
    await runGoogleSyncPass(new Date());
    assert(shown.length === 1 && sentLine(), `sent ${shown.length}, logged ${show(logs)}`);
    assert(userUpdates.length === 0, `stamped ${show(userUpdates)}`);
    assert(contexts() === 'google-sync-outage/warning', `reported ${contexts()}`);
    assert(logs.some(l => l.includes('Disconnect Google is under way or done')), `logged ${show(logs)}`);
  });
  await check('#36 a reconnect message that failed is reported as failed, with no stamp', async () => {
    outage();
    sendFails = () => tgNoAnswer();
    await runGoogleSyncPass(new Date());
    assert(!sentLine() && userUpdates.length === 0 && contexts() === 'google-sync-outage/warning,google-sync-reconnect-message/warning', `reported ${contexts()}`);
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n      ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
