// Smoke test for the steps that follow a delivered summary, a stored feedback or a new account (spec
// docs/superpowers/specs/2026-12-24-late-step-failures-design.md, places 21 to 27 and 35): a later step that fails is
// logged and reported on its own, and never turns what was already done into "it failed", a second send or a lost mark.
//   - 21 the thank-you after a stored feedback; 22 and 23 the Google reconnect text after a summary, /lookahead and
//     /nextweek; 24 the voice plan check after the text; 25 the WhatsApp half of the weather-only message; 26 the Share
//     button's edit; 27 the "sent today" mark; 35 "Address me as" on the second delivery of a new person's /start, or of
//     a first "accept <token>".
//   - Each has its other side: what really failed is still told, counted and marked as failed.
// Real: summary.ts, commands.ts, the Telegram webhook's text routing and the pair handler, the command pipeline, google-read-errors, welcome, address-choice, summary-scheduling,
// user-reachability, delivery-errors, the texts. Faked: the reads, the invites, the AI, the weather, Telegram, WhatsApp, Prisma, Redis,
// error capture, the admin notifier. No network, no DB.
//
//   npx tsx scripts/smoke-late-step-summaries.ts

import Module from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { UserConfig } from '../src/types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const results: { name: string; ok: boolean; reason?: string }[] = [];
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
const show = (value: unknown): string => JSON.stringify(value);

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const EN = JSON.parse(readFileSync(path.join(ROOT, 'messages/en.json'), 'utf8')).bot as Row;
const ZONE = 'Asia/Jerusalem';

const realLog = console.log;
let logs: string[] = [];
const keep = (...args: unknown[]) => { logs.push(args.map(a => (a instanceof Error ? a.message : typeof a === 'string' ? a : show(a))).join(' ')); };
for (const level of ['log', 'info', 'warn', 'error'] as const) console[level] = keep;
globalThis.fetch = (async () => { throw new Error('network is blocked in this smoke test'); }) as typeof fetch;

// ---- Clock: 22 December 2026, 07:00 in Israel, everyone's morning hour ----

const NOW = Date.UTC(2026, 11, 22, 5, 0, 0);
const RealDate = Date;
class ClockDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(NOW);
    else super(...(args as [number]));
  }
  static now() { return NOW; }
}
globalThis.Date = ClockDate as unknown as DateConstructor;

// ---- People ----

const DANA_TG = 5100;
const NOA_TG = 5200;
const NOA_WA = '972500000052';
const RAZ_WA = '972500000053';
const person = (o: Row): UserConfig => ({
  telegramId: null, whatsappPhone: null, whatsappBsuid: null, name: 'Dana', englishName: 'Dana', gender: 'female', language: 'en',
  culture: 'default', location: '', weatherEnabled: false, textSummaryEnabled: true, voiceSummaryEnabled: false, messagingPlatform: 'telegram',
  googleRefreshToken: 'token', calendarAssignments: [], isAdmin: false, suspendedAt: null, unreachableSince: null, globalRules: [],
  preferredMorningHour: 7, preferredEveningHour: 19, pushDeviceCount: 0, googleReconnectWaNotifiedAt: null, ...o,
}) as unknown as UserConfig;
/** Telegram only. */
const dana = (o: Row = {}) => person({ id: 51, telegramId: DANA_TG, ...o });
/** On both apps. */
const noa = (o: Row = {}) => person({ id: 52, name: 'Noa', telegramId: NOA_TG, whatsappPhone: NOA_WA, messagingPlatform: 'all', ...o });
/** WhatsApp only. */
const raziel = (o: Row = {}) => person({ id: 53, name: 'Raziel', whatsappPhone: RAZ_WA, messagingPlatform: 'whatsapp', ...o });
/** A place and no calendars: the weather-only message. */
const WEATHER_ONLY = { location: 'Haifa', weatherEnabled: true, noCalendars: true };

// ---- What happened, and what fails ----

type Sent = { platform: 'telegram' | 'whatsapp'; to: string; text: string; options: Row };
let users: UserConfig[] = [];
/** The person's row when their chat is looked up, when it changed after the pass read its people. */
let latest: UserConfig | null = null;
let sent: Sent[] = [];
let tried: Sent[] = [];
let edits = 0;
let captured: { context: string; extra: Row; severity: string }[] = [];
let tracked: string[] = [];
let adminErrors: string[] = [];
let voices: string[] = [];
let unreachable: number[] = [];
let feedbackRows: Row[] = [];
let adminNotes = 0;
let windowOpen = false;
let gap: 'token' | 'scopes' | undefined;
const redisStore = new Map<string, string>();
const redisTtl = new Map<string, number | undefined>();
/** Fault injection: each returns true for what must fail. */
let failSend: (m: Sent) => Error | null = () => null;
let failEdit: Error | null = null;
let failVoiceCheck = false;
let failRedis: (command: string, key: string) => boolean = () => false;
let failFeedbackRow = false;
let failMenu = false;
/** Accounts /start made, by Telegram id. */
const accounts = new Map<number, UserConfig>();

const BLOCKED = () => new Error('403: Forbidden: bot was blocked by the user');
const isAddressQuestion = (m: Sent) => m.text === EN.onboarding.addressQuestion;
const isReconnect = (m: Sent) => m.text.startsWith(EN.tokenExpired.title);
const contexts = () => captured.map(c => `${c.context}:${c.severity}`);

function reset(...who: UserConfig[]) {
  users = who; latest = null;
  sent = []; tried = []; edits = 0; captured = []; tracked = []; adminErrors = []; voices = []; unreachable = []; feedbackRows = []; logs = [];
  adminNotes = 0; windowOpen = false; gap = undefined;
  redisStore.clear(); redisTtl.clear(); accounts.clear();
  failSend = () => null; failEdit = null; failVoiceCheck = false; failRedis = () => false; failFeedbackRow = false; failMenu = false;
}
/** The dedup marks of the run. */
const marks = () => [...redisStore.keys()].filter(k => k.startsWith('summary:dedup:'));

const chatService = (platform: 'telegram' | 'whatsapp') => ({
  sendMessage: async (to: unknown, text: string, options: Row = {}) => {
    const message = { platform, to: String(to), text, options };
    tried.push(message);
    const failure = failSend(message);
    if (failure) throw failure;
    sent.push(message);
    return platform === 'telegram' ? 100 + sent.length : `wamid.${sent.length}`;
  },
  updateMessage: async () => {
    if (failEdit) throw failEdit;
    edits++;
  },
  sendTypingIndicator: async () => undefined,
});
const telegram = chatService('telegram');
const whatsapp = chatService('whatsapp');

const redisCommand = <T>(name: string, fn: (key: string, ...rest: unknown[]) => T) => async (key: string, ...rest: unknown[]) => {
  if (failRedis(name, key)) throw new Error('redis down');
  return fn(key, ...rest);
};
const fakeRedis = {
  get: redisCommand('get', key => redisStore.get(key) ?? null),
  set: redisCommand('set', (key, value, o) => { redisStore.set(key, String(value)); redisTtl.set(key, (o as Row | undefined)?.ex); return 'OK'; }),
  del: redisCommand('del', key => (redisStore.delete(key) ? 1 : 0)),
  getdel: redisCommand('getdel', key => { const value = redisStore.get(key) ?? null; redisStore.delete(key); return value; }),
};

const byChat = (id: unknown) => users.find(u => String(u.telegramId) === String(id) || u.whatsappPhone === String(id)) ?? null;
const noCalendars = (u: UserConfig) => (u as unknown as Row).noCalendars === true;
const dayEvents = () => Object.assign([], gap ? { googleGap: gap } : {});
const weekEvents = async () => ({ events: [], timezone: ZONE, ...(gap ? { googleGap: gap } : {}) });
const day = { tempMax: 18, tempMin: 11 };

class FakePairingError extends Error {
  constructor(readonly code: string) { super(code); }
}

const stubs: Record<string, Row> = {
  'services/calendar-read/digest.ts': {
    DEFAULT_ON_DEMAND_READ: {}, SCHEDULED_READ: {}, SCHEDULED_RETRY_READ: {},
    googleGapError: (g: string) => new Error(g === 'token' ? 'GOOGLE_TOKEN_EXPIRED' : 'GOOGLE_INSUFFICIENT_SCOPES'),
    readDigestDay: async () => dayEvents(),
  },
  'services/calendar-provider/index.ts': {
    getCalendarAssignmentsForUser: async (u: UserConfig) => (noCalendars(u) ? [] : [{ calendarId: 'native:cal', labels: ['yours'], name: 'Dana', color: '#039BE5' }]),
  },
  'services/native-reminders/open-reminders.ts': { addDigestReminders: async (_u: unknown, events: unknown[]) => ({ events, moreCount: 0 }) },
  'services/claude.ts': {
    generateSummary: async () => 'The day in short.', formatDateHeader: () => 'Tuesday, December 22',
    generateWeekLookahead: async () => 'The week in short.', generateNextWeekSummary: async () => 'Next week in short.',
  },
  'services/week-lookahead.ts': { getWeekLookahead: weekEvents, getNextWeekLookahead: weekEvents, formatTomorrowLookahead: () => '' },
  'services/user-service.ts': {
    getAllUsers: async () => users,
    getUserByIdentifier: async (id: unknown) => latest ?? byChat(id),
    getUserByTelegramId: async (id: unknown) => byChat(id),
    getWhatsAppChatId: (u: UserConfig) => u.whatsappPhone || u.whatsappBsuid || null,
    whatsAppAddressKind: () => 'phone',
    updateUserById: async () => undefined,
    getOrCreateUser: async (telegramId: number) => {
      const known = accounts.get(telegramId);
      if (known) return { user: known, created: false };
      const made = person({ id: 60 + accounts.size, name: 'Noa', telegramId });
      accounts.set(telegramId, made);
      return { user: made, created: true };
    },
  },
  'services/telegram/bot.ts': {
    getMessagingService: () => telegram,
    getBot: () => { throw new Error('no Bot API call in this smoke'); },
    setUserMenuButton: async () => { if (failMenu) throw new Error('the run was cut (smoke)'); },
  },
  'services/messaging/index.ts': {
    MessagingPlatform: { TELEGRAM: 'telegram', WHATSAPP: 'whatsapp' }, MessageFormat: { HTML: 'html', MARKDOWN: 'markdown', PLAIN: 'plain' },
    getMessagingService: (platform: string) => (platform === 'whatsapp' ? whatsapp : telegram),
    getWhatsAppService: () => whatsapp,
  },
  'services/messaging/whatsapp-window.ts': { whatsAppDirect: async () => windowOpen },
  'services/messaging/whatsapp-country-block.ts': { whatsAppCountryBlocked: async () => false },
  'services/messaging/whatsapp-undelivered.ts': {
    whatsAppSummariesPaused: async () => false, noteWhatsAppSent: async () => undefined, noteWhatsAppSummarySent: async () => undefined,
  },
  'lib/user-moderation.ts': { isIdentifierBlocked: async () => false, isUserSuspended: () => false },
  'services/pairing-service.ts': {
    PairingError: FakePairingError,
    acceptInvite: async () => { throw new FakePairingError('INVITE_NOT_FOUND'); },
  },
  'services/telegram/voice.ts': {
    sendVoiceMessage: async (_to: unknown, _text: string, u: UserConfig) => { voices.push(`daily ${u.id}`); },
    sendWeeklyVoiceMessage: async (_to: unknown, _text: string, u: UserConfig) => { voices.push(`weekly ${u.id}`); },
  },
  'services/zmanim/pause.ts': { isPaused: async () => false },
  'services/zmanim/reminder-clock.ts': { fastTimesFor: async () => null },
  'services/analytics-service.ts': { trackActivityAsync: (_id: number, action: string) => { tracked.push(action); }, addBreadcrumb: () => undefined },
  'services/subscription-service.ts': {
    checkFeatureAccess: async (_id: number, feature: string) => {
      if (feature === 'voice_summary' && failVoiceCheck) throw new Error('the plan could not be read (smoke)');
      return { allowed: true };
    },
    incrementUsage: async () => undefined,
  },
  'services/google-reconnect-mark.ts': { markReconnectNoticeSentOnWhatsApp: async () => undefined },
  'lib/timezone.ts': { resolveUserTimezone: async () => ZONE },
  'utils/redis.ts': { redis: fakeRedis },
  'utils/prisma.ts': {
    prisma: {
      user: { updateMany: async ({ where }: Row) => { unreachable.push(where.id); return { count: 1 }; } },
      userFeedback: {
        count: async () => feedbackRows.length,
        create: async ({ data }: Row) => { if (failFeedbackRow) throw new Error('database down'); feedbackRows.push(data); },
      },
    },
  },
  'lib/error-capture.ts': {
    captureError: (_e: unknown, context: string, extra: Row = {}, severity = 'error') => { captured.push({ context, extra, severity }); },
    captureWarning: (_m: string, context: string, extra: Row = {}) => { captured.push({ context, extra, severity: 'warning' }); },
  },
  'utils/error-notifier.ts': {
    notifyAdminError: async (command: string) => { adminErrors.push(command); },
    notifyAdminWarning: async () => undefined,
    notifyAdminFeedback: async () => { adminNotes++; },
  },
  'services/weather/geocoding.ts': { getTimezone: async () => ZONE },
  'services/weather/forecast.ts': {
    fetchWeather: async () => ({ current: { temperature: 15, feelsLike: 14, windSpeed: 5, windDirection: 0, weatherCode: 0 }, today: day, tomorrow: day, daily: [] }),
    describeWeather: () => 'clear', getWindDirectionLabel: () => 'N',
  },
  'services/weather/rain.ts': { rainPhrase: () => 'no rain' },
  'services/weather/sharav.ts': { detectSharav: () => [] },
  'services/weather/air-quality.ts': { fetchAirQuality: async () => null },
  'services/weather/dust-storm.ts': { detectDustStorm: () => [] },
};
for (const file of Object.keys(stubs)) { stubs[path.join(SRC, file)] = stubs[file]; delete stubs[file]; }

// Static imports go through Module._load, import() through the ES module hooks
const Internals = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown, isMain: boolean) => string;
};
const resolveFilename = Internals._resolveFilename;
Internals._resolveFilename = function (request, parent, isMain) {
  // @hebcal/core is ESM-only and tsx loads src/ as CommonJS (see smoke-summary-retry.ts)
  if (request === '@hebcal/core') return path.join(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, parent, isMain);
};
const realLoad = Internals._load;
Internals._load = function (request, parent, isMain) {
  let resolved = request;
  try { resolved = Internals._resolveFilename(request, parent, isMain); } catch { /* a built-in, or real load's to report */ }
  return stubs[resolved] ?? realLoad.call(this, request, parent, isMain);
};
(globalThis as Row).lateStepStubs = stubs;
Module.registerHooks({
  load(url, context, nextLoad) {
    const file = url.startsWith('file:') ? fileURLToPath(url.split('?')[0]) : '';
    if (!(file in stubs)) return nextLoad(url, context);
    const names = Object.keys(stubs[file]).map(name => `export const ${name} = fake.${name};`).join('\n');
    return { format: 'module', shortCircuit: true, source: `const fake = globalThis.lateStepStubs[${JSON.stringify(file)}];\n${names}\n` };
  },
});

async function main() {
  const summary = await import('../src/services/telegram/summary');
  const commands = await import('../src/services/telegram/commands');
  const TG = 'telegram' as never;
  const morning = () => summary.sendDailySummaryToAll({ filterByHour: true });
  const reported = (context: string, userId: number) => {
    const mine = captured.filter(c => c.context === context);
    assert(mine.length === 1 && mine[0].severity === 'warning' && mine[0].extra.user_id === userId, `${context} is not one warning of user ${userId}: ${show(captured)}`);
  };

  // ---- 21 ----
  const WORDS = 'The month view is a joy to use';
  await check('21 a thank-you that fails after the feedback was stored: no "failed to send", nothing thrown, one warning of its own', async () => {
    reset(dana());
    failSend = m => (m.text === EN.feedback.success ? new Error('Telegram is away') : null);
    await commands.handleFeedbackCommand(DANA_TG, DANA_TG, WORDS);
    assert(feedbackRows.length === 1 && adminNotes === 1 && tracked.includes('feedback_submitted'), show({ feedbackRows, adminNotes, tracked }));
    assert(sent.length === 0, `the person was told: ${show(sent.map(m => m.text))}`);
    reported('feedback-thanks', 51);
    assert(captured.length === 1, show(contexts()));
  });
  await check('21 the other side: a feedback that could not be stored is still told and reported as failed', async () => {
    reset(dana());
    failFeedbackRow = true;
    await commands.handleFeedbackCommand(DANA_TG, DANA_TG, WORDS);
    assert(show(sent.map(m => m.text)) === show([EN.feedback.error]) && show(contexts()) === show(['feedback-command:error']), show({ sent, c: contexts() }));
  });

  // ---- 22 ----
  await check('22 /summary: a reconnect text that fails after the summary leaves it a delivered summary (no error text, no admin error, completed)', async () => {
    reset(dana());
    gap = 'token';
    failSend = m => (isReconnect(m) ? new Error('Telegram is away') : null);
    await commands.handleSummaryCommand(DANA_TG, DANA_TG, TG);
    assert(show(sent.map(m => m.text)) === show(['The day in short.']), `sent ${show(sent.map(m => m.text))}`);
    assert(adminErrors.length === 0 && !tracked.includes('user_error_shown') && tracked.includes('command_completed'), show({ adminErrors, tracked }));
    reported('summary-reconnect-text', 51);
  });
  await check('22 the scheduled summary sent straight to an open WhatsApp window is counted and marked when only its reconnect text failed', async () => {
    reset(raziel());
    gap = 'token';
    windowOpen = true;
    failSend = m => (isReconnect(m) ? new Error('Meta is away') : null);
    const result = await morning();
    assert(sent.length === 1 && sent[0].text === 'The day in short.' && result.processed === 1 && marks().length === 1, show({ sent: sent.map(m => m.text), result, marks: marks() }));
    assert(users[0].googleReconnectWaNotifiedAt === null, 'the once-per-outage mark was set for a text that did not go');
  });
  await check('22 the other side: the reconnect text still follows the summary', async () => {
    reset(dana());
    gap = 'token';
    await commands.handleSummaryCommand(DANA_TG, DANA_TG, TG);
    assert(sent.length === 2 && isReconnect(sent[1]) && captured.length === 0, show({ sent: sent.map(m => m.text), c: contexts() }));
  });

  // ---- 23 ----
  for (const [name, run, text] of [
    ['/lookahead', commands.handleLookaheadCommand, 'The week in short.'],
    ['/nextweek', commands.handleNextWeekCommand, 'Next week in short.'],
  ] as const) {
    await check(`23 ${name}: a Google line that fails after the week's text: no error text, the voice note is made, completed`, async () => {
      reset(dana({ voiceSummaryEnabled: true }));
      gap = 'token';
      failSend = m => (isReconnect(m) ? new Error('Telegram is away') : null);
      await run(DANA_TG, DANA_TG, TG);
      assert(show(sent.map(m => m.text)) === show([text]) && adminErrors.length === 0, show({ sent: sent.map(m => m.text), adminErrors }));
      assert(show(voices) === show(['weekly 51']) && tracked.includes('command_completed'), show({ voices, tracked }));
      reported('week-reconnect-text', 51);
    });
  }

  // ---- 24 ----
  await check('24 a voice plan check that fails after the text: no voice, no error text, the scheduled summary is counted and marked', async () => {
    reset(dana({ voiceSummaryEnabled: true }));
    failVoiceCheck = true;
    const result = await morning();
    assert(sent.length === 1 && voices.length === 0 && result.processed === 1 && marks().length === 1, show({ sent: sent.length, voices, result, marks: marks() }));
    reported('summary-voice-access', 51);
    assert(captured.length === 1, show(contexts()));
    reset(dana({ voiceSummaryEnabled: true }));
    failVoiceCheck = true;
    await commands.handleSummaryCommand(DANA_TG, DANA_TG, TG);
    assert(sent.length === 1 && adminErrors.length === 0 && tracked.includes('command_completed'), show({ sent: sent.map(m => m.text), adminErrors, tracked }));
  });
  await check('24 the other side: with the text off, nothing was delivered, so the failed check is still a failed summary', async () => {
    reset(dana({ voiceSummaryEnabled: true, textSummaryEnabled: false }));
    failVoiceCheck = true;
    const result = await morning();
    assert(result.processed === 0 && marks().length === 0 && show(contexts()) === show(['summary-batch-user:error']), show({ result, marks: marks(), c: contexts() }));
  });

  await check('24 a person who asked with the text off gets the text when the plan check fails: no voice, no error text, completed', async () => {
    reset(dana({ voiceSummaryEnabled: true, textSummaryEnabled: false }));
    failVoiceCheck = true;
    await commands.handleSummaryCommand(DANA_TG, DANA_TG, TG);
    assert(show(sent.map(m => m.text)) === show(['The day in short.']) && voices.length === 0, show({ sent: sent.map(m => m.text), voices }));
    assert(adminErrors.length === 0 && !tracked.includes('user_error_shown') && tracked.includes('command_completed'), show({ adminErrors, tracked }));
    reported('summary-voice-access', 51);
    assert(captured.length === 1, show(contexts()));
  });
  await check('a scheduled summary to an open WhatsApp window, both switches turned off after the pass read its people: nothing goes out, while a tap on the same settings gets the text', async () => {
    reset(raziel({ voiceSummaryEnabled: true }));
    windowOpen = true;
    latest = raziel({ textSummaryEnabled: false, voiceSummaryEnabled: false });
    await morning();
    assert(sent.length === 0 && voices.length === 0, `scheduled: ${show({ sent: sent.map(m => m.text), voices })}`);
    await summary.sendDailySummaryToUser(RAZ_WA, 'whatsapp' as never);
    assert(show(sent.map(m => [m.platform, m.text])) === show([['whatsapp', 'The day in short.']]) && voices.length === 0, `a tap: ${show({ sent: sent.map(m => m.text), voices })}`);
  });

  // ---- 25 ----
  const templateFails = (m: Sent) => (m.platform === 'whatsapp' ? new Error('WhatsApp API error: {"error":{"code":131026}}') : null);
  await check('25 weather-only on both apps: Telegram took it and the template failed: counted, marked, reported as a WhatsApp delivery', async () => {
    reset(noa(WEATHER_ONLY));
    failSend = templateFails;
    const result = await morning();
    assert(sent.length === 1 && sent[0].platform === 'telegram' && result.processed === 1 && marks().length === 1, show({ sent: sent.length, result, marks: marks() }));
    assert(show(contexts()) === show(['whatsapp-delivery:error']) && unreachable.length === 0, show({ c: contexts(), unreachable }));
  });
  await check('25 the other side: on WhatsApp alone the failed template is a failed send, not counted and not marked', async () => {
    reset(raziel(WEATHER_ONLY));
    failSend = templateFails;
    const result = await morning();
    assert(result.processed === 0 && marks().length === 0 && show(contexts()) === show(['summary-weather-only:warning']), show({ result, marks: marks(), c: contexts() }));
  });
  await check('25 the other side: on both apps a Telegram send that failed is a failed send too', async () => {
    reset(noa(WEATHER_ONLY));
    failSend = m => (m.platform === 'telegram' ? new Error('Telegram is away') : null);
    const result = await morning();
    assert(result.processed === 0 && marks().length === 0, show({ result, marks: marks() }));
  });

  // ---- 26 ----
  await check('26 a Share button that could not be added: its own warning, no "text failed", and the person is not marked unreachable', async () => {
    reset(dana());
    failEdit = BLOCKED();
    const result = await morning();
    assert(sent.length === 1 && result.processed === 1 && marks().length === 1, show({ sent: sent.length, result }));
    assert(unreachable.length === 0 && !logs.some(l => l.includes('TG text failed')), show({ unreachable, logs }));
    reported('summary-share-button', 51);
    assert(captured.length === 1, show(contexts()));
  });
  await check('26 the other side: a text Telegram refused because the bot is blocked still marks the person unreachable, with no edit', async () => {
    reset(dana());
    failSend = BLOCKED;
    await morning();
    assert(show(unreachable) === show([51]) && show(contexts()) === show(['telegram-delivery:error']) && edits === 0, show({ unreachable, c: contexts(), edits }));
  });
  await check('a chat that refused the text for good gets no voice note made: Telegram blocked, with the text or with the date header alone, and an open WhatsApp window Meta says can never receive', async () => {
    const REFUSED = () => new Error('WhatsApp API error: {"error":{"code":131026}}');
    const cases: [string, UserConfig, () => Error, boolean][] = [
      ['Telegram, text and voice', dana({ voiceSummaryEnabled: true }), BLOCKED, false],
      ['Telegram, voice alone', dana({ voiceSummaryEnabled: true, textSummaryEnabled: false }), BLOCKED, false],
      ['WhatsApp alone, window open', raziel({ voiceSummaryEnabled: true }), REFUSED, true],
    ];
    for (const [what, who, refusal, open] of cases) {
      reset(who);
      windowOpen = open;
      failSend = refusal;
      await morning();
      assert(show(unreachable) === show([who.id]), `${what}: not flagged ${show(unreachable)}`);
      assert(voices.length === 0, `${what}: ${show(voices)}`);
      if (who.textSummaryEnabled) assert(!tracked.includes('voice_summary_requested'), `${what}: a voice note counted as asked for: ${show(tracked)}`);
      assert(logs.filter(l => l === `[Delivery] user ${who.id}: the chat refused the message for good; no voice note is made`).length === 1, `${what}: ${show(logs)}`);
    }
  });
  await check('/lookahead and /nextweek: the same, a chat that refused the week\'s text for good gets no voice note made, and one that failed for any other reason does', async () => {
    for (const run of [commands.handleLookaheadCommand, commands.handleNextWeekCommand]) for (const blocked of [true, false]) {
      reset(dana({ voiceSummaryEnabled: true }));
      failSend = m => (m.text.includes('in short') ? (blocked ? BLOCKED() : new Error('Telegram is away')) : null);
      await run(DANA_TG, DANA_TG, TG);
      const what = `${run.name}, ${blocked ? 'blocked' : 'away'}`;
      assert(show(unreachable) === show(blocked ? [51] : []) && show(voices) === show(blocked ? [] : ['weekly 51']), `${what}: ${show({ unreachable, voices, tried: tried.map(m => m.text) })}`);
      assert(logs.includes('[Delivery] user 51: the chat refused the message for good; no voice note is made') === blocked, `${what}: ${show(logs)}`);
    }
  });
  await check('the other side: a text that failed for any other reason, and a person on both apps whom only WhatsApp refuses, still get the voice note', async () => {
    reset(dana({ voiceSummaryEnabled: true }));
    failSend = () => new Error('Telegram is away');
    await morning();
    assert(show(voices) === show(['daily 51']) && unreachable.length === 0, show({ voices, unreachable }));
    reset(noa({ voiceSummaryEnabled: true }));
    failSend = m => (m.platform === 'whatsapp' ? new Error('WhatsApp API error: {"error":{"code":131026}}') : null);
    await morning();
    assert(show(voices) === show(['daily 52']) && unreachable.length === 0, show({ voices, unreachable }));
  });
  await check('26 as before: the button is added to a delivered text', async () => {
    reset(dana());
    await morning();
    assert(edits === 1 && captured.length === 0, show({ edits, c: contexts() }));
  });

  // ---- 27 ----
  for (const [what, who] of [['the summary', dana()], ['the weather-only message', dana(WEATHER_ONLY)]] as const) {
    await check(`27 a "sent today" mark that could not be written after ${what}: counted as processed, reported as the mark, not the send`, async () => {
      reset(who);
      failRedis = (command, key) => command === 'set' && key.startsWith('summary:dedup:');
      const result = await morning();
      assert(sent.length === 1 && result.processed === 1, show({ sent: sent.length, result }));
      reported('summary-sent-mark', 51);
      assert(captured.length === 1 && !logs.some(l => l.includes('Failed to send')), show({ c: contexts(), logs }));
      assert(logs.some(l => l.includes('user 51') && l.includes('mark could not be written') && l.includes('did not fail')), show(logs));
    });
  }

  // ---- 35 ----
  const NEW_TG = 5900;
  const start = (args?: string, chatType = 'private') => commands.handleStartCommand(NEW_TG, NEW_TG, TG, { first_name: 'Noa', language_code: 'en' }, args, chatType);
  const questions = () => sent.filter(isAddressQuestion).length;
  const texts = () => sent.map(m => m.text.slice(0, 30));
  const newKeys = () => [...redisStore.keys()].filter(k => k.startsWith('tg:new:'));
  await check('35 a new person\'s /start: the welcome, then "Address me as" once; a later /start does not ask', async () => {
    reset();
    await start();
    assert(sent.length === 2 && isAddressQuestion(sent[1]) && newKeys().length === 0, show({ sent: sent.map(m => m.text.slice(0, 30)), newKeys: newKeys() }));
    await start();
    assert(show([questions(), texts().length]) === show([1, 3]), `asked ${questions()} times`);
  });
  await check('35 a first run that failed after the account was made (the welcome refused, or cut before it): the second delivery asks, once', async () => {
    for (const cut of ['welcome', 'before']) {
      reset();
      if (cut === 'welcome') failSend = () => new Error('Telegram is away');
      else failMenu = true;
      let threw = false;
      await start().catch(() => { threw = true; });
      assert(threw && accounts.size === 1 && sent.length === 0, `${cut}: the first run did not fail as the smoke needs`);
      assert(show(newKeys()) === show(['tg:new:60']) && (redisTtl.get('tg:new:60') ?? 0) >= 24 * 60 * 60, `${cut}: key ${show([...redisStore.keys()])} ttl ${redisTtl.get('tg:new:60')}`);
      failSend = () => null;
      failMenu = false;
      await start();
      assert(texts().length === 2 && isAddressQuestion(sent[1]), `${cut}: second delivery sent ${show(texts())}`);
      await start();
      assert(questions() === 1, `${cut}: asked ${questions()} times`);
    }
  });
  await check('35 two /start presses at once for one new person ask once', async () => {
    reset();
    await Promise.all([start(), start()]);
    assert(questions() === 1, `asked ${questions()} times`);
  });
  await check('35 with Redis down a new person is still asked once and /start does not fail; a returning one is not asked', async () => {
    reset();
    failRedis = () => true;
    await start();
    await start();
    assert(questions() === 1 && sent.length === 3, show(sent.map(m => m.text.slice(0, 30))));
    assert(captured.length > 0 && captured.every(c => c.context === 'tg-new-person' && c.severity === 'warning' && c.extra.user_id === 60), show(captured));
    // Noted, and then unreadable: this run made the account, so it asks all the same
    reset();
    failRedis = command => command === 'getdel';
    await start();
    assert(questions() === 1, `unreadable: asked ${questions()} times`);
  });
  await check('35 a note that was kept although Redis\'s answer was lost is taken by the run that asks: a later /start does not ask again', async () => {
    reset();
    failRedis = (command, key) => { if (command !== 'set' || !key.startsWith('tg:new:')) return false; redisStore.set(key, '1'); return true; };
    await start();
    assert(questions() === 1 && newKeys().length === 0, `asked ${questions()} times, notes ${show(newKeys())}`);
    await start();
    assert(questions() === 1, `asked ${questions()} times`);
  });
  await check('35 /start connect never asks: not on a new account, and not at the next /start', async () => {
    reset();
    await start('connect');
    assert(newKeys().length === 0, `a note was left: ${show(newKeys())}`);
    await start();
    assert(questions() === 0, `asked ${questions()} times`);
  });


  // 35, a first "accept <token>" through the webhook. The invite is not found, so its reply is the pair handler's own.
  const { handleTelegramWebhook } = await import('../src/services/webhook-handlers');
  const accept = async () => {
    const from = { id: NEW_TG, first_name: 'Noa', language_code: 'en' };
    await handleTelegramWebhook(
      { body: { message: { message_id: 1, from, chat: { id: NEW_TG, type: 'private' }, text: `accept ${'a'.repeat(32)}` } } },
      { status: () => ({ json: () => undefined }) },
    );
  };
  await check('35 a new person\'s "accept <token>": the reply, then "Address me as" once; neither a later one nor a later /start asks', async () => {
    reset();
    await accept();
    assert(sent.length === 2 && sent[0].text.includes('Invite link is invalid') && isAddressQuestion(sent[1]) && newKeys().length === 0, show({ sent: texts(), newKeys: newKeys() }));
    await accept();
    await start();
    assert(questions() === 1 && texts().length === 4, show(texts()));
  });
  await check('35 a first "accept <token>" whose reply failed after the account was made: the next delivery asks, once', async () => {
    reset();
    failSend = () => new Error('Telegram is away');
    let threw = false;
    await accept().catch(() => { threw = true; });
    assert(threw && accounts.size === 1 && sent.length === 0, 'the first run did not fail as the smoke needs');
    assert(show(newKeys()) === show(['tg:new:60']) && (redisTtl.get('tg:new:60') ?? 0) >= 24 * 60 * 60, `key ${show([...redisStore.keys()])} ttl ${redisTtl.get('tg:new:60')}`);
    failSend = () => null;
    await accept();
    assert(texts().length === 2 && isAddressQuestion(sent[1]), `second delivery sent ${show(texts())}`);
    await accept();
    assert(questions() === 1, `asked ${questions()} times`);
  });
  await check('35 when Redis cannot keep the note, a new person\'s "accept <token>" is still answered and asked once, and a returning one is not asked', async () => {
    reset();
    failRedis = (_command, key) => key.startsWith('tg:new:');
    await accept();
    await accept();
    assert(questions() === 1 && sent.length === 3, show(texts()));
    assert(captured.length > 0 && captured.every(c => c.context === 'tg-new-person' && c.severity === 'warning' && c.extra.user_id === 60), show(captured));
  });
  await check('35 "accept <token>" after a new person\'s /start connect does not ask', async () => {
    reset();
    await start('connect');
    await accept();
    assert(questions() === 0, `asked ${questions()} times`);
  });

  await check('no phone number, name or message text in a log line or a report', () => {
    const everything = `${show(logs)} ${show(captured)}`;
    for (const secret of [NOA_WA, RAZ_WA, WORDS]) assert(!everything.includes(secret), secret);
  });

  const failed = results.filter(r => !r.ok);
  for (const r of results) realLog(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `: ${r.reason}`}`);
  realLog(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch(err => {
  realLog('smoke crashed:', err);
  process.exit(1);
});
