// Smoke test for "a later step's failure is its own", the voice cards
// (docs/superpowers/specs/2026-12-24-late-step-failures-design.md, places 1 to 9).
//
// Once an event is created, changed, deleted or taken back, nothing after it may throw out of the tap's handler (Telegram
// would deliver the tap again, and the second run says "expired"), tell the person it failed, or lose the record of it.
//
//   1. Create: the spinner and "Creating..." never stop the create; the activity, the use and the recent event are written
//      whatever the voice reply and the card do; a card that cannot be built or sent falls back once to the plain line.
//   2-4. Edit, delete, undo: the same for their cards, the recent events, the moved pings and the undo token. The spinner
//      and "Updating..." / "Deleting..." never stop the write, and a second Undo tap says "removed" again.
//   5-6. "Confirm all": the summary is on its own (an edit, else a new message), and one item that throws is that item's.
//   7. "Editing #N only" never costs the single card.
//   A spinner that can't be answered (a late tap is refused as "query is too old" on every delivery) never costs a tap
//      its work or its answer: Undo, "Confirm all", "Edit #N", a quick fix, a cancel, an expired card.
//   Several cards for one message: one that fails after another was shown is named in one message, and the rest are shown.
//   8-9. Without a card: nothing throws after the create, and the event is taken back only when the person cannot have
//      seen its message; one that could not be taken back never leads to a card that would create it again.
//
// The real callbacks, bulk confirmations and auto-create run. Faked: the bot, the calendar provider, Redis (in memory),
// the zone, analytics, usage and the error capture. No network, no database.

import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeFailure, tgFetchFailed, tgNoAnswer, tgRefused, tgUnreadable } from './lib/fake-telegram';
import type { ParsedEvent } from '../src/services/event-parser';
import type { UserConfig } from '../src/types';
import { REDIS_KEYS } from '../src/config/redis-keys';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');

// ---- What the fakes saw, and what a check makes fail ----

const store = new Map<string, unknown>();
/** How long each key was given, in seconds. */
const ttl = new Map<string, number | undefined>();
let calls: { method: string; params: Row }[] = [];
let writes: string[] = [];
let recent: string[] = [];
let activity: string[] = [];
let usage: string[] = [];
let spoken: string[] = [];
let stripped = 0;
let captured: { context: string; extra: Row; severity: string }[] = [];
let fail: {
  bot?: (method: string, params: Row, nth: number) => Error | undefined;
  redis?: (op: string, key: string) => boolean;
  zone?: boolean;
  place?: (title: string) => boolean;
  remove?: Row | Error;
  spokenLine?: boolean;
} = {};

function reset() {
  store.clear();
  calls = []; writes = []; recent = []; activity = []; usage = []; spoken = []; captured = [];
  stripped = 0;
  fail = {};
}

async function botCall(method: string, params: Row): Promise<unknown> {
  calls.push({ method, params });
  const error = fail.bot?.(method, params, calls.filter(c => c.method === method).length);
  if (error) throw error;
  return method.startsWith('send') ? { message_id: 900 + calls.length } : true;
}
const fakeBot = new Proxy({}, {
  get: (_t, name) => (typeof name !== 'string' || name === 'then' ? undefined : (params: Row) => botCall(name, params)),
});
const service = {
  sendMessage: async (chatId: unknown, text: string, options?: Row) => {
    await botCall('sendMessage', { chat_id: chatId, text, reply_markup: options?.replyMarkup });
    return 900;
  },
};
const redisOp = (op: string, key: string) => { if (fail.redis?.(op, key)) throw new Error('Redis is away (smoke)'); };
const redis = {
  get: async (k: string) => { redisOp('get', k); return store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : null; },
  set: async (k: string, v: unknown, options?: { ex?: number }) => { redisOp('set', k); ttl.set(k, options?.ex); store.set(k, typeof v === 'string' ? v : JSON.parse(JSON.stringify(v))); return 'OK'; },
  del: async (k: string) => { redisOp('del', k); return store.delete(k) ? 1 : 0; },
};
let ids = 0;
const provider = {
  name: 'native',
  createEvent: async (_u: unknown, _c: string, input: Row) => { writes.push(`create ${input.title}`); return { success: true, eventId: `native:ev${++ids}` }; },
  updateEvent: async () => { writes.push('update'); return { success: true, clearedPings: [{ chatId: 555, messageId: 3 }] }; },
  deleteEvent: async () => {
    writes.push('delete');
    if (fail.remove instanceof Error) throw fail.remove;
    return fail.remove ?? { success: true };
  },
};

const stubs: Record<string, object> = {
  [`${SRC}/services/telegram/index.ts`]: { getBot: () => fakeBot },
  [`${SRC}/services/telegram/bot.ts`]: { getBot: () => fakeBot, getMessagingService: () => service },
  [`${SRC}/utils/redis.ts`]: { redis },
  [`${SRC}/utils/prisma.ts`]: { prisma: new Proxy({}, { get: () => { throw new Error('no database in this smoke'); } }), withRetry: (fn: () => unknown) => fn() },
  [`${SRC}/lib/error-capture.ts`]: {
    captureError: (_e: unknown, context: string, extra: Row = {}, severity = 'error') => { captured.push({ context, extra, severity }); },
    captureWarning: (_m: string, context: string, extra: Row = {}) => { captured.push({ context, extra, severity: 'warning' }); },
  },
  [`${SRC}/lib/timezone.ts`]: { resolveUserTimezone: async () => { if (fail.zone) throw new Error('no zone (smoke)'); return 'Asia/Jerusalem'; } },
  [`${SRC}/services/analytics-service.ts`]: { trackActivityAsync: (_id: number, action: string) => { activity.push(action); } },
  [`${SRC}/services/subscription-service.ts`]: { incrementUsage: async (_id: number, kind: string) => { usage.push(kind); } },
  [`${SRC}/services/reminder-cache.ts`]: { getVoiceAutoCreateHighConf: async () => true, getVoiceTtsOutcome: async () => false },
  [`${SRC}/services/user-service.ts`]: { getUserByTelegramId: async () => NOA },
  [`${SRC}/services/calendar-provider/index.ts`]: {
    createCalendarFor: async (_u: unknown, event: Row) => {
      if (fail.place?.(event.title)) throw new Error('no calendar read (smoke)');
      return 'native:home1';
    },
    providerForCalendar: () => provider,
  },
  [`${SRC}/services/voice/recent-events-store.ts`]: {
    pushRecentEvent: async (_id: number, entry: Row) => { recent.push(`${entry.action} ${entry.title}`); },
    removeRecentEvent: async () => { recent.push('forget'); },
  },
  [`${SRC}/services/voice/tts-outcome.ts`]: {
    speakOutcome: async (_c: unknown, line: string) => { spoken.push(line); },
    formatOutcomeLine: () => 'spoken line',
    formatReminderOutcomeLine: async () => { if (fail.spokenLine) throw new Error('no words (smoke)'); return 'spoken reminder'; },
  },
  [`${SRC}/services/native-reminders/moved-pings.ts`]: { stripMovedPings: async () => { stripped++; } },
};

const Internals = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown, isMain: boolean) => string;
};
const resolveFilename = Internals._resolveFilename;
Internals._resolveFilename = function (request, parent, isMain) {
  // @hebcal/core is ESM-only and tsx loads src/ as CommonJS: point it at its ESM build
  if (request === '@hebcal/core') return path.resolve(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, parent, isMain);
};
const load = Internals._load;
Internals._load = function (request, parent, isMain) {
  let file = request;
  try { file = Internals._resolveFilename(request, parent, isMain); } catch { /* a builtin: loaded as it is */ }
  return stubs[file] ?? load.call(this, request, parent, isMain);
};
// import() goes through the ES module loader: the same fakes, served as ES modules
(globalThis as { lateStepFake?: (file: string) => object }).lateStepFake = file => stubs[file];
Module.registerHooks({
  load(url, context, nextLoad) {
    const file = url.startsWith('file:') ? fileURLToPath(url.split('?')[0]) : '';
    if (!(file in stubs)) return nextLoad(url, context);
    const names = Object.keys(stubs[file]).map(name => `export const ${name} = fake.${name};`).join('\n');
    return { format: 'module', shortCircuit: true, source: `const fake = globalThis.lateStepFake(${JSON.stringify(file)});\n${names}\n` };
  },
});
globalThis.fetch = (async () => { throw new Error('network blocked in this smoke'); }) as typeof fetch;

// ---- Fixtures and checks ----

const NOA = { id: 7, name: 'Noa', telegramId: 555, language: 'en', googleRefreshToken: '' } as unknown as UserConfig;
const TITLE = 'Dentist & Dana';
const SAFE_TITLE = 'Dentist &amp; Dana';
const START = new Date('2026-10-21T07:00:00Z');
const END = new Date('2026-10-21T08:00:00Z');
const event = (over: Row = {}) => ({ title: TITLE, startTime: START, endTime: END, allDay: false, confidence: 'high', ...over }) as ParsedEvent;
const reminder = () => event({ kind: 'reminder', forPerson: 'self', endTime: START });
const calendarEvent = { eventId: 'native:ev1', summary: TITLE, start: START.toISOString(), end: END.toISOString(), calendarId: 'native:home1' };

const results: { name: string; reason?: string }[] = [];
async function check(name: string, fn: () => Promise<void>) {
  reset();
  try {
    await fn();
    results.push({ name });
  } catch (err) {
    results.push({ name, reason: err instanceof Error ? err.message : String(err) });
  }
}
const show = (value: unknown) => JSON.stringify(value);
function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}
function same(got: unknown, want: unknown, label: string) {
  assert(JSON.stringify(got) === JSON.stringify(want), `${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}
/** What the handler did, with its throw (Telegram would deliver the tap again) as the check's failure. */
async function calm<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw new Error(`it threw after the work was done: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const REFUSED = () => tgRefused(400, 'Bad Request: message to edit not found');
const texts = (method = 'editMessageText') => calls.filter(c => c.method === method).map(c => String(c.params.text));
const lastText = (method?: string) => texts(method).at(-1) ?? '';
/** The reports, each a warning that names the account (`who`: the tapper's Telegram id before it is read) and nothing of the event. */
function warned(contexts: string[], who = 7) {
  same(captured.map(c => `${c.severity} ${c.context}`), contexts.map(c => `warning ${c}`), 'reports');
  for (const { extra } of captured) {
    assert(extra.user_id === who, `a report names user ${extra.user_id}, not ${who}`);
    assert(!JSON.stringify(extra).includes('Dentist'), 'a report holds the title');
  }
}

async function main() {
  const real = { log: console.log, warn: console.warn, error: console.error };
  console.log = console.warn = console.error = () => {};

  const { getBotMessages } = await import('../src/lib/bot-messages');
  const callbacks = await import('../src/services/voice/callbacks');
  const { autoCreateEvent, handleUndoCallback } = await import('../src/services/voice/auto-create');
  const { handleBulkConfirmAll, setPendingBatch, showBulkConfirmation } = await import('../src/services/voice/bulk-confirmations');
  const t = await getBotMessages('en');

  const createTap = async (ev = event(), inputModality?: 'voice') => {
    store.set(REDIS_KEYS.pendingEvent('p1'), { event: ev, user: NOA, transcription: 'x', inputModality });
    await calm(() => callbacks.handleEventCallback(555, 5, 'q', 'create', 'p1'));
  };
  const recordedCreate = () => {
    same(writes, [`create ${TITLE}`], 'writes');
    same(recent, [`create ${TITLE}`], 'recent events');
    same(usage, ['voiceEvents'], 'use');
    assert(activity.includes('voice_event_created'), `activity ${JSON.stringify(activity)}`);
  };

  // ---- 1 ----

  await check('1: the spinner\'s answer refused: the event is created and its card shown', async () => {
    fail.bot = method => (method === 'answerCallbackQuery' ? tgRefused(400, 'Bad Request: query is too old') : undefined);
    await createTap();
    recordedCreate();
    assert(texts().includes(t.voice.creatingInCalendar), 'no "Creating..."');
    assert(lastText().includes(t.voice.created) && lastText().includes(SAFE_TITLE), lastText());
    warned(['voice-create-progress']);
  });
  await check('1: the "Creating..." edit refused: the event is created and its card shown', async () => {
    fail.bot = (method, params) => (params.text === t.voice.creatingInCalendar && method === 'editMessageText' ? REFUSED() : undefined);
    await createTap();
    recordedCreate();
    assert(lastText().includes(t.voice.created), lastText());
    warned(['voice-create-progress']);
  });
  await check('1: no zone after the create: everything is recorded and the card is the plain line with the title', async () => {
    fail.zone = true;
    await createTap();
    recordedCreate();
    same(lastText(), `${t.voice.created}\n\n<b>${SAFE_TITLE}</b>`, 'card');
    warned(['voice-create-card']);
  });
  await check('1: the full card refused: the plain line, once', async () => {
    let refusals = 0;
    fail.bot = (method, params) => (method === 'editMessageText' && String(params.text).includes('10:00') && ++refusals ? REFUSED() : undefined);
    await createTap();
    recordedCreate();
    assert(refusals === 1, `the full card was tried ${refusals} times`);
    same(lastText(), `${t.voice.created}\n\n<b>${SAFE_TITLE}</b>`, 'card');
    warned(['voice-create-card']);
  });
  await check('1: every edit refused: nothing is thrown, and the plain line is tried once', async () => {
    fail.bot = method => (method === 'editMessageText' ? REFUSED() : undefined);
    await createTap();
    recordedCreate();
    same(texts().length, 3, 'edits ("Creating...", the card, the plain line)');
    same(texts('sendMessage'), [], 'new messages');
    warned(['voice-create-progress', 'voice-create-card', 'voice-create-card-plain']);
  });
  await check('1: a voice reply whose words fail costs neither the record nor the card', async () => {
    fail.spokenLine = true;
    await createTap(reminder(), 'voice');
    recordedCreate();
    assert(activity.includes('native_reminder_created'), 'no reminder activity');
    assert(lastText().includes('Dentist'), lastText());
    warned(['voice-create-spoken']);
  });
  await check('1: a voice note is still answered by voice', async () => {
    await createTap(event(), 'voice');
    await createTap(reminder(), 'voice');
    same(spoken, ['spoken line', 'spoken reminder'], 'spoken');
    warned([]);
  });
  await check('1: a failure before the create is still a failure', async () => {
    fail.place = () => true;
    store.set(REDIS_KEYS.pendingEvent('p1'), { event: event(), user: NOA, transcription: 'x' });
    const threw = await callbacks.handleEventCallback(555, 5, 'q', 'create', 'p1').then(() => false, () => true);
    assert(threw, 'it was swallowed');
    same(writes, [], 'writes');
  });

  // ---- 2 and 3 ----

  const tooOld = (method: string) => (method === 'answerCallbackQuery' ? tgRefused(400, 'Bad Request: query is too old') : undefined);
  const pendingEdit = () => store.set(REDIS_KEYS.pendingEdit('e1'), { originalEvent: calendarEvent, calendarId: 'native:home1', updates: { title: 'Dentist 2' }, user: NOA, transcription: 'x' });
  const pendingDelete = () => store.set(REDIS_KEYS.pendingDelete('d1'), { event: calendarEvent, calendarId: 'native:home1', user: NOA, transcription: 'x' });
  await check('2: the spinner or the "Updating..." edit refused: the event is changed and its card shown', async () => {
    const refusals = [tooOld, (method: string, params: Row) => (method === 'editMessageText' && params.text === t.voice.updatingEvent ? REFUSED() : undefined)];
    for (const refusal of refusals) {
      reset();
      pendingEdit();
      fail.bot = refusal;
      await calm(() => callbacks.handleEditCallback(555, 5, 'q', 'confirm', 'e1'));
      same([writes, recent, stripped], [['update'], ['edit Dentist 2'], 1], 'write, recent events, moved pings');
      assert(texts().includes(t.voice.updatingEvent) && lastText().includes('Dentist 2'), show(texts()));
      warned(['voice-edit-progress']);
    }
  });
  await check('3: the spinner or the "Deleting..." edit refused: the event is deleted and its card shown', async () => {
    const refusals = [tooOld, (method: string, params: Row) => (method === 'editMessageText' && params.text === t.voice.deletingEvent ? REFUSED() : undefined)];
    for (const refusal of refusals) {
      reset();
      pendingDelete();
      fail.bot = refusal;
      await calm(() => callbacks.handleDeleteCallback(555, 5, 'q', 'confirm', 'd1'));
      same([writes, recent], [['delete'], ['forget', `delete ${TITLE}`]], 'write, recent events');
      assert(texts().includes(t.voice.deletingEvent) && lastText().includes('<s>'), show(texts()));
      warned(['voice-delete-progress']);
    }
  });
  await check('2: the edited card refused: the recent event and the moved pings are kept up, and the plain line is shown', async () => {
    store.set(REDIS_KEYS.pendingEdit('e1'), { originalEvent: calendarEvent, calendarId: 'native:home1', updates: { title: 'Dentist 2' }, user: NOA, transcription: 'x' });
    fail.bot = (method, params) => (method === 'editMessageText' && String(params.text).includes('Dentist 2') ? REFUSED() : undefined);
    await calm(() => callbacks.handleEditCallback(555, 5, 'q', 'confirm', 'e1'));
    same([writes, recent, stripped], [['update'], ['edit Dentist 2'], 1], 'write, recent events, moved pings');
    same(lastText(), t.voice.edited, 'card');
    warned(['voice-edit-card']);
  });
  await check('2: no edit gets through after the change: nothing is thrown', async () => {
    store.set(REDIS_KEYS.pendingEdit('e1'), { originalEvent: calendarEvent, calendarId: 'native:home1', updates: { title: 'Dentist 2' }, user: NOA, transcription: 'x' });
    fail.bot = method => (method === 'editMessageText' && writes.length > 0 ? tgNoAnswer('editMessageText') : undefined);
    await calm(() => callbacks.handleEditCallback(555, 5, 'q', 'confirm', 'e1'));
    same([recent, stripped], [['edit Dentist 2'], 1], 'recent events, moved pings');
    warned(['voice-edit-card', 'voice-edit-card-plain']);
  });
  await check('3: the deleted card refused: the recent events are kept up, and the plain line is shown', async () => {
    store.set(REDIS_KEYS.pendingDelete('d1'), { event: calendarEvent, calendarId: 'native:home1', user: NOA, transcription: 'x' });
    fail.bot = (method, params) => (method === 'editMessageText' && String(params.text).includes('<s>') ? REFUSED() : undefined);
    await calm(() => callbacks.handleDeleteCallback(555, 5, 'q', 'confirm', 'd1'));
    same([writes, recent], [['delete'], ['forget', `delete ${TITLE}`]], 'write, recent events');
    same(lastText(), t.voice.deleted, 'card');
    warned(['voice-delete-card']);
  });
  await check('3: no edit gets through after the delete: nothing is thrown', async () => {
    store.set(REDIS_KEYS.pendingDelete('d1'), { event: calendarEvent, calendarId: 'native:home1', user: NOA, transcription: 'x' });
    fail.bot = method => (method === 'editMessageText' && writes.length > 0 ? tgNoAnswer('editMessageText') : undefined);
    await calm(() => callbacks.handleDeleteCallback(555, 5, 'q', 'confirm', 'd1'));
    same(recent, ['forget', `delete ${TITLE}`], 'recent events');
    warned(['voice-delete-card', 'voice-delete-card-plain']);
  });

  // ---- 4 ----

  const undoToken = () => store.set(REDIS_KEYS.undoToken('u1'), JSON.stringify({ userId: 7, provider: 'native', calendarId: 'native:home1', eventId: 'native:ev1' }));
  await check('4: the "removed" edit fails: nothing is thrown', async () => {
    undoToken();
    fail.bot = method => (method === 'editMessageText' ? tgNoAnswer('editMessageText') : undefined);
    await calm(() => callbacks.handleVoiceUndoCallback(555, 5, 'q', 'u1', 555));
    same([writes, recent, texts().length], [['delete'], ['forget'], 1], 'write, recent events, edits');
    warned(['voice-undo-card']);
  });
  await check('4: Redis cannot keep that it was undone: the event is removed, forgotten, and said so', async () => {
    undoToken();
    fail.redis = op => op === 'set';
    await calm(() => callbacks.handleVoiceUndoCallback(555, 5, 'q', 'u1', 555));
    same([recent, lastText()], [['forget'], t.voice.undone], 'recent events, card');
    warned(['voice-undo-token']);
  });
  await check('4: a second tap after a "removed" edit that failed says "removed" again, never that the event was kept', async () => {
    undoToken();
    fail.bot = method => (method === 'editMessageText' ? tgNoAnswer('editMessageText') : undefined);
    await calm(() => callbacks.handleVoiceUndoCallback(555, 5, 'q', 'u1', 555));
    assert(store.has(REDIS_KEYS.undoToken('u1')) && (ttl.get(REDIS_KEYS.undoToken('u1')) ?? 0) >= 24 * 60 * 60, `the card still offers Undo, and the token lasts ${ttl.get(REDIS_KEYS.undoToken('u1'))} s`);
    fail = { remove: { success: false, error: 'NOT_FOUND' } };
    await calm(() => callbacks.handleVoiceUndoCallback(555, 5, 'q', 'u1', 555));
    same(texts(), [t.voice.undone, t.voice.undone], 'cards');
  });
  await check('4: a second tap (or the same tap delivered again) after a finished undo says "removed" again, never that the event was kept', async () => {
    undoToken();
    await calm(() => callbacks.handleVoiceUndoCallback(555, 5, 'q', 'u1', 555));
    fail = { remove: { success: false, error: 'NOT_FOUND' } };
    await calm(() => callbacks.handleVoiceUndoCallback(555, 5, 'q', 'u1', 555));
    same(texts(), [t.voice.undone, t.voice.undone], 'cards');
    warned([]);
  });
  await check('4: another account\'s tap removes nothing and leaves the token', async () => {
    undoToken();
    same(await handleUndoCallback({ ...NOA, id: 8 }, 'u1'), { ok: false, reason: 'failed' }, 'outcome');
    assert(writes.length === 0 && store.has(REDIS_KEYS.undoToken('u1')), show(writes));
  });
  await check('4: a take-back the calendar refused is still a failure', async () => {
    undoToken();
    fail.remove = { success: false, error: 'UNKNOWN_ERROR' };
    same(await handleUndoCallback(NOA, 'u1'), { ok: false, reason: 'failed' }, 'outcome');
    assert(store.has(REDIS_KEYS.undoToken('u1')), 'the token is gone');
  });

  // ---- 5 and 6 ----

  const batch = (...titles: string[]) => setPendingBatch('b1', { intents: titles.map(title => ({ intent: 'create', confidence: 'high', event: event({ title }) })) as never, user: NOA, transcription: 'x' });
  const allCreated = t.voice.bulkAllCreated.replace('{count}', '2');
  await check('5: the summary\'s edit refused: a new message says how many were created, and never "something went wrong"', async () => {
    await batch('One', 'Two');
    fail.bot = method => (method === 'editMessageText' ? REFUSED() : undefined);
    await calm(() => callbacks.handleBulkCallback(555, 5, 'q', 'confirm', 'b1'));
    same([writes, texts(), texts('sendMessage')], [['create One', 'create Two'], [allCreated], [allCreated]], 'writes, edits, messages');
    warned(['voice-bulk-summary']);
  });
  await check('5: neither the edit nor the message gets through: nothing is thrown', async () => {
    await batch('One', 'Two');
    fail.bot = method => (method === 'answerCallbackQuery' ? undefined : tgNoAnswer(method));
    await calm(() => callbacks.handleBulkCallback(555, 5, 'q', 'confirm', 'b1'));
    same([texts().length, texts('sendMessage').length], [1, 1], 'tries');
    warned(['voice-bulk-summary', 'voice-bulk-summary']);
  });
  await check('5: an expired batch still says expired', async () => {
    await callbacks.handleBulkCallback(555, 5, 'q', 'confirm', 'gone');
    same(texts(), [t.voice.expiredMessage], 'card');
  });
  await check('6: one item that throws is that item\'s failure, and the ones after it are created', async () => {
    await batch('One', 'Two <b>', 'Three');
    fail.place = title => title === 'Two <b>';
    const result = await calm(() => handleBulkConfirmAll('b1'));
    same(writes, ['create One', 'create Three'], 'writes');
    same([result.successCount, result.failureCount, result.failureMessages], [2, 1, [`#2: Two &lt;b&gt; — ${t.voice.unknownError}`]], 'counts');
    same(captured.map(c => [c.context, c.severity, c.extra]), [['voice-bulk-item', 'error', { user_id: 7, item: 2 }]], 'reports');
  });

  // ---- 7 ----

  // Two taps delivered at once: Telegram runs the updates of one chat in parallel, and both read the card before either
  // removes it. One takes it; the other finds it expired (takePendingEvent and its siblings).
  const twoTitles = () => [{ intent: 'create', confidence: 'high', event: event() }, { intent: 'create', confidence: 'high', event: event({ title: 'Lunch' }) }];
  await check('two taps at once on "Confirm all": every event is created once', async () => {
    await setPendingBatch('b2', { intents: twoTitles() as never, user: NOA, transcription: 'x' });
    await calm(() => Promise.all([1, 2].map(() => callbacks.handleBulkCallback(555, 5, 'q', 'confirm', 'b2'))));
    same(writes, [`create ${TITLE}`, 'create Lunch'], 'writes');
    same(texts().filter(x => x === t.voice.expiredMessage).length, 1, 'taps told it expired');
  });
  await check('"Confirm all" and "Edit #1" at once, in either order: the list is created or the one card is shown, never both', async () => {
    const confirm = () => callbacks.handleBulkCallback(555, 5, 'q', 'confirm', 'b3');
    const one = () => callbacks.handleBulkEditCallback(555, 5, 'q', 0, 'b3');
    for (const taps of [[confirm, one], [one, confirm]]) {
      reset();
      await setPendingBatch('b3', { intents: twoTitles() as never, user: NOA, transcription: 'x' });
      await calm(() => Promise.all(taps.map(tap => tap())));
      const cards = calls.filter(c => c.method === 'sendMessage' && String(c.params.text).includes(SAFE_TITLE)).length;
      assert((writes.length === 2 && cards === 0) || (writes.length === 0 && cards === 1), `${writes.length} writes and ${cards} cards`);
    }
  });
  await check('two taps at once on an edit or a delete card: one write, and the other tap is told it expired', async () => {
    pendingEdit();
    await calm(() => Promise.all([1, 2].map(() => callbacks.handleEditCallback(555, 5, 'q', 'confirm', 'e1'))));
    same([writes, texts().filter(x => x === t.voice.expiredMessage).length], [['update'], 1], 'edit');
    reset();
    pendingDelete();
    await calm(() => Promise.all([1, 2].map(() => callbacks.handleDeleteCallback(555, 5, 'q', 'confirm', 'd1'))));
    same([writes, texts().filter(x => x === t.voice.expiredMessage).length], [['delete'], 1], 'delete');
  });
  await check('Redis cannot remove a card: the tap still goes through', async () => {
    fail.redis = op => op === 'del';
    await setPendingBatch('b4', { intents: twoTitles() as never, user: NOA, transcription: 'x' });
    await calm(() => callbacks.handleBulkCallback(555, 5, 'q', 'confirm', 'b4'));
    pendingEdit();
    await calm(() => callbacks.handleEditCallback(555, 5, 'q', 'confirm', 'e1'));
    pendingDelete();
    await calm(() => callbacks.handleDeleteCallback(555, 5, 'q', 'confirm', 'd1'));
    same(writes, [`create ${TITLE}`, 'create Lunch', 'update', 'delete'], 'writes');
  });
  await check('7: the "Editing #N only" edit refused: the single card is sent all the same', async () => {
    await batch('One', 'Two');
    fail.bot = method => (method === 'editMessageText' ? REFUSED() : undefined);
    await calm(() => callbacks.handleBulkEditCallback(555, 5, 'q', 1, 'b1'));
    assert(texts('sendMessage').length === 1 && lastText('sendMessage').includes('Two'), `cards ${JSON.stringify(texts('sendMessage'))}`);
    warned(['voice-bulk-split']);
  });

  await check('7: a card taken out of a typed text\'s list stays "from text", so its Create says nothing aloud; one out of a voice note\'s list stays "from voice"', async () => {
    for (const modality of ['text', 'voice'] as const) {
      reset();
      const intents = [event({ title: 'One' }), event({ title: 'Two' })].map(ev => ({ intent: 'create', confidence: 'high', event: ev }));
      await showBulkConfirmation(555, intents as never, NOA, 'x', t, service as never, 'Asia/Jerusalem', modality);
      const batchId = [...store.keys()].map(k => k.match(/bulk:.*/)?.[0]).find(Boolean)!;
      await calm(() => callbacks.handleBulkEditCallback(555, 5, 'q', 1, batchId));
      const button = (calls.at(-1)!.params.reply_markup.inline_keyboard as { callback_data: string }[][])[0][0].callback_data;
      await calm(() => callbacks.handleEventCallback(555, 6, 'q', 'create', button.slice('event_create:'.length)));
      await new Promise(resolve => setImmediate(resolve));
      same([writes, spoken], [['create Two'], modality === 'voice' ? ['spoken line'] : []], modality);
    }
  });

  // ---- A typed text as long as Telegram lets it be ----

  await check('a text of 4096 characters: the new, edit and delete cards cut its quote to 2000, never inside an emoji, and fit in a message', async () => {
    const { showEventConfirmation, showEditConfirmation, showDeleteConfirmation } = await import('../src/services/voice/confirmations');
    const long = `Lunch on Sunday ${'😀'.repeat(2040)}`;
    const cards: Record<string, (text: string) => Promise<void>> = {
      create: text => showEventConfirmation(555, undefined, event(), text, NOA, undefined, 'text'),
      edit: text => showEditConfirmation(555, undefined, calendarEvent as never, 'native:home1', { title: 'Dentist 2' }, text, NOA),
      delete: text => showDeleteConfirmation(555, undefined, calendarEvent as never, 'native:home1', text, NOA),
    };
    same(long.length, 4096, 'the text');
    for (const [name, showCard] of Object.entries(cards)) {
      reset();
      await showCard(long);
      const card = lastText('sendMessage');
      const quote = card.match(/"([^"]*)"<\/i>$/)?.[1] ?? '';
      assert(card.length <= 4096, `${name}: the card is ${card.length} characters`);
      assert(quote.length <= 2000 && quote.length > 1900 && quote.endsWith('…') && !/[\uD800-\uDBFF]…$/.test(quote) && long.startsWith(quote.slice(0, -1)), `${name}: a quote of ${quote.length}, ends ${show(quote.slice(-3))}`);
      reset();
      await showCard('x'.repeat(2000));
      assert(lastText('sendMessage').includes(`"${'x'.repeat(2000)}"`), `${name}: a quote of 2000 was cut`);
    }
  });

  // ---- Two cards at once ----

  await check('cards made in the same millisecond have their own ids (new, edit and delete), so a tap acts on the card it is on', async () => {
    const { showEventConfirmation, showEditConfirmation, showDeleteConfirmation } = await import('../src/services/voice/confirmations');
    const realDateNow = Date.now;
    const stopped = Date.now();
    Date.now = () => stopped;
    try {
      for (const showCard of [
        () => showEventConfirmation(555, undefined, event(), 'x', NOA, undefined, 'text'),
        () => showEditConfirmation(555, undefined, calendarEvent as never, 'native:home1', { title: 'Dentist 2' }, 'x', NOA),
        () => showDeleteConfirmation(555, undefined, calendarEvent as never, 'native:home1', 'x', NOA),
      ]) {
        reset();
        await Promise.all([showCard(), showCard(), showCard()]);
        const taps = calls.filter(c => c.method === 'sendMessage').map(c => show(c.params.reply_markup).match(/(?:event_create|edit_confirm|delete_confirm):[^"]+/)?.[0]);
        assert(taps.length === 3 && taps.every(Boolean) && new Set(taps).size === 3, `the cards' buttons: ${show(taps)}`);
      }
    } finally {
      Date.now = realDateNow;
    }
  });

  // ---- A spinner that can't be answered ----

  await check('a late tap on "Confirm all": the events are created and counted', async () => {
    await batch('One', 'Two');
    fail.bot = tooOld;
    await calm(() => callbacks.handleBulkCallback(555, 5, 'q', 'confirm', 'b1'));
    same([writes, texts()], [['create One', 'create Two'], [allCreated]], 'writes, card');
    warned(['voice-bulk-progress'], 555);
  });
  await check('a late tap on Undo: the event is removed, and said so', async () => {
    undoToken();
    fail.bot = tooOld;
    await calm(() => callbacks.handleVoiceUndoCallback(555, 5, 'q', 'u1', 555));
    same([writes, texts()], [['delete'], [t.voice.undone]], 'write, card');
    warned(['voice-undo-progress'], 555);
  });
  await check('a late tap on "Edit #N": the single card is sent', async () => {
    await batch('One', 'Two');
    fail.bot = tooOld;
    await calm(() => callbacks.handleBulkEditCallback(555, 5, 'q', 1, 'b1'));
    assert(texts('sendMessage').length === 1 && lastText('sendMessage').includes('Two'), show(texts('sendMessage')));
    warned(['voice-bulk-edit-progress'], 555);
  });
  await check('a late tap on a quick fix: the question is asked, and its answer awaited', async () => {
    store.set(REDIS_KEYS.pendingEvent('p1'), { event: event(), user: NOA, transcription: 'x' });
    fail.bot = tooOld;
    await calm(() => callbacks.handleQuickFixCallback(555, 5, 'q', 'time', 'p1'));
    same(texts('sendMessage'), [t.voice.askTime], 'question');
    assert(store.has(REDIS_KEYS.quickCorrection(555)), 'its answer is not awaited');
    warned(['voice-quick-fix-progress']);
  });
  await check('a late Cancel: the card says so', async () => {
    const cancels: [() => void, () => Promise<void>, string][] = [
      [() => store.set(REDIS_KEYS.pendingEvent('p1'), { event: event(), user: NOA, transcription: 'x' }), () => callbacks.handleEventCallback(555, 5, 'q', 'cancel', 'p1'), t.voice.cancelledMessage],
      [pendingEdit, () => callbacks.handleEditCallback(555, 5, 'q', 'cancel', 'e1'), t.voice.cancelledMessage],
      [pendingDelete, () => callbacks.handleDeleteCallback(555, 5, 'q', 'cancel', 'd1'), t.voice.keptMessage],
    ];
    for (const [pend, tap, said] of cancels) {
      reset();
      pend();
      fail.bot = tooOld;
      await calm(tap);
      same([writes, texts()], [[], [said]], 'writes, card');
      warned(['voice-cancel-progress']);
    }
  });
  await check('a late tap on a card that expired: the card says so', async () => {
    const taps = [
      () => callbacks.handleEventCallback(555, 5, 'q', 'create', 'gone'),
      () => callbacks.handleEventChoiceCallback(555, 5, 'q', 0, 'gone'),
      () => callbacks.handleEditCallback(555, 5, 'q', 'confirm', 'gone'),
      () => callbacks.handleDeleteCallback(555, 5, 'q', 'confirm', 'gone'),
      () => callbacks.handleQuickFixCallback(555, 5, 'q', 'time', 'gone'),
    ];
    for (const tap of taps) {
      reset();
      fail.bot = tooOld;
      await calm(tap);
      same([writes, texts()], [[], [t.voice.expiredMessage]], 'writes, card');
      warned(['voice-expired-progress'], 555);
    }
  });

  // ---- Several cards for one message ----

  // A reminder whose opinion is still to be chosen is a card of its own after the list
  const choices = ['SOF_SHMA_GRA', 'SOF_SHMA_MGA'].map(zman => ({ spec: { zman, offsetMin: -10 }, day: '2026-10-21' }));
  const choosing = (title: string) => event({ title, kind: 'reminder', forPerson: 'self', endTime: START, zmanChoices: choices });
  const showAll = (...events: ParsedEvent[]) => showBulkConfirmation(555, events.map(ev => ({ intent: 'create', confidence: 'high', event: ev })) as never, NOA, 'x', t, service as never, 'Asia/Jerusalem');
  const failing = (...titles: string[]) => (method: string, params: Row) =>
    (method === 'sendMessage' && titles.some(title => String(params.text).includes(title)) && params.reply_markup ? REFUSED() : undefined);
  const notShown = (...titles: string[]) => titles.map(title => `${title} — ${t.voice.unknownError}`).join('\n');
  await check('a card after the list fails: the next one is shown, and one message names the ones that were not', async () => {
    fail.bot = failing('Shema', 'Candles');
    const id = await calm(() => showAll(event({ title: 'One' }), event({ title: 'Two' }), choosing('Shema <b>'), choosing('Havdalah'), choosing('Candles')));
    assert(id?.startsWith('bulk:'), `returned ${id}`);
    const sent = texts('sendMessage');
    assert(sent.length === 5 && sent[0].includes('One') && sent[2].includes('Havdalah'), show(sent));
    same(sent[4], notShown('Shema &lt;b&gt;', 'Candles'), 'the message');
    warned(['voice-bulk-card', 'voice-bulk-card']);
  });
  await check('with no list, a card after the first fails: the same', async () => {
    fail.bot = failing('Shema');
    same(await calm(() => showAll(event({ title: 'One' }), choosing('Shema'), choosing('Havdalah'))), null, 'returned');
    const sent = texts('sendMessage');
    assert(sent.length === 4 && sent[2].includes('Havdalah'), show(sent));
    same(sent[3], notShown('Shema'), 'the message');
    warned(['voice-bulk-card']);
  });
  await check('a card whose answer was lost may be on the screen: it is reported, and not named as missing', async () => {
    fail.bot = (method, params) => (method === 'sendMessage' && String(params.text).includes('Shema') ? tgNoAnswer('sendMessage') : undefined);
    await calm(() => showAll(event({ title: 'One' }), event({ title: 'Two' }), choosing('Shema'), choosing('Havdalah')));
    const sent = texts('sendMessage');
    assert(sent.length === 3 && sent[2].includes('Havdalah'), show(sent));
    warned(['voice-bulk-card']);
  });
  await check('the message about the cards that failed fails too: only reported', async () => {
    fail.bot = (method, params) => (method === 'sendMessage' && !String(params.text).includes('One') ? REFUSED() : undefined);
    await calm(() => showAll(event({ title: 'One' }), choosing('Shema')));
    same(texts('sendMessage').length, 3, 'sends');
    warned(['voice-bulk-card', 'voice-bulk-card-note']);
  });
  await check('every card shown: no more is said', async () => {
    await calm(() => showAll(event({ title: 'One' }), event({ title: 'Two' }), choosing('Shema')));
    same(texts('sendMessage').length, 2, 'sends');
    warned([]);
  });
  await check('nothing shown yet: the failure stays the caller\'s, and nothing more is sent', async () => {
    for (const events of [[event({ title: 'One' }), event({ title: 'Two' }), choosing('Shema')], [event({ title: 'One' }), choosing('Shema')]]) {
      reset();
      fail.bot = failing('One');
      const threw = await showAll(...events).then(() => false, () => true);
      assert(threw, 'it was swallowed');
      same(texts('sendMessage').length, 1, 'sends');
      warned([]);
    }
  });

  // ---- 8 and 9 ----

  const auto = (ev = event()) => calm(() => autoCreateEvent(NOA, ev, t, service as never, 555));
  const buttons = () => calls.filter(c => c.method === 'sendMessage').map(c => !!c.params.reply_markup);
  await check('8: no undo token: the created line goes out without the button', async () => {
    fail.redis = (op, key) => op === 'set' && key.includes('undo');
    assert(await auto(), 'it asked for a card although the event exists');
    same([writes, recent, buttons()], [[`create ${TITLE}`], [`create ${TITLE}`], [false]], 'writes, recent events, buttons');
    assert(lastText('sendMessage').includes('10:00'), lastText('sendMessage'));
    warned(['voice-auto-create-undo']);
  });
  await check('8: no zone: the plain created line goes out, with its Undo', async () => {
    fail.zone = true;
    assert(await auto(), 'it asked for a card although the event exists');
    same([texts('sendMessage'), buttons()], [[`${t.voice.created}\n\n📅 <b>${SAFE_TITLE}</b>`], [true]], 'message, buttons');
    warned(['voice-auto-create-words']);
  });
  await check('9: a refused message, or a connection that never opened: the event is taken back and the card asks', async () => {
    for (const error of [tgRefused(403, 'Forbidden: bot was blocked by the user'), tgFetchFailed(nodeFailure('connect', 'ECONNREFUSED'))]) {
      reset();
      fail.bot = () => error;
      assert(!(await auto(reminder())), 'it counted as shown');
      same([writes, activity], [[`create ${TITLE}`, 'delete'], []], 'writes, activity');
    }
  });
  await check('9: a message with no answer may have been seen: the event stays and counts as shown', async () => {
    for (const error of [tgFetchFailed(nodeFailure('read', 'ECONNRESET')), tgNoAnswer(), tgUnreadable(), new Error('our own')]) {
      reset();
      fail.bot = () => error;
      assert(await auto(reminder()), 'it asked for a card although the event may have been shown');
      same([writes, activity], [[`create ${TITLE}`], ['native_reminder_created']], 'writes, activity');
      same(texts('sendMessage').length, 1, 'sends');
      warned(['voice-auto-create-message']);
    }
  });
  await check('9: a take-back that failed never leads to a second card: the event stays, and the plain line is tried once', async () => {
    for (const remove of [{ success: false, error: 'UNKNOWN_ERROR' }, new Error('no database (smoke)')]) {
      reset();
      fail.bot = (_m, _p, nth) => (nth === 1 ? tgRefused(400, 'Bad Request') : undefined);
      fail.remove = remove;
      assert(await auto(), 'it asked for a card although the event exists');
      same([writes, texts('sendMessage')[1], buttons()], [[`create ${TITLE}`, 'delete'], `${t.voice.created}\n\n📅 <b>${SAFE_TITLE}</b>`, [true, false]], 'writes, plain line, buttons');
      warned(['voice-auto-create-message', 'voice-auto-create-rollback']);
    }
    reset();
    fail.bot = () => tgRefused(403, 'Forbidden');
    fail.remove = new Error('no database (smoke)');
    assert(await auto(), 'it asked for a card although the event exists');
    same(texts('sendMessage').length, 2, 'sends');
    warned(['voice-auto-create-message', 'voice-auto-create-rollback', 'voice-auto-create-plain']);
  });
  await check('9: an event already gone is a take-back that worked', async () => {
    fail.bot = () => tgRefused(403, 'Forbidden');
    fail.remove = { success: false, error: 'NOT_FOUND' };
    assert(!(await auto()), 'it counted as shown');
    same(texts('sendMessage').length, 1, 'sends');
  });

  Object.assign(console, real);
  for (const { name, reason } of results) if (reason !== undefined) console.log(`FAIL ${name} => ${reason}`);
  const failed = results.filter(r => r.reason !== undefined).length;
  console.log(failed ? `${failed} of ${results.length} checks failed` : `All ${results.length} late step (cards) checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(err => {
  process.stderr.write(`smoke crashed: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
