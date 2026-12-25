// Smoke test for Fill from text (docs/superpowers/specs/2026-12-09-fill-from-text-design.md):
//   - what the readers found, in the editor's wall form (src/services/fill/drafts.ts): drafts, repeats, an edit's change;
//   - the editor's side (src/lib/calendar-view/fill-model.ts): a draft as a form, a change applied as taps, "Add all"'s
//     readiness, and the zman the person must pick (checkForm's errZman);
//   - the reader (src/services/fill/read.ts) over faked models and calendars: several, one, a change, a delete, nothing,
//     photos and PDFs with the text as their caption, and the shared event finder (src/services/voice/intent-target.ts);
//   - the routes: POST /api/calendar/fill (the plan gate, the limits, no text in the logs) and POST
//     /api/calendar/items/batch ("Add all": every item checked before any is written, one partner-note batch).
//
// Faked at the boundaries: auth, the plan check, the calendars, the models, the event finder's reads, the store's
// create, the partner-note batch, error capture and analytics. No network, no database. Run with the fake env:
//   TZ=UTC npx tsx scripts/smoke-fill-from-text.ts
//   TZ=Asia/Jerusalem npx tsx scripts/smoke-fill-from-text.ts

import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const ROOT = path.resolve(__dirname, '..');
const nodeRequire = createRequire(__filename);
const TZ = 'Asia/Jerusalem';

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
const show = (value: unknown) => JSON.stringify(value);
function assertSame(got: unknown, want: unknown, label: string) {
  assert(show(got) === show(want), `${label}\n     got  ${show(got)}\n     want ${show(want)}`);
}

// ---- Boundaries: stubs served to require and import() ----

const Module = nodeRequire('module');
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request: string, ...rest: unknown[]) {
  if (request === '@hebcal/core') return path.resolve(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, ...rest);
};
const stubs: Record<string, Row> = {};
(globalThis as Row).__smokeStubs = stubs;
if (typeof Module.registerHooks !== 'function') throw new Error('This smoke needs Node 22.15+ (module.registerHooks)');
Module.registerHooks({
  load(url: string, context: unknown, nextLoad: (u: string, c: unknown) => unknown) {
    const file = url.startsWith('file:') ? fileURLToPath(url.split('?')[0]) : '';
    if (!(file in stubs)) return nextLoad(url, context);
    const names = Object.keys(stubs[file]).filter((n) => n !== 'default' && /^[A-Za-z_$][\w$]*$/.test(n));
    const source = [
      `const s = globalThis.__smokeStubs[${JSON.stringify(file)}];`,
      ...names.map((n) => `export const ${n} = (...a) => s[${JSON.stringify(n)}](...a);`),
      'export default s;',
    ].join('\n');
    return { format: 'module', source, shortCircuit: true };
  },
});
function stub(rel: string, exports: Row) {
  const filename = path.join(ROOT, rel);
  stubs[filename] = exports;
  const mod = new Module(filename);
  Object.assign(mod, { filename, loaded: true, exports });
  Module._cache[filename] = mod;
}
const noop = () => undefined;
const quietProxy = (): Row => new Proxy({} as Row, { get: (_t, p) => (p === '__esModule' || p === 'then' ? undefined : noop) });

// ---- The fakes' state ----

const USER: Row = { id: 7, telegramId: null, language: 'en', reminderTime: '09:00', pairingId: null, name: 'Tal' };
let planAllows = true;
let usableCalendar = true;
let authOk = true;
let textAnswer: Row = {};
let mediaAnswer: Row | Error = {};
const textCalls: Row[] = [];
const mediaCalls: { parts: number; types: string[]; caption: string | undefined }[] = [];
let reminderFailures: Row[] = [];
let lastCreated: Row | undefined;
let lastCreatedAsked = 0;
let matchAnswer: Row = { error: 'no_match' };
const captured: { ctx: string; message: string }[] = [];
const consoleLines: string[] = [];
const created: { cmd: Row; inBatch: boolean }[] = [];
let inBatch = false;
let batches = 0;

class MediaRejectedError extends Error {
  constructor(cause: Error) {
    super(`Gemini could not read the file: ${cause.message}`);
    this.name = 'MediaRejectedError';
  }
}

function installStubs() {
  stub('src/utils/prisma.ts', { prisma: quietProxy(), withRetry: (fn: () => unknown) => fn() });
  stub('src/utils/redis.ts', { redis: quietProxy() });
  stub('src/lib/error-capture.ts', {
    captureError: (e: unknown, ctx: string) => captured.push({ ctx, message: e instanceof Error ? e.message : String(e) }),
    captureWarning: noop,
    captureInfo: noop,
  });
  stub('src/services/analytics-service.ts', quietProxy());
  stub('src/lib/rate-limit.ts', { fillRateLimiter: {}, calendarWriteRateLimiter: {}, calendarRateLimiter: {} });
  stub('src/lib/api-auth.ts', {
    verifyUserAuth: async () => {
      if (authOk) return { success: true, user: USER };
      const { NextResponse } = nodeRequire('next/server');
      return { success: false, response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
    },
  });
  stub('src/services/subscription-service.ts', { checkFeatureAccess: async () => ({ allowed: planAllows }) });
  stub('src/services/calendar-provider/index.ts', {
    getCalendarAssignmentsForUser: async () => [{ calendarId: 'native:main1', name: 'Family', labels: [] }],
    hasUsableCalendar: async () => usableCalendar,
    fetchEventsInRange: async () => ({ events: [], failed: [] }),
  });
  stub('src/lib/timezone.ts', { resolveUserTimezone: async () => TZ });
  stub('src/services/forward-event/gemini-text.ts', {
    processTextWithGemini: async (text: string, language: string, calendars: Row[], timezone: string, reminders: unknown, source: unknown) => {
      textCalls.push({ text, language, timezone, reminders: reminders !== undefined, source });
      return textAnswer;
    },
  });
  stub('src/services/image-event/gemini-image.ts', {
    MediaRejectedError,
    processMediaWithGemini: async (media: Row[], caption: string | undefined) => {
      mediaCalls.push({ parts: media.length, types: media.map((m) => m.mimeType), caption });
      if (mediaAnswer instanceof Error) throw mediaAnswer;
      return mediaAnswer;
    },
  });
  stub('src/services/image-event/handler.ts', { dedupeIntents: (intents: Row[]) => intents });
  stub('src/services/native-reminders/support.ts', { getReminderSupport: async () => ({ supported: true }) });
  stub('src/services/native-reminders/resolve.ts', {
    reminderPromptContext: async (_u: unknown, options: Row) => ({ withPartner: options.withPartner }),
    resolveReminderIntents: async (_u: unknown, intents: Row[], _tz: string, options: Row) => {
      assert(options.selfOnly === true, 'reminders in pasted text are the reader’s own (selfOnly)');
      return { intents, failures: reminderFailures };
    },
    primaryIntent: (resolved: Row) => resolved.intents.find((i: Row) => !(i.intent === 'create' && !i.event && i.error)) ?? resolved.intents[0],
  });
  // The event finder's reads: the real intent-target over these.
  const resolution = nodeRequire(path.join(ROOT, 'src/services/voice/event-resolution.ts'));
  stub('src/services/voice/event-resolution.ts', {
    ...resolution,
    getLastCreatedEvent: async () => {
      lastCreatedAsked++;
      return lastCreated;
    },
    findMatchingEvent: async () => matchAnswer,
  });
  stub('src/services/calendar-write/write.ts', {
    createItem: async (_user: unknown, cmd: Row) => {
      created.push({ cmd, inBatch });
      return cmd.title === 'Refused' ? { status: 'invalid', field: 'calendarId' } : { status: 'ok', key: `famcal|c${created.length}` };
    },
    scrubbed: (err: unknown) => new Error(err instanceof Error ? err.name : 'err'),
  });
  stub('src/services/partner-notes/batch.ts', {
    withPartnerNoteBatch: async (fn: () => Promise<unknown>) => {
      batches++;
      inBatch = true;
      try {
        return await fn();
      } finally {
        inBatch = false;
      }
    },
  });
}

// ---- Times ----

/** An instant from a wall time in Jerusalem in December (UTC+2). */
const jlm = (wall: string) => new Date(`${wall}:00+02:00`);

async function main() {
  installStubs();
  // The code logs; keep the output to the results, and keep what it writes.
  const quiet = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const level of ['log', 'warn', 'error', 'info'] as const) {
    (console as Row)[level] = (...args: unknown[]) => consoleLines.push(args.map(String).join(' '));
  }
  const { NextRequest } = nodeRequire('next/server');
  const drafts = nodeRequire(path.join(ROOT, 'src/services/fill/drafts.ts'));
  const model = nodeRequire(path.join(ROOT, 'src/lib/calendar-view/fill-model.ts'));
  const editor = nodeRequire(path.join(ROOT, 'src/lib/calendar-view/editor-model.ts'));
  const { convertEditRequestToUpdates } = nodeRequire(path.join(ROOT, 'src/services/voice/event-resolution.ts'));
  const { readFill } = nodeRequire(path.join(ROOT, 'src/services/fill/read.ts'));
  const { findIntentTarget } = nodeRequire(path.join(ROOT, 'src/services/voice/intent-target.ts'));

  // ---- Drafts ----

  await check('#1 repeats: weekly days kept (unknown dropped), monthly weekday and last by the start, Hebrew yearly, ends and limits', () => {
    const r = drafts.repeatSpecOf;
    assertSame(r(undefined, '2026-12-15'), null, 'no repeat');
    assertSame(r({ frequency: 'weekly', daysOfWeek: ['TU', 'XX', 'TH'], interval: 2 }, '2026-12-15'), { freq: 'weekly', interval: 2, byDay: ['TU', 'TH'] }, 'weekly');
    assertSame(r({ frequency: 'monthly', daysOfWeek: ['2TU'] }, '2026-12-08'), { freq: 'monthly', interval: 1, monthly: 'weekday' }, 'second Tuesday');
    assertSame(r({ frequency: 'monthly', daysOfWeek: ['-1TU'] }, '2026-12-29'), { freq: 'monthly', interval: 1, monthly: 'last' }, 'last Tuesday');
    assertSame(r({ frequency: 'monthly', daysOfWeek: ['3TU'] }, '2026-12-08'), { freq: 'monthly', interval: 1, monthly: 'day' }, 'an ordinal the start is not: its day');
    assertSame(r({ frequency: 'yearly', calendar: 'hebrew' }, '2026-12-08'), { freq: 'hebrew', interval: 1 }, 'Hebrew yearly');
    assertSame(r({ frequency: 'daily', until: '2027-01-10', count: 3 }, '2026-12-08'), { freq: 'daily', interval: 1, until: '2027-01-10' }, 'until wins');
    assertSame(r({ frequency: 'daily', count: 5000, interval: 0 }, '2026-12-08'), { freq: 'daily', interval: 1, count: 999 }, 'limits');
    assertSame(r({ frequency: 'daily', until: 'soon' }, '2026-12-08'), { freq: 'daily', interval: 1 }, 'a bad end dropped');
  });

  await check('#2 a new event: timed walls on the clock, an all-day one to its last day, a backwards end an hour, the model’s calendar', () => {
    const timed = drafts.draftOf({ title: ' Parents’ evening ', startTime: jlm('2026-12-17T16:30'), endTime: jlm('2026-12-17T17:30'), allDay: false, confidence: 'high', location: ' Room 4 ', description: 'Bring the form', calendarId: 'native:kids' }, TZ);
    assertSame(timed, { kind: 'event', title: 'Parents’ evening', location: 'Room 4', notes: 'Bring the form', allDay: false, start: '2026-12-17T16:30', end: '2026-12-17T17:30', repeat: null, calendarId: 'native:kids' }, 'timed');
    const allDay = drafts.draftOf({ title: 'Trip', startTime: jlm('2026-12-17T00:00'), endTime: jlm('2026-12-18T23:59'), allDay: true, confidence: 'high', recurrence: { frequency: 'yearly' } }, TZ);
    assertSame([allDay.start, allDay.end, allDay.allDay, allDay.repeat], ['2026-12-17', '2026-12-18', true, { freq: 'yearly', interval: 1 }], 'all day, 23:59 end');
    const exclusive = drafts.draftOf({ title: 'Trip', startTime: jlm('2026-12-17T00:00'), endTime: jlm('2026-12-19T00:00'), allDay: true, confidence: 'high' }, TZ);
    assertSame([exclusive.start, exclusive.end], ['2026-12-17', '2026-12-18'], 'an end at the next midnight is the day before');
    const backwards = drafts.draftOf({ title: 'Call', startTime: jlm('2026-12-17T16:30'), endTime: jlm('2026-12-17T16:30'), allDay: false, confidence: 'low' }, TZ);
    assertSame([backwards.end, backwards.calendarId], ['2026-12-17T17:30', null], 'an hour');
  });

  await check('#3 a reminder: one time, no place or calendar; by zman date-only with its rule; several opinions to choose, the first’s day', () => {
    const timed = drafts.draftOf({ title: 'Call mom', startTime: jlm('2026-12-17T20:00'), endTime: jlm('2026-12-17T20:00'), allDay: false, confidence: 'high', kind: 'reminder', location: 'x', calendarId: 'native:kids' }, TZ);
    assertSame(timed, { kind: 'reminder', title: 'Call mom', location: '', notes: '', allDay: false, start: '2026-12-17T20:00', end: '2026-12-17T20:00', repeat: null, calendarId: null }, 'timed reminder');
    const spec = { zman: 'SOF_SHMA_GRA', offsetMin: -10 };
    const byZman = drafts.draftOf({ title: 'Shema', startTime: jlm('2026-12-17T00:00'), endTime: jlm('2026-12-17T00:00'), allDay: true, confidence: 'high', kind: 'reminder', zmanSpec: spec }, TZ);
    assertSame([byZman.allDay, byZman.start, byZman.end, byZman.zmanSpec, byZman.zmanToChoose], [true, '2026-12-17', '2026-12-17', spec, undefined], 'by zman');
    const choose = drafts.draftOf({ title: 'Shema', startTime: jlm('2026-12-17T00:00'), endTime: jlm('2026-12-17T00:00'), allDay: true, confidence: 'high', kind: 'reminder', zmanChoices: [{ spec, day: '2026-12-18' }, { spec: { zman: 'SOF_SHMA_MGA', offsetMin: -10 }, day: '2026-12-17' }] }, TZ);
    assertSame([choose.start, choose.zmanToChoose, 'zmanSpec' in choose], ['2026-12-18', { offsetMin: -10, days: { SOF_SHMA_GRA: '2026-12-18', SOF_SHMA_MGA: '2026-12-17' } }, false], 'choose');
  });

  const timedTarget: Row = { summary: 'Dentist', start: '2026-12-17T14:30:00.000Z', end: '2026-12-17T15:30:00.000Z', calendarName: 'Family', calendarId: 'native:main1', eventId: 'ckdentist000000000000001' };
  await check('#4 an edit’s change: the bot’s own updates as wall fields — a move keeps the length, a title alone, a reminder has no end, all day by days', () => {
    const move = convertEditRequestToUpdates({ newStartDate: '2026-12-18', newStartTime: '18:00' }, timedTarget, TZ, '09:00');
    assertSame(drafts.editPatch(timedTarget, move, TZ), { allDay: false, start: '2026-12-18T18:00', end: '2026-12-18T19:00' }, 'move');
    assertSame(drafts.editPatch(timedTarget, { title: 'Dentist (Dr. Levi)' }, TZ), { title: 'Dentist (Dr. Levi)' }, 'title');
    const reminder = { ...timedTarget, eventType: 'reminder', end: timedTarget.start };
    const evening = convertEditRequestToUpdates({ newStartTime: '20:00' }, reminder, TZ, '09:00');
    assertSame(drafts.editPatch(reminder, evening, TZ), { allDay: false, start: '2026-12-17T20:00' }, 'reminder');
    const wholeDay = convertEditRequestToUpdates({ newAllDay: true, newStartDate: '2026-12-20' }, timedTarget, TZ, '09:00');
    assertSame(drafts.editPatch(timedTarget, wholeDay, TZ), { allDay: true, start: '2026-12-20', end: '2026-12-20' }, 'all day');
    const googleTrip = { summary: 'Trip', start: '2026-12-17', end: '2026-12-20', calendarName: 'Google', calendarId: 'family@group.calendar.google.com', eventId: 'trip1' };
    const later = convertEditRequestToUpdates({ newStartDate: '2026-12-24' }, googleTrip, TZ, '09:00');
    assertSame(drafts.editPatch(googleTrip, later, TZ), { allDay: true, start: '2026-12-24', end: '2026-12-26' }, 'a three-day Google trip moved keeps its days');
  });

  // ---- The editor's side ----

  const calendars = [
    { id: 'native:main1', name: 'Family', color: null, main: true, mine: true },
    { id: 'family@group.calendar.google.com', name: 'Google', color: null, main: false, mine: true },
  ];
  const base = editor.newItemForm({ today: '2026-12-09', pickedDay: '2026-12-09', nowMs: Date.parse('2026-12-09T08:00:00Z'), tz: TZ, kinds: { event: true, reminder: true }, calendars });

  await check('#5 a draft as the form: fields, a calendar the person can’t add to falls to the main, a Hebrew repeat on Google becomes yearly, all day hides 09:00', () => {
    const form = model.draftForm({ kind: 'event', title: 'Concert', location: 'Hall', notes: '', allDay: false, start: '2026-12-17T19:30', end: '2026-12-17T21:30', repeat: null, calendarId: 'native:someone-elses' }, base, calendars);
    assertSame([form.title, form.location, form.startDay, form.startTime, form.endDay, form.endTime, form.calendarId, form.repeat], ['Concert', 'Hall', '2026-12-17', '19:30', '2026-12-17', '21:30', 'native:main1', 'none'], 'timed');
    assert(model.readyToAdd(form), 'a complete event is ready for "Add all"');
    const hebrew = model.draftForm({ kind: 'event', title: 'Yahrzeit', location: '', notes: '', allDay: true, start: '2026-12-17', end: '2026-12-17', repeat: { freq: 'hebrew', interval: 1 }, calendarId: 'family@group.calendar.google.com' }, base, calendars);
    assertSame([hebrew.calendarId, hebrew.repeat.freq, hebrew.startTime, hebrew.endTime], ['family@group.calendar.google.com', 'yearly', '09:00', '10:00'], 'Hebrew on Google');
    const kept = model.draftForm({ kind: 'event', title: 'Yahrzeit', location: '', notes: '', allDay: true, start: '2026-12-17', end: '2026-12-17', repeat: { freq: 'hebrew', interval: 1 }, calendarId: 'native:main1' }, base, calendars);
    assertSame(kept.repeat.freq, 'hebrew', 'Hebrew on FamCal stays');
  });

  await check('#6 a zman to choose: by zman with none picked, Save’s check asks for it (errZman), "Add all" leaves it; a picked one is ready', () => {
    const days = { SOF_SHMA_GRA: '2026-12-17', SOF_SHMA_MGA: '2026-12-18' };
    const choose = model.draftForm({ kind: 'reminder', title: 'Shema', location: '', notes: '', allDay: true, start: '2026-12-18', end: '2026-12-18', repeat: null, calendarId: null, zmanToChoose: { offsetMin: -10, days } }, base, calendars);
    assertSame([choose.timeMode, choose.zmanPick, choose.zmanMinutes, choose.zmanBefore, editor.checkForm(choose).zman, model.readyToAdd(choose)], ['zman', '', 10, true, 'errZman', false], 'to choose, "10 minutes before" kept');
    const gra = editor.pickZman(choose, 'SOF_SHMA_GRA');
    assertSame([gra.zmanPick, gra.startDay, editor.createBody(gra).zmanSpec, editor.createBody(gra).start], ['SOF_SHMA_GRA', '2026-12-17', { zman: 'SOF_SHMA_GRA', offsetMin: -10 }, '2026-12-17'], 'GRA on its own day');
    const own = editor.pickZman({ ...choose, startDay: '2026-12-25' }, 'SOF_SHMA_GRA');
    assertSame(own.startDay, '2026-12-25', 'a day the person set stays');
    assertSame(editor.pickZman({ ...choose, zmanDays: undefined }, 'SOF_SHMA_GRA').startDay, '2026-12-18', 'no days: the pick only');
    const picked = model.draftForm({ kind: 'reminder', title: 'Shema', location: '', notes: '', allDay: true, start: '2026-12-18', end: '2026-12-18', repeat: null, calendarId: null, zmanSpec: { zman: 'SOF_SHMA_GRA', offsetMin: -10 } }, base, calendars);
    assertSame([picked.timeMode, picked.zmanPick, picked.zmanMinutes, picked.zmanBefore, model.readyToAdd(picked)], ['zman', 'SOF_SHMA_GRA', 10, true, true], 'picked');
    assertSame(editor.createBody(picked).zmanSpec, { zman: 'SOF_SHMA_GRA', offsetMin: -10 }, 'its rule is saved');
    const plain = model.draftForm({ kind: 'reminder', title: 'Call', location: '', notes: '', allDay: false, start: '2026-12-18T20:00', end: '2026-12-18T20:00', repeat: null, calendarId: null }, base, calendars);
    assertSame([plain.timeMode, editor.checkForm(plain).zman], ['time', undefined], 'a timed reminder needs no zman');
  });

  await check('#7 a change applied as taps: the start moves with the length, then the end; the title; all day; a time takes a reminder off by zman', () => {
    const initial = { ...base, title: 'Dentist', startDay: '2026-12-17', startTime: '16:30', endDay: '2026-12-17', endTime: '17:30' };
    const moved = model.patchedForm(initial, { allDay: false, start: '2026-12-18T18:00', end: '2026-12-18T19:15' });
    assertSame([moved.startDay, moved.startTime, moved.endDay, moved.endTime, moved.title], ['2026-12-18', '18:00', '2026-12-18', '19:15', 'Dentist'], 'moved');
    assertSame(model.patchedForm(initial, { title: 'Dentist (Dr. Levi)' }).title, 'Dentist (Dr. Levi)', 'title');
    const day = model.patchedForm(initial, { allDay: true, start: '2026-12-20', end: '2026-12-20' });
    assertSame([day.allDay, day.startDay, day.endDay], [true, '2026-12-20', '2026-12-20'], 'all day');
    const trip = { ...base, title: 'Trip', allDay: true, startDay: '2026-12-17', endDay: '2026-12-19' };
    const moved3 = model.patchedForm(trip, { allDay: true, start: '2026-12-24', end: '2026-12-26' });
    assertSame([moved3.startDay, moved3.endDay], ['2026-12-24', '2026-12-26'], 'an all-day trip moved');
    const timedAgain = model.patchedForm(trip, { allDay: false, start: '2026-12-17T10:00', end: '2026-12-17T11:00' });
    assertSame([timedAgain.allDay, timedAgain.startTime, timedAgain.endDay, timedAgain.endTime], [false, '10:00', '2026-12-17', '11:00'], 'made timed');
    const zmanReminder = { ...base, kind: 'reminder', allDay: true, timeMode: 'zman', zmanPick: 'SOF_SHMA_GRA', startDay: '2026-12-17' };
    const timed = model.patchedForm(zmanReminder, { allDay: false, start: '2026-12-17T20:00' });
    assertSame([timed.timeMode, timed.allDay, timed.startTime], ['time', false, '20:00'], 'off by zman');
  });

  // ---- The reader ----

  const intent = (event: Row): Row => ({ intent: 'create', confidence: 'high', event });
  const ev = (title: string, wall: string): Row => ({ title, startTime: jlm(wall), endTime: new Date(jlm(wall).getTime() + 3600_000), allDay: false, confidence: 'high' });

  await check('#8 text: several items, read as a forwarded message with the reader’s own reminders; unplaced reminders counted', async () => {
    textAnswer = { intentResult: intent(ev('A', '2026-12-17T10:00')), intentResults: [intent(ev('A', '2026-12-17T10:00')), intent(ev('B', '2026-12-18T10:00'))] };
    reminderFailures = [{ error: 'anchor_not_found', description: 'dentist' }];
    const answer = await readFill(USER, { text: 'Two things this week', files: [] });
    reminderFailures = [];
    assertSame([answer.kind, answer.items.map((i: Row) => i.title), answer.unplaced], ['create', ['A', 'B'], 1], 'several');
    const call = textCalls[textCalls.length - 1];
    assertSame([call.text, call.timezone, call.reminders, call.source], ['Two things this week', TZ, true, 'forwarded'], 'the forwarded reading');
  });

  await check('#9 text: one item, nothing found, and only an unplaced reminder', async () => {
    textAnswer = { intentResult: intent(ev('Lunch', '2026-12-17T13:00')), intentResults: [intent(ev('Lunch', '2026-12-17T13:00'))] };
    const one = await readFill(USER, { text: 'Lunch Thursday 13:00', files: [] });
    assertSame([one.kind, one.items.length, one.items[0].start], ['create', 1, '2026-12-17T13:00'], 'one');
    textAnswer = { intentResult: { intent: 'create', confidence: 'low', error: 'no event' }, intentResults: [{ intent: 'create', confidence: 'low', error: 'no event' }] };
    assertSame(await readFill(USER, { text: 'hello', files: [] }), { kind: 'none', reason: 'nothing' }, 'nothing');
    reminderFailures = [{ error: 'no event' }];
    assertSame(await readFill(USER, { text: 'remind me before the dentist', files: [] }), { kind: 'none', reason: 'unplaced', unplaced: 1 }, 'unplaced');
    reminderFailures = [];
  });

  await check('#10 a change: the finder’s event becomes the home’s key and the bot’s change as wall fields; a Google one its google key', async () => {
    textAnswer = { intentResult: { intent: 'edit', confidence: 'high', eventReference: { type: 'by_description', description: 'dentist' }, editRequest: { newStartTime: '18:00' } }, intentResults: [] };
    textAnswer.intentResults = [textAnswer.intentResult];
    matchAnswer = { event: timedTarget, calendarId: 'native:main1' };
    const answer = await readFill(USER, { text: 'move the dentist to 18:00', files: [] });
    assertSame(answer, { kind: 'edit', key: 'famcal|ckdentist000000000000001', patch: { allDay: false, start: '2026-12-17T18:00', end: '2026-12-17T19:00' } }, 'famcal edit');
    matchAnswer = { event: { ...timedTarget, calendarId: 'family@group.calendar.google.com', eventId: 'abc123_20261217T143000Z' }, calendarId: 'family@group.calendar.google.com' };
    const google = await readFill(USER, { text: 'move the dentist to 18:00', files: [] });
    assertSame(google.key, 'google|family@group.calendar.google.com|abc123_20261217T143000Z', 'google key');
  });

  await check('#11 a delete; and the finder’s refusals as the sheet’s lines (several, none in range, Google unreachable)', async () => {
    textAnswer = { intentResult: { intent: 'delete', confidence: 'high', eventReference: { type: 'by_description', description: 'dentist' } }, intentResults: [] };
    textAnswer.intentResults = [textAnswer.intentResult];
    matchAnswer = { event: timedTarget, calendarId: 'native:main1' };
    assertSame(await readFill(USER, { text: 'cancel the dentist', files: [] }), { kind: 'delete', key: 'famcal|ckdentist000000000000001' }, 'delete');
    for (const [error, reason] of [['multiple_matches', 'several'], ['no_events_found', 'noEvents'], ['google_unavailable', 'unavailableGoogle'], ['no_match', 'notFound']]) {
      matchAnswer = { error };
      assertSame(await readFill(USER, { text: 'cancel the dentist', files: [] }), { kind: 'none', reason }, error);
    }
  });

  await check('#12 "change it" (the last created): never asked for an account with no Telegram; asked by its Telegram id otherwise', async () => {
    const lastIntent = { intent: 'edit', confidence: 'high', eventReference: { type: 'last_created' } };
    const before = lastCreatedAsked;
    assertSame(await findIntentTarget({ ...USER, telegramId: null }, lastIntent, 'change it to 5', []), { error: 'no_last' }, 'no Telegram');
    assertSame(lastCreatedAsked, before, 'the shared Telegram-less key is never read');
    lastCreated = undefined;
    assertSame(await findIntentTarget({ ...USER, telegramId: 555 }, lastIntent, 'change it to 5', []), { error: 'no_last' }, 'nothing last');
    assertSame(lastCreatedAsked, before + 1, 'asked once');
  });

  const pdf = (await import('pdf-lib')).PDFDocument;
  const twoPages = async (pages: number) => {
    const doc = await pdf.create();
    for (let i = 0; i < pages; i++) doc.addPage();
    return Buffer.from(await doc.save());
  };

  await check('#13 files: read together with the text as their caption; a long PDF trimmed and said; files only add items', async () => {
    mediaAnswer = { intentResult: intent(ev('Concert', '2026-12-20T19:00')), intentResults: [intent(ev('Concert', '2026-12-20T19:00')), intent(ev('Party', '2026-12-21T17:00'))] };
    const long = await twoPages(25);
    const answer = await readFill(USER, { text: 'for the kids', files: [{ buffer: Buffer.from('jpeg'), mimeType: 'image/jpeg' }, { buffer: long, mimeType: 'application/pdf' }] });
    const call = mediaCalls[mediaCalls.length - 1];
    assertSame([call.parts, call.types, call.caption], [2, ['image/jpeg', 'application/pdf'], 'for the kids'], 'one request, captioned');
    assertSame([answer.kind, answer.items.length, answer.notes], ['create', 2, [{ kind: 'pdfTrimmed', kept: 20, total: 25 }]], 'answer');
    mediaAnswer = { intentResult: { intent: 'edit', confidence: 'high' }, intentResults: [{ intent: 'edit', confidence: 'high' }] };
    assertSame(await readFill(USER, { text: '', files: [{ buffer: Buffer.from('jpeg'), mimeType: 'image/jpeg' }] }), { kind: 'none', reason: 'nothing', notes: [] }, 'no change from a photo');
  });

  await check('#14 files: a PDF that won’t open is left out (said), all unreadable is a line; the model refusing an encrypted PDF', async () => {
    mediaAnswer = { intentResult: intent(ev('Concert', '2026-12-20T19:00')), intentResults: [intent(ev('Concert', '2026-12-20T19:00'))] };
    const some = await readFill(USER, { text: '', files: [{ buffer: Buffer.from('not a pdf'), mimeType: 'application/pdf' }, { buffer: Buffer.from('jpeg'), mimeType: 'image/jpeg' }] });
    assertSame([some.kind, some.notes], ['create', [{ kind: 'partsUnreadable' }]], 'one left out');
    assertSame(await readFill(USER, { text: '', files: [{ buffer: Buffer.from('not a pdf'), mimeType: 'application/pdf' }] }), { kind: 'none', reason: 'unreadablePdf' }, 'none readable');
    mediaAnswer = new MediaRejectedError(new Error('400 INVALID_ARGUMENT'));
    const photo = await readFill(USER, { text: '', files: [{ buffer: Buffer.from('jpeg'), mimeType: 'image/jpeg' }] });
    assertSame(photo, { kind: 'none', reason: 'unreadableFiles', notes: [] }, 'refused photo');
  });

  // ---- The routes ----

  const fillRoute = nodeRequire(path.join(ROOT, 'app/api/calendar/fill/route.ts'));
  const batchRoute = nodeRequire(path.join(ROOT, 'app/api/calendar/items/batch/route.ts'));
  const SECRET_TEXT = 'Dinner at Noa’s, Herzl 12, Thursday 19:00';
  const post = async (form: FormData, headers: Record<string, string> = {}) => {
    const res: Response = await fillRoute.POST(new NextRequest('http://localhost/api/calendar/fill?user_id=7', { method: 'POST', body: form, headers }));
    return { status: res.status, body: (await res.json()) as Row };
  };
  const formOf = (text: string | null, files: File[] = []) => {
    const form = new FormData();
    if (text !== null) form.append('text', text);
    for (const f of files) form.append('files', f);
    return form;
  };

  await check('#15 the fill route: 200 with the answer; the log line holds no text; the plan, a calendar and auth gate it', async () => {
    textAnswer = { intentResult: intent(ev('Dinner', '2026-12-17T19:00')), intentResults: [intent(ev('Dinner', '2026-12-17T19:00'))] };
    const ok = await post(formOf(SECRET_TEXT));
    assertSame([ok.status, ok.body.status, ok.body.kind, ok.body.items?.length], [200, 'ok', 'create', 1], 'ok');
    const line = consoleLines.find((l) => l.startsWith('[fill] user 7: create'));
    assert(line && /from \d+ chars and 0 file\(s\), 1 item\(s\) in \d+ ms/.test(line), `the one line: ${line}`);
    assert(!consoleLines.some((l) => l.includes('Noa') || l.includes('Herzl') || l.includes('Dinner')), 'no text or title in the logs');
    planAllows = false;
    assertSame((await post(formOf(SECRET_TEXT))).status, 403, 'no plan');
    planAllows = true;
    usableCalendar = false;
    assertSame((await post(formOf(SECRET_TEXT))).status, 403, 'no calendar');
    usableCalendar = true;
    authOk = false;
    assertSame((await post(formOf(SECRET_TEXT))).status, 401, 'auth');
    authOk = true;
  });

  await check('#16 the fill route’s limits: empty, too long, a file that is neither photo nor PDF, too many, too large (declared and sent)', async () => {
    const jpeg = (size = 10, name = 'a.jpg', type = 'image/jpeg') => new File([new Uint8Array(size)], name, { type });
    assertSame((await post(formOf('   '))).body, { error: 'invalid', field: 'text' }, 'empty');
    assertSame((await post(formOf('x'.repeat(2001)))).body, { error: 'invalid', field: 'text' }, 'too long');
    assertSame((await post(formOf('', [jpeg(10, 'a.txt', 'text/plain')]))).body, { error: 'invalid', field: 'files' }, 'not a photo');
    assertSame((await post(formOf('', Array.from({ length: 11 }, () => jpeg())))).body, { error: 'invalid', field: 'files' }, 'eleven');
    assertSame((await post(formOf('', [jpeg(6 * 1024 * 1024), jpeg(5 * 1024 * 1024)]))).status, 413, 'eleven MB');
    assertSame((await post(formOf('hi'), { 'content-length': String(20 * 1024 * 1024) })).status, 413, 'declared too large, unread');
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024 * 1024));
        if (pulled > 40) controller.close();
      },
    });
    const chunked: Response = await fillRoute.POST(new NextRequest('http://localhost/api/calendar/fill?user_id=7', { method: 'POST', body: endless, duplex: 'half', headers: { 'content-type': 'multipart/form-data; boundary=x' } }));
    assertSame(chunked.status, 413, 'a chunked body past the cap');
    assert(pulled < 20, `stopped reading near the cap (${pulled} MB pulled)`);
    mediaAnswer = { intentResult: intent(ev('Party', '2026-12-21T17:00')), intentResults: [intent(ev('Party', '2026-12-21T17:00'))] };
    const ok = await post(formOf('', [jpeg(10, 'b.jpg', 'image/jpg')]));
    assertSame([ok.status, mediaCalls[mediaCalls.length - 1].types], [200, ['image/jpeg']], 'image/jpg read as a JPEG');
  });

  await check('#17 the fill route: a failed read is 500, reported, with no text in its line', async () => {
    const before = captured.length;
    textAnswer = null as unknown as Row;
    const failed = await post(formOf(SECRET_TEXT));
    assertSame([failed.status, failed.body.error, captured.length - before], [500, 'failed', 1], 'failed');
    assert(!consoleLines.some((l) => l.includes('Herzl')), 'no text in the failure line');
  });

  const batch = async (body: unknown) => {
    const res: Response = await batchRoute.POST(new NextRequest('http://localhost/api/calendar/items/batch', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));
    return { status: res.status, body: (await res.json()) as Row };
  };
  const item = (title: string) => ({ kind: 'event', title, allDay: false, start: '2026-12-17T19:00', end: '2026-12-17T20:00', repeat: 'none' });

  await check('#18 "Add all": an item that doesn’t parse refuses the whole batch before any write', async () => {
    const before = created.length;
    const bad = await batch({ user_id: 7, items: [item('A'), { ...item('B'), start: 'tomorrow' }] });
    assertSame([bad.status, bad.body, created.length - before], [400, { error: 'invalid', field: 'items.1.start' }, 0], 'refused');
    assertSame((await batch({ user_id: 7, items: [] })).body, { error: 'invalid', field: 'items' }, 'none');
    assertSame((await batch({ user_id: 7, items: Array.from({ length: 31 }, () => item('A')) })).body, { error: 'invalid', field: 'items' }, 'too many');
  });

  await check('#19 "Add all": each item through the editor’s create, in order, inside ONE partner-note batch; each its own answer', async () => {
    const before = created.length;
    const batchesBefore = batches;
    const ok = await batch({ user_id: 7, items: [item('A'), item('Refused'), item('C')] });
    assertSame(ok.status, 200, 'status');
    assertSame(ok.body.results, [{ status: 'ok', key: `famcal|c${before + 1}` }, { error: 'invalid', field: 'calendarId' }, { status: 'ok', key: `famcal|c${before + 3}` }], 'results');
    assertSame([batches - batchesBefore, created.slice(before).every((c) => c.inBatch), created.slice(before).map((c) => c.cmd.title)], [1, true, ['A', 'Refused', 'C']], 'one batch');
    assert(consoleLines.some((l) => l === '[fill] user 7: Add all saved 2 of 3'), 'the one line');
  });

  await check('#21 the client reads only answers it knows: a create with drafts, an edit, a delete, a none; anything else is a failure', () => {
    const { isFillAnswer, fillTypeOf } = nodeRequire(path.join(ROOT, 'src/lib/calendar-view/fill-client.ts'));
    const draft = { kind: 'event', title: 'A', location: '', notes: '', allDay: false, start: '2026-12-17T10:00', end: '2026-12-17T11:00', repeat: null, calendarId: null };
    assert(isFillAnswer({ kind: 'create', items: [draft], unplaced: 0, notes: [] }), 'create');
    assert(!isFillAnswer({ kind: 'create', items: [], unplaced: 0, notes: [] }), 'create with none');
    assert(!isFillAnswer({ kind: 'create', items: [{ ...draft, start: 'Thursday' }], unplaced: 0, notes: [] }), 'a bad wall');
    assert(isFillAnswer({ kind: 'edit', key: 'famcal|x', patch: {} }) && isFillAnswer({ kind: 'delete', key: 'famcal|x' }) && isFillAnswer({ kind: 'none', reason: 'nothing' }), 'edit, delete, none');
    assert(!isFillAnswer({ kind: 'move' }) && !isFillAnswer(null), 'unknown');
    assertSame([fillTypeOf({ type: '', name: 'IMG_1.HEIC' }), fillTypeOf({ type: 'image/jpg', name: 'a' }), fillTypeOf({ type: 'text/plain', name: 'a.txt' })], ['image/heic', 'image/jpeg', null], 'types');
  });

  // ---- The sheets ----

  await check('#20 the sheets render in each language: the editor’s Fill row on a new item only, the paste sheet, the list with "Add all" for the ready ones, the zman to choose; their CSS passes the lint', async () => {
    const React = nodeRequire('react');
    const { renderToString } = nodeRequire('react-dom/server');
    const { NextIntlClientProvider } = nodeRequire('next-intl');
    const { EditorSheet } = nodeRequire(path.join(ROOT, 'app/[locale]/(app)/dashboard/EditorSheet.tsx'));
    const { FillSheet, FillListSheet, FILL_CSS } = nodeRequire(path.join(ROOT, 'app/[locale]/(app)/dashboard/FillSheet.tsx'));
    const { EDITOR_FORM_CSS } = nodeRequire(path.join(ROOT, 'app/[locale]/(app)/dashboard/form-kit.tsx'));
    const { lintCss } = nodeRequire(path.join(ROOT, 'scripts/lib/css-lint.ts'));
    const h = React.createElement;
    const cancelRef = { current: null };
    for (const locale of ['en', 'he', 'ru'] as const) {
      const messages = JSON.parse(nodeRequire('fs').readFileSync(path.join(ROOT, `messages/${locale}.json`), 'utf8'));
      const t = messages.calendarHome;
      const render = (el: unknown) => renderToString(h(NextIntlClientProvider, { locale, messages, timeZone: TZ }, h('div', { className: 'ch-home' }, el)));
      const editorProps = { kinds: { event: true, reminder: true }, calendars, onSave: async () => ({ kind: 'ok' }), onClose: noop, cancelRef };
      const withRow = render(h(EditorSheet, { mode: 'create', initial: base, onFill: noop, ...editorProps }));
      assert(withRow.includes(t.fill.row) && withRow.includes('class="ch-form-row ch-fill-row"'), `${locale}: the row on a new item`);
      assert(!render(h(EditorSheet, { mode: 'create', initial: base, ...editorProps })).includes('class="ch-form-row ch-fill-row"'), `${locale}: no row without onFill`);
      const paste = render(h(FillSheet, { onRead: async () => ({ kind: 'done' }), onClose: noop }));
      for (const text of [t.fill.title, t.fill.placeholder, t.fill.addFiles, t.fill.read, t.fill.filesHint]) assert(paste.includes(text.replace(/&/g, '&amp;')), `${locale}: the paste sheet says ${text}`);
      assert(paste.includes('accept="image/*,application/pdf"') && paste.includes('multiple'), `${locale}: the picker takes photos and PDFs`);
      const ready = model.draftForm({ kind: 'event', title: 'Concert', location: '', notes: '', allDay: false, start: '2026-12-17T19:30', end: '2026-12-17T21:30', repeat: { freq: 'weekly', interval: 1 }, calendarId: 'native:main1' }, base, calendars);
      const choose = model.draftForm({ kind: 'reminder', title: 'Shema', location: '', notes: '', allDay: true, start: '2026-12-18', end: '2026-12-18', repeat: null, calendarId: null, zmanToChoose: { offsetMin: -10, days: { SOF_SHMA_GRA: '2026-12-18' } } }, base, calendars);
      const list = render(h(FillListSheet, { items: [{ id: 0, form: ready, ready: true }, { id: 1, form: choose, ready: false }], notes: ['A note'], calendars, weekStart: 0, busy: false, error: null, onOpen: noop, onAddAll: noop, onClose: noop }));
      assert(list.includes('Concert') && list.includes('Shema') && list.includes('A note'), `${locale}: the items and the note`);
      assert(list.includes(t.fill.list.needsOpen), `${locale}: the zman to choose says to open it`);
      assert(!list.includes(t.fill.list.addAll.slice(0, 0) + 'calendarHome.'), `${locale}: no raw key`);
      const hours = { ...choose, timeMode: 'zman', zmanPick: 'hours', zmanHours: 3, zmanMinutes: 10, zmanBefore: false };
      const hoursList = render(h(FillListSheet, { items: [{ id: 0, form: hours, ready: true }], notes: [], calendars, weekStart: 0, busy: false, error: null, onOpen: noop, onAddAll: noop, onClose: noop }));
      assert(!hoursList.includes('calendarHome.') && !hoursList.includes('zmanim.'), `${locale}: an hours rule is worded, not a key`);
      assert(/\d/.test(hoursList.split(t.fill.list.hint)[1] ?? ''), `${locale}: the rule's numbers show`);
      const none = render(h(FillListSheet, { items: [{ id: 1, form: choose, ready: false }], notes: [], calendars, weekStart: 0, busy: false, error: 'Some failed', onOpen: noop, onAddAll: noop, onClose: noop }));
      assert(!none.includes('ch-save "') && !none.includes('class="ch-btn ch-btn-primary ch-save"') && none.includes('Some failed'), `${locale}: nothing ready: no button, the line stays`);
      assert(list.includes('\u206619:30–21:30\u2069'), `${locale}: the times isolated left to right`);
      const zman = render(h(EditorSheet, { mode: 'create', initial: base, prefill: choose, zmanim: { community: 'sephardi', place: 'saved', day: '2026-12-18', zmanim: [{ key: 'SOF_SHMA_GRA', opinion: 'gra', at: null }, { key: 'SOF_SHMA_MGA', opinion: 'mga', at: null }], hours: [] }, ...editorProps }));
      assert(zman.includes(`<option value="" selected="">${t.editor.zmanChoose}</option>`), `${locale}: the zman row asks to choose`);
    }
    assertSame(lintCss(FILL_CSS), [], 'the paste sheet’s CSS');
    assertSame(lintCss(EDITOR_FORM_CSS), [], 'the editor’s CSS with the row');
  });

  Object.assign(console, quiet);
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${r.name}${r.reason ? ` — ${r.reason}` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
