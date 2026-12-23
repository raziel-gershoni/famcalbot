// Smoke test for the sign-in ways in Settings (web sign-in spec 2026-11-02 §2.9, §2.10, §2.12, §2.13, §4; plan Task 6):
// GET /api/signin-methods, Add email (a code to the address; the way is made only when the code is right, and refused
// then when another account holds the address), Remove (every web session ends, this device gets a fresh cookie, any
// Google removal turns the calendar's Google account off), Add Google (a one-time link that only Continue uses up; then
// Google's callback attaches the account and signs that browser in), and the notice in the person's chat.
//
// The same address typed two ways (Add in Settings, Sign in on /signin) is one emailKey, through Task 5's real request
// and verify routes; a Kelvin-sign look-alike is refused in both (Review Focus RF3). A suspended or banned account gets
// no way and no notice from Add Google (R5); the same account adding the same Google account again gets no second
// notice (R10); Remove keeps a WhatsApp link's own expiry (R4).
//
// Web sign-up (spec 2026-11-03 §2.11, §2.12; plan Task 8, #44-#55): a way added to an account with no chat is
// emailed to the ways that were there before (its email way, else its Google way's address), never to the new one, from
// the notices' own budget (3 a day per account, then 10 a day in all); a dropped notice is a SECURITY line; the notice
// email's HTML escapes its text; Telegram connected has its own words; the account's only durable way can't be removed,
// with the row locked so two removals at once leave one.
//
// Real: the routes (Settings', and Task 5's sign-in request and verify), identities, notice, add-google, google-signin,
// Task 4's Google callback (oidc-route), the session cookie, verifyUserAuth, signInRefusal, the Origin guard,
// the flow cookie, the email address rules, the limits, the code and its email. Faked at the boundaries
// (scripts/lib/signin-world.ts): Prisma and Redis in memory, the rate limiter, error capture, Telegram and WhatsApp,
// the OIDC exchange, the calendar's Google account, and fetch (Resend answered and recorded, the rest blocked).
// No network, no DB.
//
// Run with the fake env of scripts/ci-smokes.sh:
//   bash /private/tmp/claude-501/-Users-razielgershoni-development-famcalbot/0d239296-a217-49f9-8833-757c9d9a2df6/scratchpad/6b/run-smoke.sh smoke-signin-methods

import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import {
  assert, baseUser, body, captured, check, DB, drainAfter, everyCapture, everyLog, everyMail, flowCookie, identityRow, initDataFor,
  installSigninWorld, load, lockWaits, logs, mails, prismaCalls, redisStore, report, request, resetWorld, ROOT, sent, sessionCookie, show, world, type Row,
} from './lib/signin-world';

const nodeRequire = createRequire(__filename);
const TAL = 9;
const TAL_TG = 111111111;
const NOA = 7;
const NOA_TG = 222222222;
const DANA = 42;
const DANA_PHONE = '+972500000042';
const RINA = 60; // made on zehayom.app with an email code: no chat, one email way
const OMER = 61; // made on zehayom.app with Google: no chat, one Google way

function seed(): void {
  resetWorld();
  DB.user = [
    baseUser({ id: TAL, name: 'Tal', telegramId: BigInt(TAL_TG) }),
    baseUser({ id: NOA, name: 'Noa', telegramId: BigInt(NOA_TG), language: 'ru' }),
    baseUser({ id: DANA, name: 'Dana', messagingPlatform: 'whatsapp', whatsappPhone: DANA_PHONE, language: 'he' }),
  ];
  DB.signInIdentity = [
    identityRow({ userId: NOA, kind: 'email', subject: 'noa@example.com', address: 'noa@example.com' }),
    identityRow({ userId: NOA, kind: 'google', subject: 'g-noa', address: 'noa@gmail.com' }),
  ];
}

/** sent.length, not narrowed by an earlier `sent.length === 0` check (tsc would read a later `=== 1` as impossible). */
const sentCount = (): number => sent.length;
const userRow = (id: number): Row => DB.user.find(u => u.id === id) as Row;
const identitiesOf = (id: number): Row[] => (DB.signInIdentity ?? []).filter(i => i.userId === id);
const location = (res: Row): string => res.headers.get('location') ?? '';
/** Where a redirect goes, path and query (an absolute landing carries its locale prefix, English included: src/lib/web-session.ts). */
const pathOf = (res: Row): string => {
  const url = new URL(location(res), 'https://zehayom.app');
  return `${url.pathname}${url.search}`;
};
function codeIn(mail: Row): string {
  const m = /\b(\d{6})\b/.exec(JSON.stringify(mail.body));
  assert(m, `no 6-digit code in the mail: ${show(mail.body)}`);
  return m[1];
}

async function main() {
  await installSigninWorld();
  const methodsRoute = await load('app/api/signin-methods/route.ts');
  const addRoute = await load('app/api/signin-methods/email/add/route.ts');
  const confirmRoute = await load('app/api/signin-methods/email/confirm/route.ts');
  const removeRoute = await load('app/api/signin-methods/remove/route.ts');
  const calendarOnRoute = await load('app/api/signin-methods/calendar-on/route.ts');
  const { googleAccountKey } = await load('src/services/web-signin/account-key.ts');
  const KEY_TAL: string = googleAccountKey('tal@gmail.com');
  const KEY_ID: string = KEY_TAL.split(':')[0];
  const addLinkRoute = await load('app/api/auth/google/add-link/route.ts');
  const addStartRoute = await load('app/api/auth/google/add-start/route.ts');
  const callbackRoute = await load('app/api/auth/google/callback/route.ts');
  const requestRoute = await load('app/api/auth/email/request/route.ts');
  const verifyRoute = await load('app/api/auth/email/verify/route.ts');
  const addGoogle = await load('src/services/web-signin/add-google.ts');
  const { SESSION_COOKIE_NAME, SESSION_TTL_SEC, createSessionToken, validateSessionToken } = await load('src/lib/session-auth.ts');
  const { SIGNIN_COOKIE_NAME } = await load('src/services/web-signin/flow.ts');
  const { emailKey, normalizeEmail } = await load('src/services/web-signin/email-address.ts');

  type Auth = { initData?: string; cookie?: string };
  const tal: Auth = { initData: initDataFor(TAL_TG) };
  const noa: Auth = { initData: initDataFor(NOA_TG) };
  const addTokens: string[] = [];

  const list = (userId: number, auth: Auth) => methodsRoute.GET(request(`/api/signin-methods?user_id=${userId}`, auth));
  const addEmail = (userId: number, email: unknown, auth: Auth, extra: Row = {}) =>
    addRoute.POST(request(`/api/signin-methods/email/add?user_id=${userId}`, { ...auth, body: { email }, ...extra }));
  const confirm = (userId: number, code: string, auth: Auth) =>
    confirmRoute.POST(request(`/api/signin-methods/email/confirm?user_id=${userId}`, { ...auth, body: { code } }));
  const remove = (userId: number, which: unknown, auth: Auth, extra: Row = {}) =>
    removeRoute.POST(request(`/api/signin-methods/remove?user_id=${userId}`, { ...auth, body: { which }, ...extra }));
  const addLink = (userId: number, auth: Auth, extra: Row = {}) =>
    addLinkRoute.POST(request(`/api/auth/google/add-link?user_id=${userId}`, { ...auth, body: {}, ...extra }));
  const addStart = (token: string, extra: Row = {}) => addStartRoute.POST(request('/api/auth/google/add-start', { body: { token }, ...extra }));
  const callback = (state: string, cookie?: string) =>
    callbackRoute.GET(request(`/api/auth/google/callback?code=c-1&state=${encodeURIComponent(state)}`, { cookie }));
  const tokenOf = (url: string) => {
    const token = new URL(url).searchParams.get('token') ?? '';
    addTokens.push(token);
    return token;
  };
  /** Add email up to the mail: the code that went to the address. */
  const startAdd = async (userId: number, email: string, auth: Auth): Promise<string> => {
    const res = await addEmail(userId, email, auth);
    assert(res.status === 200 && (await body(res)).ok === true, `add ${email}: ${res.status} ${show(await body(res))}`);
    return codeIn(mails[mails.length - 1]);
  };
  /** Settings' Add Google, then Continue on the page: Google's state and this browser's flow cookie. */
  const continueAddGoogle = async (userId: number, auth: Auth) => {
    const token = tokenOf((await body(await addLink(userId, auth))).url);
    const start = await addStart(token);
    assert(start.status === 200, `add-start ${start.status} ${show(await body(start))}`);
    const url = new URL((await body(start)).url);
    return { state: url.searchParams.get('state') ?? '', cookie: `${SIGNIN_COOKIE_NAME}=${start.cookies.get(SIGNIN_COOKIE_NAME)?.value}` };
  };
  /** The hashed address an account's Add email is waiting on (by the account's id, not its Telegram id). */
  const pendingKey = (userId: number): string => JSON.parse(String(redisStore.get(`signin:add-email:${userId}`))).emailKey;
  /** The address keys of the email flows in Redis: one per "Email me a code" on /signin. */
  const flowKeys = (): string[] =>
    [...redisStore.entries()].filter(([k]) => k.startsWith('signin:flow:')).map(([, v]) => JSON.parse(v).emailKey).filter(Boolean);
  /** A minute passes: "1 a minute per address" no longer holds back a second request for the same address. */
  const aMinutePasses = () => {
    for (const k of [...redisStore.keys()]) if (k.includes(':email-minute:')) redisStore.delete(k);
  };
  /** The person's 24-hour WhatsApp window is open (as the webhook stores it). */
  const openWindow = (userId: number): void => { redisStore.set(`wa:window:${userId}`, String(Date.now() + 23 * 60 * 60 * 1000)); };
  /** The notices sent by email (Resend's idempotency key names them), apart from the codes. */
  const noticesByMail = () => mails.filter(m => (m.idempotencyKey ?? '').startsWith('signin-notice-'));
  /** "Email me a code" on /signin with this text (Task 5's real route): its response, and the mail it sent after the answer (null when none). */
  const askForCode = async (email: string) => {
    const before = mails.length;
    const res = await requestRoute.POST(request('/api/auth/email/request', { body: { email, locale: 'en' } }));
    await drainAfter();
    return { res, mail: mails.length > before ? mails[mails.length - 1] : null };
  };

  // ---- The list ----

  await check('#1 GET lists the ways: Telegram on for a Telegram account, the Google and email ways with their addresses, the providers set up here; inside Telegram there is no session', async () => {
    seed();
    const res = await list(TAL_TG, tal);
    const b = await body(res);
    assert(res.status === 200, `status ${res.status} ${show(b)}`);
    assert(b.telegram === true && b.google === null && b.email === null && b.googleFromCalendar === null && b.session === null, `Tal ${show(b)}`);
    assert(show(b.providers) === show({ telegram: true, google: true, email: true }), `providers ${show(b.providers)}`);
    const n = await body(await list(NOA_TG, noa));
    assert(n.google?.address === 'noa@gmail.com' && n.email?.address === 'noa@example.com', `Noa ${show(n)}`);
  });

  await check('#2 GET names how this browser signed in: a Google session reads "google", a WhatsApp link "wa" (and a WhatsApp-only account has no Telegram)', async () => {
    seed();
    const g = await body(await list(TAL, { cookie: await sessionCookie(TAL, 'google') }));
    assert(g.session === 'google' && g.telegram === true, `google session ${show(g)}`);
    const wa = await body(await list(DANA, { cookie: await sessionCookie(DANA, 'wa') }));
    assert(wa.session === 'wa' && wa.telegram === false, `wa session ${show(wa)}`);
  });

  await check('#3 googleFromCalendar: "on" with a connected calendar, a current account key held by this account alone and the switch on; "off" with no key or a key of another key id (Turn on); null with the switch off, no connection, a Google way, or a key another account holds too', async () => {
    seed();
    const state = async () => (await body(await list(TAL_TG, tal))).googleFromCalendar;
    Object.assign(userRow(TAL), { googleRefreshToken: 'rt-tal', googleAccountKey: KEY_TAL });
    assert((await state()) === 'on', 'connected, keyed, switch on');
    userRow(TAL).googleCalendarSignIn = false;
    assert((await state()) === null, 'switch off');
    Object.assign(userRow(TAL), { googleCalendarSignIn: true, googleAccountKey: null });
    assert((await state()) === 'off', 'no key yet');
    userRow(TAL).googleAccountKey = `${KEY_ID === 'deadbeef' ? 'cafebabe' : 'deadbeef'}:${'0'.repeat(64)}`;
    assert((await state()) === 'off', 'a key of another key id');
    userRow(TAL).googleAccountKey = KEY_TAL;
    DB.user.push(baseUser({ id: 50, name: 'Family', telegramId: BigInt(555555555), googleRefreshToken: 'rt-family', googleAccountKey: KEY_TAL }));
    assert((await state()) === null, 'a key another account holds too (a shared Google account)');
    userRow(50).googleCalendarSignIn = false;
    assert((await state()) === 'on', 'the other holder turned its switch off');
    userRow(50).googleCalendarSignIn = true;
    userRow(50).googleRefreshToken = '';
    assert((await state()) === 'on', 'the other holder disconnected');
    userRow(TAL).googleRefreshToken = '';
    assert((await state()) === null, 'no connection');
    userRow(TAL).googleRefreshToken = 'rt-tal';
    DB.signInIdentity.push(identityRow({ userId: TAL, kind: 'google', subject: 'g-tal', address: 'tal@gmail.com' }));
    const withWay = await body(await list(TAL_TG, tal));
    assert(withWay.googleFromCalendar === null && withWay.google?.address === 'tal@gmail.com', `with a Google way ${show(withWay)}`);
    seed();
    Object.assign(userRow(TAL), { googleRefreshToken: 'rt-tal', googleAccountKey: KEY_TAL });
    prismaCalls.length = 0;
    await list(NOA_TG, noa);
    assert(!prismaCalls.includes('user.count'), 'an account with no calendar connection made the holders count');
  });

  await check('#4 [guard] GET needs the proved account: no credential is 401, and a session for Tal cannot read Noa', async () => {
    seed();
    assert((await list(TAL, {})).status === 401, 'no credential');
    assert((await list(NOA, { cookie: await sessionCookie(TAL, 'google') })).status === 401, "Tal's cookie for Noa");
  });

  // ---- Add email ----

  await check('#5 Add email mails a 6-digit code to the address as typed after trimming and lowercasing, and makes no way yet; Redis never holds the code itself', async () => {
    seed();
    const res = await addEmail(TAL_TG, '  Tal@Example.COM ', tal);
    assert(res.status === 200 && (await body(res)).ok === true, `status ${res.status} ${show(await body(res))}`);
    assert(mails.length === 1 && show(mails[0].to) === show(['tal@example.com']), `mails ${show(mails.map(m => m.to))}`);
    const code = codeIn(mails[0]);
    const stored = [...redisStore.entries()].map(([k, v]) => `${k}=${v}`).join('\n');
    assert(!new RegExp(`\\b${code}\\b`).test(stored), `Redis holds the code in plain:\n${stored}`);
    assert(identitiesOf(TAL).length === 0, 'a way was made before the code');
  });

  await check('#6 the right code makes the email way and answers the new list; a wrong one does not; the chat gets the notice with the address masked; the code is then used up', async () => {
    seed();
    const code = await startAdd(TAL_TG, 'tal@example.com', tal);
    const wrong = await confirm(TAL_TG, code === '000000' ? '111111' : '000000', tal);
    assert(wrong.status === 400 && (await body(wrong)).error === 'wrong', `wrong ${wrong.status} ${show(await body(wrong))}`);
    assert(identitiesOf(TAL).length === 0 && sent.length === 0, 'a wrong code made a way or a notice');
    const right = await confirm(TAL_TG, code, tal);
    const b = await body(right);
    assert(right.status === 200 && b.ok === true && b.methods?.email?.address === 'tal@example.com', `right ${right.status} ${show(b)}`);
    const [way] = identitiesOf(TAL);
    assert(way?.kind === 'email' && way.subject === 'tal@example.com' && way.address === 'tal@example.com', `way ${show(way)}`);
    assert(sentCount() === 1 && sent[0].platform === 'telegram' && sent[0].chatId === String(TAL_TG), `notices ${show(sent)}`);
    assert(sent[0].text.includes('t•••@example.com') && !sent[0].text.includes('tal@example.com'), `notice text ${sent[0].text}`);
    assert(sent[0].text.includes('Settings → Sign in on the web → Remove'), `the notice does not name the Settings path: ${sent[0].text}`);
    const again = await confirm(TAL_TG, code, tal);
    assert(again.status === 410 && (await body(again)).error === 'restart', `reused ${again.status} ${show(await body(again))}`);
  });

  await check('#7 an address another account signs in with is mailed like any other, and refused only after its code is right (taken): no way, no notice, the other account untouched', async () => {
    seed();
    const code = await startAdd(TAL_TG, 'noa@example.com', tal);
    const res = await confirm(TAL_TG, code, tal);
    assert(res.status === 409 && (await body(res)).error === 'taken', `status ${res.status} ${show(await body(res))}`);
    assert(identitiesOf(TAL).length === 0 && sent.length === 0, `made ${show(identitiesOf(TAL))} sent ${show(sent)}`);
    assert(identitiesOf(NOA).some(i => i.kind === 'email' && i.subject === 'noa@example.com'), "Noa's way changed");
  });

  await check('#8 an account that already has an email way gets has-one, and nothing is mailed', async () => {
    seed();
    const res = await addEmail(NOA_TG, 'noa2@example.com', noa);
    assert(res.status === 409 && (await body(res)).error === 'has-one' && mails.length === 0, `status ${res.status} ${show(await body(res))}, mails ${mails.length}`);
  });

  await check('#9 what is not an ASCII address is refused (invalid) with no mail: no @, empty, not a string, and a Kelvin sign (U+212A) in the local part', async () => {
    seed();
    for (const email of ['not-an-email', '', 42, 'taKl@example.com']) {
      const res = await addEmail(TAL_TG, email, tal);
      assert(res.status === 400 && (await body(res)).error === 'invalid', `${show(email)}: ${res.status} ${show(await body(res))}`);
    }
    assert(mails.length === 0, `mailed ${show(mails.map(m => m.to))}`);
  });

  await check('#10 [guard] a POST from another site or with no Origin is refused (403): no mail, no pending add, no removal, no link', async () => {
    seed();
    const evil = await addEmail(TAL_TG, 'tal@example.com', tal, { origin: 'https://evil.example' });
    const none = await addEmail(TAL_TG, 'tal@example.com', tal, { origin: null });
    assert(evil.status === 403 && none.status === 403, `add: ${evil.status}, ${none.status}`);
    assert(mails.length === 0 && ![...redisStore.keys()].some(k => k.startsWith('signin:add-email:')), 'an add went through');
    DB.signInIdentity.push(identityRow({ userId: TAL, kind: 'email', subject: 'tal@example.com', address: 'tal@example.com' }));
    const rm = await remove(TAL_TG, 'email', tal, { origin: 'https://evil.example' });
    assert(rm.status === 403 && identitiesOf(TAL).length === 1 && userRow(TAL).sessionsValidAfter === null, `remove ${rm.status}`);
    const link = await addLink(TAL_TG, tal, { origin: 'https://evil.example' });
    assert(link.status === 403 && ![...redisStore.keys()].some(k => k.startsWith('signin:add-google:')), `add-link ${link.status}`);
  });

  await check('#11 Add email mails at most 3 addresses a day for one account: the 4th is refused (limit) and not mailed', async () => {
    seed();
    for (const n of [1, 2, 3]) {
      const res = await addEmail(TAL_TG, `tal${n}@example.com`, tal);
      assert(res.status === 200, `address ${n}: ${res.status} ${show(await body(res))}`);
    }
    const fourth = await addEmail(TAL_TG, 'tal4@example.com', tal);
    assert(fourth.status === 429 && (await body(fourth)).error === 'limit' && mails.length === 3, `4th: ${fourth.status} ${show(await body(fourth))}, mails ${mails.length}`);
  });

  await check('#12 a WhatsApp-only account whose 24-hour window is open gets the notice on WhatsApp, in its own language (Hebrew), the address masked, and no notice email', async () => {
    seed();
    // An address from before, so an email sent beside the WhatsApp notice would show
    DB.signInIdentity.push(identityRow({ userId: DANA, kind: 'google', subject: 'g-dana', address: 'dana.before@gmail.com' }));
    openWindow(DANA);
    const dana: Auth = { cookie: await sessionCookie(DANA, 'wa') };
    const code = await startAdd(DANA, 'dana@example.com', dana);
    const res = await confirm(DANA, code, dana);
    assert(res.status === 200 && (await body(res)).notice === 'whatsapp', `confirm ${res.status} ${show(await body(res))}`);
    assert(sent.length === 1 && sent[0].platform === 'whatsapp' && sent[0].chatId === DANA_PHONE, `sent ${show(sent)}`);
    assert(sent[0].text.includes('d•••@example.com') && /[֐-׿]/.test(sent[0].text), `text ${sent[0].text}`);
    assert(sent[0].text.includes('הגדרות ← כניסה מהדפדפן ← הסרה'), `the Hebrew notice does not name the Settings path: ${sent[0].text}`);
    assert(!sent[0].options.whatsappTemplate && noticesByMail().length === 0, `template or email: ${show(sent[0].options)} ${show(noticesByMail().map(m => m.to))}`);
    // Whose message it is, so its delivery ends a pause of undelivered summaries (whatsapp-undelivered.ts)
    assert(show([...redisStore.entries()].filter(([k]) => k.startsWith('wa:sent:')).map(([, v]) => String(v))) === show([String(DANA)]), 'whose message it is was not written down');
  });

  await check('#12b a WhatsApp-only account whose window is closed, whose country Meta refuses (130497), or whose send WhatsApp refuses gets the notice by email, once, to the sign-in address it had before, never to the one just added and never as a template', async () => {
    for (const why of ['closed', 'country', 'refused']) {
      seed();
      DB.signInIdentity.push(identityRow({ userId: DANA, kind: 'google', subject: 'g-dana', address: 'dana.before@gmail.com' }));
      if (why !== 'closed') openWindow(DANA);
      if (why === 'country') redisStore.set(`wa:country-blocked:${DANA}`, '1');
      world.whatsappFails = why === 'refused';
      const dana: Auth = { cookie: await sessionCookie(DANA, 'wa') };
      const res = await confirm(DANA, await startAdd(DANA, 'dana@example.com', dana), dana);
      assert(res.status === 200 && identitiesOf(DANA).length === 2 && (await body(res)).notice === 'email', `${why}: confirm ${res.status} ${show(await body(res))}`);
      assert(sent.length === 0, `${why}: WhatsApp got ${show(sent)}`);
      const notices = noticesByMail();
      assert(notices.length === 1 && show(notices[0].to) === show(['dana.before@gmail.com']), `${why}: notices ${show(notices.map(m => m.to))}`);
      const text = String(notices[0].body.text);
      assert(text.includes('d•••@example.com') && /[֐-׿]/.test(text), `${why}: ${text}`);
      assert(!logs.some(l => l.includes('SECURITY')), `${why}: ${show(logs.filter(l => l.includes('SECURITY')))}`);
      if (why === 'refused') assert(logs.some(l => l.includes(`[signin-notice] user ${DANA}: WhatsApp refused`)) && captured.some(c => c.context === 'signin-notice'), `the refusal is not logged and captured: ${show(logs)} ${show(captured)}`);
    }
  });

  await check('#12c a WhatsApp-only account with no sign-in address from before and no open window is told nowhere: nothing is sent, to the address just added included, and one SECURITY line says so', async () => {
    seed();
    const dana: Auth = { cookie: await sessionCookie(DANA, 'wa') };
    const res = await confirm(DANA, await startAdd(DANA, 'dana@example.com', dana), dana);
    assert(res.status === 200 && identitiesOf(DANA).length === 1 && (await body(res)).notice === 'none', `confirm ${res.status} ${show(await body(res))}`);
    assert(sent.length === 0 && noticesByMail().length === 0, `sent ${show(sent)} mails ${show(noticesByMail().map(m => m.to))}`);
    const lines = logs.filter(l => l.includes('SECURITY'));
    assert(show(lines) === show([`[signin-notice] SECURITY: notice for user ${DANA} not sent (no address to send it to)`]), show(lines));
  });

  await check('#12d a WhatsApp-only account in a country Meta refuses (130497) with no sign-in address from before: with the window open WhatsApp is tried all the same, since nothing else can carry the notice; with the window closed nothing is', async () => {
    for (const open of [true, false]) {
      seed();
      if (open) openWindow(DANA);
      redisStore.set(`wa:country-blocked:${DANA}`, '1');
      const dana: Auth = { cookie: await sessionCookie(DANA, 'wa') };
      const res = await confirm(DANA, await startAdd(DANA, 'dana@example.com', dana), dana);
      assert(res.status === 200 && (await body(res)).notice === (open ? 'whatsapp' : 'none'), `open ${open}: confirm ${res.status} ${show(await body(res))}`);
      assert(sent.length === (open ? 1 : 0) && noticesByMail().length === 0, `open ${open}: sent ${show(sent)} mails ${show(noticesByMail().map(m => m.to))}`);
      assert(logs.some(l => l.includes('SECURITY')) !== open, `open ${open}: ${show(logs.filter(l => l.includes('signin-notice')))}`);
      assert(!logs.some(l => l.includes('skipped sign-in notice')), `a line says it was skipped: ${show(logs.filter(l => l.includes('wa-country')))}`);
    }
  });

  await check('#13 a notice that fails to send is logged and captured, and the way is still made and answered, with no notice claimed', async () => {
    seed();
    world.telegramFails = true;
    const code = await startAdd(TAL_TG, 'tal@example.com', tal);
    const res = await confirm(TAL_TG, code, tal);
    assert(res.status === 200 && (await body(res)).ok === true && (await body(res)).notice === 'none', `confirm ${res.status} ${show(await body(res))}`);
    assert(identitiesOf(TAL).length === 1, 'no way');
    assert(logs.some(l => l.startsWith('[signin-notice] SECURITY: notice for user 9 not sent')), `logs ${show(logs)}`);
    assert(captured.some(c => c.context === 'signin-notice' && c.extra.user_id === TAL), `captured ${show(captured)}`);
  });

  // ---- Remove ----

  await check('#14 removing a way signs out every web session: the old cookie is refused after, this device gets a fresh one (same method, signed in now) that works', async () => {
    seed();
    DB.signInIdentity.push(identityRow({ userId: TAL, kind: 'email', subject: 'tal@example.com', address: 'tal@example.com' }));
    const old = await sessionCookie(TAL, 'google', Date.now() - 60_000);
    const res = await remove(TAL, 'email', { cookie: old });
    const b = await body(res);
    assert(res.status === 200 && b.ok === true && b.methods?.email === null, `remove ${res.status} ${show(b)}`);
    assert(identitiesOf(TAL).length === 0, `ways ${show(identitiesOf(TAL))}`);
    const validAfter = userRow(TAL).sessionsValidAfter;
    assert(validAfter instanceof Date, `sessionsValidAfter ${show(validAfter)}`);
    const fresh = res.cookies.get(SESSION_COOKIE_NAME)?.value;
    assert(fresh, 'no fresh cookie');
    const session = validateSessionToken(fresh);
    assert(session?.userId === TAL && session.method === 'google' && session.signedInAt >= validAfter.getTime(), `fresh ${show(session)} after ${validAfter.toISOString()}`);
    const withOld = await list(TAL, { cookie: old });
    assert(withOld.status >= 400, `the old cookie still works: ${withOld.status}`);
    const withFresh = await list(TAL, { cookie: `${SESSION_COOKIE_NAME}=${fresh}` });
    assert(withFresh.status === 200, `the fresh cookie: ${withFresh.status} ${show(await body(withFresh))}`);
    assert(userRow(TAL).googleCalendarSignIn === true, 'an email removal turned the calendar Google account off');
  });

  await check('#15 removing Google turns the calendar Google account off too, and so does removing the calendar row before its first use; inside Telegram no cookie is set', async () => {
    seed();
    DB.signInIdentity.push(identityRow({ userId: TAL, kind: 'google', subject: 'g-tal', address: 'tal@gmail.com' }));
    const res = await remove(TAL_TG, 'google', tal);
    assert(res.status === 200 && (await body(res)).methods?.google === null, `remove google ${res.status} ${show(await body(res))}`);
    assert(identitiesOf(TAL).length === 0 && userRow(TAL).googleCalendarSignIn === false && userRow(TAL).sessionsValidAfter instanceof Date, `row ${show(userRow(TAL))}`);
    assert(!res.cookies.get(SESSION_COOKIE_NAME)?.value, 'a Telegram request got a session cookie');
    seed();
    Object.assign(userRow(TAL), { googleRefreshToken: 'rt-tal', googleAccountKey: KEY_TAL });
    const cal = await remove(TAL_TG, 'calendar-google', tal);
    const cb = await body(cal);
    assert(cal.status === 200 && cb.methods?.googleFromCalendar === null && userRow(TAL).googleCalendarSignIn === false, `calendar-google ${cal.status} ${show(cb)}`);
    assert(identitiesOf(NOA).length === 2, "another account's ways were touched");
  });

  await check('#16 [guard] Telegram and WhatsApp cannot be removed here: any other "which" is 400 and changes nothing; the log says only that an unknown way was refused, never the text sent', async () => {
    seed();
    for (const which of ['telegram', 'whatsapp', '', undefined, 'secret-way-xyz']) {
      const res = await remove(TAL_TG, which, tal);
      assert(res.status === 400 && (await body(res)).error === 'invalid', `${show(which)}: ${res.status} ${show(await body(res))}`);
    }
    assert(userRow(TAL).sessionsValidAfter === null && userRow(TAL).googleCalendarSignIn === true, `row ${show(userRow(TAL))}`);
    assert(logs.some(l => l.includes('refused a removal of an unknown way')) && !logs.some(l => l.includes('secret-way-xyz')), `logs ${show(logs)}`);
  });

  // ---- Add Google ----

  await check('#17 Add Google answers a one-time zehayom.app link in the person\'s language (?token=; English unprefixed, Hebrew under /he); Redis keeps only its hash; has-one for an account with a Google way, unavailable without the sign-in client', async () => {
    seed();
    const res = await addLink(TAL_TG, tal);
    const b = await body(res);
    assert(res.status === 200 && typeof b.url === 'string' && b.url.startsWith('https://zehayom.app/signin/add-google?token='), `link ${res.status} ${show(b)}`);
    const he = await body(await addLink(DANA, { cookie: await sessionCookie(DANA, 'wa') }));
    assert(typeof he.url === 'string' && he.url.startsWith('https://zehayom.app/he/signin/add-google?token='), `Hebrew link ${show(he)}`);
    tokenOf(he.url);
    const token = tokenOf(b.url);
    assert(/^[A-Za-z0-9_-]{32}$/.test(token), `token ${token}`);
    const stored = [...redisStore.entries()].map(([k, v]) => `${k}=${v}`).join('\n');
    assert(!stored.includes(token) && [...redisStore.keys()].some(k => k.startsWith('signin:add-google:')), `Redis:\n${stored}`);
    const n = await addLink(NOA_TG, noa);
    assert(n.status === 409 && (await body(n)).error === 'has-one', `Noa ${n.status} ${show(await body(n))}`);
    world.oidc.google = false;
    const off = await addLink(TAL_TG, tal);
    assert(off.status === 409 && (await body(off)).error === 'unavailable', `off ${off.status} ${show(await body(off))}`);
  });

  await check('#18 only Continue uses the link up: looking at it (the page) twice keeps it; add-start answers Google\'s URL with the flow cookie; a second Continue is expired', async () => {
    seed();
    const token = tokenOf((await body(await addLink(TAL_TG, tal))).url);
    assert(show(await addGoogle.peekAddGoogleToken(token)) === show({ userId: TAL }), 'first look');
    assert(show(await addGoogle.peekAddGoogleToken(token)) === show({ userId: TAL }), 'second look');
    const start = await addStart(token);
    const sb = await body(start);
    assert(start.status === 200 && new URL(sb.url).host === 'accounts.google.com', `add-start ${start.status} ${show(sb)}`);
    assert(start.cookies.get(SIGNIN_COOKIE_NAME)?.value, 'no flow cookie');
    const again = await addStart(token);
    assert(again.status === 410 && (await body(again)).error === 'expired', `again ${again.status} ${show(await body(again))}`);
    assert(await addGoogle.peekAddGoogleToken(token) === null && await addGoogle.peekAddGoogleToken('not-a-token') === null, 'a used link still reads');
  });

  await check('#19 [guard] a Continue from another site is refused and leaves the link usable', async () => {
    seed();
    const token = tokenOf((await body(await addLink(TAL_TG, tal))).url);
    const evil = await addStart(token, { origin: 'https://evil.example' });
    assert(evil.status === 403, `evil ${evil.status}`);
    assert((await addStart(token)).status === 200, 'the link was used up by the refused request');
  });

  await check('#20 Google\'s answer to Add Google attaches the account (sub, the verified address, used now), sends the masked notice, signs this browser in as that account, and clears the flow cookie', async () => {
    seed();
    const { state, cookie } = await continueAddGoogle(TAL_TG, tal);
    world.claims = { sub: 'g-tal', email: 'tal@gmail.com', emailVerified: true };
    const res = await callback(state, cookie);
    assert(pathOf(res) === '/en/dashboard?user_id=9', `location ${location(res)}; captured ${show(captured)}`);
    const session = validateSessionToken(res.cookies.get(SESSION_COOKIE_NAME)?.value ?? '');
    assert(session?.userId === TAL && session.method === 'google', `session ${show(session)}`);
    const [way] = identitiesOf(TAL);
    assert(way?.kind === 'google' && way.subject === 'g-tal' && way.address === 'tal@gmail.com' && way.lastUsedAt instanceof Date, `way ${show(way)}`);
    assert(sent.length === 1 && sent[0].chatId === String(TAL_TG) && sent[0].text.includes('t•••@gmail.com') && !sent[0].text.includes('tal@gmail.com'), `sent ${show(sent)}`);
    assert(!res.cookies.get(SIGNIN_COOKIE_NAME)?.value, `flow cookie ${show(res.cookies.get(SIGNIN_COOKIE_NAME))}`);
  });

  await check('#21 a Google account another FamCal account signs in with is refused (status=taken): nothing attached, no notice, no session', async () => {
    seed();
    const { state, cookie } = await continueAddGoogle(TAL_TG, tal);
    world.claims = { sub: 'g-noa', email: 'noa@gmail.com', emailVerified: true };
    const res = await callback(state, cookie);
    assert(location(res).includes('status=taken'), `location ${location(res)}`);
    assert(identitiesOf(TAL).length === 0 && sent.length === 0 && !res.cookies.get(SESSION_COOKIE_NAME)?.value, `ways ${show(identitiesOf(TAL))} sent ${show(sent)}`);
  });

  await check('#22 an address Google has not verified is refused (status=failed), nothing attached', async () => {
    seed();
    const { state, cookie } = await continueAddGoogle(TAL_TG, tal);
    world.claims = { sub: 'g-tal', email: 'tal@gmail.com', emailVerified: false };
    const res = await callback(state, cookie);
    assert(location(res).includes('status=failed') && identitiesOf(TAL).length === 0 && sent.length === 0, `location ${location(res)}`);
  });

  await check('#23 [guard] a callback without this browser\'s flow says start again (restart); a state that is not the flow\'s says restart too (Task 4\'s handleOidcCallback), and the flow is then used up', async () => {
    seed();
    world.claims = { sub: 'g-tal', email: 'tal@gmail.com', emailVerified: true };
    assert(location(await callback('anything')).includes('status=restart'), 'no flow cookie');
    const { state, cookie } = await continueAddGoogle(TAL_TG, tal);
    assert(location(await callback(`${state}x`, cookie)).includes('status=restart'), 'a wrong state');
    assert(location(await callback(state, cookie)).includes('status=restart'), 'the flow worked twice');
    assert(identitiesOf(TAL).length === 0, `ways ${show(identitiesOf(TAL))}`);
  });

  await check('#24 a later "Continue with Google" with the added account signs in and moves its last-used date, with no notice; a Google account nobody added signs nobody in and starts the sign-up (web sign-up spec §3.3), no account yet', async () => {
    seed();
    DB.signInIdentity.push(identityRow({ userId: TAL, kind: 'google', subject: 'g-tal', address: 'tal@gmail.com' }));
    world.claims = { sub: 'g-tal', email: 'tal@gmail.com', emailVerified: true };
    const res = await callback('st-1', await flowCookie({ kind: 'google', state: 'st-1', nonce: 'n-1', codeVerifier: 'v'.repeat(43), locale: 'en' }));
    assert(pathOf(res) === '/en/dashboard?user_id=9', `location ${location(res)}; captured ${show(captured)}`);
    assert(identitiesOf(TAL)[0].lastUsedAt instanceof Date && sent.length === 0, `way ${show(identitiesOf(TAL))} sent ${show(sent)}`);
    world.claims = { sub: 'g-nobody', email: 'nobody@gmail.com', emailVerified: true };
    const none = await callback('st-2', await flowCookie({ kind: 'google', state: 'st-2', nonce: 'n-2', codeVerifier: 'w'.repeat(43), locale: 'en' }));
    assert(pathOf(none) === '/en/signup' && DB.user.length === 3, `location ${location(none)}`);
  });

  // ---- Remove keeps a WhatsApp link's expiry (ruling R4) ----

  await check('#25 [R4] a WhatsApp link session that removes a way gets a fresh cookie that keeps the link\'s own expiry and only the seconds left (never renewed); a web session\'s fresh cookie gets a full new life', async () => {
    seed();
    DB.signInIdentity.push(identityRow({ userId: DANA, kind: 'email', subject: 'dana@example.com', address: 'dana@example.com' }));
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const old = `${SESSION_COOKIE_NAME}=${createSessionToken(DANA, 'wa', Date.now() - 60_000, { exp })}`;
    const res = await remove(DANA, 'email', { cookie: old });
    assert(res.status === 200 && (await body(res)).ok === true, `remove ${res.status} ${show(await body(res))}`);
    const cookie = res.cookies.get(SESSION_COOKIE_NAME);
    const session = validateSessionToken(cookie?.value ?? '');
    assert(session?.method === 'wa' && session.exp === exp, `exp ${session?.exp}, wanted ${exp}`);
    assert(typeof cookie?.maxAge === 'number' && cookie.maxAge > 3500 && cookie.maxAge <= 3600, `maxAge ${cookie?.maxAge}`);
    const again = await list(DANA, { cookie: `${SESSION_COOKIE_NAME}=${cookie?.value}` });
    assert(again.status === 200, `the cookie it got is refused: ${again.status}`);
    seed();
    DB.signInIdentity.push(identityRow({ userId: TAL, kind: 'email', subject: 'tal@example.com', address: 'tal@example.com' }));
    const web = await remove(TAL, 'email', { cookie: await sessionCookie(TAL, 'google') });
    const fresh = validateSessionToken(web.cookies.get(SESSION_COOKIE_NAME)?.value ?? '');
    assert(fresh?.method === 'google' && fresh.exp - fresh.iat === SESSION_TTL_SEC.web, `web session ${show(fresh)}`);
  });

  // ---- addIdentity's answers (ruling R10) and a refused account (ruling R5) ----

  await check('#26 [R10] Add Google with the Google account this same account already holds signs it in with no second notice and adds no row (kept)', async () => {
    seed();
    DB.signInIdentity.push(identityRow({ userId: TAL, kind: 'google', subject: 'g-tal', address: 'tal@gmail.com' }));
    world.claims = { sub: 'g-tal', email: 'tal@gmail.com', emailVerified: true };
    const cookie = await flowCookie({ kind: 'add-google', state: 'st-k', nonce: 'n-k', codeVerifier: 'k'.repeat(43), locale: 'en', userId: TAL });
    const res = await callback('st-k', cookie);
    assert(pathOf(res) === '/en/dashboard?user_id=9', `location ${location(res)}; captured ${show(captured)}`);
    assert(sent.length === 0 && identitiesOf(TAL).length === 1, `sent ${show(sent)} ways ${show(identitiesOf(TAL))}`);
    assert(validateSessionToken(res.cookies.get(SESSION_COOKIE_NAME)?.value ?? '')?.userId === TAL, 'no session');
  });

  await check('#27 an account that got a Google way between the link and the callback is refused there (status=has-one): the second Google account is not attached, no notice, no session', async () => {
    seed();
    const { state, cookie } = await continueAddGoogle(TAL_TG, tal);
    DB.signInIdentity.push(identityRow({ userId: TAL, kind: 'google', subject: 'g-old', address: 'old@gmail.com' }));
    world.claims = { sub: 'g-new', email: 'tal@gmail.com', emailVerified: true };
    const res = await callback(state, cookie);
    assert(location(res).includes('status=has-one'), `location ${location(res)}`);
    assert(identitiesOf(TAL).length === 1 && sent.length === 0 && !res.cookies.get(SESSION_COOKIE_NAME)?.value, `ways ${show(identitiesOf(TAL))} sent ${show(sent)}`);
  });

  await check('#28 [R5] a banned account (its Telegram id is on the block list) or a suspended one gets no Google way and no notice from Add Google: the callback lands on its page (status=blocked / suspended), with no session', async () => {
    for (const refusal of ['blocked', 'suspended']) {
      seed();
      const { state, cookie } = await continueAddGoogle(TAL_TG, tal);
      if (refusal === 'blocked') DB.blockedIdentifier = [{ id: 1, telegramId: BigInt(TAL_TG), whatsappPhone: null, createdAt: new Date() }];
      else userRow(TAL).suspendedAt = new Date();
      world.claims = { sub: 'g-tal', email: 'tal@gmail.com', emailVerified: true };
      const res = await callback(state, cookie);
      assert(location(res).includes(`status=${refusal}`), `${refusal}: location ${location(res)}`);
      assert(identitiesOf(TAL).length === 0 && sent.length === 0 && !res.cookies.get(SESSION_COOKIE_NAME)?.value, `${refusal}: ways ${show(identitiesOf(TAL))} sent ${show(sent)}`);
    }
  });

  // ---- The same address typed two ways (Review Focus RF3), through Task 5's real request and verify routes ----

  await check('#29 [RF3] Add typed "  Dana@Example.COM " and Sign in typed "dana@example.com" are one emailKey: the sign-in code goes to the stored address, and the right code signs that account in (in its own language)', async () => {
    seed();
    const dana: Auth = { cookie: await sessionCookie(DANA, 'wa') };
    const code = await startAdd(DANA, '  Dana@Example.COM ', dana);
    const added = pendingKey(DANA);
    assert(added === emailKey('dana@example.com'), 'the pending Add email is under another key than the normalised address');
    assert((await confirm(DANA, code, dana)).status === 200, 'Add email did not finish');
    assert(identitiesOf(DANA)[0]?.subject === 'dana@example.com', `way ${show(identitiesOf(DANA))}`);
    aMinutePasses();
    const asked = await askForCode('dana@example.com');
    assert(asked.res.status === 200 && (await body(asked.res)).ok === true, `request ${asked.res.status}`);
    assert(asked.mail && show(asked.mail.to) === show(['dana@example.com']), `mailed ${show(asked.mail?.to)}`);
    assert(show(flowKeys()) === show([added]), `flow keys ${show(flowKeys())}, Add email's ${added}`);
    const verify = await verifyRoute.POST(request('/api/auth/email/verify', {
      body: { code: codeIn(asked.mail) },
      cookie: `${SIGNIN_COOKIE_NAME}=${asked.res.cookies.get(SIGNIN_COOKIE_NAME)?.value}`,
    }));
    const vb = await body(verify);
    assert(verify.status === 200 && vb.ok === true && String(vb.redirect).includes('/he/dashboard?user_id=42'), `verify ${verify.status} ${show(vb)}`);
    const session = validateSessionToken(verify.cookies.get(SESSION_COOKIE_NAME)?.value ?? '');
    assert(session?.userId === DANA && session.method === 'email', `session ${show(session)}`);
  });

  await check('#30 [RF3] the reverse: Add typed "tal@example.com" and Sign in typed "  TAL@Example.com " are one emailKey, and the code goes to the stored address', async () => {
    seed();
    const code = await startAdd(TAL_TG, 'tal@example.com', tal);
    const added = pendingKey(TAL);
    assert((await confirm(TAL_TG, code, tal)).status === 200, 'Add email did not finish');
    assert(added === emailKey(normalizeEmail('  TAL@Example.com ')), 'the two spellings have two keys');
    aMinutePasses();
    const asked = await askForCode('  TAL@Example.com ');
    assert(asked.mail && show(asked.mail.to) === show(['tal@example.com']), `mailed ${show(asked.mail?.to)}`);
    assert(show(flowKeys()) === show([added]), `flow keys ${show(flowKeys())}, Add email's ${added}`);
  });

  await check('#31 [RF3] a Kelvin-sign look-alike (ta + U+212A + l@example.com) is refused in both: Add answers invalid with no mail, and Sign in mails nothing to the ASCII address it lowercases to (takl@example.com) while the real address still gets its code', async () => {
    seed();
    DB.user.push(baseUser({ id: 50, name: 'Kay', telegramId: BigInt(555555555) }));
    DB.signInIdentity.push(identityRow({ userId: 50, kind: 'email', subject: 'takl@example.com', address: 'takl@example.com' }));
    const kelvin = 'taKl@example.com';
    const add = await addEmail(TAL_TG, kelvin, tal);
    assert(add.status === 400 && (await body(add)).error === 'invalid' && mails.length === 0, `add ${add.status} ${show(await body(add))}, mails ${mails.length}`);
    const asked = await askForCode(kelvin);
    assert(asked.res.status === 200 && (await body(asked.res)).ok === true && asked.mail === null && mails.length === 0, `sign in ${asked.res.status}, mails ${show(mails.map(m => m.to))}`);
    assert(!flowKeys().includes(emailKey('takl@example.com')), "the Kelvin address got the ASCII look-alike's key");
    const control = await askForCode('takl@example.com');
    assert(control.mail && show(control.mail.to) === show(['takl@example.com']), `the real address: ${show(control.mail?.to)}`);
  });

  // ---- Words and logs ----

  await check('#32 the notice names Settings\' path in the words of the Settings screen, in all three catalogues: "Sign in on the web" / "Remove", "כניסה מהדפדפן" / "הסרה", «Вход через браузер» / «Убрать»', async () => {
    const read = (lang: string): Row => JSON.parse(fs.readFileSync(path.join(ROOT, 'messages', `${lang}.json`), 'utf8')).signinNotice;
    const want: Record<string, string[]> = {
      en: ['Settings → Sign in on the web → Remove'],
      he: ['הגדרות ← כניסה מהדפדפן ← הסרה'],
      ru: ['«Настройки» → «Вход через браузер» → «Убрать»'],
    };
    for (const lang of ['en', 'he', 'ru']) {
      const notice = read(lang);
      for (const key of ['addedGoogle', 'addedEmail', 'calendarGoogle']) {
        assert(want[lang].every(w => String(notice[key]).includes(w)), `${lang}.${key}: ${notice[key]}`);
      }
    }
  });

  await check('#33 a body that is not JSON is logged as a fact (never the parse message) and read as no body: Add email answers invalid and mails nothing', async () => {
    seed();
    const res = await addRoute.POST(request(`/api/signin-methods/email/add?user_id=${TAL_TG}`, { method: 'POST', ...tal }));
    assert(res.status === 400 && (await body(res)).error === 'invalid' && mails.length === 0, `status ${res.status} ${show(await body(res))}`);
    assert(logs.some(l => l.includes('[signin-methods] the body is not JSON')) && !logs.some(l => /unexpected end of json|json input/i.test(l)), `logs ${show(logs)}`);
  });

  await check('#34 [guard] a code issued to another account for the same address does not add the way here: Tal and Noa both start Add email for one address, Noa asks second, so Tal posting the code (Noa\'s) gets 410 restart, with no email way and no notice for Tal', async () => {
    seed();
    DB.signInIdentity = DB.signInIdentity.filter(i => !(i.userId === NOA && i.kind === 'email'));
    await startAdd(TAL_TG, 'shared@example.com', tal);
    aMinutePasses();
    const noasCode = await startAdd(NOA_TG, 'shared@example.com', noa);
    const res = await confirm(TAL_TG, noasCode, tal);
    assert(res.status === 410 && (await body(res)).error === 'restart', `Tal with Noa's code: ${res.status} ${show(await body(res))}`);
    assert(identitiesOf(TAL).length === 0 && sent.length === 0, `Tal's ways ${show(identitiesOf(TAL))}, notices ${show(sent)}`);
    assert(!identitiesOf(NOA).some(i => i.kind === 'email'), "the code was used up for Noa's way by Tal's request");
  });

  await check('#35 [guard] email/confirm from another site or with no Origin is refused (403): the way is not made, no notice, the pending Add email stays, and the code still works from this site', async () => {
    seed();
    const code = await startAdd(TAL_TG, 'tal@example.com', tal);
    const evil = await confirmRoute.POST(request(`/api/signin-methods/email/confirm?user_id=${TAL_TG}`, { ...tal, body: { code }, origin: 'https://evil.example' }));
    const none = await confirmRoute.POST(request(`/api/signin-methods/email/confirm?user_id=${TAL_TG}`, { ...tal, body: { code }, origin: null }));
    assert(evil.status === 403 && none.status === 403, `confirm: ${evil.status}, ${none.status}`);
    assert(identitiesOf(TAL).length === 0 && sent.length === 0, `made ${show(identitiesOf(TAL))} sent ${show(sent)}`);
    assert(redisStore.has(`signin:add-email:${TAL}`), 'the pending Add email was taken by a refused request');
    const ok = await confirm(TAL_TG, code, tal);
    assert(ok.status === 200 && identitiesOf(TAL).length === 1, `from this site ${ok.status} ${show(await body(ok))}`);
  });

  await check('#36 the wrong-code limits count on email/confirm and block it: each wrong code moves the address\'s and the IP\'s counters; after 10 wrong for the address, even the right code is 429 (limit) and makes no way', async () => {
    seed();
    const wrongOf = (code: string) => (code === '000000' ? '111111' : '000000');
    const counter = (prefix: string): number => {
      const keys = [...redisStore.keys()].filter(k => k.startsWith(prefix));
      return keys.length === 0 ? 0 : Number(redisStore.get(keys[0]));
    };
    assert(counter('signin:lim:wrong-email-day:') === 0 && counter('signin:lim:wrong-ip-hour:') === 0, 'counters before');
    let code = '';
    let wrong = 0;
    for (const tries of [4, 4, 2]) {
      aMinutePasses();
      code = await startAdd(TAL_TG, 'limit@example.com', tal);
      for (let i = 0; i < tries; i++) {
        const res = await confirm(TAL_TG, wrongOf(code), tal);
        assert(res.status === 400 && (await body(res)).error === 'wrong', `wrong ${wrong + 1}: ${res.status} ${show(await body(res))}`);
        wrong++;
        assert(counter('signin:lim:wrong-email-day:') === wrong && counter('signin:lim:wrong-ip-hour:') === wrong, `counters after ${wrong}: ${counter('signin:lim:wrong-email-day:')}, ${counter('signin:lim:wrong-ip-hour:')}`);
      }
    }
    const blocked = await confirm(TAL_TG, code, tal);
    assert(blocked.status === 429 && (await body(blocked)).error === 'limit', `right code after 10 wrong: ${blocked.status} ${show(await body(blocked))}`);
    assert(identitiesOf(TAL).length === 0 && sent.length === 0, `made ${show(identitiesOf(TAL))} sent ${show(sent)}`);
  });

  await check('#37 [guard] removing a way the account does not hold (or the calendar switch already off) changes nothing and signs nobody out; one that removes something still does', async () => {
    seed();
    const noEmail = await remove(TAL_TG, 'email', tal);
    assert(noEmail.status === 200 && userRow(TAL).sessionsValidAfter === null, `email with none: ${noEmail.status}, sessionsValidAfter ${show(userRow(TAL).sessionsValidAfter)}`);
    userRow(TAL).googleCalendarSignIn = false;
    const off = await remove(TAL_TG, 'calendar-google', tal);
    const noGoogle = await remove(TAL_TG, 'google', tal);
    assert(off.status === 200 && noGoogle.status === 200 && userRow(TAL).sessionsValidAfter === null, `switch off: sessionsValidAfter ${show(userRow(TAL).sessionsValidAfter)}`);
    assert(logs.some(l => l.includes('[signin] user 9: the email way was not there')), `logs ${show(logs)}`);
    userRow(TAL).googleCalendarSignIn = true;
    const on = await remove(TAL_TG, 'calendar-google', tal);
    assert(on.status === 200 && userRow(TAL).googleCalendarSignIn === false && userRow(TAL).sessionsValidAfter instanceof Date, `switch on: ${show(userRow(TAL))}`);
  });

  await check('#38 a mail that fails to send answers failed (500) and leaves no pending Add email behind', async () => {
    seed();
    world.resendFails = true;
    const res = await addEmail(TAL_TG, 'down@example.com', tal);
    assert(res.status === 500 && (await body(res)).error === 'failed', `status ${res.status} ${show(await body(res))}`);
    assert(![...redisStore.keys()].some(k => k.startsWith('signin:add-email:')), 'a pending Add email points at an address with no code');
    assert(![...redisStore.keys()].some(k => k.startsWith('signin:code:')), 'a code was kept that never reached the person');
  });

  // ---- Turn on ----

  const calendarOn = (userId: number, auth: Auth, extra: Row = {}) =>
    calendarOnRoute.POST(request(`/api/signin-methods/calendar-on?user_id=${userId}`, { ...auth, body: {}, ...extra }));
  const seedOff = (): void => {
    seed();
    Object.assign(userRow(TAL), { googleRefreshToken: 'rt-tal', googleAccountKey: null });
    world.accounts = { 'rt-tal': 'Tal@Gmail.com' };
  };

  await check('#40 Turn on: the route answers on with the new list (the calendar row on), keys the account by the live address, sends no notice, ends no session and sets no cookie; Google is asked once, with the calendar token', async () => {
    seedOff();
    const res = await calendarOn(TAL_TG, tal);
    const b = await body(res);
    assert(res.status === 200 && b.ok === true && b.methods?.googleFromCalendar === 'on', `status ${res.status} ${show(b)}`);
    assert(userRow(TAL).googleAccountKey === KEY_TAL && userRow(TAL).sessionsValidAfter === null && sent.length === 0, `row ${show(userRow(TAL))} sent ${show(sent)}`);
    assert(!res.cookies.get(SESSION_COOKIE_NAME)?.value && show(world.googleAsks) === show(['rt-tal']), `asks ${show(world.googleAsks)}`);
    const again = await calendarOn(TAL_TG, tal);
    assert(again.status === 409 && (await body(again)).error === 'not-offered' && world.googleAsks.length === 1, `second press ${again.status} ${show(await body(again))}`);
  });

  await check('#41 Turn on: shared (409) keeps nothing; reconnect (409) for a dead token; failed (502) for an unavailable Google; each logged with the user id and the kind only', async () => {
    seedOff();
    DB.user.push(baseUser({ id: 50, name: 'Family', telegramId: BigInt(555555555), googleRefreshToken: 'rt-family', googleAccountKey: KEY_TAL }));
    const shared = await calendarOn(TAL_TG, tal);
    assert(shared.status === 409 && (await body(shared)).error === 'shared' && userRow(TAL).googleAccountKey === null, `shared ${shared.status} ${show(await body(shared))}`);
    seedOff();
    world.accounts['rt-tal'] = Object.assign(new Error('invalid_grant'), { response: { status: 400, data: { error: 'invalid_grant' } } });
    const dead = await calendarOn(TAL_TG, tal);
    assert(dead.status === 409 && (await body(dead)).error === 'reconnect' && userRow(TAL).googleAccountKey === null, `dead ${dead.status} ${show(await body(dead))}`);
    seedOff();
    world.accounts['rt-tal'] = Object.assign(new Error('backend error'), { response: { status: 503, data: {} } });
    const down = await calendarOn(TAL_TG, tal);
    assert(down.status === 502 && (await body(down)).error === 'failed' && userRow(TAL).googleAccountKey === null, `down ${down.status} ${show(await body(down))}`);
    assert(logs.some(l => l.includes('[signin] user 9: calendar account turn on: failed')), `logs ${show(logs)}`);
  });

  await check('#42 [guard] Turn on from another site or with no Origin is 403, a form or text body is 415, no credential is 401, another account\'s cookie is 401: no Google call and no key in any of them', async () => {
    seedOff();
    const { NextRequest } = nodeRequire('next/server');
    const evil = await calendarOn(TAL_TG, tal, { origin: 'https://evil.example' });
    const none = await calendarOn(TAL_TG, tal, { origin: null });
    assert(evil.status === 403 && none.status === 403, `origin: ${evil.status}, ${none.status}`);
    const form = await calendarOnRoute.POST(new NextRequest(`https://zehayom.app/api/signin-methods/calendar-on?user_id=${TAL_TG}`, {
      method: 'POST',
      headers: { origin: 'https://zehayom.app', 'content-type': 'application/x-www-form-urlencoded', 'x-telegram-init-data': tal.initData ?? '' },
      body: 'a=b',
    }));
    assert(form.status === 415, `form ${form.status}`);
    assert((await calendarOn(TAL_TG, {})).status === 401, 'no credential');
    assert((await calendarOn(NOA, { cookie: await sessionCookie(TAL, 'google') })).status === 401, "Tal's cookie for Noa");
    assert(world.googleAsks.length === 0 && userRow(TAL).googleAccountKey === null, `asked ${show(world.googleAsks)} key ${userRow(TAL).googleAccountKey}`);
  });

  await check('#43 Turn on acts on the proved account only (the id in the URL is not the account); a body that is not JSON is logged as a fact and the press still works; the route has the settings limiter and the Origin guard its neighbours have', async () => {
    seedOff();
    Object.assign(userRow(NOA), { googleRefreshToken: 'rt-noa', googleAccountKey: null });
    world.accounts['rt-noa'] = 'noa@gmail.com';
    const res = await calendarOnRoute.POST(request(`/api/signin-methods/calendar-on?user_id=${NOA_TG}`, { method: 'POST', ...tal }));
    assert(res.status === 401 || res.status === 403, `Tal for Noa's id: ${res.status}`);
    assert(userRow(NOA).googleAccountKey === null, "Noa's key was written");
    const ok = await calendarOnRoute.POST(request(`/api/signin-methods/calendar-on?user_id=${TAL_TG}`, { method: 'POST', ...tal }));
    assert(ok.status === 200 && userRow(TAL).googleAccountKey === KEY_TAL, `tal ${ok.status}`);
    assert(logs.some(l => l.includes('[signin-methods] the body is not JSON')) && !logs.some(l => /unexpected end of json|json input/i.test(l)), `logs ${show(logs)}`);
    const src = fs.readFileSync(path.join(ROOT, 'app/api/signin-methods/calendar-on/route.ts'), 'utf8');
    assert(src.includes('settingsRateLimiter') && src.includes('refuseCrossSite(request)'), 'the route lacks the settings limiter or the Origin guard its neighbours have');
  });

  // ---- Web sign-up: notices to the ways that were there before; the last way (plan Task 8) ----

  const identities = await load('src/services/web-signin/identities.ts');
  const { sendSignInNotice } = await load('src/services/web-signin/notice.ts');
  /** Two accounts made on zehayom.app, with no chat: Rina by email, Omer by Google. */
  const seedWeb = (): void => {
    seed();
    DB.user.push(
      baseUser({ id: RINA, name: 'Rina', telegramId: null, messagingPlatform: 'telegram', language: 'ru' }),
      baseUser({ id: OMER, name: 'Omer', telegramId: null, messagingPlatform: 'telegram' }),
    );
    DB.signInIdentity.push(
      identityRow({ userId: RINA, kind: 'email', subject: 'rina@example.com', address: 'rina@example.com' }),
      identityRow({ userId: OMER, kind: 'google', subject: 'g-omer', address: 'omer@gmail.com' }),
    );
  };
  const rina = async (): Promise<Auth> => ({ cookie: await sessionCookie(RINA, 'email') });
  const omer = async (): Promise<Auth> => ({ cookie: await sessionCookie(OMER, 'google') });

  await check('#44 a Google way added to an account with no chat: the notice is emailed to its email way, in its language, the new address masked, and no mail goes to the new Google address, nor to a chat (the skip of the just-added kind is pinned by #45, for email, and #49, for Google)', async () => {
    seedWeb();
    const { state, cookie } = await continueAddGoogle(RINA, await rina());
    world.claims = { sub: 'g-rina', email: 'rina.g@gmail.com', emailVerified: true };
    const res = await callback(state, cookie);
    assert(pathOf(res) === '/ru/dashboard?user_id=60', `location ${location(res)}; captured ${show(captured)}`);
    const notices = noticesByMail();
    assert(notices.length === 1 && show(notices[0].to) === show(['rina@example.com']) && sent.length === 0, `notices ${show(notices.map(m => m.to))} sent ${show(sent)}`);
    const mail = JSON.stringify(notices[0].body);
    assert(mail.includes('r•••@gmail.com') && !mail.includes('rina.g@gmail.com') && /[а-яё]/i.test(mail), `mail ${mail}`);
    assert(!mails.some(m => m.to.includes('rina.g@gmail.com')), 'a mail went to the Google address just added');
  });

  await check('#45 an email way added to an account whose only way is Google: the notice goes to the Google way\'s address, never to the new email (which gets only its code); the answer says the notice was emailed, so Settings words it so', async () => {
    seedWeb();
    const code = await startAdd(OMER, 'omer@example.com', await omer());
    const res = await confirm(OMER, code, await omer());
    const b = await body(res);
    assert(res.status === 200 && b.ok === true && b.methods?.chat === false && b.notice === 'email', `confirm ${res.status} ${show(b)}`);
    const notices = noticesByMail();
    assert(notices.length === 1 && show(notices[0].to) === show(['omer@gmail.com']), `notices ${show(notices.map(m => m.to))}`);
    assert(mails.filter(m => m.to.includes('omer@example.com')).length === 1 && sent.length === 0, `mails ${show(mails.map(m => [m.to, m.idempotencyKey?.slice(0, 14)]))}`);
  });

  await check('#46 an account with a chat still gets the notice in its chat, and no notice email', async () => {
    seedWeb();
    const code = await startAdd(TAL_TG, 'tal@example.com', tal);
    const res = await confirm(TAL_TG, code, tal);
    assert(res.status === 200 && (await body(res)).methods?.chat === true && (await body(res)).notice === 'telegram', `confirm ${res.status} ${show(await body(res))}`);
    assert(sent.length === 1 && sent[0].chatId === String(TAL_TG) && noticesByMail().length === 0, `sent ${show(sent)} notices ${noticesByMail().length}`);
  });

  await check('#47 Telegram connected to an account made on zehayom.app: the notice is emailed to its email way (the new chat is the way just added), in its own words, with no Remove and with privacy@zehayom.app', async () => {
    seedWeb();
    const row = DB.user.find(u => u.id === RINA)!;
    row.telegramId = BigInt(666666666); // as Task 6's Connect leaves it
    const { getUserById } = await load('src/services/user-service.ts');
    await sendSignInNotice(await getUserById(RINA), { kind: 'telegram', via: 'connected' });
    const notices = noticesByMail();
    assert(notices.length === 1 && show(notices[0].to) === show(['rina@example.com']) && sent.length === 0, `notices ${show(notices.map(m => m.to))} sent ${show(sent)}`);
    const text = String(notices[0].body.text);
    assert(text.includes('privacy@zehayom.app') && text.includes('Telegram') && !text.includes('«Убрать»'), `text ${text}`);
  });

  await check('#48 notices have their own budget: 3 a UTC day for one account, then 10 a day in all; each refusal logs its SECURITY line with a captured warning (the user id, never the address); sign-in codes still go out after', async () => {
    seedWeb();
    const OTHERS = [62, 63, 64];
    for (const id of OTHERS) {
      DB.user.push(baseUser({ id, name: `Web ${id}`, telegramId: null, messagingPlatform: 'telegram' }));
      DB.signInIdentity.push(identityRow({ userId: id, kind: 'email', subject: `web${id}@example.com`, address: `web${id}@example.com` }));
    }
    const { getUserById } = await load('src/services/user-service.ts');
    const notify = async (id: number, n: number) => sendSignInNotice(await getUserById(id), { kind: 'google', address: `g${id}-${n}@gmail.com`, via: 'added' });
    const security = () => logs.filter(l => l.includes('SECURITY'));
    // One account's share: its 4th notice of the day is refused, and another account's is still sent
    for (let n = 0; n < 4; n++) await notify(RINA, n);
    assert(noticesByMail().length === 3, `Rina's notices ${noticesByMail().length}`);
    assert(logs.some(l => l === `[signin-notice] SECURITY: notice for user ${RINA} not sent (the account's notices are spent)`), `logs ${show(security())}`);
    await notify(62, 0);
    assert(noticesByMail().length === 4 && show(noticesByMail()[3].to) === show(['web62@example.com']), `another account's notice: ${show(noticesByMail().map(m => m.to))}`);
    // The day's 10 across accounts (Rina's refused 4th took none of them): 62's other two, 63's three, 64's first
    for (let n = 1; n < 3; n++) await notify(62, n);
    for (let n = 0; n < 3; n++) await notify(63, n);
    await notify(64, 0);
    assert(noticesByMail().length === 10, `notices ${noticesByMail().length}`);
    await notify(64, 1);
    assert(noticesByMail().length === 10, `the 11th of the day went out: ${noticesByMail().length}`);
    assert(logs.some(l => l === `[signin-notice] SECURITY: notice for user 64 not sent (the day's notices are spent)`), `logs ${show(security())}`);
    assert(security().length === 2, `SECURITY lines ${show(security())}`);
    const warned = captured.filter(c => c.context === 'signin-notice').map(c => c.extra.user_id);
    assert(show(warned) === show([RINA, 64]), `captured ${show(captured)}`);
    const { res, mail } = await askForCode('rina@example.com');
    assert(res.status === 200 && mail && show(mail.to) === show(['rina@example.com']), `code after the notices: ${res.status} ${show(mail?.to)}`);
  });

  await check('#49 a notice with nowhere to go (no chat, and no way but the one just added) and one Resend refuses are SECURITY lines and captured; the way is still made', async () => {
    seedWeb();
    const { getUserById } = await load('src/services/user-service.ts');
    await sendSignInNotice(await getUserById(OMER), { kind: 'google', address: 'omer@gmail.com', via: 'calendar' });
    assert(logs.some(l => l === `[signin-notice] SECURITY: notice for user ${OMER} not sent (no address to send it to)`) && noticesByMail().length === 0, `logs ${show(logs)}`);
    world.resendFails = true;
    await sendSignInNotice(await getUserById(RINA), { kind: 'google', address: 'rina.g@gmail.com', via: 'added' });
    assert(logs.some(l => l.startsWith(`[signin-notice] SECURITY: notice for user ${RINA} not sent (HTTP 422`)), `logs ${show(logs)}`);
    assert(captured.filter(c => c.context === 'signin-notice').length === 2, `captured ${show(captured)}`);
  });

  await check('#50 the server refuses removing the only durable way: 409 last-way, the way stays, no session ends and no cookie is set; GET names it (lastWay) and that the account has no chat; Telegram and WhatsApp count as durable ways', async () => {
    seedWeb();
    const res = await remove(RINA, 'email', await rina());
    assert(res.status === 409 && (await body(res)).error === 'last-way', `remove ${res.status} ${show(await body(res))}`);
    assert(identitiesOf(RINA).length === 1 && userRow(RINA).sessionsValidAfter === null && !res.cookies.get(SESSION_COOKIE_NAME)?.value, `row ${show(userRow(RINA))}`);
    const view = await body(await list(RINA, await rina()));
    assert(view.lastWay === 'email' && view.chat === false, `Rina ${show(view)}`);
    assert((await body(await list(TAL_TG, tal))).lastWay === 'telegram', 'Tal');
    assert((await body(await list(DANA, { cookie: await sessionCookie(DANA, 'wa') }))).lastWay === 'whatsapp', 'Dana');
    assert((await body(await list(NOA_TG, noa))).lastWay === null, 'Noa has three ways');
    DB.signInIdentity.push(identityRow({ userId: TAL, kind: 'email', subject: 'tal@example.com', address: 'tal@example.com' }));
    const tals = await remove(TAL_TG, 'email', tal);
    assert(tals.status === 200 && identitiesOf(TAL).length === 0, `Tal's email with Telegram: ${tals.status}`);
  });

  await check('#51 the calendar\'s Google account is no durable way: with it on, an email-only account\'s email is still its last way, and the calendar row is removed freely', async () => {
    seedWeb();
    Object.assign(userRow(RINA), { googleRefreshToken: 'rt-rina', googleAccountKey: KEY_TAL.replace(/:.*/, ':x'), googleCalendarSignIn: true });
    assert(await identities.removeSignInMethod(RINA, 'email') === 'last-way', 'the email went');
    assert(await identities.removeSignInMethod(RINA, 'calendar-google') === 'removed' && userRow(RINA).googleCalendarSignIn === false, `calendar row ${show(userRow(RINA))}`);
    assert(identitiesOf(RINA).length === 1, 'the email way went');
  });

  await check('#52 two removals at once leave one way: Google and email removed together from an account with no chat, one is removed and the other is the last way; the second waited on the account\'s row lock', async () => {
    seedWeb();
    DB.signInIdentity.push(identityRow({ userId: RINA, kind: 'google', subject: 'g-rina', address: 'rina.g@gmail.com' }));
    const outcomes = await Promise.all([identities.removeSignInMethod(RINA, 'google'), identities.removeSignInMethod(RINA, 'email')]);
    assert(show([...outcomes].sort()) === show(['last-way', 'removed']) && identitiesOf(RINA).length === 1, `outcomes ${show(outcomes)} ways ${show(identitiesOf(RINA))}`);
    assert(lockWaits.includes(`User:${RINA}`), `lock waits ${show(lockWaits)}`);
    seedWeb();
    DB.signInIdentity.push(identityRow({ userId: RINA, kind: 'google', subject: 'g-rina', address: 'rina.g@gmail.com' }));
    const auth = await rina();
    const answers = await Promise.all([remove(RINA, 'google', auth), remove(RINA, 'email', auth)]);
    assert(show(answers.map(a => a.status).sort()) === show([200, 409]) && identitiesOf(RINA).length === 1, `routes ${show(answers.map(a => a.status))}`);
  });

  await check('#53 the removal locks the account\'s row before it counts the ways, inside its transaction', async () => {
    seedWeb();
    await identities.removeSignInMethod(RINA, 'email');
    const lock = prismaCalls.findIndex(c => c.startsWith('$queryRaw SELECT id FROM "User" WHERE id = ? FOR UPDATE'));
    const count = prismaCalls.findIndex(c => c === 'signInIdentity.findMany');
    const tx = prismaCalls.indexOf('$transaction');
    assert(tx >= 0 && lock > tx && count > lock, `calls ${show(prismaCalls)}`);
  });

  await check('#54 the words: noticeSentEmail, addedNoNotice and lastWay in Settings, and the notice email\'s subjects and why line, in all three catalogues; the Telegram notice (Task 6\'s telegramConnected) names privacy@zehayom.app and no Remove', async () => {
    const read = (lang: string): Row => JSON.parse(fs.readFileSync(path.join(ROOT, 'messages', `${lang}.json`), 'utf8'));
    const remove3: Record<string, string> = { en: 'Remove', he: 'הסרה', ru: 'Убрать' };
    for (const lang of ['en', 'he', 'ru']) {
      const m = read(lang);
      for (const key of ['noticeSentEmail', 'addedNoNotice', 'lastWay']) assert(typeof m.settings.signIn[key] === 'string' && m.settings.signIn[key].length > 0, `${lang} settings.signIn.${key}`);
      for (const key of ['noticeSentEmail', 'addedNoNotice']) assert(String(m.settings.signIn[key]).includes('{kind, select,'), `${lang} ${key} has no {kind}`);
      // The line with no notice claim is the other two's first sentence, and nothing after it
      for (const key of ['added', 'noticeSentEmail']) assert(String(m.settings.signIn[key]).startsWith(`${m.settings.signIn.addedNoNotice} `), `${lang} addedNoNotice: ${m.settings.signIn.addedNoNotice}`);
      for (const key of ['emailSubject', 'emailSubjectTelegram', 'emailWhy']) assert(typeof m.signinNotice[key] === 'string' && m.signinNotice[key].length > 0, `${lang} signinNotice.${key}`);
      // Task 6 Step 8's words, read as they are
      const tg = String(m.signinNotice.telegramConnected);
      assert(tg.includes('privacy@zehayom.app') && !tg.includes(remove3[lang]), `${lang} telegramConnected: ${tg}`);
    }
  });

  await check('#55 a name holding <b>&"x"</b> arrives escaped in the notice email\'s HTML: its subject, heading and lines are text, never markup; the plain text keeps it as typed', async () => {
    seedWeb();
    const { noticeEmail } = await load('src/services/web-signin/email-send.ts');
    const NAME = '<b>&"x"</b>';
    const ESCAPED = '&lt;b&gt;&amp;"x"&lt;/b&gt;';
    const email = noticeEmail(`FamCal ${NAME}`, [`${NAME} joined`, 'why'], 'he');
    assert(!email.html.includes('<b>') && !email.html.includes('</b>'), `markup in the HTML: ${email.html}`);
    assert(email.html.includes(`<title>FamCal ${ESCAPED}</title>`) && email.html.includes(`>FamCal ${ESCAPED}</h1>`) && email.html.includes(`>${ESCAPED} joined</p>`), `html ${email.html}`);
    assert(email.text.includes(`${NAME} joined`) && email.subject === `FamCal ${NAME}`, `text ${email.text}`);
    // The real path: an account so named gets its notice with no markup from its name
    DB.user.find(u => u.id === RINA)!.name = NAME;
    const { getUserById } = await load('src/services/user-service.ts');
    await sendSignInNotice(await getUserById(RINA), { kind: 'google', address: 'rina.g@gmail.com', via: 'added' });
    const notices = noticesByMail();
    assert(notices.length === 1 && !String(notices[0].body.html).includes('<b>'), `notice html ${show(notices.map(m => m.body.html))}`);
  });

  // ---- Adding a way on the web needs a sign-in from the last hour (6c-1 follow-ups Task 4; src/lib/recent-sign-in.ts) ----

  const MIN = 60_000;
  const agedCookie = async (userId: number, minutes: number, method = 'email'): Promise<Auth> => ({ cookie: await sessionCookie(userId, method, Date.now() - minutes * MIN) });
  const STALE = { ok: false, error: 'stale-sign-in' };
  const joinRoute = await load('app/api/signin-methods/join/route.ts');
  const join = await load('src/services/web-signin/join.ts');
  const { newOidcChecks } = await load('src/services/web-signin/oidc.ts');
  const mailCount = (): number => mails.length;
  const refusalLines = (): string[] => logs.filter(l => l.startsWith('[recent-sign-in]'));
  const addGoogleKeys = (): string[] => [...redisStore.keys()].filter(k => k.startsWith('signin:add-google:'));
  const flowRecords = (): Row[] => [...redisStore.entries()].filter(([k]) => k.startsWith('signin:flow:')).map(([, v]) => JSON.parse(v));

  await check('#56 Add Google link: a cookie signed in over an hour ago is refused (403 stale-sign-in) before any link is made; 59 minutes passes; valid Telegram initData passes even beside a stale cookie; the refusal is logged with the user id and the method only', async () => {
    seed();
    const stale = await addLink(TAL, await agedCookie(TAL, 61));
    assert(stale.status === 403 && show(await body(stale)) === show(STALE), `stale ${stale.status} ${show(await body(stale))}`);
    assert(addGoogleKeys().length === 0, `a link was kept: ${show(addGoogleKeys())}`);
    const wa = await addLink(DANA, await agedCookie(DANA, 61, 'wa'));
    assert(wa.status === 403 && (await body(wa)).error === 'stale-sign-in' && addGoogleKeys().length === 0, `stale wa ${wa.status} ${show(await body(wa))}`);
    assert(refusalLines().length === 2 && refusalLines()[0] === `[recent-sign-in] user ${TAL}: add-google-link refused: the email sign-in is not recent`, `log ${show(refusalLines())}`);
    const fine = await addLink(TAL, await agedCookie(TAL, 59));
    assert(fine.status === 200 && typeof (await body(fine)).url === 'string', `59 minutes ${fine.status} ${show(await body(fine))}`);
    tokenOf((await body(fine)).url);
    const mini = await addLink(TAL_TG, { initData: initDataFor(TAL_TG), cookie: (await agedCookie(TAL, 600)).cookie });
    assert(mini.status === 200 && typeof (await body(mini)).url === 'string', `initData beside a stale cookie ${mini.status} ${show(await body(mini))}`);
    tokenOf((await body(mini)).url);
  });

  await check('#57 Add email: a stale cookie gets 403 stale-sign-in with no mail and no pending key; 59 minutes passes; confirm with a right code but a stale cookie is 403 and leaves the code and the pending key, which a fresh cookie then uses', async () => {
    seed();
    const stale = await addEmail(TAL, 'tal@example.com', await agedCookie(TAL, 61));
    assert(stale.status === 403 && show(await body(stale)) === show(STALE), `add ${stale.status} ${show(await body(stale))}`);
    assert(mails.length === 0 && !redisStore.has(`signin:add-email:${TAL}`), `mail ${mails.length}, pending ${redisStore.has(`signin:add-email:${TAL}`)}`);
    const code = await startAdd(TAL, 'tal@example.com', await agedCookie(TAL, 59));
    assert(redisStore.has(`signin:add-email:${TAL}`), 'no pending key after a fresh request');
    const keysBefore = [...redisStore.keys()].sort();
    const late = await confirm(TAL, code, await agedCookie(TAL, 61));
    assert(late.status === 403 && show(await body(late)) === show(STALE), `confirm ${late.status} ${show(await body(late))}`);
    assert(show([...redisStore.keys()].sort()) === show(keysBefore) && identitiesOf(TAL).length === 0 && sent.length === 0, `the stale confirm changed Redis or the account: ${show([...redisStore.keys()].sort())} ${show(identitiesOf(TAL))}`);
    const done = await confirm(TAL, code, await agedCookie(TAL, 59));
    assert(done.status === 200 && (await body(done)).ok === true && identitiesOf(TAL).length === 1, `fresh confirm ${done.status} ${show(await body(done))}`);
    seed();
    const mini = await addEmail(TAL_TG, 'tal2@example.com', { initData: tal.initData, cookie: (await agedCookie(TAL, 600)).cookie });
    assert(mini.status === 200 && (await body(mini)).ok === true && mailCount() === 1, `initData beside a stale cookie ${mini.status} ${show(await body(mini))}`);
  });

  await check('#58 Continue (add-start): a link made on a cookie that is stale by then is 403 stale-sign-in with no Google URL, no flow and no flow cookie; a link made on a fresh cookie carries its proved-at into the flow (kept when a wrong state puts the flow back); a Mini App link starts as before and its flow has none', async () => {
    seed();
    const link = tokenOf(await addGoogle.createAddGoogleLink({ id: TAL, language: 'en' }, Date.now() - 61 * MIN));
    const stale = await addStart(link);
    assert(stale.status === 403 && (await body(stale)).error === 'stale-sign-in' && !('url' in (await body(stale))), `stale ${stale.status} ${show(await body(stale))}`);
    assert(flowRecords().length === 0 && !stale.cookies.get(SIGNIN_COOKIE_NAME)?.value, `a flow was started: ${show(flowRecords())}`);
    assert(logs.includes(`[recent-sign-in] user ${TAL}: add-google-start refused: the sign-in is not recent`), `no refusal logged: ${show(logs.slice(-5))}`);
    const provedAt = Date.now() - 59 * MIN;
    const fresh = tokenOf(await addGoogle.createAddGoogleLink({ id: TAL, language: 'en' }, provedAt));
    const started = await addStart(fresh);
    assert(started.status === 200 && flowRecords().length === 1 && flowRecords()[0].provedAt === provedAt, `fresh ${started.status} ${show(flowRecords())}`);
    const cookie = `${SIGNIN_COOKIE_NAME}=${started.cookies.get(SIGNIN_COOKIE_NAME)?.value}`;
    const wrong = await callback('not-the-state', cookie);
    assert(location(wrong).includes('status=restart') && flowRecords().length === 1 && flowRecords()[0].provedAt === provedAt, `put back ${location(wrong)} ${show(flowRecords())}`);
    seed();
    const mini = tokenOf((await body(await addLink(TAL_TG, tal))).url);
    const miniStart = await addStart(mini);
    assert(miniStart.status === 200 && flowRecords().length === 1 && !('provedAt' in flowRecords()[0]), `Mini App link ${miniStart.status} ${show(flowRecords())}`);
  });

  await check('#59 Google\'s answer to Add Google finishes only inside the hour of the proof the flow carries: a stale flow redirects to /signin?status=stale and adds no way, sends no notice, sets no session cookie; one at 59 minutes, and one with no proved-at (a Mini App start), finish as before', async () => {
    seed();
    world.claims = { sub: 'g-tal', email: 'tal@gmail.com', emailVerified: true };
    const flowOf = (provedAt?: number): Row => ({ kind: 'add-google', ...newOidcChecks(), locale: 'en', userId: TAL, ...(provedAt === undefined ? {} : { provedAt }) });
    const run = async (flow: Row) => callback(flow.state, await flowCookie(flow));
    const stale = await run(flowOf(Date.now() - 61 * MIN));
    assert(location(stale).includes('status=stale') && pathOf(stale).startsWith('/en/signin'), `stale ${location(stale)}; captured ${show(captured)}`);
    assert(identitiesOf(TAL).length === 0 && sent.length === 0 && !stale.cookies.get(SESSION_COOKIE_NAME)?.value, `stale added: ${show(identitiesOf(TAL))} sent ${show(sent)}`);
    assert(logs.includes(`[recent-sign-in] user ${TAL}: add-google-finish refused: the sign-in is not recent`), `no refusal logged: ${show(logs.slice(-5))}`);
    const ok = await run(flowOf(Date.now() - 59 * MIN));
    assert(pathOf(ok) === '/en/dashboard?user_id=9' && identitiesOf(TAL).length === 1 && sentCount() === 1, `59 minutes ${location(ok)} ${show(identitiesOf(TAL))}`);
    seed();
    world.claims = { sub: 'g-tal', email: 'tal@gmail.com', emailVerified: true };
    const mini = await run(flowOf());
    assert(pathOf(mini) === '/en/dashboard?user_id=9' && identitiesOf(TAL).length === 1, `no proved-at ${location(mini)} ${show(identitiesOf(TAL))}`);
  });

  await check('#60 Turn on and Join are gated too: a stale cookie gets 403 stale-sign-in with no Google call, no key kept and no question touched; 59 minutes turns it on', async () => {
    seedOff();
    const stale = await calendarOn(TAL, await agedCookie(TAL, 61, 'google'));
    assert(stale.status === 403 && show(await body(stale)) === show(STALE), `turn on ${stale.status} ${show(await body(stale))}`);
    assert(world.googleAsks.length === 0 && userRow(TAL).googleAccountKey === null, `Google was asked or a key kept: ${show(world.googleAsks)}`);
    const ok = await calendarOn(TAL, await agedCookie(TAL, 59, 'google'));
    assert(ok.status === 200 && (await body(ok)).ok === true && userRow(TAL).googleAccountKey === KEY_TAL, `59 minutes ${ok.status} ${show(await body(ok))}`);
    // Join: a real pending question (Tal may take in Rina, made on zehayom.app) survives a stale press and is answered by a fresh one
    seedWeb();
    const { getUserById } = await load('src/services/user-service.ts');
    const question = await join.offerJoin(await getUserById(TAL), RINA, { kind: 'email', subject: 'rina@example.com', address: 'rina@example.com' });
    assert(question !== null, `no Join question was offered; logs ${show(logs.slice(-3))}`);
    const joinKeys = (): string[] => [...redisStore.keys()].filter(k => k.startsWith('signin:join:'));
    assert(joinKeys().length === 1, `question keys ${show(joinKeys())}`);
    const post = async (cookie: Auth) => joinRoute.POST(request(`/api/signin-methods/join?user_id=${TAL}`, { body: { token: question!.joinId }, ...cookie }));
    const late = await post(await agedCookie(TAL, 61, 'google'));
    assert(late.status === 403 && show(await body(late)) === show(STALE), `join ${late.status} ${show(await body(late))}`);
    assert(joinKeys().length === 1 && userRow(RINA) !== undefined && identitiesOf(RINA).length === 1, `the stale press touched the question or Rina: keys ${show(joinKeys())}`);
    const done = await post(await agedCookie(TAL, 59, 'google'));
    assert(done.status === 200 && (await body(done)).ok === true && joinKeys().length === 0 && DB.user.every(u => u.id !== RINA), `fresh join ${done.status} ${show(await body(done))}; keys ${show(joinKeys())}`);
  });

  await check('#39 no console line and no capture holds an email address, a sign-in code or an Add Google token', () => {
    const text = [...everyLog, ...everyCapture.map(c => `${c.context} ${c.message} ${show(c.extra)}`)].join('\n').toLowerCase();
    const addresses = ['tal@example.com', 'noa@example.com', 'dana@example.com', 'takl@example.com', 'tal@gmail.com', 'noa@gmail.com', 'old@gmail.com', 'nobody@gmail.com', 'noa2@example.com', 'shared@example.com', 'limit@example.com', 'down@example.com', 'rina@example.com', 'rina.g@gmail.com', 'omer@gmail.com', 'omer@example.com', 'web62@example.com', 'web63@example.com', 'web64@example.com'];
    const found = addresses.filter(a => text.includes(a));
    // Every code mail's code (a notice mail carries none)
    const codes = everyMail.filter(m => !(m.idempotencyKey ?? '').startsWith('signin-notice-')).map(codeIn).filter(code => new RegExp(`\\b${code}\\b`).test(text));
    const tokens = addTokens.filter(t => t && text.includes(t.toLowerCase()));
    assert(found.length === 0 && codes.length === 0 && tokens.length === 0, `leaked: ${show({ found, codes, tokens })}`);
  });

  report();
}

// The harness captures console.*, so a crash is written straight to stdout.
main().catch(err => {
  process.stdout.write(`${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
