// Smoke test for the scheduled summaries' Google retry (calendar home spec §3.1 step 6,
// deliberate change C5): sendSummaryToAll in src/services/telegram/summary.ts, run through
// sendDailySummaryToAll and sendTomorrowSummaryToAll.
//
// A summary whose Google read fails (GOOGLE_FETCH_FAILED from the digest adapter) is set
// aside and the batch moves on. After
// the loop the run waits until 30 s have passed since the first such failure, then retries
// each set-aside user once, in order, on the first attempt's day with a 15 s deadline. Only
// a second outage sends the summary without Google: the prompt gets the outage guideline,
// the text and the voice note get the outage line, and the dedup mark is set. Any other
// error on the retry goes the way it always went: a dead token gets the token text with
// the refresh button and no dedup mark (A-24), missing scopes are Sentry only (A-25), and
// a dead token on the first attempt is answered then, with no wait and no retry.
//
// Also: Sentry hears once per batch how many users were set aside (a deploy during the
// wait would drop them); the retry's dedup marks carry the batch's date, so a 23:00
// tomorrow summary retried past midnight doesn't skip the next evening's; the daily run's
// reminder-cache sync runs beside the batch, not after its retries; the batch logs its
// total time.
//
// The real summary.ts, digest adapter, claude.ts prompt builder, bot messages, summary
// scheduling and the cron's daily handler run. Faked: the reader's
// readRange, the clock and the retry's sleep, Redis (in memory), the database, the users,
// the AI, Telegram, the voice note, the quota, the reminder cache, error capture and the
// admin notifier. No network, no DB.
//
// Run under both clocks; the output must not depend on the server's timezone:
//   TZ=UTC npx tsx scripts/smoke-summary-retry.ts
//   TZ=Asia/Jerusalem npx tsx scripts/smoke-summary-retry.ts

import Module from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { fromZonedTime } from 'date-fns-tz';
import type { CalendarAssignment, CalendarEvent, UserConfig } from '../src/types';
import type { RangeRead, ReadItem, ReadRangeOptions } from '../src/services/calendar-read/types';
import type { AICompletionResult } from '../src/services/ai-provider';
import enMessages from '../messages/en.json';
import heMessages from '../messages/he.json';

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

function assertList(got: readonly string[], want: readonly string[], what: string) {
  assert(JSON.stringify(got) === JSON.stringify(want), `${what}\n     got  ${JSON.stringify(got, null, 1)}\n     want ${JSON.stringify(want, null, 1)}`);
}

process.env.NEXT_PUBLIC_APP_URL = 'https://famcal.test';
/** Any request that slips past the fakes is refused and counted. */
const networkAttempts: string[] = [];
globalThis.fetch = (async (input: unknown) => {
  networkAttempts.push(String(input));
  throw new Error(`network is blocked in this smoke test: ${String(input)}`);
}) as typeof fetch;

// ---- Clock: every argument-less new Date() and Date.now() reads `clock` ----

const IL = 'Asia/Jerusalem';
/** Wall-clock time in Israel, as epoch ms. */
const il = (local: string) => fromZonedTime(local, IL).getTime();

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

/** How long each calendar read takes on the smoke's clock. */
let readMs = 2_000;

// ---- What happened, in order: reads, sends, waits, dedup marks, admin notices ----

let log: string[] = [];
let sleeps: number[] = [];
type Sent = { name: string; text: string; button?: string };
let sent: Sent[] = [];
let voices: { name: string; text: string }[] = [];
let prompts: { name: string; prompt: string }[] = [];
let captured: { context: string; severity: string; message: string }[] = [];
let tokensCleared: number[] = [];
/** What went to WhatsApp: the chat, and the template's name when it was one (famcal_notify_<lang>: the reconnect notice). */
type WaSent = { chatId: string; text: string; template?: string; buttonPayload?: string };
let waSent: WaSent[] = [];
/** Every write to a User row, as the code made it. */
let userWrites: { id: number; data: Record<string, unknown> }[] = [];
/** The batch's own "[Batch Summary] … done:" log lines. */
let batchLines: string[] = [];
/** The "[pause] skipped ..." lines the batch logged. */
let pauseLines: string[] = [];
/** The lines the batch logged for a person nothing would be sent to. */
let unwantedLines: string[] = [];
/** Whether the plan has voice summaries. */
let voiceInPlan = true;
/** How many of the next voice plan checks fail (a database that is away). */
let planFailures = 0;
/** What the next retry wait does besides moving the clock: wait for the housekeeping. */
let onSleep: () => void | Promise<void> = () => {};

// ---- Users ----

const cal = (calendarId: string, name: string): CalendarAssignment => ({ calendarId, labels: ['yours'], name, color: '#039BE5' });

function person(id: number, name: string, over: Record<string, unknown>): UserConfig {
  return {
    id, telegramId: 1000 + id, name, englishName: name, gender: 'female', language: 'en', culture: 'default',
    location: '', weatherEnabled: false, textSummaryEnabled: true, voiceSummaryEnabled: true, messagingPlatform: 'telegram',
    isAdmin: true, suspendedAt: null, unreachableSince: null, globalRules: [], includeLookaheadInTomorrow: false,
    preferredMorningHour: 7, preferredEveningHour: 19, dailySummaryDays: [0, 1, 2, 3, 4, 5, 6], tomorrowSummaryDays: [0, 1, 2, 3, 4, 5, 6],
    ...over,
  } as unknown as UserConfig;
}
const google = (id: number, name: string, over: Record<string, unknown> = {}) =>
  person(id, name, { calendarSource: 'GOOGLE', googleRefreshToken: 'refresh-token', calendarAssignments: [cal(`${name.toLowerCase()}@gmail.com`, name)], ...over });

const NOA = google(11, 'Noa');
const YAEL = google(12, 'Yael', { language: 'he' });
const DANA = person(13, 'Dana', { calendarSource: 'NATIVE', googleRefreshToken: '' });
const OMER = google(14, 'Omer');
const ITAI = google(15, 'Itai');
/** Her tomorrow summary comes at 23:00. */
const LIOR = google(16, 'Lior', { preferredEveningHour: 23 });
/** A FamCal user who connected Google ("Google as a connection"): FamCal and Google in one read. */
const ZOE = person(17, 'Zoe', { calendarSource: 'NATIVE', googleRefreshToken: 'refresh-token', calendarAssignments: [cal('zoe@gmail.com', 'Zoe G')] });
/** The Shabbat and Yom Tov pause is on for her, in Jerusalem (Sephardi): Shabbat runs from Friday 17:50 to Saturday 18:39, 2026-10-16/17. */
const PIA = google(18, 'Pia', { pauseOnShabbat: true, zmanimCommunity: 'sephardi', latitude: 31.778, longitude: 35.235, elevationM: 754 });
/**
 * On Telegram and WhatsApp both ('all'), a FamCal user with Google (a dead token reaches her as the summary with a reconnect
 * notice after it); Wendy is the same with Google alone (a dead token fails her read, and the notice answers the failure).
 * Their WhatsApp notice goes out once per outage (User.googleReconnectWaNotifiedAt, WhatsApp-quiet spec); Telegram's every pass.
 */
const bothApps = { messagingPlatform: 'all', whatsappPhone: '972500000019', googleReconnectWaNotifiedAt: null as Date | null };
const WANDA = person(19, 'Wanda', { calendarSource: 'NATIVE', googleRefreshToken: 'refresh-token', calendarAssignments: [cal('wanda@gmail.com', 'Wanda G')], ...bothApps });
const WENDY = google(20, 'Wendy', { ...bothApps, whatsappPhone: '972500000020' });
/**
 * On WhatsApp alone (no Telegram), their window open: the scheduled summary is made and sent by the same code a tap on the
 * template runs, and that code answers a dead Google token. Wilma is a FamCal user with Google (the summary, then the
 * notice); Walt has Google alone (the read fails, and the notice answers the failure).
 */
const waOnly = { telegramId: null, messagingPlatform: 'whatsapp', googleReconnectWaNotifiedAt: null as Date | null };
const WILMA = person(21, 'Wilma', { calendarSource: 'NATIVE', googleRefreshToken: 'refresh-token', calendarAssignments: [cal('wilma@gmail.com', 'Wilma G')], whatsappPhone: '972500000021', ...waOnly });
const WALT = google(22, 'Walt', { whatsappPhone: '972500000022', ...waOnly });
const EVERYONE = [NOA, YAEL, DANA, OMER, ITAI, LIOR, ZOE, PIA, WANDA, WENDY, WILMA, WALT];
const nameOf = (chatId: unknown) => EVERYONE.find(u => u.telegramId === Number(chatId))?.name ?? `chat ${String(chatId)}`;

let batch: UserConfig[] = [];

// ---- The reader: each user's planned outcomes, one per readRange call ----

type Outcome = 'ok' | 'empty' | 'fail' | 'token' | 'scopes' | 'boom';
let plans = new Map<number, Outcome[]>();

function item(user: UserConfig, event: CalendarEvent): ReadItem {
  const source = user.calendarSource === 'NATIVE' ? 'famcal' : 'google';
  return {
    source, key: `${source}|${event.summary}`, event: { ...event, provider: source === 'famcal' ? 'native' : 'google' },
    calendar: { id: event.calendarId, source, name: event.calendarName, color: null, mine: true, inLegend: true },
    title: event.summary, kind: 'event', seriesId: null, originalStart: null, recurring: false, rrule: null, hebrewRule: null, hebrewAnchor: null,
  };
}

/** One event at 10:00-11:00 on `day`, on the user's own calendar. */
function dentist(user: UserConfig, day: string): CalendarEvent {
  const calendarId = user.calendarSource === 'NATIVE' ? 'native:cal-dana' : user.calendarAssignments![0].calendarId;
  return {
    summary: `Dentist (${user.name})`, start: new RealDate(il(`${day} 10:00:00`)).toISOString(), end: new RealDate(il(`${day} 11:00:00`)).toISOString(),
    calendarId, calendarName: user.name,
  };
}

/** While set, every read waits for it (a stalled Google): how many wait at once is the batch's concurrency. */
let hold: Promise<void> | null = null;
let readsHeld = 0;
let peakHeld = 0;

async function readRange(user: UserConfig, fromKey: string, toKey: string, opts: ReadRangeOptions): Promise<RangeRead> {
  // The outage run reads FamCal only (G2). It is the database, not Google: it takes no time
  // on the smoke's clock and has no planned outcome; a connected user's FamCal event is there.
  if (opts.sources && opts.sources.length === 1 && opts.sources[0] === 'famcal') {
    log.push(`read ${user.name} ${fromKey}..${toKey} ${opts.deadlineMs} famcal`);
    const window = { from: new RealDate(il(`${fromKey} 00:00:00`)), to: new RealDate(il(`${toKey} 00:00:00`)) };
    const items = user.calendarSource === 'NATIVE' ? [item(user, dentist(user, fromKey))] : [];
    return { window, items, famcal: { status: 'ok', ctx: { viewerId: user.id, partner: null }, calendars: [], partner: null } };
  }
  log.push(`read ${user.name} ${fromKey}..${toKey} ${opts.deadlineMs}`);
  if (hold) {
    peakHeld = Math.max(peakHeld, ++readsHeld);
    await hold;
    readsHeld--;
  }
  clock += readMs;
  const outcome = plans.get(user.id)?.shift();
  if (!outcome) throw new Error(`unplanned read for ${user.name}`);
  if (outcome === 'boom') throw new Error(`the read for ${user.name} broke`);
  const window = { from: new RealDate(il(`${fromKey} 00:00:00`)), to: new RealDate(il(`${toKey} 00:00:00`)) };
  const items = outcome === 'ok' ? [item(user, dentist(user, fromKey))] : [];
  if (user.calendarSource === 'NATIVE' && user.googleRefreshToken) {
    // A connected user: the FamCal half always answers, with their FamCal event; Google as planned.
    const google: RangeRead['google'] =
      outcome === 'fail' ? { status: 'error', reason: 'transient', cause: new Error('rateLimitExceeded') }
      : outcome === 'token' ? { status: 'reconnect', reason: 'token' }
      : outcome === 'scopes' ? { status: 'reconnect', reason: 'scopes' }
      : { status: 'ok', calendars: [], goneIds: [], partial: null, stale: false };
    return {
      window, items: [item(user, dentist(user, fromKey))], google,
      famcal: { status: 'ok', ctx: { viewerId: user.id, partner: null }, calendars: [], partner: null },
    };
  }
  if (user.calendarSource === 'NATIVE') {
    return { window, items, famcal: { status: 'ok', ctx: { viewerId: user.id, partner: null }, calendars: [], partner: null } };
  }
  const read: RangeRead['google'] =
    outcome === 'fail' ? { status: 'error', reason: 'transient', cause: new Error('rateLimitExceeded') }
    : outcome === 'token' ? { status: 'reconnect', reason: 'token' }
    : outcome === 'scopes' ? { status: 'reconnect', reason: 'scopes' }
    : { status: 'ok', calendars: [], goneIds: [], partial: null, stale: false };
  return { window, items, google: read };
}

// ---- Redis, in memory: the dedup marks ----

const store = new Map<string, string>();
const fakeRedis = {
  get: async (key: string) => store.get(key) ?? null,
  set: async (key: string, value: unknown) => {
    if (key.startsWith('summary:dedup:')) {
      const [, , type, userId, date] = key.split(':');
      log.push(`mark ${nameOf(1000 + Number(userId))} ${type} ${date}`);
    }
    store.set(key, String(value));
    return 'OK';
  },
  del: async (key: string) => (store.delete(key) ? 1 : 0),
};

// ---- Telegram and the voice note ----

let nextMessageId = 1;
const telegram = {
  sendMessage: async (chatId: number | string, text: string, options?: { replyMarkup?: { inline_keyboard?: { web_app?: { url: string } }[][] } }) => {
    const button = options?.replyMarkup?.inline_keyboard?.[0]?.[0]?.web_app?.url;
    const kind = button?.includes('/refresh-token') ? 'token' : 'summary';
    log.push(`send ${nameOf(chatId)} ${kind}`);
    sent.push({ name: nameOf(chatId), text, ...(button ? { button } : {}) });
    return nextMessageId++;
  },
  updateMessage: async () => {},
  deleteMessage: async () => {},
  sendTypingIndicator: async () => undefined,
};

/** WhatsApp's service: records each send. */
const whatsapp = {
  sendMessage: async (chatId: number | string, text: string, options?: { whatsappTemplate?: { name: string; buttonPayload?: string } }) => {
    waSent.push({ chatId: String(chatId), text, ...(options?.whatsappTemplate ? { template: options.whatsappTemplate.name, buttonPayload: options.whatsappTemplate.buttonPayload } : {}) });
    log.push(`wa ${options?.whatsappTemplate?.name ?? 'text'}`);
    return 'wamid';
  },
  updateMessage: async () => {},
  deleteMessage: async () => {},
  sendTypingIndicator: async () => undefined,
  sendVoice: async () => {},
};

/** A WhatsApp send that fails (the Cloud API refused the template). */
let whatsappFails = false;

/** The AI answers with blank text (an empty summary). */
let blankSummary = false;

/** The AI: records each prompt under the user it names, and answers with that name. */
async function generateAICompletion(prompt: string): Promise<AICompletionResult> {
  const named = EVERYONE.filter(u => prompt.includes(u.name));
  const name = named.length === 1 ? named[0].name : `?${named.map(u => u.name).join('/')}`;
  prompts.push({ name, prompt });
  if (blankSummary) return { text: '  ', usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn', model: 'fake-model', durationMs: 0 };
  return { text: `Summary for ${name}`, usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'end_turn', model: 'fake-model', durationMs: 0 };
}

// ---- Stubs: static imports go through Module._load, import() through the ES module hooks ----

type SummaryModule = typeof import('../src/services/telegram/summary');
let loadedSummary: SummaryModule | undefined;
const summaryModule = (): SummaryModule => {
  if (!loadedSummary) throw new Error('summary.ts is not loaded yet');
  return loadedSummary;
};

const SRC = path.resolve(__dirname, '../src');
const stubs: Record<string, object> = {
  [`${SRC}/services/calendar-read/index.ts`]: {
    readRange,
    sourcesFor: (u: UserConfig) => (u.calendarSource === 'NATIVE' ? ['famcal'] : ['google']),
  },
  [`${SRC}/services/calendar-provider/index.ts`]: {
    getCalendarAssignmentsForUser: async (u: UserConfig) =>
      u.id === ZOE.id ? [cal('native:cal-zoe', 'Zoe'), ...(u.calendarAssignments ?? [])]
      : u.calendarSource === 'NATIVE' ? [cal('native:cal-dana', 'Dana')] : (u.calendarAssignments ?? []),
  },
  [`${SRC}/services/user-service.ts`]: {
    getAllUsers: async () => batch,
    // A WhatsApp chat's id is the person's number: the tap's path (and the scheduled direct send) reads the row by it
    getUserByIdentifier: async (id: number | string) => (typeof id === 'string' ? EVERYONE.find(u => u.whatsappPhone === id) ?? null : null),
    getWhatsAppChatId: (u: UserConfig) => u.whatsappPhone || u.whatsappBsuid || null,
    whatsAppAddressKind: () => 'phone',
    clearGoogleRefreshToken: async (telegramId: bigint) => {
      tokensCleared.push(Number(telegramId));
    },
  },
  [`${SRC}/services/native-reminders/open-reminders.ts`]: {
    addDigestReminders: async (_user: UserConfig, events: CalendarEvent[]) => ({ events, moreCount: 0 }),
  },
  [`${SRC}/services/ai-provider.ts`]: {
    generateAICompletion,
    streamAICompletion: async () => {
      throw new Error('a scheduled summary never streams');
    },
  },
  [`${SRC}/services/telegram/bot.ts`]: { getMessagingService: () => telegram },
  [`${SRC}/services/messaging/index.ts`]: {
    MessagingPlatform: { TELEGRAM: 'telegram', WHATSAPP: 'whatsapp' },
    MessageFormat: { HTML: 'html', MARKDOWN: 'markdown', PLAIN: 'plain' },
    getMessagingService: (platform: string) => {
      if (platform !== 'whatsapp') throw new Error('no other platform in this smoke');
      // Only the reconnect notice's template (famcal_notify, no button) fails when asked to: the summary's own sends go on
      return whatsappFails ? { ...whatsapp, sendMessage: async (chatId: string, text: string, options?: { whatsappTemplate?: { name: string; buttonPayload?: string } }) => {
        if (options?.whatsappTemplate?.name.startsWith('famcal_notify') && !options.whatsappTemplate.buttonPayload) throw new Error('WhatsApp refused the send');
        return whatsapp.sendMessage(chatId, text, options);
      } } : whatsapp;
    },
  },
  [`${SRC}/services/telegram/voice.ts`]: {
    sendVoiceMessage: async (chatId: number | string, text: string) => {
      voices.push({ name: nameOf(chatId), text });
    },
    sendWeeklyVoiceMessage: async () => {},
  },
  [`${SRC}/services/telegram/commands.ts`]: { sendSetupNudgeIfNeeded: async () => false },
  [`${SRC}/services/analytics-service.ts`]: { trackActivityAsync: () => {}, addBreadcrumb: () => {} },
  [`${SRC}/services/subscription-service.ts`]: {
    checkFeatureAccess: async (_id: number, feature: string) => {
      if (feature === 'voice_summary' && planFailures > 0) {
        planFailures--;
        throw new Error('the plan could not be read (smoke)');
      }
      return { allowed: feature !== 'voice_summary' || voiceInPlan };
    },
    incrementUsage: async () => {},
  },
  [`${SRC}/lib/timezone.ts`]: { resolveUserTimezone: async () => IL },
  [`${SRC}/utils/redis.ts`]: { redis: fakeRedis },
  [`${SRC}/utils/prisma.ts`]: {
    prisma: {
      adminSettings: { findUnique: async () => ({ remindersEnabled: false }) },
      // The daily handler's housekeeping: the reminder users, and the OAuth clean-up at 04:00 UTC.
      user: {
        update: async ({ where, data }: { where: { id: number }; data: Record<string, unknown> }) => {
          userWrites.push({ id: where.id, data });
          // The row a later pass loads: what getAllUsers hands out is these objects
          const row = EVERYONE.find(u => u.id === where.id);
          if (row) Object.assign(row, data);
          return row;
        },
        findMany: async () => {
          log.push('housekeeping: reminder users');
          return [NOA, DANA].map(u => ({
            id: u.id, telegramId: BigInt(u.telegramId!), googleRefreshToken: u.googleRefreshToken, calendarAssignments: [],
            calendarSource: u.calendarSource, pairingId: null, defaultReminderMinutes: 15, pickupRemindersEnabled: true,
            language: u.language, name: u.name, location: '',
          }));
        },
      },
      oAuthState: {
        deleteMany: async () => {
          log.push('housekeeping: OAuth clean-up');
          return { count: 0 };
        },
      },
    },
  },
  [`${SRC}/services/reminder-cache.ts`]: {
    syncReminderCache: async (users: unknown[]) => {
      log.push(`housekeeping: ${users.length} reminder users synced`);
    },
    setGlobalRemindersEnabled: async () => {
      log.push('housekeeping: reminders switch set');
    },
    // The sync builds each entry with toEntry (the sealing is smoke-reminders'), and the
    // hourly run deletes the legacy key; neither belongs to the housekeeping log.
    toEntry: (user: unknown) => user,
    // The admission rule (the push rule has its own smoke): every user here has a Telegram chat.
    alertChannelOf: (user: { telegramId: unknown }) => (user.telegramId != null ? 'telegram' : null),
    purgeLegacyReminderCache: async () => {},
  },
  [`${SRC}/utils/encryption.ts`]: { safeDecrypt: (value: string) => value, readStoredToken: (value: string) => value },
  // The daily handler imports the senders through the package index; it gets summary.ts's own.
  [`${SRC}/services/telegram/index.ts`]: {
    sendDailySummaryToAll: (options?: { filterByHour?: boolean }) => summaryModule().sendDailySummaryToAll(options),
  },
  [`${SRC}/lib/error-capture.ts`]: {
    captureError: (error: unknown, context: string, _extra?: unknown, severity = 'error') => {
      captured.push({ context, severity, message: error instanceof Error ? error.message : String(error) });
    },
    captureWarning: (message: string, context: string) => {
      captured.push({ context, severity: 'warning', message });
      if (context.startsWith('summary-')) log.push(`warn ${context} ${message}`);
    },
    captureInfo: () => {},
  },
  [`${SRC}/utils/error-notifier.ts`]: {
    notifyAdminWarning: async (title: string) => {
      log.push(`admin ${title}`);
    },
    notifyAdminError: async (title: string) => {
      log.push(`admin error ${title}`);
    },
  },
};

const ModuleInternals = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown, isMain: boolean) => string;
};
// @hebcal/core is ESM-only and tsx loads src/ as CommonJS (see smoke-week-lookahead.ts).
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
(globalThis as { smokeStubs?: typeof stubs }).smokeStubs = stubs;
Module.registerHooks({
  load(url, context, nextLoad) {
    const file = url.startsWith('file:') ? fileURLToPath(url.split('?')[0]) : '';
    const stub = stubs[file];
    if (!stub) return nextLoad(url, context);
    const names = Object.keys(stub).map(name => `export const ${name} = fake.${name};`).join('\n');
    return { format: 'module', shortCircuit: true, source: `const fake = globalThis.smokeStubs[${JSON.stringify(file)}];\n${names}\n` };
  },
});

// ---- One scheduled run ----

/** Friday 16 October 2026, 07:00 in Israel: every user's morning hour. */
const MORNING = il('2026-10-16 07:00:00');

function reset(users: UserConfig[], userPlans: [UserConfig, Outcome[]][], startAt = MORNING) {
  batch = users;
  plans = new Map(userPlans.map(([u, p]) => [u.id, [...p]]));
  clock = startAt;
  readMs = 2_000;
  log = [];
  sleeps = [];
  sent = [];
  voices = [];
  prompts = [];
  captured = [];
  tokensCleared = [];
  waSent = [];
  userWrites = [];
  batchLines = [];
  pauseLines = [];
  unwantedLines = [];
  voiceInPlan = true;
  planFailures = 0;
  onSleep = () => {};
  store.clear();
}

const OUTAGE_EN = enMessages.bot.errors.googleOutageNote;
const OUTAGE_HE = heMessages.bot.errors.googleOutageNote;
const TOKEN_TEXT = `${enMessages.bot.tokenExpired.title}\n\n${enMessages.bot.tokenExpired.message}`;
const SCOPES_TEXT = `${enMessages.bot.insufficientScopes.title}\n\n${enMessages.bot.insufficientScopes.message}`;

const textOf = (name: string) => sent.filter(s => s.name === name).map(s => s.text);
const voiceOf = (name: string) => voices.filter(v => v.name === name).map(v => v.text);
const promptsOf = (name: string) => prompts.filter(p => p.name === name).map(p => p.prompt);
const readsOf = (name: string) => log.filter(l => l.startsWith(`read ${name} `));
/** What summary.ts itself reported to Sentry; the reader's own warnings are not checked here. */
const reported = () => captured.filter(c => c.context.startsWith('summary-')).map(c => `${c.context} ${c.severity} ${c.message}`);

/** Waits, in real time, until `done()` or 2 s have passed. */
async function until(done: () => boolean): Promise<void> {
  const started = performance.now();
  while (!done() && performance.now() - started < 2_000) await new Promise(resolve => setTimeout(resolve, 5));
}

async function main() {
  const summary = await import('../src/services/telegram/summary');
  loadedSummary = summary;
  const { filterUsersForSummary } = await import('../src/lib/summary-scheduling');
  const { handleDailySummary } = await import('../src/cron/handlers');
  // The checks below read one user after another on a single fake clock (each read adds its
  // time to it), so their timelines hold at one user at a time; the last check runs the
  // real limit.
  summary.__setSummaryConcurrencyForTests(1);
  summary.__setScheduledRetrySleepForTests(async (ms: number) => {
    await onSleep();
    log.push(`sleep ${ms}`);
    sleeps.push(ms);
    clock += ms;
  });
  // The batch's own closing line; everything else the code logs is left alone.
  const realLog = console.log;
  console.log = (...args: unknown[]) => {
    const line = args.map(String).join(' ');
    if (line.startsWith('[Batch Summary]') && line.includes(' done: ')) batchLines.push(line);
    else if (line.startsWith('[pause]')) pauseLines.push(line);
    else if (line.endsWith('; none is written')) unwantedLines.push(line);
    else realLog(...args);
  };

  // ---- The batch: three Google users fail, a FamCal user and another Google user don't ----

  reset([ITAI, NOA, YAEL, DANA, OMER], [[ITAI, ['ok']], [NOA, ['fail', 'ok']], [YAEL, ['fail', 'fail']], [DANA, ['ok']], [OMER, ['fail', 'token']]]);
  const batchResult = await summary.sendDailySummaryToAll({ filterByHour: true });
  const batchLog = batchLines;

  await check('the batch, in its own order: the users whose reads answer are delivered before the retries; one count to Sentry and one wait, then each set-aside user is retried once, in order', () => {
    assertList(log, [
      'read Itai 2026-10-16..2026-10-17 30000',
      'send Itai summary',
      'mark Itai daily 2026-10-16',
      'read Noa 2026-10-16..2026-10-17 30000',
      'read Yael 2026-10-16..2026-10-17 30000',
      'read Dana 2026-10-16..2026-10-17 30000',
      'send Dana summary',
      'mark Dana daily 2026-10-16',
      'read Omer 2026-10-16..2026-10-17 30000',
      'warn summary-google-retry 3 scheduled summaries set aside for a Google retry',
      'sleep 24000',
      'read Noa 2026-10-16..2026-10-17 15000',
      'send Noa summary',
      'mark Noa daily 2026-10-16',
      'read Yael 2026-10-16..2026-10-17 15000',
      'read Yael 2026-10-16..2026-10-17 15000 famcal',
      'send Yael summary',
      'mark Yael daily 2026-10-16',
      'read Omer 2026-10-16..2026-10-17 15000',
      'send Omer token',
      'admin Token Expired',
    ], 'the run');
  });

  await check('the wait ends 30 s after the first failure (Noa at 07:00:04), not 30 s after the loop', () => {
    assertList(sleeps.map(String), ['24000'], 'sleeps');
  });

  await check('retry ok: the normal summary, with the retry\'s events, and no outage line', () => {
    assertList(textOf('Noa').map(t => t.split('\n')[0]), ['Summary for Noa'], 'Noa\'s messages');
    assert(!textOf('Noa')[0].includes(OUTAGE_EN), 'the outage line is in a normal summary');
    assert(promptsOf('Noa').length === 1 && promptsOf('Noa')[0].includes('Dentist (Noa)'), 'the retry\'s event is not in the prompt');
    assert(voiceOf('Noa').length === 1 && !voiceOf('Noa')[0].includes(OUTAGE_EN), `voice ${JSON.stringify(voiceOf('Noa'))}`);
  });

  await check('retry fails again: the summary goes out without Google, with the outage line in the text and the voice note (Hebrew)', () => {
    assertList(readsOf('Yael'), [
      'read Yael 2026-10-16..2026-10-17 30000',
      'read Yael 2026-10-16..2026-10-17 15000',
      'read Yael 2026-10-16..2026-10-17 15000 famcal',
    ], 'Yael\'s reads: the outage run reads FamCal only');
    assert(textOf('Yael').length === 1 && textOf('Yael')[0].startsWith('Summary for Yael'), `Yael's messages ${JSON.stringify(textOf('Yael'))}`);
    assert(textOf('Yael')[0].includes(OUTAGE_HE), `no Hebrew outage line in ${JSON.stringify(textOf('Yael')[0])}`);
    assert(voiceOf('Yael').length === 1 && voiceOf('Yael')[0].includes(OUTAGE_HE), `voice ${JSON.stringify(voiceOf('Yael'))}`);
    assert(promptsOf('Yael').length === 1 && !promptsOf('Yael')[0].includes('Dentist'), 'the outage prompt lists Google events');
  });

  await check('retry finds a dead token: the token text with the refresh button and an admin notice, no outage run, no dedup mark (A-24)', () => {
    assertList(sent.filter(s => s.name === 'Omer').map(s => s.text), [TOKEN_TEXT], 'Omer\'s messages');
    assert(sent.find(s => s.name === 'Omer')?.button === 'https://famcal.test/refresh-token?user_id=1014', `button ${sent.find(s => s.name === 'Omer')?.button}`);
    assert(promptsOf('Omer').length === 0, 'Omer got a summary');
    assert(!log.some(l => l.startsWith('mark Omer')), 'Omer has a dedup mark');
  });

  await check('a set-aside first attempt reports no error; the batch counts them once; the outage run leaves one warning; the dead token is reported as before', () => {
    assertList(reported(), [
      'summary-google-retry warning 3 scheduled summaries set aside for a Google retry',
      'summary-google-outage warning GOOGLE_FETCH_FAILED',
      'summary-batch-user error GOOGLE_TOKEN_EXPIRED',
    ], 'captured');
  });

  await check('the batch logs one closing line: what it delivered, how many it set aside, and its total time', () => {
    assertList(batchLog, ['[Batch Summary] daily done: processed=4 set aside=3 total=40000ms'], 'the closing line');
  });

  await check('the result counts the four summaries delivered', () => {
    assert(batchResult.processed === 4, `processed ${batchResult.processed}`);
  });

  await check('a user whose first read answers is read once and never retried', () => {
    assertList(log.filter(l => l.includes('Itai')), ['read Itai 2026-10-16..2026-10-17 30000', 'send Itai summary', 'mark Itai daily 2026-10-16'], 'Itai');
  });

  // ---- The outage guideline: the same user and clock, retry ok with nothing vs a second outage ----

  reset([NOA], [[NOA, ['fail', 'empty']]]);
  await summary.sendDailySummaryToAll({ filterByHour: true });
  const emptyDay = promptsOf('Noa');
  const emptyText = textOf('Noa');
  reset([NOA], [[NOA, ['fail', 'fail']]]);
  await summary.sendDailySummaryToAll({ filterByHour: true });
  const outage = promptsOf('Noa');
  const outageText = textOf('Noa');
  const outageMarks = log.filter(l => l.startsWith('mark '));

  await check('the outage prompt is the empty-day prompt plus exactly one guideline line', () => {
    assert(emptyDay.length === 1 && outage.length === 1, `prompts ${emptyDay.length}, ${outage.length}`);
    const a = emptyDay[0].split('\n');
    const b = outage[0].split('\n');
    assert(b.length === a.length + 1, `lines ${a.length} -> ${b.length}`);
    const at = b.findIndex((line, i) => line !== a[i]);
    assert(at >= 0 && JSON.stringify([...b.slice(0, at), ...b.slice(at + 1)]) === JSON.stringify(a), 'more than one line differs');
    assert(b[at].startsWith('- '), `the added line is not a guideline: ${b[at]}`);
  });

  await check('the outage summary is the empty-day summary plus the outage line, and it is marked sent', () => {
    assert(emptyText.length === 1 && !emptyText[0].includes(OUTAGE_EN), `empty-day text ${JSON.stringify(emptyText)}`);
    assert(outageText.length === 1 && outageText[0].startsWith(emptyText[0]) && outageText[0].includes(OUTAGE_EN), `outage text ${JSON.stringify(outageText)}`);
    assertList(outageMarks, ['mark Noa daily 2026-10-16'], 'marks');
  });

  // ---- No failure, no wait ----

  reset([NOA, DANA], [[NOA, ['ok']], [DANA, ['ok']]]);
  await summary.sendDailySummaryToAll({ filterByHour: true });

  await check('a batch with no Google failure never waits and reads each user once, with the scheduled 30 s deadline', () => {
    assertList(log.filter(l => l.startsWith('read ') || l.startsWith('sleep')), [
      'read Noa 2026-10-16..2026-10-17 30000',
      'read Dana 2026-10-16..2026-10-17 30000',
    ], 'reads');
  });

  // ---- A slow batch: 30 s have already passed when the loop ends ----

  reset([NOA, DANA], [[NOA, ['fail', 'ok']], [DANA, ['ok']]]);
  readMs = 40_000;
  await summary.sendDailySummaryToAll({ filterByHour: true });

  await check('when 30 s have passed by the end of the loop, the retry runs at once', () => {
    assertList(log.filter(l => l.startsWith('read ') || l.startsWith('sleep') || l.startsWith('send ')), [
      'read Noa 2026-10-16..2026-10-17 30000',
      'read Dana 2026-10-16..2026-10-17 30000',
      'send Dana summary',
      'read Noa 2026-10-16..2026-10-17 15000',
      'send Noa summary',
    ], 'run');
  });

  // ---- The retry keeps the first attempt's day across local midnight (A-7) ----

  reset([NOA], [[NOA, ['fail', 'ok']]], il('2026-10-16 23:59:50'));
  await summary.sendTomorrowSummaryToAll();

  await check('a tomorrow summary retried after local midnight reads and shapes the first attempt\'s day', () => {
    assertList(log, [
      'read Noa 2026-10-17..2026-10-18 30000',
      'warn summary-google-retry 1 scheduled summaries set aside for a Google retry',
      'sleep 30000',
      'read Noa 2026-10-17..2026-10-18 15000',
      'send Noa summary',
    ], 'run');
    assert(promptsOf('Noa').length === 1 && promptsOf('Noa')[0].includes('Saturday, October 17, 2026'), 'the prompt is not for Saturday 17 October');
    assert(promptsOf('Noa')[0].includes('Dentist (Noa)'), 'the day\'s event is not in the prompt');
  });

  // ---- Missing scopes on the retry: Sentry only, as on any scheduled run (A-25) ----

  reset([NOA], [[NOA, ['fail', 'scopes']]]);
  await summary.sendDailySummaryToAll({ filterByHour: true });

  await check('retry finds missing scopes: no message, no token cleared, no dedup mark, no outage run, Sentry only (A-25)', () => {
    assertList(log, [
      'read Noa 2026-10-16..2026-10-17 30000',
      'warn summary-google-retry 1 scheduled summaries set aside for a Google retry',
      'sleep 30000',
      'read Noa 2026-10-16..2026-10-17 15000',
    ], 'run');
    assert(sent.length === 0 && prompts.length === 0 && tokensCleared.length === 0, `sent ${sent.length}, prompts ${prompts.length}, cleared ${tokensCleared.length}`);
    assertList(reported(), [
      'summary-google-retry warning 1 scheduled summaries set aside for a Google retry',
      'summary-batch-user error GOOGLE_INSUFFICIENT_SCOPES',
    ], 'captured');
  });

  // ---- A 23:00 tomorrow summary whose retry lands after midnight: marked for the batch's date ----

  reset([LIOR], [[LIOR, ['fail', 'ok']]], il('2026-10-16 23:59:20'));
  readMs = 15_000;
  await summary.sendTomorrowSummaryToAll({ filterByHour: true });
  const lateRun = [...log];
  clock = il('2026-10-17 23:00:00');
  const nextEvening = await filterUsersForSummary([LIOR], 'tomorrow');

  await check('a 23:00 tomorrow summary retried after midnight is marked for the batch\'s date, so the next evening\'s still goes out', () => {
    // The batch at 23:59:20, the first failure at 23:59:35, the retry at 00:00:05.
    assertList(lateRun, [
      'read Lior 2026-10-17..2026-10-18 30000',
      'warn summary-google-retry 1 scheduled summaries set aside for a Google retry',
      'sleep 30000',
      'read Lior 2026-10-17..2026-10-18 15000',
      'send Lior summary',
      'mark Lior tomorrow 2026-10-16',
    ], 'run');
    assert(store.has('summary:dedup:tomorrow:16:2026-10-16'), `marks ${JSON.stringify([...store.keys()])}`);
    assert(nextEvening.eligible.length === 1 && nextEvening.skippedDedup === 0, `at 23:00 on 17 October: ${JSON.stringify({ eligible: nextEvening.eligible.length, dedup: nextEvening.skippedDedup })}`);
  });

  // ---- The daily run's housekeeping runs beside the batch, not after its retries ----

  reset([NOA, DANA], [[NOA, ['fail', 'ok']], [DANA, ['ok']]]);
  onSleep = () => until(() => log.includes('housekeeping: OAuth clean-up'));
  const handled = await handleDailySummary();

  await check('the daily cron run syncs the reminder cache and cleans up OAuth states beside the batch: done before the retry wait ends', () => {
    const housekeeping = log.filter(l => l.startsWith('housekeeping: '));
    assertList(housekeeping, [
      'housekeeping: reminder users',
      'housekeeping: 2 reminder users synced',
      'housekeeping: reminders switch set',
      'housekeeping: OAuth clean-up',
    ], 'housekeeping');
    const sleptAt = log.indexOf('sleep 28000');
    assert(sleptAt > 0 && log.lastIndexOf('housekeeping: OAuth clean-up') < sleptAt, `the run ${JSON.stringify(log)}`);
    assertList(log.filter(l => !l.startsWith('housekeeping: ')), [
      'read Noa 2026-10-16..2026-10-17 30000',
      'read Dana 2026-10-16..2026-10-17 30000',
      'send Dana summary',
      'mark Dana daily 2026-10-16',
      'warn summary-google-retry 1 scheduled summaries set aside for a Google retry',
      'sleep 28000',
      'read Noa 2026-10-16..2026-10-17 15000',
      'send Noa summary',
      'mark Noa daily 2026-10-16',
    ], 'the summaries');
    assert(handled.success === true && handled.processed === 2, JSON.stringify(handled));
  });

  // ---- A dead token on the first attempt: answered then, never the retry ----

  reset([ITAI, DANA], [[ITAI, ['token']], [DANA, ['ok']]]);
  await summary.sendDailySummaryToAll({ filterByHour: true });

  await check('a dead token on the first attempt gets the token text and the admin notice, with no wait and no retry', () => {
    assertList(log, [
      'read Itai 2026-10-16..2026-10-17 30000',
      'send Itai token',
      'admin Token Expired',
      'read Dana 2026-10-16..2026-10-17 30000',
      'send Dana summary',
      'mark Dana daily 2026-10-16',
    ], 'run');
  });

  // ---- Concurrency: a Google stall costs the batch one wait per four users, not one per user ----

  await check('six Google users behind a stalled Google: four reads in flight at once, the first four users first; every user delivered once, the set-aside ones retried once after one wait, four at a time; a user whose read throws leaves the others alone; the counts equal the one-at-a-time run', async () => {
    const gs = [21, 22, 23, 24, 25, 26].map(id => google(id, `G${id - 20}`));
    const boom = google(27, 'G7');
    EVERYONE.push(...gs, boom);
    const run = async (concurrency: number, held: boolean) => {
      summary.__setSummaryConcurrencyForTests(concurrency);
      reset([...gs, boom], [...gs.map((g): [UserConfig, Outcome[]] => [g, ['fail', 'ok']]), [boom, ['boom']]]);
      peakHeld = 0;
      readsHeld = 0;
      let release: () => void = () => {};
      if (held) hold = new Promise<void>(resolve => { release = resolve; });
      const phases: number[] = [];
      onSleep = async () => {
        // The retry's turn: stall it too, to see it is four at a time as well.
        if (!held) return;
        peakHeld = 0;
        hold = new Promise<void>(resolve => { release = resolve; });
        setTimeout(() => { phases.push(peakHeld); release(); hold = null; }, 60);
      };
      const running = summary.sendDailySummaryToAll({ filterByHour: true });
      if (held) {
        await until(() => readsHeld >= 4);
        await new Promise(resolve => setTimeout(resolve, 30));
        phases.unshift(peakHeld);
        // The pool takes users in order; within a wave the reads may start in any order (Node 22
        // and 24 schedule the users' first awaits differently), so the wave is compared as a set.
        const firstWave = log.filter(l => l.startsWith('read ')).map(l => l.split(' ')[1]).sort().join();
        assert(firstWave === 'G1,G2,G3,G4', `the first reads ${firstWave}`);
        hold = null;
        release();
      }
      const result = await running;
      hold = null;
      return { result, phases, log: [...log], batchLines: [...batchLines], sleeps: [...sleeps], reports: reported() };
    };
    const wide = await run(4, true);
    assert(wide.phases.join() === '4,4', `most reads in flight at once, first wave then retries: ${wide.phases}`);
    const count = (lines: string[], prefix: string) => lines.filter(l => l.startsWith(prefix)).length;
    for (const g of gs) {
      assert(sent.filter(x => x.name === g.name).length === 1, `${g.name} got ${sent.filter(x => x.name === g.name).length} summaries`);
      assert(wide.log.filter(l => l === `mark ${g.name} daily 2026-10-16`).length === 1, `${g.name} marks`);
      assert(wide.log.filter(l => l.startsWith(`read ${g.name} `)).length === 2, `${g.name} reads`);
    }
    assert(sent.every(x => x.name !== 'G7'), 'the user whose read broke got a summary');
    assert(wide.sleeps.length === 1 && wide.log.filter(l => l.startsWith('warn summary-google-retry')).join() === 'warn summary-google-retry 6 scheduled summaries set aside for a Google retry', `sleeps ${wide.sleeps}, log ${wide.log.filter(l => l.includes('retry'))}`);
    assert(wide.reports.some(r => r.includes('the read for G7 broke')) || captured.some(c => c.context === 'summary-batch-user'), `no report for G7: ${JSON.stringify(captured)}`);
    assert(wide.result.processed === 6, `processed ${wide.result.processed}`);
    assert(wide.batchLines.join().includes('processed=6 set aside=6'), `closing line ${wide.batchLines}`);
    const wideMarks = count(wide.log, 'mark ');
    const narrow = await run(1, false);
    assert(narrow.result.processed === wide.result.processed && count(narrow.log, 'mark ') === wideMarks && narrow.sleeps.length === wide.sleeps.length,
      `one at a time: processed ${narrow.result.processed}, marks ${count(narrow.log, 'mark ')}, sleeps ${narrow.sleeps.length}`);
    summary.__setSummaryConcurrencyForTests(1);
  });

  // ---- G2: a connected user's FamCal half is never hidden by Google ----

  reset([ZOE], [[ZOE, ['token']]]);
  await summary.sendDailySummaryToAll({ filterByHour: true });
  const zoeTokenLog = log;
  const zoeTokenSent = sent;
  const zoePrompts = promptsOf('Zoe');

  await check('G2 a dead token for a FamCal user with Google: the summary goes out with the FamCal events, then the token text with the refresh button, and it is marked sent', () => {
    assertList(zoeTokenLog.filter(l => !l.startsWith('housekeeping')), [
      'read Zoe 2026-10-16..2026-10-17 30000',
      'send Zoe summary',
      'send Zoe token',
      'admin Token Expired',
      'mark Zoe daily 2026-10-16',
    ], 'the run');
    assert(zoePrompts.length === 1 && zoePrompts[0].includes('Dentist (Zoe)'), 'the FamCal event is not in the prompt');
    assert(zoeTokenSent[1]?.text === TOKEN_TEXT && zoeTokenSent[1]?.button === 'https://famcal.test/refresh-token?user_id=1017', `token message ${JSON.stringify(zoeTokenSent[1])}`);
  });

  reset([ZOE], [[ZOE, ['scopes']]]);
  await summary.sendDailySummaryToAll({ filterByHour: true });
  const zoeScopesLog = log;
  const zoeScopesSent = sent;

  await check('G2 missing permissions for a FamCal user with Google: the summary goes out, then the missing-permissions text (as on demand), not the token one', () => {
    assertList(zoeScopesLog.filter(l => !l.startsWith('housekeeping')), [
      'read Zoe 2026-10-16..2026-10-17 30000',
      'send Zoe summary',
      'send Zoe token',
      'admin Insufficient Scopes',
      'mark Zoe daily 2026-10-16',
    ], 'the run');
    assert(zoeScopesSent[1]?.text === SCOPES_TEXT && zoeScopesSent[1]?.button === 'https://famcal.test/refresh-token?user_id=1017', `scopes message ${JSON.stringify(zoeScopesSent[1])}`);
  });

  reset([ZOE], [[ZOE, ['fail', 'fail']]]);
  await summary.sendDailySummaryToAll({ filterByHour: true });

  await check('G2 Google down twice for a FamCal user with Google: the outage run reads FamCal only, and the summary has the FamCal event and the outage line', () => {
    assertList(readsOf('Zoe'), [
      'read Zoe 2026-10-16..2026-10-17 30000',
      'read Zoe 2026-10-16..2026-10-17 15000',
      'read Zoe 2026-10-16..2026-10-17 15000 famcal',
    ], 'reads');
    assert(promptsOf('Zoe').length === 1 && promptsOf('Zoe')[0].includes('Dentist (Zoe)'), 'the FamCal event is not in the outage prompt');
    assert(textOf('Zoe').length === 1 && textOf('Zoe')[0].includes(OUTAGE_EN), `texts ${JSON.stringify(textOf('Zoe'))}`);
    assert(log.includes('mark Zoe daily 2026-10-16'), 'not marked sent');
  });

  // ---- WhatsApp stays quiet: the reconnect notice goes out on WhatsApp once per outage (spec 2026-12-22) ----

  /** The reconnect notice's WhatsApp sends: the Utility template with no button (the summary's own templates carry one). */
  const waNotices = () => waSent.filter(w => w.template?.startsWith('famcal_notify') && !w.buttonPayload).length;
  /** Telegram's reconnect notices: the message with the refresh button. */
  const tgNotices = (name: string) => sent.filter(s => s.name === name && s.button?.includes('/refresh-token')).length;
  /** Writes of the once-per-outage mark. */
  const marksWritten = () => userWrites.filter(w => 'googleReconnectWaNotifiedAt' in w.data);
  const pass = async (users: UserConfig[], plan: [UserConfig, Outcome[]][]) => {
    reset(users, plan);
    await summary.sendDailySummaryToAll({ filterByHour: true });
  };

  await check('reconnect notice, a summary that kept FamCal while Google needs reconnecting: WhatsApp hears once per outage (Telegram every pass), a token saved ends the outage, and the next one is told again', async () => {
    WANDA.googleReconnectWaNotifiedAt = null;
    await pass([WANDA], [[WANDA, ['token']]]);
    assert(tgNotices('Wanda') === 1 && waNotices() === 1, `first pass: Telegram ${tgNotices('Wanda')}, WhatsApp ${waNotices()}`);
    assert(marksWritten().length === 1 && marksWritten()[0].id === 19 && marksWritten()[0].data.googleReconnectWaNotifiedAt instanceof Date, `the mark: ${JSON.stringify(userWrites)}`);
    // The second failing pass: the person's row now holds the mark
    await pass([WANDA], [[WANDA, ['token']]]);
    assert(tgNotices('Wanda') === 1, `second pass, Telegram ${tgNotices('Wanda')} (it goes every pass)`);
    assert(waNotices() === 0 && userWrites.length === 0, `second pass: WhatsApp ${waNotices()}, writes ${JSON.stringify(userWrites)}`);
    assert(!reported().some(r => r.includes('summary-token-expired-notify')), `second pass reported ${JSON.stringify(reported())}`);
    // A new token is saved (every such write clears the mark), and Google breaks again
    WANDA.googleReconnectWaNotifiedAt = null;
    await pass([WANDA], [[WANDA, ['scopes']]]);
    assert(tgNotices('Wanda') === 1 && waNotices() === 1 && marksWritten().length === 1, `after a token save: Telegram ${tgNotices('Wanda')}, WhatsApp ${waNotices()}, writes ${JSON.stringify(userWrites)}`);
    WANDA.googleReconnectWaNotifiedAt = null;
  });

  await check('reconnect notice, a read that fails on a dead token (the failure path): WhatsApp hears once per outage too, Telegram every pass', async () => {
    WENDY.googleReconnectWaNotifiedAt = null;
    await pass([WENDY], [[WENDY, ['token']]]);
    assert(tgNotices('Wendy') === 1 && waNotices() === 1 && marksWritten().length === 1, `first: Telegram ${tgNotices('Wendy')}, WhatsApp ${waNotices()}, writes ${JSON.stringify(userWrites)}`);
    await pass([WENDY], [[WENDY, ['token']]]);
    assert(tgNotices('Wendy') === 1 && waNotices() === 0 && userWrites.length === 0, `second: Telegram ${tgNotices('Wendy')}, WhatsApp ${waNotices()}, writes ${JSON.stringify(userWrites)}`);
    WENDY.googleReconnectWaNotifiedAt = null;
  });

  await check('reconnect notice, the WhatsApp send fails: no mark is set, so the next pass tries again; Telegram\'s notice still went out and the failure is reported', async () => {
    WANDA.googleReconnectWaNotifiedAt = null;
    whatsappFails = true;
    try {
      await pass([WANDA], [[WANDA, ['token']]]);
      assert(tgNotices('Wanda') === 1 && waNotices() === 0 && userWrites.length === 0, `failed send: Telegram ${tgNotices('Wanda')}, WhatsApp ${waNotices()}, writes ${JSON.stringify(userWrites)}`);
      assert(reported().some(r => r.includes('summary-token-expired-notify')), `reported ${JSON.stringify(reported())}`);
    } finally {
      whatsappFails = false;
    }
    await pass([WANDA], [[WANDA, ['token']]]);
    assert(waNotices() === 1 && marksWritten().length === 1, `next pass: WhatsApp ${waNotices()}, writes ${JSON.stringify(userWrites)}`);
    WANDA.googleReconnectWaNotifiedAt = null;
  });

  await check('reconnect notice, a Telegram-only person: the notice goes out every pass and no mark is ever written; no WhatsApp send', async () => {
    for (let i = 0; i < 2; i++) {
      await pass([OMER], [[OMER, ['token']]]);
      assert(tgNotices('Omer') === 1 && waSent.length === 0 && userWrites.length === 0, `pass ${i + 1}: Telegram ${tgNotices('Omer')}, WhatsApp ${waSent.length}, writes ${JSON.stringify(userWrites)}`);
    }
  });

  // A person on WhatsApp alone, window open: the scheduled summary runs what a tap runs, and that path answers a dead Google
  // token with its text. The scheduled pass gives that answer once per outage (the tap, the person's own action, every time).
  /** The reconnect texts (dead token or missing permissions) that went to WhatsApp as plain messages. */
  const waTexts = () => waSent.filter(w => !w.template && (w.text.includes(TOKEN_TEXT) || w.text.includes(SCOPES_TEXT))).length;
  /** A scheduled pass over WhatsApp-only people whose 24-hour window is open (the Redis key the webhook keeps). */
  const passWindowOpen = async (users: UserConfig[], plan: [UserConfig, Outcome[]][]) => {
    reset(users, plan);
    for (const u of users) store.set(`wa:window:${u.id}`, String(clock + 20 * 60 * 60 * 1000));
    await summary.sendDailySummaryToAll({ filterByHour: true });
  };

  await check('reconnect notice, WhatsApp alone with the window open (the tap\'s path): the summary that kept FamCal, then the text once per outage; a token saved and a new failure tell again', async () => {
    WILMA.googleReconnectWaNotifiedAt = null;
    await passWindowOpen([WILMA], [[WILMA, ['token']]]);
    assert(waTexts() === 1 && marksWritten().length === 1 && marksWritten()[0].id === 21 && marksWritten()[0].data.googleReconnectWaNotifiedAt instanceof Date, `first pass: ${waTexts()} texts, writes ${JSON.stringify(userWrites)}`);
    assert(log.some(l => l === 'admin Token Expired'), `the admin warning goes every pass: ${log.join(' | ')}`);
    await passWindowOpen([WILMA], [[WILMA, ['token']]]);
    assert(waTexts() === 0 && userWrites.length === 0, `second pass: ${waTexts()} texts, writes ${JSON.stringify(userWrites)}`);
    assert(log.some(l => l === 'admin Token Expired'), 'the admin warning is not part of the person\'s once');
    WILMA.googleReconnectWaNotifiedAt = null;
    await passWindowOpen([WILMA], [[WILMA, ['scopes']]]);
    assert(waTexts() === 1 && marksWritten().length === 1, `after a token save: ${waTexts()} texts, writes ${JSON.stringify(userWrites)}`);
    WILMA.googleReconnectWaNotifiedAt = null;
  });

  await check('reconnect notice, WhatsApp alone with the window open, a read that fails on a dead token (the failure path): the text goes once per outage too', async () => {
    WALT.googleReconnectWaNotifiedAt = null;
    await passWindowOpen([WALT], [[WALT, ['token']]]);
    assert(waTexts() === 1 && marksWritten().length === 1 && marksWritten()[0].id === 22, `first: ${waTexts()} texts, writes ${JSON.stringify(userWrites)}`);
    await passWindowOpen([WALT], [[WALT, ['token']]]);
    assert(waTexts() === 0 && userWrites.length === 0, `second: ${waTexts()} texts, writes ${JSON.stringify(userWrites)}`);
    WALT.googleReconnectWaNotifiedAt = null;
  });

  await check('reconnect notice, WhatsApp alone with the window open, the text fails to send: no mark, so the next pass tries again', async () => {
    WALT.googleReconnectWaNotifiedAt = null;
    // The summary path never reached a send that fails here: the reconnect text is the only plain WhatsApp message of this run
    const realSend = whatsapp.sendMessage;
    whatsapp.sendMessage = async (chatId, text, options) => {
      if (!options?.whatsappTemplate && text.includes(TOKEN_TEXT)) throw new Error('WhatsApp refused the send');
      return realSend(chatId, text, options);
    };
    try {
      await passWindowOpen([WALT], [[WALT, ['token']]]);
      assert(waTexts() === 0 && userWrites.length === 0, `failed send: ${waTexts()} texts, writes ${JSON.stringify(userWrites)}`);
    } finally {
      whatsapp.sendMessage = realSend;
    }
    await passWindowOpen([WALT], [[WALT, ['token']]]);
    assert(waTexts() === 1 && marksWritten().length === 1, `next pass: ${waTexts()} texts, writes ${JSON.stringify(userWrites)}`);
    WALT.googleReconnectWaNotifiedAt = null;
  });

  await check('reconnect notice, a tap (no scheduled flag): the text is answered every time and no mark is read or written', async () => {
    WILMA.googleReconnectWaNotifiedAt = new Date(clock);
    for (let i = 0; i < 2; i++) {
      reset([WILMA], [[WILMA, ['token']]]);
      await summary.sendDailySummaryToUser('972500000021', 'whatsapp' as never);
      assert(waTexts() === 1 && userWrites.length === 0, `tap ${i + 1}: ${waTexts()} texts, writes ${JSON.stringify(userWrites)}`);
    }
    WILMA.googleReconnectWaNotifiedAt = null;
  });

  // ---- The Shabbat and Yom Tov pause: the scheduled summaries, text and voice ----

  reset([PIA, NOA], [[PIA, ['ok']], [NOA, ['ok']]], il('2026-10-17 07:00:00'));
  const shabbatMorning = await summary.sendDailySummaryToAll({ filterByHour: true });
  const shabbatMorningLog = [...log];

  await check('pause: the Saturday morning summary is not made, sent or voiced for a paused person, while the next person gets theirs; no read, no AI call, no dedup mark, and the skip is logged and counted', () => {
    assertList(shabbatMorningLog, [
      'read Noa 2026-10-17..2026-10-18 30000',
      'send Noa summary',
      'mark Noa daily 2026-10-17',
    ], 'the run');
    assert(readsOf('Pia').length === 0 && textOf('Pia').length === 0 && voiceOf('Pia').length === 0 && promptsOf('Pia').length === 0, `Pia: ${readsOf('Pia').length} reads, ${textOf('Pia').length} texts, ${voiceOf('Pia').length} voices, ${promptsOf('Pia').length} prompts`);
    assert(voiceOf('Noa').length === 1, 'the control has her voice note');
    assert(!store.has('summary:dedup:daily:18:2026-10-17'), 'no dedup mark for the paused summary');
    assertList(pauseLines, ['[pause] skipped daily summary for 18'], 'logged');
    assert(shabbatMorning.processed === 1 && shabbatMorning.skippedPause === 1, `counts ${JSON.stringify(shabbatMorning)}`);
  });

  await check('pause: Friday 19:00 (tomorrow summary) is inside Shabbat and Saturday 19:00 is after it: the first is skipped, the second is sent; and the switch off sends on Friday too', async () => {
    reset([PIA], [[PIA, ['ok']]], il('2026-10-16 19:00:00'));
    await summary.sendTomorrowSummaryToAll({ filterByHour: true });
    const skipped = () => pauseLines.length;
    assert(sent.length === 0 && voices.length === 0 && skipped() === 1, `Friday: ${sent.length} sent, ${skipped()} skipped`);
    reset([PIA], [[PIA, ['ok']]], il('2026-10-17 19:00:00'));
    await summary.sendTomorrowSummaryToAll({ filterByHour: true });
    assert(textOf('Pia').length === 1 && voiceOf('Pia').length === 1 && skipped() === 0, `Saturday evening: ${textOf('Pia').length} texts, ${voiceOf('Pia').length} voices, ${skipped()} skipped`);
    const off = { ...PIA, pauseOnShabbat: false } as UserConfig;
    reset([off], [[off, ['ok']]], il('2026-10-16 19:00:00'));
    await summary.sendTomorrowSummaryToAll({ filterByHour: true });
    assert(textOf('Pia').length === 1 && skipped() === 0, `switch off on Friday: ${textOf('Pia').length} texts`);
  });

  await check('pause: Yom Tov pauses a weekday summary (the second day of Rosh Hashana, Sunday 13 September 2026, 07:00) and the day after sends', async () => {
    reset([PIA], [[PIA, ['ok']]], il('2026-09-13 07:00:00'));
    await summary.sendDailySummaryToAll({ filterByHour: true });
    const skippedOnYomTov = () => pauseLines.length;
    assert(sent.length === 0 && skippedOnYomTov() === 1, `Rosh Hashana: ${sent.length} sent, ${skippedOnYomTov()} skipped`);
    reset([PIA], [[PIA, ['ok']]], il('2026-09-14 07:00:00'));
    await summary.sendDailySummaryToAll({ filterByHour: true });
    assert(textOf('Pia').length === 1 && skippedOnYomTov() === 0, `the day after: ${textOf('Pia').length} texts`);
  });

  await check('pause: a summary set aside for the Google retry is paused too when the wait carries the retry into Shabbat (Friday 12 February 2027: sunset 17:27, where the pause begins; first attempt 17:00, the failed read ends at 17:27, the retry at 17:27:30): nothing is sent or marked, and it is counted', async () => {
    const early = { ...PIA, preferredEveningHour: 17 } as UserConfig;
    reset([early], [[early, ['fail', 'ok']]], il('2027-02-12 17:00:00'));
    readMs = 27 * 60_000;
    const result = await summary.sendTomorrowSummaryToAll({ filterByHour: true });
    assert(sleeps.length === 1 && readsOf('Pia').length === 1, `the first read failed and the retry waited: ${sleeps.length} sleeps, ${readsOf('Pia').length} reads`);
    assert(sent.length === 0 && voices.length === 0 && store.size === 0, `sent ${sent.length}, voices ${voices.length}, marks ${[...store.keys()]}`);
    assert(result.processed === 0 && result.skippedPause === 1 && pauseLines.join('|') === '[pause] skipped tomorrow summary for 18', `counts ${JSON.stringify(result)} ${pauseLines.join('|')}`);
    // The same retry with the switch off sends
    const off = { ...early, pauseOnShabbat: false } as UserConfig;
    reset([off], [[off, ['fail', 'ok']]], il('2027-02-12 17:00:00'));
    readMs = 27 * 60_000;
    await summary.sendTomorrowSummaryToAll({ filterByHour: true });
    assert(textOf('Pia').length === 1, `switch off: ${textOf('Pia').length} texts`);
  });

  await check('pause: a retry that the wait carries past candle lighting but not to the sunset is sent (Friday 12 February 2027: candle lighting 17:07, the retry at 17:07:30, the pause begins at 17:27)', async () => {
    const early = { ...PIA, preferredEveningHour: 17 } as UserConfig;
    reset([early], [[early, ['fail', 'ok']]], il('2027-02-12 17:00:00'));
    readMs = 7 * 60_000;
    const result = await summary.sendTomorrowSummaryToAll({ filterByHour: true });
    assert(sleeps.length === 1 && readsOf('Pia').length === 2, `the first read failed and the retry read: ${sleeps.length} sleeps, ${readsOf('Pia').length} reads`);
    assert(textOf('Pia').length === 1 && result.skippedPause === 0 && pauseLines.length === 0, `sent ${textOf('Pia').length}, counts ${JSON.stringify(result)} ${pauseLines.join('|')}`);
  });

  await check('pause: a person with no calendars who gets the weather alone is paused before anything is fetched (the weather-only path is inside the same check)', async () => {
    const weatherOnly = (over: Record<string, unknown>) => google(19, 'Wren', { calendarAssignments: [], weatherEnabled: true, location: 'Haifa', ...over });
    const paused = weatherOnly({ pauseOnShabbat: true, zmanimCommunity: 'sephardi', latitude: 31.778, longitude: 35.235, elevationM: 754 });
    reset([paused], [], il('2026-10-17 07:00:00'));
    networkAttempts.length = 0;
    await summary.sendDailySummaryToAll({ filterByHour: true });
    assert(networkAttempts.length === 0 && pauseLines.length === 1 && !captured.some(c => c.context === 'summary-weather-only'), `paused: ${networkAttempts.length} requests, ${pauseLines.join('|')}`);
    // The control: the same person with the switch off is taken to the weather, which the smoke blocks
    const free = weatherOnly({ pauseOnShabbat: false });
    reset([free], [], il('2026-10-17 07:00:00'));
    networkAttempts.length = 0;
    await summary.sendDailySummaryToAll({ filterByHour: true });
    assert(networkAttempts.length > 0 && captured.some(c => c.context === 'summary-weather-only'), `switch off: ${networkAttempts.length} requests, ${captured.map(c => c.context).join()}`);
    networkAttempts.length = 0;
  });

  // ---- A summary nobody would get is not written: text off, and voice off or not in the plan ----

  const OFF = { textSummaryEnabled: false, voiceSummaryEnabled: false };
  const VOICE_ONLY = { textSummaryEnabled: false, voiceSummaryEnabled: true };
  const NONE_WRITTEN = (id: number) => `[Summary] user ${id}: the text summary is off and the voice summary is off or not in the plan; none is written`;
  const without = (user: UserConfig, over: Record<string, unknown>) => ({ ...user, ...over }) as UserConfig;

  /** What the run came to: summaries written, and what went out. */
  const cameTo = () => `${prompts.length} written, ${sent.length} on Telegram, ${waSent.length} on WhatsApp, ${voices.length} voices, ${unwantedLines.length} skipped`;

  await check('nothing wanted: with both switches off no summary is written or sent, today or tomorrow, and nothing is read for a person with no Google calendars; the next person gets theirs; it is logged, not counted as delivered, and marked for the day', async () => {
    for (const evening of [false, true]) {
      const dana = without(DANA, OFF);
      reset([dana, NOA], [[dana, ['ok']], [NOA, ['ok']]], il(evening ? '2026-10-14 19:00:00' : '2026-10-14 07:00:00'));
      const result = await (evening ? summary.sendTomorrowSummaryToAll({ filterByHour: true }) : summary.sendDailySummaryToAll({ filterByHour: true }));
      const what = evening ? 'evening' : 'morning';
      assertList(promptsOf('Dana'), [], `${what}: written for Dana`);
      assert(textOf('Dana').length === 0 && voiceOf('Dana').length === 0 && readsOf('Dana').length === 0, `${what}: ${JSON.stringify(log)}`);
      assert(promptsOf('Noa').length === 1 && textOf('Noa').length === 1 && voiceOf('Noa').length === 1, `${what}: Noa ${JSON.stringify(log)}`);
      assertList(unwantedLines, [NONE_WRITTEN(dana.id)], `${what}: logged`);
      assert(result.processed === 1, `${what}: processed ${result.processed}`);
      assert(store.has(`summary:dedup:${evening ? 'tomorrow' : 'daily'}:${dana.id}:2026-10-14`), `${what}: marks ${[...store.keys()]}`);
    }
  });

  await check('nothing wanted: voice alone with no voice summaries in the plan is the same; with them in the plan the voice note is made, and text alone still gets its text', async () => {
    const voiceOnly = without(DANA, VOICE_ONLY);
    reset([voiceOnly], [[voiceOnly, ['ok']]]);
    voiceInPlan = false;
    await summary.sendDailySummaryToAll({ filterByHour: true });
    assertList([cameTo()], ['0 written, 0 on Telegram, 0 on WhatsApp, 0 voices, 1 skipped'], 'not in the plan');
    assertList(unwantedLines, [NONE_WRITTEN(voiceOnly.id)], 'logged');

    await pass([voiceOnly], [[voiceOnly, ['ok']]]);
    // (the message is the date header that announces the note)
    assertList([cameTo()], ['1 written, 1 on Telegram, 0 on WhatsApp, 1 voices, 0 skipped'], 'in the plan');

    const textOnly = without(DANA, { voiceSummaryEnabled: false });
    await pass([textOnly], [[textOnly, ['ok']]]);
    assertList([cameTo()], ['1 written, 1 on Telegram, 0 on WhatsApp, 0 voices, 0 skipped'], 'text alone');
  });

  await check('nothing wanted, a dead Google connection: the reconnect notice still goes out (this pass is what tells the chat), whether the read failed or kept FamCal; nothing is written', async () => {
    for (const [who, outcome, notice] of [[OMER, 'token', TOKEN_TEXT], [ZOE, 'token', TOKEN_TEXT], [ZOE, 'scopes', SCOPES_TEXT]] as [UserConfig, Outcome, string][]) {
      const off = without(who, OFF);
      await pass([off], [[off, [outcome]]]);
      const what = `${who.name} ${outcome}`;
      assertList([cameTo()], ['0 written, 1 on Telegram, 0 on WhatsApp, 0 voices, 1 skipped'], what);
      assertList(textOf(who.name), [notice], `${what}: sent`);
      assert(log.some(l => l.startsWith('admin ')), `${what}: the admin was not warned`);
    }
  });

  await check('nothing wanted, Google is fine or down: nothing is sent and nothing is written, not in the outage run either', async () => {
    const off = without(NOA, OFF);
    for (const plan of [['ok'], ['fail', 'ok'], ['fail', 'fail']] as Outcome[][]) {
      await pass([off], [[off, plan]]);
      assert(cameTo().startsWith('0 written, 0 on Telegram, 0 on WhatsApp, 0 voices'), `${plan}: ${cameTo()}`);
    }
  });

  await check('voice alone, the plan could not be read before the summary: it goes on as before the question was asked, so a dead Google connection is told, an outage is retried, and a plan read the second time gives the voice note; a plan that fails again fails the summary', async () => {
    const failing = async (who: UserConfig, plan: Outcome[], times: number) => {
      const voiceOnly = without(who, VOICE_ONLY);
      reset([voiceOnly], [[voiceOnly, plan]]);
      planFailures = times;
      return summary.sendDailySummaryToAll({ filterByHour: true });
    };
    await failing(OMER, ['token'], 1);
    assertList(textOf('Omer'), [TOKEN_TEXT], 'a dead connection');
    assertList(reported(), ['summary-batch-user error GOOGLE_TOKEN_EXPIRED'], 'a dead connection, reported');
    await failing(OMER, ['fail', 'ok'], 1);
    assert(sleeps.length === 1 && voiceOf('Omer').length === 1 && prompts.length === 1, `an outage: ${sleeps.length} waits, ${cameTo()}`);
    await failing(OMER, ['ok'], 1);
    assert(voiceOf('Omer').length === 1 && prompts.length === 1, `read the second time: ${cameTo()}`);
    const result = await failing(OMER, ['ok'], 9);
    assert(sent.length === 0 && voices.length === 0 && result.processed === 0 && ![...store.keys()].some(k => k.startsWith('summary:dedup:')), `fails again: ${cameTo()}, processed ${result.processed}`);
    assertList(reported(), ['summary-batch-user error the plan could not be read (smoke)'], 'fails again, reported once');
  });

  await check('nothing wanted, a person on both apps: no text, no template and no voice on either, and a dead connection is told as before (Telegram every pass, WhatsApp once)', async () => {
    const off = without(WANDA, { ...OFF, googleReconnectWaNotifiedAt: null });
    await pass([off], [[off, ['ok']]]);
    assertList([cameTo()], ['0 written, 0 on Telegram, 0 on WhatsApp, 0 voices, 1 skipped'], 'Google fine');
    await pass([off], [[off, ['token']]]);
    assertList([cameTo()], ['0 written, 1 on Telegram, 1 on WhatsApp, 0 voices, 1 skipped'], 'a dead connection, first pass');
    assert(tgNotices('Wanda') === 1 && waNotices() === 1, `first: Telegram ${tgNotices('Wanda')}, WhatsApp ${JSON.stringify(waSent)}`);
    await pass([off], [[off, ['token']]]);
    assertList([cameTo()], ['0 written, 1 on Telegram, 0 on WhatsApp, 0 voices, 1 skipped'], 'a dead connection, second pass');
    WANDA.googleReconnectWaNotifiedAt = null;
  });

  await check('nothing above reached the network or sent an admin error notice', () => {
    assert(networkAttempts.length === 0, `network: ${networkAttempts.join(', ')}`);
    assert(!log.some(l => l.startsWith('admin error')), 'an admin error notice was sent');
  });

  // An on-demand summary the model left empty is the user's "could not generate" reply, not a completed run.
  await check('sendDailySummaryToUser: true when the summary was delivered, false when the model\'s was empty', async () => {
    const userService = stubs[`${SRC}/services/user-service.ts`] as { getUserByIdentifier: (id: unknown) => Promise<UserConfig | null> };
    const original = userService.getUserByIdentifier;
    userService.getUserByIdentifier = async () => ({ ...NOA, isAdmin: false });
    try {
      reset([NOA], [[NOA, ['ok']]]);
      const delivered = await summary.sendDailySummaryToUser(NOA.telegramId as number);
      assert(delivered === true, `ok summary returned ${delivered}`);
      reset([NOA], [[NOA, ['ok']]]);
      blankSummary = true;
      const blank = await summary.sendDailySummaryToUser(NOA.telegramId as number);
      assert(blank === false, `empty summary returned ${blank}: ${JSON.stringify(sent)} ${captured.map(c => c.context).join()}`);
    } finally {
      blankSummary = false;
      userService.getUserByIdentifier = original;
    }
  });

  summary.__setScheduledRetrySleepForTests(null);
  console.log = realLog;

  let passed = 0;
  for (const r of results) {
    if (r.ok) passed++;
    console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${r.name}${r.ok ? '' : `\n     ${r.reason}`}`);
  }
  console.log(`\n${passed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})`);
  process.exit(passed === results.length ? 0 : 1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
