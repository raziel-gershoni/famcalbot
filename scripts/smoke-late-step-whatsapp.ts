// Smoke test for the WhatsApp half of "a later step's failure is its own" (spec
// docs/superpowers/specs/2026-12-24-late-step-failures-design.md): once an event was made, a choice was saved or a message
// went out, a later step that fails is one warning. The person is never told that the finished part failed, and nothing
// that was done is lost or done twice; when the thing itself fails, they are told as before.
//  - 14 a tap on a card's Create: the activity, the use and the recent event come before the created line, which falls back
//    to the plain one; and a person known only by their BSUID is answered in their language
//  - 15 a voice note: the created line, and the questions after something shown
//  - 16 a batch: one event that throws is that event's failure; the row, the summary and the questions go their own ways
//  - 31 a new person: the link prompt, and the language question after a welcome or a question that failed; a voice note as
//    the first message is answered as a text is
//  - 32 the language step: each message is on its own, and "Address me as" is always asked
//  - 34 Meta's 2xx is a sent message, whatever its body
//  - 37 "Address me as": saved is saved, whatever the confirmation did
// Real: webhook-handlers, whatsapp-onboarding, address-choice, whatsapp-adapter, fetch-retry, confirmations, the reminder
// resolution, the message catalogue. Faked: WhatsApp's and Telegram's sends, Redis and the users in memory, the voice
// reader, the calendars, error capture, fetch. No network, no DB.
//
// Run with the fake env of scripts/ci-smokes.sh: $RUN smoke-late-step-whatsapp

import Module from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ParsedEvent, VoiceIntentResult } from '../src/services/event-parser';
import type { UserConfig } from '../src/types';

process.env.ENCRYPTION_KEY_PREVIOUS = '';
process.env.TELEGRAM_BOT_USERNAME = 'smoke_bot';

type Row = Record<string, unknown>;
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const show = (v: unknown) => JSON.stringify(v);
const results: { name: string; ok: boolean; reason?: string }[] = [];
async function check(name: string, fn: () => Promise<void>) {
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

const PHONE = '+972500000008';
const NEW_PHONE = '+972500000099';
const DAY_S = 24 * 60 * 60;

// ---- Fakes ----

/** Redis in memory, with each key's life; `redisFails` says which command on which key fails. */
const store = new Map<string, { value: unknown; ex?: number }>();
let redisFails: (command: string, key: string) => boolean = () => false;
const guarded = (command: string, key: string) => {
  if (redisFails(command, key)) throw new Error(`smoke: redis ${command} failed`);
};
const fakeRedis = {
  get: async (key: string) => { guarded('get', key); return store.get(key)?.value ?? null; },
  set: async (key: string, value: unknown, opts?: { nx?: boolean; ex?: number }) => {
    guarded('set', key);
    if (opts?.nx && store.has(key)) return null;
    // Upstash hands JSON back parsed: Dates come back as strings
    store.set(key, { value: typeof value === 'string' ? value : JSON.parse(JSON.stringify(value)), ex: opts?.ex });
    return 'OK';
  },
  getdel: async (key: string) => { const v = store.get(key)?.value ?? null; store.delete(key); return v; },
  exists: async (key: string) => (store.has(key) ? 1 : 0),
  del: async (key: string) => { guarded('del', key); return store.delete(key) ? 1 : 0; },
  expire: async () => 1,
  hgetall: async () => null,
  hdel: async () => 0,
};

/** What WhatsApp was sent, a refused send included (`failed`). */
let sent: Array<{ to: string; text: string; opts?: Row; failed: boolean }> = [];
let sendFails: (text: string, opts?: Row) => boolean = () => false;
const texts = () => sent.filter(s => !s.failed).map(s => s.text);
const fakeWhatsApp = {
  sendMessage: async (to: string, text: string, opts?: Row) => {
    const failed = sendFails(text, opts);
    sent.push({ to, text, opts, failed });
    if (failed) throw new Error('smoke: the send failed');
    return `wamid.${sent.length}`;
  },
  sendTypingIndicator: async () => {},
  downloadMedia: async () => Buffer.from('OggS'),
};
let editFails = false;
let edits: string[] = [];
const fakeBot = {
  sendMessage: async () => ({ message_id: 1 }),
  answerCallbackQuery: async () => true,
  editMessageText: async ({ text }: { text: string }) => {
    if (editFails) throw new Error('smoke: the edit failed');
    edits.push(text);
    return true;
  },
};

let captured: Array<{ context: string; extra: Row; severity: string; message: string }> = [];
const contexts = () => captured.map(c => `${c.context}:${c.severity}`);
let logs: string[] = [];
const everyLog: string[] = [];
let tracked: Array<{ action: string; metadata?: Row }> = [];
const actions = () => tracked.map(t => t.action);
let uses = 0;
let recent: string[] = [];

const CALENDARS = [{ calendarId: 'native:main-1', labels: ['primary', 'yours'], name: 'Dana', color: '#000000' }];
const dana = {
  id: 1, name: 'Dana', englishName: 'Dana', language: 'en', telegramId: 1001, calendarSource: 'NATIVE',
  pairingId: null, isAdmin: false, voiceInputEnabled: true, googleRefreshToken: '', calendarAssignments: CALENDARS,
} as unknown as UserConfig;
let users = new Map<string, UserConfig>();
let saved: Row[] = [];
let saveFails = false;
let linkFails = false;

let created: string[] = [];
/** What an event's create does instead of succeeding, by its title. */
let createDoes: (title: string) => Row | null = () => null;
let placeFails: (title: string) => boolean = () => false;
const fakeProvider = {
  name: 'native',
  createEvent: async (_user: unknown, _calendarId: string, input: { title: string }) => {
    const answer = createDoes(input.title);
    if (answer) return answer;
    created.push(input.title);
    return { success: true, eventId: `ev${created.length}` };
  },
};
let extracted: VoiceIntentResult[] = [];
let createdLineFails = false;

function reset() {
  store.clear();
  redisFails = () => false;
  sent = [];
  sendFails = () => false;
  editFails = false;
  edits = [];
  captured = [];
  logs = [];
  tracked = [];
  uses = 0;
  recent = [];
  users = new Map([[PHONE, dana]]);
  saved = [];
  saveFails = false;
  linkFails = false;
  created = [];
  createDoes = () => null;
  placeFails = () => false;
  extracted = [];
  createdLineFails = false;
}

// ---- Module fakes (the pattern of smoke-native-reminder-create-flow.ts) ----

const fakeOver = (real: Row, fakes: Row) =>
  new Proxy(real, { get: (target, key) => (typeof key === 'string' && key in fakes ? fakes[key] : Reflect.get(target, key)) });

const stubs: Record<string, object | ((real: Row) => object)> = {
  '@googleapis/calendar': { calendar: () => ({}), auth: { OAuth2: class {} } },
  [`${SRC}/utils/redis.ts`]: { redis: fakeRedis },
  [`${SRC}/utils/prisma.ts`]: { prisma: { user: { findUnique: async () => ({ reminderTime: null }) } }, withRetry: (fn: () => unknown) => fn() },
  [`${SRC}/lib/error-capture.ts`]: {
    captureError: (error: unknown, context: string, extra: Row = {}, severity = 'error') =>
      captured.push({ context, extra, severity, message: error instanceof Error ? error.message : String(error) }),
    captureWarning: () => {},
  },
  [`${SRC}/lib/timezone.ts`]: { resolveUserTimezone: async () => 'Asia/Jerusalem' },
  [`${SRC}/services/ai-provider.ts`]: { generateAICompletion: async () => ({ text: '{"match":"none"}' }), getGemini: () => ({}), extractionConfig: () => ({}) },
  [`${SRC}/services/telegram/index.ts`]: { getBot: () => fakeBot, getMessagingService: () => ({}) },
  [`${SRC}/services/telegram/bot.ts`]: { getBot: () => fakeBot, getMessagingService: () => ({}) },
  [`${SRC}/services/analytics-service.ts`]: {
    trackActivityAsync: (_userId: number, action: string, metadata?: Row) => tracked.push({ action, metadata }),
    addBreadcrumb: () => {}, setUserContext: () => {},
  },
  [`${SRC}/services/subscription-service.ts`]: { checkFeatureAccess: async () => ({ allowed: true }), incrementUsage: async () => { uses++; } },
  [`${SRC}/services/magic-link.ts`]: {
    generateMagicLink: async () => {
      if (linkFails) throw new Error('smoke: no link');
      return 'https://zehayom.app/m/smoke-link';
    },
  },
  [`${SRC}/services/user-service.ts`]: {
    getUserByTelegramId: async () => dana,
    getUserByWhatsAppId: async (id: string) => users.get(id) ?? null,
    getUserByWhatsAppPhone: async (id: string) => (id.startsWith('+') ? users.get(id) ?? null : null),
    getUserByWhatsAppBsuid: async () => null,
    updateWhatsAppBsuid: async () => {},
    updateWhatsAppPhone: async () => {},
    getOrCreateUserByWhatsApp: async (id: string) => {
      const made = { ...dana, id: 9, name: 'Noa', telegramId: null } as unknown as UserConfig;
      users.set(id, made);
      return { user: made, created: true };
    },
    updateUserById: async (id: number, data: Row) => {
      if (saveFails) throw new Error('smoke: the save failed');
      saved.push({ id, ...data });
    },
  },
  [`${SRC}/services/messaging/factory.ts`]: real => fakeOver(real, { getWhatsAppService: () => fakeWhatsApp }),
  [`${SRC}/services/voice/recent-events-store.ts`]: {
    pushRecentEvent: async (_userId: number, entry: { title: string }) => { recent.push(entry.title); },
    removeRecentEvent: async () => {}, getRecentEvents: async () => [], formatRecentEventsBlock: () => '',
  },
  [`${SRC}/services/native-reminders/support.ts`]: { getReminderSupport: async () => ({ supported: true }) },
  [`${SRC}/services/calendar-provider/index.ts`]: {
    providerForCalendar: () => fakeProvider,
    fetchEventsInRange: async () => ({ events: [], failed: [] }),
    createCalendarFor: async (_user: unknown, event: { title: string }) => {
      if (placeFails(event.title)) throw new Error('smoke: no calendar for it');
      return CALENDARS[0].calendarId;
    },
    hasUsableCalendar: async () => true, getCalendarAssignmentsForUser: async () => CALENDARS,
  },
  [`${SRC}/services/native-calendar/event-store.ts`]: real => fakeOver(real, { getMainNativeCalendar: async () => ({ id: 'main-1' }) }),
  [`${SRC}/lib/user-moderation.ts`]: real => fakeOver(real, { isIdentifierBlocked: async () => false }),
  [`${SRC}/services/voice/gemini-voice.ts`]: real => fakeOver(real, {
    processVoiceWithGemini: async () => ({ intentResult: extracted[0], intentResults: extracted, transcription: 'smoke words' }),
  }),
  [`${SRC}/services/voice/confirmations.ts`]: real => fakeOver(real, {
    reminderCreatedLine: async (...args: unknown[]) => {
      if (createdLineFails) throw new Error('smoke: no created line');
      return (real.reminderCreatedLine as (...a: unknown[]) => Promise<string>)(...args);
    },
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
(globalThis as { lateStepFake?: (file: string) => object }).lateStepFake = file =>
  fakeFor(file, () => realLoad.call(Module, file, null, false));
Module.registerHooks({
  load(url, context, nextLoad) {
    const file = url.startsWith('file:') ? fileURLToPath(url.split('?')[0]) : '';
    if (!(file in stubs) || loadingReal.has(file)) return nextLoad(url, context);
    const fake = (globalThis as unknown as { lateStepFake: (file: string) => object }).lateStepFake(file);
    const names = Object.keys(fake).map(name => `export const ${name} = fake.${name};`).join('\n');
    return { format: 'module', shortCircuit: true, source: `const fake = globalThis.lateStepFake(${show(file)});\n${names}\n` };
  },
});

const realConsoleLog = console.log;
for (const level of ['log', 'info', 'warn', 'error'] as const) {
  console[level] = (...args: unknown[]) => {
    const line = args.map(a => (a instanceof Error ? a.message : typeof a === 'string' ? a : show(a))).join(' ');
    logs.push(line);
    everyLog.push(line);
  };
}

// ---- Fixtures ----

const tomorrow = new Date(Date.now() + DAY_S * 1000);
const event = (title: string, over: Partial<ParsedEvent> = {}): ParsedEvent => ({
  title, startTime: tomorrow, endTime: new Date(tomorrow.getTime() + 3_600_000), allDay: false,
  calendarId: 'native:main-1', calendarName: 'Dana', confidence: 'high', ...over,
});
const reminder = (title: string, over: Partial<ParsedEvent> = {}) =>
  event(title, { kind: 'reminder', forPerson: 'self', endTime: tomorrow, ...over });
/** A reminder set by an event nobody finds: the bot asks about it. */
const unplaced = (description: string) =>
  reminder(`Before ${description}`, { anchor: { description, offsetMinutes: -60 }, startTime: new Date(NaN), endTime: new Date(NaN) });
const intent = (e: ParsedEvent, confidence: 'high' | 'medium' | 'low' = 'high'): VoiceIntentResult => ({ intent: 'create', confidence, event: e });

let answers: number[] = [];
let messageNumber = 0;
async function main() {
  const { handleWhatsAppWebhook } = await import('../src/services/webhook-handlers');
  const { getBotMessages } = await import('../src/lib/bot-messages');
  const { REDIS_KEYS } = await import('../src/config/redis-keys');
  const en = await getBotMessages('en');
  const he = await getBotMessages('he');
  const wa = en.whatsapp;
  const post = async (from: string, content: Row) => {
    answers = [];
    const message = { from: from.replace(/^\+/, ''), id: `wamid.in${++messageNumber}`, timestamp: String(Math.floor(Date.now() / 1000)), ...content };
    await handleWhatsAppWebhook(
      { body: { entry: [{ changes: [{ value: { messages: [message] } }] }] } },
      { status: code => ({ json: () => { answers.push(code); } }) },
    );
    assert(answers.length > 0 && answers.every(code => code === 200), `Meta was answered ${show(answers)}`);
  };
  const say = (from: string, body: string) => post(from, { type: 'text', text: { body } });
  const press = (from: string, id: string) => post(from, { type: 'interactive', interactive: { button_reply: { id } } });
  const note = () => post(PHONE, { type: 'audio', audio: { id: `media-${messageNumber}` } });
  const plain = en.voice.created;
  const question = (text: string) => text.includes('dentist') || text.includes('school');
  const tapCreate = async (e: ParsedEvent) => {
    const { setPendingEvent } = await import('../src/services/voice/confirmations');
    await setPendingEvent('wa:smoke:1', { event: e, user: dana, transcription: 'smoke words' });
    await press(PHONE, 'event_create:wa:smoke:1');
  };

  // ---- 14: a tap on Create ----

  await check('14a a created reminder whose line cannot be built: the plain line, no "something went wrong", and the rows, the use and the recent event are kept', async () => {
    createdLineFails = true;
    let keptBefore = '';
    sendFails = () => { keptBefore = show([actions().length, uses, recent.length]); return false; };
    await tapCreate(reminder('Water the plants'));
    assert(keptBefore === show([2, 1, 1]), `kept before the line was sent: ${keptBefore}`);
    assert(show(created) === show(['Water the plants']), `created ${show(created)}`);
    assert(show(texts()) === show([`${plain}\n\n*Water the plants*`]), `sent ${show(texts())}`);
    assert(show(actions()) === show(['voice_event_created', 'native_reminder_created']) && uses === 1 && show(recent) === show(['Water the plants']), `kept ${show([actions(), uses, recent])}`);
    assert(show(contexts()) === show(['wa-created-line:warning']) && captured[0].extra.user_id === 1, `reports ${show(captured)}`);
  });

  await check('14b a created event whose line is not sent: not sent twice, no "something went wrong", and nothing is lost', async () => {
    sendFails = text => text.includes('Water the plants');
    await tapCreate(event('Water the plants'));
    assert(sent.length === 1 && texts().length === 0, `sent ${show(sent)}`);
    assert(show(actions()) === show(['voice_event_created']) && uses === 1 && recent.length === 1, `kept ${show([actions(), uses, recent])}`);
    assert(show(contexts()) === show(['wa-created-line:warning']), `reports ${show(captured)}`);
  });

  await check('14c a create that throws is told as before, and nothing is recorded', async () => {
    placeFails = () => true;
    await tapCreate(event('Water the plants'));
    assert(show(texts()) === show([wa.genericError]) && tracked.length === 0 && uses === 0, `sent ${show(texts())}, rows ${show(tracked)}`);
  });

  await check('14d a person known only by their BSUID is answered on a card\'s buttons in their language, an opinion\'s tap too', async () => {
    const { setPendingEvent } = await import('../src/services/voice/confirmations');
    const day = new Date().toISOString().slice(0, 10);
    const noa = { ...dana, id: 7, name: 'Noa', language: 'he', telegramId: null, whatsappPhone: null, whatsappBsuid: 'IL.7' } as unknown as UserConfig;
    users.set('IL.7', noa);
    const pick = reminder('Say Shema', { allDay: true, zmanChoices: [{ spec: { zman: 'SOF_SHMA_MGA', offsetMin: -10 }, day }, { spec: { zman: 'SOF_SHMA_GRA', offsetMin: -10 }, day }] } as Partial<ParsedEvent>);
    await setPendingEvent('wa:smoke:pick', { event: pick, user: noa, transcription: 'smoke words' });
    placeFails = () => true;
    for (const [id, words] of [
      ['event_create:wa:smoke:gone', he.whatsapp.eventExpired],
      ['event_cancel:wa:smoke:gone', `❌ ${he.whatsapp.eventCancelled}`],
      ['event_pick:0:wa:smoke:pick', he.whatsapp.genericError],
    ]) {
      sent = [];
      await press('IL.7', id);
      assert(show(texts()) === show([words]), `${id}: ${show(texts())}`);
    }
  });

  // ---- 15: a voice note ----

  await check('15a an auto-created reminder whose line cannot be built: the plain line, and no "could not process"', async () => {
    createdLineFails = true;
    extracted = [intent(reminder('Water the plants'))];
    await note();
    assert(show(texts().slice(1)) === show([`${plain}\n\n*Water the plants*`]), `sent ${show(texts())}`);
    assert(created.length === 1 && uses === 1 && show(contexts()) === show(['wa-created-line:warning']), `reports ${show(captured)}`);
  });

  await check('15b an auto-created event whose line is not sent: no "could not process", and the question about the other reminder is still asked', async () => {
    sendFails = text => text.includes('Water the plants');
    extracted = [intent(event('Water the plants')), intent(unplaced('dentist'))];
    await note();
    assert(created.length === 1 && texts().length === 2 && question(texts()[1]), `sent ${show(sent)}`);
    assert(show(contexts()) === show(['wa-created-line:warning']), `reports ${show(captured)}`);
  });

  await check('15c a card, or a created event, followed by a question that fails: no "could not process", the note\'s row is kept, and the next question is asked', async () => {
    sendFails = text => text.includes('dentist');
    extracted = [intent(event('Water the plants'), 'medium'), intent(unplaced('dentist')), intent(unplaced('school'))];
    await note();
    assert(texts().length === 3 && texts()[1].includes('Water the plants') && texts()[2].includes('school'), `sent ${show(sent)}`);
    assert(show(actions()) === show(['voice_event_started']) && show(contexts()) === show(['wa-reminder-question:warning']), `rows ${show(actions())}, reports ${show(captured)}`);
    reset();
    sendFails = text => text.includes('dentist');
    extracted = [intent(event('Water the plants')), intent(unplaced('dentist'))];
    await note();
    assert(created.length === 1 && show(texts().slice(1)) === show([`${plain}\n\n*Water the plants*`]), `after a create: ${show(sent)}`);
  });

  await check('15d a question that is the whole answer: its failure is told as before; after the first of two went, it is not', async () => {
    sendFails = text => text.includes('dentist');
    extracted = [intent(unplaced('dentist')), intent(unplaced('school'))];
    await note();
    assert(texts().at(-1) === wa.voiceError, `the only answer: ${show(texts())}`);
    reset();
    sendFails = text => text.includes('school');
    extracted = [intent(unplaced('dentist')), intent(unplaced('school'))];
    await note();
    assert(texts().length === 2 && question(texts()[1]), `after the first: ${show(texts())}`);
  });

  await check('15e a create that throws is told as before', async () => {
    placeFails = () => true;
    extracted = [intent(event('Water the plants'))];
    await note();
    assert(texts().at(-1) === wa.voiceError && uses === 0, `sent ${show(texts())}`);
  });

  // ---- 16: a batch ----

  const batch = () => [intent(event('Swim')), intent(event('Piano')), intent(event('Chess'))];
  const partial = (failed: string) => wa.bulkPartial.replace('{ok}', '2').replace('{total}', '3').replace('{errors}', `• #2: ${failed} — ${en.voice.unknownError}`);
  const bulkRow = () => tracked.find(t => t.action === 'voice_event_created')?.metadata?.count;

  await check('16a one event of a batch throws (its calendar, or its create): the others are made and the summary names the one that failed', async () => {
    for (const how of ['calendar', 'create']) {
      reset();
      if (how === 'calendar') placeFails = title => title === 'Piano';
      else createDoes = title => { if (title === 'Piano') throw new Error('smoke: the create threw'); return null; };
      extracted = batch();
      await note();
      assert(show(created) === show(['Swim', 'Chess']), `${how}: created ${show(created)}`);
      assert(show(texts().slice(1)) === show([partial('Piano')]), `${how}: sent ${show(texts())}`);
      assert(bulkRow() === 2 && uses === 2 && recent.length === 2, `${how}: kept ${show([tracked, uses, recent])}`);
      assert(show(contexts()) === show(['wa-bulk-item:warning']), `${how}: reports ${show(captured)}`);
    }
  });

  await check('16b a batch whose summary is not sent: no "could not process", the row is kept, and the question is still asked', async () => {
    sendFails = text => text.includes('Swim');
    extracted = [...batch(), intent(unplaced('dentist'))];
    await note();
    assert(created.length === 3 && bulkRow() === 3, `made ${show([created, tracked])}`);
    assert(texts().length === 2 && question(texts()[1]), `sent ${show(texts())}`);
    assert(show(contexts()) === show(['wa-bulk-summary:warning']), `reports ${show(captured)}`);
  });

  await check('16c a batch with nothing made writes no "created" row, and is told as before when its summary is not sent', async () => {
    placeFails = () => true;
    sendFails = text => text === wa.bulkAllFailed;
    extracted = batch();
    await note();
    assert(texts().at(-1) === wa.voiceError, `sent ${show(texts())}`);
    assert(!actions().includes('voice_event_created'), `rows ${show(tracked)}`);
    reset();
    createDoes = () => ({ success: false });
    extracted = batch();
    await note();
    assert(texts().at(-1) === wa.bulkAllFailed && !actions().includes('voice_event_created'), `every create refused: sent ${show(texts())}, rows ${show(tracked)}`);
  });

  // ---- 31: a new person ----

  const ASK = 'Choose your language';
  const onboardKey = REDIS_KEYS.waOnboard(NEW_PHONE);
  const welcomes = () => texts().filter(text => text.includes('/privacy')).length;

  await check('31a a new person whose Telegram link prompt fails: the welcome and the language question, and no "something went wrong"', async () => {
    sendFails = text => text === wa.linkTelegramPrompt;
    await say(NEW_PHONE, 'hello');
    assert(texts().length === 2 && welcomes() === 1 && texts()[1].startsWith(ASK), `sent ${show(texts())}`);
    assert(show(contexts()) === show(['wa-link-telegram-prompt:warning']) && captured[0].extra.user_id === 9, `reports ${show(captured)}`);
  });

  await check('31b a new person whose welcome or language question fails, or whose onboarding Redis could not keep: told as before, and their next message, days later too, asks for the language and does not welcome them again', async () => {
    const cases: Array<[string, () => void, number]> = [
      ['the welcome', () => { sendFails = text => text.includes('/privacy'); }, 0],
      ['the question', () => { sendFails = text => text.startsWith(ASK); }, 1],
      ['the state', () => {
        let once = true;
        redisFails = (command, key) => {
          const fails = command === 'set' && key === onboardKey && once;
          if (fails) once = false;
          return fails;
        };
      }, 1],
    ];
    for (const [what, fail, welcomed] of cases) {
      reset();
      fail();
      await say(NEW_PHONE, 'hello');
      assert(texts().at(-1) === wa.genericError && welcomes() === welcomed, `${what}: sent ${show(texts())}`);
      assert(contexts().includes('whatsapp-command:error'), `${what}: reports ${show(captured)}`);
      assert((store.get(onboardKey)?.ex ?? 0) >= 2 * DAY_S, `${what}: the onboarding is kept for ${store.get(onboardKey)?.ex ?? 'nothing'}`);
      sendFails = () => false;
      sent = [];
      await say(NEW_PHONE, 'hello again');
      assert(texts().length === 1 && texts()[0].startsWith(ASK), `${what}, the next message: ${show(texts())}`);
      await press(NEW_PHONE, 'lang_he');
      assert(show(saved) === show([{ id: 9, language: 'he' }]) && !store.has(onboardKey) && welcomes() === 0, `${what}, the tap: ${show([saved, texts()])}`);
    }
  });

  await check('31c with Redis down for good, the failure is told once and the report says the onboarding was not kept', async () => {
    redisFails = (_command, key) => key === onboardKey;
    await say(NEW_PHONE, 'hello');
    assert(texts().length === 2 && texts()[1] === wa.genericError && welcomes() === 1, `sent ${show(texts())}`);
    assert(show(contexts()) === show(['wa-new-person:warning', 'whatsapp-command:error']), `reports ${show(captured)}`);
  });

  await check('31d a new person whose first message is a voice note gets what a first text gets, and its failure is told and remembered the same way', async () => {
    const both = async (run: () => Promise<void>) => {
      const answered: string[][] = [];
      for (const first of [() => say(NEW_PHONE, 'hello'), () => post(NEW_PHONE, { type: 'audio', audio: { id: 'media-new' } })]) {
        reset();
        extracted = [intent(event('Water the plants'))];
        await run();
        await first();
        assert(created.length === 0, `the note was read: ${show(created)}`);
        answered.push([...texts(), ...contexts(), String(store.get(onboardKey)?.ex)]);
      }
      return answered;
    };
    const [text, voice] = await both(async () => {});
    assert(text.length === 4 && show(voice) === show(text), `a text: ${show(text)}, a voice note: ${show(voice)}`);
    const [failedText, failedVoice] = await both(async () => { sendFails = words => words.includes('/privacy'); });
    assert(failedText.includes(wa.genericError) && show(failedVoice) === show(failedText), `the welcome fails, a text: ${show(failedText)}, a voice note: ${show(failedVoice)}`);
  });

  await check('31e a person who was asked for their language and sends a voice note gets the note read, not the question again', async () => {
    users.set(NEW_PHONE, { ...dana, id: 9 } as unknown as UserConfig);
    store.set(onboardKey, { value: show({ step: 'language', userId: 9 }) });
    extracted = [intent(event('Water the plants'))];
    await post(NEW_PHONE, { type: 'audio', audio: { id: 'media-asked' } });
    assert(show(created) === show(['Water the plants']) && !texts().some(t => t.startsWith(ASK)) && store.has(onboardKey), `sent ${show(texts())}`);
  });

  // ---- 32: the language step ----

  const ob = he.onboarding;
  const first = `${ob.langConfirm}\n\n${ob.valueProp}`;
  const setup = `${ob.sampleSummary}\n\n${ob.ctaSetup}`;
  const inOnboarding = () => store.set(onboardKey, { value: show({ step: 'language', userId: 9 }) });
  const known = () => { users.set(NEW_PHONE, { ...dana, id: 9 } as unknown as UserConfig); inOnboarding(); };

  await check('32a the language is saved and a later step fails (the state\'s delete, the first message, the setup link, its message): the others go out, "Address me as" too, and no "something went wrong"', async () => {
    const cases: Array<[string, () => void, string[], string]> = [
      ['the delete', () => { redisFails = (command, key) => command === 'del' && key === onboardKey; }, [first, setup, ob.addressQuestion], 'wa-onboarding-state'],
      ['the first message', () => { sendFails = text => text === first; }, [setup, ob.addressQuestion], 'wa-onboarding-confirm'],
      ['the setup link', () => { linkFails = true; }, [first, ob.addressQuestion], 'wa-onboarding-setup'],
      ['the link\'s message', () => { sendFails = text => text === setup; }, [first, ob.addressQuestion], 'wa-onboarding-setup'],
    ];
    for (const [what, fail, expected, context] of cases) {
      reset();
      known();
      fail();
      await press(NEW_PHONE, 'lang_he');
      assert(show(saved) === show([{ id: 9, language: 'he' }]), `${what}: saved ${show(saved)}`);
      assert(show(texts()) === show(expected), `${what}: sent ${show(texts())}`);
      assert(show(contexts()) === show([`${context}:warning`]) && captured[0].extra.user_id === 9, `${what}: reports ${show(captured)}`);
      if (what !== 'the delete') continue;
      // The state is still there: the tap on the question that just went out is the answer to it, not to the language
      assert(store.has(onboardKey), `${what}: the state is gone, so the tap proves nothing`);
      sent = [];
      await press(NEW_PHONE, 'gender_f');
      assert(show(saved.slice(1)) === show([{ id: 9, gender: 'female' }]), `${what}, the tap: saved ${show(saved)}`);
      assert(show(texts()) === show([en.onboarding.addressSavedFemale]), `${what}, the tap: sent ${show(texts())}`);
    }
  });

  await check('32b a language that is not saved is told as before, and is asked for again', async () => {
    known();
    saveFails = true;
    await press(NEW_PHONE, 'lang_he');
    assert(show(texts()) === show([wa.genericError]) && store.has(onboardKey), `sent ${show(texts())}`);
  });

  // ---- 37: "Address me as" ----

  const choice = await import('../src/services/address-choice');
  await check('37 a saved choice whose confirmation fails is a warning that says so, on Telegram and on WhatsApp; a choice that is not saved is still an error', async () => {
    editFails = true;
    await choice.handleAddressPress(1001, 5, 'q', 1001, 'gd:f');
    sendFails = () => true;
    await choice.answerAddressWhatsApp(PHONE, 1, 'male', 'en');
    assert(show(saved) === show([{ id: 1, gender: 'female' }, { id: 1, gender: 'male' }]), `saved ${show(saved)}`);
    assert(show(captured.map(c => [c.context, c.extra.step, c.extra.platform, c.severity])) === show([['address-choice', 'confirm', 'telegram', 'warning'], ['address-choice', 'confirm', 'whatsapp', 'warning']]), `reports ${show(captured)}`);
    assert(!logs.some(l => l.includes('saving the')), `lines ${show(logs)}`);
    reset();
    saveFails = true;
    await choice.handleAddressPress(1001, 5, 'q', 1001, 'gd:f');
    await choice.answerAddressWhatsApp(PHONE, 1, 'male', 'en');
    assert(show(captured.map(c => [c.extra.step, c.severity])) === show([['save', 'error'], ['save', 'error']]) && edits.length === 0 && sent.length === 0, `not saved: ${show(captured)}`);
  });

  // ---- 34: the adapter ----

  const { WhatsAppAdapter } = await import('../src/services/messaging/whatsapp-adapter');
  const adapter = new WhatsAppAdapter('smoke-token', '1234567890');
  let script: Response[] = [];
  let requests = 0;
  globalThis.fetch = (async () => {
    requests++;
    const next = script.shift();
    if (!next) throw new Error('the smoke scripted no answer');
    return next;
  }) as typeof fetch;
  const answer = (status: number, body: string) => new Response(body, { status, headers: { 'content-type': 'application/json' } });
  const cutOff = () => new Response(new ReadableStream({ start(controller) { controller.error(new Error('terminated')); } }), { status: 200 });
  const media = () => answer(200, '{"id":"media-1"}');
  const audio = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'late-step-wa-')), 'note.ogg');
  fs.writeFileSync(audio, 'OggS');
  const template = { whatsappTemplate: { name: 'smoke', language: 'en' } };
  const sends: Array<[string, () => Promise<string | void>, () => Response[]]> = [
    ['a message', () => adapter.sendMessage(PHONE, 'hello'), () => []],
    ['a template', () => adapter.sendMessage(PHONE, '', template), () => []],
    ['a photo', () => adapter.sendPhoto(PHONE, Buffer.from('png')), () => [media()]],
    ['a voice note', () => adapter.sendVoice(PHONE, audio), () => [media()]],
  ];

  await check('34a Meta took it (2xx) and its answer is cut off, is no JSON or names no message: sent once, an empty id, one warning and nothing thrown', async () => {
    const bodies: Array<[string, () => Response]> = [
      ['cut off', cutOff],
      ['not JSON', () => answer(200, PHONE)],
      ['null', () => answer(200, 'null')],
    ];
    for (const [what, send, before] of sends) {
      for (const [how, body] of bodies) {
        reset();
        script = [...before(), body()];
        requests = 0;
        const id = await send().catch((error: Error) => `threw: ${error.message}`);
        assert(!id, `${what}, ${how}: ${id}`);
        assert(script.length === 0 && requests === before().length + 1, `${what}, ${how}: ${requests} requests`);
        // A voice note's answer is not read at all
        if (what !== 'a voice note') assert(show(contexts()) === show(['whatsapp-send-answer:warning']), `${what}, ${how}: reports ${show(captured)}`);
        assert(!show([captured, logs]).includes('972500000008'), `${what}, ${how}: the number is in ${show([captured, logs])}`);
      }
    }
  });

  await check('34b a refusal is still thrown with Graph\'s error, and an answer that can be read gives its id', async () => {
    for (const [what, send, before] of sends) {
      reset();
      script = [...before(), answer(400, '{"error":{"code":131047}}')];
      const refused = await send().then(() => 'sent', (error: Error) => error.message);
      assert(String(refused).startsWith('WhatsApp API error') && String(refused).includes('131047') && show(contexts()) === show(['whatsapp-adapter:error']), `${what}: ${refused} ${show(captured)}`);
    }
    script = [answer(200, '{"messages":[{"id":"wamid.X"}]}'), media(), answer(200, '{"messages":[{"id":"wamid.Y"}]}')];
    assert(await adapter.sendMessage(PHONE, 'hello') === 'wamid.X' && await adapter.sendPhoto(PHONE, Buffer.from('png')) === 'wamid.Y', 'the ids');
  });
  fs.rmSync(path.dirname(audio), { recursive: true, force: true });

  await check('no line and no report field of the run holds a number, a title or a name', async () => {
    const all = everyLog.join('\n');
    for (const secret of ['972500000008', '972500000099', 'Water the plants', 'Piano', 'Noa', 'smoke-link']) assert(!all.includes(secret), `"${secret}" is in ${show(everyLog.filter(l => l.includes(secret)))}`);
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
