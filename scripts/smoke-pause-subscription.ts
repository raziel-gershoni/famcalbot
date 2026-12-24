// Smoke test for the Shabbat and Yom Tov pause on the subscription messages (plan
// docs/superpowers/plans/2026-10-28-zmanim-reminders.md, Task 2): the renewal reminders and the expiry notice
// that the daily health run sends (src/services/subscription-reminders.ts), and the trial-expired notice that
// the first plan check after a trial finds it over sends (src/services/subscription-service.ts).
//
// In Shabbat or Yom Tov a person whose switch is on gets none of them:
//   - the 3-day renewal reminder is not sent and not marked sent, so the next daily run sends it (the period is still open);
//   - the last-day reminder has one run only (the 24 hours before the period ends), so paused it is dropped, and it is not
//     sent late (the period has ended by the next run, and "tomorrow you switch to Free" would be false): the expiry notice
//     of that run tells the person instead;
//   - the expiry notice is skipped, but the downgrade itself is made on time (the plan is the plan, whatever the
//     day), so the notice is not sent afterwards either;
//   - the trial-expired notice is skipped; the trial is over all the same.
// A person with the switch off gets them as before.
//
// And a person with no chat (web sign-up plan, Task 12; B features plan, Task 1): the trial-expired notice goes to Telegram,
// or, for an account with no chat (made on zehayom.app) and a browser with notifications on, as one browser notification
// (kind plan-ended, the plan page, the account's language). The pause holds it as it holds Telegram's. An account with no
// device, and a WhatsApp-only one (WhatsApp alone reaches nobody here), is skipped with one line naming the send and the
// user id (`[trial-expired notice] skipped user <id>: no Telegram and no device with notifications on`); the trial ends
// all the same. An early adopter is told nothing. The renewal and expiry passes keep their guards and their own skip lines.
//
// The pause is asked in the person's own zone (cleanup batch spec §12): with Google connected, no saved place and no
// zone in Redis, the zone is their Google calendar's, read with the token of the row the pass already loaded, so each of
// these sends is held by New York's Shabbat and not Israel's, both ways round. Google is not asked for a person whose
// switch is off or who has a saved place.
//
// Real code over fakes at the boundaries: Prisma (in memory, honouring `select`, so a column the code forgets to
// select is missing), Redis, Telegram and WhatsApp (record every send), the early-adoption switch, error capture
// and analytics. The clock is set by hand. No network, no DB.
//
// Run under both clocks; the output must not depend on the server's timezone:
//   TZ=UTC npx tsx scripts/smoke-pause-subscription.ts
//   TZ=Asia/Jerusalem npx tsx scripts/smoke-pause-subscription.ts

import Module from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

import { REDIS_KEYS } from '../src/config/redis-keys';
import { encrypt } from '../src/utils/encryption';

const ROOT = path.resolve(__dirname, '..');
// Browser notifications are set up (reach.ts asks pushConfigured): fake keys, never real ones; sendWebPush is a recorder
process.env.VAPID_PUBLIC_KEY = 'smoke-vapid-public';
process.env.VAPID_PRIVATE_KEY = 'smoke-vapid-private';
// A fake key for the stored Google token (read when a token is sealed or opened, never at import)
process.env.ENCRYPTION_KEY ||= '0'.repeat(64);
const PUSH_WORDS = Object.fromEntries(['en', 'he'].map(l => [l, JSON.parse(fs.readFileSync(path.join(ROOT, `messages/${l}.json`), 'utf8')).bot.push])) as Record<'en' | 'he', Record<string, string>>;

type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];

async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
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

const show = (value: unknown): string => JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? `${v}n` : v));

// ---- Clock ----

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
const at = (iso: string): number => RealDate.parse(iso);

// ---- @hebcal/core is ESM-only and tsx loads src/ as CommonJS: point it at its ESM build ----

const internals = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string; _cache: Record<string, unknown> };
const resolveFilename = internals._resolveFilename;
internals._resolveFilename = function (request: string, ...rest: unknown[]) {
  if (request === '@hebcal/core') return path.resolve(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, ...rest);
};

// ---- Fakes ----

type Row = Record<string, unknown>;
const redisStore = new Map<string, unknown>();
const fakeRedis = {
  get: async (key: string) => (redisStore.has(key) ? redisStore.get(key) : null),
  set: async (key: string, value: unknown) => { redisStore.set(key, value); return 'OK'; },
  del: async (key: string) => (redisStore.delete(key) ? 1 : 0),
  exists: async (key: string) => (redisStore.has(key) ? 1 : 0),
};

const JERUSALEM = { latitude: 31.778, longitude: 35.235, elevationM: 754 };
const DAY = 24 * 60 * 60 * 1000;

/** Users 1 (switch on, Jerusalem) and 2 (switch off); both on Telegram. */
const users: Record<number, Row> = {};
let subscriptions: Row[] = [];
const subscriptionWrites: Row[] = [];
const pick = (row: Row, select: Record<string, boolean>): Row => Object.fromEntries(Object.keys(select).filter(k => select[k]).map(k => [k, row[k]]));

const fakePrisma = {
  subscription: {
    findMany: async ({ where, include }: { where: Row; include?: { user?: { select: Record<string, boolean> } } }) => {
      const statuses = (where.status as { in: string[] }).in;
      const end = where.currentPeriodEnd as { gt?: Date; lte?: Date; lt?: Date };
      return subscriptions
        .filter(s => statuses.includes(s.status as string) && s.plan !== 'FREE')
        .filter(s => (where.compedBy === null ? s.compedBy === null : true))
        .filter(s => {
          const t = (s.currentPeriodEnd as Date).getTime();
          return (end.gt === undefined || t > end.gt.getTime()) && (end.lte === undefined || t <= end.lte.getTime()) && (end.lt === undefined || t < end.lt.getTime());
        })
        .map(s => ({ ...s, user: include?.user ? pick(users[s.userId as number], include.user.select) : undefined }));
    },
    findUnique: async ({ where }: { where: { userId: number } }) => subscriptions.find(s => s.userId === where.userId) ?? null,
    update: async ({ where, data }: { where: { userId: number }; data: Row }) => {
      const row = subscriptions.find(s => s.userId === where.userId)!;
      Object.assign(row, data);
      subscriptionWrites.push({ userId: where.userId, ...data });
      return row;
    },
  },
  usageCounter: {
    findMany: async () => [],
    findUnique: async ({ where }: { where: { userId: number } }) => ({ userId: where.userId, cycleStartDate: new RealDate(clock), textSummariesUsed: 0, voiceSummariesUsed: 0, voiceEventsCreated: 0, remindersTriggered: 0 }),
  },
  userFeatureOverride: { findUnique: async ({ where }: { where: { userId: number } }) => (earlyAdopters.has(where.userId) ? { userId: where.userId, earlyAdopter: true } : null) },
  user: {
    findUnique: async ({ where, select }: { where: { id: number }; select: Record<string, boolean> }) => { userReads++; return users[where.id] ? pick(users[where.id], select) : null; },
  },
};

type Sent = { chatId: string; text: string };
let sent: Sent[] = [];
const recorder = { sendMessage: async (chatId: string | number, text: string) => { sent.push({ chatId: String(chatId), text }); } };
/** The WhatsApp chats a template went to. */
let whatsAppSent: string[] = [];
let trialNotices: number[] = [];
let pushes: { user: Row; input: Row }[] = [];
const earlyAdopters = new Set<number>();
let activity: string[] = [];
let logs: string[] = [];
let skips: string[] = [];
let countries: string[] = [];
/** The tokens Google's calendar settings were asked with, and the zone they answer (null: no answer). */
let googleReads: string[] = [];
let googleZone: string | null = null;
/** The zone the place search gives a saved place; null: the search must not run. */
let placeZone: string | null = null;
/** Reads of one person's row: a pass that loaded it already makes none for the pause. */
let userReads = 0;

// A stub is served to require() from Module._cache and to import() by a load hook that writes it out as an ES module.
const stubs: Record<string, Row> = {};
(globalThis as { smokeStubs?: typeof stubs }).smokeStubs = stubs;
(Module as unknown as { registerHooks: (hooks: unknown) => void }).registerHooks({
  load(url: string, context: unknown, nextLoad: (u: string, c: unknown) => unknown) {
    const file = url.startsWith('file:') ? new URL(url).pathname : '';
    if (!(file in stubs)) return nextLoad(url, context);
    const names = Object.keys(stubs[file]).filter(name => /^[A-Za-z_$][\w$]*$/.test(name));
    const source = `const s = globalThis.smokeStubs[${JSON.stringify(file)}];\n${names.map(name => `export const ${name} = s[${JSON.stringify(name)}];`).join('\n')}\n`;
    return { format: 'module', source, shortCircuit: true };
  },
});

function installStubs(): void {
  const stub = (rel: string, exports: Row) => {
    const filename = path.join(ROOT, rel);
    stubs[filename] = exports;
    const mod = new (Module as unknown as new (id: string) => Row)(filename);
    Object.assign(mod, { filename, loaded: true, exports });
    internals._cache[filename] = mod;
  };
  stub('src/utils/redis.ts', { redis: fakeRedis });
  stub('src/utils/prisma.ts', { prisma: fakePrisma });
  stub('src/lib/error-capture.ts', {
    captureError: () => {}, captureWarning: () => {}, captureInfo: () => {},
  });
  stub('src/services/telegram/index.ts', {
    getBot: () => ({}),
    sendTrialExpiredNotification: async (telegramId: number) => { trialNotices.push(telegramId); },
    sendReminderDowngradeNotification: async () => {},
  });
  stub('src/services/web-push/send.ts', {
    sendWebPush: async (user: Row, input: Row) => { pushes.push({ user, input }); return { sent: 1, total: 1, retriable: false }; },
  });
  stub('src/services/messaging/factory.ts', {
    getTelegramService: () => recorder,
    getWhatsAppService: () => ({ sendMessage: async (chatId: string) => { whatsAppSent.push(chatId); return 'wamid.smoke'; } }),
  });
  stub('src/services/analytics-service.ts', {
    trackActivity: async (userId: number, action: string) => { activity.push(`${userId}:${action}`); },
    trackActivityAsync: () => {},
  });
  stub('src/services/reminder-cache.ts', { getEarlyAdoptionMode: async () => false });
  stub('src/services/calendar.ts', { getUserCalendarTimezone: async (token: string) => { googleReads.push(token); return googleZone; } });
  stub('src/services/weather/geocoding.ts', {
    geocodeLocation: async () => { if (!placeZone) throw new Error('the geocode path was used'); return { ...JERUSALEM, timezone: placeZone }; },
  });
  globalThis.fetch = (async () => { throw new Error('the smoke reached the network'); }) as typeof fetch;
}

function reset(): void {
  redisStore.clear();
  sent = [];
  whatsAppSent = [];
  trialNotices = [];
  pushes = [];
  earlyAdopters.clear();
  activity = [];
  logs = [];
  skips = [];
  countries = [];
  googleReads = [];
  googleZone = null;
  placeZone = null;
  userReads = 0;
  subscriptionWrites.length = 0;
  for (const key of Object.keys(users)) delete users[Number(key)];
  users[1] = { id: 1, telegramId: BigInt(1001), whatsappPhone: null, whatsappBsuid: null, messagingPlatform: 'telegram', language: 'en', name: 'Dana', location: 'somewhere', pauseOnShabbat: true, zmanimCommunity: 'sephardi', ...JERUSALEM };
  users[2] = { id: 2, telegramId: BigInt(1002), whatsappPhone: null, whatsappBsuid: null, messagingPlatform: 'telegram', language: 'en', name: 'Noa', location: 'somewhere', pauseOnShabbat: false, zmanimCommunity: 'sephardi', ...JERUSALEM };
  redisStore.set('tz:user:1', 'Asia/Jerusalem');
  redisStore.set('tz:user:2', 'Asia/Jerusalem');
  subscriptions = [];
  (globalThis as unknown as { __pauseCache?: Map<number, unknown> }).__pauseCache?.clear();
}

/** A paid subscription of `userId` that ends at `end`. */
const paid = (userId: number, end: number): Row => ({
  userId, plan: 'PRO', status: 'ACTIVE', compedBy: null, currentPeriodEnd: new RealDate(end), trialEndsAt: new RealDate(end - 30 * DAY),
});

async function main(): Promise<void> {
  installStubs();
  /* eslint-disable @typescript-eslint/no-require-imports */
  const reminders = require('../src/services/subscription-reminders') as { processSubscriptionReminders: () => Promise<void> };
  const service = require('../src/services/subscription-service') as { getSubscriptionWithUsage: (userId: number) => Promise<{ effectivePlan: string }> };
  /* eslint-enable @typescript-eslint/no-require-imports */

  const realLog = console.log;
  const hide = (line: string) => line.startsWith('[Subscription') || line.startsWith('[Feature Access') || line.startsWith('[pause]');
  console.log = (...args: unknown[]) => {
    const line = args.map(String).join(' ');
    if (line.startsWith('[pause]')) logs.push(line);
    else if (line.startsWith('[wa-country]')) countries.push(line);
    else if (/^\[[^\]]+\] skipped user \d+: /.test(line)) skips.push(line);
    else if (!hide(line)) realLog(...args);
  };
  const run = async (iso: string) => {
    clock = at(iso);
    await reminders.processSubscriptionReminders();
  };
  const to = (userId: number) => sent.filter(s => s.chatId === String(1000 + userId));

  // Saturday 17 October 2026, 10:00 in Israel (07:00 UTC) is inside Shabbat (Friday 17:50 to Saturday 18:39).
  const SATURDAY = '2026-10-17T07:00:00Z';
  const SUNDAY = '2026-10-18T07:00:00Z';

  await check('pause: a renewal reminder due in Shabbat is not sent to a person whose switch is on (and not marked sent), the person whose switch is off gets theirs, and the next daily run sends the first', async () => {
    reset();
    const end = at('2026-10-20T07:00:00Z'); // 3 days after Saturday: the 3-day reminder
    subscriptions = [paid(1, end), paid(2, end)];
    await run(SATURDAY);
    assert(to(1).length === 0 && to(2).length === 1, `Saturday: ${show(sent.map(s => s.chatId))}`);
    assert(logs.join('|') === '[pause] skipped 3day subscription reminder for 1', `logged: ${logs.join('|') || '(nothing)'}`);
    assert(!redisStore.has(REDIS_KEYS.subscriptionReminder(BigInt(1001), '2026-10-20', '3day')), 'marked sent while paused');
    assert(redisStore.has(REDIS_KEYS.subscriptionReminder(BigInt(1002), '2026-10-20', '3day')), 'the sent one is marked');
    logs.length = 0;
    await run(SUNDAY);
    assert(to(1).length === 1 && to(2).length === 1, `Sunday: user 1 ${to(1).length}, user 2 ${to(2).length} (user 2 was sent once already)`);
    assert(logs.length === 0, `Sunday logged: ${logs.join('|')}`);
  });

  await check('pause: the last-day reminder has one run (the 24 hours before the period ends): paused in Shabbat it is dropped, never sent late and never marked sent, and the next run tells the person by the expiry notice, not by a stale "last day" message; a period that ends a day earlier is reminded on Friday', async () => {
    reset();
    subscriptions = [paid(1, at('2026-10-17T20:00:00Z'))]; // ends Saturday evening, 23:00 in Israel: its last-day run is Saturday's, in Shabbat
    await run(SATURDAY);
    assert(to(1).length === 0 && logs.join('|') === '[pause] skipped 3day subscription reminder for 1|[pause] skipped lastday subscription reminder for 1', `Saturday: ${show(sent)} ${logs.join('|')}`);
    assert(!redisStore.has(REDIS_KEYS.subscriptionReminder(BigInt(1001), '2026-10-17', 'lastday')), 'marked sent while paused');
    logs.length = 0;
    await run(SUNDAY); // the period has ended: the sweep finds nothing to remind, and the expiry notice goes out (Sunday is outside Shabbat)
    assert(to(1).length === 1 && to(1)[0].text.includes('has ended') && !to(1)[0].text.includes('Last day'), `Sunday: ${show(to(1).map(m => m.text.split('\n')[0]))}`);
    assert(!redisStore.has(REDIS_KEYS.subscriptionReminder(BigInt(1001), '2026-10-17', 'lastday')), 'a last-day reminder was sent after the period had ended');
    // The control: the same person, the period ending on Saturday 02:00 UTC, is reminded by Friday morning's run (outside the window).
    reset();
    subscriptions = [paid(1, at('2026-10-17T02:00:00Z'))];
    await run('2026-10-16T07:00:00Z'); // Friday 10:00 in Israel, before the pause begins at sunset (18:10)
    assert(to(1).some(m => m.text.includes('Last day')) && logs.length === 0, `Friday: ${show(to(1).map(m => m.text.split('\n')[0]))} ${logs.join('|')}`); // (the 3-day one goes too: it reaches four days ahead)
  });

  await check('pause: an expired subscription is downgraded on time, whatever the day; only the expiry notice is skipped (logged) for the person whose switch is on, and it is not sent later', async () => {
    reset();
    const ended = at('2026-10-16T21:00:00Z'); // Friday, 24:00 in Israel
    subscriptions = [paid(1, ended), paid(2, ended)];
    await run(SATURDAY);
    assert(subscriptions[0].status === 'EXPIRED' && subscriptions[0].plan === 'FREE' && subscriptions[1].status === 'EXPIRED', `downgraded: ${show(subscriptions.map(s => [s.userId, s.status, s.plan]))}`);
    assert(to(1).length === 0 && to(2).length === 1, `notices: ${show(sent.map(s => s.chatId))}`);
    assert(logs.join('|') === '[pause] skipped subscription expiry notice for 1', `logged: ${logs.join('|') || '(nothing)'}`);
    assert(activity.includes('2:subscription_expired') && !activity.includes('1:subscription_expired'), `activity ${activity.join(',')}`);
    await run(SUNDAY);
    assert(to(1).length === 0, 'the expiry notice was sent after Shabbat');
  });

  await check('pause: outside Shabbat nothing changes: the same subscriptions on a Tuesday are all reminded and noticed', async () => {
    reset();
    const tuesday = '2026-10-20T07:00:00Z';
    subscriptions = [paid(1, at('2026-10-23T07:00:00Z')), paid(2, at('2026-10-23T07:00:00Z')), paid(3, at('2026-10-19T00:00:00Z'))];
    users[3] = { ...users[1], id: 3, telegramId: BigInt(1003) };
    redisStore.set('tz:user:3', 'Asia/Jerusalem');
    await run(tuesday);
    assert(to(1).length === 1 && to(2).length === 1 && to(3).length === 1 && logs.length === 0, `Tuesday: ${show(sent.map(s => s.chatId))} ${logs.join('|')}`);
  });

  await check('pause: the trial-expired notice (sent by the first plan check that finds the trial over) is skipped for a paused person, the trial still ends; another person is told', async () => {
    reset();
    clock = at(SATURDAY);
    const trial = (userId: number): Row => ({ userId, plan: 'FREE', status: 'TRIALING', compedBy: null, trialEndsAt: new RealDate(at('2026-10-10T00:00:00Z')), currentPeriodEnd: null });
    subscriptions = [trial(1), trial(2)];
    const paused = await service.getSubscriptionWithUsage(1);
    const other = await service.getSubscriptionWithUsage(2);
    assert(subscriptions[0].status === 'EXPIRED' && subscriptions[1].status === 'EXPIRED' && paused.effectivePlan === 'FREE' && other.effectivePlan === 'FREE', `trials: ${show(subscriptions.map(s => [s.userId, s.status]))}`);
    assert(trialNotices.join(',') === '1002', `notices: ${trialNotices.join(',') || '(nothing)'}`);
    assert(logs.join('|') === '[pause] skipped trial-expired notice for 1', `logged: ${logs.join('|') || '(nothing)'}`);
  });

  // ---- No Telegram (web sign-up plan, Task 12) ----

  /** A person with no chat (made on zehayom.app), the switch off. */
  const noChat = (id: number, extra: Row = {}) => {
    users[id] = { ...users[2], id, telegramId: null, whatsappPhone: null, whatsappBsuid: null, messagingPlatform: 'telegram', ...extra };
    redisStore.set(`tz:user:${id}`, 'Asia/Jerusalem');
  };
  const TUESDAY = '2026-10-20T07:00:00Z';

  const trialOver = (userId: number): Row => ({ userId, plan: 'FREE', status: 'TRIALING', compedBy: null, trialEndsAt: new RealDate(at('2026-10-10T00:00:00Z')), currentPeriodEnd: null });

  await check('no chat: the trial-expired notice reaches an account with no chat and a device as one browser notification (kind plan-ended, tag plan-ended, the plan page, its language; an empty language reads as English); one with no device, and a WhatsApp-only one, is skipped with one line; Telegram still gets Telegram\'s; every trial ends', async () => {
    reset();
    clock = at(TUESDAY);
    noChat(3, { language: 'he', _count: { pushDevices: 2 } });
    noChat(4, { _count: { pushDevices: 0 } });
    noChat(5, { whatsappPhone: '+972500000005', _count: { pushDevices: 1 } });
    noChat(6, { language: '', _count: { pushDevices: 1 } });
    subscriptions = [trialOver(2), trialOver(3), trialOver(4), trialOver(5), trialOver(6)];
    for (const id of [2, 3, 4, 5, 6]) await service.getSubscriptionWithUsage(id);
    assert(subscriptions.every(s => s.status === 'EXPIRED' && s.plan === 'FREE'), `trials: ${show(subscriptions.map(s => [s.userId, s.status]))}`);
    assert(trialNotices.join(',') === '1002' && whatsAppSent.length === 0, `Telegram notices: ${trialNotices.join(',') || '(nothing)'}, WhatsApp ${show(whatsAppSent)}`);
    assert(show(pushes.map(p => [p.user.id, p.input.kind, p.input.tag, p.input.lang])) === show([[3, 'plan-ended', 'plan-ended', 'he'], [6, 'plan-ended', 'plan-ended', 'en']]), `pushes ${show(pushes.map(p => p.input))}`);
    const [he, en] = pushes;
    assert(he.input.title === PUSH_WORDS.he.planEndedTitle && he.input.body === PUSH_WORDS.he.planEndedBody && String(he.input.url).endsWith('/he/subscription?user_id=3'), `Hebrew push ${show(he.input)}`);
    assert(en.input.title === PUSH_WORDS.en.planEndedTitle && en.input.body === PUSH_WORDS.en.planEndedBody && String(en.input.url).endsWith('/en/subscription?user_id=6'), `English push ${show(en.input)}`);
    assert(skips.join('|') === '[trial-expired notice] skipped user 4: no Telegram and no device with notifications on|[trial-expired notice] skipped user 5: no Telegram and no device with notifications on', `logged: ${skips.join('|') || '(nothing)'}`);
  });

  await check('a country Meta refuses (130497): the renewal reminder to a WhatsApp-only person is not sent and not marked sent (one line), and the next daily run after the mark sends it; a person on both apps gets Telegram alone, marked sent', async () => {
    reset();
    const end = at('2026-10-23T07:00:00Z'); // 3 days after Tuesday: the 3-day reminder
    noChat(5, { whatsappPhone: '+972500000005', messagingPlatform: 'whatsapp' });
    users[6] = { ...users[2], id: 6, telegramId: BigInt(1006), whatsappPhone: '+972500000006', messagingPlatform: 'all' };
    redisStore.set('tz:user:6', 'Asia/Jerusalem');
    subscriptions = [paid(5, end), paid(6, end)];
    redisStore.set(REDIS_KEYS.waCountryBlocked(5), '1');
    redisStore.set(REDIS_KEYS.waCountryBlocked(6), '1');
    await run(TUESDAY);
    assert(whatsAppSent.length === 0 && to(6).length === 1, `WhatsApp ${show(whatsAppSent)}, Telegram ${to(6).length}`);
    assert(!redisStore.has(REDIS_KEYS.subscriptionReminder('5', '2026-10-23', '3day')), 'the skipped one is marked sent');
    assert(redisStore.has(REDIS_KEYS.subscriptionReminder(BigInt(1006), '2026-10-23', '3day')), "the Telegram one isn't marked");
    assert(!activity.some(a => a.startsWith('5:')), `activity ${activity.join(',')}`);
    assert(countries.join('|') === [5, 6].map(id => `[wa-country] skipped 3day subscription reminder on WhatsApp for user ${id}: Meta refuses their country (130497)`).join('|'), `logged: ${countries.join('|') || '(nothing)'}`);
    redisStore.delete(REDIS_KEYS.waCountryBlocked(5));
    await run('2026-10-21T07:00:00Z');
    assert(whatsAppSent.join() === '+972500000005' && to(6).length === 1, `the next run: WhatsApp ${show(whatsAppSent)}, Telegram ${to(6).length}`);
    assert(redisStore.has(REDIS_KEYS.subscriptionReminder('5', '2026-10-23', '3day')), 'the sent one is not marked');
    // Whose message it is, so its delivery ends a pause of undelivered summaries (whatsapp-undelivered.ts)
    assert(show([...redisStore].filter(([k]) => k.startsWith('wa:sent:')).map(([, v]) => v)) === show(['5']), 'whose message it is was not written down');
  });

  await check('no chat, paused: a trial found over inside Shabbat sends no browser notification to an account whose switch is on (the pause line), and the trial ends', async () => {
    reset();
    clock = at(SATURDAY);
    noChat(7, { pauseOnShabbat: true, _count: { pushDevices: 1 } });
    subscriptions = [trialOver(7)];
    await service.getSubscriptionWithUsage(7);
    assert(subscriptions[0].status === 'EXPIRED' && pushes.length === 0, `trial ${show(subscriptions[0])}, pushes ${show(pushes)}`);
    assert(logs.join('|') === '[pause] skipped trial-expired notice for 7', `logged: ${logs.join('|') || '(nothing)'}`);
  });

  await check('no chat, early adopter: the trial ends and nothing is sent or logged as skipped', async () => {
    reset();
    clock = at(TUESDAY);
    noChat(8, { _count: { pushDevices: 1 } });
    earlyAdopters.add(8);
    subscriptions = [trialOver(8)];
    await service.getSubscriptionWithUsage(8);
    assert(subscriptions[0].status === 'EXPIRED' && pushes.length === 0 && skips.length === 0, `trial ${show(subscriptions[0])}, pushes ${show(pushes)}, skips ${skips.join('|')}`);
  });

  // ---- A suspended person (block-suspends spec §2.4) ----

  /** Persons 3 and 4 (Telegram 1003 and 1004), the switch off, as person 2; `extra` is person 3's own. */
  const another = (id: number, extra: Row = {}) => {
    users[id] = { ...users[2], id, telegramId: BigInt(1000 + id), ...extra };
    redisStore.set(`tz:user:${id}`, 'Asia/Jerusalem');
  };
  const SUSPENDED = { suspendedAt: new RealDate(at('2026-10-01T00:00:00Z')) };

  await check('suspended: no 3-day, last-day or expiry notice goes to a suspended person (one line each, by user id), the plan still ends and nothing is marked sent; the people beside them are told as before', async () => {
    reset();
    Object.assign(users[1], SUSPENDED);
    another(3, SUSPENDED);
    another(4);
    const soon = at(TUESDAY) + DAY / 2; // inside the 3-day window and the last-day one
    subscriptions = [paid(1, soon), paid(2, soon), paid(3, at(TUESDAY) - DAY / 12), paid(4, at(TUESDAY) - DAY / 12)];
    await run(TUESDAY);
    assert(to(1).length === 0 && to(3).length === 0, `a suspended person was told: ${show(sent.filter(s => s.chatId === '1001' || s.chatId === '1003'))}`);
    assert(to(2).length === 2 && to(4).length === 1, `the others: user 2 ${to(2).length} (3-day and last-day), user 4 ${to(4).length} (expiry)`);
    assert(subscriptions[2].status === 'EXPIRED' && subscriptions[2].plan === 'FREE' && subscriptions[3].status === 'EXPIRED', `plans: ${show(subscriptions.map(s => [s.userId, s.status, s.plan]))}`);
    assert([...redisStore.keys()].every(k => !k.includes('1001') && !k.includes('1003')), `marked sent: ${[...redisStore.keys()].join(',')}`);
    assert(!activity.some(a => a.startsWith('1:') || a.startsWith('3:')), `activity ${activity.join(',')}`);
    assert(skips.join('|') === '[3day subscription reminder] skipped user 1: suspended|[lastday subscription reminder] skipped user 1: suspended|[subscription expiry notice] skipped user 3: suspended', `logged: ${skips.join('|') || '(nothing)'}`);
    assert(logs.length === 0, `the pause was asked: ${logs.join('|')}`);
  });

  await check('suspended: the next run after the suspension is lifted sends the 3-day reminder, which was never marked sent', async () => {
    reset();
    Object.assign(users[1], SUSPENDED);
    subscriptions = [paid(1, at('2026-10-23T07:00:00Z'))]; // 3 days after Tuesday
    await run(TUESDAY);
    assert(to(1).length === 0, 'told while suspended');
    users[1].suspendedAt = null;
    await run('2026-10-21T07:00:00Z');
    assert(to(1).length === 1 && to(1)[0].text.includes('plan ends in'), `after: ${show(to(1))}`);
  });

  await check('suspended: a trial found over ends all the same, and a suspended person is told by neither Telegram nor a browser notification (one line each)', async () => {
    reset();
    clock = at(TUESDAY);
    Object.assign(users[1], SUSPENDED);
    noChat(3, { ...SUSPENDED, _count: { pushDevices: 2 } });
    noChat(4, { _count: { pushDevices: 1 } });
    subscriptions = [trialOver(1), trialOver(2), trialOver(3), trialOver(4)];
    for (const id of [1, 2, 3, 4]) await service.getSubscriptionWithUsage(id);
    assert(subscriptions.every(s => s.status === 'EXPIRED' && s.plan === 'FREE'), `trials: ${show(subscriptions.map(s => [s.userId, s.status]))}`);
    assert(trialNotices.join(',') === '1002', `Telegram notices: ${trialNotices.join(',') || '(nothing)'}`);
    assert(show(pushes.map(p => p.user.id)) === show([4]), `pushes to ${show(pushes.map(p => p.user.id))}`);
    assert(skips.join('|') === '[trial-expired notice] skipped user 1: suspended|[trial-expired notice] skipped user 3: suspended', `logged: ${skips.join('|') || '(nothing)'}`);
    assert(logs.length === 0, `the pause was asked: ${logs.join('|')}`);
  });

  // ---- The person's own zone (cleanup batch spec §12) ----

  const TOKEN = 'smoke-google-token';
  /** Person 1 with Google connected, the switch on, no saved place and no zone in Redis; their Google calendar is in New York. */
  const abroad = (extra: Row = {}) => {
    reset();
    Object.assign(users[1], { location: '', latitude: null, longitude: null, elevationM: null, googleRefreshToken: encrypt(TOKEN), ...extra });
    redisStore.delete('tz:user:1');
    googleZone = 'America/New_York';
  };
  // Saturday 16:00 in New York: Shabbat there, over in Israel since 15:39 UTC. Friday 12:00 in New York: Shabbat in Israel since 15:10 UTC only.
  const SHABBAT_THERE_ONLY = '2026-10-17T20:00:00Z';
  const SHABBAT_ISRAEL_ONLY = '2026-10-16T16:00:00Z';
  const noChatWithDevice = { telegramId: null, _count: { pushDevices: 1 } };
  /** Each notice: the person's extra fields, its run at an instant, what went out, and the reads of the person's row its own pass makes. */
  const notices: { name: string; kinds: string[]; extra?: Row; rowReads: number; run: (iso: string) => Promise<unknown>; out: () => number }[] = [
    { name: 'the renewal reminders', kinds: ['3day subscription reminder', 'lastday subscription reminder'], rowReads: 0, out: () => to(1).length,
      run: (iso) => { subscriptions = [paid(1, at(iso) + DAY / 2)]; return run(iso); } },
    { name: 'the expiry notice', kinds: ['subscription expiry notice'], rowReads: 0, out: () => to(1).length,
      run: (iso) => { subscriptions = [paid(1, at(iso) - DAY / 12)]; return run(iso); } },
    { name: 'the trial-ended notice in Telegram', kinds: ['trial-expired notice'], rowReads: 1, out: () => trialNotices.length,
      run: (iso) => { clock = at(iso); subscriptions = [trialOver(1)]; return service.getSubscriptionWithUsage(1); } },
    { name: 'the trial-ended notice in a browser', kinds: ['trial-expired notice'], extra: noChatWithDevice, rowReads: 1, out: () => pushes.length,
      run: (iso) => { clock = at(iso); subscriptions = [trialOver(1)]; return service.getSubscriptionWithUsage(1); } },
  ];

  for (const notice of notices) {
    await check(`own zone: ${notice.name} of a person with Google connected, no saved place and a cold zone cache is held by New York's Shabbat, not Israel's, both ways round; the zone comes from the token of the row the pass loaded`, async () => {
      abroad(notice.extra);
      await notice.run(SHABBAT_THERE_ONLY);
      assert(notice.out() === 0, `sent in New York's Shabbat (Israel's was over): ${show([sent, trialNotices, pushes])}`);
      assert(logs.join('|') === notice.kinds.map(kind => `[pause] skipped ${kind} for 1`).join('|'), `logged: ${logs.join('|') || '(nothing)'}`);
      assert(show(googleReads) === show([TOKEN]), `Google was asked with ${show(googleReads.map(t => (t === TOKEN ? 'the token' : 'something else')))}`);
      assert(redisStore.get('tz:user:1') === 'America/New_York', `the zone kept: ${show(redisStore.get('tz:user:1'))}`);
      assert(userReads === notice.rowReads, `${userReads} reads of the person's row, not ${notice.rowReads}`);
      abroad(notice.extra);
      await notice.run(SHABBAT_ISRAEL_ONLY);
      assert(notice.out() === notice.kinds.length && logs.length === 0, `held by Israel's Shabbat (Friday noon in New York): ${notice.out()} sent, ${logs.join('|')}`);
    });

    await check(`own zone: ${notice.name} asks Google nothing for a person whose switch is off, or who has a saved place (the place gives the zone)`, async () => {
      abroad({ ...notice.extra, pauseOnShabbat: false });
      await notice.run(SHABBAT_THERE_ONLY);
      assert(notice.out() === notice.kinds.length && googleReads.length === 0, `switch off: ${notice.out()} sent, Google asked ${googleReads.length} times`);
      abroad({ ...notice.extra, location: 'somewhere', ...JERUSALEM });
      placeZone = 'Asia/Jerusalem';
      await notice.run(SHABBAT_ISRAEL_ONLY);
      assert(notice.out() === 0 && googleReads.length === 0, `saved place: ${notice.out()} sent, Google asked ${googleReads.length} times`);
    });
  }

  console.log = realLog;
  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
