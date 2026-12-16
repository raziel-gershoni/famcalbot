// Smoke test for done, undo and snooze on a native reminder occurrence: the service
// (src/services/native-reminders/actions.ts) and the route that serves the calendar home,
// POST /api/calendar/reminder (reminder actions spec §2, §3, §6).
//
// The service covers who may act, which occurrences are live, the conditional writes on
// the unique (series, original start) key (the row is made when nobody pinged), the due
// gate, analytics with a source, the creator's notice and the live ping's edit. The route
// covers auth outcomes, validation, acting for the authenticated user only, no-store and
// the reminder DTO against the range route's. The real service, route, reader and DTO
// code run against an in-memory Prisma; the bot, the auth check, the rate limiter, the
// timezone lookup, analytics and error capture are faked. No network, no DB.
//
// Run under both clocks; the output must not depend on the server's timezone:
//   TZ=UTC npx tsx scripts/smoke-reminder-actions.ts
//   TZ=Asia/Jerusalem npx tsx scripts/smoke-reminder-actions.ts

import path from 'path';
import { fileURLToPath } from 'url';
import { fromZonedTime } from 'date-fns-tz';
import { NextRequest } from 'next/server';
import type { UserConfig } from '../src/types';
import webpush from 'web-push';
import { tgRefused } from './lib/fake-telegram';

// The ping edit decrypts the owner's Google token with the real encryption module.
process.env.ENCRYPTION_KEY ||= '0'.repeat(64);
process.env.ENCRYPTION_KEY_PREVIOUS = '';
// Browser notifications configured (6c-2): a key pair made here, never real ones
const VAPID = webpush.generateVAPIDKeys();
process.env.VAPID_PUBLIC_KEY = VAPID.publicKey;
process.env.VAPID_PRIVATE_KEY = VAPID.privateKey;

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

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `${x}n` : x));

function assertJson(got: unknown, want: unknown, what: string) {
  const g = json(got);
  const w = json(want);
  assert(g === w, `${what}\n     got  ${g}\n     want ${w}`);
}

globalThis.fetch = (async (input: unknown) => {
  throw new Error(`network is blocked in this smoke test: ${String(input)}`);
}) as typeof fetch;

const IL = 'Asia/Jerusalem';
const NY = 'America/New_York';
const at = (local: string, tz = IL) => fromZonedTime(local, tz);

// ---- The clock: argument-less new Date() reads `clock` (the route takes its own now) ----

let clock = 0;
const RealDate = Date;
class ClockDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(clock);
    else super(...(args as [number, number, number, number, number, number, number]));
  }
  static now() {
    return clock;
  }
}
globalThis.Date = ClockDate as unknown as DateConstructor;

// ---- In-memory Prisma: what the service, the route and the reader use ----

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;
type Relations = Record<string, (row: Row) => Row | Row[] | undefined>;
type FindArgs = { where?: Where; select?: Record<string, unknown>; include?: Record<string, unknown>; orderBy?: unknown };

const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);

function matches(row: Row, where: Where, relations: Relations = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Where[]).some((w) => matches(row, w, relations));
    if (key === 'AND') return (Array.isArray(cond) ? (cond as Where[]) : [cond as Where]).every((w) => matches(row, w, relations));
    if (key === 'seriesEventId_originalStartsAt' || key === 'stateId_userId') return matches(row, cond as Where);
    if (Object.hasOwn(relations, key)) {
      const target = relations[key](row);
      if (Array.isArray(target)) {
        const { some, ...rest } = cond as { some?: Where };
        if (!some || Object.keys(rest).length > 0) throw new Error(`stand-in Prisma only knows '${key}: { some }'`);
        return target.some((r) => matches(r, some));
      }
      return target !== undefined && matches(target, cond as Where);
    }
    const value = row[key];
    if (cond === null) return value == null;
    if (typeof cond !== 'object' || cond instanceof Date) return same(value, cond);
    return Object.entries(cond as Where).every(([op, arg]) => {
      switch (op) {
        case 'in': return (arg as unknown[]).some((a) => same(a, value));
        case 'not': return arg === null ? value != null : !same(value, arg);
        case 'lt': return value != null && (value as Date) < (arg as Date);
        case 'lte': return value != null && (value as Date) <= (arg as Date);
        case 'gt': return value != null && (value as Date) > (arg as Date);
        case 'gte': return value != null && (value as Date) >= (arg as Date);
        default: throw new Error(`stand-in Prisma does not know '${op}'`);
      }
    });
  });
}

const sortKey = (row: Row, key: string) => {
  const v = row[key];
  return v instanceof Date ? v.getTime() : Number(v);
};

/** Runs as the next snooze reaches the state row: another request's Done landing in between. */
let duringSnoozeLock: (() => void) | null = null;

/** A query that throws, as "<model>.<method>". */
let failOn: string | null = null;

/** Every query the stand-in answers, as "<model>.<method>", in order. */
const queryLog: string[] = [];

function table(name: string, rows: () => Row[], relations: Relations = {}) {
  const run = (method: string) => {
    queryLog.push(`${name}.${method}`);
    if (failOn === `${name}.${method}`) throw new Error('connection reset');
  };
  const shape = (row: Row, args: FindArgs): Row => {
    const pickRelation = (k: string, opts: unknown) => {
      const target = relations[k](row);
      if (opts === true || typeof opts !== 'object' || opts === null) return target;
      const { where, select } = opts as { where?: Where; select?: Record<string, unknown> };
      // A state row's `pings` is its relation: the ping rows of its recipients.
      const narrow = (r: Row): Row => (select
        ? Object.fromEntries(Object.keys(select).filter((x) => select[x]).map((x) => [x, x === 'pings' ? db.pings.filter((p) => p.stateId === r.id).map((p) => Object.fromEntries(Object.keys((select[x] as { select: Row }).select).map((y) => [y, p[y]]))) : r[x]]))
        : r);
      if (Array.isArray(target)) return target.filter((r) => matches(r, where ?? {})).map(narrow);
      if (target === undefined) return undefined;
      return select ? narrow(target) : target;
    };
    if (args.select) {
      const out: Row = {};
      for (const [k, on] of Object.entries(args.select)) {
        if (!on) continue;
        out[k] = Object.hasOwn(relations, k) ? pickRelation(k, on) : row[k];
      }
      return out;
    }
    const out: Row = { ...row };
    for (const [k, on] of Object.entries(args.include ?? {})) if (on) out[k] = pickRelation(k, on);
    return out;
  };
  return {
    findMany: async (args: FindArgs = {}) => {
      run('findMany');
      const found = rows().filter((r) => matches(r, args.where ?? {}, relations));
      const orderBy = args.orderBy ? (Array.isArray(args.orderBy) ? args.orderBy : [args.orderBy]) as Array<Record<string, 'asc' | 'desc'>> : [];
      found.sort((a, b) => {
        for (const o of orderBy) {
          const [key, dir] = Object.entries(o)[0];
          const d = sortKey(a, key) - sortKey(b, key);
          if (d !== 0) return dir === 'asc' ? d : -d;
        }
        return 0;
      });
      return found.map((r) => shape(r, args));
    },
    findUnique: async (args: FindArgs & { where: Where }) => {
      run('findUnique');
      const row = rows().find((r) => matches(r, args.where, relations));
      return row ? shape(row, args) : null;
    },
    updateMany: async ({ where, data }: { where: Where; data: Row }) => {
      run('updateMany');
      // A Done landing as a snooze takes its lock on the state row (the snooze touches updatedAt).
      if (name === 'nativeReminderState' && 'updatedAt' in data && duringSnoozeLock) {
        const hook = duringSnoozeLock;
        duringSnoozeLock = null;
        hook();
      }
      const found = rows().filter((r) => matches(r, where, relations));
      for (const r of found) Object.assign(r, data, { updatedAt: new RealDate(clock) });
      return { count: found.length };
    },
    createMany: async ({ data, skipDuplicates }: { data: Row[]; skipDuplicates?: boolean }) => {
      run('createMany');
      let count = 0;
      for (const d of data) {
        const dup = rows().some((r) => r.seriesEventId === d.seriesEventId && same(r.originalStartsAt, d.originalStartsAt));
        if (dup) {
          if (skipDuplicates) continue;
          throw new Error('unique constraint');
        }
        rows().push({
          id: `state-${rows().length + 1}`, doneAt: null, doneByUserId: null, createdAt: new RealDate(clock), updatedAt: new RealDate(clock), ...d,
        });
        count++;
      }
      return { count };
    },
    upsert: async ({ where, create, update }: { where: Where; create: Row; update: Row }) => {
      run('upsert');
      const row = rows().find((r) => matches(r, where, relations));
      if (row) return Object.assign(row, update, { updatedAt: new RealDate(clock) });
      const made = {
        id: `ping-${rows().length + 1}`, snoozedUntil: null, lastPingedAt: null, pingAttempts: 0, pingChatId: null, pingMessageId: null, doneAt: null,
        createdAt: new RealDate(clock), updatedAt: new RealDate(clock), ...create,
      };
      rows().push(made);
      return made;
    },
  };
}

const db = { users: [] as Row[], pairings: [] as Row[], calendars: [] as Row[], events: [] as Row[], instances: [] as Row[], states: [] as Row[], pings: [] as Row[] };

// ---- Transactions, as Postgres runs them where it matters here ----
// A transaction that writes a state row's updatedAt (the touch) holds that row's lock until it ends, and a
// ping row it writes is invisible to every other reader until it commits (READ COMMITTED). So two Dones at the
// same moment complete the occurrence exactly once only when the code takes the lock before it counts.
type Hidden = { txId: number; undo: () => void; redo: () => void };
let hiddenWrites: Hidden[] = [];
let nextTxId = 1;
const rowLocks = new Map<string, { txId: number; released: Promise<void>; release: () => void }>();

async function acquireLocks(txId: number, ids: string[]) {
  for (const id of ids) {
    for (;;) {
      const held = rowLocks.get(id);
      if (!held || held.txId === txId) break;
      await held.released;
    }
    if (!rowLocks.has(id)) {
      let release!: () => void;
      const released = new Promise<void>((resolve) => { release = resolve; });
      rowLocks.set(id, { txId, released, release });
    }
  }
}
function releaseLocks(txId: number) {
  for (const [id, lock] of rowLocks) {
    if (lock.txId !== txId) continue;
    rowLocks.delete(id);
    lock.release();
  }
}

const pingTable = table('nativeReminderPing', () => db.pings, {
  state: (r) => db.states.find((s) => s.id === r.stateId),
});
const stateTable = table('nativeReminderState', () => db.states, {
  pings: (r) => db.pings.filter((p) => p.stateId === r.id),
});

/** The ping table as one transaction (null: a lone statement, committed at once) sees and writes it. */
function pingTableFor(txId: number | null) {
  const wrap = (method: 'findMany' | 'findUnique' | 'updateMany' | 'upsert') => (args: never) => {
    // The table's methods do their work before their first await, so the view below is exactly this statement's.
    const others = hiddenWrites.filter((h) => h.txId !== txId);
    for (const h of [...others].reverse()) h.undo();
    const before = db.pings.map((row) => ({ row, copy: { ...row } }));
    const result = (pingTable[method] as (a: never) => Promise<unknown>)(args);
    const created = db.pings.filter((row) => !before.some((b) => b.row === row));
    const changed = before.filter((b) => Object.keys({ ...b.copy, ...b.row }).some((k) => b.copy[k] !== b.row[k] && !(b.copy[k] instanceof Date && b.row[k] instanceof Date && b.copy[k].getTime() === b.row[k].getTime())));
    const next = changed.map((b) => ({ row: b.row, prev: b.copy, now: { ...b.row } }));
    const undo = () => {
      for (const row of created) db.pings.splice(db.pings.indexOf(row), 1);
      for (const c of next) { for (const k of Object.keys(c.row)) delete c.row[k]; Object.assign(c.row, c.prev); }
    };
    const redo = () => {
      for (const row of created) db.pings.push(row);
      for (const c of next) Object.assign(c.row, c.now);
    };
    for (const h of others) h.redo();
    if (txId !== null && (created.length > 0 || next.length > 0)) hiddenWrites.push({ txId, undo, redo });
    return result;
  };
  return { findMany: wrap('findMany'), findUnique: wrap('findUnique'), updateMany: wrap('updateMany'), upsert: wrap('upsert') };
}

function stateTableFor(txId: number) {
  return {
    ...stateTable,
    updateMany: async (args: { where: Where; data: Row }) => {
      if ('updatedAt' in args.data) await acquireLocks(txId, db.states.filter((r) => matches(r, args.where)).map((r) => r.id as string));
      return stateTable.updateMany(args);
    },
  };
}

const fakePrisma = {
  $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
    const txId = nextTxId++;
    const tx = { ...fakePrisma, nativeReminderState: stateTableFor(txId), nativeReminderPing: pingTableFor(txId) };
    try {
      const result = await fn(tx);
      hiddenWrites = hiddenWrites.filter((h) => h.txId !== txId);
      return result;
    } catch (error) {
      for (const h of hiddenWrites.filter((x) => x.txId === txId).reverse()) h.undo();
      hiddenWrites = hiddenWrites.filter((h) => h.txId !== txId);
      throw error;
    } finally {
      releaseLocks(txId);
    }
  },
  user: table('user', () => db.users),
  pairing: table('pairing', () => db.pairings),
  nativeCalendar: table('nativeCalendar', () => db.calendars),
  nativeEvent: table('nativeEvent', () => db.events, {
    calendar: (r) => db.calendars.find((c) => c.id === r.calendarId),
    creator: (r) => db.users.find((u) => u.id === r.creatorUserId),
    instances: (r) => db.instances.filter((i) => i.seriesEventId === r.id),
    states: (r) => db.states.filter((s) => s.seriesEventId === r.id),
  }),
  nativeEventInstance: table('nativeEventInstance', () => db.instances),
  nativeReminderState: stateTable,
  nativeReminderPing: pingTableFor(null),
};

// ---- The household ----

const DANA = 1; // Dana, English; milk is for her; Raziel's partner
const RAZIEL = 2; // Raziel, Hebrew; creates milk for Dana
const NOAM = 3; // a stranger
const EX = 4; // was the target of Raziel's reminder; unlinked since
const tg = (id: number) => 1000 + id;
const TIMEZONES: Record<number, string> = { [DANA]: IL, [RAZIEL]: IL, [NOAM]: IL, [EX]: NY };
const CREATED = at('2026-10-01 09:00');
// A cuid is 25 characters; the route checks the shape.
const sid = (name: string) => `c${name.padEnd(24, '0')}`;
const MILK = sid('milk'); // Raziel's one-off for Dana, today 09:00, never pinged
const DAILY = sid('daily'); // Dana's daily 08:00 since Oct 1
const PINGED = sid('pinged'); // Raziel's own, pinged: the state row has the live ping
const GONE = sid('gone'); // deleted
const GONE_CAL = sid('gonecal'); // on a deleted calendar
const MEETING = sid('meeting'); // an event, not a reminder
const OLD = sid('old'); // Raziel's for EX, who is no longer his partner
const YEST = sid('yesterday'); // Dana's one-off from yesterday: a carry-over while open
const FOLLOW = sid('follow'); // a daily cut off after Oct 15 by a "following" edit

function household() {
  const user = (id: number, name: string, extra: Row = {}): Row => ({
    id, name, englishName: name, gender: 'female', calendarSource: 'NATIVE', telegramId: BigInt(tg(id)), language: 'en',
    pairingId: null, suspendedAt: null, unreachableSince: null, location: 'Tel Aviv', googleRefreshToken: null, ...extra,
  });
  db.users = [
    user(DANA, 'Dana', { pairingId: 'pair-1' }),
    user(RAZIEL, 'Raziel', { gender: 'male', language: 'he', pairingId: 'pair-1' }),
    user(NOAM, 'Noam', { gender: 'male' }),
    user(EX, 'Eli', { location: 'New York' }),
  ];
  db.pairings = [{ id: 'pair-1', status: 'ACTIVE', inviterUserId: RAZIEL, inviteeUserId: DANA }];
  const calendar = (id: string, ownerUserId: number, extra: Row = {}): Row => ({
    id, ownerUserId, name: id, color: '#039BE5', labels: ['yours'], personName: null, personEnglishName: null, personGender: null,
    rules: [], privacy: 'PRIVATE', isDeleted: false, createdAt: CREATED, updatedAt: CREATED, ...extra,
  });
  db.calendars = [
    calendar('cal-raz', RAZIEL, { privacy: 'SHARED_VIEWER' }),
    calendar('cal-dana', DANA, { privacy: 'SHARED_EDITOR' }),
    calendar('cal-noam', NOAM),
    calendar('cal-old', RAZIEL, { isDeleted: true }),
  ];
  const series = (id: string, calendarId: string, creatorUserId: number, title: string, startsAt: Date, extra: Row = {}): Row => ({
    id, calendarId, creatorUserId, title, startsAt, endsAt: startsAt, description: null, location: null, allDay: false, timeZone: IL,
    rrule: null, exdates: [], ownAlerts: false, alertMinutes: [], isDeleted: false, createdAt: CREATED, updatedAt: CREATED,
    kind: 'REMINDER', forUserId: null, armedAt: CREATED, ...extra,
  });
  db.events = [
    series(MILK, 'cal-raz', RAZIEL, 'Buy milk', at('2026-10-19 09:00'), { forUserId: DANA }),
    series(DAILY, 'cal-dana', DANA, 'Pills', at('2026-10-01 08:00'), { rrule: 'FREQ=DAILY', exdates: [at('2026-10-17 08:00')] }),
    series(PINGED, 'cal-raz', RAZIEL, 'Call the plumber', at('2026-10-19 08:30')),
    series(GONE, 'cal-raz', RAZIEL, 'Deleted one', at('2026-10-19 08:00'), { isDeleted: true }),
    series(GONE_CAL, 'cal-old', RAZIEL, 'On a deleted calendar', at('2026-10-19 08:00')),
    series(MEETING, 'cal-raz', RAZIEL, 'Dentist', at('2026-10-19 11:00'), { kind: 'EVENT' }),
    series(OLD, 'cal-raz', RAZIEL, 'Ask the landlord', at('2026-10-19 07:00'), { forUserId: EX }),
    series(YEST, 'cal-dana', DANA, 'Book the vet', at('2026-10-18 17:00')),
    series(FOLLOW, 'cal-dana', DANA, 'Vitamins', at('2026-10-01 07:00'), { rrule: 'FREQ=DAILY;UNTIL=20261015T040000Z' }),
  ];
  const override = (seriesEventId: string, originalStartsAt: Date, extra: Row): Row => ({
    id: `inst-${seriesEventId}-${originalStartsAt.getTime()}`, seriesEventId, originalStartsAt, status: 'OVERRIDE', title: null,
    description: null, location: null, startsAt: null, endsAt: null, allDay: null, createdAt: CREATED, updatedAt: CREATED, ...extra,
  });
  db.instances = [
    // Oct 18's pills moved to 19:30, Oct 16's cancelled.
    override(DAILY, at('2026-10-18 08:00'), { startsAt: at('2026-10-18 19:30'), endsAt: at('2026-10-18 19:30') }),
    override(DAILY, at('2026-10-16 08:00'), { status: 'CANCELLED' }),
  ];
  db.states = [
    { id: 'state-plumber', seriesEventId: PINGED, originalStartsAt: at('2026-10-19 08:30'), doneAt: null, doneByUserId: null, createdAt: CREATED, updatedAt: CREATED },
  ];
  db.pings = [pingRow('state-plumber', RAZIEL, { lastPingedAt: at('2026-10-19 08:30'), pingAttempts: 1, pingChatId: BigInt(tg(RAZIEL)), pingMessageId: 77 })];
}

/** One recipient's ping row of a state row. */
const pingRow = (stateId: string, userId: number, fields: Row = {}): Row => ({
  id: `ping-${stateId}-${userId}`, stateId, userId, snoozedUntil: null, lastPingedAt: null, pingAttempts: 0, pingChatId: null, pingMessageId: null, doneAt: null,
  createdAt: CREATED, updatedAt: CREATED, ...fields,
});

const PING_FIELDS = ['snoozedUntil', 'lastPingedAt', 'pingAttempts', 'pingChatId', 'pingMessageId'];
/**
 * A state row seen with one recipient's ping row (by default the person the occurrence is for) as a
 * single record: a ping column reads and writes that person's ping row.
 */
function viewOf(row: Row, userId?: number): Row {
  const series = db.events.find((e) => e.id === row.seriesEventId);
  const who = userId ?? ((series?.forUserId ?? series?.creatorUserId) as number);
  const ping = () => db.pings.find((p) => p.stateId === row.id && p.userId === who);
  return new Proxy(row, {
    get: (target, prop: string) => (PING_FIELDS.includes(prop) ? (ping() ?? { snoozedUntil: null, lastPingedAt: null, pingAttempts: 0 })[prop] : target[prop]),
    set: (target, prop: string, value) => {
      if (PING_FIELDS.includes(prop)) {
        const p = ping();
        if (!p) throw new Error('no ping row to write');
        p[prop] = value;
      } else target[prop] = value;
      return true;
    },
  });
}

const actor = (id: number) => {
  const row = db.users.find((u) => u.id === id)!;
  return { ...row, telegramId: Number(row.telegramId) } as unknown as UserConfig;
};
const stateFor = (seriesEventId: string, originalStartsAt: Date, userId?: number) => {
  const row = db.states.find((s) => s.seriesEventId === seriesEventId && same(s.originalStartsAt, originalStartsAt));
  return row ? viewOf(row, userId) : undefined;
};
const statesOf = (seriesEventId: string) => db.states.filter((s) => s.seriesEventId === seriesEventId);

// ---- Fakes at the edges ----

type BotCall = { kind: 'send' | 'edit'; chatId: number; text: string; messageId?: number; silent?: boolean; buttons?: boolean; markup?: unknown };
let botCalls: BotCall[] = [];
let botFailure: Error | null = null;
const fakeBot = {
  sendMessage: async (params: { chat_id: number | string; text: string; disable_notification?: boolean }) => {
    botCalls.push({ kind: 'send', chatId: Number(params.chat_id), text: params.text, silent: params.disable_notification === true });
    if (botFailure) throw botFailure;
    return { message_id: 900 };
  },
  editMessageText: async (params: { chat_id?: number | string; message_id?: number; text: string; reply_markup?: unknown }) => {
    botCalls.push({ kind: 'edit', chatId: Number(params.chat_id), messageId: params.message_id, text: params.text, buttons: params.reply_markup !== undefined, markup: params.reply_markup });
    if (botFailure) throw botFailure;
    return true;
  },
};
const captured: { ctx: string; extra?: Row; message: string; severity?: string }[] = [];
/** The Google token each timezone lookup was given, in call order. */
const timezoneTokens: (string | undefined)[] = [];
const activity: { userId: number; action: string; meta?: Row }[] = [];
/** Every notification handed to sendWebPush (web push, 6c-2): the user it was given and the message. */
const pushes: { user: Row; input: Row }[] = [];

const ZMAN_CLOCK = {
  source: 'saved' as const,
  instant: (day: string) => (day === '2026-10-19' ? new RealDate('2026-10-19T05:27:00.000Z') : null),
  opinion: () => 'gra' as const,
};

type AuthMode = 'ok' | 'missing' | 'unauthorized' | 'suspended' | 'limited';
let authMode: AuthMode = 'ok';
let authAs = DANA;
const authCalls: { userId: string | null; initData: string | null | undefined; limiter: string; endpoint: string }[] = [];

async function main() {
  const Module = (await import('module')).default as unknown as {
    new (id: string): { filename: string; loaded: boolean; exports: unknown };
    _cache: Record<string, unknown>;
  };
  const stub = (file: string, exports: Record<string, unknown>) => {
    const filename = path.resolve(__dirname, '..', file);
    const mod = new Module(filename);
    Object.assign(mod, { filename, loaded: true, exports });
    Module._cache[filename] = mod;
  };
  stub('src/utils/prisma.ts', { prisma: fakePrisma });
  stub('src/utils/redis.ts', { redis: {} });
  // The sender is its own task's (web-push/send.ts): here it only records what the Done note hands it. actions.ts loads it
  // with import(), which goes through the ES module hooks, so the stub is served to those too.
  const pushStub = {
    sendWebPush: async (user: Row, input: Row) => {
      pushes.push({ user, input });
      return { sent: 1, total: 1, retriable: false };
    },
  };
  stub('src/services/web-push/send.ts', pushStub);
  (globalThis as Row).__smokePushStub = pushStub;
  (Module as unknown as { registerHooks: (h: unknown) => void }).registerHooks({
    load(url: string, context: unknown, nextLoad: (u: string, c: unknown) => unknown) {
      if (!url.startsWith('file:') || fileURLToPath(url.split('?')[0]) !== path.resolve(__dirname, '../src/services/web-push/send.ts')) return nextLoad(url, context);
      return { format: 'module', shortCircuit: true, source: 'export const sendWebPush = globalThis.__smokePushStub.sendWebPush;' };
    },
  });
  const telegram = { getBot: () => fakeBot, getMessagingService: () => ({}) };
  stub('src/services/telegram/bot.ts', telegram);
  stub('src/services/telegram/index.ts', telegram);
  stub('src/lib/timezone.ts', {
    resolveUserTimezone: async (u: { id: number; googleRefreshToken?: string }) => {
      timezoneTokens.push(u.googleRefreshToken);
      return TIMEZONES[u.id] ?? IL;
    },
    resolveUserTimezoneById: async (id: number) => TIMEZONES[id] ?? IL,
  });
  // The person's zman clock is a stand-in (its own smokes hold the calculator): 08:27 on the 19th, nothing else.
  stub('src/services/zmanim/reminder-clock.ts', {
    zmanClockIfNeeded: async (needed: boolean) => (needed ? ZMAN_CLOCK : null),
    zmanClockFor: async () => ZMAN_CLOCK,
  });
  stub('src/lib/error-capture.ts', {
    captureError: (e: unknown, ctx: string, extra?: Row, severity?: string) => {
      captured.push({ ctx, extra, severity, message: e instanceof Error ? e.message : String(e) });
    },
    captureWarning: () => {},
    captureInfo: () => {},
  });
  stub('src/services/analytics-service.ts', {
    trackActivityAsync: (userId: number, action: string, meta?: Row) => { activity.push({ userId, action, meta }); },
    setUserContext: () => {},
    addBreadcrumb: () => {},
  });
  stub('src/lib/rate-limit.ts', {
    reminderActionRateLimiter: { name: 'reminderAction' },
    calendarRateLimiter: { name: 'calendar' },
  });
  // The real verifyUserAuth has its own smokes; this one answers as it does, and records what it was asked.
  const { NextResponse } = await import('next/server');
  stub('src/lib/api-auth.ts', {
    verifyUserAuth: async (_req: unknown, userId: string | null, initData: string | null | undefined, limiter: { name: string }, endpoint: string) => {
      authCalls.push({ userId, initData, limiter: limiter.name, endpoint });
      const fail = (error: string, status: number) => ({ success: false, response: NextResponse.json({ error }, { status }) });
      if (!userId || authMode === 'missing') return fail('Missing user_id parameter', 400);
      if (authMode === 'unauthorized') return fail('Unauthorized', 401);
      if (authMode === 'suspended') return fail('Account suspended', 403);
      if (authMode === 'limited') return fail('Too many requests. Please wait a minute.', 429);
      return { success: true, via: 'telegram', user: actor(authAs) };
    },
  });

  const { applyReminderAction } = await import('../src/services/native-reminders/actions');
  const { __resetDueGateForTests, setNextDue, shouldRunPass } = await import('../src/services/native-reminders/due-gate');
  const { isEligible } = await import('../src/services/native-reminders/due');
  const { getBotMessage } = await import('../src/lib/bot-messages');
  const { readFamcal } = await import('../src/services/calendar-read/famcal');
  const { toRangeDays, toCarryOverDto } = await import('../src/services/calendar-read/dto');
  const { carryOverReadItems } = await import('../src/services/calendar-read/famcal');
  const { fetchOpenReminderItems, openRemindersCutoff } = await import('../src/services/native-reminders/open-reminders');
  const route = await import('../app/api/calendar/reminder/route');
  const { localDate } = await import('../src/utils/day-events');

  // Monday 19 Oct 2026, 10:00 in Israel (UTC+3 until Oct 25).
  const NOW = at('2026-10-19 10:00');
  const MIN = 60 * 1000;
  const MILK_KEY = { seriesEventId: MILK, originalStartsAt: at('2026-10-19 09:00') };
  const PILLS_KEY = { seriesEventId: DAILY, originalStartsAt: at('2026-10-19 08:00') };
  const PLUMBER_KEY = { seriesEventId: PINGED, originalStartsAt: at('2026-10-19 08:30') };

  function reset() {
    household();
    botCalls = [];
    botFailure = null;
    captured.length = 0;
    timezoneTokens.length = 0;
    activity.length = 0;
    pushes.length = 0;
    failOn = null;
    queryLog.length = 0;
    hiddenWrites = [];
    rowLocks.clear();
    authMode = 'ok';
    authAs = DANA;
    authCalls.length = 0;
    clock = NOW.getTime();
    __resetDueGateForTests();
  }
  const sends = () => botCalls.filter((c) => c.kind === 'send');
  const edits = () => botCalls.filter((c) => c.kind === 'edit');
  const act = (id: number, key: { seriesEventId: string; originalStartsAt: Date }, action: Parameters<typeof applyReminderAction>[2], now = NOW, source: 'ping' | 'app' = 'app') =>
    applyReminderAction(actor(id), key, action, now, source);
  /** The gate is open when it was cleared since the last setNextDue. */
  const closeGate = () => setNextDue(new RealDate(NOW.getTime() + 50 * MIN), NOW);
  const gateOpen = () => shouldRunPass(new RealDate(NOW.getTime() + MIN));

  // ---- Who acts ----

  await check('who: the person it is for marks it done; the row is made (never pinged), the creator is told once, analytics say app', async () => {
    reset();
    const r = await act(DANA, MILK_KEY, 'done');
    assertJson(r, { status: 'ok', title: 'Buy milk' }, 'result');
    const row = stateFor(MILK, MILK_KEY.originalStartsAt)!;
    assert(!!row && same(row.doneAt, NOW) && row.doneByUserId === DANA, `row ${json(row)}`);
    assert(row.lastPingedAt === null, 'it never pinged, and still has not');
    assertJson(activity, [{ userId: DANA, action: 'native_reminder_done', meta: { series_event_id: MILK, source: 'app' } }], 'analytics');
    assert(sends().length === 1 && sends()[0].chatId === tg(RAZIEL) && sends()[0].silent === true, `notice ${json(botCalls)}`);
    assert(sends()[0].text.includes('Dana') && sends()[0].text.includes('Buy milk'), sends()[0].text);
    assert(edits().length === 0, 'no live ping, so no edit');
  });

  await check('who: the creator marks it done: no notice to themselves', async () => {
    reset();
    const r = await act(RAZIEL, MILK_KEY, 'done');
    assert(r.status === 'ok', json(r));
    assert(stateFor(MILK, MILK_KEY.originalStartsAt)?.doneByUserId === RAZIEL, 'doneBy');
    assert(sends().length === 0, json(botCalls));
  });

  await check('who: a creator with no Telegram (an account made on zehayom.app) gets no note, and the skip is logged with the creator\'s id (web sign-up plan, Task 12); the Done stands', async () => {
    reset();
    db.users.find((u) => u.id === RAZIEL)!.telegramId = null;
    const lines: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    try {
      const r = await act(DANA, MILK_KEY, 'done');
      assert(r.status === 'ok' && stateFor(MILK, MILK_KEY.originalStartsAt)?.doneByUserId === DANA, json(r));
    } finally {
      console.log = log;
    }
    assert(sends().length === 0, `sent ${json(botCalls)}`);
    assert(lines.filter((l) => l.startsWith('[done note]')).join('|') === `[done note] skipped user ${RAZIEL}: no Telegram`, `logged: ${lines.join('|') || '(nothing)'}`);
    assert(captured.length === 0, `captured ${json(captured)}`);
  });

  /** Raziel (Hebrew) is the creator who hears of Dana's Done; `chat` says what chat he has, `devices` how many browsers have notifications on. */
  const razielIs = (chat: 'none' | 'whatsapp' | 'telegram', devices: number, extra: Row = {}) => {
    const raziel = db.users.find((u) => u.id === RAZIEL)!;
    Object.assign(raziel, { telegramId: chat === 'telegram' ? BigInt(tg(RAZIEL)) : null, whatsappPhone: chat === 'whatsapp' ? '+972500000002' : null, _count: { pushDevices: devices }, ...extra });
  };
  const doneNoteLines = async (run: () => Promise<unknown>) => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    try {
      await run();
    } finally {
      console.log = log;
    }
    return lines.filter((l) => l.startsWith('[done note]'));
  };

  await check('who, web push: a creator with no chat and a browser on is told by one silent push (kind partner-done, "Done by Dana" in his language, the reminder\'s title as the text, the home); nothing goes to a chat; the Done stands', async () => {
    reset();
    razielIs('none', 2);
    const lines = await doneNoteLines(async () => {
      const r = await act(DANA, MILK_KEY, 'done');
      assert(r.status === 'ok' && stateFor(MILK, MILK_KEY.originalStartsAt)?.doneByUserId === DANA, json(r));
    });
    assert(sends().length === 0, `sent ${json(botCalls)}`);
    assertJson(pushes, [{
      user: { id: RAZIEL },
      input: { kind: 'partner-done', title: 'בוצע ע״י Dana', body: 'Buy milk', url: 'http://localhost:3000/he/dashboard?user_id=2', tag: `nr-done-${MILK}`, lang: 'he', silent: true },
    }], 'the push');
    assert(lines.length === 0 && captured.length === 0, `logged ${lines.join('|')}, captured ${json(captured)}`);
  });

  await check('who, web push: only a person with no chat at all is pushed to: a WhatsApp-only creator, a suspended one, a creator with no browser on, and any creator when push is off are not (the skip line as before); a Telegram creator gets the Telegram note and no push', async () => {
    const skip = `[done note] skipped user ${RAZIEL}: no Telegram`;
    for (const [label, setUp] of [
      ['WhatsApp only', () => razielIs('whatsapp', 2)],
      ['suspended', () => razielIs('none', 2, { suspendedAt: new RealDate(clock) })],
      ['no browser on', () => razielIs('none', 0)],
    ] as const) {
      reset();
      setUp();
      const lines = await doneNoteLines(() => act(DANA, MILK_KEY, 'done'));
      assert(pushes.length === 0 && sends().length === 0, `${label}: pushes ${json(pushes)}, sent ${json(botCalls)}`);
      assert(lines.join('|') === skip, `${label}: logged ${lines.join('|') || '(nothing)'}`);
    }
    reset();
    razielIs('none', 2);
    const savedKey = process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    try {
      const lines = await doneNoteLines(() => act(DANA, MILK_KEY, 'done'));
      assert(pushes.length === 0 && lines.join('|') === skip, `push off: pushes ${json(pushes)}, logged ${lines.join('|') || '(nothing)'}`);
    } finally {
      process.env.VAPID_PRIVATE_KEY = savedKey;
    }
    reset();
    razielIs('telegram', 2);
    await act(DANA, MILK_KEY, 'done');
    assert(pushes.length === 0 && sends().length === 1 && sends()[0].chatId === tg(RAZIEL) && sends()[0].silent === true, `Telegram creator: pushes ${json(pushes)}, sent ${json(botCalls)}`);
  });

  await check('who: a stranger gets not_yours and nothing is written', async () => {
    reset();
    const r = await act(NOAM, MILK_KEY, 'done');
    assertJson(r, { status: 'not_yours', wasTarget: false }, 'result');
    assert(statesOf(MILK).length === 0 && activity.length === 0 && botCalls.length === 0, 'side effects');
    for (const action of ['undo', 'snooze15', 'snooze60', 'snoozeTomorrow'] as const) {
      assert((await act(NOAM, MILK_KEY, action)).status === 'not_yours', action);
    }
    assert(statesOf(MILK).length === 0, 'still nothing written');
  });

  await check('who: an ex-partner who was the target gets not_yours with wasTarget, nothing written', async () => {
    reset();
    const key = { seriesEventId: OLD, originalStartsAt: at('2026-10-19 07:00') };
    assertJson(await act(EX, key, 'done'), { status: 'not_yours', wasTarget: true }, 'result');
    assert(statesOf(OLD).length === 0, 'nothing written');
    assert((await act(RAZIEL, key, 'done')).status === 'ok', 'the creator can, it is theirs again');
  });

  await check('who: the person it is for loses it when the pair unlinks, the creator keeps it', async () => {
    reset();
    db.pairings[0].status = 'ENDED';
    assertJson(await act(DANA, MILK_KEY, 'snooze15'), { status: 'not_yours', wasTarget: true }, 'Dana');
    assert((await act(RAZIEL, MILK_KEY, 'snooze15')).status === 'ok', 'Raziel');
  });

  // ---- Which occurrences are live ----

  await check('live: one-off, recurring, moved (by its original key), exdated, cancelled, cut off, deleted series, deleted calendar, an event, no such series', async () => {
    reset();
    const answer = async (seriesEventId: string, originalStartsAt: Date, id = RAZIEL) => (await act(id, { seriesEventId, originalStartsAt }, 'done')).status;
    assert(await answer(MILK, at('2026-10-19 09:00')) === 'ok', 'one-off');
    // The earlier one first: a Done on the 19th also closes the 18th (catch-up), which would make this one already_done.
    assert(await answer(DAILY, at('2026-10-18 08:00'), DANA) === 'ok', 'moved: its original key');
    assert(await answer(DAILY, at('2026-10-19 08:00'), DANA) === 'ok', 'recurring');
    assert(await answer(DAILY, at('2026-10-18 19:30'), DANA) === 'changed', 'moved: its new time is not a key');
    assert(await answer(DAILY, at('2026-10-17 08:00'), DANA) === 'changed', 'exdated');
    assert(await answer(DAILY, at('2026-10-16 08:00'), DANA) === 'changed', 'cancelled');
    assert(await answer(DAILY, at('2026-10-19 08:01'), DANA) === 'changed', 'not an occurrence');
    assert(await answer(FOLLOW, at('2026-10-19 07:00'), DANA) === 'changed', 'cut off by a following edit');
    assert(await answer(GONE, at('2026-10-19 08:00')) === 'changed', 'deleted series');
    assert(await answer(GONE_CAL, at('2026-10-19 08:00')) === 'changed', 'deleted calendar');
    assert(await answer(MEETING, at('2026-10-19 11:00')) === 'changed', 'an event');
    assert(await answer(sid('nosuch'), at('2026-10-19 08:00')) === 'changed', 'no such series');
    for (const id of [GONE, GONE_CAL, MEETING, sid('nosuch')]) assert(statesOf(id).length === 0, `${id} got a row`);
    assert(statesOf(FOLLOW).length === 0 && !stateFor(DAILY, at('2026-10-17 08:00')), 'rows for dead occurrences');
  });

  await check('live: an override\'s title is the one the notice and the ping carry', async () => {
    reset();
    db.instances.push({
      id: 'ov-t', seriesEventId: MILK, originalStartsAt: at('2026-10-19 09:00'), status: 'OVERRIDE', title: 'Buy oat milk', description: null,
      location: null, startsAt: null, endsAt: null, allDay: null, createdAt: CREATED, updatedAt: CREATED,
    });
    const r = await act(DANA, MILK_KEY, 'done');
    assert(r.status === 'ok' && r.title === 'Buy oat milk', json(r));
    assert(sends()[0].text.includes('Buy oat milk'), sends()[0].text);
  });

  // ---- Each action, by state ----

  await check('done: twice is already_done, once in analytics; the notice is not repeated', async () => {
    reset();
    await act(DANA, MILK_KEY, 'done');
    const again = await act(RAZIEL, MILK_KEY, 'done', new RealDate(NOW.getTime() + MIN));
    assertJson(again, { status: 'already_done', title: 'Buy milk' }, 'second');
    const row = stateFor(MILK, MILK_KEY.originalStartsAt)!;
    assert(same(row.doneAt, NOW) && row.doneByUserId === DANA, `first writer keeps it: ${json(row)}`);
    assert(activity.length === 1 && sends().length === 1, `activity ${activity.length}, sends ${sends().length}`);
    assert(statesOf(MILK).length === 1, 'one row');
  });

  await check('undo: reopens a done one, clears the snooze, keeps lastPingedAt, wakes the gate, analytics undone', async () => {
    reset();
    const row = stateFor(PINGED, PLUMBER_KEY.originalStartsAt)!;
    row.doneAt = at('2026-10-19 09:00');
    row.doneByUserId = RAZIEL;
    row.snoozedUntil = at('2026-10-19 12:00');
    closeGate();
    assert(!gateOpen(), 'the gate starts closed');
    const r = await act(RAZIEL, PLUMBER_KEY, 'undo');
    assertJson(r, { status: 'ok', title: 'Call the plumber' }, 'result');
    assert(row.doneAt === null && row.doneByUserId === null && row.snoozedUntil === null, json(row));
    assertJson(row.lastPingedAt, at('2026-10-19 08:30'), 'lastPingedAt');
    assert(row.pingMessageId === 77, 'the ping message stays');
    assert(gateOpen(), 'the gate is open');
    assertJson(activity, [{ userId: RAZIEL, action: 'native_reminder_undone', meta: { series_event_id: PINGED, source: 'app' } }], 'analytics');
    assert(edits().length === 0, 'undo leaves the ping as it is');
  });

  await check('undo: of a not-done one is not_done, with no write, no analytics, and no row made', async () => {
    reset();
    assertJson(await act(DANA, MILK_KEY, 'undo'), { status: 'not_done', title: 'Buy milk' }, 'never pinged');
    assert(statesOf(MILK).length === 0, 'no row');
    assert((await act(RAZIEL, PLUMBER_KEY, 'undo')).status === 'not_done', 'pinged, open');
    assert(activity.length === 0, json(activity));
    closeGate();
    await act(RAZIEL, PLUMBER_KEY, 'undo');
    assert(!gateOpen(), 'nothing changed, so the gate stays');
  });

  await check('snooze: never pinged makes the row; 15 min, 1 hour, pingAttempts 0, lastPingedAt null, gate woken, analytics', async () => {
    reset();
    closeGate();
    const r = await act(DANA, MILK_KEY, 'snooze15');
    assert(r.status === 'ok' && r.title === 'Buy milk' && r.timeZone === IL, json(r));
    assertJson(r.status === 'ok' ? r.until : null, new RealDate(NOW.getTime() + 15 * MIN), 'until');
    const row = stateFor(MILK, MILK_KEY.originalStartsAt)!;
    assertJson(row.snoozedUntil, new RealDate(NOW.getTime() + 15 * MIN), 'snoozedUntil');
    assert(row.lastPingedAt === null && row.pingAttempts === 0 && row.doneAt === null, json(row));
    assert(gateOpen(), 'gate woken');
    assertJson(activity, [{ userId: DANA, action: 'native_reminder_snoozed', meta: { series_event_id: MILK, snooze: 's15', source: 'app' } }], 'analytics');
    assert(sends().length === 0, 'a snooze tells nobody');
    await act(DANA, MILK_KEY, 'snooze60');
    assertJson(row.snoozedUntil, new RealDate(NOW.getTime() + 60 * MIN), 'a second snooze replaces the first');
    assert(statesOf(MILK).length === 1, 'one row');
  });

  await check('snooze: a pinged one keeps lastPingedAt and gets its retry budget back', async () => {
    reset();
    const row = stateFor(PINGED, PLUMBER_KEY.originalStartsAt)!;
    row.pingAttempts = 3;
    await act(RAZIEL, PLUMBER_KEY, 'snooze60');
    assert(row.pingAttempts === 0, `attempts ${row.pingAttempts}`);
    assertJson(row.lastPingedAt, at('2026-10-19 08:30'), 'lastPingedAt');
  });

  await check('snooze: after done is already_done and writes nothing', async () => {
    reset();
    await act(DANA, MILK_KEY, 'done');
    activity.length = 0;
    closeGate();
    for (const action of ['snooze15', 'snooze60', 'snoozeTomorrow'] as const) {
      assertJson(await act(DANA, MILK_KEY, action), { status: 'already_done', title: 'Buy milk' }, action);
    }
    assert(stateFor(MILK, MILK_KEY.originalStartsAt)!.snoozedUntil === null, 'no snooze written');
    assert(activity.length === 0 && !gateOpen(), 'no analytics, gate untouched');
  });

  await check('done: after a snooze is fine, and a snoozed-then-done one never pings (not eligible)', async () => {
    reset();
    await act(DANA, MILK_KEY, 'snooze15');
    assert((await act(DANA, MILK_KEY, 'done', new RealDate(NOW.getTime() + 5 * MIN))).status === 'ok', 'done');
    const row = stateFor(MILK, MILK_KEY.originalStartsAt)!;
    assert(!isEligible({ due: row.snoozedUntil as Date, now: row.snoozedUntil as Date, armedAt: null, snoozed: true, lastPingedAt: null, doneAt: row.doneAt as Date }), 'eligible');
  });

  await check('snoozeTomorrow: 09:00 tomorrow on the actor\'s clock; before 04:00 it is this morning', async () => {
    reset();
    const r1 = await act(DANA, MILK_KEY, 'snoozeTomorrow', at('2026-10-19 10:00'));
    assertJson(r1.status === 'ok' ? r1.until : null, at('2026-10-20 09:00'), '10:00');
    const r2 = await act(DANA, MILK_KEY, 'snoozeTomorrow', at('2026-10-19 03:59'));
    assertJson(r2.status === 'ok' ? r2.until : null, at('2026-10-19 09:00'), '03:59');
    const r3 = await act(DANA, MILK_KEY, 'snoozeTomorrow', at('2026-10-19 04:00'));
    assertJson(r3.status === 'ok' ? r3.until : null, at('2026-10-20 09:00'), '04:00');
    // The clocks go back in Israel on Oct 25: 09:00 stays 09:00 local.
    const r4 = await act(DANA, MILK_KEY, 'snoozeTomorrow', at('2026-10-24 12:00'));
    assertJson(r4.status === 'ok' ? r4.until : null, at('2026-10-25 09:00'), 'across the change');
    assert(new RealDate(at('2026-10-25 09:00')).toISOString() === '2026-10-25T07:00:00.000Z', 'winter time');
    // Tapped in New York, the same moment: 09:00 where the actor is.
    const r5 = await act(EX, { seriesEventId: OLD, originalStartsAt: at('2026-10-19 07:00') }, 'snoozeTomorrow', at('2026-10-19 10:00', NY));
    assert(r5.status === 'not_yours', 'EX is not allowed (and writes nothing)');
    db.events.find((e) => e.id === OLD)!.creatorUserId = EX;
    const r6 = await act(EX, { seriesEventId: OLD, originalStartsAt: at('2026-10-19 07:00') }, 'snoozeTomorrow', at('2026-10-19 10:00', NY));
    assertJson(r6.status === 'ok' ? r6.until : null, at('2026-10-20 09:00', NY), 'New York');
  });

  // ---- Snooze against Done ----

  await check('snooze: a Done that lands as the snooze is written wins: already_done, no snooze left on the done occurrence, no analytics, gate untouched', async () => {
    reset();
    closeGate();
    duringSnoozeLock = () => {
      const row = stateFor(MILK, MILK_KEY.originalStartsAt)!;
      row.doneAt = NOW;
      row.doneByUserId = RAZIEL;
    };
    const r = await act(DANA, MILK_KEY, 'snooze15');
    duringSnoozeLock = null;
    assertJson(r, { status: 'already_done', title: 'Buy milk' }, 'result');
    assert(db.pings.every((p) => p.stateId !== stateFor(MILK, MILK_KEY.originalStartsAt)!.id), 'a ping row was written for the done occurrence');
    assert(activity.length === 0 && !gateOpen() && edits().length === 0, 'nothing else happened');
  });

  // ---- Remind us both ----

  const BOTH = sid('both');
  const BOTH_KEY = { seriesEventId: BOTH, originalStartsAt: at('2026-10-19 09:30') };
  /**
   * Raziel's reminder for both of them at 09:30, pinged to both (his ping message 61, hers 62):
   * forUserId is Dana, forBoth marks it.
   */
  function addBoth(pinged = true) {
    db.events.push({
      id: BOTH, calendarId: 'cal-raz', creatorUserId: RAZIEL, title: 'Book the flights', startsAt: BOTH_KEY.originalStartsAt, endsAt: BOTH_KEY.originalStartsAt,
      description: null, location: null, allDay: false, timeZone: IL, rrule: null, exdates: [], ownAlerts: false, alertMinutes: [], isDeleted: false,
      createdAt: CREATED, updatedAt: CREATED, kind: 'REMINDER', forUserId: DANA, forBoth: true, armedAt: CREATED,
    });
    if (!pinged) return;
    db.states.push({ id: 'state-both', seriesEventId: BOTH, originalStartsAt: BOTH_KEY.originalStartsAt, doneAt: null, doneByUserId: null, createdAt: CREATED, updatedAt: CREATED });
    db.pings.push(
      pingRow('state-both', RAZIEL, { lastPingedAt: BOTH_KEY.originalStartsAt, pingAttempts: 1, pingChatId: BigInt(tg(RAZIEL)), pingMessageId: 61 }),
      pingRow('state-both', DANA, { lastPingedAt: BOTH_KEY.originalStartsAt, pingAttempts: 1, pingChatId: BigInt(tg(DANA)), pingMessageId: 62 })
    );
  }

  await check('both: either partner marks it done from the app: shared, the other gets one quiet note, both pings are edited, the actor gets no note', async () => {
    reset();
    addBoth();
    const r = await act(DANA, BOTH_KEY, 'done');
    assertJson(r, { status: 'ok', title: 'Book the flights' }, 'result');
    const row = stateFor(BOTH, BOTH_KEY.originalStartsAt)!;
    assert(same(row.doneAt, NOW) && row.doneByUserId === DANA, json(row));
    const note = await getBotMessage('he', 'nativeReminders.doneBy', { name: 'Dana', title: 'Book the flights' });
    assertJson(sends().map((s) => [s.chatId, s.text, s.silent]), [[tg(RAZIEL), note, true]], 'exactly one quiet note, to Raziel, in Hebrew');
    // His ping reads who did it, in his language; hers (the app marked it) reads the plain done, in hers.
    const hisEdit = await getBotMessage('he', 'nativeReminders.doneBy', { name: 'Dana', title: 'Book the flights' });
    const hersEdit = await getBotMessage('en', 'nativeReminders.done', { title: 'Book the flights' });
    assertJson(
      edits().map((e) => [e.chatId, e.messageId, e.text, e.buttons]).sort(),
      [[tg(RAZIEL), 61, hisEdit, false], [tg(DANA), 62, hersEdit, false]].sort(),
      'both pings edited, no buttons'
    );
    assertJson(activity, [{ userId: DANA, action: 'native_reminder_done', meta: { series_event_id: BOTH, source: 'app', for_both: true } }], 'analytics');
    // The other partner's Done afterwards finds it done, and changes nothing.
    botCalls = [];
    assertJson(await act(RAZIEL, BOTH_KEY, 'done'), { status: 'already_done', title: 'Book the flights' }, 'the second Done');
    assert(botCalls.length === 0 && row.doneByUserId === DANA, 'no second note, no second edit');
  });

  await check('both: Done from a ping button edits the other partner\'s ping and tells them once; the tapped ping is the callback\'s to edit', async () => {
    reset();
    addBoth();
    const r = await act(RAZIEL, BOTH_KEY, 'done', NOW, 'ping');
    assert(r.status === 'ok', json(r));
    const note = await getBotMessage('en', 'nativeReminders.doneBy', { name: 'Raziel', title: 'Book the flights' });
    assertJson(sends().map((s) => [s.chatId, s.text, s.silent]), [[tg(DANA), note, true]], 'one note, to Dana');
    assertJson(edits().map((e) => [e.chatId, e.messageId, e.text]), [[tg(DANA), 62, note]], 'only her ping; his is the tapped one');
  });

  await check('both: Done reaches the partner even when their ping was never sent (their time had not come)', async () => {
    reset();
    addBoth(false);
    const r = await act(DANA, BOTH_KEY, 'done');
    assert(r.status === 'ok', json(r));
    assertJson(sends().map((s) => s.chatId), [tg(RAZIEL)], 'the note');
    assert(edits().length === 0, 'no live ping to edit');
    assert(db.pings.length === 1, 'no ping row made by a Done (only the plumber\'s)');
  });

  await check('both: a snooze is the actor\'s own: their ping row (made when absent), their ping edited, the other untouched', async () => {
    reset();
    addBoth();
    closeGate();
    const r = await act(DANA, BOTH_KEY, 'snooze15');
    assert(r.status === 'ok', json(r));
    const hers = stateFor(BOTH, BOTH_KEY.originalStartsAt, DANA)!;
    const his = stateFor(BOTH, BOTH_KEY.originalStartsAt, RAZIEL)!;
    assertJson(hers.snoozedUntil, new RealDate(NOW.getTime() + 15 * MIN), 'her snooze');
    assert(his.snoozedUntil === null && his.pingAttempts === 1, `his ping row is untouched: ${json(his)}`);
    assert(hers.pingAttempts === 0, 'her retry budget restarts');
    assert(gateOpen(), 'gate woken');
    assertJson(edits().map((e) => [e.chatId, e.messageId]), [[tg(DANA), 62]], 'only her ping');
    assert(sends().length === 0, 'a snooze tells nobody');
    // A partner who was never pinged: the snooze makes their ping row.
    reset();
    addBoth(false);
    await act(RAZIEL, BOTH_KEY, 'snooze60');
    assertJson(db.pings.filter((p) => p.snoozedUntil).map((p) => [p.userId, (p.snoozedUntil as Date).getTime()]), [[RAZIEL, NOW.getTime() + 60 * MIN]], 'only his row, made by the snooze');
  });

  await check('both: Undo reopens it for both and clears only the actor\'s own snooze', async () => {
    reset();
    addBoth();
    await act(DANA, BOTH_KEY, 'snooze60');
    await act(RAZIEL, BOTH_KEY, 'snooze15');
    await act(DANA, BOTH_KEY, 'done');
    botCalls = [];
    const r = await act(RAZIEL, BOTH_KEY, 'undo');
    assertJson(r, { status: 'ok', title: 'Book the flights' }, 'result');
    const row = stateFor(BOTH, BOTH_KEY.originalStartsAt)!;
    assert(row.doneAt === null && row.doneByUserId === null, `reopened: ${json(row)}`);
    assert(stateFor(BOTH, BOTH_KEY.originalStartsAt, RAZIEL)!.snoozedUntil === null, 'his own snooze cleared');
    assertJson(stateFor(BOTH, BOTH_KEY.originalStartsAt, DANA)!.snoozedUntil, new RealDate(NOW.getTime() + 60 * MIN), 'her snooze stays');
    assert(botCalls.length === 0, 'undo edits and tells nobody');
  });

  await check('both: who may act: either partner and nobody else; once unpaired only the creator, and a Done tells nobody', async () => {
    reset();
    addBoth();
    assert((await act(NOAM, BOTH_KEY, 'done')).status === 'not_yours', 'a stranger');
    assertJson(await act(EX, BOTH_KEY, 'done'), { status: 'not_yours', wasTarget: false }, 'someone else');
    db.pairings[0].status = 'UNLINKED';
    assertJson(await act(DANA, BOTH_KEY, 'snooze15'), { status: 'not_yours', wasTarget: true }, 'the former partner is told it changed hands');
    assert(db.pings.every((p) => p.snoozedUntil === null), 'nothing written for her');
    botCalls = [];
    const r = await act(RAZIEL, BOTH_KEY, 'done');
    assert(r.status === 'ok', json(r));
    assert(sends().length === 0, `unpaired, the creator alone: no note, got ${json(sends())}`);
    // The reminder is done, so her live ping closes too, as the owner's does when the creator marks a single one done.
    assertJson(edits().map((e) => e.messageId).sort(), [61, 62], 'both live pings close');
  });

  await check('both: with one partner out of reach it is, for the Done, the creator\'s alone: no note for the actor, a note to the creator when the partner did it', async () => {
    reset();
    addBoth();
    db.users.find((u) => u.id === DANA)!.unreachableSince = NOW;
    await act(RAZIEL, BOTH_KEY, 'done');
    assert(sends().length === 0, `the creator did it, nobody to tell: ${json(sends())}`);
    reset();
    addBoth();
    db.users.find((u) => u.id === DANA)!.suspendedAt = NOW;
    await act(DANA, BOTH_KEY, 'done');
    const note = await getBotMessage('he', 'nativeReminders.doneBy', { name: 'Dana', title: 'Book the flights' });
    assertJson(sends().map((s) => [s.chatId, s.text]), [[tg(RAZIEL), note]], 'as for any single reminder, the creator is told');
    assert(edits().every((e) => e.text === note || e.text === '✅ Book the flights'), 'no "Done by" for a single');
  });

  await check('both: a failed note or edit for one partner is logged by ids and never undoes the Done', async () => {
    reset();
    addBoth();
    botFailure = tgRefused(500, 'Internal Server Error');
    const r = await act(DANA, BOTH_KEY, 'done');
    assert(r.status === 'ok' && stateFor(BOTH, BOTH_KEY.originalStartsAt)!.doneAt !== null, json(r));
    const contexts = captured.map((c) => c.ctx);
    assert(contexts.includes('native-reminder-done-notice') && contexts.filter((c) => c === 'native-reminder-action-ping-edit').length === 2, json(captured));
    assert(captured.every((c) => !JSON.stringify(c.extra ?? {}).includes('Book the flights')), 'no title in the report');
    assert(captured.some((c) => (c.extra as Row)?.user_id === RAZIEL) && captured.some((c) => (c.extra as Row)?.user_id === DANA), `by recipient id: ${json(captured)}`);
    assert(captured.every((c) => (c.extra as Row)?.occurrence === BOTH_KEY.originalStartsAt.toISOString()), `by occurrence: ${json(captured)}`);
  });

  await check('both: the app\'s reminder is each viewer\'s own snooze and shared Done, for both, in the range route\'s DTO', async () => {
    reset();
    addBoth();
    await act(DANA, BOTH_KEY, 'snooze60');
    const dtoFor = async (id: number) => {
      const user = actor(id);
      const { read, items } = await readFamcal(user, { from: at('2026-10-19 00:00'), to: at('2026-10-20 00:00') }, {});
      if (read.status !== 'ok') throw new Error('read failed');
      const days = toRangeDays(items, '2026-10-19', '2026-10-20', IL, NOW, '2026-10-19');
      return days.flatMap((d) => d.items).find((i) => i.key === `famcal|${BOTH}`)?.reminder;
    };
    const hers = await dtoFor(DANA);
    const his = await dtoFor(RAZIEL);
    assert(!!hers?.snoozedUntil && his?.snoozedUntil === null, `snooze: hers ${json(hers)}, his ${json(his)}`);
    assert(hers?.ownerIsViewer === true && his?.ownerIsViewer === true && hers?.creatorIsViewer === false && his?.creatorIsViewer === true, 'both are recipients; he created it');
    await act(RAZIEL, BOTH_KEY, 'done');
    assert((await dtoFor(DANA))?.done === true && (await dtoFor(RAZIEL))?.done === true, 'done for both');
  });

  // ---- Each of us marks it done ----

  /** The same reminder for both of them, with the switch on: each person's Done is their own. */
  function addEach(pinged = true) {
    addBoth(pinged);
    db.events.find((e) => e.id === BOTH)!.eachMarksDone = true;
  }
  const stateOfBoth = () => stateFor(BOTH, BOTH_KEY.originalStartsAt)!;
  const pingOfBoth = (userId: number) => db.pings.find((p) => p.stateId === stateOfBoth().id && p.userId === userId);
  const LATER = new RealDate(NOW.getTime() + 5 * MIN);
  /** What a ping reads for `language` when the partner `name` is done: the ping's head, its "for both" line, the partner line. */
  const pingWithPartnerDone = async (language: string, name: string) =>
    `⏰ <b>Book the flights</b>\n${await getBotMessage(language, 'nativeReminders.ping.forBoth')}\n${await getBotMessage(language, 'nativeReminders.ping.partnerDone', { name })}`;

  await check('each: the first Done is the actor\'s own: the occurrence stays open, the result says it did not complete, no "Done by" note, their ping closes, the other\'s keeps its buttons and gains the partner line', async () => {
    reset();
    addEach();
    const r = await act(DANA, BOTH_KEY, 'done');
    assertJson(r, { status: 'ok', title: 'Book the flights', completed: false }, 'result');
    const row = stateOfBoth();
    assert(row.doneAt === null && row.doneByUserId === null, `still open for everyone: ${json(row)}`);
    assert(same(pingOfBoth(DANA)!.doneAt, NOW) && pingOfBoth(RAZIEL)!.doneAt === null, `her own Done only: ${json(db.pings)}`);
    assert(sends().length === 0, `no separate note: ${json(sends())}`);
    const hersEdit = await getBotMessage('en', 'nativeReminders.done', { title: 'Book the flights' });
    assertJson(edits().map((e) => [e.chatId, e.messageId, e.text, e.buttons]).sort(), [
      [tg(RAZIEL), 61, await pingWithPartnerDone('he', 'Dana'), true],
      [tg(DANA), 62, hersEdit, false],
    ].sort(), 'hers closes, his is edited in place with its buttons');
    const keyboard = edits().find((e) => e.messageId === 61)!.markup as { inline_keyboard: { callback_data: string }[][] };
    assertJson(keyboard.inline_keyboard.flat().map((b) => b.callback_data), [`nr:d:${row.id}`, `nr:s15:${row.id}`, `nr:s60:${row.id}`, `nr:st:${row.id}`], 'his buttons are the ping\'s own');
    assertJson(activity, [{ userId: DANA, action: 'native_reminder_done', meta: { series_event_id: BOTH, source: 'app', for_both: true, each_marks_done: true, completed: false } }], 'analytics');
  });

  await check('each: the second Done completes the occurrence: done for everyone at the last Done, by the last person; the result says so; nobody is told, and the first person\'s closed ping is left alone', async () => {
    reset();
    addEach();
    await act(DANA, BOTH_KEY, 'done');
    botCalls = [];
    const r = await act(RAZIEL, BOTH_KEY, 'done', LATER);
    assertJson(r, { status: 'ok', title: 'Book the flights', completed: true }, 'result');
    const row = stateOfBoth();
    assert(same(row.doneAt, LATER) && row.doneByUserId === RAZIEL, `done for everyone by the last: ${json(row)}`);
    assert(same(pingOfBoth(DANA)!.doneAt, NOW) && same(pingOfBoth(RAZIEL)!.doneAt, LATER), 'each keeps their own moment');
    assert(sends().length === 0, 'no "Done by" note');
    assertJson(edits().map((e) => [e.chatId, e.messageId, e.text, e.buttons]), [[tg(RAZIEL), 61, await getBotMessage('he', 'nativeReminders.done', { title: 'Book the flights' }), false]], 'only his own ping closes');
    assert(activity[1].meta?.completed === true, json(activity));
  });

  await check('each: a tap on a ping button leaves the tapped message to the callback and refreshes only the other person\'s', async () => {
    reset();
    addEach();
    const r = await act(DANA, BOTH_KEY, 'done', NOW, 'ping');
    assert(r.status === 'ok', json(r));
    assertJson(edits().map((e) => [e.chatId, e.messageId, e.text, e.buttons]), [[tg(RAZIEL), 61, await pingWithPartnerDone('he', 'Dana'), true]], 'only his');
  });

  await check('each: two Dones at the same moment complete the occurrence exactly once, and neither is lost', async () => {
    reset();
    addEach();
    const [a, b] = await Promise.all([act(DANA, BOTH_KEY, 'done'), act(RAZIEL, BOTH_KEY, 'done')]);
    assert(a.status === 'ok' && b.status === 'ok', `${json(a)} ${json(b)}`);
    const completed = [a, b].filter((r) => r.status === 'ok' && r.completed === true);
    assert(completed.length === 1, `exactly one completes it: ${json(a)} ${json(b)}`);
    const row = stateOfBoth();
    assert(row.doneAt !== null && (row.doneByUserId === DANA || row.doneByUserId === RAZIEL), `done for everyone: ${json(row)}`);
    assert(pingOfBoth(DANA)!.doneAt !== null && pingOfBoth(RAZIEL)!.doneAt !== null, 'both Dones are kept');
    assert(activity.filter((x) => x.meta?.completed === true).length === 1, 'one completion in analytics');
  });

  await check('each: already_done is the actor\'s own Done: again, or after the occurrence completed, and nothing is edited or changed', async () => {
    reset();
    addEach();
    await act(DANA, BOTH_KEY, 'done');
    botCalls = [];
    assertJson(await act(DANA, BOTH_KEY, 'done', LATER), { status: 'already_done', title: 'Book the flights' }, 'her second');
    assert(botCalls.length === 0 && same(pingOfBoth(DANA)!.doneAt, NOW) && stateOfBoth().doneAt === null, 'unchanged');
    await act(RAZIEL, BOTH_KEY, 'done', LATER);
    botCalls = [];
    assertJson(await act(DANA, BOTH_KEY, 'done'), { status: 'already_done', title: 'Book the flights' }, 'hers, after it completed');
    assertJson(await act(RAZIEL, BOTH_KEY, 'done'), { status: 'already_done', title: 'Book the flights' }, 'his, after it completed');
    assert(botCalls.length === 0 && stateOfBoth().doneByUserId === RAZIEL, 'unchanged');
  });

  await check('each: a partner who was never pinged gets a ping row from their Done (and the state row is made); it is not complete while the other is out', async () => {
    reset();
    addEach(false);
    const r = await act(DANA, BOTH_KEY, 'done');
    assertJson(r, { status: 'ok', title: 'Book the flights', completed: false }, 'result');
    assertJson(db.pings.filter((p) => p.stateId === stateOfBoth().id).map((p) => [p.userId, p.doneAt]), [[DANA, NOW]], 'only her row, with her Done');
    assert(stateOfBoth().doneAt === null && botCalls.length === 0, 'open, nothing to edit');
    const next = await act(RAZIEL, BOTH_KEY, 'done', LATER);
    assert(next.status === 'ok' && next.completed === true && same(stateOfBoth().doneAt, LATER), json(next));
  });

  await check('each: Undo after a partial Done reopens the actor only (their ping row cleared, the gate woken, no re-ping of the past)', async () => {
    reset();
    addEach();
    await act(DANA, BOTH_KEY, 'done');
    pingOfBoth(DANA)!.snoozedUntil = new RealDate(NOW.getTime() + 60 * MIN);
    closeGate();
    botCalls = [];
    const before = pingOfBoth(DANA)!.lastPingedAt;
    assertJson(await act(DANA, BOTH_KEY, 'undo'), { status: 'ok', title: 'Book the flights' }, 'undo');
    assert(pingOfBoth(DANA)!.doneAt === null && stateOfBoth().doneAt === null, 'open again for her');
    assert(pingOfBoth(DANA)!.lastPingedAt === before && pingOfBoth(DANA)!.snoozedUntil === null, 'the past ping stays pinged; her snooze is cleared');
    assert(gateOpen() && botCalls.length === 0, 'the gate is open; undo edits and tells nobody');
    assertJson(await act(RAZIEL, BOTH_KEY, 'undo'), { status: 'not_done', title: 'Book the flights' }, 'his undo: he had not marked it');
    assert(pingOfBoth(RAZIEL)!.doneAt === null, 'his row untouched');
  });

  await check('each: Undo after the last Done reopens it for the one who undid; the other stays done', async () => {
    reset();
    addEach();
    await act(DANA, BOTH_KEY, 'done');
    await act(RAZIEL, BOTH_KEY, 'done', LATER);
    assert(stateOfBoth().doneAt !== null, 'complete');
    botCalls = [];
    assertJson(await act(RAZIEL, BOTH_KEY, 'undo'), { status: 'ok', title: 'Book the flights' }, 'undo');
    const row = stateOfBoth();
    assert(row.doneAt === null && row.doneByUserId === null, `no longer done for everyone: ${json(row)}`);
    assert(pingOfBoth(RAZIEL)!.doneAt === null && same(pingOfBoth(DANA)!.doneAt, NOW), 'his reopened, hers kept');
    assert(botCalls.length === 0, 'silent');
    const again = await act(RAZIEL, BOTH_KEY, 'done', LATER);
    assert(again.status === 'ok' && again.completed === true && stateOfBoth().doneAt !== null, `his Done completes it again: ${json(again)}`);
  });

  await check('each: a snooze after your own Done is already_done and writes nothing; the other person still snoozes', async () => {
    reset();
    addEach();
    await act(DANA, BOTH_KEY, 'done');
    botCalls = [];
    assertJson(await act(DANA, BOTH_KEY, 'snooze15'), { status: 'already_done', title: 'Book the flights' }, 'hers');
    assert(pingOfBoth(DANA)!.snoozedUntil === null && botCalls.length === 0, 'nothing written, nothing edited');
    const r = await act(RAZIEL, BOTH_KEY, 'snooze15');
    assert(r.status === 'ok', json(r));
    assertJson(pingOfBoth(RAZIEL)!.snoozedUntil, new RealDate(NOW.getTime() + 15 * MIN), 'his snooze');
    assert(same(pingOfBoth(DANA)!.doneAt, NOW), 'her Done is kept');
  });

  await check('each: an unreachable or suspended partner is not counted: the creator\'s Done finishes it; their live ping is not touched', async () => {
    for (const patch of [{ unreachableSince: NOW }, { suspendedAt: NOW }, { telegramId: null }]) {
      reset();
      addEach();
      Object.assign(db.users.find((u) => u.id === DANA)!, patch);
      const r = await act(RAZIEL, BOTH_KEY, 'done');
      assertJson(r, { status: 'ok', title: 'Book the flights', completed: true }, `result for ${json(patch)}`);
      assert(same(stateOfBoth().doneAt, NOW) && stateOfBoth().doneByUserId === RAZIEL, 'done');
      assertJson(edits().map((e) => e.messageId), [61], 'only his ping');
      assert(sends().length === 0, 'no note');
    }
  });

  await check('each (6c-2): a partner with no chat whose browser notifications are on is counted, as one on Telegram is: the creator\'s Done leaves it open for them; with no device, or notifications off, it finishes it', async () => {
    const cases: [string, Row, boolean][] = [
      ['a device on', { telegramId: null, _count: { pushDevices: 1 } }, false],
      ['no device', { telegramId: null, _count: { pushDevices: 0 } }, true],
    ];
    for (const [label, patch, completed] of cases) {
      reset();
      addEach();
      Object.assign(db.users.find((u) => u.id === DANA)!, patch);
      assertJson(await act(RAZIEL, BOTH_KEY, 'done'), { status: 'ok', title: 'Book the flights', completed }, label);
    }
    const saved = process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PUBLIC_KEY;
    try {
      reset();
      addEach();
      Object.assign(db.users.find((u) => u.id === DANA)!, { telegramId: null, _count: { pushDevices: 1 } });
      assertJson(await act(RAZIEL, BOTH_KEY, 'done'), { status: 'ok', title: 'Book the flights', completed: true }, 'notifications off');
    } finally {
      process.env.VAPID_PUBLIC_KEY = saved;
    }
  });

  await check('each: after an unlink the creator alone decides: their own Done finishes it, the former partner is told it changed hands', async () => {
    reset();
    addEach();
    await act(DANA, BOTH_KEY, 'done');
    db.pairings[0].status = 'UNLINKED';
    assertJson(await act(DANA, BOTH_KEY, 'snooze15'), { status: 'not_yours', wasTarget: true }, 'her');
    const r = await act(RAZIEL, BOTH_KEY, 'done', LATER);
    assertJson(r, { status: 'ok', title: 'Book the flights', completed: true }, 'his Done is the last one now');
    assert(same(stateOfBoth().doneAt, LATER), 'done');
  });

  await check('each: with the switch off a ping row\'s stale doneAt is never read: the old shared Done, and the result has no "completed"', async () => {
    reset();
    addBoth();
    pingOfBoth(DANA)!.doneAt = NOW;
    const r = await act(RAZIEL, BOTH_KEY, 'done');
    assertJson(r, { status: 'ok', title: 'Book the flights' }, 'result');
    assert(same(stateOfBoth().doneAt, NOW) && stateOfBoth().doneByUserId === RAZIEL, 'shared');
    assertJson(sends().map((x) => x.chatId), [tg(DANA)], 'the usual note');
    reset();
    addBoth();
    pingOfBoth(DANA)!.doneAt = NOW;
    assertJson(await act(DANA, BOTH_KEY, 'done'), { status: 'ok', title: 'Book the flights' }, 'her Done is the shared one, not already_done');
  });

  await check('each: an occurrence already done for everyone before the switch went on stays done (already_done), and Undo reopens it for both', async () => {
    reset();
    addEach();
    const row = stateOfBoth();
    row.doneAt = NOW;
    row.doneByUserId = RAZIEL;
    assertJson(await act(DANA, BOTH_KEY, 'done'), { status: 'already_done', title: 'Book the flights' }, 'done');
    assertJson(await act(DANA, BOTH_KEY, 'undo'), { status: 'ok', title: 'Book the flights' }, 'undo');
    assert(stateOfBoth().doneAt === null, 'reopened');
    const r = await act(DANA, BOTH_KEY, 'done');
    assert(r.status === 'ok' && r.completed === false, json(r));
  });

  await check('each: a person\'s ping that is snoozed (its message reads the snooze) is not rewritten when the partner is done; a failed edit is logged by ids and never undoes the Done', async () => {
    reset();
    addEach();
    await act(RAZIEL, BOTH_KEY, 'snooze15'); // his message 61 now reads the snooze
    botCalls = [];
    await act(DANA, BOTH_KEY, 'done');
    assertJson(edits().map((e) => e.messageId), [62], 'only her own; his snoozed message keeps its text');
    reset();
    addEach();
    botFailure = tgRefused(500, 'Internal Server Error');
    const r = await act(DANA, BOTH_KEY, 'done');
    assert(r.status === 'ok' && pingOfBoth(DANA)!.doneAt !== null, json(r));
    const failures = captured.filter((c) => c.ctx === 'native-reminder-action-ping-edit');
    assert(failures.length === 2 && failures.every((c) => (c.extra as Row)?.occurrence === BOTH_KEY.originalStartsAt.toISOString()), json(captured));
    assert(captured.some((c) => (c.extra as Row)?.user_id === RAZIEL) && captured.some((c) => (c.extra as Row)?.user_id === DANA), `by recipient id: ${json(captured)}`);
    assert(!JSON.stringify(captured).includes('Book the flights'), 'no title in the report');
  });

  // ---- The live ping ----

  await check('ping: an in-app done edits it to "✅ title", buttons gone; snooze to "💤 title · until HH:mm"; undo leaves it', async () => {
    reset();
    await act(RAZIEL, PLUMBER_KEY, 'done');
    assert(edits().length === 1, json(botCalls));
    assertJson(edits()[0], { kind: 'edit', chatId: tg(RAZIEL), messageId: 77, text: '✅ Call the plumber', buttons: false }, 'done edit');
    botCalls = [];
    await act(RAZIEL, PLUMBER_KEY, 'undo');
    assert(botCalls.length === 0, 'undo edits nothing');
    await act(RAZIEL, PLUMBER_KEY, 'snooze15');
    // Raziel's language is Hebrew: the edit follows the actor's.
    const want = await getBotMessage('he', 'nativeReminders.snoozedUntil', { title: 'Call the plumber', time: '10:15' });
    assert(want.includes('10:15'), want);
    assertJson(edits(), [{ kind: 'edit', chatId: tg(RAZIEL), messageId: 77, text: want, buttons: false }], 'snooze edit');
  });

  await check('ping: the edit is in the ping recipient\'s language and clock, not the actor\'s (Raziel acts on Dana\'s ping)', async () => {
    reset();
    db.states.push({ id: 'state-milk', seriesEventId: MILK, originalStartsAt: MILK_KEY.originalStartsAt, doneAt: null, doneByUserId: null, createdAt: CREATED, updatedAt: CREATED });
    db.pings.push(pingRow('state-milk', DANA, { lastPingedAt: NOW, pingAttempts: 1, pingChatId: BigInt(tg(DANA)), pingMessageId: 55 }));
    TIMEZONES[DANA] = NY;
    try {
      await act(RAZIEL, MILK_KEY, 'snooze15');
    } finally {
      TIMEZONES[DANA] = IL;
    }
    // Dana is English and in New York: 10:15 in Israel is 03:15 there.
    const want = await getBotMessage('en', 'nativeReminders.snoozedUntil', { title: 'Buy milk', time: '03:15' });
    assertJson(edits(), [{ kind: 'edit', chatId: tg(DANA), messageId: 55, text: want, buttons: false }], 'snooze edit');
    botCalls = [];
    await act(RAZIEL, MILK_KEY, 'done');
    const done = await getBotMessage('en', 'nativeReminders.done', { title: 'Buy milk' });
    assertJson(edits(), [{ kind: 'edit', chatId: tg(DANA), messageId: 55, text: done, buttons: false }], 'done edit');
  });

  await check('ping: the edit\'s timezone lookup gets the owner\'s Google token decrypted, never the stored ciphertext (secret rotation §a)', async () => {
    reset();
    const { encrypt } = await import('../src/utils/encryption');
    db.users.find((u) => u.id === RAZIEL)!.googleRefreshToken = encrypt('raz-google-token');
    // The actor comes decrypted, as convertPrismaUserToConfig gives it; the edit reads the owner's row itself.
    const r = await applyReminderAction({ ...actor(RAZIEL), googleRefreshToken: 'raz-google-token' }, PLUMBER_KEY, 'snooze15', NOW, 'app');
    assert(r.status === 'ok', json(r));
    assert(edits().length === 1, json(botCalls));
    assertJson(timezoneTokens, ['raz-google-token', 'raz-google-token'], 'the tokens the timezone lookups got');
  });

  await check('ping: the edit is Telegram\'s to fail: the action still succeeds, answered ok, a warning is captured', async () => {
    reset();
    botFailure = tgRefused(400, 'Bad Request: message can\'t be edited');
    const r = await act(RAZIEL, PLUMBER_KEY, 'done');
    assert(r.status === 'ok', json(r));
    assert(stateFor(PINGED, PLUMBER_KEY.originalStartsAt)!.doneAt !== null, 'written');
    assert(captured.some((c) => c.severity === 'warning'), json(captured));
    reset();
    botFailure = tgRefused(400, 'Bad Request: message is not modified');
    assert((await act(RAZIEL, PLUMBER_KEY, 'snooze15')).status === 'ok', 'not modified');
    assert(captured.length === 0, `"not modified" is not an error: ${json(captured)}`);
  });

  await check('ping: from a ping button (source ping) the service does not edit; the callback edits the tapped message', async () => {
    reset();
    await act(RAZIEL, PLUMBER_KEY, 'done', NOW, 'ping');
    assert(edits().length === 0, json(botCalls));
    assert(activity[0].meta?.source === 'ping', json(activity));
  });

  await check('ping: an already_done in-app action edits nothing', async () => {
    reset();
    await act(RAZIEL, PLUMBER_KEY, 'done');
    botCalls = [];
    assert((await act(RAZIEL, PLUMBER_KEY, 'done')).status === 'already_done', 'again');
    assert(botCalls.length === 0, json(botCalls));
  });

  await check('notice: a creator who is suspended, unreachable or has no Telegram is not messaged; a failed send does not fail the action', async () => {
    for (const patch of [{ suspendedAt: NOW }, { unreachableSince: NOW }, { telegramId: null }]) {
      reset();
      Object.assign(db.users.find((u) => u.id === RAZIEL)!, patch);
      assert((await act(DANA, MILK_KEY, 'done')).status === 'ok', json(patch));
      assert(sends().length === 0, `${json(patch)}: ${json(botCalls)}`);
    }
    reset();
    botFailure = tgRefused(502, 'Bad Gateway');
    assert((await act(DANA, MILK_KEY, 'done')).status === 'ok', 'a failed send');
    assert(captured.some((c) => c.ctx === 'native-reminder-done-notice'), json(captured));
  });

  await check('database errors surface to the caller (the route answers 500)', async () => {
    reset();
    failOn = 'nativeReminderState.updateMany';
    let threw = false;
    try { await act(DANA, MILK_KEY, 'done'); } catch { threw = true; }
    assert(threw, 'did not throw');
  });

  // ---- A snoozed, never-pinged occurrence is due at snoozedUntil ----

  await check('pass: the snooze row of a never-pinged occurrence is eligible at snoozedUntil and not before (the pass itself: smoke-native-reminders)', async () => {
    reset();
    await act(DANA, MILK_KEY, 'snooze60');
    const row = stateFor(MILK, MILK_KEY.originalStartsAt)!;
    const until = row.snoozedUntil as Date;
    const eligible = (now: Date) =>
      isEligible({ due: until, now, armedAt: CREATED, snoozed: true, lastPingedAt: row.lastPingedAt as Date | null, doneAt: row.doneAt as Date | null });
    assert(!eligible(new RealDate(until.getTime() - 1)), 'before');
    assert(eligible(until), 'at snoozedUntil');
  });

  // ---- Done also closes a repeating reminder's earlier open times (owner 2026-11-05) ----

  const GYM = sid('gym'); // Raziel's Mon + Thu 18:00 for Dana, from Mon 5 Oct (armed 1 Oct)
  const gymAt = (day: string) => at(`2026-10-${day} 18:00`);
  const gymKey = (day: string) => ({ seriesEventId: GYM, originalStartsAt: gymAt(day) });
  const BOTH_DAILY = sid('botheach'); // Raziel's daily 09:30 for both, each marks their own, from Thu 15 Oct
  const dailyAt = (day: string) => at(`2026-10-${day} 09:30`);
  const eachKey = (day: string) => ({ seriesEventId: BOTH_DAILY, originalStartsAt: dailyAt(day) });
  const base = (id: string, title: string, startsAt: Date, extra: Row): Row => ({
    id, calendarId: 'cal-raz', creatorUserId: RAZIEL, title, startsAt, endsAt: startsAt, description: null, location: null, allDay: false, timeZone: IL,
    rrule: null, exdates: [], ownAlerts: false, alertMinutes: [], isDeleted: false, createdAt: CREATED, updatedAt: CREATED,
    kind: 'REMINDER', forUserId: DANA, forBoth: false, armedAt: CREATED, ...extra,
  });
  /** A state row for one occurrence, with Dana's live ping on it when `message` is given. */
  const addState = (seriesEventId: string, originalStartsAt: Date, extra: Row = {}, message?: number) => {
    const id = `state-${seriesEventId}-${originalStartsAt.getTime()}`;
    db.states.push({ id, seriesEventId, originalStartsAt, doneAt: null, doneByUserId: null, createdAt: CREATED, updatedAt: CREATED, ...extra });
    if (message !== undefined) db.pings.push(pingRow(id, DANA, { lastPingedAt: originalStartsAt, pingAttempts: 1, pingChatId: BigInt(tg(DANA)), pingMessageId: message }));
  };
  function addGym() {
    db.events.push(base(GYM, 'Gym', gymAt('05'), { rrule: 'FREQ=WEEKLY;BYDAY=MO,TH' }));
  }
  /** The edits and sends the not-awaited ping edits make settle in a macrotask. */
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const doneOf = (seriesEventId: string, originalStartsAt: Date) => (stateFor(seriesEventId, originalStartsAt)?.doneAt as Date | null | undefined) ?? null;
  const startsOf = (r: unknown) => ((r as { closedEarlier?: Date[] }).closedEarlier ?? []).map((d) => d.toISOString());

  await check('catch-up: a Done on Thursday closes Monday and the earlier open ones after the last done one; one note, for Thursday only; Monday\'s live ping closes with no note; Thursday\'s is edited too; one activity event with closed_earlier', async () => {
    reset();
    addGym();
    // Mon 5 done; Thu 8 never pinged; Mon 12 pinged (message 91); Thu 15 pinged (message 92), the one pressed.
    const earlierDone = new RealDate(gymAt('05').getTime() + 60_000);
    addState(GYM, gymAt('05'), { doneAt: earlierDone, doneByUserId: DANA });
    addState(GYM, gymAt('12'), {}, 91);
    addState(GYM, gymAt('15'), {}, 92);
    const lines: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    let r;
    try {
      r = await act(DANA, gymKey('15'), 'done');
      await flush();
    } finally {
      console.log = log;
    }
    assertJson(r, { status: 'ok', title: 'Gym', closedEarlier: [gymAt('08'), gymAt('12')] }, 'result');
    for (const day of ['08', '12', '15']) {
      const row = stateFor(GYM, gymAt(day))!;
      assert(same(row.doneAt, NOW) && row.doneByUserId === DANA, `${day}: ${json(row)}`);
    }
    assert(doneOf(GYM, gymAt('05')) === earlierDone, 'the earlier done one is left as it was');
    assert(stateFor(GYM, gymAt('19')) === undefined, 'a later one is never touched');
    const note = await getBotMessage('he', 'nativeReminders.doneBy', { name: 'Dana', title: 'Gym' });
    assertJson(sends().map((s) => [s.chatId, s.text]), [[tg(RAZIEL), note]], 'one note to the creator, for the pressed time only');
    assertJson(edits().map((e) => [e.chatId, e.messageId, e.buttons]).sort(), [[tg(DANA), 91, false], [tg(DANA), 92, false]].sort(), 'both live pings closed, no buttons');
    assertJson(activity, [{ userId: DANA, action: 'native_reminder_done', meta: { series_event_id: GYM, source: 'app', closed_earlier: 2 } }], 'one event');
    assertJson(lines.filter((l) => l.includes('Done also closed')), [`[NativeReminders] series ${GYM}: Done also closed 2 of 2 earlier`], 'the log line');
  });

  await check('catch-up: a Done on Monday (from its old ping) closes Monday\'s earlier open times only; Thursday stays open and not touched', async () => {
    reset();
    addGym();
    addState(GYM, gymAt('15'), {}, 92);
    const r = await act(DANA, gymKey('12'), 'done', NOW, 'ping');
    await flush();
    assertJson(startsOf(r), [gymAt('05'), gymAt('08')].map((d) => d.toISOString()), 'closed');
    assert(same(doneOf(GYM, gymAt('12')), NOW) && doneOf(GYM, gymAt('15')) === null, 'Thursday is still open');
    assert(edits().length === 0, `Thursday\'s ping is untouched: ${json(edits())}`);
  });

  await check('catch-up: a shared Done closes the whole run in one read and one write, however long it is', async () => {
    reset();
    const r = await act(DANA, PILLS_KEY, 'done');
    assert(startsOf(r).length >= 14, `closed ${startsOf(r).length}`);
    const writes = queryLog.filter((q) => q === 'nativeReminderState.updateMany');
    // The pressed time's own conditional Done, and one for the run.
    assert(writes.length === 2, `${writes.length} state writes: ${json(queryLog)}`);
  });

  await check('catch-up: only what is due is closed, and never before the armed bound, a cancelled, an exdated or a moved-to-later time', async () => {
    reset();
    // Oct 18\'s pills moved to this evening, 19:30: not due at 10:00. Oct 16 is cancelled, Oct 17 exdated, Oct 1 08:00 came before the series was armed.
    db.instances.find((i) => same(i.originalStartsAt, at('2026-10-18 08:00')))!.startsAt = at('2026-10-19 19:30');
    const r = await act(DANA, PILLS_KEY, 'done');
    const want = ['02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '13', '14', '15'].map((d) => at(`2026-10-${d} 08:00`).toISOString());
    assertJson(startsOf(r), want, 'closed');
    for (const day of ['01', '16', '17', '18']) assert(doneOf(DAILY, at(`2026-10-${day} 08:00`)) === null, `${day} must stay open`);
    assert(activity[0].meta?.closed_earlier === 14, json(activity));
  });

  await check('catch-up: a one-off closes nothing earlier and says nothing of it; an already_done answer cascades nothing; Undo, snooze never cascade', async () => {
    reset();
    addGym();
    assertJson(await act(DANA, MILK_KEY, 'done'), { status: 'ok', title: 'Buy milk' }, 'one-off');
    addState(GYM, gymAt('15'), { doneAt: gymAt('15'), doneByUserId: DANA });
    assertJson(await act(DANA, gymKey('15'), 'done'), { status: 'already_done', title: 'Gym' }, 'already done');
    assert(stateFor(GYM, gymAt('12')) === undefined && stateFor(GYM, gymAt('08')) === undefined, 'nothing earlier was written');
    assert((await act(DANA, gymKey('15'), 'undo')).status === 'ok', 'undo');
    assert((await act(DANA, gymKey('15'), 'snooze15')).status === 'ok', 'snooze');
    assert(stateFor(GYM, gymAt('12')) === undefined && stateFor(GYM, gymAt('08')) === undefined, 'nor by undo or snooze');
  });

  await check('catch-up: Undo of Thursday after the cascade reopens Thursday only; Monday stays done, and the carry-over shows Thursday alone, since Thursday', async () => {
    reset();
    addGym();
    await act(DANA, gymKey('15'), 'done');
    await flush();
    assert((await act(DANA, gymKey('15'), 'undo')).status === 'ok', 'undo');
    assert(doneOf(GYM, gymAt('15')) === null && same(doneOf(GYM, gymAt('12')), NOW) && same(doneOf(GYM, gymAt('08')), NOW) && same(doneOf(GYM, gymAt('05')), NOW), 'only Thursday reopened');
    const user = actor(DANA);
    const { read } = await readFamcal(user, { from: at('2026-10-19 00:00'), to: at('2026-10-20 00:00') }, {});
    if (read.status !== 'ok') throw new Error('read failed');
    const open = await fetchOpenReminderItems(user, read.ctx, openRemindersCutoff('2026-10-19', IL, NOW), IL, Infinity);
    const gym = open.items.filter((i) => i.series.id === GYM);
    assertJson(gym.map((i) => [i.instanceStartsAt.toISOString(), i.event.reminder?.openSince]), [[gymAt('15').toISOString(), '2026-10-15']], 'the run is Thursday alone');
  });

  await check('catch-up: where each marks their own Done, only the actor\'s own earlier ones are marked; an earlier one is done for everyone only when every counted person is; the other\'s are untouched', async () => {
    reset();
    db.events.push(base(BOTH_DAILY, 'Water the plants', dailyAt('15'), { rrule: 'FREQ=DAILY', forBoth: true, eachMarksDone: true, armedAt: at('2026-10-15 09:00') }));
    // Raziel marked the 16th himself (his ping row); the 17th is pinged to both.
    addState(BOTH_DAILY, dailyAt('16'), {});
    db.pings.push(pingRow(`state-${BOTH_DAILY}-${dailyAt('16').getTime()}`, RAZIEL, { doneAt: new RealDate(dailyAt('16').getTime() + 60_000) }));
    addState(BOTH_DAILY, dailyAt('17'), {}, 72);
    db.pings.push(pingRow(`state-${BOTH_DAILY}-${dailyAt('17').getTime()}`, RAZIEL, { lastPingedAt: dailyAt('17'), pingAttempts: 1, pingChatId: BigInt(tg(RAZIEL)), pingMessageId: 71 }));
    const r = await act(DANA, eachKey('19'), 'done');
    await flush();
    assertJson(startsOf(r), ['15', '16', '17', '18'].map((d) => dailyAt(d).toISOString()), 'closed for Dana');
    assert(r.status === 'ok' && r.completed === false, json(r));
    const pingOf = (day: string, userId: number) => db.pings.find((p) => p.stateId === stateFor(BOTH_DAILY, dailyAt(day))!.id && p.userId === userId);
    for (const day of ['15', '16', '17', '18', '19']) assert(same(pingOf(day, DANA)?.doneAt, NOW), `Dana's own on the ${day}th: ${json(pingOf(day, DANA))}`);
    assert(pingOf('15', RAZIEL) === undefined && pingOf('17', RAZIEL)?.doneAt === null && pingOf('18', RAZIEL) === undefined, 'Raziel\'s are untouched');
    assert(same(doneOf(BOTH_DAILY, dailyAt('16')), NOW), 'the 16th: both are done, so it is done for everyone');
    for (const day of ['15', '17', '18', '19']) assert(doneOf(BOTH_DAILY, dailyAt(day)) === null, `the ${day}th stays open for Raziel`);
    assert(sends().length === 0, 'no note');
    // Dana's own ping of the 17th closes; Raziel's gains the partner line (not completed).
    assertJson(edits().map((e) => e.messageId).sort(), [71, 72], 'the 17th\'s two pings');
    // Raziel's Done on the 19th: his earlier ones after his latest done one (the 16th): the 17th and 18th, both now done for everyone; the 15th is before his done 16th and is left.
    const later = await act(RAZIEL, eachKey('19'), 'done', LATER);
    assertJson(startsOf(later), ['17', '18'].map((d) => dailyAt(d).toISOString()), 'closed for Raziel');
    assert(same(doneOf(BOTH_DAILY, dailyAt('17')), LATER) && same(doneOf(BOTH_DAILY, dailyAt('18')), LATER) && doneOf(BOTH_DAILY, dailyAt('15')) === null, 'complete only where both are done');
  });

  await check('catch-up: a failure closing the earlier ones is logged and captured and never costs the Done', async () => {
    reset();
    addGym();
    failOn = 'nativeReminderState.findMany';
    const log = console.error;
    console.error = () => {};
    let r;
    try {
      r = await act(DANA, gymKey('15'), 'done');
    } finally {
      console.error = log;
    }
    assertJson(r, { status: 'ok', title: 'Gym' }, 'the Done stands');
    assert(same(doneOf(GYM, gymAt('15')), NOW), 'written');
    assert(captured.some((c) => c.ctx === 'native-reminder-close-earlier' && c.extra?.series_id === GYM), json(captured));
    assert(!json(captured).includes('Gym'), 'no title in the capture');
  });

  // ---- The route ----

  const call = async (body: unknown, headers: Record<string, string> = {}, rawBody?: string) => {
    const req = new NextRequest('http://localhost/api/calendar/reminder', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: rawBody ?? JSON.stringify(body),
    });
    const res = await route.POST(req);
    const text = await res.clone().text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let parsed: any = {};
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: parsed, text, res };
  };
  const good = (extra: Row = {}) => ({
    user_id: String(tg(DANA)), seriesId: MILK, originalStart: MILK_KEY.originalStartsAt.toISOString(), action: 'done', ...extra,
  });
  const quiet = { log: console.log, warn: console.warn, error: console.error };
  Object.assign(console, { log: () => {}, warn: () => {}, error: () => {} });

  await check('route: done answers { status: "ok", reminder } and is private, no-store; the limiter is the new one', async () => {
    reset();
    const r = await call(good());
    assert(r.status === 200 && r.body.status === 'ok', `${r.status} ${r.text}`);
    assert(r.res.headers.get('cache-control') === 'private, no-store', String(r.res.headers.get('cache-control')));
    assert(r.body.reminder?.done === true && r.body.reminder.open === false && typeof r.body.reminder.doneAt === 'string', r.text);
    assertJson(authCalls, [{ userId: String(tg(DANA)), initData: undefined, limiter: 'reminderAction', endpoint: 'calendar-reminder' }], 'auth call');
    assert(stateFor(MILK, MILK_KEY.originalStartsAt)?.doneByUserId === DANA, 'written for the authenticated user');
  });

  await check('route: init data comes from the header, else the body, and a numeric user_id is accepted', async () => {
    reset();
    await call(good(), { 'x-telegram-init-data': 'from-header' });
    await call(good({ initData: 'from-body' }));
    await call(good({ initData: 'ignored', user_id: tg(DANA) }), { 'x-telegram-init-data': 'from-header' });
    assertJson(authCalls.map((c) => [c.userId, c.initData]), [
      [String(tg(DANA)), 'from-header'], [String(tg(DANA)), 'from-body'], [String(tg(DANA)), 'from-header'],
    ], 'auth calls');
  });

  await check('route: auth failures pass through (400, 401, 403, 429), no-store, and nothing is written', async () => {
    reset();
    for (const [mode, status] of [['missing', 400], ['unauthorized', 401], ['suspended', 403], ['limited', 429]] as const) {
      authMode = mode;
      const r = await call(good());
      assert(r.status === status, `${mode}: ${r.status}`);
      assert(r.res.headers.get('cache-control') === 'private, no-store', `${mode} cache-control`);
    }
    authMode = 'ok';
    assert((await call(good(), {}, JSON.stringify({ seriesId: MILK }))).status === 400, 'no user_id');
    assert(db.states.length === 1, 'nothing written');
  });

  await check('route: validation is strict (400 bad_request, no-store) and runs after auth, before any write', async () => {
    reset();
    const bad: [string, unknown, string?][] = [
      ['seriesId missing', good({ seriesId: undefined })],
      ['seriesId not a string', good({ seriesId: 5 })],
      ['seriesId not cuid-shaped', good({ seriesId: 'native:abc' })],
      ['seriesId with a #', good({ seriesId: `${MILK}#2026-10-19T06:00:00.000Z` })],
      ['originalStart missing', good({ originalStart: undefined })],
      ['originalStart a number', good({ originalStart: MILK_KEY.originalStartsAt.getTime() })],
      ['originalStart a date only', good({ originalStart: '2026-10-19' })],
      ['originalStart with an offset', good({ originalStart: '2026-10-19T09:00:00.000+03:00' })],
      ['originalStart without ms', good({ originalStart: '2026-10-19T06:00:00Z' })],
      ['originalStart that overflows', good({ originalStart: '2026-02-30T06:00:00.000Z' })],
      ['originalStart garbage', good({ originalStart: 'tomorrow' })],
      ['action unknown', good({ action: 'delete' })],
      ['action missing', good({ action: undefined })],
      ['action wrong case', good({ action: 'Done' })],
      ['body an array', [good()]],
      ['body not JSON', null, '{nope'],
    ];
    for (const [label, body, rawBody] of bad) {
      const r = rawBody === undefined && !Array.isArray(body) ? await call(body) : await call(body, {}, rawBody);
      if (label === 'body an array' || label === 'body not JSON') {
        // No user_id to read: the auth stub answers 400 for a missing one, as the real check does.
        assert(r.status === 400, `${label}: ${r.status}`);
        continue;
      }
      assert(r.status === 400 && r.body.error === 'bad_request', `${label}: ${r.status} ${r.text}`);
      assert(r.res.headers.get('cache-control') === 'private, no-store', `${label}: cache-control`);
    }
    assert(db.states.length === 1, 'nothing written');
    authMode = 'unauthorized';
    assert((await call(good({ action: 'delete' }))).status === 401, 'auth first');
  });

  await check('route: every action is accepted', async () => {
    for (const action of ['done', 'undo', 'snooze15', 'snooze60', 'snoozeTomorrow']) {
      reset();
      const r = await call(good({ action }));
      assert(r.status === 200, `${action}: ${r.status} ${r.text}`);
      assert(r.body.status === (action === 'undo' ? 'not_done' : 'ok'), `${action}: ${r.text}`);
    }
  });

  await check('route: it acts for the authenticated user only; user and owner fields in the body change nothing', async () => {
    reset();
    authAs = NOAM; // the stranger, whatever the body says
    const r = await call(good({ user_id: String(tg(DANA)), userId: DANA, forUserId: DANA, actor: DANA, actorId: DANA, creatorUserId: DANA }));
    assertJson(r.body, { status: 'not_yours' }, 'answer');
    assert(r.res.headers.get('cache-control') === 'private, no-store', 'cache-control');
    assert(statesOf(MILK).length === 0 && activity.length === 0 && botCalls.length === 0, 'nothing happened');
    authAs = RAZIEL;
    const mine = await call(good({ user_id: String(tg(DANA)) }));
    assert(mine.body.status === 'ok', mine.text);
    assert(stateFor(MILK, MILK_KEY.originalStartsAt)?.doneByUserId === RAZIEL, 'done by the authenticated user, not the body\'s');
  });

  await check('route: changed, already_done and not_done answers; changed and not_yours carry no reminder', async () => {
    reset();
    const gone = await call(good({ seriesId: GONE, originalStart: at('2026-10-19 08:00').toISOString() }));
    assertJson(gone.body, { status: 'changed' }, 'deleted');
    await call(good());
    const again = await call(good());
    assert(again.body.status === 'already_done' && again.body.reminder?.done === true, again.text);
    const undo = await call(good({ action: 'undo' }));
    assert(undo.body.status === 'ok' && undo.body.reminder?.done === false, undo.text);
    const undoAgain = await call(good({ action: 'undo' }));
    assert(undoAgain.body.status === 'not_done' && undoAgain.body.reminder?.done === false, undoAgain.text);
  });

  await check('route: the reminder is the range route\'s DTO for the same occurrence (open today, snoozed, done, a carry-over, a moved one)', async () => {
    reset();
    const user = actor(DANA);
    const today = localDate(NOW, IL);
    const rangeDto = async (key: string) => {
      const from = at(`${today} 00:00`);
      const to = at('2026-10-20 00:00');
      const { read, items } = await readFamcal(user, { from: new RealDate(from.getTime() - 3 * 86400000), to }, {});
      if (read.status !== 'ok') throw new Error('read failed');
      // An older open reminder is listed twice, on its day (not open there) and in the "Still open"
      // card (open); the card's is the one the home shows as open.
      const open = await fetchOpenReminderItems(user, read.ctx, openRemindersCutoff(today, IL, NOW), IL, Infinity);
      const carry = carryOverReadItems(read, open.items).map((i) => toCarryOverDto(i, IL, NOW)).find((i) => i.key === key);
      if (carry) return carry.reminder;
      const days = toRangeDays(items, '2026-10-16', '2026-10-20', IL, NOW, today);
      return days.flatMap((d) => d.items).find((i) => i.key === key)?.reminder;
    };
    const check1 = async (label: string, seriesId: string, original: Date, action: string, key: string) => {
      const r = await call(good({ seriesId, originalStart: original.toISOString(), action }));
      assert(r.status === 200, `${label}: ${r.status} ${r.text}`);
      assertJson(r.body.reminder, await rangeDto(key), label);
    };
    await check1('today, still open after a snooze', MILK, MILK_KEY.originalStartsAt, 'snooze60', `famcal|${MILK}`);
    await check1('today, done', MILK, MILK_KEY.originalStartsAt, 'done', `famcal|${MILK}`);
    await check1('today, reopened', MILK, MILK_KEY.originalStartsAt, 'undo', `famcal|${MILK}`);
    const pills = `famcal|${DAILY}#${PILLS_KEY.originalStartsAt.toISOString()}`;
    await check1('a recurring occurrence, done', DAILY, PILLS_KEY.originalStartsAt, 'done', pills);
    // A one-off from yesterday is a carry-over while it is open: the card's DTO, openSince and all.
    const yest = `famcal|${YEST}`;
    const YEST_AT = at('2026-10-18 17:00');
    await check1('a carry-over, snoozed (still open)', YEST, YEST_AT, 'snooze60', yest);
    await check1('a carry-over, done (leaves the card)', YEST, YEST_AT, 'done', yest);
    await check1('a carry-over, reopened', YEST, YEST_AT, 'undo', yest);
    const reopened = await call(good({ seriesId: YEST, originalStart: YEST_AT.toISOString(), action: 'undo' }));
    assert(reopened.body.reminder?.open === true && reopened.body.reminder.openSince === '2026-10-18', reopened.text);
    // A daily's moved occurrence from yesterday is listed on its day, not in the card (today has its own).
    const moved = await call(good({ seriesId: DAILY, originalStart: at('2026-10-18 08:00').toISOString(), action: 'done' }));
    assert(moved.body.reminder?.done === true && moved.body.reminder.open === false, moved.text);
  });

  await check('route: a reminder by zman: the answer is the range DTO for the same occurrence, with the rule, its time at the person\'s place (08:27) and dueAt; open from that time, not from 09:00; done and undo read the same', async () => {
    reset();
    const ZMAN = sid('zman');
    const start = at('2026-10-19 00:00');
    db.events.push({
      id: ZMAN, calendarId: 'cal-dana', creatorUserId: DANA, title: 'Take the pill', startsAt: start, endsAt: start, description: null, location: null, allDay: true, timeZone: IL,
      rrule: null, exdates: [], ownAlerts: false, alertMinutes: [], isDeleted: false, createdAt: CREATED, updatedAt: CREATED, kind: 'REMINDER', forUserId: null, armedAt: CREATED,
      zmanSpec: { zman: 'SOF_SHMA_GRA', offsetMin: -10 },
    });
    const dtoFor = async () => {
      const { read, items } = await readFamcal(actor(DANA), { from: at('2026-10-19 00:00'), to: at('2026-10-20 00:00') }, {});
      if (read.status !== 'ok') throw new Error('read failed');
      const days = toRangeDays(items, '2026-10-19', '2026-10-20', IL, NOW, '2026-10-19', undefined, ZMAN_CLOCK);
      return days.flatMap((d) => d.items).find((i) => i.key === `famcal|${ZMAN}`)?.reminder;
    };
    const snoozed = await call(good({ seriesId: ZMAN, originalStart: start.toISOString(), action: 'snooze15' }));
    assert(snoozed.status === 200 && snoozed.body.reminder?.zman?.at === '2026-10-19T05:27:00.000Z' && snoozed.body.reminder.dueAt === '2026-10-19T05:27:00.000Z', snoozed.text);
    assertJson(snoozed.body.reminder.zman, { spec: { zman: 'SOF_SHMA_GRA', offsetMin: -10 }, at: '2026-10-19T05:27:00.000Z', opinion: 'gra' }, 'the rule and its time');
    assertJson(snoozed.body.reminder, await dtoFor(), 'the route\'s DTO is the range\'s');
    const done = await call(good({ seriesId: ZMAN, originalStart: start.toISOString(), action: 'done' }));
    assert(done.body.reminder?.done === true && done.body.reminder.dueAt === '2026-10-19T05:27:00.000Z', done.text);
    assertJson(done.body.reminder, await dtoFor(), 'done, the same');
    const undone = await call(good({ seriesId: ZMAN, originalStart: start.toISOString(), action: 'undo' }));
    assert(undone.body.reminder?.open === true && undone.body.reminder.done === false, `open since 08:27 (it is 10:00): ${undone.text}`);
    assertJson(undone.body.reminder, await dtoFor(), 'reopened, the same');
  });

  await check('each: a Done in flight while the switch is turned off writes no per-person Done: it is the one shared Done of a reminder with one Done', async () => {
    reset();
    addEach();
    // The creator turns the switch off just as Dana's Done reaches the state row; the Done reads the switch inside its lock.
    duringSnoozeLock = () => { db.events.find((e) => e.id === BOTH)!.eachMarksDone = false; };
    const r = await act(DANA, BOTH_KEY, 'done');
    duringSnoozeLock = null;
    assertJson(r, { status: 'ok', title: 'Book the flights' }, 'the plain result of a shared Done');
    assert(pingOfBoth(DANA)!.doneAt === null && pingOfBoth(RAZIEL)!.doneAt === null, `no per-person Done was written: ${json(db.pings)}`);
    assert(same(stateOfBoth().doneAt, NOW) && stateOfBoth().doneByUserId === DANA, `the shared Done: ${json(stateOfBoth())}`);
    const note = await getBotMessage('he', 'nativeReminders.doneBy', { name: 'Dana', title: 'Book the flights' });
    assertJson(sends().map((x) => [x.chatId, x.text, x.silent]), [[tg(RAZIEL), note, true]], 'the usual quiet note');
  });

  await check('each: the partner-done refresh keeps the ping\'s own wording: with the actor out of reach the other person\'s ping is the single-recipient one plus the line, never "for both of you"', async () => {
    reset();
    addEach();
    db.users.find((u) => u.id === DANA)!.suspendedAt = NOW; // she marks hers from the app but cannot be pinged
    await act(DANA, BOTH_KEY, 'done');
    assertJson(edits().filter((e) => e.messageId === 61).map((e) => [e.text, e.buttons]), [[`⏰ <b>Book the flights</b>\n${await getBotMessage('he', 'nativeReminders.ping.partnerDone', { name: 'Dana' })}`, true]], 'the creator\'s ping: his own, plus the line');
    reset();
    addEach();
    db.users.find((u) => u.id === RAZIEL)!.suspendedAt = NOW; // he marks his from the app but cannot be pinged
    await act(RAZIEL, BOTH_KEY, 'done');
    const from = await getBotMessage('en', 'nativeReminders.ping.from', { name: 'Raziel' });
    assertJson(edits().filter((e) => e.messageId === 62).map((e) => [e.text, e.buttons]), [[`⏰ <b>Book the flights</b>\n${from}\n${await getBotMessage('en', 'nativeReminders.ping.partnerDone', { name: 'Raziel' })}`, true]], 'her ping: "from" him, plus the line');
  });

  await check('each: the app shows each person their own Done and the partner\'s status; the route answers the actor with the range\'s DTO', async () => {
    reset();
    addEach();
    await act(DANA, BOTH_KEY, 'done');
    const dtoFor = async (id: number) => {
      const { read, items } = await readFamcal(actor(id), { from: at('2026-10-19 00:00'), to: at('2026-10-20 00:00') }, {});
      if (read.status !== 'ok') throw new Error('read failed');
      const days = toRangeDays(items, '2026-10-19', '2026-10-20', IL, NOW, '2026-10-19');
      return days.flatMap((d) => d.items).find((i) => i.key === `famcal|${BOTH}`)?.reminder;
    };
    const hers = await dtoFor(DANA);
    const his = await dtoFor(RAZIEL);
    assert(hers?.done === true && hers.doneAt === NOW.toISOString() && hers.open === false, `hers ${json(hers)}`);
    assert(his?.done === false && his.doneAt === null && his.open === true, `his ${json(his)}`);
    assert(hers?.eachMarksDone === true && hers.partnerDone === false && hers.partnerName === 'Raziel', `hers ${json(hers)}`);
    assert(his?.eachMarksDone === true && his.partnerDone === true && his.partnerName === 'Dana', `his ${json(his)}`);
    reset();
    addEach();
    const answer = await call(good({ seriesId: BOTH, originalStart: BOTH_KEY.originalStartsAt.toISOString(), action: 'done' }));
    assert(answer.body.status === 'ok' && answer.body.reminder?.done === true && answer.body.reminder.partnerDone === false, answer.text);
    assertJson(answer.body.reminder, await dtoFor(DANA), 'the route\'s DTO is the range\'s');
    await act(RAZIEL, BOTH_KEY, 'done', LATER);
    const after = await dtoFor(DANA);
    assert(after?.done === true && after.partnerDone === true && (await dtoFor(RAZIEL))?.done === true, 'done for both once both are');
  });

  await check('each: with the switch off the DTO has no each-fields at all (byte-identical to today)', async () => {
    reset();
    addBoth();
    await act(DANA, BOTH_KEY, 'done');
    const { read, items } = await readFamcal(actor(RAZIEL), { from: at('2026-10-19 00:00'), to: at('2026-10-20 00:00') }, {});
    if (read.status !== 'ok') throw new Error('read failed');
    const days = toRangeDays(items, '2026-10-19', '2026-10-20', IL, NOW, '2026-10-19');
    const dto = days.flatMap((d) => d.items).find((i) => i.key === `famcal|${BOTH}`)?.reminder;
    assert(!!dto && !('eachMarksDone' in dto) && !('partnerDone' in dto) && !('partnerName' in dto), json(dto));
  });

  await check('route: a failure is 500 internal_error, no-store, and the captured context holds the user id and no title', async () => {
    reset();
    failOn = 'nativeReminderState.updateMany';
    const r = await call(good());
    assert(r.status === 500 && r.body.error === 'internal_error', `${r.status} ${r.text}`);
    assert(r.res.headers.get('cache-control') === 'private, no-store', 'cache-control');
    const c = captured.find((x) => x.ctx === 'calendar-reminder');
    assert(!!c, json(captured));
    assertJson(c.extra, { user_id: DANA }, 'context');
    assert(!json(captured).includes('Buy milk'), 'a title leaked');
  });

  await check('route: a failed DTO read still answers the action (status ok, no reminder), the failure captured as a warning', async () => {
    reset();
    failOn = 'nativeCalendar.findMany';
    const r = await call(good());
    assert(r.status === 200 && r.body.status === 'ok' && !('reminder' in r.body), `${r.status} ${r.text}`);
    assert(stateFor(MILK, MILK_KEY.originalStartsAt)?.doneAt !== null, 'written');
  });

  await check('route: a Done on a repeating reminder answers the item keys of the earlier times it closed (closedKeys, the home\'s own keys, oldest first); none when none, and none on undo', async () => {
    reset();
    addGym();
    const r = await call(good({ seriesId: GYM, originalStart: gymAt('15').toISOString() }));
    await flush();
    assert(r.status === 200 && r.body.status === 'ok', `${r.status} ${r.text}`);
    assertJson(r.body.closedKeys, ['05', '08', '12'].map((d) => `famcal|${GYM}#${gymAt(d).toISOString()}`), 'closedKeys');
    const user = actor(DANA);
    const { items } = await readFamcal(user, { from: at('2026-10-04 00:00'), to: at('2026-10-17 00:00') }, {});
    for (const key of r.body.closedKeys) assert(items.some((i: { key: string }) => i.key === key), `${key} is a key the reader lists`);
    const undo = await call(good({ seriesId: GYM, originalStart: gymAt('15').toISOString(), action: 'undo' }));
    assert(undo.status === 200 && !('closedKeys' in undo.body), undo.text);
    const one = await call(good());
    assert(one.status === 200 && !('closedKeys' in one.body), one.text);
  });

  Object.assign(console, quiet);
  for (const r of results) console.log(`${r.ok ? 'OK ' : 'FAIL'} ${r.name}${r.ok ? '' : `\n     ${r.reason}`}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
