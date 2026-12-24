// Smoke test: what follows a finished write in the accounts and the app never reports that write as failed (spec
// docs/superpowers/specs/2026-12-24-late-step-failures-design.md, "Accounts and the app": 17 to 20, 33, 38 to 42).
// Each check lets the write commit, makes the step after it fail, and reads what the person was told and what is stored.
//
// Real: the services, the routes, and Settings' requests and screen. Faked at the boundaries (scripts/lib/signin-world.ts):
// Prisma (a throw inside a transaction undoes its writes) and Redis in memory, Telegram, WhatsApp, error capture and
// fetch. No network, no DB.
//
// Run with a fake env: npx tsx scripts/smoke-late-step-accounts.ts

import path from 'path';
import { act, createElement } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import {
  assert, baseUser, body, check, DB, fakePrisma, fakeRedis, identityRow, initDataFor, installSigninWorld, load, logs, mails,
  redisStore, report, request, resetWorld, ROOT, sent, sessionCookie, show, stubModule, world, type Row,
} from './lib/signin-world';
import { elements, fakeWindow, installWindow, mount } from './lib/fake-dom';
import { fakeTelegramApi } from './lib/fake-telegram';
import en from '../messages/en.json';

const TAL = 9;
const TAL_TG = 111111111;
const NOA = 7;
const NOA_TG = 222222222;
const DANA = 21;
const DANA_PHONE = '+972500000021';
const PAIR = 'pair-1';
const TZ = 'Asia/Jerusalem';
const days = (n: number) => new Date(Date.now() + n * 86_400_000);

/** Every report, with its severity (the world's own recorder drops it) */
const reports: { context: string; message: string; extra: Row; severity: string }[] = [];
const reported = (context: string) => reports.filter(r => r.context === context);
/** One warning under this context, naming the account by its user.id */
function assertWarned(context: string, userId: number = TAL): void {
  const found = reported(context);
  assert(found.length === 1 && found[0].severity === 'warning', `no single warning under ${context}: ${show(reports)}`);
  assert(found[0].extra.user_id === userId, `${context} names ${show(found[0].extra)}, not user ${userId}`);
}

// ---- Failing one step: a method of the fakes throws while `when` holds; restoreAll() puts them back ----

const undo: (() => void)[] = [];
function failing(target: Row, method: string, when: (...args: Row[]) => boolean, message = 'the database went away (smoke)'): void {
  const real = target[method];
  target[method] = (...args: Row[]) => (when(...args) ? Promise.reject(new Error(message)) : real(...args));
  undo.push(() => { target[method] = real; });
}
const restoreAll = () => { while (undo.length) undo.pop()!(); };

/** The bot's client, whose methods named in `refused` Telegram refuses */
const refused = new Set<string>();
const refuse = (method: string) => () => {
  if (refused.has(method)) throw new Error(`400: Bad Request: ${method} refused (smoke)`);
  return true;
};
const bot = fakeTelegramApi({ answerCallbackQuery: refuse('answerCallbackQuery'), editMessageText: refuse('editMessageText') });

const calendar = (id: string, ownerUserId: number, o: Row = {}): Row => ({
  id, ownerUserId, name: id, color: '#039BE5', labels: ['primary', 'yours'], rules: [], privacy: 'PRIVATE', isDeleted: false, personName: null,
  personEnglishName: null, personGender: null, createdAt: days(-20), updatedAt: days(-20), ...o,
});
const subscription = (userId: number, o: Row = {}): Row => ({
  id: `sub-${userId}`, userId, plan: 'PRO', status: 'ACTIVE', trialStartedAt: days(-40), trialEndsAt: days(-26), currentPeriodStart: days(-3),
  currentPeriodEnd: days(27), cancelAtPeriodEnd: false, compedBy: null, compedAt: null, compReason: null, telegramPaymentChargeId: 'charge',
  createdAt: days(-40), updatedAt: days(-3), ...o,
});
const event = (id: string, o: Row = {}): Row => ({
  id, calendarId: 'cal-t', creatorUserId: TAL, title: 'Dentist', description: null, location: null, startsAt: days(2), endsAt: new Date(days(2).getTime() + 3_600_000),
  allDay: false, timeZone: TZ, rrule: null, hebrewRule: null, hebrewAnchor: null, exdates: [], kind: 'EVENT', forUserId: null, forBoth: false, eachMarksDone: false,
  birthday: false, birthYear: null, zmanSpec: null, alertMode: 'DEFAULT', alertLeads: [], armedAt: null, isDeleted: false, createdAt: days(-5), updatedAt: days(-5), ...o,
});

function seed(): void {
  restoreAll();
  resetWorld();
  reports.length = 0;
  refused.clear();
  bot.calls.length = 0;
  DB.user = [
    baseUser({ id: TAL, name: 'Raziel', telegramId: BigInt(TAL_TG), isAdmin: true, pairingId: PAIR, remindersEnabled: true }),
    baseUser({ id: NOA, name: 'Noa', englishName: 'Noa', telegramId: BigInt(NOA_TG), pairingId: PAIR, remindersEnabled: true }),
    baseUser({ id: DANA, name: 'Dana', messagingPlatform: 'whatsapp', whatsappPhone: DANA_PHONE }),
  ];
  DB.pairing = [{ id: PAIR, status: 'ACTIVE', inviterUserId: TAL, inviteeUserId: NOA, acceptedAt: days(-10), unlinkedAt: null, unlinkedByUserId: null, createdAt: days(-10) }];
  DB.nativeCalendar = [calendar('cal-t', TAL, { privacy: 'SHARED_EDITOR' }), calendar('cal-n', NOA), calendar('cal-d', DANA)];
  DB.nativeEvent = [];
  DB.nativeEventInstance = [];
  DB.subscription = [subscription(TAL), subscription(NOA), subscription(DANA)];
}
const unpair = () => { DB.pairing = []; for (const u of DB.user) u.pairingId = null; };
const row = (id: number): Row => DB.user.find(u => u.id === id)!;
const activities = (): string[] => (DB.userActivity ?? []).map(a => a.action);
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0)); };

async function main() {
  await installSigninWorld();
  stubModule('src/lib/error-capture.ts', {
    captureError: (error: unknown, context: string, extra: Row = {}, severity = 'error') =>
      void reports.push({ context, message: error instanceof Error ? error.message : String(error), extra, severity }),
    captureWarning: (message: string, context: string, extra: Row = {}) => void reports.push({ context, message, extra, severity: 'warning' }),
  });
  // The world's stand-in for the bot module, with this smoke's client in it
  (globalThis as Row).__signinStubs[path.join(ROOT, 'src/services/telegram/bot.ts')].getBot = () => bot.api;
  const { getUserById } = await load('src/services/user-service.ts');
  const tal = { initData: initDataFor(TAL_TG) };

  // ---- 17: the Mini App's writes ----

  const { createItem, updateItem, deleteItem, clearCaches } = await load('src/services/calendar-write/write.ts');
  const createCmd = (o: Row = {}): Row => ({ kind: 'event', title: 'Dentist', location: '', description: '', repeat: 'none', allDay: false, start: '2027-01-10T10:00', end: '2027-01-10T11:00', forWho: 'me', ...o });
  const pairingReadFailsWhen = (done: () => boolean) => failing(fakePrisma.pairing, 'findUnique', done);

  await check('#17 a created event is a saved one when the partner cannot be read for the caches', async () => {
    seed();
    pairingReadFailsWhen(() => DB.nativeEvent.length > 0);
    const result = await createItem(await getUserById(TAL), createCmd(), TZ);
    await settle();
    assert(result.status === 'ok' && result.key, `answered ${show(result)}`);
    assert(DB.nativeEvent.length === 1, 'the event is not stored once');
    assertWarned('calendar-write-caches');
    assert(activities().includes('voice_event_created'), `no activity row: ${show(activities())}`);
  });

  await check('#17 a created event is a saved one when its calendar cannot be read again', async () => {
    seed();
    failing(fakePrisma.nativeCalendar, 'findUnique', () => DB.nativeEvent.length > 0);
    const result = await createItem(await getUserById(TAL), createCmd(), TZ);
    await settle();
    assert(result.status === 'ok', `answered ${show(result)}`);
    assertWarned('calendar-write-caches');
    assert(activities().includes('voice_event_created'), `no activity row: ${show(activities())}`);
  });

  await check('#17 the same for a created reminder', async () => {
    seed();
    failing(fakePrisma.nativeCalendar, 'findUnique', () => DB.nativeEvent.length > 0);
    const result = await createItem(await getUserById(TAL), createCmd({ kind: 'reminder' }), TZ);
    await settle();
    assert(result.status === 'ok', `answered ${show(result)}`);
    assert(DB.nativeEvent.length === 1 && DB.nativeEvent[0].kind === 'REMINDER', 'no reminder stored');
    assertWarned('calendar-write-caches');
    assert(activities().includes('native_reminder_created'), `no activity row: ${show(activities())}`);
  });

  await check('#17 an edited and moved event is saved when the calendar it went to cannot be read again', async () => {
    seed();
    DB.nativeCalendar.push(calendar('cal-t2', TAL, { labels: ['kids'] }));
    DB.nativeEvent = [event('ev-1')];
    failing(fakePrisma.nativeCalendar, 'findUnique', a => a.where.id === 'cal-t2' && DB.nativeEvent[0].calendarId === 'cal-t2');
    const result = await updateItem(await getUserById(TAL), { key: { source: 'famcal', seriesCuid: 'ev-1' }, scope: 'single', changes: { calendarId: 'native:cal-t2' } }, TZ);
    await settle();
    assert(DB.nativeEvent[0].calendarId === 'cal-t2', `the event was not moved: ${show(result)}`);
    assert(result.status === 'ok', `answered ${show(result)}`);
    assertWarned('calendar-write-caches');
    assert(activities().includes('calendar_item_edited'), `no activity row: ${show(activities())}`);
  });

  await check('#17 a deleted event is deleted when the partner cannot be read for the caches', async () => {
    seed();
    DB.nativeEvent = [event('ev-1')];
    pairingReadFailsWhen(() => DB.nativeEvent[0].isDeleted);
    const result = await deleteItem(await getUserById(TAL), { key: { source: 'famcal', seriesCuid: 'ev-1' }, scope: 'single' });
    await settle();
    assert(DB.nativeEvent[0].isDeleted, `not deleted: ${show(result)}`);
    assert(result.status === 'ok', `answered ${show(result)}`);
    assert(activities().includes('calendar_item_deleted'), `no activity row: ${show(activities())}`);
  });

  await check('#17 clearCaches never throws (a finished cross-source move calls it), and still clears the partner when it can', async () => {
    seed();
    const { writeRecurrenceCache, readRecurrenceCache } = await load('src/services/recurrence-cache.ts');
    const now = Date.now();
    const keep = () => { for (const id of [TAL, NOA]) writeRecurrenceCache(`${id}:c:s`, { value: [], at: now, ttlMs: 60_000 }); };
    const user = await getUserById(TAL);
    keep();
    await clearCaches(user, [DB.nativeCalendar[0]], [null]);
    assert(!readRecurrenceCache(`${TAL}:c:s`, now) && !readRecurrenceCache(`${NOA}:c:s`, now), 'the two caches were not cleared');
    keep();
    pairingReadFailsWhen(() => true);
    await clearCaches(user, [DB.nativeCalendar[0]], [null]);
    assert(!readRecurrenceCache(`${TAL}:c:s`, now), "the person's own cache was not cleared");
    assertWarned('calendar-write-caches');
  });

  // ---- 18: the link code ----

  const { redeemLinkCode } = await load('src/services/account-linking.ts');
  const { REDIS_KEYS } = await load('src/config/redis-keys.ts');
  const CODE = 'ABC234';
  const seedLink = () => {
    seed();
    unpair();
    redisStore.set(REDIS_KEYS.linkCode(CODE), JSON.stringify({ telegramId: TAL_TG }));
    redisStore.set(REDIS_KEYS.linkUser(TAL_TG), CODE);
  };
  const isLinkKey = (k: unknown) => String(k).includes(CODE) || String(k) === REDIS_KEYS.linkUser(TAL_TG);

  await check('#18 linked accounts are linked when Redis cannot forget the code', async () => {
    seedLink();
    failing(fakeRedis, 'del', (...ks) => ks.flat().some(isLinkKey), `ERR, command was: ["del","${REDIS_KEYS.linkCode(CODE)}","${REDIS_KEYS.linkUser(TAL_TG)}"]`);
    const result = await redeemLinkCode(CODE, '+972500000099');
    assert(row(TAL).whatsappPhone === '+972500000099', 'not linked');
    assert(result.success === true && Number(result.user?.telegramId) === TAL_TG, `answered ${show(result)}`);
    assertWarned('account-link-cleanup');
    assert(![...logs, ...reports.map(r => r.message)].some(l => l.includes(CODE) || l.includes(String(TAL_TG))), `a log or a report holds the code or the Telegram id: ${show(reports)}`);
  });

  await check('#18 merged accounts are joined when the account cannot be read again: success, Telegram told, Google said', async () => {
    seedLink();
    // Each has a Google of their own: Raziel's stays, and Dana's has to be connected again
    for (const id of [TAL, DANA]) row(id).googleRefreshToken = `token-${id}`;
    failing(fakePrisma.user, 'findUnique', a => a.where.id === TAL && !DB.user.some(u => u.id === DANA));
    const result = await redeemLinkCode(CODE, DANA_PHONE);
    assert(!DB.user.some(u => u.id === DANA) && row(TAL).whatsappPhone === DANA_PHONE, 'not merged');
    assert(result.success === true, `answered ${show(result)}`);
    assert(Number(result.user?.telegramId) === TAL_TG, `the answer names no Telegram account to tell: ${show(result)}`);
    assert(result.reconnectGoogle === true, 'nothing says that Google must be reconnected');
    assertWarned('account-link-reread');
  });

  await check('#18 [guard] a merge that failed is still unknown', async () => {
    seedLink();
    failing(fakePrisma.user, 'delete', () => true);
    const result = await redeemLinkCode(CODE, DANA_PHONE);
    assert(result.success === false && result.error === 'unknown', `answered ${show(result)}`);
    assert(DB.user.some(u => u.id === DANA), 'the merge was kept');
  });

  // ---- 19, 20: the invite ----

  const { handlePairAccept } = await load('src/services/telegram/pair-handler.ts');
  const TOKEN = 'a'.repeat(32);
  /** Raziel invites Dana (on WhatsApp), who accepts. */
  const seedInvite = () => {
    seed();
    unpair();
    DB.pairingInvite = [{ id: 'inv', token: TOKEN, inviterUserId: TAL, expiresAt: days(1), acceptedAt: null, revokedAt: null, acceptedByUserId: null, createdAt: new Date() }];
  };
  const paired = () => row(TAL).pairingId !== null && row(TAL).pairingId === row(DANA).pairingId;
  const namesFail = () => failing(fakePrisma.user, 'findUnique', a => paired() && a.select?.englishName === true);

  await check('#19 paired in chat, the names cannot be read: told they are paired, and the inviter is told', async () => {
    seedInvite();
    namesFail();
    await handlePairAccept(DANA_PHONE, DANA, TOKEN, 'en', 'whatsapp');
    await settle();
    assert(paired(), 'not paired');
    const toDana = sent.filter(m => m.chatId === DANA_PHONE).map(m => m.text);
    assert(toDana.length === 1 && toDana[0].includes('You are now paired!'), `the acceptor was told ${show(toDana)}`);
    assert(sent.some(m => m.chatId === String(TAL_TG) && m.text.includes('Your invite was accepted')), `the inviter was not told: ${show(sent)}`);
    assertWarned('pair-accept-names', DANA);
  });

  await check('#19 paired in chat, the reply does not go out: the inviter is told, and nothing says it failed', async () => {
    seedInvite();
    world.whatsappFails = true;
    await handlePairAccept(DANA_PHONE, DANA, TOKEN, 'en', 'whatsapp');
    await settle();
    assert(paired(), 'not paired');
    assert(sent.some(m => m.chatId === String(TAL_TG) && m.text.includes('Dana')), `the inviter was not told: ${show(sent)}`);
    assertWarned('pair-accept-reply', DANA);
    assert(reported('pair-accept-handler').length === 0, 'the accept was reported as failed');
  });

  await check('#19 [guard] an accept that failed still says so', async () => {
    seedInvite();
    await handlePairAccept(DANA_PHONE, DANA, 'b'.repeat(32), 'en', 'whatsapp');
    failing(fakePrisma.pairing, 'create', () => true);
    await handlePairAccept(DANA_PHONE, DANA, TOKEN, 'en', 'whatsapp');
    const texts = sent.map(m => m.text);
    assert(texts.length === 2 && texts[0].includes('invalid') && texts[1].includes('Could not accept'), `said ${show(texts)}`);
    assert(reported('pair-accept-handler').length === 1, 'the failed accept was not reported');
  });

  await check('#20 paired on the page, the inviter\'s name cannot be read: success with no name', async () => {
    seedInvite();
    namesFail();
    const { POST } = await load('app/api/pair/accept/route.ts');
    const res = await POST(request(`/api/pair/accept?user_id=${DANA}`, { cookie: await sessionCookie(DANA, 'wa'), body: { token: TOKEN } }));
    const answer = await body(res);
    assert(paired(), `not paired: ${show(answer)}`);
    assert(res.status === 200 && answer.success === true && answer.partner?.name === '' && answer.partner?.englishName === '', `answered ${res.status} ${show(answer)}`);
    assertWarned('pair-accept-name', DANA);
  });

  // ---- 33: "Is Noam your child?" ----

  const { handleKidNameCallback } = await load('src/services/kid-name-callbacks.ts');
  const KID_KEY = REDIS_KEYS.kidNamePending('k1');
  const seedKid = () => {
    seed();
    DB.nativeCalendar[0].labels = ['kids'];
    redisStore.set(KID_KEY, JSON.stringify({ name: 'Noam', calendarId: 'native:cal-t', userId: TAL }));
  };
  const tap = (action = 'kidname_yes') => handleKidNameCallback(TAL_TG, 10, 'q', action, 'k1');
  const cards = () => bot.calls.filter(c => c.method === 'editMessageText').map(c => String(c.params.text));

  await check('#33 a too-old tap still changes the card and throws nothing; a second delivery writes nothing more', async () => {
    seedKid();
    refused.add('answerCallbackQuery');
    await tap();
    assert(DB.nativeCalendar[0].personName === 'Noam', 'the name was not written');
    assert(cards().length === 1 && cards()[0].includes('Noam'), `the card says ${show(cards())}`);
    assertWarned('kid-name-toast');
    await tap();
    assert(DB.nativeCalendar[0].rules.length === 0, `the second delivery wrote ${show(DB.nativeCalendar[0].rules)}`);
    assert(cards()[1]?.includes('expired'), `the second delivery's card says ${show(cards())}`);
  });

  await check('#33 a card that cannot be changed throws nothing, and the question is used up', async () => {
    for (const action of ['kidname_yes', 'kidname_no']) {
      seedKid();
      refused.add('editMessageText');
      await tap(action);
      assert(DB.nativeCalendar[0].personName === (action === 'kidname_yes' ? 'Noam' : null), `${action}: wrote ${show(DB.nativeCalendar[0].personName)}`);
      assertWarned('kid-name-card');
      assert(!redisStore.has(KID_KEY), `${action}: the question is still open`);
    }
  });

  await check('#33 the question is taken before the write, so a tap at the same moment finds none', async () => {
    seedKid();
    let open: boolean | null = null;
    failing(fakePrisma.nativeCalendar, 'update', () => { open = redisStore.has(KID_KEY); return false; });
    await tap();
    assert(open === false, `the question was ${open === null ? 'never written' : 'still open'} at the write`);
  });

  await check('#33 a write that failed throws as before and leaves the question for the next delivery', async () => {
    seedKid();
    failing(fakePrisma.nativeCalendar, 'update', () => true);
    let threw = false;
    await tap().catch(() => { threw = true; });
    assert(threw && redisStore.has(KID_KEY), `threw: ${threw}, the question is kept: ${redisStore.has(KID_KEY)}`);
    restoreAll();
    await tap();
    assert(DB.nativeCalendar[0].personName === 'Noam' && cards().length === 1, 'the next delivery did not write it');
  });

  // ---- 38, 39: plans ----

  const { grantCompedSubscription, checkFeatureAccess } = await load('src/services/subscription-service.ts');
  const accessKey = () => REDIS_KEYS.featureAccess(NOA, 'reminders');

  await check('#38 a gift whose counters fail is not given at all, and the next press gives it whole', async () => {
    seed();
    DB.subscription[1] = subscription(NOA, { plan: 'FREE', status: 'EXPIRED', telegramPaymentChargeId: null });
    DB.usageCounter = [{ id: 1, userId: NOA, textSummariesUsed: 9, voiceSummariesUsed: 2, voiceEventsCreated: 0, remindersTriggered: 0, cycleStartDate: days(-9) }];
    redisStore.set(accessKey(), JSON.stringify({ allowed: false }));
    failing(fakePrisma.usageCounter, 'upsert', () => true);
    let threw = false;
    await grantCompedSubscription(NOA, TAL).catch(() => { threw = true; });
    const now = DB.subscription.find(x => x.userId === NOA)!;
    assert(threw && now.plan === 'FREE' && now.compedBy === null, `half given: threw ${threw}, ${show(now)}`);
    restoreAll();
    const again = await grantCompedSubscription(NOA, TAL);
    assert(again.ok === true && again.subscription.plan === 'PRO', `the next press answered ${show(again)}`);
    assert(DB.usageCounter[0].textSummariesUsed === 0, 'the counters were not reset');
    assert(!redisStore.has(accessKey()), 'the access cache was not dropped');
  });

  await check('#39 an ended trial does not fail the command that found it when the early-adopter check fails; the notice reports it', async () => {
    seed();
    DB.subscription[1] = subscription(NOA, { plan: 'PRO', status: 'TRIALING', trialEndsAt: days(-1), telegramPaymentChargeId: null });
    const sub = () => DB.subscription.find(x => x.userId === NOA)!;
    failing(fakePrisma.userFeatureOverride, 'findUnique', () => sub().status === 'EXPIRED');
    const access = await checkFeatureAccess(NOA, 'reminders');
    assert(sub().status === 'EXPIRED', 'the trial did not end');
    assert(access.allowed === false, `answered ${show(access)}`);
    assertWarned('subscription-trial-expired-notify', NOA);
  });

  // ---- 40: the sign-in ways ----

  const { offerJoin } = await load('src/services/web-signin/join.ts');
  const { SESSION_COOKIE_NAME } = await load('src/lib/session-auth.ts');
  const DANA_WAYS = () => [
    identityRow({ userId: DANA, kind: 'google', subject: 'g-dana', address: 'dana@gmail.com' }),
    identityRow({ userId: DANA, kind: 'email', subject: 'dana@example.com', address: 'dana@example.com' }),
  ];
  const seedWays = () => {
    seed();
    unpair();
    Object.assign(row(DANA), { whatsappPhone: null, messagingPlatform: 'telegram' });
    DB.signInIdentity = [];
  };
  /** Nothing about the account's ways can be read any more once `done` */
  const waysUnreadable = (done: () => boolean) => failing(fakePrisma.signInIdentity, 'findMany', a => done() && a.where.userId === TAL);
  const warnedList = () => {
    const found = reported('signin-methods-list');
    assert(found.length === 1 && found[0].severity === 'warning' && found[0].extra.user_id === TAL, `no single warning: ${show(reports)}`);
  };

  await check('#40 Add email: the way is added and the list cannot be read: ok, with no list, and where the notice went', async () => {
    seedWays();
    const add = await load('app/api/signin-methods/email/add/route.ts');
    const confirm = await load('app/api/signin-methods/email/confirm/route.ts');
    await add.POST(request(`/api/signin-methods/email/add?user_id=${TAL_TG}`, { ...tal, body: { email: 'raziel@example.com' } }));
    const code = /\b(\d{6})\b/.exec(show(mails[0]?.body))?.[1];
    assert(code, `no code was mailed: ${show(mails)}`);
    waysUnreadable(() => DB.signInIdentity.length > 0);
    const res = await confirm.POST(request(`/api/signin-methods/email/confirm?user_id=${TAL_TG}`, { ...tal, body: { code } }));
    const answer = await body(res);
    assert(DB.signInIdentity.length === 1, 'the way was not added');
    assert(res.status === 200 && answer.ok === true && answer.methods === null && answer.notice === 'telegram', `answered ${res.status} ${show(answer)}`);
    warnedList();
  });

  await check('#40 Join: joined, and the account and its list cannot be read: ok, and the notice names both ways all the same', async () => {
    const join = async (fail: boolean) => {
      seedWays();
      DB.signInIdentity = DANA_WAYS();
      const offer = await offerJoin(await getUserById(TAL), DANA, { kind: 'email', subject: 'dana@example.com', address: 'dana@example.com' });
      const gone = () => !DB.user.some(u => u.id === DANA);
      if (fail) {
        waysUnreadable(gone);
        failing(fakePrisma.user, 'findUnique', a => gone() && a.where.id === TAL);
      }
      const { POST } = await load('app/api/signin-methods/join/route.ts');
      const res = await POST(request(`/api/signin-methods/join?user_id=${TAL_TG}`, { ...tal, body: { token: offer.joinId } }));
      assert(gone(), 'not joined');
      return { status: res.status, answer: await body(res), notices: sent.map(m => m.text) };
    };
    const fine = await join(false);
    assert(fine.answer.ok === true && fine.answer.methods?.email && fine.notices.length === 1, `a plain join answered ${show(fine)}`);
    const failed = await join(true);
    assert(failed.status === 200 && failed.answer.ok === true && failed.answer.methods === null, `answered ${failed.status} ${show(failed.answer)}`);
    assert(show(failed.notices) === show(fine.notices), `the notice was ${show(failed.notices)}, not ${show(fine.notices)}`);
    warnedList();
  });

  await check('#40 Remove: removed, and the list cannot be read: ok, and this browser stays signed in', async () => {
    seedWays();
    DB.signInIdentity = [identityRow({ userId: TAL, kind: 'email', subject: 'raziel@example.com', address: 'raziel@example.com' })];
    const cookie = await sessionCookie(TAL, 'tg');
    waysUnreadable(() => DB.signInIdentity.length === 0);
    const { POST } = await load('app/api/signin-methods/remove/route.ts');
    const res = await POST(request(`/api/signin-methods/remove?user_id=${TAL}`, { cookie, body: { which: 'email' } }));
    const answer = await body(res);
    assert(DB.signInIdentity.length === 0 && row(TAL).sessionsValidAfter, 'not removed');
    assert(res.status === 200 && answer.ok === true && answer.methods === null, `answered ${res.status} ${show(answer)}`);
    assert(res.cookies.get(SESSION_COOKIE_NAME)?.value, 'no new session cookie');
    warnedList();
  });

  await check('#40 Turn on (the same shape): turned on, and the list cannot be read: ok, with no list', async () => {
    seedWays();
    row(TAL).googleRefreshToken = 'tal-token';
    world.accounts['tal-token'] = 'raziel@gmail.com';
    waysUnreadable(() => Boolean(row(TAL).googleAccountKey));
    const { POST } = await load('app/api/signin-methods/calendar-on/route.ts');
    const res = await POST(request(`/api/signin-methods/calendar-on?user_id=${TAL_TG}`, { ...tal, body: {} }));
    const answer = await body(res);
    assert(row(TAL).googleAccountKey, `not turned on: ${show(answer)}`);
    assert(res.status === 200 && answer.ok === true && answer.methods === null, `answered ${res.status} ${show(answer)}`);
    warnedList();
  });

  // ---- 41: one primary ----

  const primaries = () => DB.nativeCalendar.filter(c => c.ownerUserId === TAL && c.labels.includes('primary')).map(c => c.name);
  /** clearOtherPrimaries' own read of the choices fails */
  const clearFails = () => failing(fakePrisma.user, 'findUnique', a => a.select?.calendarAssignments === true && Object.keys(a.select).length === 1);

  await check('#41 a new primary calendar whose clearing failed is not made; pressed again there is one, and one primary', async () => {
    seed();
    const { POST } = await load('app/api/native-calendars/route.ts');
    const press = () => POST(request(`/api/native-calendars?user_id=${TAL_TG}`, { ...tal, body: { name: 'Work', color: '#039BE5', labels: ['primary', 'yours'] } }));
    clearFails();
    const failed = await press();
    assert(failed.status === 500, `answered ${failed.status}`);
    assert(!DB.nativeCalendar.some(c => c.name === 'Work') && show(primaries()) === show(['cal-t']), `left behind: ${show(primaries())}`);
    restoreAll();
    const made = await press();
    assert(made.status === 200, `the second press answered ${made.status}`);
    assert(DB.nativeCalendar.filter(c => c.name === 'Work').length === 1 && show(primaries()) === show(['Work']), `primaries: ${show(primaries())}`);
  });

  await check('#41 a calendar made primary in an edit, the clearing failed: nothing is saved, and saved again there is one primary', async () => {
    seed();
    DB.nativeCalendar.push(calendar('cal-t2', TAL, { labels: ['yours'] }));
    const { PATCH } = await load('app/api/native-calendars/[id]/route.ts');
    const press = (name: string) => PATCH(request(`/api/native-calendars/cal-t2?user_id=${TAL_TG}`, { ...tal, method: 'PATCH', body: { name, labels: ['primary', 'yours'] } }), { params: Promise.resolve({ id: 'cal-t2' }) });
    for (const name of ['cal-t2', 'Renamed']) {
      clearFails();
      assert((await press(name)).status === 500, `${name}: answered no failure`);
      assert(show(primaries()) === show(['cal-t']), `${name}: a failed save left the primaries ${show(primaries())}`);
      restoreAll();
    }
    assert((await press('Renamed')).status === 200, 'the second save failed');
    assert(show(primaries()) === show(['Renamed']), `primaries: ${show(primaries())}`);
  });

  await check('#41 a Google calendar made primary, the clearing failed: nothing is saved, and saved again there is one primary', async () => {
    seed();
    const choice = { calendarId: 'g-1', name: 'Work', color: '#039BE5', labels: ['primary', 'yours'] };
    row(TAL).googleRefreshToken = 'tal-token';
    const { POST } = await load('app/api/select-calendars/route.ts');
    const press = () => POST(request(`/api/select-calendars?user_id=${TAL_TG}`, { ...tal, body: { calendarAssignments: [choice] } }));
    clearFails();
    const failed = await press();
    assert(failed.status === 500 && !row(TAL).calendarAssignments, `a failed save (${failed.status}) left ${show(row(TAL).calendarAssignments)}`);
    restoreAll();
    const saved = await press();
    assert(saved.status === 200, `the second save answered ${saved.status} ${show(await body(saved))}`);
    assert(primaries().length === 0 && row(TAL).calendarAssignments?.length === 1, `two primaries: ${show(primaries())}`);
  });

  await check('#41 the first Google choices, with no primary, and the fresh FamCal main could not give its own up: nothing is saved, and saved again there is no FamCal primary', async () => {
    seed();
    unpair();
    row(TAL).googleRefreshToken = 'tal-token';
    const choice = { calendarId: 'g-1', name: 'Work', color: '#039BE5', labels: ['yours'] };
    const { POST } = await load('app/api/select-calendars/route.ts');
    const press = () => POST(request(`/api/select-calendars?user_id=${TAL_TG}`, { ...tal, body: { calendarAssignments: [choice] } }));
    failing(fakePrisma.nativeCalendar, 'update', a => a.where.id === 'cal-t');
    const failed = await press();
    assert(failed.status === 500 && !row(TAL).calendarAssignments, `a failed save (${failed.status}) left ${show(row(TAL).calendarAssignments)}`);
    assert(show(primaries()) === show(['cal-t']), `a failed save left the primaries ${show(primaries())}`);
    restoreAll();
    const saved = await press();
    assert(saved.status === 200 && row(TAL).calendarAssignments?.length === 1, `the second save answered ${saved.status} ${show(await body(saved))}`);
    assert(primaries().length === 0 && show(DB.nativeCalendar[0].labels) === show(['yours']), `the FamCal main kept ${show(DB.nativeCalendar[0].labels)}`);
  });

  // ---- 42: the admin's switch ----

  await check('#42 a switched platform is switched when Redis cannot clear the reminder keys', async () => {
    seed();
    failing(fakeRedis, 'del', () => true);
    const { POST } = await load('app/api/admin/switch-platform/route.ts');
    const res = await POST(request('/api/admin/switch-platform', { body: { ...tal, user_id: NOA, whatsapp_phone: '+972500000077' } }));
    const answer = await body(res);
    assert(row(NOA).messagingPlatform === 'whatsapp', 'not switched');
    assert(res.status === 200 && answer.success === true && answer.previousPlatform === 'telegram', `answered ${res.status} ${show(answer)}`);
    assertWarned('switch-platform-keys', NOA);
  });

  // ---- 40, the page's side ----

  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  const VIEW = { telegram: true, google: null, googleFromCalendar: null, providers: { telegram: true, google: true, email: true }, chat: true, lastWay: null, session: null };
  const NOTHING = { ok: true, methods: null };

  await check('#40 Settings reads an answer with no list as done', async () => {
    installWindow();
    const client = await load('app/[locale]/(app)/settings/signin-methods-client.ts');
    globalThis.fetch = (async () => json({ ...NOTHING, notice: 'telegram' })) as typeof fetch;
    const answers: Record<string, Row> = {
      confirm: await client.confirmEmail(TAL, '123456'), join: await client.joinAccount(TAL, 'x'), remove: await client.removeMethod(TAL, 'email'), turnOn: await client.turnOnCalendar(TAL),
    };
    for (const [name, answer] of Object.entries(answers)) assert(answer.kind === 'ok' && answer.methods === null, `${name}: ${show(answer)}`);
    assert(answers.confirm.notice === 'telegram', `confirm says the notice went to ${show(answers.confirm.notice)}`);
  });

  await check('#40 Settings says Removed and reads the list again when the answer has none', async () => {
    fakeWindow.location = { hash: '', origin: 'https://zehayom.app', assign: () => undefined };
    let removed = false;
    let reads = 0;
    globalThis.fetch = (async (_url: unknown, init: RequestInit = {}) => {
      if (init.method === 'POST') { removed = true; return json(NOTHING); }
      reads++;
      return json({ ...VIEW, email: removed ? null : { address: 'raziel@example.com' } });
    }) as typeof fetch;
    const words = en.settings.signIn;
    const { default: SignInMethods } = await load('app/[locale]/(app)/settings/SignInMethods.tsx');
    const m = mount(createElement(NextIntlClientProvider, { locale: 'en', messages: en, timeZone: TZ } as never, createElement(SignInMethods, { userId: TAL })));
    const wait = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0)); });
    const button = (starts: string) => elements(m.container).find(e => e.localName === 'button' && e.textContent.trim().startsWith(starts))!;
    try {
      await wait();
      m.click(button(words.email));
      m.click(button(words.remove));
      await wait();
      const text = m.container.textContent;
      assert(removed && reads === 2, `the list was read ${reads} times`);
      assert(text.includes(words.removed) && text.includes(words.emailAdd) && !text.includes('raziel@example.com'), `the page says ${text}`);
    } finally {
      m.unmount();
    }
  });

  report();
}

main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
