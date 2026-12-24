// Smoke test for bans that cover web accounts (web sign-up spec 2026-11-03 §2.8, §2.15, §3.8; plan 6c-1 Task 2).
//
// What it pins:
//   - a ban by the account's database id:
//     - records each identifier the account has, one row each (Telegram id, WhatsApp number, Google account id,
//       sign-in address, and the email address of its Google way, normalised, once when it equals the sign-in address);
//     - ends the web sessions of the account and primes the cache keys;
//   - a bare ban of a Google id or an address signs out the account that holds it;
//   - isIdentifierBlocked and signInRefusal see the new kinds, and finishSignIn refuses them;
//   - an unban (by the account, or by one entry of the list) clears the rows and the keys;
//   - a ban suspends and an unban lifts it (spec 2026-12-24 block-suspends §2.1-2.3):
//     - the account named, or the holders of a bare identifier, with suspendedByBlock; never an account signed out only
//       because its sign-in email is the banned account's Google address; an admin's own suspension stays theirs;
//     - an unban lifts a block's suspension once no identifier of the account is on the list, and says stillBlocked
//       until then, whoever suspended the account; Unsuspend refuses a blocked account (409 BLOCKED);
//     - Block, Unblock and Unsuspend are one transaction each and write the account's row first, the blocklist after it,
//       so two of them at once are served one after the other; what follows a block's commit can't fail it;
//     - the event alerts entry follows at once, also for an account with no browser device, and an alerts cache that
//       can't be read is left as it was;
//     - the profile's data says blocked: { at, reason };
//   - the list shows a Google id by its last 4 and an address masked;
//   - the admin route:
//     - takes { user_id } for a browser-only account;
//     - refuses the admin's own account (SELF_BAN) and answers NOT_FOUND for no such account;
//     - unbans by an entry's id;
//   - the users list says Web for an account with no chat;
//   - adding a way (Add Google, Add email) refuses a banned Google account or address;
//   - a Google-only account's ban (M4) stops its address after the account is deleted: no sign-up code, the sign-up
//     answers blocked, Add email answers 403; an address FamCal can't keep adds no row and the ban still succeeds;
//   - no log line or Sentry report holds an identifier or a name, and user-moderation prints no argument object.
//
// Real: user-moderation, identities, web-session, add-google, the blocklist, user-overrides and Add email routes, the
// panel's reachLabel. Faked at the boundaries (scripts/lib/signin-world.ts): Prisma and Redis in memory, error capture,
// the chats, fetch (Resend recorded). No network, no DB.
//
// Run with the fake env of scripts/ci-smokes.sh:
//   bash /private/tmp/claude-501/-Users-razielgershoni-development-famcalbot/0d239296-a217-49f9-8833-757c9d9a2df6/scratchpad/6c1/run-smoke.sh smoke-ban-web

import fs from 'fs';
import path from 'path';
import {
  assert, baseUser, body, check, DB, drainAfter, everyCapture, everyLog, fakePrisma, flowCookie, identityRow, initDataFor, installSigninWorld, load, logs, mails,
  prismaCalls, txCalls, fakeRedis, redisStore, report, request, resetWorld, ROOT, sent, show, type Row,
} from './lib/signin-world';

const ADMIN = 9;
const ADMIN_TG = 111111111;
const W = 50; // made on zehayom.app: a Google way and an email way, no chat
const T = 60; // Telegram and WhatsApp, and an email way
const T_TG = 666000060;
const T_PHONE = '+972500000060';
const V = 70; // made on zehayom.app with an email code only
const Q = 80; // Telegram only; adds ways in Settings
const Q_TG = 800000080;
const G = 90; // made on zehayom.app with Google only; its address as Google wrote it
const E = 91; // a Google way and an email way holding the same address
const N = 92; // a Google way whose stored address FamCal can't keep (a non-ASCII local part)
const B = 93; // made on zehayom.app with an email code for the address W's Google way holds
const TURNSTILE_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX-ban';
/** The identifiers and names of the run: none may reach a log line or a Sentry report. */
const VALUES = [
  'g-web-0050', 'web@example.com', 'web@gmail.com', String(T_TG), T_PHONE, 't@example.com', 'v@example.com', 'g-gone-0001',
  'gone@example.com', 'Gone@Example.com', 'g-fresh-0080', 'fresh@gmail.com', 'other@gmail.com', 'Wren', 'Vera', 'Quinn',
  'g-solo-0090', 'Solo@Gmail.com', 'solo@gmail.com', 'g-solo-new', 'g-dup-0091', 'dup@example.com', 'Dup@Example.com',
  'g-nonascii-0092', 'jürgen@gmail.com', 'Gina', 'Edgar', 'Nico', 'Bea',
];

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const user = (id: number): Row => DB.user.find(u => u.id === id) as Row;
/** The blocklist rows now (a function, so a check's earlier length test does not narrow a later one for tsc). */
const blockedCount = (): number => DB.blockedIdentifier.length;
const fakeRedisGet = (k: string): Promise<unknown> => fakeRedis.get(k);
const blockedKeys = (): string[] => [...redisStore.keys()].filter(k => k.startsWith('blocked:')).sort();

function seed(): void {
  resetWorld();
  DB.user = [
    baseUser({ id: ADMIN, name: 'Admin', telegramId: BigInt(ADMIN_TG), isAdmin: true }),
    baseUser({ id: W, name: 'Wren' }),
    baseUser({ id: T, name: 'Tom', telegramId: BigInt(T_TG), whatsappPhone: T_PHONE, messagingPlatform: 'all' }),
    baseUser({ id: V, name: 'Vera' }),
    baseUser({ id: Q, name: 'Quinn', telegramId: BigInt(Q_TG) }),
    baseUser({ id: G, name: 'Gina' }),
    baseUser({ id: E, name: 'Edgar' }),
    baseUser({ id: N, name: 'Nico' }),
  ];
  DB.signInIdentity = [
    identityRow({ userId: W, kind: 'google', subject: 'g-web-0050', address: 'web@gmail.com' }),
    identityRow({ userId: W, kind: 'email', subject: 'web@example.com', address: 'web@example.com' }),
    identityRow({ userId: T, kind: 'email', subject: 't@example.com', address: 't@example.com' }),
    identityRow({ userId: V, kind: 'email', subject: 'v@example.com', address: 'v@example.com' }),
    identityRow({ userId: G, kind: 'google', subject: 'g-solo-0090', address: 'Solo@Gmail.com' }),
    identityRow({ userId: E, kind: 'google', subject: 'g-dup-0091', address: 'Dup@Example.com' }),
    identityRow({ userId: E, kind: 'email', subject: 'dup@example.com', address: 'dup@example.com' }),
    identityRow({ userId: N, kind: 'google', subject: 'g-nonascii-0092', address: 'jürgen@gmail.com' }),
  ];
  DB.blockedIdentifier = [];
}

async function main() {
  await installSigninWorld();
  const moderation = await load('src/lib/user-moderation.ts');
  const { signInRefusal, finishSignIn, signInPageUrl } = await load('src/lib/web-session.ts');
  const { SESSION_COOKIE_NAME } = await load('src/lib/session-auth.ts');
  const { emailKey, maskEmail } = await load('src/services/web-signin/email-address.ts');
  const { finishAddGoogle } = await load('src/services/web-signin/add-google.ts');
  const blocklistRoute = await load('app/api/admin/users/blocklist/route.ts');
  const overridesRoute = await load('app/api/admin/user-overrides/route.ts');
  const moderationRoute = await load('app/api/admin/users/moderation/route.ts');
  const { REDIS_KEYS } = await load('src/config/redis-keys.ts');
  const addRoute = await load('app/api/signin-methods/email/add/route.ts');
  const confirmRoute = await load('app/api/signin-methods/email/confirm/route.ts');
  const { reachLabel } = await import('../app/[locale]/(app)/admin-panel/data/format');
  const mailKey = (address: string) => `blocked:email:${emailKey(address)}`;
  const adminInit = initDataFor(ADMIN_TG);
  const post = async (b: Row): Promise<{ status: number; body: Row }> => {
    const res = await blocklistRoute.POST(request('/api/admin/users/blocklist', { body: { ...b, initData: adminInit } }));
    return { status: res.status, body: await body(res) };
  };
  const moderate = async (b: Row): Promise<{ status: number; body: Row }> => {
    const res = await moderationRoute.POST(request('/api/admin/users/moderation', { body: { ...b, initData: adminInit } }));
    return { status: res.status, body: await body(res) };
  };
  /** The profile's `blocked`, as the panel reads it. */
  const profileBlocked = async (id: number): Promise<unknown> => {
    const res = await overridesRoute.GET(request(`/api/admin/user-overrides?user_id=${id}`, { initData: adminInit }));
    const answer = await body(res);
    assert(res.status === 200 && answer.user, `the profile of ${id}: ${res.status} ${show(answer)}`);
    return answer.user.blocked;
  };
  /** An account's suspension, as its row holds it: whose, why and whether it is a block's; null when there is none. */
  const suspension = (id: number): unknown => {
    const u = user(id);
    if (u.suspendedAt === null) return u.suspendedBy === null && u.suspendedReason === null && u.suspendedByBlock === false ? null : `leftovers ${show(u)}`;
    return { by: u.suspendedBy, reason: u.suspendedReason, block: u.suspendedByBlock };
  };
  /** The ids in the event alerts cache now. */
  const alerted = (): number[] => (JSON.parse(redisStore.get(REDIS_KEYS.REMINDER_USERS) ?? '[]') as Row[]).map(e => e.id).sort();
  /** T and Q get event alerts on Telegram, and are in the cache as the hourly rebuild leaves them. */
  const seedAlerts = (): void => {
    seed();
    for (const id of [T, Q]) user(id).remindersEnabled = true;
    redisStore.set(REDIS_KEYS.REMINDER_USERS, JSON.stringify([T, Q].map(id => ({ id, telegramId: String(user(id).telegramId), name: 'sentinel' }))));
  };
  const accessKey = (id: number): string => REDIS_KEYS.featureAccess(id, 'reminders');
  /** The statements `run` makes on its one transaction's client, in order; it writes nothing outside it. */
  const statements = async (run: () => Promise<unknown>): Promise<string[]> => {
    const [from, fromTx] = [prismaCalls.length, txCalls.length];
    await run();
    const inside = txCalls.slice(fromTx);
    const calls = prismaCalls.slice(from);
    assert(calls.filter(c => c === '$transaction').length === 1, `not one transaction: ${show(calls)}`);
    const writes = (list: string[]) => list.filter(c => /\.(create|update|upsert|delete)/.test(c));
    assert(show(writes(calls)) === show(writes(inside)), `written outside the transaction: ${show(calls)}, inside ${show(inside)}`);
    return inside;
  };
  /** Add email as account Q for `address`: asks for the code, confirms it, and answers the confirm. */
  const addEmailAs = async (address: string): Promise<{ status: number; body: Row }> => {
    const auth = { initData: initDataFor(Q_TG) };
    const asked = await addRoute.POST(request(`/api/signin-methods/email/add?user_id=${Q_TG}`, { ...auth, body: { email: address } }));
    assert(asked.status === 200, `add ${asked.status} ${show(await body(asked))}`);
    const code = /\b(\d{6})\b/.exec(JSON.stringify(mails[mails.length - 1]?.body ?? {}))?.[1] ?? '';
    assert(code !== '', 'no code was mailed');
    const confirmed = await confirmRoute.POST(request(`/api/signin-methods/email/confirm?user_id=${Q_TG}`, { ...auth, body: { code } }));
    return { status: confirmed.status, body: await body(confirmed) };
  };
  /** The account is gone for good (a hard delete): its user row and its ways cascade away; the blocklist stays. */
  const hardDelete = (userId: number): void => {
    DB.signInIdentity = DB.signInIdentity.filter(i => i.userId !== userId);
    DB.user = DB.user.filter(u => u.id !== userId);
  };

  await check('#1 a ban by the database id of a browser-only account records its Google account, its sign-in address and the address of its Google way, one row each; its web sessions end; the cache keys are set; the log names the user and the kinds only', async () => {
    seed();
    const result = await moderation.banIdentifier({ userId: W }, ADMIN, 'spam');
    assert(show(result) === show({ kinds: ['google', 'email'] }), `kinds ${show(result)}`);
    const rows = DB.blockedIdentifier;
    assert(rows.length === 3 && rows.some(r => r.googleSub === 'g-web-0050' && r.email === null) && rows.some(r => r.email === 'web@example.com' && r.googleSub === null) && rows.some(r => r.email === 'web@gmail.com' && r.googleSub === null), `rows ${show(rows)}`);
    assert(rows.every(r => r.telegramId === null && r.whatsappPhone === null && r.bannedBy === ADMIN && r.bannedReason === 'spam'), `rows ${show(rows)}`);
    assert(user(W).sessionsValidAfter instanceof Date && user(T).sessionsValidAfter === null && user(V).sessionsValidAfter === null, 'not only W was signed out');
    assert(show(blockedKeys()) === show(['blocked:google:g-web-0050', mailKey('web@example.com'), mailKey('web@gmail.com')].sort()), `keys ${show(blockedKeys())}`);
    assert(logs.includes(`[Moderation] Admin ${ADMIN} banned user ${W}: google, email`), `logs ${show(logs)}`);
  });

  await check('#1b a ban by the database id signs out, too, another account whose email way is the banned account\'s Google way address (that address is now an email row, so its next sign-in is refused): its sessionsValidAfter moves; an account with an unrelated address is untouched; the log still names only the kinds', async () => {
    seed();
    DB.user.push(baseUser({ id: B, name: 'Bea' }));
    DB.signInIdentity.push(identityRow({ userId: B, kind: 'email', subject: 'web@gmail.com', address: 'web@gmail.com' }));
    const before = logs.length;
    const result = await moderation.banIdentifier({ userId: W }, ADMIN, null);
    assert(show(result) === show({ kinds: ['google', 'email'] }), `kinds ${show(result)}`);
    assert(user(W).sessionsValidAfter instanceof Date, 'W was not signed out');
    assert(user(B).sessionsValidAfter instanceof Date, 'B holds the banned address as its email way and kept its web session');
    assert(user(V).sessionsValidAfter === null && user(T).sessionsValidAfter === null, 'an account with another address was signed out');
    const lines = logs.slice(before);
    assert(lines.includes(`[Moderation] Ban by admin ${ADMIN}: 2 account(s) signed out on the web, 1 suspended`) && lines.includes(`[Moderation] Admin ${ADMIN} banned user ${W}: google, email`), `logs ${show(lines)}`);
  });

  await check('#2 a ban by the database id of a chat account records its Telegram id, WhatsApp number and address; a second ban updates the reason and adds no row', async () => {
    seed();
    const result = await moderation.banIdentifier({ userId: T }, ADMIN, null);
    assert(show(result) === show({ kinds: ['telegram', 'whatsapp', 'email'] }), `kinds ${show(result)}`);
    const rows = DB.blockedIdentifier;
    assert(rows.length === 3 && rows.some(r => String(r.telegramId) === String(T_TG)) && rows.some(r => r.whatsappPhone === T_PHONE) && rows.some(r => r.email === 't@example.com'), `rows ${show(rows)}`);
    assert(user(T).sessionsValidAfter instanceof Date && user(W).sessionsValidAfter === null, 'the wrong account was signed out');
    assert(show(blockedKeys()) === show([`blocked:tg:${T_TG}`, `blocked:wa:${T_PHONE}`, mailKey('t@example.com')].sort()), `keys ${show(blockedKeys())}`);
    await moderation.banIdentifier({ userId: T }, ADMIN, 'again');
    assert(blockedCount() === 3 && DB.blockedIdentifier.every(r => r.bannedReason === 'again'), `after a second ban ${show(DB.blockedIdentifier)}`);
  });

  await check('#3 isIdentifierBlocked answers for a banned Google account and address, not for others, and a database hit primes its key again', async () => {
    seed();
    await moderation.banIdentifier({ userId: W }, ADMIN, null);
    for (const key of blockedKeys()) redisStore.delete(key);
    assert((await moderation.isIdentifierBlocked({ googleSub: 'g-web-0050' })) === true, 'the Google account');
    assert((await moderation.isIdentifierBlocked({ email: 'web@example.com' })) === true, 'the address');
    assert((await moderation.isIdentifierBlocked({ email: 'web@gmail.com' })) === true, 'the Google way\'s address');
    assert((await moderation.isIdentifierBlocked({ googleSub: 'g-other', email: 'other@example.com' })) === false, 'others');
    assert(show(blockedKeys()) === show(['blocked:google:g-web-0050', mailKey('web@example.com'), mailKey('web@gmail.com')].sort()), `primed ${show(blockedKeys())}`);
  });

  await check('#3b the cache hits: the fake Redis, like Upstash\'s client, hands back the stored \'1\' as the number 1, and a primed key answers true with the database emptied (a number-blind read asks the database every time); a key that is not 1 does not block; an unban clears the keys, so the next check asks the database and answers false', async () => {
    seed();
    await moderation.banIdentifier({ userId: W }, ADMIN, null);
    const key = 'blocked:google:g-web-0050';
    assert((await fakeRedisGet(key)) === 1, `the fake returns ${show(await fakeRedisGet(key))}, not the number 1`);
    DB.blockedIdentifier = [];
    assert((await moderation.isIdentifierBlocked({ googleSub: 'g-web-0050' })) === true, 'a primed key did not answer: the cache read misses a stored 1');
    redisStore.set(key, '"1"');
    assert((await moderation.isIdentifierBlocked({ googleSub: 'g-web-0050' })) === true, "the string '1' also counts");
    redisStore.set(key, '0');
    assert((await moderation.isIdentifierBlocked({ googleSub: 'g-web-0050' })) === false, 'a 0 blocked');
    seed();
    await moderation.banIdentifier({ userId: W }, ADMIN, null);
    await moderation.unbanIdentifier({ userId: W }, ADMIN);
    assert(blockedKeys().length === 0 && blockedCount() === 0, `after the unban: keys ${show(blockedKeys())}`);
    assert((await moderation.isIdentifierBlocked({ googleSub: 'g-web-0050', email: 'web@example.com' })) === false, 'an unbanned account is still blocked');
  });

  await check('#3c an unban whose first Redis delete fails leaves the rows, so the retry works; the keys are cleared once the retry goes through', async () => {
    seed();
    await moderation.banIdentifier({ userId: W }, ADMIN, null);
    const rows = blockedCount();
    const realDel = fakeRedis.del;
    fakeRedis.del = async () => { throw new Error('redis down'); };
    let threw = false;
    try { await moderation.unbanIdentifier({ userId: W }, ADMIN); } catch { threw = true; } finally { fakeRedis.del = realDel; }
    assert(threw && blockedCount() === rows && rows > 0, `a failed delete: threw ${threw}, rows ${blockedCount()} of ${rows}`);
    await moderation.unbanIdentifier({ userId: W }, ADMIN);
    assert(blockedCount() === 0 && blockedKeys().length === 0, `after the retry: rows ${blockedCount()}, keys ${show(blockedKeys())}`);
  });

  await check('#4 signInRefusal reads the account\'s ways: a bare ban of an address, or of a Google account, signs out the account that holds it and refuses it (as suspended, which a ban does too; as blocked, one banned before bans suspended); finishSignIn answers the same with no session cookie', async () => {
    seed();
    assert((await signInRefusal(user(V))) === null && (await signInRefusal(user(W))) === null, 'an account in good standing was refused');
    const bare = await moderation.banIdentifier({ email: 'v@example.com' }, ADMIN, null);
    assert(show(bare) === show({ kinds: ['email'] }), `kinds ${show(bare)}`);
    assert(user(V).sessionsValidAfter instanceof Date && user(W).sessionsValidAfter === null, 'the holder of the address was not signed out');
    // An account banned before bans suspended (none is suspended after the fact): the blocklist alone refuses it
    const bannedBefore = (id: number): Row => ({ ...user(id), suspendedAt: null });
    assert((await signInRefusal(user(V))) === 'suspended' && (await signInRefusal(bannedBefore(V))) === 'blocked', 'a banned email way');
    await moderation.banIdentifier({ googleSub: 'g-web-0050' }, ADMIN, null);
    assert(user(W).sessionsValidAfter instanceof Date && (await signInRefusal(bannedBefore(W))) === 'blocked', 'a banned Google way');
    assert(logs.includes(`[Moderation] Admin ${ADMIN} banned identifiers: email`) && logs.includes(`[Moderation] Admin ${ADMIN} banned identifiers: google`), `logs ${show(logs)}`);
    for (const [account, status] of [[user(V), 'suspended'], [bannedBefore(V), 'blocked']] as const) {
      const res = await finishSignIn(account, 'email', { respond: 'json' });
      const setCookie = res.headers.get('set-cookie') ?? '';
      assert(res.status === 403 && show(await body(res)) === show({ ok: false, status }) && !new RegExp(`${SESSION_COOKIE_NAME}=[^;]`).test(setCookie), `finishSignIn ${status}: ${res.status} ${setCookie}`);
    }
  });

  await check('#4b a sign-in with an existing account whose Google address was banned through another account\'s email way is refused (spec §2.8); a ban of the address as the account\'s own email way is not checked twice', async () => {
    seed();
    assert((await signInRefusal(user(W))) === null, 'W refused before any ban');
    await moderation.banIdentifier({ email: 'web@gmail.com' }, ADMIN, null);
    assert((await signInRefusal(user(W))) === 'blocked', 'the Google way\'s address is banned and W can sign in');
    assert((await signInRefusal(user(V))) === null && (await signInRefusal(user(T))) === null, 'an unrelated account was refused');
    const res = await finishSignIn(user(W), 'google', { respond: 'json' });
    assert(res.status === 403 && show(await body(res)) === show({ ok: false, status: 'blocked' }), `finishSignIn ${res.status}`);
    // The converse (M4): a ban of the account by its database id records the Google way's address, so Add email for it is refused
    seed();
    await moderation.banIdentifier({ userId: W }, ADMIN, null);
    const added = await addEmailAs('Web@Gmail.com');
    assert(added.status === 403 && added.body.error === 'blocked' && !DB.signInIdentity.some(i => i.userId === Q && i.kind === 'email'), `Add email for the banned Google address ${added.status} ${show(added.body)}`);
  });

  await check('#5 an unban by the account clears its rows and keys and lets it sign in; an unban by one entry\'s id clears that entry only; an unknown entry is NOT_FOUND; the logs name the user or the entry and the kinds', async () => {
    seed();
    await moderation.banIdentifier({ userId: W }, ADMIN, null);
    await moderation.banIdentifier({ userId: T }, ADMIN, null);
    const off = await moderation.unbanIdentifier({ userId: W }, ADMIN);
    assert(show(off) === show({ kinds: ['google', 'email'], stillBlocked: false }), `kinds ${show(off)}`);
    assert(blockedCount() === 3 && !DB.blockedIdentifier.some(r => r.googleSub === 'g-web-0050' || r.email === 'web@example.com' || r.email === 'web@gmail.com'), `rows ${show(DB.blockedIdentifier)}`);
    assert(!blockedKeys().includes('blocked:google:g-web-0050') && !blockedKeys().includes(mailKey('web@example.com')) && !blockedKeys().includes(mailKey('web@gmail.com')), `keys ${show(blockedKeys())}`);
    assert((await signInRefusal(user(W))) === null, 'W is still refused');
    const phoneRow = DB.blockedIdentifier.find(r => r.whatsappPhone === T_PHONE) as Row;
    const one = await moderation.unbanIdentifier({ entryId: phoneRow.id }, ADMIN);
    assert(show(one) === show({ kinds: ['whatsapp'], stillBlocked: true }) && blockedCount() === 2, `entry ${show(one)} ${show(DB.blockedIdentifier)}`);
    assert(!blockedKeys().includes(`blocked:wa:${T_PHONE}`) && blockedKeys().includes(`blocked:tg:${T_TG}`), `keys ${show(blockedKeys())}`);
    let missing: unknown = null;
    try {
      await moderation.unbanIdentifier({ entryId: 999 }, ADMIN);
    } catch (error) {
      missing = error;
    }
    assert(missing instanceof moderation.BanTargetError && (missing as Row).code === 'NOT_FOUND', `an unknown entry: ${show(missing)}`);
    assert(logs.includes(`[Moderation] Admin ${ADMIN} unbanned user ${W}: google, email`) && logs.includes(`[Moderation] Admin ${ADMIN} unbanned entry ${phoneRow.id}: whatsapp`), `logs ${show(logs)}`);
    // The Google way's address row is its own entry: an unban by its id clears it and its key only
    seed();
    await moderation.banIdentifier({ userId: W }, ADMIN, null);
    const addressRow = DB.blockedIdentifier.find(r => r.email === 'web@gmail.com') as Row;
    const addressOnly = await moderation.unbanIdentifier({ entryId: addressRow.id }, ADMIN);
    assert(show(addressOnly) === show({ kinds: ['email'], stillBlocked: true }) && blockedCount() === 2 && !DB.blockedIdentifier.some(r => r.email === 'web@gmail.com'), `address entry ${show(addressOnly)} ${show(DB.blockedIdentifier)}`);
    assert(show(blockedKeys()) === show(['blocked:google:g-web-0050', mailKey('web@example.com')].sort()), `keys ${show(blockedKeys())}`);
  });

  await check('#6 the list: each entry\'s kind and how it is shown (the Telegram id and the number in full, a Google account by the last 4 of its id, an address masked), and never the Google id or the address itself', async () => {
    seed();
    await moderation.banIdentifier({ userId: W }, ADMIN, 'spam');
    await moderation.banIdentifier({ userId: T }, ADMIN, null);
    const list: Row[] = await moderation.listBlockedIdentifiers();
    const shown = list.map(e => `${e.kind}:${e.shown}`).sort();
    const want = [`email:${maskEmail('t@example.com')}`, `email:${maskEmail('web@example.com')}`, `email:${maskEmail('web@gmail.com')}`, 'google:•••0050', `telegram:${T_TG}`, `whatsapp:${T_PHONE}`].sort();
    assert(show(shown) === show(want), `shown ${show(shown)}`);
    const text = show(list);
    assert(!text.includes('g-web-0050') && !text.includes('web@example.com') && !text.includes('web@gmail.com') && !text.includes('t@example.com'), `the list holds an identifier: ${text}`);
    assert(list.every(e => Object.keys(e).sort().join() === 'bannedBy,bannedReason,createdAt,id,kind,shown'), `entry fields ${show(list.map(e => Object.keys(e)))}`);
  });

  await check('#7 the admin route: Block by user_id works for a browser-only account and answers its kinds; the admin\'s own account is SELF_BAN; no such account is NOT_FOUND; the GET is masked; Unblock by entryId; no target at all is 400', async () => {
    seed();
    const own = await post({ action: 'ban', user_id: ADMIN, reason: 'oops' });
    assert(own.status === 400 && own.body.error === 'SELF_BAN' && blockedCount() === 0, `own ${own.status} ${show(own.body)}`);
    const web = await post({ action: 'ban', user_id: W, reason: 'spam' });
    assert(web.status === 200 && web.body.success === true && show(web.body.kinds) === show(['google', 'email']) && blockedCount() === 3, `web ${web.status} ${show(web.body)}`);
    const nobody = await post({ action: 'ban', user_id: 4242 });
    assert(nobody.status === 404 && nobody.body.error === 'NOT_FOUND', `nobody ${nobody.status} ${show(nobody.body)}`);
    const listed = await blocklistRoute.GET(request('/api/admin/users/blocklist', { initData: adminInit }));
    const entries = (await body(listed)).blocklist as Row[];
    assert(listed.status === 200 && show(entries.map(e => e.kind).sort()) === show(['email', 'email', 'google']) && !show(entries).includes('g-web-0050') && !show(entries).includes('web@example.com') && !show(entries).includes('web@gmail.com'), `GET ${show(entries)}`);
    const google = entries.find(e => e.kind === 'google') as Row;
    const unban = await post({ action: 'unban', entryId: google.id });
    assert(unban.status === 200 && blockedCount() === 2 && DB.blockedIdentifier.every(r => r.email !== null), `unban ${unban.status} ${show(DB.blockedIdentifier)}`);
    const none = await post({ action: 'ban' });
    assert(none.status === 400 && none.body.error !== 'SELF_BAN', `no target ${none.status} ${show(none.body)}`);
  });

  await check('#7b [M4] a ban of a Google-only account records the Google way\'s address (normalised) as an email row too: kinds google and email, a googleSub row and a solo@gmail.com row, its cache key primed, and isIdentifierBlocked answers for the address', async () => {
    seed();
    const result = await moderation.banIdentifier({ userId: G }, ADMIN, 'abuse');
    assert(show(result) === show({ kinds: ['google', 'email'] }), `kinds ${show(result)}`);
    const rows = DB.blockedIdentifier;
    assert(rows.length === 2 && rows.some(r => r.googleSub === 'g-solo-0090' && r.email === null) && rows.some(r => r.email === 'solo@gmail.com' && r.googleSub === null), `rows ${show(rows)}`);
    assert(rows.every(r => r.bannedBy === ADMIN && r.bannedReason === 'abuse'), `rows ${show(rows)}`);
    assert(show(blockedKeys()) === show(['blocked:google:g-solo-0090', mailKey('solo@gmail.com')].sort()), `keys ${show(blockedKeys())}`);
    assert((await moderation.isIdentifierBlocked({ email: 'solo@gmail.com' })) === true, 'the address');
    assert(logs.includes(`[Moderation] Admin ${ADMIN} banned user ${G}: google, email`), `logs ${show(logs)}`);
  });

  const withTurnstile = async (run: () => Promise<void>) => {
    process.env.TURNSTILE_SITE_KEY = '1x00000000000000000000AA';
    process.env.TURNSTILE_SECRET = 'smoke-ban-turnstile-secret-0001';
    try {
      await run();
    } finally {
      delete process.env.TURNSTILE_SITE_KEY;
      delete process.env.TURNSTILE_SECRET;
    }
  };

  await check('#7c [M4] after the banned Google-only account is deleted, its address gets no sign-up code', async () => {
    seed();
    await moderation.banIdentifier({ userId: G }, ADMIN, null);
    hardDelete(G);
    await withTurnstile(async () => {
      const requestRoute = await load('app/api/auth/email/request/route.ts');
      const mailsBefore = mails.length;
      const asked = await requestRoute.POST(request('/api/auth/email/request', { body: { email: ' Solo@Gmail.com ', locale: 'en', token: TURNSTILE_TOKEN } }));
      await drainAfter();
      assert(asked.status === 200 && mails.length === mailsBefore, `the code request ${asked.status}, ${mails.length - mailsBefore} mail(s) sent`);
    });
  });

  await check('#7c2 [M4] after the banned Google-only account is deleted, a sign-up with its address (a new Google sub) answers blocked and makes no account', async () => {
    seed();
    await moderation.banIdentifier({ userId: G }, ADMIN, null);
    hardDelete(G);
    await withTurnstile(async () => {
      const signupRoute = await load('app/api/auth/signup/route.ts');
      // A new Google account with the same address (its own sub is not banned): the address stops it
      const cookie = await flowCookie({ kind: 'signup', way: 'google', subject: 'g-solo-new', address: 'Solo@Gmail.com', locale: 'en' });
      const usersBefore = DB.user.length;
      const signedUp = await signupRoute.POST(request('/api/auth/signup', { body: { name: 'Gina', gender: 'female' }, cookie }));
      assert(signedUp.status === 403 && show(await body(signedUp)) === show({ ok: false, status: 'blocked' }) && DB.user.length === usersBefore, `sign-up ${signedUp.status} users ${usersBefore} -> ${DB.user.length}`);
    });
  });

  await check('#7e [M4] after the banned Google-only account is deleted, Add email for its address answers 403 blocked with no way and no notice', async () => {
    seed();
    await moderation.banIdentifier({ userId: G }, ADMIN, null);
    hardDelete(G);
    const sentBefore = sent.length;
    const added = await addEmailAs('Solo@Gmail.com');
    assert(added.status === 403 && added.body.error === 'blocked' && !DB.signInIdentity.some(i => i.userId === Q && i.kind === 'email') && sent.length === sentBefore, `Add email ${added.status} ${show(added.body)}`);
  });

  await check('#7d [M4] the same address on the Google way and the email way is one email row, not two; a stored Google address FamCal can\'t keep (a non-ASCII local part) adds no row and the ban still succeeds', async () => {
    seed();
    const same = await moderation.banIdentifier({ userId: E }, ADMIN, null);
    assert(show(same) === show({ kinds: ['google', 'email'] }) && blockedCount() === 2 && DB.blockedIdentifier.filter(r => r.email === 'dup@example.com').length === 1, `same address ${show(same)} ${show(DB.blockedIdentifier)}`);
    seed();
    const odd = await moderation.banIdentifier({ userId: N }, ADMIN, null);
    assert(show(odd) === show({ kinds: ['google'] }) && blockedCount() === 1 && DB.blockedIdentifier[0].googleSub === 'g-nonascii-0092' && DB.blockedIdentifier[0].email === null, `non-ASCII ${show(odd)} ${show(DB.blockedIdentifier)}`);
    assert(show(blockedKeys()) === show(['blocked:google:g-nonascii-0092']), `keys ${show(blockedKeys())}`);
  });

  await check('#8u the users list carries unreachableSince (when Telegram, or WhatsApp for someone only there, stopped taking our messages: the Bot blocked tag), as an ISO time or null', async () => {
    seed();
    user(Q).unreachableSince = new Date('2026-11-20T09:00:00.000Z');
    const res = await overridesRoute.GET(request('/api/admin/user-overrides?list=all', { initData: adminInit }));
    const rows = (await body(res)).users as Row[];
    const since = (id: number) => rows.find(r => r.id === id)?.unreachableSince;
    assert(res.status === 200 && since(Q) === '2026-11-20T09:00:00.000Z' && since(T) === null && since(ADMIN) === null, `unreachableSince ${show(rows.map(r => [r.id, r.unreachableSince]))}`);
  });

  await check('#8 the users list carries hasChat (false for an account with no Telegram and no WhatsApp), reachLabel words a row Web, WhatsApp or nothing, and the new admin words exist in en, he and ru', async () => {
    seed();
    const res = await overridesRoute.GET(request('/api/admin/user-overrides?list=all', { initData: adminInit }));
    const rows = (await body(res)).users as Row[];
    const chat = (id: number) => rows.find(r => r.id === id)?.hasChat;
    assert(res.status === 200 && chat(W) === false && chat(V) === false && chat(T) === true && chat(Q) === true && chat(ADMIN) === true, `hasChat ${show(rows.map(r => [r.id, r.hasChat]))}`);
    assert(reachLabel({ telegramId: null, hasChat: false }) === 'users.web' && reachLabel({ telegramId: null, hasChat: true }) === 'users.whatsapp' && reachLabel({ telegramId: 5, hasChat: true }) === null, 'reachLabel');
    for (const locale of ['en', 'he', 'ru']) {
      const admin = JSON.parse(read(`messages/${locale}.json`)).admin;
      for (const key of ['users.web', 'blocked.google', 'blocked.email']) {
        const value: unknown = key.split('.').reduce((o: Row | undefined, k) => o?.[k], admin);
        assert(typeof value === 'string' && value.trim() !== '', `${locale}: admin.${key} is missing`);
      }
      assert(/Google/.test(admin.blocked.intro) && /Google/.test(admin.profile.account.blockBody), `${locale}: the blocked intro and the Block sheet don't name Google`);
    }
  });

  await check('#9 adding a way checks the new way: Add Google with a banned Google account, or with a banned verified address, goes to status=blocked with no way and no notice; an unbanned one is added; Add email\'s right code for a banned address answers 403 blocked with no way', async () => {
    seed();
    await moderation.banIdentifier({ googleSub: 'g-gone-0001' }, ADMIN, null);
    await moderation.banIdentifier({ email: 'gone@example.com' }, ADMIN, null);
    const flow = { kind: 'add-google', state: 's', nonce: 'n', codeVerifier: 'v', locale: 'en', userId: Q };
    const blockedPage = signInPageUrl('en', 'blocked');
    for (const claims of [{ sub: 'g-gone-0001', email: 'other@gmail.com', emailVerified: true }, { sub: 'g-fresh-0080', email: 'Gone@Example.com', emailVerified: true }]) {
      const res = await finishAddGoogle(flow, claims);
      assert(res.headers.get('location') === blockedPage && !DB.signInIdentity.some(i => i.userId === Q), `${claims.sub}: ${res.headers.get('location')}`);
    }
    assert(sent.length === 0, `a refused add sent ${show(sent)}`);
    const fine = await finishAddGoogle(flow, { sub: 'g-fresh-0080', email: 'fresh@gmail.com', emailVerified: true });
    assert(fine.headers.get('location') !== blockedPage && DB.signInIdentity.some(i => i.userId === Q && i.kind === 'google' && i.subject === 'g-fresh-0080'), `fine ${fine.headers.get('location')}`);
    const auth = { initData: initDataFor(Q_TG) };
    const asked = await addRoute.POST(request(`/api/signin-methods/email/add?user_id=${Q_TG}`, { ...auth, body: { email: 'Gone@Example.com' } }));
    assert(asked.status === 200, `add ${asked.status} ${show(await body(asked))}`);
    const code = /\b(\d{6})\b/.exec(JSON.stringify(mails[mails.length - 1]?.body ?? {}))?.[1] ?? '';
    assert(code !== '', 'no code was mailed');
    const sentBefore = sent.length;
    const confirmed = await confirmRoute.POST(request(`/api/signin-methods/email/confirm?user_id=${Q_TG}`, { ...auth, body: { code } }));
    assert(confirmed.status === 403 && (await body(confirmed)).error === 'blocked', `confirm ${confirmed.status} ${show(await body(confirmed))}`);
    assert(!DB.signInIdentity.some(i => i.userId === Q && i.kind === 'email') && sent.length === sentBefore, 'a banned address became a way, or a notice went out');
  });

  await check('#9b a database failure during a ban leaves no failure unhandled, answers 500 and reaches the log and Sentry by its kind only, never the Google id or the address in the error text', async () => {
    seed();
    const real = fakePrisma.blockedIdentifier.upsert;
    fakePrisma.blockedIdentifier.upsert = async () => {
      throw Object.assign(new Error('Invalid prisma.blockedIdentifier.upsert() invocation: email: "web@example.com" googleSub: "g-web-0050"'), { code: 'P1001' });
    };
    // A read that takes a real round trip (here a timer) while a write has already failed would leave that failure with no
    // handler: an unhandled rejection, which ends the server's process. The ban does every read before its transaction.
    const realFind = fakePrisma.signInIdentity.findMany;
    fakePrisma.signInIdentity.findMany = async (...a: unknown[]) => {
      await new Promise(resolve => setTimeout(resolve, 5));
      return (realFind as (...b: unknown[]) => Promise<unknown>)(...a);
    };
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    let res: { status: number; body: Row };
    try {
      res = await post({ action: 'ban', user_id: W });
      await new Promise(resolve => setTimeout(resolve, 20));
    } finally {
      fakePrisma.blockedIdentifier.upsert = real;
      fakePrisma.signInIdentity.findMany = realFind;
      process.off('unhandledRejection', onUnhandled);
    }
    assert(unhandled.length === 0, `a failed write had no handler while a read was pending: ${unhandled.length}`);
    assert(res.status === 500, `status ${res.status} ${show(res.body)}`);
    assert(!everyLog.some(l => l.includes('web@example.com') || l.includes('g-web-0050')), `log leak ${show(everyLog.filter(l => l.includes('web@example.com') || l.includes('g-web-0050')))}`);
    assert(!everyCapture.some(c => show(c).includes('web@example.com') || show(c).includes('g-web-0050')), 'Sentry leak');
    assert(everyCapture.some(c => show(c).includes('P1001')), `the failure was not captured: ${show(everyCapture)}`);
  });

  // ---- A ban suspends, an unban lifts it (spec 2026-12-24 block-suspends §2.1-2.3) ----

  await check('#11 a ban by account suspends it as a block\'s own (who, why, the flag), clears its feature cache and takes its alert entry out at once (a Telegram account with no device); a second ban updates the reason and the date; another account is not suspended', async () => {
    seedAlerts();
    redisStore.set(accessKey(T), '1');
    const result = await moderation.banIdentifier({ userId: T }, ADMIN, 'spam');
    assert(show(result) === show({ kinds: ['telegram', 'whatsapp', 'email'] }), `kinds ${show(result)}`);
    assert(show(suspension(T)) === show({ by: ADMIN, reason: 'spam', block: true }), `T ${show(suspension(T))}`);
    assert(user(T).suspendedAt.getTime() === user(T).sessionsValidAfter.getTime(), 'the suspension and the sign-out are not one moment');
    assert(suspension(Q) === null && suspension(W) === null, 'another account was suspended');
    assert(!redisStore.has(accessKey(T)), 'the feature cache stayed');
    assert(show(alerted()) === show([Q]), `alert entries ${show(alerted())}`);
    user(T).suspendedAt = new Date(0);
    await moderation.banIdentifier({ userId: T }, ADMIN, 'again');
    assert(show(suspension(T)) === show({ by: ADMIN, reason: 'again', block: true }) && user(T).suspendedAt.getTime() > 0, `a second ban ${show(suspension(T))} ${show(user(T).suspendedAt)}`);
  });

  await check('#11b the suspension and the sign-out are one write: when the suspension fails, or the device delete after it, the account is neither suspended nor signed out', async () => {
    const reset = Object.assign(new Error('connection reset (smoke)'), { code: 'P1001' });
    const realUpdate = fakePrisma.user.updateMany;
    const realDelete = fakePrisma.pushDevice.deleteMany;
    for (const failing of ['suspension', 'device delete']) {
      seedAlerts();
      if (failing === 'suspension') fakePrisma.user.updateMany = async (a: Row) => { if (a.data.suspendedAt) throw reset; return realUpdate(a); };
      else fakePrisma.pushDevice.deleteMany = async () => { throw reset; };
      let threw = false;
      try { await moderation.banIdentifier({ userId: T }, ADMIN, null); } catch { threw = true; } finally { fakePrisma.user.updateMany = realUpdate; fakePrisma.pushDevice.deleteMany = realDelete; }
      assert(threw && suspension(T) === null && user(T).sessionsValidAfter === null, `${failing}: threw ${threw}, ${show(suspension(T))} ${show(user(T).sessionsValidAfter)}`);
    }
  });

  await check('#11c a ban is one transaction that writes the accounts first and the blocklist last: the sign-out, the suspension, the devices, the rows; nothing is written outside it; a bare ban nobody holds still writes its row', async () => {
    seedAlerts();
    const inside = await statements(() => moderation.banIdentifier({ userId: T }, ADMIN, 'spam'));
    assert(show(inside) === show(['user.findMany', 'user.updateMany', 'user.updateMany', 'pushDevice.deleteMany', 'blockedIdentifier.upsert', 'blockedIdentifier.upsert', 'blockedIdentifier.upsert']), `inside ${show(inside)}`);
    seed();
    await moderation.banIdentifier({ telegramId: 777000111 }, ADMIN, 'nobody');
    const address = await statements(() => moderation.banIdentifier({ email: 'nobody@example.org' }, ADMIN, 'nobody'));
    assert(!address.includes('user.findMany') && address.at(-1) === 'blockedIdentifier.upsert', `an address with no account: the accounts are read with no condition ${show(address)}`);
    assert(blockedCount() === 2 && !DB.user.some(u => u.suspendedAt || u.sessionsValidAfter), `nobody's ${show(DB.blockedIdentifier)}`);
  });

  await check('#11d a blocklist row that fails to write (the first, or the last) leaves no row and the account untouched: not suspended, not signed out, its alert entry there, no cache key', async () => {
    const real = fakePrisma.blockedIdentifier.upsert;
    for (const failing of [1, 3]) {
      seedAlerts();
      let n = 0;
      fakePrisma.blockedIdentifier.upsert = async (a: Row) => { if (++n === failing) throw Object.assign(new Error('connection reset (smoke)'), { code: 'P1001' }); return real(a); };
      let threw = false;
      try { await moderation.banIdentifier({ userId: T }, ADMIN, null); } catch { threw = true; } finally { fakePrisma.blockedIdentifier.upsert = real; }
      assert(threw && blockedCount() === 0 && suspension(T) === null && user(T).sessionsValidAfter === null, `row ${failing}: threw ${threw}, rows ${blockedCount()}, ${show(suspension(T))} ${show(user(T).sessionsValidAfter)}`);
      assert(show(alerted()) === show([Q, T].sort()) && blockedKeys().length === 0, `row ${failing}: alert entries ${show(alerted())}, keys ${show(blockedKeys())}`);
    }
  });

  await check('#11e a cache key that can\'t be primed does not fail the ban: the rows and the suspension stand, the feature cache and the alert entry were put right before it, the database answers the next check, and the failure is logged and reported by its kind only', async () => {
    seedAlerts();
    redisStore.set(accessKey(T), '1');
    const real = fakeRedis.set;
    let atPrime: unknown = null;
    fakeRedis.set = async (k: string, ...rest: unknown[]) => {
      if (!k.startsWith('blocked:')) return real(k, ...rest);
      atPrime ??= { alerted: alerted(), access: redisStore.has(accessKey(T)) };
      throw Object.assign(new Error(`redis refused SET ${k}`), { code: 'ECONNRESET' });
    };
    const reported = everyCapture.length;
    const lines = logs.length;
    let result: unknown;
    try { result = await moderation.banIdentifier({ userId: T }, ADMIN, 'spam'); } catch (error) { result = `threw ${String(error)}`; } finally { fakeRedis.set = real; }
    assert(show(result) === show({ kinds: ['telegram', 'whatsapp', 'email'] }), `answer ${show(result)}`);
    assert(blockedCount() === 3 && show(suspension(T)) === show({ by: ADMIN, reason: 'spam', block: true }), `rows ${blockedCount()} ${show(suspension(T))}`);
    assert(show(atPrime) === show({ alerted: [Q], access: false }), `when the keys were primed: ${show(atPrime)}`);
    const captures = everyCapture.slice(reported);
    assert(captures.length === 1 && show(captures[0]).includes('ECONNRESET') && !show(captures[0]).includes('blocked:'), `captures ${show(captures)}`);
    assert(logs.slice(lines).filter(l => l.includes('cache') && l.includes('ECONNRESET')).length === 1 && logs.slice(lines).includes(`[Moderation] Admin ${ADMIN} banned user ${T}: telegram, whatsapp, email`), `logs ${show(logs.slice(lines))}`);
    assert((await moderation.isIdentifierBlocked({ whatsappPhone: T_PHONE })) === true, 'the database did not answer');
  });

  await check('#11f an alerts cache that can\'t be read is left as it was by a suspension and an unsuspension: nobody else loses their entry', async () => {
    seedAlerts();
    const real = fakeRedis.get;
    fakeRedis.get = async (k: string) => { if (k === REDIS_KEYS.REMINDER_USERS) throw new Error('redis read failed (smoke)'); return real(k); };
    try {
      await moderation.suspendUser(T, ADMIN, null);
      assert(show(alerted()) === show([Q, T].sort()), `after the suspension ${show(alerted())}`);
      await moderation.unsuspendUser(T, ADMIN);
      assert(show(alerted()) === show([Q, T].sort()), `after the unsuspension ${show(alerted())}`);
    } finally { fakeRedis.get = real; }
  });

  await check('#12 an admin\'s own suspension is kept through a ban and an unban; an admin who suspends an account a ban has suspended makes it their own, which outlives the unban', async () => {
    seedAlerts();
    await moderation.suspendUser(T, ADMIN, 'mine');
    const at = user(T).suspendedAt.getTime();
    await moderation.banIdentifier({ userId: T }, ADMIN + 1, 'spam');
    assert(show(suspension(T)) === show({ by: ADMIN, reason: 'mine', block: false }) && user(T).suspendedAt.getTime() === at, `after the ban ${show(suspension(T))}`);
    const off = await moderation.unbanIdentifier({ userId: T }, ADMIN);
    assert(off.stillBlocked === false && blockedCount() === 0 && show(suspension(T)) === show({ by: ADMIN, reason: 'mine', block: false }), `after the unban ${show(off)} ${show(suspension(T))}`);
    assert(show(alerted()) === show([Q]), `alert entries ${show(alerted())}`);
    seedAlerts();
    await moderation.banIdentifier({ userId: T }, ADMIN, 'spam');
    await moderation.suspendUser(T, ADMIN, 'mine');
    await moderation.unbanIdentifier({ userId: T }, ADMIN);
    assert(show(suspension(T)) === show({ by: ADMIN, reason: 'mine', block: false }), `an own suspension after a ban ${show(suspension(T))}`);
  });

  await check('#13 an unban by account lifts a block\'s suspension (every field of it), clears the feature cache and puts the alert entry back at once; its web sessions stay ended; one line says it by user id', async () => {
    seedAlerts();
    await moderation.banIdentifier({ userId: T }, ADMIN, 'spam');
    await moderation.banIdentifier({ userId: Q }, ADMIN, 'spam');
    redisStore.set(accessKey(T), '1');
    const before = logs.length;
    const off = await moderation.unbanIdentifier({ userId: T }, ADMIN);
    assert(show(off) === show({ kinds: ['telegram', 'whatsapp', 'email'], stillBlocked: false }), `answer ${show(off)}`);
    assert(suspension(T) === null, `T ${show(suspension(T))}`);
    assert(show(suspension(Q)) === show({ by: ADMIN, reason: 'spam', block: true }), `Q ${show(suspension(Q))}`);
    assert(user(T).sessionsValidAfter instanceof Date && !redisStore.has(accessKey(T)), 'the sessions came back, or the feature cache stayed');
    assert(show(alerted()) === show([T]), `alert entries ${show(alerted())}`);
    assert(logs.slice(before).filter(l => l === `[Moderation] User ${T} unsuspended: nothing of theirs is blocked any more`).length === 1, `logs ${show(logs.slice(before))}`);
  });

  await check('#14 unbanning one of an account\'s entries leaves it suspended and says stillBlocked (in the route\'s answer too), however many are left; the last one lifts the suspension', async () => {
    seedAlerts();
    await moderation.banIdentifier({ userId: T }, ADMIN, 'spam');
    const entry = (pred: (r: Row) => boolean): number => (DB.blockedIdentifier.find(pred) as Row).id;
    const phone = await post({ action: 'unban', entryId: entry(r => r.whatsappPhone === T_PHONE) });
    assert(phone.status === 200 && phone.body.stillBlocked === true && show(suspension(T)) === show({ by: ADMIN, reason: 'spam', block: true }), `the phone ${show(phone)} ${show(suspension(T))}`);
    const tg = await moderation.unbanIdentifier({ telegramId: T_TG }, ADMIN);
    assert(tg.stillBlocked === true && user(T).suspendedAt instanceof Date && show(alerted()) === show([Q]), `the Telegram id ${show(tg)}`);
    const mail = await post({ action: 'unban', entryId: entry(r => r.email === 't@example.com') });
    assert(mail.status === 200 && mail.body.stillBlocked === false && suspension(T) === null && show(alerted()) === show([Q, T].sort()), `the address ${show(mail)} ${show(suspension(T))} ${show(alerted())}`);
    // The address of a Google way counts as the account's own too, in the form the list keeps it
    seed();
    await moderation.banIdentifier({ userId: G }, ADMIN, null);
    const google = await moderation.unbanIdentifier({ googleSub: 'g-solo-0090' }, ADMIN);
    assert(google.stillBlocked === true && user(G).suspendedAt instanceof Date, `the Google account ${show(google)}`);
    const address = await moderation.unbanIdentifier({ email: 'solo@gmail.com' }, ADMIN);
    assert(address.stillBlocked === false && suspension(G) === null, `the Google address ${show(address)} ${show(suspension(G))}`);
  });

  await check('#14b stillBlocked is about the entry\'s own account: an entry of nobody answers false while another account is still blocked; an account an admin suspended answers true while something of theirs is on the list, and keeps that suspension; one banned before bans suspended (not suspended) answers false', async () => {
    seed();
    await moderation.banIdentifier({ userId: T }, ADMIN, null);
    await moderation.banIdentifier({ telegramId: 777000111 }, ADMIN, null);
    const nobody = await moderation.unbanIdentifier({ telegramId: 777000111 }, ADMIN);
    assert(nobody.stillBlocked === false && user(T).suspendedAt instanceof Date, `nobody's ${show(nobody)}`);
    await moderation.suspendUser(W, ADMIN, 'mine');
    await moderation.banIdentifier({ userId: W }, ADMIN, null);
    const own = await moderation.unbanIdentifier({ googleSub: 'g-web-0050' }, ADMIN);
    assert(own.stillBlocked === true && show(suspension(W)) === show({ by: ADMIN, reason: 'mine', block: false }), `an admin's own suspension ${show(own)}`);
    // Its Google way's address too, which no way of anyone names as such
    const address = await moderation.unbanIdentifier({ email: 'web@gmail.com' }, ADMIN);
    assert(address.stillBlocked === true, `its Google address ${show(address)}`);
    const rest = await moderation.unbanIdentifier({ userId: W }, ADMIN);
    assert(rest.stillBlocked === false && show(suspension(W)) === show({ by: ADMIN, reason: 'mine', block: false }), `with nothing left ${show(rest)} ${show(suspension(W))}`);
    seed();
    await moderation.banIdentifier({ userId: T }, ADMIN, null);
    Object.assign(user(T), { suspendedAt: null, suspendedBy: null, suspendedReason: null, suspendedByBlock: false });
    const before = await moderation.unbanIdentifier({ telegramId: T_TG }, ADMIN);
    assert(before.stillBlocked === false && suspension(T) === null, `banned before bans suspended ${show(before)}`);
  });

  await check('#14c an unban writes the accounts first, then deletes the rows, then looks for what is left and lifts, all in one transaction', async () => {
    seed();
    await moderation.banIdentifier({ userId: T }, ADMIN, null);
    const inside = await statements(() => moderation.unbanIdentifier({ userId: T }, ADMIN));
    assert(show(inside) === show(['user.updateMany', 'user.findMany', 'blockedIdentifier.deleteMany', 'blockedIdentifier.findFirst', 'user.updateMany']), `inside ${show(inside)}`);
    assert(suspension(T) === null && blockedCount() === 0, `T ${show(suspension(T))}`);
  });

  await check('#14d a block that commits while an unblock of the same account is on its way (after it read who is suspended, before its transaction) is not left as a suspension with no entry behind it, whatever the unblock names', async () => {
    const P = 94; // WhatsApp only
    const P_PHONE = '+972500000094';
    const cases: [string, number, (entryId: number) => Row][] = [
      ['the account', T, () => ({ userId: T })],
      ['an entry', Q, (entryId) => ({ entryId })],
      ['the Telegram id', Q, () => ({ telegramId: Q_TG })],
      ['the number', P, () => ({ whatsappPhone: P_PHONE })],
      ['the Google account', N, () => ({ googleSub: 'g-nonascii-0092' })],
      ['the address', V, () => ({ email: 'v@example.com' })],
    ];
    for (const [what, id, target] of cases) {
      seed();
      DB.user.push(baseUser({ id: P, name: 'Pia', whatsappPhone: P_PHONE, messagingPlatform: 'whatsapp' }));
      // Banned before bans suspended: on the list, and not suspended when the unblock looks
      await moderation.banIdentifier({ userId: id }, ADMIN, null);
      Object.assign(user(id), { suspendedAt: null, suspendedBy: null, suspendedReason: null, suspendedByBlock: false });
      const real = fakeRedis.del;
      // The first delete of the cache keys sits between the unblock's reads and its transaction
      fakeRedis.del = async (...keys: unknown[]) => {
        fakeRedis.del = real;
        await moderation.banIdentifier({ userId: id }, ADMIN + 1, 'again');
        return real(...keys);
      };
      try { await moderation.unbanIdentifier(target(DB.blockedIdentifier[0].id), ADMIN); } finally { fakeRedis.del = real; }
      assert(blockedCount() === 0 && suspension(id) === null, `${what}: rows ${blockedCount()}, ${show(suspension(id))}`);
    }
  });

  await check('#15 the account whose sign-in email is only the banned account\'s Google address is signed out and not suspended, and its alert entry is synced; a bare ban suspends the account that holds the identifier (Telegram id, number, Google account, address)', async () => {
    seedAlerts();
    DB.user.push(baseUser({ id: B, name: 'Bea', telegramId: BigInt(930000093), remindersEnabled: true }));
    DB.signInIdentity.push(identityRow({ userId: B, kind: 'email', subject: 'web@gmail.com', address: 'web@gmail.com' }));
    await moderation.banIdentifier({ userId: W }, ADMIN, 'spam');
    assert(user(B).sessionsValidAfter instanceof Date && suspension(B) === null, `B ${show(suspension(B))}`);
    assert(show(suspension(W)) === show({ by: ADMIN, reason: 'spam', block: true }), `W ${show(suspension(W))}`);
    assert(alerted().includes(B), `B's alert entry was not synced: ${show(alerted())}`);
    for (const [target, id] of [[{ telegramId: Q_TG }, Q], [{ whatsappPhone: T_PHONE }, T], [{ googleSub: 'g-web-0050' }, W], [{ email: 'v@example.com' }, V]] as const) {
      seedAlerts();
      await moderation.banIdentifier(target, ADMIN, 'bare');
      assert(show(suspension(id)) === show({ by: ADMIN, reason: 'bare', block: true }), `${show(target)}: ${show(suspension(id))}`);
      assert(DB.user.filter(u => u.suspendedAt).length === 1 && !alerted().includes(id), `${show(target)}: ${show(DB.user.filter(u => u.suspendedAt).map(u => u.id))}, alert entries ${show(alerted())}`);
    }
  });

  await check('#16 Unsuspend of a blocked account answers 409 BLOCKED and changes nothing, whoever suspended it; once it is unblocked an admin\'s own suspension is lifted by Unsuspend, the flag and the alert entry with it', async () => {
    seedAlerts();
    await moderation.banIdentifier({ userId: T }, ADMIN, 'spam');
    const refused = await moderate({ action: 'unsuspend', user_id: T });
    assert(refused.status === 409 && show(refused.body) === show({ error: 'BLOCKED' }), `a block's ${refused.status} ${show(refused.body)}`);
    assert(show(suspension(T)) === show({ by: ADMIN, reason: 'spam', block: true }) && blockedCount() === 3 && show(alerted()) === show([Q]), `changed ${show(suspension(T))} ${show(alerted())}`);
    await moderation.unbanIdentifier({ userId: T }, ADMIN);
    await moderate({ action: 'suspend', user_id: T, reason: 'mine' });
    await moderation.banIdentifier({ telegramId: T_TG }, ADMIN, null);
    const own = await moderate({ action: 'unsuspend', user_id: T });
    assert(own.status === 409 && show(suspension(T)) === show({ by: ADMIN, reason: 'mine', block: false }), `an own suspension ${own.status} ${show(suspension(T))}`);
    await moderation.unbanIdentifier({ userId: T }, ADMIN);
    const fine = await moderate({ action: 'unsuspend', user_id: T });
    assert(fine.status === 200 && suspension(T) === null && show(alerted()) === show([T, Q].sort()), `after the unban ${fine.status} ${show(suspension(T))} ${show(alerted())}`);
  });

  await check('#16b Unsuspend writes the account\'s row first and then reads the blocklist, in one transaction: a block that committed while it waited is seen, the answer is 409 BLOCKED and the write is undone; a database failure is a failure (500), not "blocked"', async () => {
    seedAlerts();
    await moderation.suspendUser(T, ADMIN, 'mine');
    const inside = await statements(() => moderation.unsuspendUser(T, ADMIN));
    assert(show(inside) === show(['user.update', 'blockedIdentifier.findFirst']), `inside ${show(inside)}`);
    await moderation.suspendUser(T, ADMIN, 'mine');
    const real = fakePrisma.user.update;
    // The block's rows commit while the update waits for the account's row
    fakePrisma.user.update = async (a: Row) => {
      DB.blockedIdentifier.push({ id: 1, telegramId: null, whatsappPhone: T_PHONE, googleSub: null, email: null, bannedBy: ADMIN, bannedReason: null, createdAt: new Date() });
      return real(a);
    };
    let res: { status: number; body: Row };
    try { res = await moderate({ action: 'unsuspend', user_id: T }); } finally { fakePrisma.user.update = real; }
    assert(res.status === 409 && res.body.error === 'BLOCKED' && show(suspension(T)) === show({ by: ADMIN, reason: 'mine', block: false }), `${res.status} ${show(res.body)} ${show(suspension(T))}`);
    assert(show(alerted()) === show([Q]), `alert entries ${show(alerted())}`);
    fakePrisma.user.update = async () => { throw Object.assign(new Error('connection reset (smoke)'), { code: 'P1001' }); };
    try { res = await moderate({ action: 'unsuspend', user_id: T }); } finally { fakePrisma.user.update = real; }
    assert(res.status === 500 && res.body.error !== 'BLOCKED', `a database failure ${res.status} ${show(res.body)}`);
  });

  await check('#17 an unban by account whose rows are already gone (a run that died in between) still lifts the suspension; Unsuspend lifts it too, the flag with it', async () => {
    seedAlerts();
    await moderation.banIdentifier({ userId: T }, ADMIN, 'spam');
    DB.blockedIdentifier = [];
    const off = await post({ action: 'unban', user_id: T });
    assert(off.status === 200 && off.body.stillBlocked === false && suspension(T) === null && alerted().includes(T), `unban ${show(off)} ${show(suspension(T))}`);
    await moderation.banIdentifier({ userId: T }, ADMIN, 'spam');
    DB.blockedIdentifier = [];
    const direct = await moderate({ action: 'unsuspend', user_id: T });
    assert(direct.status === 200 && suspension(T) === null, `unsuspend ${show(direct)} ${show(suspension(T))}`);
  });

  await check('#18 an unban is one write: when the suspension can\'t be lifted the rows stay, so the retry works', async () => {
    seedAlerts();
    await moderation.banIdentifier({ userId: T }, ADMIN, 'spam');
    const real = fakePrisma.user.updateMany;
    fakePrisma.user.updateMany = async () => { throw Object.assign(new Error('connection reset (smoke)'), { code: 'P1001' }); };
    let threw = false;
    try { await moderation.unbanIdentifier({ userId: T }, ADMIN); } catch { threw = true; } finally { fakePrisma.user.updateMany = real; }
    assert(threw && blockedCount() === 3 && user(T).suspendedAt instanceof Date, `threw ${threw}, rows ${blockedCount()}`);
    await moderation.unbanIdentifier({ userId: T }, ADMIN);
    assert(blockedCount() === 0 && suspension(T) === null, `the retry ${show(suspension(T))}`);
  });

  await check('#19 accountBlock and the profile\'s blocked: null with nothing blocked, else the oldest entry\'s date and reason, read from the database (a stale cache key does not count), for a Google way\'s address too', async () => {
    seed();
    redisStore.set(`blocked:tg:${T_TG}`, '1');
    assert((await moderation.accountBlock(T)) === null && (await profileBlocked(T)) === null, `nothing blocked ${show(await moderation.accountBlock(T))}`);
    await moderation.banIdentifier({ userId: T }, ADMIN, 'newer');
    const old = DB.blockedIdentifier.find(r => r.whatsappPhone === T_PHONE) as Row;
    Object.assign(old, { createdAt: new Date('2026-12-01T08:00:00.000Z'), bannedReason: 'older' });
    const block = await moderation.accountBlock(T);
    assert(show(block) === show({ at: new Date('2026-12-01T08:00:00.000Z'), reason: 'older' }) && block.at instanceof Date, `block ${show(block)}`);
    assert(show(await profileBlocked(T)) === show({ at: '2026-12-01T08:00:00.000Z', reason: 'older' }), `profile ${show(await profileBlocked(T))}`);
    await moderation.banIdentifier({ email: 'solo@gmail.com' }, ADMIN, null);
    assert(show(((await profileBlocked(G)) as Row | null)?.reason) === 'null' && (await profileBlocked(V)) === null, `the Google address ${show(await profileBlocked(G))}, another ${show(await profileBlocked(V))}`);
  });

  await check('#10 no log line or Sentry report of the run holds an identifier or a name, and user-moderation prints no argument object', () => {
    const leaks = everyLog.filter(l => VALUES.some(v => l.includes(v)));
    assert(leaks.length === 0, `log leaks ${show(leaks)}`);
    const reported = everyCapture.filter(c => VALUES.some(v => show(c).includes(v)));
    assert(reported.length === 0, `Sentry leaks ${show(reported)}`);
    assert(!/console\.\w+\([^\n]*,\s*(args|target)\s*\)/.test(read('src/lib/user-moderation.ts')), 'a console line in user-moderation prints the ban\'s arguments');
  });

  report();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
