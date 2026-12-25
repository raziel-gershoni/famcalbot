// Smoke test for typed "remind me…" messages (spec §3.1, R4): the keyword filter, the
// Telegram webhook's typed-text branch and src/services/native-reminders/typed-route.ts.
// Typed text that isn't a command used to be dropped. Now a message with a reminder keyword,
// from a user who has native reminders, goes to text-mode extraction marked as typed; every
// create becomes a reminder card, edits and deletes take the chat flows, and nothing changes
// for anyone else. Other typed text goes to the 'change' mode, which acts on everything the reader finds: a card for what
// is new, the chat flows for a change, one line for something new whose time can't be told, nothing for ordinary chat
// (docs/superpowers/specs/2026-12-25-typed-events-design.md). The webhook, the typed route and text extraction (gemini-text with the
// real prompt builder and parser) run for real; Gemini, Telegram, Redis, the user lookup, the
// support gate, reminder resolution (Task 11's resolve.ts), the cards and the anchor
// questions are faked. No network, no DB.
//
// Run under both clocks; the output must not depend on the server's timezone:
//   TZ=UTC npx tsx scripts/smoke-native-reminder-typed.ts
//   TZ=Asia/Jerusalem npx tsx scripts/smoke-native-reminder-typed.ts

import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromZonedTime } from 'date-fns-tz';
import type { ParsedEvent, VoiceIntentResult } from '../src/services/event-parser';
import type { UserConfig } from '../src/types';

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

function assert(cond: boolean, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

// ---- Environment: fakes only, set before anything under test loads ----

process.env.NEXT_PUBLIC_APP_URL = 'https://famcal.test';
process.env.ENCRYPTION_KEY = '0'.repeat(64);
process.env.GEMINI_API_KEY = 'test-key';
process.env.TELEGRAM_BOT_TOKEN = 'test-token';
process.env.UPSTASH_REDIS_REST_URL = 'https://redis.invalid';
process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';
process.env.DATABASE_URL = 'postgresql://test@db.invalid/test';

/** Any request that slips past the fakes is refused and counted. */
const networkAttempts: string[] = [];
globalThis.fetch = (async (input: unknown) => {
  networkAttempts.push(String(input));
  throw new Error('network is blocked in this smoke test');
}) as typeof fetch;

/** Intervals still running: the typing indicator must stop on every path. */
const liveIntervals = new Set<unknown>();
const realSetInterval = globalThis.setInterval;
const realClearInterval = globalThis.clearInterval;
globalThis.setInterval = ((fn: (...args: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
  const handle = realSetInterval(fn, ms, ...rest);
  liveIntervals.add(handle);
  return handle;
}) as unknown as typeof setInterval;
globalThis.clearInterval = ((handle?: Parameters<typeof clearInterval>[0]) => {
  liveIntervals.delete(handle);
  realClearInterval(handle);
}) as typeof clearInterval;

// ---- Fixtures ----

const IL = 'Asia/Jerusalem';
const RAZIEL = 1001; // NATIVE, English, paired with Dana, has native reminders
const GOOGLE = 1003; // a Google-calendar user
const NO_ACCESS = 1004; // NATIVE, but without the reminders feature
const NOA = 1005; // NATIVE, Hebrew, unpaired
const STRANGER = 1009; // never registered

function makeUser(id: number, telegramId: number, extra: Record<string, unknown>): UserConfig {
  return {
    id, telegramId, name: 'Raziel', englishName: 'Raziel', gender: 'male', language: 'en',
    calendarSource: 'NATIVE', googleRefreshToken: '', pairingId: null, isAdmin: false,
    suspendedAt: null, unreachableSince: null, voiceInputEnabled: false,
    ...extra,
  } as unknown as UserConfig;
}

const USERS: Record<number, UserConfig> = {
  [RAZIEL]: makeUser(1, RAZIEL, { pairingId: 'pair-1' }),
  [GOOGLE]: makeUser(3, GOOGLE, { calendarSource: 'GOOGLE', googleRefreshToken: 'refresh-token' }),
  [NO_ACCESS]: makeUser(4, NO_ACCESS, {}),
  [NOA]: makeUser(5, NOA, { name: 'נועה', englishName: 'Noa', gender: 'female', language: 'he' }),
};
const DANA = { id: 2, name: 'Dana', englishName: 'Dana' }; // Raziel's partner, on Telegram
// Named so that neither person's name reaches the prompt through the calendar list.
const CALENDARS = [
  { calendarId: 'native:raziel-cal', labels: ['primary', 'yours'], name: 'Home', color: '#000' },
  { calendarId: 'native:dana-cal', labels: ['spouse'], name: 'Shared', color: '#111' },
];

// ---- Fakes ----

/** Gemini: each call takes the next scripted answer (model JSON, or an Error to throw). */
let geminiAnswers: Array<object | Error> = [];
let geminiPrompts: string[] = [];
const fakeGemini = {
  models: {
    generateContent: async (request: { contents: Array<{ parts: Array<{ text?: string }> }> }) => {
      geminiPrompts.push(request.contents[0].parts.map(p => p.text ?? '').join(''));
      const answer = geminiAnswers.shift();
      if (!answer) throw new Error('no scripted Gemini answer left');
      if (answer instanceof Error) throw answer;
      return { text: JSON.stringify(answer), usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } };
    },
  },
};

type Sent = { chatId: number | string; text: string; format?: string };
let sent: Sent[] = [];
let deleted: Array<number | string> = [];
let nextMessageId = 900;
const fakeService = {
  sendMessage: async (chatId: number | string, text: string, options?: { format?: string }) => {
    if (broken.send) throw new Error('the message was refused (smoke)');
    order.push('message');
    sent.push({ chatId, text, format: options?.format });
    return nextMessageId++;
  },
  deleteMessage: async (_chatId: number | string, messageId: number | string) => {
    deleted.push(messageId);
  },
  updateMessage: async () => {},
  sendTypingIndicator: async () => {},
};

type Card = { chatId: number; messageId: number | undefined; event: ParsedEvent; transcription: string; user: UserConfig; inputModality: string };
let cards: Card[] = [];
let bulkCards: Array<{ chatId: number | string; intents: VoiceIntentResult[]; transcription: string; inputModality: string }> = [];
let changeFlows: Array<{ kind: 'edit' | 'delete'; chatId: number; messageId: number | undefined; result: VoiceIntentResult; transcription: string; list?: unknown }> = [];
/** The reader's calendar list the fake read gives (calendar-list.ts), the reads asked, and whether a calendar is usable. */
const TYPED_LIST = { events: [], lines: ['1. Sunday 2026-12-20 | 08:00-14:00 | Kindergarten LISTMARK'], firstDay: '2026-12-19', lastDay: '2027-01-01', cut: false };
let listReads = 0;
let usable = true;
/** Sends that must fail: a single card, the bulk card, an edit or delete flow, a plain message, reminder resolution. */
let broken: { card?: boolean; bulk?: boolean; change?: boolean; send?: boolean; resolve?: boolean } = {};
/** Auto-creates asked for: the admin's switch is on here all along, and typed text must never reach it. */
let autoCreates = 0;
let pairAccepts: string[] = [];
let commands: string[] = [];
let supportChecks: number[] = [];
let resolveCalls: ParsedEvent[] = [];
let resolveOptions: Array<{ selfOnly?: boolean } | undefined> = [];
type Failure = { error: 'anchor_not_found' | 'anchor_ambiguous' | 'anchor_needs_time'; description: string };
/** sendAnchorQuestions calls, with how many cards were already shown at the time. */
let anchorCalls: Array<{ chatId: number | string; failures: Failure[]; language: string; service: unknown; answered: boolean; cardsBefore: number }> = [];
let captured: string[] = [];
let captures: Array<{ context: string; extra: Record<string, unknown>; severity: string }> = [];
/** What the person saw, in order: bulk, card, question, edit, delete, message. */
let order: string[] = [];
const locks = new Set<string>();

/**
 * Task 11's resolveReminderIntents as the typed route sees it. Each reminder create gets the
 * main calendar, the partner when asked for (and not selfOnly), its parsed time with end =
 * start, and "no time set" when date-only; an anchor is never found. Like the real one, it
 * resolves only `kind === 'reminder'` creates, swaps a failed one for an error intent with
 * no event, and passes every other intent through untouched.
 */
const fakeResolveIntents = async (
  _user: UserConfig, intents: VoiceIntentResult[], _timezone: string, options?: { selfOnly?: boolean }
) => {
  resolveOptions.push(options);
  if (broken.resolve) throw new Error('the partner could not be read (smoke)');
  const failures: Failure[] = [];
  const resolved = intents.map((intent): VoiceIntentResult => {
    const event = intent.event;
    if (intent.intent !== 'create' || event?.kind !== 'reminder') return intent;
    resolveCalls.push(event);
    if (event.anchor) {
      failures.push({ error: 'anchor_not_found', description: event.anchor.description });
      return { intent: 'create', confidence: intent.confidence, error: 'anchor_not_found' };
    }
    const forPartner = event.forPerson === 'partner' && !options?.selfOnly;
    return {
      ...intent,
      event: {
        ...event,
        calendarId: 'native:raziel-cal',
        calendarName: undefined,
        endTime: event.startTime,
        anchor: undefined,
        forUserId: forPartner ? DANA.id : null,
        forName: forPartner ? DANA.name : undefined,
        reminderNotice: event.allDay ? 'no_time_set' : undefined,
      },
    };
  });
  return { intents: resolved, failures };
};

/** Task 11's reminderPromptContext: Raziel and Dana, unless the caller leaves the partner out. */
const fakePromptContext = async (user: UserConfig, options?: { withPartner?: boolean }) => {
  const partner = user.id === 1 && options?.withPartner !== false ? DANA : null;
  return {
    userName: user.name,
    userEnglishName: user.englishName || null,
    partnerName: partner?.name ?? null,
    partnerEnglishName: partner?.englishName ?? null,
  };
};

const SRC = path.resolve(__dirname, '../src');
const noop = () => {};
const asyncNoop = async () => {};

/** Modules replaced by fakes, by file path. */
const stubs: Record<string, object> = {
  [`${SRC}/services/ai-provider.ts`]: {
    getGemini: () => fakeGemini,
    extractionConfig: () => ({}),
    generateAICompletion: async () => { throw new Error('no AI completion in this test'); },
    streamAICompletion: async () => { throw new Error('no AI stream in this test'); },
  },
  [`${SRC}/utils/redis.ts`]: { redis: { get: async () => null, set: async () => 'OK', del: async () => 0 } },
  [`${SRC}/utils/redis-lock.ts`]: {
    acquireVoiceLock: async (key: string) => (locks.has(key) ? false : (locks.add(key), true)),
    releaseVoiceLock: async (key: string) => { locks.delete(key); },
    // The calendar question step keeps its ask: claim alive while it runs (calendar-questions/answer.ts)
    keepVoiceLock: () => () => {},
    // The webhook's claim of the update (handleTelegramWebhook)
    keepLockAlive: () => () => {},
    asLockHolder: async (_holder: string, work: () => Promise<unknown>) => work(),
  },
  [`${SRC}/utils/prisma.ts`]: {
    prisma: new Proxy({}, { get: (_t, model) => { throw new Error(`the database was read (${String(model)})`); } }),
  },
  [`${SRC}/lib/error-capture.ts`]: {
    captureError: (_err: unknown, context: string, extra: Record<string, unknown> = {}, severity = 'error') => {
      captured.push(context);
      captures.push({ context, extra, severity });
    },
    captureWarning: noop,
    captureInfo: noop,
  },
  [`${SRC}/lib/user-moderation.ts`]: { isIdentifierBlocked: async () => false, isUserSuspended: () => false },
  [`${SRC}/lib/timezone.ts`]: { resolveUserTimezone: async () => IL },
  [`${SRC}/services/analytics-service.ts`]: { setUserContext: noop, addBreadcrumb: noop, trackActivityAsync: noop, trackActivity: asyncNoop },
  [`${SRC}/services/payment-handler.ts`]: { handlePreCheckoutQuery: asyncNoop, handleSuccessfulPayment: asyncNoop },
  [`${SRC}/services/user-service.ts`]: {
    getUserByTelegramId: async (telegramId: number) => USERS[Number(telegramId)] ?? null,
    getOrCreateUser: async (telegramId: number) => ({ user: USERS[Number(telegramId)], created: false }),
    getUserByWhatsAppPhone: async () => null,
    getOrCreateUserByWhatsApp: async () => null,
  },
  [`${SRC}/services/telegram/index.ts`]: {
    getBot: () => ({}),
    getMessagingService: () => fakeService,
    handleStartCommand: async () => { commands.push('/start'); },
    handleSummaryCommand: async () => { commands.push('/summary'); },
    handleWeatherCommand: async () => { commands.push('/weather'); },
    handleFeedbackCommand: async () => { commands.push('/feedback'); },
    handleConnectCommand: async () => { commands.push('/connect'); },
  },
  [`${SRC}/services/telegram/pair-handler.ts`]: {
    parseAcceptCommand: (text: string) => text.trim().match(/^\/?accept\s+([a-fA-F0-9]{16,})\s*$/)?.[1] ?? null,
    handlePairAccept: async (_chatId: number, _userId: number, token: string) => { pairAccepts.push(token); },
  },
  [`${SRC}/services/voice/index.ts`]: {
    handleVoiceMessage: asyncNoop,
    handleEventCallback: asyncNoop,
    handleEditCallback: asyncNoop,
    handleDeleteCallback: asyncNoop,
    handleEditIntent: async (chatId: number, messageId: number | undefined, result: VoiceIntentResult, transcription: string, ...rest: unknown[]) => {
      if (broken.change) throw new Error('the calendar could not be read (smoke)');
      order.push('edit');
      changeFlows.push({ kind: 'edit', chatId, messageId, result, transcription, list: rest[3] });
    },
    handleDeleteIntent: async (chatId: number, messageId: number | undefined, result: VoiceIntentResult, transcription: string, ...rest: unknown[]) => {
      order.push('delete');
      changeFlows.push({ kind: 'delete', chatId, messageId, result, transcription, list: rest[3] });
    },
  },
  [`${SRC}/services/voice/quick-correction.ts`]: { getQuickCorrection: async () => null, clearQuickCorrection: asyncNoop, extractFieldPatch: async () => null },
  [`${SRC}/services/voice/confirmations.ts`]: {
    escapeHtml: (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    showEventConfirmation: async (
      chatId: number, messageId: number | undefined, event: ParsedEvent, transcription: string, user: UserConfig,
      _adminFooter: string | undefined, inputModality: string
    ) => {
      if (broken.card) throw new Error('the card was refused (smoke)');
      order.push('card');
      cards.push({ chatId, messageId, event, transcription, user, inputModality });
    },
    zmanParseQuestion: async (results: VoiceIntentResult[], language: string) => {
      const refused = results.find(r => r.zmanParseError);
      return refused ? `ZMANLINE ${refused.zmanParseError} ${language}` : null;
    },
    sendAnchorQuestions: async (chatId: number | string, failures: Failure[], language: string, service: unknown, _userId: number, answered: boolean) => {
      if (failures.length > 0) order.push('question');
      anchorCalls.push({ chatId, failures, language, service, answered, cardsBefore: cards.length + bulkCards.length });
    },
  },
  [`${SRC}/services/voice/bulk-confirmations.ts`]: {
    showBulkConfirmation: async (
      chatId: number | string, intents: VoiceIntentResult[], _user: UserConfig, transcription: string,
      _t: unknown, _service: unknown, _timezone: string, inputModality: string
    ) => {
      if (broken.bulk) throw new Error('the list was refused (smoke)');
      order.push('bulk');
      bulkCards.push({ chatId, intents, transcription, inputModality });
      return 'bulk:1';
    },
  },
  // The admin's auto-create switch is on: voice would save a sure event at once
  [`${SRC}/services/voice/auto-create.ts`]: {
    isAutoCreateEnabled: async () => true,
    autoCreateEvent: async () => { autoCreates++; return true; },
  },
  [`${SRC}/services/reminder-cache.ts`]: { getVoiceAutoCreateHighConf: async () => { autoCreates++; return true; } },
  [`${SRC}/services/voice/calendar-list.ts`]: {
    readCalendarList: async () => { listReads++; return TYPED_LIST; },
    calendarListBlock: (list: typeof TYPED_LIST) => `BEGIN ITEMS\n${list.lines.join('\n')}\nEND ITEMS`,
    CALENDAR_LIST_DAYS: 14,
  },
  [`${SRC}/services/calendar-provider/index.ts`]: {
    hasUsableCalendar: async () => usable,
    getCalendarAssignmentsForUser: async () => CALENDARS,
  },
  [`${SRC}/services/native-reminders/support.ts`]: {
    getReminderSupport: async (user: UserConfig) => {
      supportChecks.push(user.id);
      // The Google user here has no reminders by plan (a Google user may have them now: they live in FamCal)
      if (user.calendarSource !== 'NATIVE') return { supported: false, reason: 'no_access' };
      if (user.id === 4) return { supported: false, reason: 'no_access' };
      return { supported: true };
    },
  },
  [`${SRC}/services/native-reminders/resolve.ts`]: {
    resolveReminderIntents: fakeResolveIntents,
    reminderPromptContext: fakePromptContext,
  },
};

// Static imports compile to require() and pass through Module._load.
const ModuleInternals = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown, isMain: boolean) => string;
};
const realLoad = ModuleInternals._load;
ModuleInternals._load = function (request, parent, isMain) {
  let resolved = request;
  try {
    resolved = ModuleInternals._resolveFilename(request, parent, isMain);
  } catch {}
  return stubs[resolved] ?? realLoad.call(this, request, parent, isMain);
};

// The webhook and the typed route load some modules with import(), which goes through the
// ES module loader instead; it gets the same fake, served as an ES module.
(globalThis as { smokeStubs?: typeof stubs }).smokeStubs = stubs;
Module.registerHooks({
  load(url, context, nextLoad) {
    const file = url.startsWith('file:') ? fileURLToPath(url) : '';
    const stub = stubs[file];
    if (!stub) return nextLoad(url, context);
    const names = Object.keys(stub).map(name => `export const ${name} = fake.${name};`).join('\n');
    return { format: 'module', shortCircuit: true, source: `const fake = globalThis.smokeStubs[${JSON.stringify(file)}];\n${names}\n` };
  },
});

// ---- Scenario helpers ----

function reset() {
  geminiAnswers = [];
  geminiPrompts = [];
  sent = [];
  deleted = [];
  cards = [];
  bulkCards = [];
  changeFlows = [];
  pairAccepts = [];
  commands = [];
  supportChecks = [];
  resolveCalls = [];
  resolveOptions = [];
  anchorCalls = [];
  captured = [];
  captures = [];
  order = [];
  broken = {};
  autoCreates = 0;
  listReads = 0;
  usable = true;
}

/** Every reminder the route asked about, across its sendAnchorQuestions calls. */
const askedAbout = () => anchorCalls.flatMap(c => c.failures);

let nextUpdateId = 1;
let nextUserMessageId = 1;

/** A private-chat text message, as Telegram posts it to the webhook. */
function textUpdate(fromId: number, text: string, messageId = nextUserMessageId++) {
  return {
    update_id: nextUpdateId++,
    message: { message_id: messageId, date: 0, text, from: { id: fromId, first_name: 'Raziel' }, chat: { id: fromId, type: 'private' } },
  };
}

/** Runs `fn` with the services' logs silenced. */
async function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const { log, warn, error } = console;
  console.log = noop;
  console.warn = noop;
  console.error = noop;
  try {
    return await fn();
  } finally {
    Object.assign(console, { log, warn, error });
  }
}

/** Posts one update to the real webhook; returns the HTTP status it answered. */
async function deliver(update: object): Promise<number> {
  const { handleTelegramWebhook } = await import('../src/services/webhook-handlers');
  let status = 0;
  await quietly(() => handleTelegramWebhook({ body: update }, { status: code => { status = code; return { json: noop }; } }));
  return status;
}

/** Model JSON for one create, as the text prompt asks for it. */
function createAnswer(event: Record<string, unknown>) {
  return { intent: 'create', confidence: 'high', event: { calendarId: 'native:dana-cal', calendarName: 'Shared', allDay: false, recurrence: null, ...event } };
}

const at = (local: string) => fromZonedTime(local, IL);
const iso = (d: Date | undefined) => (d && !isNaN(d.getTime()) ? d.toISOString() : String(d));

/** Nothing reached the user, the model or the cards. */
function assertUntouched() {
  assert(geminiPrompts.length === 0, `Gemini was called ${geminiPrompts.length} time(s)`);
  assert(sent.length === 0, `sent ${JSON.stringify(sent.map(s => s.text))}`);
  assert(cards.length === 0 && bulkCards.length === 0 && changeFlows.length === 0, 'a card or flow was shown');
  assert(anchorCalls.length === 0, 'the anchor questions were reached');
}

async function main() {
  const { hasReminderKeyword, asTypedReminder } = await import('../src/services/native-reminders/typed-route');
  const { processTextWithGemini } = await import('../src/services/forward-event/gemini-text');
  const { getBotMessage } = await import('../src/lib/bot-messages');
  const copy = (locale: string, key: string, params?: Record<string, string>) => getBotMessage(locale, `nativeReminders.${key}`, params);

  // ---- The keyword filter ----

  await check('keywords: English, Hebrew and Russian phrasings match, whatever the case', () => {
    const positives = [
      'Remind me to call the plumber Thursday at 10',
      'REMINDER: pay the electricity bill',
      "don't forget the milk",
      'Dont forget to call grandma',
      'Don’t forget to water the plants', // the curly apostrophe phone keyboards type
      'תזכיר לי להתקשר לאינסטלטור מחר',
      'תזכירי לדנה לקנות חלב',
      'תזכורת: לשלם ארנונה',
      'תמחק את כל התזכורות של מחר',
      'אפשר להזכיר לי בערב?',
      'אל תשכח לקנות לחם',
      'אל תשכחי את המפתחות',
      'Напомни мне позвонить маме завтра в 5',
      'напоминание: оплатить интернет',
      'Не забудь купить молоко',
      'reminderless', // the substring rule is accepted (spec §3.1)
    ];
    const missed = positives.filter(text => !hasReminderKeyword(text));
    assert(missed.length === 0, `not matched: ${JSON.stringify(missed)}`);
  });

  await check('keywords: the example an unplaced anchor suggests sending is itself typed-reminder text, in every language', async () => {
    const missed: string[] = [];
    for (const locale of ['en', 'he', 'ru']) {
      for (const key of ['notFound', 'ambiguous', 'needsTime']) {
        const text = await copy(locale, `anchor.${key}`, { description: 'dentist' });
        // The last quoted phrase is the example: “…”, "…" or «…»
        const example = [...text.matchAll(/[“"«]([^“”"«»]+)[”"»]/g)].pop()?.[1] ?? '';
        if (!example.includes('16:00') || !hasReminderKeyword(example)) missed.push(`${locale}:${key} → ${example || text}`);
      }
    }
    assert(missed.length === 0, missed.join('\n     '));
  });

  await check('keywords: ordinary chat does not match', () => {
    const negatives = ['hello', 'Can you remember the milk?', 'forget it', 'what time is the dentist?', 'מה נשמע', 'שכחתי', 'привет', 'я забыл', ''];
    const matched = negatives.filter(text => hasReminderKeyword(text));
    assert(matched.length === 0, `matched: ${JSON.stringify(matched)}`);
  });

  // ---- Coercion ----

  await check('coercion: a create read as an event becomes a zero-length reminder; edits pass through', () => {
    const start = at('2026-10-15T17:00:00');
    const created: VoiceIntentResult = {
      intent: 'create', confidence: 'high',
      // An event carries no kind (Task 10 sets it only on reminders)
      event: { title: 'Dentist', startTime: start, endTime: at('2026-10-15T18:00:00'), allDay: false, confidence: 'high' },
    };
    const coerced = asTypedReminder(created);
    assert(coerced.event?.kind === 'reminder', `kind ${coerced.event?.kind}`);
    assert(iso(coerced.event?.endTime) === iso(start) && iso(coerced.event?.startTime) === iso(start), `${iso(coerced.event?.startTime)} - ${iso(coerced.event?.endTime)}`);
    assert(created.event?.kind === undefined && iso(created.event?.endTime) === iso(at('2026-10-15T18:00:00')), 'the input was changed');
    const edit: VoiceIntentResult = { intent: 'edit', confidence: 'high', eventReference: { type: 'by_description', description: 'dentist' } };
    assert(asTypedReminder(edit) === edit, 'an edit was rewritten');
  });

  // ---- Text extraction marks typed text ----

  await check('extraction: forwarded text keeps its exact header; typed text says it was typed by the user', async () => {
    reset();
    geminiAnswers = [{ intent: 'none' }, { intent: 'none' }];
    await quietly(() => processTextWithGemini('dinner Friday at 7', 'en', [], IL));
    await quietly(() => processTextWithGemini('remind me to call mom', 'en', [], IL, { userName: 'Raziel' }, 'typed'));
    const [forwarded, typed] = geminiPrompts;
    assert(forwarded.endsWith('\n\nFORWARDED MESSAGE:\ndinner Friday at 7'), `forwarded ends ${JSON.stringify(forwarded.slice(-60))}`);
    assert(!forwarded.includes('TYPED MESSAGE'), 'the forwarded prompt mentions typed text');
    assert(/\n\nTYPED MESSAGE \(the user typed this to you directly[^\n]*\):\nremind me to call mom$/.test(typed), `typed ends ${JSON.stringify(typed.slice(-160))}`);
    assert(!typed.includes('FORWARDED MESSAGE:'), 'the typed prompt calls itself forwarded');
  });

  // ---- The webhook: who goes to the typed route ----

  await check('webhook: a supported user typing a reminder gets "On it…", then a reminder card', async () => {
    reset();
    geminiAnswers = [createAnswer({ title: 'Call mom', startDate: '2026-10-15', startTime: '17:00', kind: 'reminder', forPerson: 'self' })];
    const text = 'Remind me to call mom tomorrow at 17:00';
    const status = await deliver(textUpdate(RAZIEL, text));
    assert(status === 200, `status ${status}`);
    assert(sent[0]?.text === (await copy('en', 'typed.processing')) && sent[0].chatId === RAZIEL, `first message ${JSON.stringify(sent[0])}`);
    assert(deleted.length === 1 && deleted[0] === 900, `deleted ${JSON.stringify(deleted)}`);
    assert(sent.length === 1, `also sent ${JSON.stringify(sent.slice(1).map(s => s.text))}`);
    assert(cards.length === 1, `${cards.length} cards`);
    const card = cards[0];
    assert(card.chatId === RAZIEL && card.messageId === undefined, `card at ${card.chatId}/${card.messageId}`);
    assert(card.transcription === text && card.inputModality === 'text', `card from ${card.inputModality}: ${card.transcription}`);
    assert(card.event.kind === 'reminder', `kind ${card.event.kind}`);
    assert(iso(card.event.startTime) === iso(at('2026-10-15T17:00:00')) && iso(card.event.endTime) === iso(card.event.startTime),
      `${iso(card.event.startTime)} - ${iso(card.event.endTime)}`);
    assert(card.event.calendarId === 'native:raziel-cal' && card.event.calendarName === undefined,
      `calendar ${card.event.calendarId} / ${card.event.calendarName}`);
    assert(card.event.forUserId === null && card.event.forName === undefined && card.event.reminderNotice === undefined,
      `for ${card.event.forUserId} (${card.event.forName}), notice ${card.event.reminderNotice}`);
    assert(askedAbout().length === 0, `asked about ${JSON.stringify(askedAbout())}`);
    assert(geminiPrompts.length === 1 && geminiPrompts[0].includes('TYPED MESSAGE (') && geminiPrompts[0].endsWith(text), 'not extracted as typed text');
    assert(liveIntervals.size === 0, `${liveIntervals.size} typing interval(s) still running`);
  });

  await check('webhook: the prompt carries the user and the partner, and the card says who it is for', async () => {
    reset();
    geminiAnswers = [createAnswer({ title: 'Buy milk', startDate: '2026-10-15', startTime: '09:00', kind: 'reminder', forPerson: 'partner' })];
    await deliver(textUpdate(RAZIEL, 'remind Dana to buy milk tomorrow morning'));
    // Only the rules above the message count: the message itself says "Dana".
    const rules = (geminiPrompts[0] ?? '').split('TYPED MESSAGE (')[0];
    assert(rules.includes('Raziel') && rules.includes('Dana'), 'the prompt lacks the names');
    assert(resolveCalls[0]?.forPerson === 'partner', `resolved for ${resolveCalls[0]?.forPerson}`);
    // Typed text is the user's own words: "remind Dana" may be for the partner
    assert(resolveOptions.length === 1 && !resolveOptions[0]?.selfOnly, `resolved with ${JSON.stringify(resolveOptions)}`);
    // forName is what the card's "for Dana" and the "I'll remind Dana" reply read
    const event = cards[0]?.event;
    assert(event?.forUserId === DANA.id && event.forName === 'Dana', `card for ${event?.forUserId} (${event?.forName})`);
  });

  await check('webhook: a Google user typing "remind me" is ignored as before', async () => {
    reset();
    const status = await deliver(textUpdate(GOOGLE, 'remind me to call mom at 5'));
    assert(status === 200, `status ${status}`);
    assertUntouched();
  });

  await check('webhook: a NATIVE user without the reminders feature is ignored as before', async () => {
    reset();
    await deliver(textUpdate(NO_ACCESS, 'remind me to call mom at 5'));
    assert(supportChecks.includes(4), 'support was not checked');
    assertUntouched();
  });

  await check('webhook: text with no keyword is ignored without a support check', async () => {
    reset();
    await deliver(textUpdate(RAZIEL, 'hello there'));
    assert(supportChecks.length === 0, `support checked for ${supportChecks.join(', ')}`);
    assertUntouched();
  });

  await check('webhook: an unregistered sender and an unknown command are ignored', async () => {
    reset();
    await deliver(textUpdate(STRANGER, 'remind me to call mom at 5'));
    await deliver(textUpdate(RAZIEL, '/remind me to call mom at 5'));
    assert(supportChecks.length === 0, `support checked for ${supportChecks.join(', ')}`);
    assertUntouched();
  });

  await check('webhook: "accept <token>" and commands still take their own branches', async () => {
    reset();
    await deliver(textUpdate(RAZIEL, 'accept 0123456789abcdef'));
    await deliver(textUpdate(RAZIEL, '/summary remind me'));
    assert(pairAccepts.join() === '0123456789abcdef', `pair accepts ${JSON.stringify(pairAccepts)}`);
    assert(commands.join() === '/summary', `commands ${JSON.stringify(commands)}`);
    assertUntouched();
  });

  await check('webhook: a redelivered update is handled once', async () => {
    reset();
    geminiAnswers = [createAnswer({ title: 'Call mom', startDate: '2026-10-15', startTime: '17:00', kind: 'reminder' })];
    const update = textUpdate(RAZIEL, 'remind me to call mom tomorrow at 17:00');
    await deliver(update);
    await deliver(update);
    assert(geminiPrompts.length === 1, `extracted ${geminiPrompts.length} times`);
    assert(cards.length === 1 && sent.length === 1, `${cards.length} cards, ${sent.length} messages`);
  });

  // ---- The typed route: what the extraction becomes ----

  await check('typed: a create the model read as an event still becomes a reminder card', async () => {
    reset();
    geminiAnswers = [createAnswer({ title: 'Parent-teacher meeting', startDate: '2026-10-20', startTime: '16:30', endDate: '2026-10-20', endTime: '17:30', kind: 'event' })];
    await deliver(textUpdate(RAZIEL, "Don't forget the parent-teacher meeting Tuesday at 16:30"));
    assert(resolveCalls[0]?.kind === 'reminder', `resolved a ${resolveCalls[0]?.kind}`);
    const event = cards[0]?.event;
    assert(event?.kind === 'reminder', `card kind ${event?.kind}`);
    assert(iso(event.startTime) === iso(at('2026-10-20T16:30:00')) && iso(event.endTime) === iso(event.startTime),
      `${iso(event.startTime)} - ${iso(event.endTime)}`);
  });

  await check('typed: a date-only reminder carries the resolution notice to the card', async () => {
    reset();
    geminiAnswers = [createAnswer({ title: 'Pay the bill', startDate: '2026-10-15', allDay: true, kind: 'reminder' })];
    await deliver(textUpdate(RAZIEL, 'remind me to pay the bill tomorrow'));
    const event = cards[0]?.event;
    assert(event?.allDay === true && event.reminderNotice === 'no_time_set', `allDay ${event?.allDay}, notice ${event?.reminderNotice}`);
  });

  await check('typed: two reminders in one message get the bulk card, both as reminders', async () => {
    reset();
    geminiAnswers = [{
      intents: [
        createAnswer({ title: 'Call mom', startDate: '2026-10-15', startTime: '17:00', kind: 'reminder' }),
        createAnswer({ title: 'Buy bread', startDate: '2026-10-15', startTime: '19:00', endDate: '2026-10-15', endTime: '20:00', kind: 'event' }),
      ],
    }];
    const text = 'remind me to call mom at 17:00 and to buy bread at 19:00 tomorrow';
    await deliver(textUpdate(RAZIEL, text));
    assert(cards.length === 0 && bulkCards.length === 1, `${cards.length} cards, ${bulkCards.length} bulk cards`);
    const bulk = bulkCards[0];
    assert(bulk.transcription === text && bulk.intents.length === 2, `${bulk.intents.length} intents`);
    for (const intent of bulk.intents) {
      const e = intent.event;
      assert(e?.kind === 'reminder' && iso(e.endTime) === iso(e.startTime) && e.calendarId === 'native:raziel-cal',
        `${e?.title}: ${e?.kind} ${iso(e?.startTime)} - ${iso(e?.endTime)} on ${e?.calendarId}`);
    }
  });

  await check('typed: an anchor that is not found gets only the question: no card, no "not understood"', async () => {
    reset();
    const description = 'dentist <Dr. Cohen & co>';
    geminiAnswers = [createAnswer({ title: 'Leave for the dentist', kind: 'reminder', anchor: { description, offsetMinutes: -60 } })];
    await deliver(textUpdate(RAZIEL, 'remind me an hour before the dentist <Dr. Cohen & co>'));
    assert(cards.length === 0 && bulkCards.length === 0, 'a card was shown');
    const asked = anchorCalls.filter(c => c.failures.length > 0);
    assert(asked.length === 1, `${asked.length} anchor question call(s)`);
    assert(asked[0].chatId === RAZIEL && asked[0].language === 'en' && asked[0].service === fakeService,
      `asked at ${asked[0].chatId} in ${asked[0].language}`);
    // The description goes over as typed; Task 11's sendAnchorQuestions escapes it for HTML.
    assert(JSON.stringify(asked[0].failures) === JSON.stringify([{ error: 'anchor_not_found', description }]),
      `asked about ${JSON.stringify(asked[0].failures)}`);
    // Only "On it…" was sent, and it went
    assert(sent.length === 1 && deleted.length === 1, `sent ${JSON.stringify(sent.map(s => s.text))}, deleted ${deleted.length}`);
  });

  await check('typed: a reminder next to an anchor that is not found gets its card, then the question', async () => {
    reset();
    geminiAnswers = [{
      intents: [
        createAnswer({ title: 'Call mom', startDate: '2026-10-15', startTime: '17:00', kind: 'reminder' }),
        createAnswer({ title: 'Leave for the dentist', kind: 'reminder', anchor: { description: 'dentist', offsetMinutes: -60 } }),
      ],
    }];
    await deliver(textUpdate(RAZIEL, 'remind me to call mom tomorrow at 17:00, and an hour before the dentist'));
    assert(cards.length === 1 && bulkCards.length === 0 && cards[0].event.title === 'Call mom',
      `${cards.length} cards (${cards.map(c => c.event.title).join(', ')}), ${bulkCards.length} bulk cards`);
    const asked = anchorCalls.filter(c => c.failures.length > 0);
    assert(asked.length === 1 && JSON.stringify(asked[0].failures) === JSON.stringify([{ error: 'anchor_not_found', description: 'dentist' }]),
      `asked about ${JSON.stringify(askedAbout())}`);
    assert(asked[0].cardsBefore === 1, 'the question came before the card');
    assert(sent.length === 1, `also sent ${JSON.stringify(sent.slice(1).map(s => s.text))}`);
  });

  await check('typed: "move the reminder…" goes to the edit flow with the typed text', async () => {
    reset();
    const edit = { intent: 'edit', confidence: 'high', eventReference: { type: 'by_description', description: 'call mom' }, editRequest: { newStartTime: '18:00' } };
    geminiAnswers = [edit];
    const text = 'move the call mom reminder to 18:00';
    await deliver(textUpdate(RAZIEL, text));
    assert(changeFlows.length === 1 && changeFlows[0].kind === 'edit', `flows ${JSON.stringify(changeFlows.map(f => f.kind))}`);
    const flow = changeFlows[0];
    assert(flow.chatId === RAZIEL && flow.messageId === undefined && flow.transcription === text, `edit at ${flow.chatId}/${flow.messageId}: ${flow.transcription}`);
    assert(flow.result.editRequest?.newStartTime === '18:00' && flow.result.eventReference?.description === 'call mom', 'the edit request was lost');
    assert(cards.length === 0 && resolveCalls.length === 0, 'an edit was treated as a create');
  });

  await check('typed: "stop reminding me…" goes to the delete flow with its scope', async () => {
    reset();
    geminiAnswers = [{ intent: 'delete', confidence: 'high', scope: 'all', eventReference: { type: 'by_description', description: 'water the plants' } }];
    await deliver(textUpdate(RAZIEL, 'stop reminding me to water the plants'));
    assert(changeFlows.length === 1 && changeFlows[0].kind === 'delete' && changeFlows[0].result.scope === 'all',
      `flows ${JSON.stringify(changeFlows.map(f => [f.kind, f.result.scope]))}`);
  });

  await check('typed: nothing usable gets the typed "not understood" copy', async () => {
    reset();
    geminiAnswers = [{ intent: 'none', confidence: 'high', error: 'No calendar event information found in this message.' }];
    await deliver(textUpdate(RAZIEL, 'I did the reminder thing already'));
    assert(cards.length === 0 && changeFlows.length === 0, 'a card or flow was shown');
    assert(sent.at(-1)?.text === (await copy('en', 'typed.notUnderstood')), `last message ${JSON.stringify(sent.at(-1)?.text)}`);
    assert(deleted.length === 1, 'the "On it…" message stayed');
  });

  await check('typed: an extraction failure answers "not understood", reports it and stops typing', async () => {
    reset();
    geminiAnswers = [new Error('503 overloaded'), new Error('503 overloaded')];
    const status = await deliver(textUpdate(RAZIEL, 'remind me to call mom'));
    assert(status === 200, `status ${status}`);
    assert(sent.at(-1)?.text === (await copy('en', 'typed.notUnderstood')), `last message ${JSON.stringify(sent.at(-1)?.text)}`);
    assert(captured.includes('native-reminders-typed'), `captured ${JSON.stringify(captured)}`);
    assert(deleted.length === 1, 'the "On it…" message stayed');
    assert(liveIntervals.size === 0, `${liveIntervals.size} typing interval(s) still running`);
  });

  // ---- Typed changes (spec docs/superpowers/specs/2026-12-19-calendar-aware-reader-design.md §2.5) ----
  const { handleTypedReminderText } = await import('../src/services/native-reminders/typed-route');
  let typedMessageId = 5000;
  /** Runs the changes-only step for Raziel, the console's lines kept. */
  const changeStep = async (text: string, voiceEvents: boolean | Error = true, user: UserConfig = USERS[RAZIEL]) => {
    const lines: string[] = [];
    const { log, warn, error } = console;
    console.log = console.warn = console.error = (...args: unknown[]) => lines.push(args.map(String).join(' '));
    try {
      await handleTypedReminderText(user, user.telegramId!, text, typedMessageId++, 'change', {
        voiceEvents: async () => {
          if (voiceEvents instanceof Error) throw voiceEvents;
          return voiceEvents;
        },
      });
    } finally {
      Object.assign(console, { log, warn, error });
    }
    return lines.filter(l => l.startsWith('[typed-change]'));
  };

  await check('change: an edit gets its card with the list, and the reader saw the list', async () => {
    reset();
    geminiAnswers = [{ intent: 'edit', confidence: 'high', eventReference: { type: 'by_description', description: 'kindergarten', item: 1 }, editRequest: { newEndTime: '12:00' } }];
    await changeStep('Noa finishes at 12 tomorrow');
    assert(listReads === 1 && geminiPrompts.length === 1 && geminiPrompts[0].includes('Kindergarten LISTMARK'), `list reads ${listReads}; prompts ${geminiPrompts.length}`);
    assert(changeFlows.length === 1 && changeFlows[0].kind === 'edit' && changeFlows[0].list === TYPED_LIST && changeFlows[0].result.eventReference?.item === 1, JSON.stringify(changeFlows.map(f => [f.kind, !!f.list])));
  });

  await check('change: no "On it…" note and no other message when an edit is found', async () => {
    reset();
    geminiAnswers = [{ intent: 'delete', confidence: 'high', eventReference: { type: 'by_description', description: 'school' } }];
    await changeStep('no school on Sunday');
    assert(sent.length === 0 && changeFlows.length === 1 && changeFlows[0].kind === 'delete', `sent ${JSON.stringify(sent.map(m => m.text))}`);
    assert(liveIntervals.size === 0, `${liveIntervals.size} typing interval(s) still running`);
  });

  // ---- Typed events (spec docs/superpowers/specs/2026-12-25-typed-events-design.md) ----
  const LUNCH = createAnswer({ title: 'Lunch', startDate: '2026-12-20', startTime: '13:00', endDate: '2026-12-20', endTime: '14:00', location: 'Cafe Secret' });
  const DENTIST = createAnswer({ title: 'Dentist', startDate: '2026-12-21', startTime: '09:00', endDate: '2026-12-21', endTime: '10:00' });
  const CALL = createAnswer({ title: 'Call Dana', startDate: '2026-12-21', startTime: '17:00', kind: 'reminder' });
  /** The reader meant a new event and gave no day. */
  const NO_DAY = createAnswer({ title: 'Dentist', startDate: null, startTime: '09:00', endTime: '10:00' });
  const LOST_ANCHOR = createAnswer({ title: 'Leave', kind: 'reminder', anchor: { description: 'dentist', offsetMinutes: -60 } });
  const ZMAN_AND_CLOCK = createAnswer({ title: 'Candles', kind: 'reminder', startTime: '17:30', zman: { name: 'SHKIA', offsetMinutes: -10 } });
  const MOVE = { intent: 'edit', confidence: 'high', eventReference: { type: 'by_description', description: 'kindergarten', item: 1 }, editRequest: { newEndTime: '12:00' } };
  const DROP = { intent: 'delete', confidence: 'high', eventReference: { type: 'by_description', description: 'school' } };
  const NOTHING = { intent: 'none', confidence: 'high', error: 'No calendar event information found in this message.' };
  const unclear = (locale: string) => copy(locale, 'typed.eventUnclear');
  const tryAgain = (locale: string) => copy(locale, 'typed.changeFailed');
  const readLine = (counts: Partial<Record<'event' | 'reminder' | 'edit' | 'delete' | 'unreadable', number>>) =>
    `[typed-change] user 1: read ${(['event', 'reminder', 'edit', 'delete', 'unreadable'] as const).map(k => `${k}=${counts[k] ?? 0}`).join(' ')}`;
  /** No line and no report holds the text, a title, a place, a name or a chat id. */
  const assertNoWords = (lines: string[]) => {
    const said = lines.join('\n') + JSON.stringify(captures);
    for (const word of ['Lunch', 'Dentist', 'Dana', 'Cafe', 'Leave', 'Candles', 'typed words', String(RAZIEL)]) assert(!said.includes(word), `${word} reached a log line or a report: ${said}`);
  };
  const several = (...intents: object[]) => ({ intents });

  await check('typed event: one event gets the card, from text and as an event; nothing is saved, whatever the auto-create switch says', async () => {
    reset();
    geminiAnswers = [LUNCH];
    const lines = await changeStep('typed words: lunch on Sunday at 13:00');
    assert(cards.length === 1 && bulkCards.length === 0 && sent.length === 0 && order.join() === 'card', `seen: ${order.join()}`);
    const { event, inputModality, transcription, chatId, messageId } = cards[0];
    assert(inputModality === 'text' && transcription === 'typed words: lunch on Sunday at 13:00' && chatId === RAZIEL && messageId === undefined, JSON.stringify(cards[0]));
    assert(event.kind === undefined && event.title === 'Lunch' && event.location === 'Cafe Secret' && event.calendarId === 'native:dana-cal', JSON.stringify(event));
    assert(iso(event.startTime) === iso(at('2026-12-20T13:00:00')) && iso(event.endTime) === iso(at('2026-12-20T14:00:00')), `${iso(event.startTime)} - ${iso(event.endTime)}`);
    assert(autoCreates === 0, 'the auto-create switch was asked');
    assert(geminiPrompts.length === 1, `${geminiPrompts.length} model calls`);
    assert(JSON.stringify(lines) === JSON.stringify([readLine({ event: 1 }), '[typed-change] user 1: sent card']), JSON.stringify(lines));
    assertNoWords(lines);
    assert(liveIntervals.size === 0, `${liveIntervals.size} typing interval(s) still running`);
  });

  await check('typed event: several get one bulk card, from text', async () => {
    reset();
    geminiAnswers = [several(LUNCH, DENTIST)];
    const lines = await changeStep('typed words, twice');
    assert(bulkCards.length === 1 && cards.length === 0 && sent.length === 0, `seen: ${order.join()}`);
    assert(bulkCards[0].inputModality === 'text' && bulkCards[0].transcription === 'typed words, twice', JSON.stringify(bulkCards[0].inputModality));
    assert(bulkCards[0].intents.map(i => `${i.event?.title}:${i.event?.kind}`).join() === 'Lunch:undefined,Dentist:undefined', JSON.stringify(bulkCards[0].intents));
    assert(autoCreates === 0 && lines[0] === readLine({ event: 2 }), JSON.stringify(lines));
    assertNoWords(lines);
  });

  await check('typed event: one item the model put in an "intents" list of its own is read like any other, whatever the top level says beside it', async () => {
    for (const top of [{}, { intent: 'create', event: null }, { intent: 'none' }]) {
      for (const [item, seen, counts] of [[LUNCH, 'card', { event: 1 }], [CALL, 'card', { reminder: 1 }], [MOVE, 'edit', { edit: 1 }], [DROP, 'delete', { delete: 1 }], [NO_DAY, 'message', { unreadable: 1 }]] as const) {
        reset();
        geminiAnswers = [{ ...top, ...several(item) }];
        const lines = await changeStep('typed words');
        assert(order.join() === seen && lines[0] === readLine(counts), `${JSON.stringify(top)} ${seen}: seen ${order.join()}; ${JSON.stringify(lines)}`);
      }
    }
    // An empty item, or one that is "none", names nothing
    for (const item of [NOTHING, {}]) {
      reset();
      geminiAnswers = [{ intent: 'none', ...several(item) }];
      const lines = await changeStep('typed words');
      assert(order.length === 0 && JSON.stringify(lines) === JSON.stringify(['[typed-change] user 1: read nothing; no reply']), `${JSON.stringify(item)}: seen ${order.join()}; ${JSON.stringify(lines)}`);
    }
    // What the top level names itself wins: the list only repeats it
    reset();
    geminiAnswers = [{ ...LUNCH, ...several(DENTIST) }];
    await changeStep('typed words');
    assert(cards.length === 1 && cards[0].event.title === 'Lunch', JSON.stringify(cards.map(c => c.event.title)));
  });

  await check('typed event: more than ten items are cut to ten, with one line that says how many there were', async () => {
    const { extractIntents } = await import('../src/services/voice/gemini-voice');
    const said: string[] = [];
    const { log } = console;
    console.log = (...args: unknown[]) => { said.push(args.map(String).join(' ')); };
    try {
      for (const n of [10, 12]) {
        const read = extractIntents(several(...Array.from({ length: n }, () => LUNCH)), CALENDARS as never, IL);
        assert(read.length === 10, `${n}: read ${read.length}`);
      }
    } finally {
      console.log = log;
    }
    assert(JSON.stringify(said) === JSON.stringify(['[Gemini] the model listed 12 items; only the first 10 are read']), JSON.stringify(said));
  });

  await check('typed event: the kinds stay as read: an event stays an event beside a reminder, which is resolved as the person\'s own words', async () => {
    reset();
    geminiAnswers = [several(LUNCH, { ...CALL, event: { ...CALL.event, forPerson: 'partner' } })];
    const lines = await changeStep('typed words with a call');
    const [event, reminder] = bulkCards[0]?.intents.map(i => i.event) ?? [];
    assert(event?.kind === undefined && iso(event?.endTime) === iso(at('2026-12-20T14:00:00')), JSON.stringify(event));
    assert(reminder?.kind === 'reminder' && reminder.calendarId === 'native:raziel-cal' && reminder.forName === 'Dana', JSON.stringify(reminder));
    assert(resolveOptions.length === 1 && !resolveOptions[0]?.selfOnly, JSON.stringify(resolveOptions));
    assert(lines[0] === readLine({ event: 1, reminder: 1 }), JSON.stringify(lines));
    assertNoWords(lines);
  });

  await check('typed event: a reminder read without a reminder word gets the reminder card', async () => {
    reset();
    geminiAnswers = [CALL];
    const lines = await changeStep('call on Monday at 17:00');
    assert(cards.length === 1 && cards[0].event.kind === 'reminder' && cards[0].event.calendarId === 'native:raziel-cal' && cards[0].inputModality === 'text', JSON.stringify(cards[0]?.event));
    assert(lines[0] === readLine({ reminder: 1 }), JSON.stringify(lines));
  });

  await check('typed event: a person with no reminders gets an event as read, and no reminder is resolved', async () => {
    reset();
    geminiAnswers = [LUNCH];
    await changeStep('lunch on Sunday at 13:00', true, USERS[NO_ACCESS]);
    assert(cards.length === 1 && cards[0].event.kind === undefined && resolveOptions.length === 0, `cards ${cards.length}, resolved ${resolveOptions.length}`);
  });

  await check('typed event: an event the model gave with a remark in "error" still gets its card, as voice\'s does', async () => {
    reset();
    geminiAnswers = [{ ...LUNCH, error: 'The place may be wrong' }];
    await changeStep('lunch on Sunday at 13:00');
    assert(order.join() === 'card', `seen: ${order.join()}`);
  });

  await check('typed event: a new event beside a change gives both, the new one first; only the first change is acted on', async () => {
    reset();
    geminiAnswers = [several(MOVE, LUNCH, DROP)];
    const lines = await changeStep('typed words, new and moved');
    assert(order.join() === 'card,edit' && changeFlows[0].list === TYPED_LIST, `seen: ${order.join()}`);
    assert(JSON.stringify(lines) === JSON.stringify([readLine({ event: 1, edit: 1, delete: 1 }), '[typed-change] user 1: sent card,edit']), JSON.stringify(lines));
  });

  await check('typed event: the change failing leaves the card: a warning of its own, and no word that anything failed', async () => {
    reset();
    broken = { change: true };
    geminiAnswers = [several(LUNCH, MOVE)];
    const lines = await changeStep('typed words, new and moved');
    assert(order.join() === 'card', `seen: ${order.join()}`);
    assert(JSON.stringify(captures) === JSON.stringify([{ context: 'typed-change-part', extra: { user_id: 1, part: 'edit' }, severity: 'warning' }]), JSON.stringify(captures));
    assert(lines[1] === '[typed-change] user 1: sent card; failed edit (Error)', JSON.stringify(lines));
    assertNoWords(lines);
  });

  await check('typed event: the card failing does not stop the change', async () => {
    reset();
    broken = { card: true };
    geminiAnswers = [several(LUNCH, MOVE)];
    const lines = await changeStep('typed words, new and moved');
    assert(order.join() === 'edit' && captures.length === 1 && captures[0].severity === 'warning' && captures[0].extra.part === 'card', `seen: ${order.join()}; ${JSON.stringify(captures)}`);
    assert(lines[1] === '[typed-change] user 1: sent edit; failed card (Error)', JSON.stringify(lines));
  });

  await check('typed event: reminders that can\'t be resolved do not stop the event beside them', async () => {
    reset();
    broken = { resolve: true };
    geminiAnswers = [several(LUNCH, CALL, LOST_ANCHOR)];
    await changeStep('typed words with a call');
    assert(order.join() === 'card' && cards[0].event.title === 'Lunch' && cards[0].event.kind === undefined, `seen: ${order.join()}`);
    assert(captures.length === 1 && captures[0].severity === 'warning' && captures[0].extra.part === 'resolve', JSON.stringify(captures));
  });

  await check('typed event: with nothing sent at all, the failure is one report and the try-again line', async () => {
    for (const intents of [[LUNCH], [LUNCH, MOVE], [NO_DAY, MOVE]]) {
      reset();
      broken = { card: true, change: true };
      geminiAnswers = [intents.length > 1 ? several(...intents) : intents[0]];
      const lines = await changeStep('typed words');
      assert(sent.length === 1 && sent[0].text === (await tryAgain('en')), JSON.stringify(sent.map(m => m.text)));
      assert(captures.filter(c => c.context === 'typed-change' && c.severity === 'error').length === 1, JSON.stringify(captures));
      assert(/^\[typed-change\] user 1: failed at (card|edit) \(Error\); answered with the try-again line$/.test(lines.at(-1)!), JSON.stringify(lines));
      assertNoWords(lines);
    }
  });

  await check('typed event: ordinary chat gets nothing: no card, no "On it…", no message, whatever words the model put in "error"', async () => {
    for (const answer of [NOTHING, { intent: 'none', confidence: 'low' }, { intent: 'none', error: 'Missing date/time fields' }, { intent: 'question' }, several(NOTHING, NOTHING)]) {
      reset();
      geminiAnswers = [answer];
      const lines = await changeStep('thanks, see you at the dentist');
      assert(order.length === 0 && anchorCalls.length === 0 && deleted.length === 0, `seen: ${order.join()}`);
      assert(JSON.stringify(lines) === JSON.stringify(['[typed-change] user 1: read nothing; no reply']), JSON.stringify(lines));
      assert(liveIntervals.size === 0, `${liveIntervals.size} typing interval(s) still running`);
    }
  });

  await check('typed event: a new one with no day or an unreadable time gets the "couldn\'t tell when" line once, in en, he and ru', async () => {
    const lines3 = await Promise.all(['en', 'he', 'ru'].map(unclear));
    assert(new Set(lines3).size === 3 && lines3.every(l => !l.includes('eventUnclear')), JSON.stringify(lines3));
    for (const [i, locale] of ['en', 'he', 'ru'].entries()) {
      const bad = createAnswer({ title: 'Dentist', startDate: '2026-12-21', startTime: 'nine', endDate: '2026-12-21', endTime: 'ten' });
      for (const answer of [NO_DAY, bad, { intent: 'create', confidence: 'low', event: null }, several(NO_DAY, bad)]) {
        reset();
        geminiAnswers = [answer];
        const user = { ...USERS[RAZIEL], language: locale } as UserConfig;
        const lines = await changeStep('dentist', true, user);
        assert(sent.length === 1 && sent[0].text === lines3[i] && order.join() === 'message', `${locale}: ${JSON.stringify(sent.map(m => m.text))}`);
        assert(lines[0] === readLine({ unreadable: 'intents' in answer ? 2 : 1 }) && lines[1] === '[typed-change] user 1: sent unclear', JSON.stringify(lines));
        assert(captures.length === 0, JSON.stringify(captures));
      }
    }
  });

  await check('typed event: the "couldn\'t tell when" line is not sent when something else got an answer', async () => {
    for (const [other, seen] of [[LUNCH, 'card'], [MOVE, 'edit'], [LOST_ANCHOR, 'question'], [ZMAN_AND_CLOCK, 'message']] as const) {
      reset();
      geminiAnswers = [several(NO_DAY, other)];
      const lines = await changeStep('typed words');
      assert(order.join() === seen && !sent.some(m => m.text.includes('Looks like an event')), `${seen}: seen ${order.join()} ${JSON.stringify(sent.map(m => m.text))}`);
      assert(lines[0].includes('unreadable='), JSON.stringify(lines));
    }
  });

  await check('typed event: a reminder that can\'t be placed gets its question, after the card of what could', async () => {
    reset();
    geminiAnswers = [several(LOST_ANCHOR, LUNCH)];
    const lines = await changeStep('typed words, an hour before the dentist');
    assert(order.join() === 'card,question' && askedAbout()[0].description === 'dentist' && anchorCalls[0].language === 'en', `seen: ${order.join()}`);
    assert(sent.length === 0 && lines[1] === '[typed-change] user 1: sent card,question', JSON.stringify(lines));
    assert(anchorCalls[0].answered === true, 'the question step was not told a card went out');
    reset();
    geminiAnswers = [LOST_ANCHOR];
    await changeStep('typed words, an hour before the dentist');
    assert(order.join() === 'question' && anchorCalls.at(-1)?.answered === false, `alone: ${order.join()}`);
  });

  await check('typed event: a zman the parser refused gets its one line, alone and beside an event\'s card', async () => {
    reset();
    geminiAnswers = [ZMAN_AND_CLOCK];
    const lines = await changeStep('candles ten minutes before sunset at 17:30');
    assert(sent.length === 1 && sent[0].text === 'ZMANLINE with_clock_time en' && order.join() === 'message', JSON.stringify(sent));
    assert(lines[0] === readLine({ unreadable: 1 }) && lines[1] === '[typed-change] user 1: sent zman', JSON.stringify(lines));
    reset();
    geminiAnswers = [several(ZMAN_AND_CLOCK, LUNCH)];
    await changeStep('typed words');
    assert(order.join() === 'card,message' && sent[0].text === 'ZMANLINE with_clock_time en', `beside an event: ${order.join()}`);
  });

  await check('typed event: a Hebrew and a Russian person get the card in their own chat', async () => {
    for (const user of [USERS[NOA], { ...USERS[NOA], language: 'ru' } as UserConfig]) {
      reset();
      geminiAnswers = [LUNCH];
      await changeStep('ארוחת צהריים ביום ראשון ב-13:00', true, user);
      assert(cards.length === 1 && cards[0].chatId === NOA && cards[0].user.language === user.language && sent.length === 0, `seen: ${order.join()}`);
    }
  });

  await check('a long typed text reaches the reader, the cards and the search for a changed event whole: the cards cut their own quote (smoke-late-step-cards)', async () => {
    const long = `Lunch on Sunday at 13:00. ${'and more '.repeat(440)}end`;
    reset();
    geminiAnswers = [several(LUNCH, MOVE)];
    await changeStep(long);
    assert(geminiPrompts[0].endsWith(long), 'the reader got a cut text');
    assert(cards[0]?.transcription === long && changeFlows[0]?.transcription === long, `${cards[0]?.transcription.length}, ${changeFlows[0]?.transcription.length} of ${long.length}`);
  });

  await check('change: no voice_events or no usable calendar: no reader call, no reply, one line', async () => {
    reset();
    const noPlan = await changeStep('the dentist is at 5 now', false);
    usable = false;
    const noCalendar = await changeStep('the dentist is at 5 now');
    assert(geminiPrompts.length === 0 && listReads === 0 && sent.length === 0, `prompts ${geminiPrompts.length}, sent ${sent.length}`);
    assert(noPlan.length === 1 && noCalendar.length === 1, JSON.stringify({ noPlan, noCalendar }));
  });

  await check('change: a reader failure is captured, answered with the try-again line, and logged with its stage and kind only', async () => {
    reset();
    geminiAnswers = [new Error('503 overloaded'), new Error('503 overloaded')];
    const lines = await changeStep('the dentist is at 5 now');
    assert(sent.length === 1 && sent[0].text === (await copy('en', 'typed.changeFailed')) && captured.includes('typed-change'), JSON.stringify({ sent: sent.map(m => m.text), captured }));
    assert(lines.length === 1 && /^\[typed-change\] user 1: failed at read \(Error\); answered with the try-again line$/.test(lines[0]), JSON.stringify(lines));
    assert(!lines[0].includes('dentist') && !lines[0].includes('overloaded'), 'the line holds the text or the error message');
    assert(liveIntervals.size === 0, `${liveIntervals.size} typing interval(s) still running`);
  });

  await check('change: a plan check that failed gets no reply (whether the step runs is not known), one line with its kind', async () => {
    reset();
    const lines = await changeStep('hello there', new Error('the database was read (subscription)'));
    assert(sent.length === 0 && geminiPrompts.length === 0 && captured.includes('typed-change'), JSON.stringify({ sent: sent.map(m => m.text), prompts: geminiPrompts.length, captured }));
    assert(lines.length === 1 && /^\[typed-change\] user 1: failed at plan \(Error\); no reply, the plan is not known$/.test(lines[0]), JSON.stringify(lines));
  });

  await check('reminder mode reads the list too and gives it to the edit flow', async () => {
    reset();
    geminiAnswers = [{ intent: 'edit', confidence: 'high', eventReference: { type: 'by_description', description: 'call mom', item: 1 }, editRequest: { newStartTime: '18:00' } }];
    await deliver(textUpdate(RAZIEL, 'move the call mom reminder to 18:00'));
    assert(listReads === 1 && geminiPrompts[0]?.includes('Kindergarten LISTMARK') && changeFlows[0]?.list === TYPED_LIST, `list reads ${listReads}; flows ${changeFlows.length}`);
  });

  await check('typed: a Hebrew user gets Hebrew copy and a card', async () => {
    reset();
    geminiAnswers = [createAnswer({ title: 'לקנות חלב', startDate: '2026-10-15', startTime: '09:00', kind: 'reminder' })];
    await deliver(textUpdate(NOA, 'תזכיר לי לקנות חלב מחר בבוקר'));
    assert(sent[0]?.text === (await copy('he', 'typed.processing')) && sent[0].text !== (await copy('en', 'typed.processing')),
      `first message ${JSON.stringify(sent[0]?.text)}`);
    assert(cards.length === 1 && cards[0].event.title === 'לקנות חלב', `${cards.length} cards`);
  });

  await check('no network was reached', () => {
    assert(networkAttempts.length === 0, `fetched ${networkAttempts.join(', ')}`);
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})`);
  process.exit(failed ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
