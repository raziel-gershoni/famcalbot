// Smoke test for typed and forwarded events on WhatsApp, and the line a photo or a PDF gets there (spec
// docs/superpowers/specs/2026-12-25-whatsapp-typed-events-design.md): what a person types or forwards to the bot, once it is
// no command and no question, is read as on Telegram, and what is new gets a card with buttons; nothing is saved before a
// tap. Ordinary chat, an edit and a delete still get the menu. Every message fits Meta's limits: the fake Cloud API below
// refuses one that does not, as the real one does.
// Real: the webhook and its claim, whatsapp-typed, whatsapp-cards, whatsapp-photo-line, typed-answer, the text reader's prompt
// and parser, the reminder resolution with the zman clock, the cards, the batch, the adapter, the message catalogue.
// Faked: Meta's Cloud API (fetch), Gemini's answers, the question reader, Redis and the people in memory, the plan, the
// calendars, error capture, the clock. No network, no DB.
//
// Run with the fake env of scripts/ci-smokes.sh: $RUN smoke-whatsapp-typed

import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ParsedEvent, VoiceIntentResult } from '../src/services/event-parser';
import type { CalendarAssignment, UserConfig } from '../src/types';
import { wallTimeToInstant } from '../src/utils/wall-time';

process.env.ENCRYPTION_KEY_PREVIOUS = '';
process.env.TELEGRAM_BOT_USERNAME = 'smoke_bot';
process.env.WHATSAPP_ACCESS_TOKEN = 'smoke-token';
process.env.WHATSAPP_PHONE_NUMBER_ID = 'PN';

type Row = Record<string, unknown>;
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const IL = 'Asia/Jerusalem';
const show = (v: unknown) => JSON.stringify(v);
const results: { name: string; ok: boolean; reason?: string }[] = [];
async function check(name: string, fn: () => Promise<void> | void) {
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

// ---- The clock: Wednesday 2026-10-28, 06:00 in Israel, and it runs ----

const at = (local: string) => wallTimeToInstant(local.replace(' ', 'T'), IL);
const RealDate = Date;
const realNow = Date.now.bind(Date);
let shift = 0;
const setClock = (local: string) => { shift = at(local).getTime() - realNow(); };
class SmokeDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(realNow() + shift);
    else super(...(args as [number]));
  }
  static now() { return realNow() + shift; }
}
globalThis.Date = SmokeDate as DateConstructor;

/** Intervals still running: runAsync's typing indicator and the claim's renewal both stop at the end of a message. */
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
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** Until the work a message started is over. */
async function settled() {
  for (let i = 0; i < 2000 && liveIntervals.size > 0; i++) await pause(5);
  assert(liveIntervals.size === 0, 'the message is still being handled after 10 s');
  await pause(5);
}

// ---- People ----

const DANA_PHONE = '+972500000008';
const NOA_PHONE = '+972500000005';
const STRANGER = '+972500000077';
const CALENDARS: CalendarAssignment[] = [
  { calendarId: 'native:main-1', labels: ['primary', 'yours'], name: 'Dana', color: '#000000' },
  { calendarId: 'native:swim-1', labels: ['kids'], name: 'Swimming', color: '#111111' },
];
const HARISH = { location: 'Harish', latitude: 32.46182, longitude: 35.04555, elevationM: 270 };
/** Both apps: has reminders, and a partner on Telegram. */
const dana = {
  id: 1, name: 'Dana', englishName: 'Dana', gender: 'female', language: 'en', telegramId: 1001, whatsappPhone: DANA_PHONE, calendarSource: 'NATIVE',
  pairingId: 'pair-1', isAdmin: false, voiceInputEnabled: false, googleRefreshToken: '', reminderTime: null, suspendedAt: null, unreachableSince: null,
  ...HARISH, zmanimCommunity: 'sephardi', pauseOnShabbat: true, calendarAssignments: CALENDARS,
} as unknown as UserConfig;
/** WhatsApp only: no reminders there. */
const noa = { ...dana, id: 5, name: 'Noa', englishName: 'Noa', language: 'he', telegramId: null, whatsappPhone: NOA_PHONE, pairingId: null } as unknown as UserConfig;
/** Dana's partner; a check that needs him without Telegram takes it away. */
let partnerOnTelegram = true;
const raziel = {
  id: 2, name: 'Raziel', englishName: 'Raziel', gender: 'male', telegramId: BigInt(1002), language: 'he', reminderTime: null,
  ...HARISH, zmanimCommunity: 'sephardi', pauseOnShabbat: true,
};
const partnerRow = () => ({ ...raziel, telegramId: partnerOnTelegram ? raziel.telegramId : null });
let users = new Map<string, UserConfig>();
let blocked = new Set<string>();

// ---- Fakes ----

/** Redis as Upstash behaves: values round-trip through JSON. `redisFails` says which command on which key fails. */
const store = new Map<string, { value: string; ex?: number }>();
let redisFails: (command: string, key: string) => boolean = () => false;
const guarded = (command: string, key: string) => {
  if (redisFails(command, key)) throw new Error('smoke: redis failed');
};
const readBack = (value: string) => { try { return JSON.parse(value); } catch { return value; } };
const fakeRedis = {
  get: async (key: string) => { guarded('get', key); return store.has(key) ? readBack(store.get(key)!.value) : null; },
  set: async (key: string, value: unknown, opts?: { nx?: boolean; ex?: number }) => {
    guarded('set', key);
    if (opts?.nx && store.has(key)) return null;
    store.set(key, { value: typeof value === 'string' ? value : JSON.stringify(value), ex: opts?.ex });
    return 'OK';
  },
  getdel: async (key: string) => { const v = store.get(key)?.value ?? null; store.delete(key); return v === null ? null : readBack(v); },
  exists: async (key: string) => (store.has(key) ? 1 : 0),
  del: async (key: string) => { guarded('del', key); return store.delete(key) ? 1 : 0; },
  expire: async () => 1,
  hgetall: async () => null,
  hdel: async () => 0,
};

/**
 * Meta's Cloud API: its limits on an interactive message, as its docs give them (a body of 1,024 characters, at most 3
 * reply buttons of 20, a list of at most 10 rows of 24 and 72, a link button of 20) and 4,096 for a text. Over one is a 400.
 */
type Button = { id: string; title: string };
type Sent = { kind: 'text' | 'button' | 'list' | 'cta_url'; to: string; text: string; buttons: Button[]; rows: Array<Button & { description?: string }>; link?: { display_text: string; url: string }; refused: string | null };
let sent: Sent[] = [];
let refuses: (message: Sent) => boolean = () => false;
function readSend(body: Row): Sent {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the Cloud API's JSON, read field by field
  const b = body as any;
  if (b.type === 'text') return { kind: 'text', to: b.to, text: b.text.body, buttons: [], rows: [], refused: b.text.body.length > 4096 ? 'text over 4096' : null };
  const i = b.interactive;
  const message: Sent = { kind: i.type, to: b.to, text: i.body.text, buttons: [], rows: [], refused: null };
  const over = (what: string, value: string, max: number) => {
    if (!value || value.length > max) message.refused ??= `${what} is ${value?.length ?? 0} characters of ${max}`;
  };
  over('the body', message.text, 1024);
  if (i.type === 'button') {
    message.buttons = i.action.buttons.map((x: { reply: Button }) => x.reply);
    if (message.buttons.length > 3 || message.buttons.length < 1) message.refused ??= `${message.buttons.length} buttons`;
    for (const x of message.buttons) { over('a button', x.title, 20); over('a button id', x.id, 256); }
    if (new Set(message.buttons.map(x => x.title)).size !== message.buttons.length) message.refused ??= 'two buttons with one title';
  } else if (i.type === 'list') {
    over('the list button', i.action.button, 20);
    message.rows = i.action.sections.flatMap((s: { rows: Sent['rows'] }) => s.rows);
    if (message.rows.length > 10) message.refused ??= `${message.rows.length} rows`;
    for (const x of message.rows) { over('a row', x.title, 24); over('a row id', x.id, 200); if (x.description) over('a row description', x.description, 72); }
  } else if (i.type === 'cta_url') {
    message.link = i.action.parameters;
    over('the link button', message.link!.display_text, 20);
  }
  return message;
}
globalThis.fetch = (async (url: string, init?: { body?: string }) => {
  await pause(1);
  assert(String(url).startsWith('https://graph.facebook.com/') && String(url).endsWith('/PN/messages'), `a request to ${String(url)}`);
  const body = JSON.parse(init!.body!) as Row;
  if (body.typing_indicator) return new Response('{"success":true}', { status: 200 });
  const message = readSend(body);
  if (!message.refused && refuses(message)) message.refused = 'the smoke refuses it';
  sent.push(message);
  return message.refused
    ? new Response(show({ error: { code: 131009, message: message.refused } }), { status: 400 })
    : new Response(show({ messages: [{ id: `wamid.out${sent.length}` }] }), { status: 200 });
}) as typeof fetch;
/** Counted by a call, so a check can ask before and after a tap. */
const madeCount = () => created.length;
const sentCount = () => sent.length;
const texts = () => sent.filter(s => !s.refused).map(s => s.text);

const everyReport: object[] = [];
let captured: Array<{ context: string; extra: Row; severity: string; message: string }> = [];
const contexts = () => captured.map(c => `${c.context}:${c.severity}`);
let logs: string[] = [];
const everyLine: string[] = [];
let tracked: string[] = [];
let uses = 0;

/** What the calendars were asked to make. */
let created: Array<{ calendarId: string; userId: number; input: Row }> = [];
const titles = () => created.map(c => c.input.title);
let createFails: (title: string) => boolean = () => false;
const fakeProvider = {
  name: 'native',
  createEvent: async (user: { id: number }, calendarId: string, input: { title: string }) => {
    // Two taps at once meet here
    await pause(3);
    if (createFails(input.title)) return { success: false, error: 'smoke' };
    created.push({ calendarId, userId: user.id, input });
    return { success: true, eventId: `ev${created.length}` };
  },
};

/** The model: the next answer for each read (an Error is a failed call), with what it was asked. */
let answers: Array<object | Error> = [];
let prompts: string[] = [];
const fakeGemini = {
  models: {
    generateContent: async (request: { contents: Array<{ parts: Array<{ text?: string }> }> }) => {
      prompts.push(request.contents[0].parts.map(p => p.text ?? '').join(''));
      const answer = answers.shift();
      if (!answer) throw Object.assign(new Error('smoke: no answer left'), { status: 400 });
      if (answer instanceof Error) throw answer;
      return { text: show(answer), usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } };
    },
  },
};
/** The question reader: what it was asked, and whether it says a question. */
let asked: string[] = [];
let isQuestion = false;
let plan = { voice_events: true, ask_in_chat: true } as Record<string, boolean>;
let planFails = false;
let usable = true;
let voiceRead: VoiceIntentResult[] = [];
let commands: string[] = [];
let accepted: string[] = [];

function reset() {
  setClock('2026-10-28 06:00');
  store.clear();
  redisFails = () => false;
  sent = [];
  refuses = () => false;
  captured = [];
  logs = [];
  tracked = [];
  uses = 0;
  created = [];
  createFails = () => false;
  answers = [];
  prompts = [];
  asked = [];
  isQuestion = false;
  plan = { voice_events: true, ask_in_chat: true };
  planFails = false;
  usable = true;
  partnerOnTelegram = true;
  voiceRead = [];
  commands = [];
  accepted = [];
  users = new Map([[DANA_PHONE, dana], [NOA_PHONE, noa]]);
  blocked = new Set();
}

// ---- Module fakes (the pattern of smoke-late-step-whatsapp.ts) ----

const fakeOver = (real: Row, fakes: Row) =>
  new Proxy(real, { get: (target, key) => (typeof key === 'string' && key in fakes ? fakes[key] : Reflect.get(target, key)) });
const command = (name: string) => async (_chat: unknown, _caller: unknown, _platform: unknown, args?: string) => { commands.push(args ? `${name} ${args}` : name); };

const stubs: Record<string, object | ((real: Row) => object)> = {
  '@googleapis/calendar': { calendar: () => ({}), auth: { OAuth2: class {} } },
  [`${SRC}/utils/redis.ts`]: { redis: fakeRedis },
  [`${SRC}/utils/prisma.ts`]: {
    prisma: {
      user: { findUnique: async ({ where }: { where: { id: number } }) => (where.id === 2 ? partnerRow() : { reminderTime: null }) },
      pairing: { findUnique: async () => ({ status: 'ACTIVE', inviterUserId: 1, inviteeUserId: 2 }) },
    },
    withRetry: (fn: () => unknown) => fn(),
  },
  [`${SRC}/lib/error-capture.ts`]: {
    captureError: (error: unknown, context: string, extra: Row = {}, severity = 'error') => {
      captured.push({ context, extra, severity, message: error instanceof Error ? error.message : String(error) });
      everyReport.push(captured.at(-1)!);
    },
    captureWarning: () => {}, captureInfo: () => {},
  },
  [`${SRC}/lib/timezone.ts`]: { resolveUserTimezone: async () => IL, resolveUserTimezoneById: async () => IL, resolveLocation: async () => null, TIMEZONE_CACHE_TTL: 86_400, loadStoredGoogleToken: async () => null },
  [`${SRC}/services/ai-provider.ts`]: { generateAICompletion: async () => ({ text: '{"match":"none"}' }), getGemini: () => fakeGemini, extractionConfig: () => ({}) },
  [`${SRC}/services/telegram/index.ts`]: {
    getBot: () => ({ sendMessage: async ({ text }: { text: string }) => { commands.push(`telegram: ${text}`); return { message_id: 1 }; } }),
    getMessagingService: () => ({}),
    handleSummaryCommand: command('summary'), handleWeatherCommand: command('weather'),
    handleLookaheadCommand: command('lookahead'), handleNextWeekCommand: command('nextweek'),
    handleFeedbackCommand: async () => { commands.push('feedback'); }, handleStartCommand: async () => {}, handleConnectCommand: async () => {}, handleSupportCommand: async () => {},
  },
  [`${SRC}/services/telegram/bot.ts`]: { getBot: () => ({}), getMessagingService: () => ({}) },
  [`${SRC}/services/telegram/pair-handler.ts`]: {
    parseAcceptCommand: (text: string) => text.trim().match(/^\/?accept\s+([a-fA-F0-9]{16,})\s*$/)?.[1] ?? null,
    handlePairAccept: async (_chat: unknown, _user: unknown, token: string) => { accepted.push(token); },
  },
  [`${SRC}/services/analytics-service.ts`]: {
    trackActivityAsync: (_userId: number, action: string) => tracked.push(action), addBreadcrumb: () => {}, setUserContext: () => {},
  },
  [`${SRC}/services/subscription-service.ts`]: {
    checkFeatureAccess: async (_id: number, feature: string) => {
      if (planFails && feature === 'voice_events') throw new Error('smoke: the plan could not be read');
      return { allowed: plan[feature] };
    },
    incrementUsage: async () => { uses++; },
  },
  [`${SRC}/services/magic-link.ts`]: { generateMagicLink: async () => 'https://zehayom.app/m/smoke-link' },
  [`${SRC}/services/user-service.ts`]: {
    getUserByTelegramId: async () => dana,
    getUserByWhatsAppId: async (id: string) => users.get(id) ?? null,
    getUserByWhatsAppPhone: async (id: string) => users.get(id) ?? null,
    getUserByWhatsAppBsuid: async (id: string) => users.get(id) ?? null,
    updateWhatsAppBsuid: async () => {}, updateWhatsAppPhone: async () => {}, updateUserById: async () => {},
    getOrCreateUserByWhatsApp: async (id: string) => {
      const made = { ...noa, id: 9, language: 'en' } as unknown as UserConfig;
      users.set(id, made);
      return { user: made, created: true };
    },
  },
  [`${SRC}/services/voice/recent-events-store.ts`]: {
    pushRecentEvent: async () => {}, removeRecentEvent: async () => {}, getRecentEvents: async () => [], formatRecentEventsBlock: () => '',
  },
  // Reminders go to Telegram only: an account without it has none
  [`${SRC}/services/native-reminders/support.ts`]: { getReminderSupport: async (user: UserConfig) => ({ supported: user.telegramId != null }) },
  [`${SRC}/services/native-reminders/ownership.ts`]: real => fakeOver(real, { getActivePartnerSummary: async (_id: number, pairingId: string | null) => (pairingId ? partnerRow() : null) }),
  [`${SRC}/services/calendar-provider/index.ts`]: {
    providerForCalendar: () => fakeProvider,
    fetchEventsInRange: async () => ({ events: [], failed: [] }),
    createCalendarFor: async (_user: unknown, event: { calendarId?: string }) => event.calendarId ?? CALENDARS[0].calendarId,
    hasUsableCalendar: async () => usable, getCalendarAssignmentsForUser: async () => CALENDARS,
  },
  [`${SRC}/services/native-calendar/event-store.ts`]: real => fakeOver(real, { getMainNativeCalendar: async (userId: number) => ({ id: `main-${userId}` }) }),
  [`${SRC}/lib/user-moderation.ts`]: real => fakeOver(real, { isIdentifierBlocked: async ({ whatsappPhone }: { whatsappPhone?: string }) => blocked.has(whatsappPhone ?? '') }),
  [`${SRC}/services/calendar-questions/read.ts`]: real => fakeOver(real, {
    readCalendarQuestion: async (text: string) => {
      asked.push(text);
      return { question: isQuestion ? { kind: 'question', window: { kind: 'days', days: ['2026-10-29'], range: { kind: 'day' } }, what: null, direction: 'next', who: null } : { kind: 'notQuestion' }, aiMs: 1, attempts: 1 };
    },
  }),
  [`${SRC}/services/calendar-questions/find.ts`]: real => fakeOver(real, {
    findAnswer: async () => ({ from: '2026-10-29', to: '2026-10-29', googleGap: false, unknownPerson: false, candidatesCut: 0, items: [] }),
  }),
  [`${SRC}/services/voice/gemini-voice.ts`]: real => fakeOver(real, {
    processVoiceWithGemini: async () => ({ intentResult: voiceRead[0], intentResults: voiceRead, transcription: 'smoke words', question: null }),
  }),
};

const ModuleInternals = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown, isMain: boolean) => string;
};
const resolveFilename = ModuleInternals._resolveFilename;
ModuleInternals._resolveFilename = function (request, parent, isMain) {
  if (request === '@hebcal/core') return path.join(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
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
      built.set(file, stub(loadReal() as Row));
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
  const key = request in stubs ? request : resolved;
  if (!(key in stubs) || loadingReal.has(key)) return realLoad.call(this, request, parent, isMain);
  return fakeFor(key, () => realLoad.call(this, request, parent, isMain));
};
(globalThis as { waTypedFake?: (file: string) => object }).waTypedFake = file =>
  fakeFor(file, () => realLoad.call(Module, file, null, false));
Module.registerHooks({
  load(url, context, nextLoad) {
    const file = url.startsWith('file:') ? fileURLToPath(url.split('?')[0]) : '';
    if (!(file in stubs) || loadingReal.has(file)) return nextLoad(url, context);
    const fake = (globalThis as unknown as { waTypedFake: (file: string) => object }).waTypedFake(file);
    const names = Object.keys(fake).map(name => `export const ${name} = fake.${name};`).join('\n');
    return { format: 'module', shortCircuit: true, source: `const fake = globalThis.waTypedFake(${show(file)});\n${names}\n` };
  },
});

const realConsoleLog = console.log;
for (const level of ['log', 'info', 'warn', 'error'] as const) {
  console[level] = (...args: unknown[]) => {
    const line = args.map(a => (a instanceof Error ? a.message : typeof a === 'string' ? a : show(a))).join(' ');
    logs.push(line);
    everyLine.push(line);
  };
}

// ---- What the model answers ----

const TOMORROW = '2026-10-29';
const createAnswer = (event: Row, more: Row = {}) => ({
  intent: 'create', confidence: 'high', event: { calendarId: 'native:swim-1', calendarName: 'Swimming', allDay: false, recurrence: null, ...event }, ...more,
});
const timed = (title: string, start = '13:00', end = '14:00', more: Row = {}) =>
  createAnswer({ title, startDate: TOMORROW, startTime: start, endDate: TOMORROW, endTime: end, ...more });
const LUNCH = timed('Lunch', '13:00', '14:00', { location: 'Cafe Secret' });
const DENTIST = timed('Dentist', '09:00', '10:00');
const CALL = createAnswer({ title: 'Call the plumber', startDate: TOMORROW, startTime: '17:00', kind: 'reminder' });
const LOST_ANCHOR = createAnswer({ title: 'Leave', kind: 'reminder', anchor: { description: 'recital', offsetMinutes: -60 } });
const SHEMA = createAnswer({ title: 'Say Shema', kind: 'reminder', zman: { name: 'SOF_SHMA', opinion: null, offsetMinutes: -10 } });
const ZMAN_AND_CLOCK = createAnswer({ title: 'Candles', kind: 'reminder', startTime: '17:30', zman: { name: 'SHKIA', offsetMinutes: -10 } });
const NO_DAY = createAnswer({ title: 'Dentist', startDate: null, startTime: '09:00', endTime: '10:00' });
const MOVE = { intent: 'edit', confidence: 'high', eventReference: { type: 'by_description', description: 'kindergarten' }, editRequest: { newEndTime: '12:00' } };
const DROP = { intent: 'delete', confidence: 'high', eventReference: { type: 'by_description', description: 'school' } };
const NOTHING = { intent: 'none', confidence: 'high', error: 'No calendar event information found in this message.' };
const several = (...intents: object[]) => ({ intents });

const voiceEvent = (title: string, over: Partial<ParsedEvent> = {}): ParsedEvent => ({
  title, startTime: at(`${TOMORROW} 13:00`), endTime: at(`${TOMORROW} 14:00`), allDay: false, calendarId: 'native:main-1', calendarName: 'Dana', confidence: 'medium', ...over,
});

let messageNumber = 0;
async function main() {
  const { handleWhatsAppWebhook } = await import('../src/services/webhook-handlers');
  const { getBotMessages, getBotMessage } = await import('../src/lib/bot-messages');
  const { REDIS_KEYS } = await import('../src/config/redis-keys');
  const catalogue = { en: await getBotMessages('en'), he: await getBotMessages('he'), ru: await getBotMessages('ru') } as const;
  const { en } = catalogue;
  const LOCALES = ['en', 'he', 'ru'] as const;

  /** One message, through the webhook as Meta posts it; returns what Meta was answered. */
  const post = async (from: string, content: Row, id = `wamid.in${++messageNumber}`, sentAt = Date.now()) => {
    const codes: number[] = [];
    const message = { from: from.replace(/^\+/, ''), id, timestamp: String(Math.floor(sentAt / 1000)), ...content };
    const contact = from.startsWith('+') ? { contacts: [{ wa_id: from.slice(1), profile: { name: 'Dana' } }] } : {};
    await handleWhatsAppWebhook(
      { body: { entry: [{ changes: [{ value: { metadata: { phone_number_id: 'PN' }, ...contact, messages: [message] } }] }] } },
      { status: code => ({ json: () => { codes.push(code); } }) },
    );
    await settled();
    return codes;
  };
  const say = (body: string, from = DANA_PHONE, more: Row = {}) => post(from, { type: 'text', text: { body }, ...more });
  const forward = (body: string, from = DANA_PHONE, how = 'forwarded') => say(body, from, { context: { [how]: true } });
  const press = (button: Button | string, from = DANA_PHONE) => {
    const reply = typeof button === 'string' ? { id: button, title: 'x' } : button;
    return post(from, { type: 'interactive', interactive: { type: 'button_reply', button_reply: reply } });
  };
  const isMenu = (message: Sent | undefined) => message?.kind === 'list' && message.rows.some(r => r.id === 'summary') && message.rows.some(r => r.id === 'settings');
  const onlyMenu = (what: string) => assert(sent.length === 1 && isMenu(sent[0]) && created.length === 0, `${what}: ${show(sent)}`);
  const actionsOf = (message: Sent) => [...message.buttons, ...message.rows].map(b => b.id.split(':')[0]);
  const idOf = (message: Sent, action: string) => {
    const found = [...message.buttons, ...message.rows].find(b => b.id.startsWith(`${action}:`));
    assert(found, `no ${action} on ${show(message)}`);
    return found;
  };
  const typedLines = () => logs.filter(l => l.startsWith('[typed-wa]'));
  const readLine = (counts: Row) => `[typed-wa] user 1: read ${['event', 'reminder', 'edit', 'delete', 'unreadable'].map(k => `${k}=${counts[k] ?? 0}`).join(' ')}`;

  // ---- One new event ----

  await check('one typed event gets the card with Create and Cancel, and nothing is saved, though the model is sure', async () => {
    answers = [LUNCH];
    const codes = await say('Lunch tomorrow at 13:00 at Cafe Secret');
    assert(show(codes) === '[200]', show(codes));
    assert(sent.length === 1 && sent[0].kind === 'button' && sent[0].to === DANA_PHONE, show(sent));
    assert(show(actionsOf(sent[0])) === show(['event_create', 'event_cancel']), show(sent[0].buttons));
    assert(show(sent[0].buttons.map(b => b.title)) === show([en.whatsapp.createButton, en.whatsapp.cancelButton]), show(sent[0].buttons));
    assert(sent[0].text === `*Create event?*\n\n*Lunch*\n📆 Thursday, October 29\n🕐 13:00 - 14:00\n📍 Cafe Secret\n\n_"Lunch tomorrow at 13:00 at Cafe Secret"_`, sent[0].text);
    assert(created.length === 0 && tracked.length === 0 && uses === 0, show({ created, tracked, uses }));
    assert(show(asked) === show(['Lunch tomorrow at 13:00 at Cafe Secret']) && prompts.length === 1, show({ asked, prompts: prompts.length }));
    assert(prompts[0].includes('TYPED MESSAGE') && !prompts[0].includes('BEGIN ITEMS'), 'read as forwarded, or with a calendar list');
    assert(show(typedLines()) === show([readLine({ event: 1 }), '[typed-wa] user 1: sent card']), show(typedLines()));
    assert(!commands.some(c => c.startsWith('telegram:')), 'the Telegram chat was told of a command');
  });

  await check('a tap on Create makes it once, on the calendar the card was for; a second tap, and two at once, make nothing more', async () => {
    answers = [LUNCH];
    await say('Lunch tomorrow at 13:00');
    const create = idOf(sent[0], 'event_create');
    await Promise.all([press(create), press(create)]);
    await press(create);
    assert(show(titles()) === show(['Lunch']) && created[0].calendarId === 'native:swim-1' && created[0].input.location === 'Cafe Secret', show(created));
    assert(uses === 1 && show(tracked) === show(['voice_event_created']), show({ uses, tracked }));
    const said = texts().slice(1);
    assert(said.filter(t => t.endsWith('\n\n*Lunch*')).length === 1 && said.filter(t => t === en.whatsapp.eventExpired).length === 2, show(said));
  });

  await check('what a message says beside the title (a link) is saved with its event, from one card and from the list', async () => {
    const zoom = (title: string) => timed(title, '13:00', '14:00', { description: 'Zoom: https://example.com/lunch' });
    answers = [zoom('Lunch'), several(zoom('Lunch'), DENTIST)];
    await forward('Lunch tomorrow at 13:00, Zoom: https://example.com/lunch');
    await press(idOf(sent[0], 'event_create'));
    await forward('Lunch tomorrow at 13:00, Zoom: https://example.com/lunch, dentist at 9');
    await press(idOf(sent.at(-1)!, 'bulk_confirm'));
    assert(show(created.map(c => c.input.description ?? null)) === show(['Zoom: https://example.com/lunch', 'Zoom: https://example.com/lunch', null]), show(created));
  });

  await check('Cancel removes the card: Create after it is told the card expired, and nothing is saved', async () => {
    answers = [LUNCH];
    await say('Lunch tomorrow at 13:00');
    await press(idOf(sent[0], 'event_cancel'));
    await press(idOf(sent[0], 'event_create'));
    assert(created.length === 0 && show(texts().slice(1)) === show([`❌ ${en.whatsapp.eventCancelled}`, en.whatsapp.eventExpired]), show(texts()));
  });

  await check('Cancel after Create does not say the event was cancelled: it is saved, and the buttons stay on the screen', async () => {
    answers = [LUNCH];
    await say('Lunch tomorrow at 13:00');
    await press(idOf(sent[0], 'event_create'));
    await press(idOf(sent[0], 'event_cancel'));
    assert(created.length === 1 && texts().length === 3 && texts()[2] === en.whatsapp.eventExpired, show(texts()));
  });

  await check('messages forwarded together: each card has its own id, and a tap saves the event that card shows', async () => {
    const names = ['Alef', 'Bet', 'Gimel', 'Dalet', 'He'];
    answers = names.map(name => timed(name));
    await Promise.all(names.map(name => forward(`${name} tomorrow at 13:00`)));
    const cards = [...sent];
    const ids = cards.map(card => idOf(card, 'event_create').id);
    assert(cards.length === 5 && new Set(ids).size === 5, `${new Set(ids).size} ids for ${cards.length} cards`);
    for (const card of cards) {
      await press(idOf(card, 'event_create'));
      assert(card.text.includes(`*${created.at(-1)?.input.title}*`), `the card ${show(card.text)} saved ${show(created.at(-1)?.input.title)}`);
    }
    assert(show([...titles()].sort()) === show([...names].sort()), show(titles()));
  });

  await check('a title with angle brackets is whole in the card and in the "created" line, typed and by voice', async () => {
    answers = [timed('Shiur <Zoom> & Q')];
    await say('Shiur <Zoom> & Q tomorrow at 13:00');
    await press(idOf(sent[0], 'event_create'));
    assert(sent[0].text.includes('*Shiur <Zoom> & Q*') && titles()[0] === 'Shiur <Zoom> & Q' && texts()[1].endsWith('\n\n*Shiur <Zoom> & Q*'), show(texts()));
    users.set(DANA_PHONE, { ...dana, voiceInputEnabled: true } as UserConfig);
    const { WhatsAppAdapter } = await import('../src/services/messaging/whatsapp-adapter');
    WhatsAppAdapter.prototype.downloadMedia = async () => Buffer.from('OggS');
    voiceRead = [{ intent: 'create', confidence: 'high', event: voiceEvent('Shiur <Zoom> & Q') }];
    await post(DANA_PHONE, { type: 'audio', audio: { id: 'media-angle' } });
    assert(madeCount() === 2 && texts().at(-1)!.endsWith('\n\n*Shiur <Zoom> & Q*'), show(texts()));
  });

  await check('a reminder for a partner without Telegram: the button is "Keep as mine", and the tap saves it as the person\'s own', async () => {
    partnerOnTelegram = false;
    answers = [{ ...CALL, event: { ...CALL.event, forPerson: 'partner' } }];
    await say('Raziel should call the plumber tomorrow at 17:00');
    assert(sent.length === 1 && show(sent[0].buttons.map(b => b.title)) === show([en.nativeReminders.card.keepAsMine, en.whatsapp.cancelButton]), show(sent));
    await press(idOf(sent[0], 'event_create'));
    assert(created.length === 1 && created[0].userId === 1 && created[0].input.forUserId == null, show(created));
  });

  await check('a typed reminder is the person\'s own words: its card says for the partner, its tap makes it', async () => {
    answers = [{ ...CALL, event: { ...CALL.event, forPerson: 'partner' } }];
    await say('Raziel should call the plumber tomorrow at 17:00');
    assert(sent.length === 1 && sent[0].text.startsWith('⏰ *Call the plumber*\n') && sent[0].text.includes('for Raziel'), show(sent));
    await press(idOf(sent[0], 'event_create'));
    assert(created.length === 1 && created[0].input.kind === 'reminder' && created[0].input.forUserId === 2, show(created));
    assert(show(typedLines()) === show([readLine({ reminder: 1 }), '[typed-wa] user 1: sent card']), show(typedLines()));
  });

  await check('a person with WhatsApp only: the event\'s card in their language, and the reader is told of no reminders', async () => {
    answers = [LUNCH];
    await say('ארוחת צהריים מחר ב-13:00', NOA_PHONE);
    const { he } = catalogue;
    assert(sent.length === 1 && sent[0].text.startsWith(`*${he.whatsapp.createEvent}*\n\n*Lunch*`) && sent[0].buttons[0].title === he.whatsapp.createButton, show(sent));
    assert(!prompts[0].includes('Reminder rules') && !/"kind"/.test(prompts[0]), 'the prompt has the reminder rules');
  });

  // ---- Several ----

  await check('several get one list card with Create and Cancel; Create makes them all, once, however it is tapped', async () => {
    answers = [several(LUNCH, DENTIST, CALL)];
    await say('Lunch tomorrow at 13:00, dentist at 9, and call the plumber at 17:00');
    assert(sent.length === 1 && sent[0].kind === 'button' && show(actionsOf(sent[0])) === show(['bulk_confirm', 'bulk_cancel']), show(sent));
    assert(show(sent[0].buttons.map(b => b.title)) === show([en.whatsapp.createButton, en.whatsapp.cancelButton]), show(sent[0].buttons));
    const lines = sent[0].text.split('\n');
    assert(lines[0] === en.voice.bulkFound.replace('{count}', '3') && lines[2].startsWith('1. *Lunch* — ') && lines[2 + 2].startsWith('2. *Dentist* — '), sent[0].text);
    assert(sent[0].text.includes('3. ⏰ *Call the plumber* — ') && !/<\/?[bi]>/.test(sent[0].text), sent[0].text);
    assert(created.length === 0, show(created));
    const confirm = idOf(sent[0], 'bulk_confirm');
    await Promise.all([press(confirm), press(confirm)]);
    await press(confirm);
    assert(show(titles()) === show(['Lunch', 'Dentist', 'Call the plumber']), show(titles()));
    const said = texts().slice(1);
    assert(said.filter(t => t === en.voice.bulkAllCreated.replace('{count}', '3')).length === 1 && said.filter(t => t === en.whatsapp.eventExpired).length === 2, show(said));
    assert(typedLines()[1] === '[typed-wa] user 1: sent bulk', show(typedLines()));
  });

  await check('Cancel on the list drops it: nothing is saved; and after Create, Cancel does not say it was cancelled', async () => {
    answers = [several(LUNCH, DENTIST)];
    await say('Lunch tomorrow at 13:00 and the dentist at 9');
    await press(idOf(sent[0], 'bulk_cancel'));
    await press(idOf(sent[0], 'bulk_confirm'));
    assert(created.length === 0 && show(texts().slice(1)) === show([en.voice.bulkCancelled, en.whatsapp.eventExpired]), show(texts()));
    reset();
    answers = [several(LUNCH, DENTIST)];
    await say('Lunch tomorrow at 13:00 and the dentist at 9');
    await press(idOf(sent[0], 'bulk_confirm'));
    await press(idOf(sent[0], 'bulk_cancel'));
    assert(madeCount() === 2 && texts().at(-1) === en.whatsapp.eventExpired, show(texts()));
  });

  await check('one of the list that is not saved is named in the answer, in the person\'s language; the summary failing to go out is a warning, not "something went wrong"', async () => {
    for (const locale of LOCALES) {
      reset();
      users.set(DANA_PHONE, { ...dana, language: locale } as UserConfig);
      createFails = title => title === 'Dentist';
      answers = [several(LUNCH, DENTIST)];
      await say('Lunch tomorrow at 13:00 and the dentist at 9');
      await press(idOf(sent[0], 'bulk_confirm'));
      const t = catalogue[locale];
      assert(texts().at(-1)!.startsWith(t.voice.bulkPartial.replace('{ok}', '1').replace('{total}', '2').split('{errors}')[0]) && texts().at(-1)!.includes('#2: Dentist'), `${locale}: ${texts().at(-1)}`);
    }
    reset();
    answers = [several(LUNCH, DENTIST)];
    await say('Lunch tomorrow at 13:00 and the dentist at 9');
    refuses = () => true;
    await press(idOf(sent[0], 'bulk_confirm'));
    assert(created.length === 2 && sent.length === 2, `made ${created.length}, sends ${show(sent.map(s => s.text))}`);
    assert(contexts().includes('wa-bulk-summary:warning') && !contexts().includes('whatsapp-command:error'), show(contexts()));
  });

  await check('in a list, a reminder with an opinion to choose is its own card with the opinions, as on Telegram; a tap on one makes it', async () => {
    answers = [several(LUNCH, DENTIST, SHEMA)];
    await say('Lunch at 13:00, dentist at 9, and Shema 10 minutes before the time');
    assert(sent.length === 2 && show(sent.map(actionsOf)) === show([['bulk_confirm', 'bulk_cancel'], ['event_pick', 'event_pick', 'event_cancel']]), show(sent));
    assert(sent[0].text.includes('Dentist') && !sent[0].text.includes('Shema') && sent[1].text.includes('Which opinion?\n• MGA · 07:53\n• GRA · 08:27'), show(sent.map(s => s.text)));
    await press(sent[1].buttons[1]);
    assert(show(titles()) === show(['Say Shema']) && show(created[0].input.zmanSpec) === show({ zman: 'SOF_SHMA_GRA', offsetMin: -10 }), show(created));
    // Two, one of them to choose: two cards, no list of one
    reset();
    answers = [several(SHEMA, LUNCH)];
    await say('Lunch at 13:00 and Shema 10 minutes before the time');
    assert(show(sent.map(actionsOf)) === show([['event_create', 'event_cancel'], ['event_pick', 'event_pick', 'event_cancel']]), show(sent));
  });

  await check('a card of its own that WhatsApp refuses beside a list is named in one line; the list stays', async () => {
    refuses = message => message.buttons.some(b => b.id.startsWith('event_pick:'));
    answers = [several(LUNCH, DENTIST, SHEMA)];
    await say('Lunch at 13:00, dentist at 9, and Shema 10 minutes before the time');
    const said = sent.filter(s => !s.refused);
    assert(said.length === 2 && show(actionsOf(said[0])) === show(['bulk_confirm', 'bulk_cancel']), show(sent));
    assert(said[1].kind === 'text' && said[1].text === `Say Shema — ${en.voice.unknownError}`, show(said[1]));
    assert(contexts().includes('voice-bulk-card:warning') && !contexts().includes('whatsapp-command:error'), show(contexts()));
  });

  await check('a zman with several opinions and none said: a button for each opinion, its time in the card, and Cancel', async () => {
    answers = [SHEMA];
    await say('Shema 10 minutes before the time');
    assert(sent.length === 1 && show(sent[0].buttons.map(b => b.title)) === show(['MGA', 'GRA', en.whatsapp.cancelButton]), show(sent));
    await Promise.all([press(sent[0].buttons[0]), press(sent[0].buttons[0])]);
    assert(created.length === 1 && show(created[0].input.zmanSpec) === show({ zman: 'SOF_SHMA_MGA', offsetMin: -10 }), show(created));
  });

  // ---- Forwarded ----

  await check('a forwarded message is read as forwarded, never asked as a question, and its reminders are the reader\'s own', async () => {
    for (const how of ['forwarded', 'frequently_forwarded']) {
      reset();
      isQuestion = true;
      answers = [{ ...CALL, event: { ...CALL.event, forPerson: 'partner' } }];
      await forward('Remind me to call the plumber tomorrow at 17:00?', DANA_PHONE, how);
      assert(asked.length === 0, `${how}: the question reader was asked`);
      assert(prompts.length === 1 && prompts[0].includes('FORWARDED MESSAGE:') && !prompts[0].includes('TYPED MESSAGE') && !prompts[0].includes('Raziel'), `${how}: the prompt`);
      assert(sent.length === 1 && sent[0].text.startsWith('⏰ *Call the plumber*') && !sent[0].text.includes('for Raziel'), `${how}: ${show(sent)}`);
      await press(idOf(sent[0], 'event_create'));
      assert(created.length === 1 && created[0].input.forUserId == null, `${how}: ${show(created)}`);
    }
  });

  await check('a forwarded message\'s reminders are resolved once: a placed one, one to choose and one with no place give two cards and one question', async () => {
    answers = [several(CALL, SHEMA, LOST_ANCHOR)];
    await forward('call the plumber at 17:00, Shema 10 minutes before the time, leave an hour before the recital');
    const question = await getBotMessage('en', 'nativeReminders.anchor.notFound', { description: 'recital' });
    assert(show(sent.map(actionsOf)) === show([['event_create', 'event_cancel'], ['event_pick', 'event_pick', 'event_cancel'], []]), show(sent));
    assert(sent[2].text === question && typedLines()[0] === readLine({ reminder: 3 }), show([sent[2], typedLines()]));
  });

  await check('a forwarded message is never a command, whatever word it starts with: it is read', async () => {
    for (const text of ['Link for the lunch tomorrow at 13:00', 'Feedback session tomorrow at 13:00', 'Weather permitting, picnic tomorrow at 13:00', 'Summary meeting tomorrow at 13:00', 'week']) {
      reset();
      answers = [LUNCH];
      await forward(text);
      assert(prompts.length === 1 && commands.length === 0 && sent.length === 1 && show(actionsOf(sent[0])) === show(['event_create', 'event_cancel']), `${text}: ${show([commands, sent])}`);
    }
  });

  await check('a forwarded message without the questions plan is still read; one with nothing in it gets the menu', async () => {
    plan.ask_in_chat = false;
    answers = [several(LUNCH, DENTIST), NOTHING];
    await forward('Lunch tomorrow at 13:00, dentist at 9');
    assert(sent.length === 1 && show(actionsOf(sent[0])) === show(['bulk_confirm', 'bulk_cancel']), show(sent));
    sent = [];
    await forward('Good morning everyone');
    onlyMenu('nothing in it');
  });

  // ---- The menu, as today ----

  await check('ordinary chat, an edit and a delete get the menu', async () => {
    for (const [what, answer, counts] of [['chat', NOTHING, null], ['an edit', MOVE, { edit: 1 }], ['a delete', DROP, { delete: 1 }], ['both', several(MOVE, DROP), { edit: 1, delete: 1 }]] as const) {
      reset();
      answers = [answer];
      await say('kindergarten ends at 12 tomorrow');
      onlyMenu(what);
      assert(captured.length === 0 && show(typedLines()) === show([counts ? readLine(counts) : '[typed-wa] user 1: read nothing', '[typed-wa] user 1: nothing to answer; the menu']), `${what}: ${show([typedLines(), captured])}`);
    }
  });

  await check('a new event beside a change gets its card, and no menu', async () => {
    answers = [several(MOVE, LUNCH)];
    await say('kindergarten ends at 12, and lunch at 13:00');
    assert(sent.length === 1 && show(actionsOf(sent[0])) === show(['event_create', 'event_cancel']), show(sent));
  });

  await check('no plan, no usable calendar and no Pro get the menu, and the reader is not called', async () => {
    const cases: Array<[string, () => void]> = [['no voice events', () => { plan.voice_events = false; }], ['no calendar', () => { usable = false; }], ['no Pro', () => { plan.ask_in_chat = false; }]];
    for (const [what, prepare] of cases) {
      reset();
      prepare();
      await say('Lunch tomorrow at 13:00');
      onlyMenu(what);
      assert(prompts.length === 0, `${what}: the reader was called`);
      if (what === 'no Pro') continue;
      reset();
      prepare();
      await forward('Lunch tomorrow at 13:00');
      onlyMenu(`${what}, forwarded`);
      assert(prompts.length === 0, `${what}, forwarded: the reader was called`);
    }
  });

  await check('a question is still answered, with no card and no menu', async () => {
    isQuestion = true;
    await say('what do we have tomorrow?');
    assert(show(asked) === show(['what do we have tomorrow?']) && prompts.length === 0, show({ asked, prompts: prompts.length }));
    assert(sent.length === 1 && sent[0].kind === 'cta_url' && created.length === 0, show(sent));
  });

  await check('commands, links, "accept", the menu words, buttons and onboarding never reach the readers', async () => {
    store.set(REDIS_KEYS.waOnboard(NOA_PHONE), { value: show({ step: 'language', userId: 5 }) });
    for (const [text, from] of [['summary', DANA_PHONE], ['weather', DANA_PHONE], ['week', DANA_PHONE], ['nextweek', DANA_PHONE], ['feedback great', DANA_PHONE], ['menu', DANA_PHONE], ['settings', DANA_PHONE], [`accept ${'ab12'.repeat(4)}`, DANA_PHONE], ['Lunch tomorrow at 13:00', NOA_PHONE]]) await say(text, from);
    await press('summary tmrw');
    await press('event_create:wa:gone');
    await press('some_old_button');
    assert(prompts.length === 0 && asked.length === 0, show({ prompts: prompts.length, asked }));
    assert(show(commands.filter(c => !c.startsWith('telegram:'))) === show(['summary', 'weather', 'lookahead', 'nextweek', 'feedback', 'summary tmrw']) && accepted.length === 1, show([commands, accepted]));
    assert(sent.filter(isMenu).length === 2 && texts().includes(en.whatsapp.eventExpired), show(texts()));
    // The person still in onboarding is asked for the language again
    assert(sent.filter(s => s.to === NOA_PHONE).length === 1 && !isMenu(sent.find(s => s.to === NOA_PHONE)), show(sent.filter(s => s.to === NOA_PHONE)));
  });

  await check('a voice note keeps its own rule and its card: sure is saved at once, unsure gets the same card as before', async () => {
    users.set(DANA_PHONE, { ...dana, voiceInputEnabled: true } as UserConfig);
    const { WhatsAppAdapter } = await import('../src/services/messaging/whatsapp-adapter');
    WhatsAppAdapter.prototype.downloadMedia = async () => Buffer.from('OggS');
    voiceRead = [{ intent: 'create', confidence: 'high', event: voiceEvent('Swim') }];
    await post(DANA_PHONE, { type: 'audio', audio: { id: 'media-1' } });
    assert(show(titles()) === show(['Swim']), show(created));
    sent = [];
    voiceRead = [{ intent: 'create', confidence: 'medium', event: voiceEvent('Piano', { location: 'School', calendarName: 'Dana' }) }];
    await post(DANA_PHONE, { type: 'audio', audio: { id: 'media-2' } });
    assert(created.length === 1 && sent[1].text === '*Create event?*\n\n*Piano*\n📆 Thursday, October 29\n🕐 13:00 - 14:00\n📍 School\n\n_"smoke words"_', show(sent));
    assert(sent[1].buttons[0].id.startsWith(`event_create:wa:${DANA_PHONE}:`), show(sent[1].buttons));
    sent = [];
    voiceRead = [{ intent: 'create', confidence: 'high', event: voiceEvent('Piano') }, { intent: 'create', confidence: 'medium', event: voiceEvent('Chess') }];
    await post(DANA_PHONE, { type: 'audio', audio: { id: 'media-3' } });
    assert(created.length === 1 && texts().at(-1) === en.whatsapp.bulkUseTelegram, show(texts()));
    assert(prompts.length === 0, 'the text reader was called');
  });

  // ---- Questions and lines ----

  await check('something new with no day that could be read gets the "couldn\'t tell when" line, in en, he and ru; not beside another answer', async () => {
    for (const locale of LOCALES) {
      reset();
      users.set(DANA_PHONE, { ...dana, language: locale } as UserConfig);
      answers = [NO_DAY];
      await say('dentist at 9');
      assert(show(texts()) === show([catalogue[locale].nativeReminders.typed.eventUnclear]), `${locale}: ${show(sent)}`);
      assert(typedLines()[1] === '[typed-wa] user 1: sent unclear', show(typedLines()));
    }
    reset();
    answers = [several(NO_DAY, LUNCH)];
    await say('dentist at 9, lunch tomorrow at 13:00');
    assert(sent.length === 1 && sent[0].kind === 'button', show(sent));
    // A change is not acted on here, so it is no answer
    reset();
    answers = [several(NO_DAY, MOVE)];
    await say('dentist at 9, kindergarten ends at 12');
    assert(show(texts()) === show([en.nativeReminders.typed.eventUnclear]), show(sent));
  });

  await check('a reminder that can\'t be placed gets its question, alone or after the card, typed and forwarded', async () => {
    const question = await getBotMessage('en', 'nativeReminders.anchor.notFound', { description: 'recital' });
    for (const send of [say, forward]) {
      reset();
      answers = [LOST_ANCHOR];
      await send('leave an hour before the recital');
      assert(show(texts()) === show([question]), show(sent));
      assert(show(typedLines()) === show([readLine({ reminder: 1 }), '[typed-wa] user 1: sent question']), show(typedLines()));
      reset();
      answers = [several(LOST_ANCHOR, LUNCH)];
      await send('leave an hour before the recital, lunch tomorrow at 13:00');
      assert(sent.length === 2 && sent[0].kind === 'button' && sent[1].text === question, show(sent));
      assert(typedLines()[1] === '[typed-wa] user 1: sent card,question', show(typedLines()));
    }
  });

  await check('a zman the reader refused gets its one line', async () => {
    answers = [ZMAN_AND_CLOCK];
    await say('candles 10 minutes before sunset at 17:30');
    assert(show(texts()) === show([await getBotMessage('en', 'nativeReminders.zman.parseClockTime')]), show(sent));
  });

  // ---- Failures ----

  await check('a reader failure gets WhatsApp\'s error line and no menu, and is reported without the text; a plan check that fails too', async () => {
    for (const send of [say, forward]) {
      reset();
      answers = [Object.assign(new Error('refused'), { status: 400 })];
      await send('Lunch tomorrow at 13:00');
      assert(show(texts()) === show([en.whatsapp.genericError]), show(sent));
      assert(captured.length === 1 && captured[0].context === 'whatsapp-command' && captured[0].extra.user_id === 1, show(captured));
    }
    reset();
    planFails = true;
    await say('Lunch tomorrow at 13:00');
    assert(show(texts()) === show([en.whatsapp.genericError]) && prompts.length === 0, show(sent));
  });

  await check('each part is on its own: a card that is refused leaves the question, as a warning; with nothing sent the error line goes out', async () => {
    refuses = message => message.kind === 'button';
    answers = [several(LUNCH, LOST_ANCHOR)];
    await say('lunch tomorrow at 13:00, leave an hour before the recital');
    assert(texts().length === 1 && texts()[0].includes('recital'), show(sent));
    assert(contexts().includes('typed-whatsapp-part:warning') && !contexts().includes('whatsapp-command:error'), show(contexts()));
    assert(typedLines()[1] === '[typed-wa] user 1: sent question; failed card (Error)', show(typedLines()));
    reset();
    refuses = message => message.kind === 'button';
    answers = [LUNCH];
    await say('lunch tomorrow at 13:00');
    assert(show(texts()) === show([en.whatsapp.genericError]) && contexts().includes('whatsapp-command:error'), show([sent, contexts()]));
  });

  // ---- The same message twice, and late ----

  await check('the same message delivered twice, at once and later, gets one card and one read', async () => {
    answers = [LUNCH, LUNCH, LUNCH];
    const message = () => post(DANA_PHONE, { type: 'text', text: { body: 'Lunch tomorrow at 13:00' } }, 'wamid.twice');
    await Promise.all([message(), message()]);
    await message();
    assert(sent.length === 1 && prompts.length === 1, `cards ${sent.length}, reads ${prompts.length}`);
  });

  await check('a message handled hours after it was sent is read as of when it was sent: its "tomorrow" is the sender\'s', async () => {
    for (const send of [{}, { context: { forwarded: true } }]) {
      reset();
      const saidAt = at('2026-10-27 23:30').getTime();
      answers = [LUNCH];
      await post(DANA_PHONE, { type: 'text', text: { body: 'Lunch tomorrow at 13:00' }, ...send }, undefined, saidAt);
      assert(prompts[0]?.includes('Tuesday, October 27, 2026') && !prompts[0].includes('October 28, 2026'), `${show(send)}: read as of today`);
    }
  });

  // ---- Limits ----

  await check('a text of 4,096 characters: the reader gets it whole, the card fits with its event whole, and only the quote is cut', async () => {
    const long = `Lunch tomorrow at 13:00 🎉 ${'word '.repeat(1000)}`.slice(0, 4093) + 'end';
    assert(long.length === 4096, `${long.length}`);
    for (const send of [say, forward]) {
      reset();
      answers = [LUNCH];
      await send(long);
      assert(prompts[0].endsWith(long), 'the reader got a cut text');
      assert(sent.length === 1 && !sent[0].refused && sent[0].text.length <= 1024 && sent[0].text.length > 1000, `${sent.length} sends, ${sent[0]?.text.length} characters, ${sent[0]?.refused}`);
      assert(sent[0].text.startsWith('*Create event?*\n\n*Lunch*\n📆 Thursday, October 29\n🕐 13:00 - 14:00\n📍 Cafe Secret\n\n_"Lunch tomorrow at 13:00') && sent[0].text.endsWith('…"_'), sent[0].text);
    }
    // The cut never falls inside an emoji's two halves
    for (const pad of ['', 'x']) {
      reset();
      answers = [LUNCH];
      await say(pad + '🎉'.repeat(2040));
      assert(!sent[0].refused && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(sent[0].text), `${show(pad)}: ${sent[0].refused ?? 'a lone half'}`);
    }
  });

  await check('a quote of several lines is one line, so WhatsApp draws it as a quote', async () => {
    answers = [LUNCH];
    await say('Lunch\n\ntomorrow at 13:00\nat Cafe Secret');
    assert(sent[0].text.endsWith('\n\n_"Lunch tomorrow at 13:00 at Cafe Secret"_'), sent[0].text);
  });

  await check('a title and a place far too long: the card still fits and still says when', async () => {
    answers = [timed('T'.repeat(1500), '13:00', '14:00', { location: 'P'.repeat(1500) }), { ...CALL, event: { ...CALL.event, title: 'R'.repeat(1500) } }];
    await say('Lunch tomorrow at 13:00');
    await say('call tomorrow at 17:00');
    assert(sent.length === 2 && sent.every(s => !s.refused), show(sent.map(s => s.refused)));
    assert(sent[0].text.includes('13:00 - 14:00') && sent[1].text.includes('17:00'), show(sent.map(s => s.text)));
  });

  await check('ten events: the list says as many as fit, then how many more there are, and Create makes all ten (en, he, ru)', async () => {
    for (const locale of LOCALES) {
      for (const size of [10, 130]) {
        reset();
        users.set(DANA_PHONE, { ...dana, language: locale } as UserConfig);
        answers = [several(...Array.from({ length: 10 }, (_, i) => timed(`${i + 1}${'n'.repeat(size)}`, '13:00', '14:00')))];
        await say('ten things for tomorrow');
        assert(sent.length === 1 && !sent[0].refused && sent[0].text.length <= 1024, `${locale} ${size}: ${sent[0]?.refused} ${sent[0]?.text.length}`);
        const shown = sent[0].text.split('\n').filter(l => /^\d+\. /.test(l)).length;
        const more = catalogue[locale].partnerChanges.more.replace('{count}', String(10 - shown));
        assert(sent[0].text.startsWith(catalogue[locale].voice.bulkFound.replace('{count}', '10')), sent[0].text);
        assert(shown >= 1 && (shown === 10) === !sent[0].text.includes(more) && (size === 10 || shown < 10), `${locale} ${size}: ${shown} shown: ${sent[0].text}`);
        await press(idOf(sent[0], 'bulk_confirm'));
        assert(created.length === 10, `${locale} ${size}: made ${created.length}`);
      }
    }
  });

  await check('every button title of the cards is whole within 20 characters, in en, he and ru', () => {
    for (const locale of LOCALES) {
      const t = catalogue[locale];
      for (const title of [t.whatsapp.createButton, t.whatsapp.cancelButton, t.nativeReminders.card.keepAsMine, t.whatsapp.photoButton]) {
        assert(typeof title === 'string' && title.length > 0 && title.length <= 20, `${locale}: ${show(title)}`);
      }
      assert(!/\p{Extended_Pictographic}/u.test(t.whatsapp.photoButton), `${locale}: an emoji in ${t.whatsapp.photoButton}`);
    }
  });

  // ---- Photos and PDFs ----

  const photo = (from = DANA_PHONE, type = 'image') => post(from, { type, [type]: { id: 'media-x', caption: 'Lunch tomorrow at 13:00' } });
  const isPhotoLine = (message: Sent | undefined, locale: 'en' | 'he' | 'ru' = 'en') =>
    message?.kind === 'cta_url' && message.text === catalogue[locale].whatsapp.photoOnTelegram && message.link?.display_text === catalogue[locale].whatsapp.photoButton &&
    message.link?.url === 'https://t.me/smoke_bot?start=connect';

  await check('a photo and a PDF get one line with the link to Telegram, in en, he and ru; it still opens the window', async () => {
    for (const locale of LOCALES) {
      for (const type of ['image', 'document']) {
        reset();
        users.set(DANA_PHONE, { ...dana, language: locale } as UserConfig);
        await photo(DANA_PHONE, type);
        assert(sent.length === 1 && isPhotoLine(sent[0], locale), `${locale} ${type}: ${show(sent)}`);
        assert(store.has(REDIS_KEYS.waWindow(1)) && prompts.length === 0 && asked.length === 0, `${locale} ${type}: the window, or a read`);
      }
    }
    const words = LOCALES.map(l => catalogue[l].whatsapp.photoOnTelegram);
    assert(new Set(words).size === 3 && words.every(w => /telegram|טלגרם/i.test(w)), show(words));
    // The calendar's Fill from text reads photos and PDFs too: the line speaks of this chat, not of where else it works
    assert(words.every(w => /whatsapp|וואטסאפ/i.test(w) && !/\bonly\b|רק|только/i.test(w)), show(words));
  });

  await check('an album gets one line, not ten; the next one comes after 10 minutes; the key holds the account, never a number', async () => {
    await Promise.all(Array.from({ length: 10 }, () => photo()));
    assert(sent.length === 1, `${sent.length} lines`);
    const [key, kept] = [...store].find(([k]) => /photo/.test(k)) ?? [];
    assert(key === REDIS_KEYS.waPhotoLine(1) && kept?.ex === 600 && !show([key, kept]).includes('972'), show([key, kept]));
    store.delete(key!);
    await photo();
    assert(sentCount() === 2, `${sent.length} lines`);
    // Another person's own
    await photo(NOA_PHONE);
    assert(sentCount() === 3 && isPhotoLine(sent[2], 'he'), show(sent[2]));
  });

  await check('a sticker, a video, a reaction, a contact and a place get no answer', async () => {
    for (const type of ['sticker', 'video', 'reaction', 'contacts', 'location', 'unsupported', 'system']) await photo(DANA_PHONE, type);
    assert(sent.length === 0, show(sent));
  });

  await check('a photo from a suspended or a blocked person, a stranger or someone in onboarding gets nothing', async () => {
    const cases: Array<[string, () => string]> = [
      ['suspended', () => { users.set(DANA_PHONE, { ...dana, suspendedAt: new Date() } as UserConfig); return DANA_PHONE; }],
      ['blocked', () => { blocked.add(DANA_PHONE); return DANA_PHONE; }],
      ['blocked, by their account\'s number', () => { users.set('IL.8', { ...dana, whatsappBsuid: 'IL.8' } as UserConfig); blocked.add(DANA_PHONE); return 'IL.8'; }],
      ['a stranger', () => STRANGER],
      ['in onboarding', () => { store.set(REDIS_KEYS.waOnboard(DANA_PHONE), { value: show({ step: 'language', userId: 1 }) }); return DANA_PHONE; }],
    ];
    for (const [what, prepare] of cases) {
      reset();
      const codes = await photo(prepare());
      assert(show(codes) === '[200]' && sent.length === 0 && !store.has(REDIS_KEYS.waPhotoLine(1)), `${what}: ${show([codes, sent])}`);
      assert(!users.has(STRANGER), 'an account was made for a stranger');
    }
  });

  await check('with Redis down the line goes out; a line that cannot be sent is a warning, and Meta is answered 200', async () => {
    redisFails = (_command, key) => key.includes('photo');
    await photo();
    assert(sent.length === 1 && isPhotoLine(sent[0]) && captured.length === 1 && captured[0].severity === 'warning', show([sent, captured]));
    reset();
    refuses = () => true;
    const codes = await photo();
    assert(show(codes) === '[200]' && contexts().includes('wa-photo-line:warning') && !contexts().includes('whatsapp-wordless-message:warning'), show([codes, contexts()]));
  });

  // ---- Words that would be untrue ----

  await check('the line for a card used or expired asks for the message again only if the event is missing, and never for a voice message (en, he, ru)', () => {
    for (const locale of LOCALES) {
      const line = catalogue[locale].whatsapp.eventExpired;
      assert(!/voice|קולית|голосов/i.test(line), `${locale}: ${line}`);
      assert(/\bif\b|אם|если/i.test(line) && !/expired|פג|ист[её]к/i.test(line), `${locale}: ${line}`);
    }
  });

  await check('the words of a list: found, not heard; a count that reads right for 2 to 4 in Russian; Cancel is no "batch"', () => {
    for (const locale of LOCALES) {
      const t = catalogue[locale];
      assert(!/שמעתי|услышал/i.test(t.voice.bulkFound), `${locale}: ${t.voice.bulkFound}`);
      assert(!/batch|קבוצה|партия/i.test(t.voice.bulkCancelled), `${locale}: ${t.voice.bulkCancelled}`);
    }
    for (const line of [catalogue.ru.voice.bulkAllCreated, catalogue.ru.whatsapp.bulkAllCreated]) assert(!/\{count\} событий/.test(line), line);
  });

  await check('the line for an unsure voice note with several events says they can be typed here together, and still names Telegram', () => {
    for (const [locale, typing] of [['en', /type/i], ['he', /לכתוב/], ['ru', /напишите/i]] as const) {
      const line = catalogue[locale].whatsapp.bulkUseTelegram;
      assert(typing.test(line) && /telegram|טלגרם/i.test(line) && !/услышал|уверен|продиктуй(?!те)/i.test(line), `${locale}: ${line}`);
    }
  });

  await check('no line and no report of the run holds the text, a title, a place, a name, a number or a message\'s id', () => {
    const all = everyLine.join('\n');
    const own = ['Lunch', 'Dentist', 'dentist', 'plumber', 'Cafe', 'Shema', 'recital', 'kindergarten', 'Candles', 'candles', 'Dana', 'Noa', 'Raziel', '97250', 'wamid.', 'nnnn', 'Shiur', 'Zoom', 'Gimel', 'Dalet', 'TTTT', 'word word'];
    for (const word of own) assert(!all.includes(word), `"${word}" is in ${show(everyLine.filter(l => l.includes(word)).slice(0, 3))}`);
    const said = show(everyReport);
    for (const word of own) assert(!said.includes(word), `"${word}" is in a report: ${show(everyReport.filter(r => show(r).includes(word)).slice(0, 2))}`);
  });

  let failed = 0;
  for (const r of results) {
    realConsoleLog(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  realConsoleLog(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(err => {
  realConsoleLog('smoke crashed:', err);
  process.exit(1);
});
