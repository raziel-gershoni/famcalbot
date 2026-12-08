// Smoke test for the partner's note about a change to their calendar
// (docs/superpowers/specs/2026-12-08-partner-calendar-notes-design.md): the event store's four writes work out what a
// write does to a calendar the writer's partner owns (added, a new time, removed), and the partner hears of it in one
// Telegram message with an Open button, or a browser notification with no chat, in their language and on their clock;
// a batch (Add all) is one note; nothing about it fails or waits for the write; no log line holds a title or a name.
//
// The store and the notes run for real over an in-memory Prisma. Faked at the boundaries: Prisma, Redis, error capture,
// the zone lookup, the Bot API and the push sender. No network, no database.
//
// Run with the fake env, under both clocks:
//   TZ=UTC npx tsx scripts/smoke-partner-notes.ts
//   TZ=Asia/Jerusalem npx tsx scripts/smoke-partner-notes.ts

import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { fromZonedTime } from 'date-fns-tz';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Where = Record<string, unknown>;

const ROOT = path.resolve(__dirname, '..');
const nodeRequire = createRequire(__filename);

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

const IL = 'Asia/Jerusalem';
/** A wall-clock time in Israel, e.g. '2026-12-10 10:00'. */
const at = (local: string) => fromZonedTime(`${local}:00`, IL);

// ---- Fake Prisma ----
// What the store, the notes and the reachability mark ask of it: the where operators they use, compound unique keys,
// select (a `_count` comes back as the row holds it), orderBy, column defaults, and a $transaction that rolls back.

const tables: Record<string, Row[]> = {};
const COMPOUND_KEYS: Record<string, string[]> = { seriesEventId_originalStartsAt: ['seriesEventId', 'originalStartsAt'], stateId_userId: ['stateId', 'userId'] };
const DEFAULTS: Record<string, () => Row> = {
  nativeCalendar: () => ({ color: '#039BE5', labels: [], personName: null, personEnglishName: null, personGender: null, rules: [], privacy: 'PRIVATE', isDeleted: false }),
  nativeEvent: () => ({ description: null, location: null, allDay: false, rrule: null, hebrewRule: null, hebrewAnchor: null, exdates: [], ownAlerts: false, alertMinutes: [], isDeleted: false, kind: 'EVENT', forUserId: null, forBoth: false, eachMarksDone: false, zmanSpec: null, armedAt: null, birthday: false, birthYear: null }),
  nativeEventInstance: () => ({ title: null, description: null, location: null, startsAt: null, endsAt: null, allDay: null }),
  nativeReminderState: () => ({ doneAt: null, doneByUserId: null }),
  nativeReminderPing: () => ({ snoozedUntil: null, lastPingedAt: null, pingAttempts: 0, pingChatId: null, pingMessageId: null, doneAt: null }),
};
let nextId = 0;
const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : (a ?? null) === (b ?? null));

function matches(row: Row, where: Where): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (cond === undefined) return true;
    if (key === 'OR') return (cond as Where[]).some((w) => matches(row, w));
    if (key === 'AND') return (cond as Where[]).every((w) => matches(row, w));
    if (key in COMPOUND_KEYS) return matches(row, cond as Where);
    const value = row[key];
    if (cond === null || typeof cond !== 'object' || cond instanceof Date) return same(value, cond);
    return Object.entries(cond as Where).every(([op, arg]) => {
      switch (op) {
        case 'in': return (arg as unknown[]).some((a) => same(value, a));
        case 'not': return !same(value, arg);
        case 'lt': return value != null && (value as Date) < (arg as Date);
        case 'lte': return value != null && (value as Date) <= (arg as Date);
        case 'gt': return value != null && (value as Date) > (arg as Date);
        case 'gte': return value != null && (value as Date) >= (arg as Date);
        default: throw new Error(`stand-in Prisma does not know '${op}'`);
      }
    });
  });
}

const pick = (row: Row | undefined, select?: Row): Row | null =>
  !row ? null : select ? Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, row[k]])) : { ...row };

function apply(row: Row, data: Row) {
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    if (value !== null && typeof value === 'object' && Object.hasOwn(value, 'push')) row[key] = [...(row[key] as unknown[]), value.push];
    else if (value !== null && typeof value === 'object' && Object.hasOwn(value, 'increment')) row[key] = ((row[key] as number) ?? 0) + value.increment;
    else row[key] = value;
  }
  row.updatedAt = new Date();
}

/** Set to make the next nativeCalendar.findUnique throw (a database that failed under the notes' read). */
let failNextCalendarRead = false;

function table(name: string) {
  const find = (where?: Where) => tables[name].filter((r) => !where || matches(r, where));
  const insert = (data: Row) => {
    const row: Row = { id: `${name}-${++nextId}`, ...DEFAULTS[name]?.(), createdAt: new Date() };
    apply(row, data);
    tables[name].push(row);
    return { ...row };
  };
  type Args = { where?: Where; select?: Row; orderBy?: Array<Record<string, 'asc' | 'desc'>> | Record<string, 'asc' | 'desc'>; data?: Row; create?: Row; update?: Row };
  return {
    findUnique: async ({ where, select }: Args) => {
      if (name === 'nativeCalendar' && failNextCalendarRead) {
        failNextCalendarRead = false;
        throw new Error('stand-in: the database did not answer');
      }
      return pick(find(where)[0], select);
    },
    findFirst: async ({ where, select }: Args) => pick(find(where)[0], select),
    findMany: async ({ where, select, orderBy = [] }: Args = {}) => {
      const rows = [...find(where)];
      for (const order of [...(Array.isArray(orderBy) ? orderBy : [orderBy])].reverse()) {
        const [[key, dir]] = Object.entries(order);
        rows.sort((a, b) => ((a[key] as Date) > (b[key] as Date) ? 1 : (a[key] as Date) < (b[key] as Date) ? -1 : 0) * (dir === 'desc' ? -1 : 1));
      }
      return rows.map((r) => pick(r, select));
    },
    create: async ({ data }: Args) => insert(data!),
    update: async ({ where, data }: Args) => {
      const row = find(where)[0];
      if (!row) throw new Error(`stand-in ${name}.update: no row matches ${JSON.stringify(where)}`);
      apply(row, data!);
      return { ...row };
    },
    upsert: async ({ where, create, update }: Args) => {
      const row = find(where)[0];
      if (!row) return insert(create!);
      apply(row, update!);
      return { ...row };
    },
    updateMany: async ({ where, data }: Args) => {
      const rows = find(where);
      rows.forEach((r) => apply(r, data!));
      return { count: rows.length };
    },
    deleteMany: async ({ where }: Args) => {
      const before = tables[name].length;
      tables[name] = tables[name].filter((r) => !where || !matches(r, where));
      return { count: before - tables[name].length };
    },
  };
}

const fakePrisma: Row = {
  $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
    const snapshot = structuredClone(tables);
    try {
      return await fn(fakePrisma);
    } catch (err) {
      Object.assign(tables, snapshot);
      throw err;
    }
  },
};
for (const name of ['user', 'pairing', 'nativeCalendar', 'nativeEvent', 'nativeEventInstance', 'nativeReminderState', 'nativeReminderPing', 'googleSyncLink']) {
  tables[name] = [];
  fakePrisma[name] = table(name);
}

// ---- Boundaries ----

const captured: { ctx: string; message: string }[] = [];
const logLines: string[] = [];
/** Every Bot API message sent, and a chat id whose send fails (a Telegram 500), or is refused (a blocked bot). */
const sent: Row[] = [];
let failChatId: number | null = null;
let blockedChatId: number | null = null;
const pushes: { user: Row; message: Row }[] = [];

const Module = nodeRequire('module');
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
      ...names.map((n) => `export const ${n} = s[${JSON.stringify(n)}];`),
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

stub('src/utils/prisma.ts', { prisma: fakePrisma, withRetry: (fn: () => unknown) => fn() });
stub('src/utils/redis.ts', { redis: new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : async () => null) }) });
stub('src/lib/error-capture.ts', {
  captureError: (e: unknown, ctx: string) => { captured.push({ ctx, message: e instanceof Error ? e.message : String(e) }); },
  captureWarning: () => undefined,
  captureInfo: () => undefined,
});
stub('src/lib/timezone.ts', { resolveUserTimezone: async () => IL, resolveUserTimezoneById: async () => IL });
const bot = {
  sendMessage: async (params: Row) => {
    if (params.chat_id === failChatId) throw Object.assign(new Error('Internal Server Error'), { code: 'ETELEGRAM', errorCode: 500, description: 'Internal Server Error' });
    if (params.chat_id === blockedChatId) throw Object.assign(new Error('Forbidden: bot was blocked by the user'), { code: 'ETELEGRAM', errorCode: 403, description: 'Forbidden: bot was blocked by the user' });
    sent.push(params);
    return { message_id: 900 + sent.length };
  },
};
stub('src/services/telegram/bot.ts', { getBot: () => bot, menuButtonLabel: (label: string) => label });
stub('src/services/web-push/send.ts', {
  sendWebPush: async (user: Row, message: Row) => {
    pushes.push({ user, message });
    return { sent: 1, total: 1, retriable: false };
  },
});

// Every console line, kept for the privacy check (printed only when a check fails).
for (const level of ['log', 'warn', 'error'] as const) {
  console[level] = (...args: unknown[]) => { logLines.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')); };
}

// ---- The family ----
// Raziel (1) and Dana (2) are paired; each shares their calendars for editing, and Dana owns a kids calendar too.
// Noa (3) is a stranger.

const RAZIEL = 1;
const DANA = 2;

function user(id: number, name: string, pairingId: string | null, o: Row = {}): Row {
  return {
    id, name, englishName: name, gender: 'female', language: 'en', culture: 'jewish', location: 'Tel Aviv', googleRefreshToken: null,
    calendarSource: 'NATIVE', telegramId: BigInt(1000 + id), whatsappPhone: null, whatsappBsuid: null, suspendedAt: null,
    unreachableSince: null, pairingId, remindersEnabled: false, _count: { pushDevices: 0 }, ...o,
  };
}

function calendar(id: string, ownerUserId: number, privacy: string, labels: string[]): Row {
  return { ...DEFAULTS.nativeCalendar(), id, ownerUserId, name: id, privacy, labels, createdAt: new Date('2026-01-01T00:00:00Z'), updatedAt: new Date('2026-01-01T00:00:00Z') };
}

function seedEvent(id: string, fields: Row): Row {
  const row: Row = { ...DEFAULTS.nativeEvent(), id, creatorUserId: RAZIEL, timeZone: IL, createdAt: new Date('2026-11-01T00:00:00Z'), updatedAt: new Date('2026-11-01T00:00:00Z'), ...fields };
  if (row.kind === 'REMINDER') row.armedAt ??= new Date('2026-11-01T00:00:00Z');
  row.endsAt ??= row.kind === 'REMINDER' ? row.startsAt : new Date((row.startsAt as Date).getTime() + 60 * 60_000);
  tables.nativeEvent.push(row);
  return row;
}

function reset(dana: Row = {}) {
  tables.user = [user(RAZIEL, 'Raziel', 'p1'), user(DANA, 'Dana', 'p1', dana), user(3, 'Noa', null)];
  tables.pairing = [{ id: 'p1', status: 'ACTIVE', inviterUserId: RAZIEL, inviteeUserId: DANA }];
  tables.nativeCalendar = [
    calendar('raziel', RAZIEL, 'SHARED_EDITOR', ['primary', 'yours']),
    calendar('dana', DANA, 'SHARED_EDITOR', ['primary', 'yours']),
    calendar('dana-kids', DANA, 'SHARED_EDITOR', ['kids']),
    calendar('noa', 3, 'PRIVATE', ['primary', 'yours']),
  ];
  for (const name of ['nativeEvent', 'nativeEventInstance', 'nativeReminderState', 'nativeReminderPing', 'googleSyncLink']) tables[name] = [];
  sent.length = 0;
  pushes.length = 0;
  captured.length = 0;
  logLines.length = 0;
  failChatId = null;
  blockedChatId = null;
  failNextCalendarRead = false;
}

/** The one message Dana's chat got: its text, and that it has the Open button and makes a sound. */
function onlyMessageTo(chatId: number): Row {
  const to = sent.filter((m) => m.chat_id === chatId);
  assert(sent.length === 1 && to.length === 1, `want one message to ${chatId}, got ${JSON.stringify(sent.map((m) => ({ chat: m.chat_id, text: m.text })))}`);
  return to[0];
}
const plain = (text: string) => text.replace(/[\u2068\u2069]/g, '');

async function main() {
  const store = await import('../src/services/native-calendar/event-store');
  const { createNativeEvent, createNativeSeries, updateNativeEvent, deleteNativeEvent, encodeEventId } = store;
  const { withPartnerNoteBatch, partnerNotesSettled } = await import('../src/services/partner-notes/batch');
  void encodeEventId;

  const dentist = { title: 'Dentist', startsAt: at('2026-12-10 10:00'), endsAt: at('2026-12-10 11:00'), timeZone: IL };

  // ---- Added ----

  await check('create on the partner\'s calendar: one Telegram note to the partner, with the Open button and a sound', async () => {
    reset();
    await createNativeEvent({ calendarCuid: 'dana', creatorUserId: RAZIEL, ...dentist });
    await partnerNotesSettled();
    const m = onlyMessageTo(1002);
    const text = plain(m.text);
    assert(text.startsWith('Raziel changed your calendar:\nAdded: <b>Dentist</b>, '), `text ${JSON.stringify(text)}`);
    assert(text.includes('10:00–11:00') && text.includes('10'), `when ${JSON.stringify(text)}`);
    assert(m.parse_mode === 'HTML' && m.disable_notification !== true, `parse ${m.parse_mode}, silent ${m.disable_notification}`);
    const button = m.reply_markup?.inline_keyboard?.[0]?.[0];
    assert(button?.text === 'Open' && String(button?.web_app?.url).endsWith('/en/dashboard?user_id=1002'), `button ${JSON.stringify(button)}`);
    assert(logLines.some((l) => l === '[partner-note] user 2: 1 change(s) from user 1 sent by telegram'), `log ${JSON.stringify(logLines)}`);
  });

  await check('create on the writer\'s own calendar, and on the partner\'s kids calendar (one they own): own none, kids one', async () => {
    reset();
    await createNativeEvent({ calendarCuid: 'raziel', creatorUserId: RAZIEL, ...dentist });
    await partnerNotesSettled();
    assert(sent.length === 0, `own calendar sent ${sent.length}`);
    await createNativeEvent({ calendarCuid: 'dana-kids', creatorUserId: RAZIEL, ...dentist, title: 'Swim class' });
    await partnerNotesSettled();
    assert(plain(onlyMessageTo(1002).text).includes('Added: <b>Swim class</b>'), `kids ${JSON.stringify(sent)}`);
  });

  await check('the other way round: the partner adds to the writer\'s calendar, the writer is told; one\'s own write tells nobody', async () => {
    reset();
    await createNativeEvent({ calendarCuid: 'raziel', creatorUserId: DANA, ...dentist });
    await createNativeEvent({ calendarCuid: 'dana', creatorUserId: DANA, ...dentist });
    await partnerNotesSettled();
    assert(plain(onlyMessageTo(1001).text).startsWith('Dana changed your calendar:'), `got ${JSON.stringify(sent)}`);
  });

  await check('in the partner\'s language and on their clock: Hebrew words, the date and time in Israel', async () => {
    reset({ language: 'he' });
    await createNativeEvent({ calendarCuid: 'dana', creatorUserId: RAZIEL, ...dentist });
    await partnerNotesSettled();
    const m = onlyMessageTo(1002);
    const text = plain(m.text);
    assert(text.startsWith('שינויים ביומן שלך ע״י Raziel:\nנוסף: <b>Dentist</b>, '), `text ${JSON.stringify(text)}`);
    assert(text.includes('10:00–11:00'), `time ${JSON.stringify(text)}`);
    assert(m.reply_markup.inline_keyboard[0][0].text === 'פתיחה' && String(m.reply_markup.inline_keyboard[0][0].web_app.url).endsWith('/he/dashboard?user_id=1002'), 'the button');
  });

  await check('a repeating event added: its repeat and usual time', async () => {
    reset();
    await createNativeEvent({ calendarCuid: 'dana', creatorUserId: RAZIEL, title: 'Swim', startsAt: at('2026-12-11 16:00'), endsAt: at('2026-12-11 17:00'), timeZone: IL, rrule: 'FREQ=WEEKLY' });
    await partnerNotesSettled();
    const text = plain(onlyMessageTo(1002).text);
    assert(/Added: <b>Swim<\/b>, every week on Friday, 16:00–17:00$/.test(text.split('\n')[1]), `line ${JSON.stringify(text)}`);
  });

  await check('a Google event moved onto the partner\'s calendar (createNativeSeries): added', async () => {
    reset();
    await createNativeSeries({ calendarCuid: 'dana', creatorUserId: RAZIEL, title: 'Dentist', description: null, location: null, startsAt: dentist.startsAt, endsAt: dentist.endsAt, allDay: false, timeZone: IL, rrule: null, exdates: [], overrides: [] });
    await partnerNotesSettled();
    assert(plain(onlyMessageTo(1002).text).includes('Added: <b>Dentist</b>'), JSON.stringify(sent));
  });

  // ---- A new time ----

  await check('a new time on the partner\'s one-off: "New time" with the new time; a title alone, or the same times again: none', async () => {
    reset();
    seedEvent('e1', { calendarId: 'dana', title: 'Dentist', startsAt: dentist.startsAt, endsAt: dentist.endsAt });
    await updateNativeEvent({ seriesCuid: 'e1', scope: 'single', actingUserId: RAZIEL, title: 'Dentist (Dr. Levi)' });
    await updateNativeEvent({ seriesCuid: 'e1', scope: 'single', actingUserId: RAZIEL, occurrenceTimes: true, startsAt: dentist.startsAt, endsAt: dentist.endsAt });
    await partnerNotesSettled();
    assert(sent.length === 0, `a title or the same times sent ${JSON.stringify(sent.map((m) => m.text))}`);
    await updateNativeEvent({ seriesCuid: 'e1', scope: 'single', actingUserId: RAZIEL, startsAt: at('2026-12-10 12:00'), endsAt: at('2026-12-10 13:00') });
    await partnerNotesSettled();
    const line = plain(onlyMessageTo(1002).text).split('\n')[1];
    assert(line.startsWith('New time: <b>Dentist (Dr. Levi)</b>, ') && line.endsWith('12:00–13:00'), `line ${JSON.stringify(line)}`);
  });

  await check('one occurrence of a series moved alone: that occurrence\'s new time; the series changed for all: its repeat and new usual time', async () => {
    reset();
    seedEvent('s1', { calendarId: 'dana', title: 'Swim', startsAt: at('2026-12-04 16:00'), endsAt: at('2026-12-04 17:00'), rrule: 'FREQ=WEEKLY' });
    await updateNativeEvent({ seriesCuid: 's1', instanceStartsAt: at('2026-12-11 16:00'), scope: 'single', actingUserId: RAZIEL, startsAt: at('2026-12-11 18:00'), endsAt: at('2026-12-11 19:00') });
    await partnerNotesSettled();
    const one = plain(onlyMessageTo(1002).text).split('\n')[1];
    assert(one.startsWith('New time: <b>Swim</b>, ') && one.endsWith('18:00–19:00') && !/every/i.test(one) && one.includes('11'), `occurrence ${JSON.stringify(one)}`);
    sent.length = 0;
    await updateNativeEvent({ seriesCuid: 's1', instanceStartsAt: at('2026-12-18 16:00'), scope: 'all', occurrenceTimes: true, actingUserId: RAZIEL, startsAt: at('2026-12-18 17:00'), endsAt: at('2026-12-18 18:00') });
    await partnerNotesSettled();
    const all = plain(onlyMessageTo(1002).text).split('\n')[1];
    assert(/^New time: <b>Swim<\/b>, every week on Friday, 17:00–18:00$/.test(all), `series ${JSON.stringify(all)}`);
  });

  await check('a move between two calendars the partner owns: none; with a new time too: a new time', async () => {
    reset();
    seedEvent('e1', { calendarId: 'dana', title: 'Dentist', startsAt: dentist.startsAt, endsAt: dentist.endsAt });
    await updateNativeEvent({ seriesCuid: 'e1', scope: 'all', actingUserId: RAZIEL, calendarId: 'dana-kids' });
    await partnerNotesSettled();
    assert(sent.length === 0, `move between hers sent ${sent.length}`);
    await updateNativeEvent({ seriesCuid: 'e1', scope: 'all', actingUserId: RAZIEL, calendarId: 'dana', occurrenceTimes: true, startsAt: at('2026-12-10 15:00'), endsAt: at('2026-12-10 16:00') });
    await partnerNotesSettled();
    const line = plain(onlyMessageTo(1002).text).split('\n')[1];
    assert(line.startsWith('New time: <b>Dentist</b>, ') && line.endsWith('15:00–16:00'), `move and time ${JSON.stringify(line)}`);
  });

  await check('a reminder of the partner\'s, given a new time: "New time"; a date-only one is its day, never "all day"', async () => {
    reset();
    seedEvent('r1', { calendarId: 'dana', creatorUserId: DANA, kind: 'REMINDER', title: 'Call mom', startsAt: at('2026-12-10 09:00') });
    await updateNativeEvent({ seriesCuid: 'r1', scope: 'single', actingUserId: RAZIEL, startsAt: at('2026-12-10 10:30'), endsAt: at('2026-12-10 11:30') });
    await partnerNotesSettled();
    const timed = plain(onlyMessageTo(1002).text).split('\n')[1];
    assert(timed.startsWith('New time: <b>Call mom</b>, ') && timed.endsWith(', 10:30'), `timed ${JSON.stringify(timed)}`);
    sent.length = 0;
    await updateNativeEvent({ seriesCuid: 'r1', scope: 'single', actingUserId: RAZIEL, startsAt: at('2026-12-12 00:00'), endsAt: at('2026-12-12 00:00'), allDay: true });
    await partnerNotesSettled();
    const day = plain(onlyMessageTo(1002).text).split('\n')[1];
    assert(day.startsWith('New time: <b>Call mom</b>, ') && !/all day/i.test(day) && !/\d\d:\d\d/.test(day) && day.includes('12'), `date-only ${JSON.stringify(day)}`);
  });

  // ---- Moved in and out ----

  await check('moved from the writer\'s calendar onto the partner\'s: added; from the partner\'s onto the writer\'s: removed', async () => {
    reset();
    seedEvent('e1', { calendarId: 'raziel', title: 'Dentist', startsAt: dentist.startsAt, endsAt: dentist.endsAt });
    await updateNativeEvent({ seriesCuid: 'e1', scope: 'all', actingUserId: RAZIEL, calendarId: 'dana' });
    await partnerNotesSettled();
    assert(plain(onlyMessageTo(1002).text).split('\n')[1].startsWith('Added: <b>Dentist</b>, '), `in ${JSON.stringify(sent)}`);
    sent.length = 0;
    await updateNativeEvent({ seriesCuid: 'e1', scope: 'all', actingUserId: RAZIEL, calendarId: 'raziel' });
    await partnerNotesSettled();
    assert(plain(onlyMessageTo(1002).text).split('\n')[1].startsWith('Removed: <b>Dentist</b>, '), `out ${JSON.stringify(sent)}`);
  });

  // ---- Removed ----

  await check('deleted from the partner\'s calendar: a one-off as it was; a series from an occurrence on: that one, "and the ones after"', async () => {
    reset();
    seedEvent('e1', { calendarId: 'dana', title: 'Dentist', startsAt: dentist.startsAt, endsAt: dentist.endsAt });
    await deleteNativeEvent({ seriesCuid: 'e1', scope: 'single', actingUserId: RAZIEL });
    await partnerNotesSettled();
    const one = plain(onlyMessageTo(1002).text).split('\n')[1];
    assert(one.startsWith('Removed: <b>Dentist</b>, ') && one.endsWith('10:00–11:00'), `one-off ${JSON.stringify(one)}`);
    sent.length = 0;
    seedEvent('s1', { calendarId: 'dana', title: 'Swim', startsAt: at('2026-12-04 16:00'), endsAt: at('2026-12-04 17:00'), rrule: 'FREQ=WEEKLY' });
    await deleteNativeEvent({ seriesCuid: 's1', instanceStartsAt: at('2026-12-18 16:00'), scope: 'following', actingUserId: RAZIEL });
    await partnerNotesSettled();
    const tail = plain(onlyMessageTo(1002).text).split('\n')[1];
    assert(tail.startsWith('Removed: <b>Swim</b>, ') && tail.endsWith('16:00–17:00, and the ones after') && tail.includes('18'), `following ${JSON.stringify(tail)}`);
  });

  await check('review fixes: an occurrence already gone (a second delete, a retried webhook) sends nothing; a stop of a repeat says it no longer repeats', async () => {
    reset();
    seedEvent('s1', { calendarId: 'dana', title: 'Swim', startsAt: at('2026-12-04 16:00'), endsAt: at('2026-12-04 17:00'), rrule: 'FREQ=WEEKLY' });
    await deleteNativeEvent({ seriesCuid: 's1', instanceStartsAt: at('2026-12-18 16:00'), scope: 'single', actingUserId: RAZIEL });
    await partnerNotesSettled();
    assert(sent.length === 1, `the first delete: ${sent.length}`);
    await deleteNativeEvent({ seriesCuid: 's1', instanceStartsAt: at('2026-12-18 16:00'), scope: 'single', actingUserId: RAZIEL });
    await partnerNotesSettled();
    assert(sent.length === 1, `the second delete of the same occurrence sent ${JSON.stringify(sent.slice(1).map((m) => m.text))}`);
    sent.length = 0;
    await updateNativeEvent({ seriesCuid: 's1', instanceStartsAt: at('2026-12-25 16:00'), scope: 'following', actingUserId: RAZIEL, rrule: null, startsAt: at('2026-12-25 16:00'), endsAt: at('2026-12-25 17:00') });
    await partnerNotesSettled();
    const line = plain(onlyMessageTo(1002).text).split('\n')[1];
    assert(line.startsWith('New time: <b>Swim</b>, ') && line.endsWith('16:00–17:00, no longer repeats') && line.includes('25'), `stop ${JSON.stringify(line)}`);
  });

  // ---- Several at once ----

  await check('a batch (Add all): one note listing every change, sent when the batch ends', async () => {
    reset();
    await withPartnerNoteBatch(async () => {
      await createNativeEvent({ calendarCuid: 'dana', creatorUserId: RAZIEL, ...dentist });
      await createNativeEvent({ calendarCuid: 'raziel', creatorUserId: RAZIEL, ...dentist, title: 'Mine' });
      await createNativeEvent({ calendarCuid: 'dana-kids', creatorUserId: RAZIEL, ...dentist, title: 'Swim class' });
      await partnerNotesSettled();
      assert(sent.length === 0, `sent before the batch ended: ${sent.length}`);
    });
    await partnerNotesSettled();
    const lines = plain(onlyMessageTo(1002).text).split('\n');
    assert(lines.length === 3 && lines[1].startsWith('Added: <b>Dentist</b>') && lines[2].startsWith('Added: <b>Swim class</b>'), `lines ${JSON.stringify(lines)}`);
    assert(logLines.includes('[partner-note] user 2: 2 change(s) from user 1 sent by telegram'), JSON.stringify(logLines));
  });

  await check('the bot\'s writes of several events in one action (Add all, WhatsApp\'s bulk auto-create), and a move from Google, run inside one batch', async () => {
    const fs = await import('fs');
    for (const file of ['src/services/voice/bulk-confirmations.ts', 'src/services/webhook-handlers.ts']) {
      const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
      const start = source.indexOf('await withPartnerNoteBatch(async () => {');
      assert(start !== -1, `${file}: no batch`);
      // The batch's body, to its closing "});" at the same indent
      const indent = source.slice(source.lastIndexOf('\n', start) + 1, start);
      const end = source.indexOf(`\n${indent}});`, start);
      const body = source.slice(start, end);
      assert(end !== -1 && /for \(let i = 0; i < \w+(\.\w+)*\.length; i\+\+\)/.test(body) && body.includes('provider.createEvent('), `${file}: the loop's creates are not inside the batch`);
    }
    // A move from Google onto FamCal: its copy and, when the Google delete fails, the copy's take-back are one batch
    const move = fs.readFileSync(path.join(ROOT, 'src/services/calendar-move/move.ts'), 'utf8');
    assert(move.includes('await withPartnerNoteBatch(() => googleToFamcal('), 'the move from Google is not one batch');
  });

  await check('a batch where an item is added and then taken back (a move whose second half failed) sends nothing for it', async () => {
    reset();
    await withPartnerNoteBatch(async () => {
      const made = await createNativeSeries({ calendarCuid: 'dana', creatorUserId: RAZIEL, title: 'Dentist', description: null, location: null, startsAt: dentist.startsAt, endsAt: dentist.endsAt, allDay: false, timeZone: IL, rrule: null, exdates: [], overrides: [] });
      await deleteNativeEvent({ seriesCuid: made.id, scope: 'all', actingUserId: RAZIEL });
    });
    await partnerNotesSettled();
    assert(sent.length === 0, `sent ${JSON.stringify(sent.map((m) => m.text))}`);
  });

  await check('a long batch stays within Telegram\'s 4096 characters: the lines that fit, then "and N more"', async () => {
    reset();
    await withPartnerNoteBatch(async () => {
      for (let i = 0; i < 60; i++) await createNativeEvent({ calendarCuid: 'dana', creatorUserId: RAZIEL, ...dentist, title: `Item ${i} ${'x'.repeat(80)}` });
    });
    await partnerNotesSettled();
    const text = onlyMessageTo(1002).text as string;
    const lines = plain(text).split('\n');
    const more = /^and (\d+) more$/.exec(lines[lines.length - 1]);
    assert(text.length <= 4096 && more && lines.length - 2 + Number(more[1]) === 60, `length ${text.length}, last ${JSON.stringify(lines[lines.length - 1])}, lines ${lines.length}`);
  });

  // ---- Who hears it, and how ----

  await check('no chat and a device on: a browser notification (partner-change, not silent), no Telegram', async () => {
    reset({ telegramId: null, _count: { pushDevices: 1 } });
    process.env.VAPID_PUBLIC_KEY = 'smoke-public';
    process.env.VAPID_PRIVATE_KEY = 'smoke-private';
    try {
      await createNativeEvent({ calendarCuid: 'dana', creatorUserId: RAZIEL, ...dentist });
      await partnerNotesSettled();
    } finally {
      delete process.env.VAPID_PUBLIC_KEY;
      delete process.env.VAPID_PRIVATE_KEY;
    }
    assert(sent.length === 0 && pushes.length === 1, `telegram ${sent.length}, push ${pushes.length}`);
    const { user: to, message } = pushes[0];
    assert(to.id === DANA && message.kind === 'partner-change' && message.silent !== true, `push ${JSON.stringify(pushes[0])}`);
    assert(plain(message.title) === 'Raziel changed your calendar' && plain(message.body).startsWith('Added: Dentist, ') && !message.body.includes('<b>'), `words ${JSON.stringify(message)}`);
  });

  await check('WhatsApp only (no Telegram, no device), suspended, or a chat that refuses the bot: not told, and logged', async () => {
    reset({ telegramId: null, whatsappPhone: '+972500000000' });
    await createNativeEvent({ calendarCuid: 'dana', creatorUserId: RAZIEL, ...dentist });
    await partnerNotesSettled();
    assert(sent.length === 0 && pushes.length === 0 && logLines.includes('[partner-note] skipped user 2: no Telegram'), `whatsapp ${JSON.stringify(logLines)}`);
    reset({ suspendedAt: new Date('2026-11-01T00:00:00Z') });
    await createNativeEvent({ calendarCuid: 'dana', creatorUserId: RAZIEL, ...dentist });
    await partnerNotesSettled();
    assert(sent.length === 0 && logLines.some((l) => l.endsWith('not sent: the account is suspended')), `suspended ${JSON.stringify(logLines)}`);
    reset();
    blockedChatId = 1002;
    await createNativeEvent({ calendarCuid: 'dana', creatorUserId: RAZIEL, ...dentist });
    await partnerNotesSettled();
    assert(tables.user.find((u) => u.id === DANA)!.unreachableSince instanceof Date, 'the refusing chat is not marked unreachable');
    assert(captured.length === 0, `captured ${JSON.stringify(captured)}`);
  });

  await check('a send that fails, or a read that fails while working the note out: the write still stands, the failure is reported', async () => {
    reset();
    failChatId = 1002;
    const made = await createNativeEvent({ calendarCuid: 'dana', creatorUserId: RAZIEL, ...dentist });
    await partnerNotesSettled();
    assert(tables.nativeEvent.some((e) => e.id === made.id), 'the write is gone');
    assert(captured.some((c) => c.ctx === 'partner-note-send'), `captured ${JSON.stringify(captured)}`);
    reset();
    seedEvent('e1', { calendarId: 'dana', title: 'Dentist', startsAt: dentist.startsAt, endsAt: dentist.endsAt });
    failNextCalendarRead = true;
    await updateNativeEvent({ seriesCuid: 'e1', scope: 'single', actingUserId: RAZIEL, startsAt: at('2026-12-10 12:00'), endsAt: at('2026-12-10 13:00') });
    await partnerNotesSettled();
    assert((tables.nativeEvent.find((e) => e.id === 'e1')!.startsAt as Date).getTime() === at('2026-12-10 12:00').getTime(), 'the update did not land');
    assert(sent.length === 0 && captured.some((c) => c.ctx === 'partner-note-capture'), `captured ${JSON.stringify(captured)}, sent ${sent.length}`);
  });

  await check('no log line holds a title or a name', async () => {
    reset();
    await createNativeEvent({ calendarCuid: 'dana', creatorUserId: RAZIEL, ...dentist });
    seedEvent('e1', { calendarId: 'dana', title: 'Secret Surgery', startsAt: dentist.startsAt, endsAt: dentist.endsAt });
    await deleteNativeEvent({ seriesCuid: 'e1', scope: 'single', actingUserId: RAZIEL });
    failChatId = 1002;
    await createNativeEvent({ calendarCuid: 'dana', creatorUserId: RAZIEL, ...dentist, title: 'Secret Lawyer' });
    await partnerNotesSettled();
    const leaks = logLines.filter((l) => /Dentist|Secret|Raziel|Dana/.test(l));
    assert(leaks.length === 0, `leaks ${JSON.stringify(leaks)}`);
  });

  const failed = results.filter((r) => !r.ok);
  const out = process.stdout;
  for (const r of results) out.write(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n      ${r.reason}`}\n`);
  out.write(`\n${results.length - failed.length}/${results.length} passed\n`);
  if (failed.length > 0) {
    out.write(`\nconsole lines:\n${logLines.join('\n')}\n`);
    process.exit(1);
  }
}

main().catch((err) => {
  process.stdout.write(`smoke crashed: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
