// Smoke test for the summary seam (calendar home spec §3.1, Plan C Task C3):
// src/services/telegram/summary.ts.
//
// The daily and tomorrow summaries read their day through the shared reader's
// readDigestDay: the summary day, the user's timezone, the resolved calendar ids, and the
// run's mode and deadline (on demand: 10 s; scheduled: 30 s). prepareSummaryForUser takes the summary day, the read and the outage flag from its
// caller (the scheduled retry, Task C4). The day drives the read, the shaping, the
// reminders, the prompt's date, the header and the week block. The outage run reads
// nothing for a Google user, skips the week block, flags the prompt and puts the outage
// line under the text. On demand, a Google outage (GOOGLE_FETCH_FAILED) gets Ruling
// R13's text, in place of an open draft, and no admin page.
//
// A summary someone asked for always answers (spec 2026-12-24-block-suspends-design.md §1): with the text off and no
// voice note coming, the text goes out; with a voice note coming, its date header ends an open draft. A note that then
// fails (the real voice.ts, its producer faked) is replaced by the text for one who asked, and by the "no voice message
// this time" line for a scheduled summary: no text is above.
//
// The real summary.ts, command pipeline and bot texts run. Faked: the user lookup, the
// calendar lookup, readDigestDay (the rest of digest.ts is real), the timezone, open
// reminders, the week lookahead, the AI, the voice note, quota, analytics, Redis, the
// setup nudge, both messaging services and the admin notifier. The clock is frozen. No
// network, no DB.
//
// Checks named [guard] passed before the shared reader too: the error branches it left
// as they were.
//
// Run under each clock; the output must not depend on the server's timezone:
//   TZ=UTC npx tsx scripts/smoke-summary-seam.ts
//   TZ=Asia/Jerusalem npx tsx scripts/smoke-summary-seam.ts
//   TZ=Pacific/Kiritimati npx tsx scripts/smoke-summary-seam.ts

import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { MessageFormat, MessagingPlatform } from '../src/services/messaging/types';
import type { MessageOptions, StreamMessageHandle } from '../src/services/messaging/types';
import type { CalendarAssignment, CalendarEvent, UserConfig } from '../src/types';
import type { SummaryUserContext } from '../src/services/claude';
import type { DigestRead } from '../src/services/calendar-read/digest';

type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];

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

const show = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `${x}n` : x));

function assertEqual(got: unknown, want: unknown, what: string) {
  assert(isDeepStrictEqual(got, want), `${what}\n     got  ${show(got)}\n     want ${show(want)}`);
}

// ---- Environment: fakes only ----

process.env.NEXT_PUBLIC_APP_URL = 'https://famcal.test';

const networkAttempts: string[] = [];
globalThis.fetch = (async (input: unknown) => {
  networkAttempts.push(String(input));
  throw new Error('network is blocked in this smoke test');
}) as typeof fetch;

const unhandled: unknown[] = [];
process.on('unhandledRejection', reason => {
  unhandled.push(reason);
});

// ---- Clock: every argument-less new Date() and Date.now() reads `clock` ----

/** 06:30 on Saturday 17 October 2026 in Israel, 23:30 on Friday the 16th in New York. */
const MORNING = Date.parse('2026-10-17T03:30:00Z');
/** Ten seconds past midnight in Israel, Sunday the 18th: a retry that crossed midnight. */
const PAST_MIDNIGHT = Date.parse('2026-10-17T21:00:10Z');
let clock = MORNING;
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

// ---- Fixtures ----

const IL = 'Asia/Jerusalem';
const NY = 'America/New_York';
const MINE: CalendarAssignment = { calendarId: 'noa@gmail.com', labels: ['yours'], name: 'Noa', color: '#039BE5' };
const KIDS: CalendarAssignment = { calendarId: 'family.kids@group.calendar.google.com', labels: ['kids'], name: 'Kids', color: '#33b679' };
const HOME: CalendarAssignment = { calendarId: 'native:home1', labels: ['yours'], name: 'Home', color: '#039BE5' };
const GOOGLE_IDS = [MINE.calendarId, KIDS.calendarId];

function fixtureUser(o: Partial<UserConfig> & { id: number }): UserConfig {
  return {
    name: 'Noa', englishName: 'Noa', gender: 'female', language: 'en', culture: 'default',
    calendarSource: 'GOOGLE', googleRefreshToken: 'refresh-token', calendarAssignments: [MINE, KIDS],
    messagingPlatform: 'telegram', whatsappPhone: null, isAdmin: true, weatherEnabled: false, location: 'Tel Aviv',
    textSummaryEnabled: true, voiceSummaryEnabled: true, includeLookaheadInTomorrow: true, globalRules: [],
    suspendedAt: null, unreachableSince: null,
    ...o,
  } as unknown as UserConfig;
}

const GOOGLE_USER = fixtureUser({ id: 3, telegramId: 1003, language: 'he' });
const FAMCAL_USER = fixtureUser({ id: 4, telegramId: 1004, language: 'ru', calendarSource: 'NATIVE', googleRefreshToken: '', calendarAssignments: undefined });
const NEW_YORKER = fixtureUser({ id: 5, telegramId: 1005, location: 'Brooklyn' });
const WHATSAPP_USER = fixtureUser({ id: 6, telegramId: null, language: 'ru', messagingPlatform: 'whatsapp', whatsappPhone: '972500000006' });
/** Both switches off, on Telegram and on WhatsApp. */
const DANA_OFF = fixtureUser({ id: 7, telegramId: 1007, name: 'Dana', textSummaryEnabled: false, voiceSummaryEnabled: false });
const DANA_OFF_WA = fixtureUser({ id: 8, telegramId: null, name: 'Dana', messagingPlatform: 'whatsapp', whatsappPhone: '972500000008', textSummaryEnabled: false, voiceSummaryEnabled: false });
/** The voice note alone. */
const RAZIEL_VOICE = fixtureUser({ id: 9, telegramId: 1009, name: 'Raziel', textSummaryEnabled: false });
/** The same in Hebrew, in Russian, and on WhatsApp. */
const NOA_VOICE_HE = fixtureUser({ id: 10, telegramId: 1010, name: 'Noa', language: 'he', textSummaryEnabled: false });
const DANA_VOICE_RU = fixtureUser({ id: 11, telegramId: 1011, name: 'Dana', language: 'ru', textSummaryEnabled: false });
const NOA_VOICE_WA = fixtureUser({ id: 12, telegramId: null, name: 'Noa', messagingPlatform: 'whatsapp', whatsappPhone: '972500000012', textSummaryEnabled: false });
const USERS = [GOOGLE_USER, FAMCAL_USER, NEW_YORKER, WHATSAPP_USER, DANA_OFF, DANA_OFF_WA, RAZIEL_VOICE, NOA_VOICE_HE, DANA_VOICE_RU, NOA_VOICE_WA];
const TZ_OF: Record<number, string> = { 5: NY };

const ev = (id: string, start: string, end: string, cal: CalendarAssignment = MINE): CalendarEvent => ({
  summary: `Event ${id}`, start, end, calendarId: cal.calendarId, calendarName: cal.name, eventId: id,
});
/** What the read returns: Friday the 16th to Monday the 19th, in Israel. */
const READ: CalendarEvent[] = [
  ev('fri', '2026-10-16T09:00:00+03:00', '2026-10-16T10:00:00+03:00'),
  ev('sat', '2026-10-17T09:00:00+03:00', '2026-10-17T10:00:00+03:00'),
  ev('sat-kids', '2026-10-17T15:00:00+03:00', '2026-10-17T16:00:00+03:00', KIDS),
  ev('sun', '2026-10-18T09:00:00+03:00', '2026-10-18T10:00:00+03:00'),
  ev('mon', '2026-10-19T09:00:00+03:00', '2026-10-19T10:00:00+03:00'),
];
const NOON_18TH = '2026-10-18T09:00:00.000Z';

// ---- What the fakes saw ----

type DigestCall = { user: UserConfig; day: string; tz: string; ids: string[]; read: DigestRead; sources?: readonly string[] };
const digestCalls: DigestCall[] = [];
const lookedUp: UserConfig[] = [];
const reminderDays: string[] = [];
const lookaheadRefs: string[] = [];
/** The sources each week block was asked to read (undefined: every applicable one). */
const lookaheadSources: (readonly string[] | undefined)[] = [];
type AiCall = { events: string[][]; dayNoon: string; context: SummaryUserContext; weekLookahead: unknown };
const aiCalls: AiCall[] = [];
const headers: { date: string; tz: unknown }[] = [];
type Sent = { via: string; method: string; chatId?: number | string; text: string; format?: MessageFormat };
const sent: Sent[] = [];
const voice: string[] = [];
const admin: string[] = [];
/** What was counted against a plan, as "<user id> <counter>". */
const usage: string[] = [];
/** The activity rows, as "<user id> <action>". */
const activities: string[] = [];
/** Set: the real sendVoiceMessage runs, and this is what goes wrong with its note. Unset: a fake that only takes the text. */
let noteFails: 'making' | 'sending' | 'blocked' | null = null;
/** Redis refuses every read. */
let redisDown = false;
/** The real voice runs; the summary does not wait for them. */
const voiceRuns: Promise<void>[] = [];
/** A chat message that fails to send. */
let failMessage: (text: string) => boolean = () => false;
const cleared: unknown[] = [];
const logs: string[] = [];
/** Sentry, as "<context> <level> <message>". */
const captured: string[] = [];

/** What the next day read does: return events, or throw. */
let readOutcome: () => Promise<CalendarEvent[]>;
/** What the next week block does: its events, or a throw. */
let lookaheadOutcome: () => Promise<CalendarEvent[]>;
let aiText: string;
let scheduledUsers: UserConfig[] = [];
/** The plan's voice summaries: in it, not in it (or none left this month), or a plan that could not be read. */
let voicePlan: 'yes' | 'no' | 'unreadable' = 'yes';

const failWith = (message: string) => async (): Promise<CalendarEvent[]> => {
  throw Object.assign(new Error(message), { day: '2026-10-17' });
};

function reset() {
  clock = MORNING;
  for (const list of [digestCalls, lookedUp, reminderDays, lookaheadRefs, lookaheadSources, aiCalls, headers, sent, voice, admin, usage, activities, voiceRuns, cleared, captured, logs]) {
    list.length = 0;
  }
  readOutcome = async () => READ.map(e => ({ ...e }));
  lookaheadOutcome = async () => [READ[4]];
  aiText = 'AI summary';
  scheduledUsers = [];
  voicePlan = 'yes';
  noteFails = null;
  redisDown = false;
  failMessage = () => false;
}

// ---- Fakes ----

function service(via: 'telegram' | 'whatsapp') {
  return {
    sendMessage: async (chatId: number | string, text: string, options?: MessageOptions) => {
      if (failMessage(text)) throw new Error('the message was refused (smoke)');
      sent.push({ via, method: 'sendMessage', chatId, text, format: options?.format });
      return 500 + sent.length;
    },
    updateMessage: async (chatId: number | string, _messageId: number | string, text: string, options?: MessageOptions) => {
      sent.push({ via, method: 'updateMessage', chatId, text, format: options?.format });
    },
    sendTypingIndicator: async () => {},
    sendVoice: async () => {
      throw new Error(noteFails === 'blocked' ? '403: Forbidden: bot was blocked by the user' : 'the note was refused (smoke)');
    },
  };
}
const telegram = service('telegram');
const whatsapp = service('whatsapp');

/** An open streaming draft, as the Mini App's on-demand path hands one in. */
function draft(): StreamMessageHandle {
  return {
    pushStage: () => {},
    pushDelta: () => {},
    finalize: async (text: string, options?: MessageOptions) => {
      sent.push({ via: 'draft', method: 'finalize', text, format: options?.format });
      return 777;
    },
    cancel: async (text: string, options?: MessageOptions) => {
      sent.push({ via: 'draft', method: 'cancel', text, format: options?.format });
    },
  };
}

const SRC = path.resolve(__dirname, '../src');

/** Modules replaced by fakes, by file path; a function fakes part of the real module. */
const stubs: Record<string, object | ((real: Record<string, unknown>) => object)> = {
  [`${SRC}/services/user-service.ts`]: {
    getUserByIdentifier: async (id: number | string) => {
      const found = USERS.find(u => (typeof id === 'number' ? u.telegramId === id : u.whatsappPhone === id));
      if (!found) return null;
      const row = { ...found }; // a fresh row on every lookup, as the database gives
      lookedUp.push(row);
      return row;
    },
    getAllUsers: async () => scheduledUsers.map(u => ({ ...u })),
    getWhatsAppChatId: (u: UserConfig) => u.whatsappPhone ?? null,
    whatsAppAddressKind: () => 'phone',
    // A tripwire: missing permissions keep the token now (a cleared one made stale Google choices)
    clearGoogleRefreshToken: async (telegramId: bigint) => {
      cleared.push(telegramId);
    },
  },
  [`${SRC}/services/calendar-provider/index.ts`]: {
    getCalendarAssignmentsForUser: async (u: UserConfig) => (u.calendarSource === 'NATIVE' ? [HOME] : (u.calendarAssignments ?? [])),
  },
  [`${SRC}/services/calendar-read/digest.ts`]: real => ({
    ...real,
    readDigestDay: async (u: UserConfig, day: string, tz: string, ids: readonly string[], read: DigestRead, sources?: readonly string[]) => {
      digestCalls.push({ user: u, day, tz, ids: [...ids], read, ...(sources ? { sources: [...sources] } : {}) });
      return readOutcome();
    },
  }),
  [`${SRC}/lib/timezone.ts`]: { resolveUserTimezone: async (u: UserConfig) => TZ_OF[u.id] ?? IL },
  [`${SRC}/services/native-reminders/open-reminders.ts`]: {
    addDigestReminders: async (_u: UserConfig, events: CalendarEvent[], day: string) => {
      reminderDays.push(day);
      return { events, moreCount: 0 };
    },
  },
  [`${SRC}/services/week-lookahead.ts`]: {
    getWeekLookahead: async (_u: UserConfig, _calendars: unknown, referenceDate: Date, _read?: unknown, opts?: { sources?: readonly string[] }) => {
      lookaheadRefs.push(referenceDate.toISOString());
      lookaheadSources.push(opts?.sources);
      return { events: await lookaheadOutcome() };
    },
    formatTomorrowLookahead: () => 'Looking ahead: Monday',
  },
  [`${SRC}/services/claude.ts`]: {
    generateSummary: async (...args: unknown[]) => {
      const lists = args.slice(0, 3) as CalendarEvent[][];
      aiCalls.push({
        events: lists.map(list => list.map(e => e.eventId ?? e.summary)),
        dayNoon: (args[10] as Date).toISOString(),
        context: args[15] as SummaryUserContext,
        weekLookahead: args[17],
      });
      return aiText;
    },
    formatDateHeader: (date: Date, _language: unknown, _culture: unknown, tz: string) => {
      headers.push({ date: date.toISOString(), tz });
      return `Header ${date.toISOString()}`;
    },
  },
  [`${SRC}/services/messaging/index.ts`]: {
    MessagingPlatform, MessageFormat,
    getMessagingService: (platform: MessagingPlatform) => (platform === MessagingPlatform.WHATSAPP ? whatsapp : telegram),
  },
  [`${SRC}/services/telegram/bot.ts`]: { getMessagingService: () => telegram },
  [`${SRC}/services/telegram/voice.ts`]: real => ({
    sendVoiceMessage: async (...args: [number | string, string]) => {
      voice.push(args[1]);
      if (!noteFails) return;
      const run = (real.sendVoiceMessage as (...a: unknown[]) => Promise<void>)(...args);
      voiceRuns.push(run);
      await run;
    },
    sendWeeklyVoiceMessage: async () => {},
  }),
  [`${SRC}/services/voice-show/produce.ts`]: {
    isShowLanguage: () => true,
    produceShowVoice: async () => {
      if (noteFails === 'making') throw new Error('TTS failed (smoke)');
      return { filePath: '/tmp/seam.ogg', caption: '', durationSeconds: 30 };
    },
  },
  [`${SRC}/services/voice-generator.ts`]: { cleanupVoiceFile: async () => {} },
  [`${SRC}/services/telegram/commands.ts`]: { sendSetupNudgeIfNeeded: async () => false },
  [`${SRC}/services/analytics-service.ts`]: { trackActivityAsync: (id: number, action: string) => { activities.push(`${id} ${action}`); }, addBreadcrumb: () => {} },
  [`${SRC}/services/subscription-service.ts`]: {
    checkFeatureAccess: async (_id: number, feature: string) => {
      if (feature === 'voice_summary' && voicePlan === 'unreadable') throw new Error('the plan could not be read (smoke)');
      return { allowed: feature !== 'voice_summary' || voicePlan === 'yes' };
    },
    incrementUsage: async (id: number, counter: string) => {
      usage.push(`${id} ${counter}`);
    },
  },
  [`${SRC}/services/kid-name-detection.ts`]: { sendKidNameFollowUp: async () => {} },
  [`${SRC}/lib/error-capture.ts`]: {
    captureError: (error: unknown, context: string, _extra?: unknown, severity = 'error') => {
      captured.push(`${context} ${severity} ${error instanceof Error ? error.message : String(error)}`);
    },
    captureWarning: (message: string, context: string) => {
      captured.push(`${context} warning ${message}`);
    },
    captureInfo: () => {},
  },
  [`${SRC}/utils/prisma.ts`]: { prisma: { user: { updateMany: async () => ({ count: 1 }) } }, withRetry: (fn: () => unknown) => fn() },
  [`${SRC}/utils/redis.ts`]: { redis: { set: async () => 'OK', get: async (key: string) => { if (redisDown) throw new Error(`redis is down (smoke), command was: ["get","${key}"]`); return null; }, del: async () => 0, mget: async () => [] } },
  [`${SRC}/utils/error-notifier.ts`]: {
    notifyAdminError: async (context: string) => {
      admin.push(`error: ${context}`);
    },
    notifyAdminWarning: async (title: string) => {
      admin.push(`warning: ${title}`);
    },
  },
};

const ModuleInternals = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown, isMain: boolean) => string;
};

/** A partial fake is built once from the real module, then served to require() and import() alike. */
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

// Static imports compile to require() and pass through Module._load.
const realLoad = ModuleInternals._load;
ModuleInternals._load = function (request, parent, isMain) {
  let resolved = request;
  try {
    resolved = ModuleInternals._resolveFilename(request, parent, isMain);
  } catch {}
  if (!(resolved in stubs) || loadingReal.has(resolved)) return realLoad.call(this, request, parent, isMain);
  return fakeFor(resolved, () => realLoad.call(this, request, parent, isMain));
};

// summary.ts loads the timezone, the week lookahead, Redis and the admin notifier with
// import(), which goes through the ES module loader; it gets the same fake, as an ES module.
(globalThis as { seamSmokeFake?: (file: string) => object }).seamSmokeFake = file =>
  fakeFor(file, () => realLoad.call(Module, file, null, false));
if (typeof Module.registerHooks !== 'function') throw new Error('This smoke needs Node 22.15+ (module.registerHooks)');
Module.registerHooks({
  load(url, context, nextLoad) {
    const file = url.startsWith('file:') ? fileURLToPath(url.split('?')[0]) : '';
    if (!(file in stubs) || loadingReal.has(file)) return nextLoad(url, context);
    const fake = (globalThis as unknown as { seamSmokeFake: (file: string) => object }).seamSmokeFake(file);
    const names = Object.keys(fake).map(name => `export const ${name} = fake.${name};`).join('\n');
    return { format: 'module', shortCircuit: true, source: `const fake = globalThis.seamSmokeFake(${JSON.stringify(file)});\n${names}\n` };
  },
});

type BotTexts = {
  errors: Record<string, string>;
  tokenExpired: { title: string; message: string };
  insufficientScopes: { title: string; message: string };
};

const original = { log: console.log, error: console.error, warn: console.warn, info: console.info };

async function main() {
  // The code under test logs timings and the pipeline's errors; keep them out of the report.
  const keep = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  };
  Object.assign(console, { log: keep, error: keep, warn: keep, info: keep });

  const summary = await import('../src/services/telegram/summary');
  const digest = await import('../src/services/calendar-read/digest');
  const bot = Object.fromEntries(
    ['en', 'he', 'ru'].map(lang => [lang, JSON.parse(fs.readFileSync(path.resolve(__dirname, `../messages/${lang}.json`), 'utf8')).bot as BotTexts])
  );
  const text = (lang: string, key: 'googleUnreachable' | 'googleOutageNote' | 'weekAheadNote') => {
    const value = bot[lang].errors[key];
    assert(typeof value === 'string' && value.trim() !== '', `bot.errors.${key} is missing in messages/${lang}.json (Task C2 adds it)`);
    return value;
  };
  // A bot text is reported by its name ("he:errors.calendarFetch"), whatever its copy.
  const names = new Map<string, string>();
  for (const lang of ['en', 'he', 'ru']) {
    const t = bot[lang];
    for (const [key, value] of Object.entries(t.errors)) names.set(value, `${lang}:errors.${key}`);
    names.set(`${t.tokenExpired.title}\n\n${t.tokenExpired.message}`, `${lang}:tokenExpired`);
    names.set(`${t.insufficientScopes.title}\n\n${t.insufficientScopes.message}`, `${lang}:insufficientScopes`);
  }
  const nameOf = (sentText: string) => names.get(sentText) ?? sentText;
  const tomorrowFlag = () => new Date(clock + 24 * 3600 * 1000);
  const readsOf = () => digestCalls.map(c => [c.day, c.tz, c.ids, c.read]);
  const aiEvents = () => aiCalls.map(a => a.events.flat());
  const messages = () => sent.filter(s => s.method !== 'updateMessage').map(s => [s.via, s.method, s.chatId ?? null, nameOf(s.text)]);

  await check("Google user: today is read through readDigestDay, on demand, with the fresh user row, and the AI's text goes out as written", async () => {
    await summary.sendDailySummaryToUser(1003);
    assertEqual(readsOf(), [['2026-10-17', IL, GOOGLE_IDS, { mode: 'onDemand', deadlineMs: 10000 }]], 'reader reads (day, tz, ids, read)');
    assert(digestCalls[0].read === digest.DEFAULT_ON_DEMAND_READ, "the read is not digest.ts's DEFAULT_ON_DEMAND_READ");
    assert(digestCalls[0].user === lookedUp[0], 'the reader got another user object than the lookup returned');
    assertEqual(aiCalls.map(a => a.events), [[['sat'], [], ['sat-kids']]], 'the events the AI got (mine, spouse, other)');
    assertEqual(messages(), [['telegram', 'sendMessage', 1003, 'AI summary']], 'messages');
    assertEqual(voice, ['AI summary'], 'the voice text');
  });

  await check("tomorrow: the reader reads tomorrow's local date, and the week block starts from its noon", async () => {
    await summary.sendTomorrowSummaryToUser(1003);
    assertEqual(readsOf(), [['2026-10-18', IL, GOOGLE_IDS, { mode: 'onDemand', deadlineMs: 10000 }]], 'reader reads (day, tz, ids, read)');
    assertEqual(aiEvents(), [['sun']], 'the events the AI got');
    assertEqual(aiCalls[0].dayNoon, NOON_18TH, "the prompt's date");
    assertEqual(lookaheadRefs, [NOON_18TH], 'the week block reference');
  });

  await check('FamCal user: the reader too, with the built-in calendar ids', async () => {
    await summary.sendDailySummaryToUser(1004);
    assertEqual(readsOf(), [['2026-10-17', IL, [HOME.calendarId], { mode: 'onDemand', deadlineMs: 10000 }]], 'reader reads (day, tz, ids, read)');
  });

  await check("FamCal user, tomorrow: the reader reads tomorrow with the built-in calendar ids, and the week block comes from tomorrow's noon", async () => {
    await summary.sendTomorrowSummaryToUser(1004);
    assertEqual(readsOf(), [['2026-10-18', IL, [HOME.calendarId], { mode: 'onDemand', deadlineMs: 10000 }]], 'reader reads (day, tz, ids, read)');
    assertEqual(aiEvents(), [['sun']], 'the events the AI got');
    assertEqual(lookaheadRefs, [NOON_18TH], 'the week block reference');
    assertEqual(aiCalls[0].weekLookahead, 'Looking ahead: Monday', 'the week block text');
  });

  await check("New York at 23:30 on Friday: today and tomorrow are New York's dates", async () => {
    await summary.sendDailySummaryToUser(1005);
    await summary.sendTomorrowSummaryToUser(1005);
    assertEqual(readsOf().map(r => r.slice(0, 2)), [['2026-10-16', NY], ['2026-10-17', NY]], 'reader reads (day, tz)');
  });

  await check("the summary read hands on the caller's day and read", async () => {
    await summary.readSummaryDay(GOOGLE_USER, GOOGLE_IDS, IL, '2026-10-17', digest.SCHEDULED_READ);
    await summary.readSummaryDay(GOOGLE_USER, GOOGLE_IDS, IL, '2026-10-20', digest.SCHEDULED_RETRY_READ);
    assertEqual(readsOf().map(r => r[0]), ['2026-10-17', '2026-10-20'], 'reader days');
    assert(digestCalls[0].read === digest.SCHEDULED_READ && digestCalls[1].read === digest.SCHEDULED_RETRY_READ, `reads ${show(digestCalls.map(c => c.read))}`);
  });

  await check("opts.day keeps the first attempt's day past midnight: the read, the shaping, the reminders, the prompt's date, the header and the week block", async () => {
    clock = PAST_MIDNIGHT;
    const result = await summary.prepareSummaryForUser(GOOGLE_USER, summary.readSummaryDay, tomorrowFlag(), undefined, undefined, undefined, {
      day: '2026-10-18',
      read: digest.SCHEDULED_RETRY_READ,
    });
    assertEqual(readsOf(), [['2026-10-18', IL, GOOGLE_IDS, { mode: 'scheduled', deadlineMs: 15000 }]], 'reader reads (day, tz, ids, read)');
    assert(digestCalls[0].read === digest.SCHEDULED_RETRY_READ, "the read is not the caller's");
    assertEqual(aiEvents(), [['sun']], 'the events the AI got (shaped to the 18th)');
    assertEqual(reminderDays, ['2026-10-18'], 'the open-reminders day');
    assertEqual(aiCalls[0].dayNoon, NOON_18TH, "the prompt's date");
    assertEqual(headers, [{ date: NOON_18TH, tz: IL }], 'the date header');
    assertEqual(lookaheadRefs, [NOON_18TH], 'the week block reference');
    assertEqual(result.summary, 'AI summary', 'the summary text');
  });

  await check("without opts.day the day is today's rule and the read is on demand: past midnight, tomorrow is the 19th", async () => {
    clock = PAST_MIDNIGHT;
    await summary.prepareSummaryForUser(GOOGLE_USER, summary.readSummaryDay, tomorrowFlag());
    assertEqual(readsOf(), [['2026-10-19', IL, GOOGLE_IDS, { mode: 'onDemand', deadlineMs: 10000 }]], 'reader reads (day, tz, ids, read)');
    assertEqual(aiEvents(), [['mon']], 'the events the AI got');
  });

  await check("googleUnavailable, Google user: the day is read from FamCal only, the prompt flagged, the week block FamCal only, and the outage line under the text (G2)", async () => {
    clock = PAST_MIDNIGHT;
    readOutcome = async () => [ev('sun-home', '2026-10-18T09:00:00+03:00', '2026-10-18T10:00:00+03:00', HOME)];
    const result = await summary.prepareSummaryForUser(GOOGLE_USER, summary.readSummaryDay, tomorrowFlag(), undefined, undefined, undefined, {
      day: '2026-10-18',
      read: digest.SCHEDULED_RETRY_READ,
      googleUnavailable: true,
    });
    assertEqual(digestCalls.map(c => [c.day, c.sources]), [['2026-10-18', ['famcal']]], 'reader reads (day, sources)');
    assertEqual(aiCalls.map(a => a.events), [[[], [], ['sun-home']]], 'the events the AI got');
    assert(aiCalls[0].context.googleUnavailable === true, `the prompt context has no googleUnavailable: true: ${show(aiCalls[0].context)}`);
    assertEqual([lookaheadRefs, lookaheadSources, aiCalls[0].weekLookahead], [[NOON_18TH], [['famcal']], 'Looking ahead: Monday'], 'the week block (reads, sources, text)');
    assertEqual(aiCalls[0].dayNoon, NOON_18TH, "the prompt's date");
    assertEqual(result.summary, `AI summary\n\n<i>${text('he', 'googleOutageNote')}</i>`, 'the summary text');
  });

  await check("googleUnavailable: the outage line is in the user's language", async () => {
    for (const [u, lang] of [[NEW_YORKER, 'en'], [WHATSAPP_USER, 'ru']] as const) {
      const result = await summary.prepareSummaryForUser(u, summary.readSummaryDay, undefined, undefined, undefined, undefined, {
        read: digest.SCHEDULED_RETRY_READ,
        googleUnavailable: true,
      });
      assertEqual(result.summary, `AI summary\n\n<i>${text(lang, 'googleOutageNote')}</i>`, `the ${lang} summary text`);
    }
    assertEqual(digestCalls.map(c => c.sources), [['famcal'], ['famcal']], 'reader reads (sources)');
  });

  await check('googleUnavailable with an empty AI answer: nothing is added, so delivery still answers "could not generate"', async () => {
    aiText = '';
    const result = await summary.prepareSummaryForUser(GOOGLE_USER, summary.readSummaryDay, undefined, undefined, undefined, undefined, {
      read: digest.SCHEDULED_RETRY_READ,
      googleUnavailable: true,
    });
    assertEqual(result.summary, '', 'the summary text');
  });

  await check("googleUnavailable leaves a FamCal user's read, prompt and text alone", async () => {
    const result = await summary.prepareSummaryForUser(FAMCAL_USER, summary.readSummaryDay, undefined, undefined, undefined, undefined, {
      read: digest.SCHEDULED_RETRY_READ,
      googleUnavailable: true,
    });
    assertEqual(readsOf(), [['2026-10-17', IL, [HOME.calendarId], { mode: 'scheduled', deadlineMs: 15000 }]], 'reader reads (day, tz, ids, read)');
    assert(!('googleUnavailable' in aiCalls[0].context), `the prompt context: ${show(aiCalls[0].context)}`);
    assertEqual(result.summary, 'AI summary', 'the summary text');
  });

  await check("[guard] the week block's own Google outage degrades the tomorrow summary: it goes out without the block, with a week-ahead note and no outage line, and Sentry gets a warning (A-28)", async () => {
    // The day read answered; only the week block (the reader's lookahead, C5) failed.
    lookaheadOutcome = failWith('GOOGLE_FETCH_FAILED');
    await summary.sendTomorrowSummaryToUser(1003);
    assertEqual(lookaheadRefs, [NOON_18TH], 'the week block was asked');
    assertEqual(aiCalls.map(a => [a.events.flat(), a.weekLookahead ?? null]), [[['sun'], null]], "the AI's events and week block");
    assert(!('googleUnavailable' in aiCalls[0].context), `the prompt context: ${show(aiCalls[0].context)}`);
    const note = `AI summary\n\n<i>${text('he', 'weekAheadNote')}</i>`;
    assertEqual(messages(), [['telegram', 'sendMessage', 1003, note]], 'what the user got');
    assertEqual(voice, [note], 'the voice text');
    assertEqual(captured, ['summary-week-lookahead warning GOOGLE_FETCH_FAILED'], 'Sentry');
    assertEqual(admin, [], 'admin pages');
  });

  await check("[guard] without the outage flag the prompt context has today's keys (the four, and the daily/tomorrow fact), and nothing goes under the text (A-19)", async () => {
    await summary.sendDailySummaryToUser(1005);
    await summary.sendTomorrowSummaryToUser(1003);
    const keys = ['culture', 'globalRules', 'calendarAssignments', 'openRemindersMore', 'daily'];
    assertEqual(aiCalls.map(a => Object.keys(a.context)), [keys, keys], 'the prompt context keys');
    // The daily summary says so, the tomorrow summary says it is not (it names no parasha).
    assertEqual(aiCalls.map(a => (a.context as { daily?: boolean }).daily), [true, false], 'daily, then tomorrow');
    assertEqual(messages().map(m => m[3]), ['AI summary', 'AI summary'], 'the texts sent');
    assertEqual(voice, ['AI summary', 'AI summary'], 'the voice texts');
  });

  await check("on demand, Google outage with a draft open: R13's text replaces the draft, and no admin is paged", async () => {
    readOutcome = failWith('GOOGLE_FETCH_FAILED');
    await summary.sendDailySummaryToUser(1003, MessagingPlatform.TELEGRAM, draft());
    text('he', 'googleUnreachable');
    assertEqual(messages(), [['draft', 'cancel', null, 'he:errors.googleUnreachable']], 'what the user got');
    assertEqual(admin, [], 'admin pages');
    assertEqual(aiCalls.length, 0, 'AI calls');
  });

  await check("on demand, Google outage, no draft: R13's text as a message, daily and tomorrow, in the user's language", async () => {
    readOutcome = failWith('GOOGLE_FETCH_FAILED');
    await summary.sendTomorrowSummaryToUser(1005);
    await summary.sendDailySummaryToUser(1003);
    text('en', 'googleUnreachable');
    assertEqual(
      sent.map(s => [s.via, s.method, s.chatId, nameOf(s.text), s.format ?? null]),
      [
        ['telegram', 'sendMessage', 1005, 'en:errors.googleUnreachable', MessageFormat.HTML],
        ['telegram', 'sendMessage', 1003, 'he:errors.googleUnreachable', MessageFormat.HTML],
      ],
      'what the users got (via, method, chat, text, format)'
    );
    assertEqual(admin, [], 'admin pages');
  });

  await check("on demand on WhatsApp, Google outage: R13's text through the WhatsApp service", async () => {
    readOutcome = failWith('GOOGLE_FETCH_FAILED');
    await summary.sendDailySummaryToUser('972500000006', MessagingPlatform.WHATSAPP);
    text('ru', 'googleUnreachable');
    assertEqual(messages(), [['whatsapp', 'sendMessage', '972500000006', 'ru:errors.googleUnreachable']], 'what the user got');
    assertEqual(admin, [], 'admin pages');
  });

  await check('[guard] on demand, dead token: the token text and an admin warning', async () => {
    readOutcome = failWith('GOOGLE_TOKEN_EXPIRED');
    await summary.sendDailySummaryToUser(1003);
    assertEqual(messages(), [['telegram', 'sendMessage', 1003, 'he:tokenExpired']], 'what the user got');
    assertEqual(admin, ['warning: Token Expired'], 'admin pages');
  });

  await check('[guard] on demand, missing scopes: the scopes text, the token kept, and an admin warning', async () => {
    readOutcome = failWith('GOOGLE_INSUFFICIENT_SCOPES');
    await summary.sendDailySummaryToUser(1003);
    assertEqual(messages(), [['telegram', 'sendMessage', 1003, 'he:insufficientScopes']], 'what the user got');
    assertEqual(cleared, [], 'tokens cleared');
    assertEqual(admin, ['warning: Insufficient Scopes'], 'admin pages');
  });

  await check("[guard] on demand, any other read error: the pipeline's fetch texts and the admin notice (A-28)", async () => {
    readOutcome = async () => {
      throw new Error('connection reset');
    };
    await summary.sendDailySummaryToUser(1004);
    await summary.sendTomorrowSummaryToUser(1004);
    assertEqual(
      messages(),
      [
        ['telegram', 'sendMessage', 1004, 'ru:errors.calendarFetch'],
        ['telegram', 'sendMessage', 1004, 'ru:errors.tomorrowFetch'],
      ],
      'what the user got'
    );
    assertEqual(admin, ['error: Summary Generation', 'error: Summary Generation'], 'admin pages');
  });

  // ---- G2: a failed Google half never hides the FamCal half (spec §4 Summaries) ----

  /** A day read whose Google half had a gap: the FamCal events, marked as digest.ts marks them. */
  const withGap = (gap: string) => async () => Object.assign([ev('sat-home', '2026-10-17T09:00:00+03:00', '2026-10-17T10:00:00+03:00', HOME)], { googleGap: gap });

  await check('G2 on demand, a dead token with FamCal events: the summary goes out with them, then the token text, and the admin is warned', async () => {
    readOutcome = withGap('token');
    await summary.sendDailySummaryToUser(1003);
    assertEqual(aiEvents(), [['sat-home']], 'the events the AI got');
    assertEqual(messages(), [['telegram', 'sendMessage', 1003, 'AI summary'], ['telegram', 'sendMessage', 1003, 'he:tokenExpired']], 'what the user got');
    assertEqual(admin, ['warning: Token Expired'], 'admin pages');
  });

  await check('G2 on demand, missing scopes with FamCal events: the summary, then the scopes text, and the token kept', async () => {
    readOutcome = withGap('scopes');
    await summary.sendDailySummaryToUser(1003);
    assertEqual(messages(), [['telegram', 'sendMessage', 1003, 'AI summary'], ['telegram', 'sendMessage', 1003, 'he:insufficientScopes']], 'what the user got');
    assertEqual(cleared, [], 'tokens cleared');
  });

  await check('G2 on demand, Google unreachable with FamCal events: the summary goes out with them, the prompt flagged and the outage line under it', async () => {
    readOutcome = withGap('unavailable');
    await summary.sendDailySummaryToUser(1003);
    assertEqual(aiEvents(), [['sat-home']], 'the events the AI got');
    assert(aiCalls[0].context.googleUnavailable === true, `the prompt context: ${show(aiCalls[0].context)}`);
    assertEqual(messages(), [['telegram', 'sendMessage', 1003, `AI summary\n\n<i>${text('he', 'googleOutageNote')}</i>`]], 'what the user got');
    assertEqual(admin, [], 'admin pages');
  });

  // ---- A summary someone asked for always answers (spec 2026-12-24-block-suspends-design.md §1) ----

  const askedLines = () => logs.filter(l => l.includes('asked for a summary'));
  const ASKED = (id: number) => `[Delivery] user ${id}: asked for a summary with the text off and no voice note to come; the text goes out`;

  await check('asked, both switches off: the text goes out once, today and tomorrow, on Telegram and on WhatsApp, with no header and no voice note; one text use is counted and one line logged', async () => {
    for (const [ask, id, via, chat] of [
      [() => summary.sendDailySummaryToUser(1007), 7, 'telegram', 1007],
      [() => summary.sendTomorrowSummaryToUser(1007), 7, 'telegram', 1007],
      [() => summary.sendDailySummaryToUser('972500000008', MessagingPlatform.WHATSAPP), 8, 'whatsapp', '972500000008'],
    ] as const) {
      reset();
      const answered = await ask();
      assertEqual(messages(), [[via, 'sendMessage', chat, 'AI summary']], `${via}: messages`);
      assertEqual([answered, voice, usage, askedLines()], [true, [], [`${id} textSummaries`], [ASKED(id)]], `${via}: answered, voice notes, usage, log`);
    }
  });

  await check('asked, both switches off, a draft open: the text ends the draft and is not sent as a message too', async () => {
    await summary.sendDailySummaryToUser(1007, MessagingPlatform.TELEGRAM, draft());
    assertEqual(messages(), [['draft', 'finalize', null, 'AI summary']], 'messages');
  });

  await check('asked, voice alone and no voice summaries in the plan: the text, no header, no voice note', async () => {
    voicePlan = 'no';
    await summary.sendDailySummaryToUser(1009);
    assertEqual(messages(), [['telegram', 'sendMessage', 1009, 'AI summary']], 'messages');
    assertEqual([voice, usage, askedLines()], [[], ['9 textSummaries'], [ASKED(9)]], 'voice notes, usage, log');
  });

  await check('asked, voice alone and a plan that could not be read: the text, no error for the person or the admin, one warning to Sentry', async () => {
    voicePlan = 'unreadable';
    const answered = await summary.sendDailySummaryToUser(1009);
    assertEqual(messages(), [['telegram', 'sendMessage', 1009, 'AI summary']], 'messages');
    assertEqual([answered, voice, admin, captured], [true, [], [], ['summary-voice-access warning the plan could not be read (smoke)']], 'answered, voice notes, admin, Sentry');
  });

  await check('asked, voice alone and in the plan: the date header and the voice note, no text and no text use', async () => {
    await summary.sendDailySummaryToUser(1009);
    assertEqual(messages(), [['telegram', 'sendMessage', 1009, `Header ${headers[0]?.date}`]], 'messages');
    assertEqual([voice, usage, askedLines()], [['AI summary'], [], []], 'voice notes, usage, log');
  });

  await check('asked, voice alone and in the plan, a draft open: the date header ends the draft, once, and is not sent as a message too', async () => {
    await summary.sendDailySummaryToUser(1009, MessagingPlatform.TELEGRAM, draft());
    assertEqual(messages(), [['draft', 'finalize', null, `Header ${headers[0]?.date}`]], 'messages');
    assertEqual(voice, ['AI summary'], 'voice notes');
  });

  await check('asked, voice alone, a draft whose safety timer already sent the raw text: the date header replaces that message, and no other is sent (the real adapter)', async () => {
    const { TelegramAdapter } = await import('../src/services/messaging/telegram-adapter');
    const calls: string[] = [];
    let nextId = 900;
    const bot = {
      sendMessage: async (m: { text: string }) => { calls.push(`send ${++nextId} ${m.text}`); return { message_id: nextId }; },
      editMessageText: async (m: { message_id: number; text: string }) => { calls.push(`edit ${m.message_id} ${m.text}`); return true; },
      deleteMessage: async (m: { message_id: number }) => { calls.push(`delete ${m.message_id}`); return true; },
      sendMessageDraft: async () => true,
    };
    // The safety guard is the adapter's one timer this long; here it fires at once
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number) => realSetTimeout(fn, ms && ms > 20_000 && ms < 30_000 ? 0 : ms)) as typeof setTimeout;
    try {
      const handle = await new TelegramAdapter(bot as never).streamMessage(1009, { initialPlaceholder: 'Working' });
      handle.pushDelta('AI summ');
      for (let i = 0; i < 100 && calls.length < 3; i++) await new Promise(resolve => realSetTimeout(resolve, 5));
      assertEqual(calls, ['send 901 Working', 'delete 901', 'send 902 AI summ'], 'before the answer');
      await summary.sendDailySummaryToUser(1009, MessagingPlatform.TELEGRAM, handle);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    assertEqual(calls.slice(3), [`edit 902 Header ${headers[0]?.date}`], 'after it');
    assertEqual(messages(), [], 'other messages');
    assertEqual(voice, ['AI summary'], 'voice notes');
  });

  // ---- The voice note fails for a person whose text is off ----

  const noteDone = async () => { await Promise.all(voiceRuns); };
  const headerOf = () => `Header ${headers[0]?.date}`;
  const errorRows = () => activities.filter(a => a.endsWith(' user_error_shown'));
  const textRows = () => activities.filter(a => a.endsWith(' text_summary_generated'));
  const VOICE_WARNING = ['warning: Voice Generation'];

  for (const [name, ask, id, via, chat] of [
    ['on Telegram', () => summary.sendDailySummaryToUser(1009), 9, 'telegram', 1009],
    ['on Telegram, for tomorrow', () => summary.sendTomorrowSummaryToUser(1009), 9, 'telegram', 1009],
    ['on WhatsApp', () => summary.sendDailySummaryToUser('972500000012', MessagingPlatform.WHATSAPP), 12, 'whatsapp', '972500000012'],
  ] as const) {
    for (const fails of ['making', 'sending'] as const) {
      await check(`asked, voice alone, ${name}: ${fails} the note fails: the header, then the summary's text and no apology; one text use and activity row, no voice use, the admin warned`, async () => {
        noteFails = fails;
        await ask();
        await noteDone();
        assertEqual(messages(), [[via, 'sendMessage', chat, headerOf()], [via, 'sendMessage', chat, 'AI summary']], 'messages');
        assertEqual([usage, textRows(), errorRows(), admin], [[`${id} textSummaries`], [`${id} text_summary_generated`], [], VOICE_WARNING], 'usage, text rows, error rows, admin');
      });
    }
  }

  await check('asked, voice alone, a draft open, the note fails: the header ended the draft, so the text is a plain message', async () => {
    noteFails = 'making';
    await summary.sendDailySummaryToUser(1009, MessagingPlatform.TELEGRAM, draft());
    await noteDone();
    assertEqual(messages(), [['draft', 'finalize', null, headerOf()], ['telegram', 'sendMessage', 1009, 'AI summary']], 'messages');
  });

  await check('asked, voice alone, the note refused by a chat that blocked the bot: nothing more is sent or counted, and no admin warning', async () => {
    noteFails = 'blocked';
    await summary.sendDailySummaryToUser(1009);
    await noteDone();
    assertEqual(messages(), [['telegram', 'sendMessage', 1009, headerOf()]], 'messages');
    assertEqual([usage, textRows(), errorRows(), admin], [[], [], [], []], 'usage, text rows, error rows, admin');
  });

  await check("asked, voice alone, the note fails and so does the text in its place: that failure reaches Sentry, no apology, and the admin is still warned", async () => {
    noteFails = 'making';
    failMessage = sentText => sentText === 'AI summary';
    await summary.sendDailySummaryToUser(1009);
    await noteDone();
    assertEqual(messages(), [['telegram', 'sendMessage', 1009, headerOf()]], 'messages');
    assertEqual([captured, admin], [['telegram-delivery error the message was refused (smoke)'], VOICE_WARNING], 'Sentry, admin');
    assertEqual([usage, textRows()], [[], []], 'a text that never went out is not counted: usage, text rows');
  });

  await check('asked on WhatsApp, voice alone, Redis down so the last message\'s id is unknown: the note is still tried, and when it fails the text goes out and the admin is warned', async () => {
    noteFails = 'making';
    redisDown = true;
    await summary.sendDailySummaryToUser('972500000012', MessagingPlatform.WHATSAPP);
    await noteDone();
    assertEqual(messages(), [['whatsapp', 'sendMessage', '972500000012', headerOf()], ['whatsapp', 'sendMessage', '972500000012', 'AI summary']], 'messages');
    assertEqual([admin, captured], [VOICE_WARNING, []], 'admin, Sentry');
  });

  await check('asked, a text that no chat took: no use counted, no activity row, and the summary is not answered as delivered; with the voice note after it, it is', async () => {
    for (const [ask, voiceToo] of [
      [() => summary.sendDailySummaryToUser(1007), false],
      [() => summary.sendDailySummaryToUser('972500000008', MessagingPlatform.WHATSAPP), false],
      [() => summary.sendDailySummaryToUser(1003), true],
    ] as const) {
      reset();
      failMessage = sentText => sentText === 'AI summary';
      const answered = await ask();
      await noteDone();
      assertEqual([messages(), usage, textRows(), answered], [[], [], [], voiceToo], 'messages, usage, text rows, answered');
    }
  });

  await check('scheduled, voice alone, the note fails: the header, then "no voice message this time" in the person\'s language; no text, no use counted, the admin warned', async () => {
    for (const [who, lang, chat] of [[RAZIEL_VOICE, 'en', 1009], [NOA_VOICE_HE, 'he', 1010], [DANA_VOICE_RU, 'ru', 1011]] as const) {
      reset();
      noteFails = 'making';
      scheduledUsers = [who];
      await summary.sendDailySummaryToAll();
      await noteDone();
      assertEqual(messages(), [['telegram', 'sendMessage', chat, headerOf()], ['telegram', 'sendMessage', chat, `${lang}:errors.voiceUnavailable`]], `${lang}: messages`);
      assertEqual([usage, textRows(), errorRows(), admin], [[], [], [`${who.id} user_error_shown`], VOICE_WARNING], `${lang}: usage, text rows, error rows, admin`);
    }
    reset();
    noteFails = 'making';
    await summary.sendDailySummaryToUser('972500000012', MessagingPlatform.WHATSAPP, undefined, { scheduled: true });
    await noteDone();
    assertEqual(messages(), [['whatsapp', 'sendMessage', '972500000012', headerOf()], ['whatsapp', 'sendMessage', '972500000012', 'en:errors.voiceUnavailable']], 'an open WhatsApp window: messages');
  });

  await check('the text on, the note fails: the apology that points at the text above, asked and scheduled; one text use', async () => {
    for (const run of [() => summary.sendDailySummaryToUser(1003), () => { scheduledUsers = [GOOGLE_USER]; return summary.sendDailySummaryToAll(); }]) {
      reset();
      noteFails = 'making';
      await run();
      await noteDone();
      assertEqual(messages(), [['telegram', 'sendMessage', 1003, 'AI summary'], ['telegram', 'sendMessage', 1003, 'he:errors.voiceGenerationFailed']], 'messages');
      assertEqual([usage, textRows(), errorRows(), admin], [['3 textSummaries'], ['3 text_summary_generated'], ['3 user_error_shown'], VOICE_WARNING], 'usage, text rows, error rows, admin');
    }
  });

  await check('scheduled, both switches off: nothing is written or sent, and nothing is counted', async () => {
    scheduledUsers = [DANA_OFF, DANA_OFF_WA];
    const result = await summary.sendDailySummaryToAll();
    assertEqual([result.processed, aiCalls.length, sent, voice, usage, askedLines()], [0, 0, [], [], [], []], 'processed, AI calls, sends, voice notes, usage, log');
  });

  await check('scheduled: the reader reads today with the scheduled 30 s deadline; the text and the voice note go out', async () => {
    scheduledUsers = [GOOGLE_USER];
    const result = await summary.sendDailySummaryToAll();
    assertEqual(result.processed, 1, 'users processed');
    assertEqual(readsOf(), [['2026-10-17', IL, GOOGLE_IDS, { mode: 'scheduled', deadlineMs: 30000 }]], 'reader reads (day, tz, ids, read)');
    assert(digestCalls[0].read === digest.SCHEDULED_READ, "the read is not digest.ts's SCHEDULED_READ");
    assertEqual(messages(), [['telegram', 'sendMessage', 1003, 'AI summary']], 'messages');
    assertEqual(voice, ['AI summary'], 'the voice text');
  });

  await check('nothing left over: no unhandled rejection, no network', async () => {
    await new Promise(resolve => setImmediate(resolve));
    assertEqual(unhandled.map(String), [], 'unhandled rejections');
    assertEqual(networkAttempts, [], 'network attempts');
  });

  Object.assign(console, original);
  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})`);
  // The pipeline's 50 s operation timer is never cleared; don't wait for it.
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(err => {
  Object.assign(console, original);
  console.error(err);
  process.exit(1);
});
