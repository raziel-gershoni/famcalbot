// Smoke test: the server sends Sentry error events and nothing else (the Privacy Policy says error reports;
// src/lib/sentry-errors-only.ts). smoke-sentry-scrub.ts reads the init options; this one runs them. The real
// sentry.server.config.ts runs on the real SDK, with a fake DSN, a release (as on Railway: the SDK's sessions need one)
// and a transport that records every envelope instead of sending it. A loopback server answers three requests; the
// last makes an outgoing request, puts a person on the scope and captures an error, as a route does. A fourth posts
// { email, code } to a sign-in path with a code, a state and an email in its query and fails (#3). A fifth is Meta's: a
// refused WhatsApp send, posted to /api/webhook with Meta's User-Agent and handled by the real webhook handler (#4). Then the SDK
// flushes, the process says it is about to exit (when the process session would end), and it flushes again. Every
// envelope item must be an error event: no transaction, no session, no session aggregate, no client report.
//
// No network beyond 127.0.0.1. Fails on the configs before 2026-10-31 (a process session and a request aggregate).
//
// Run: npx tsx scripts/smoke-sentry-envelopes.ts

import http from 'http';
import path from 'path';
import { createRequire } from 'module';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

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

const show = (value: unknown) => JSON.stringify(value);

/** A sign-in's secrets (#3). */
const SIGNIN = { email: 'dana@example.test', otp: '493817', code: '4-0AVG7fiQ-oauth-code', state: 'st-9f8e7d6c5b4a' };

/**
 * Sentry's inbound "web crawlers" filter, on for this project: Sentry drops, uncounted as an error, an event whose
 * request.headers User-Agent matches it (relay-filter/src/web_crawlers.rs in getsentry/relay; the patterns a request of
 * ours can meet). Meta calls the webhook as "facebookexternalua", so until 2026-12-23 every report made while handling a
 * WhatsApp webhook was dropped there (the hourly counts of `web-crawlers` drops and of refusals logged were the same).
 */
const SENTRY_CRAWLER = /Googlebot|BingBot|facebook|meta-|bots?([/\s);]|$)|spider([/\s);]|$)|Slack/i;
const META_UA = 'facebookexternalua';
const userAgentOf = (event: Row): string | undefined =>
  Object.entries((event.request?.headers ?? {}) as Record<string, string>).find(([name]) => name.toLowerCase() === 'user-agent')?.[1];

// ---- the real @sentry/nextjs, its init given a fake DSN, a release and a recording transport ----

/** Every envelope the SDK sent: [headers, [[itemHeader, payload], ...]]. */
const envelopes: Row[][] = [];
const transport = () => ({
  send: async (envelope: Row[]) => {
    envelopes.push(envelope);
    return { statusCode: 200 };
  },
  flush: async () => true,
});
const sentryEntry = nodeRequire.resolve('@sentry/nextjs');
const real = nodeRequire('@sentry/nextjs') as Row;
const Module = nodeRequire('module');
const wrapped = new Proxy(real, {
  get(target, prop) {
    if (prop === 'init') return (options: Row) => real.init({ ...options, dsn: 'https://public@o1.ingest.sentry.io/1', release: 'smoke-release', enabled: true, transport });
    return target[prop as string];
  },
});
const sentryStub = new Module(sentryEntry);
Object.assign(sentryStub, { filename: sentryEntry, loaded: true, exports: wrapped });
Module._cache[sentryEntry] = sentryStub;

// @hebcal/core ships ESM only and tsx compiles the smokes to CommonJS (scripts/lib/site-harness.ts does the same)
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request: string, ...rest: unknown[]) {
  if (request === '@hebcal/core') return path.join(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, ...rest);
};
// The one lookup the refusal's handler makes: who the message was for
const userServiceFile = path.join(ROOT, 'src/services/user-service.ts');
const userService = new Module(userServiceFile);
Object.assign(userService, { filename: userServiceFile, loaded: true, exports: { getUserByWhatsAppId: async () => ({ id: 7 }) } });
Module._cache[userServiceFile] = userService;

async function main() {
  await import(path.join(ROOT, 'sentry.server.config.ts'));
  const client = real.getClient();

  await check('#1 the server config initialised the real SDK through the recording transport', async () => {
    assert(client, 'no Sentry client');
    const names = (client.getOptions().integrations as Row[]).map((i) => i.name);
    assert(names.includes('Http') && !names.includes('ProcessSession'), `integrations ${show(names)}`);
  });

  const { handleWhatsAppWebhook } = (await import(path.join(ROOT, 'src/services/webhook-handlers.ts'))) as Row;

  // Three requests, the last one failing as a route does: an outgoing request, the person on the scope, an error
  const server = http.createServer(async (req, res) => {
    if (req.url === '/api/webhook') {
      let body = '';
      for await (const chunk of req) body += chunk;
      await handleWhatsAppWebhook({ body: JSON.parse(body) }, { status: () => ({ json: () => undefined }) });
    } else if (req.url?.startsWith('/signin-fails')) {
      // A sign-in route that fails after reading its body: its email and code must not reach the event (#3)
      for await (const _chunk of req) { /* read the body, as a route does */ }
      real.captureException(new Error('smoke: a sign-in route failed'));
    } else if (req.url?.startsWith('/fails')) {
      await fetch(`http://127.0.0.1:${(server.address() as Row).port}/inner`).then((r) => r.text());
      real.setUser({ id: '424242', username: 'someone' });
      real.captureException(new Error('smoke: a route failed'));
    }
    res.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as Row).port;
  const get = (route: string, headers: Record<string, string> = {}) => new Promise<void>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: route, headers }, (res) => { res.resume(); res.on('end', resolve); }).on('error', reject);
  });
  await get('/fine?x=1');
  await get('/fine');
  await get('/fails?initData=zzz', { 'user-agent': 'Googlebot/2.1' });
  await new Promise<void>((resolve, reject) => {
    const post = http.request({ host: '127.0.0.1', port, method: 'POST', path: `/signin-fails?user_id=9&code=${SIGNIN.code}&state=${SIGNIN.state}&email=${encodeURIComponent(SIGNIN.email)}`, headers: { 'content-type': 'application/json' } },
      (res) => { res.resume(); res.on('end', resolve); });
    post.on('error', reject);
    post.end(JSON.stringify({ email: SIGNIN.email, code: SIGNIN.otp, locale: 'he' }));
  });
  await new Promise<void>((resolve, reject) => {
    const post = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/webhook', headers: { 'content-type': 'application/json', 'user-agent': META_UA } },
      (res) => { res.resume(); res.on('end', resolve); });
    post.on('error', reject);
    post.end(JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { statuses: [
      { id: 'wamid.none', status: 'failed', recipient_id: 'IL.none', timestamp: '1', errors: [{ code: 131049, title: 'Not delivered' }] },
    ] } }] }] }));
  });
  server.close();
  await real.flush(3000);
  process.emit('beforeExit', 0);
  await real.flush(3000);

  await check('#2 only error events left the SDK, and the error did', async () => {
    const types = envelopes.flatMap((envelope) => (envelope[1] as Row[][]).map((item) => item[0].type as string));
    assert(types.includes('event'), `no error event recorded: ${show(types)}`);
    const others = types.filter((type) => type !== 'event');
    assert(others.length === 0, `envelope items other than error events: ${show(types)}`);
  });

  await check('#3 a sign-in request posting { email, code } (and code, state, email in its query) that fails reaches Sentry without any of them; the rest of its URL kept', async () => {
    const events = envelopes.flatMap((envelope) => (envelope[1] as Row[][]).filter((item) => item[0].type === 'event').map((item) => item[1] as Row));
    const signin = events.find((event) => event.exception?.values?.[0]?.value === 'smoke: a sign-in route failed');
    assert(signin, `no sign-in error event: ${events.length} events`);
    // The request before it put a person on its own scope (verifyUserAuth does): they are not on this one's
    assert(!signin.user?.id, `another request's person is on the event: ${show(signin.user)}`);
    // Without the stack frames: their context lines are this file's own source
    const text = show({ ...signin, exception: { values: (signin.exception.values as Row[]).map(({ stacktrace: _frames, ...rest }) => rest) } });
    const found = [['the email', SIGNIN.email], ['the email (encoded)', encodeURIComponent(SIGNIN.email)], ['the OAuth code', SIGNIN.code], ['the state', SIGNIN.state], ['the email code', `"code":"${SIGNIN.otp}"`]]
      .filter(([, secret]) => text.includes(secret)).map(([name]) => name);
    assert(found.length === 0, `in the event: ${found.join(', ')}: ${text.slice(0, 600)}`);
    assert(String(signin.request?.url ?? '').includes('/signin-fails?user_id=[scrubbed]&code=[scrubbed]'), `request.url ${signin.request?.url}`);
  });

  const sentEvents = () => envelopes.flatMap((envelope) => (envelope[1] as Row[][]).filter((item) => item[0].type === 'event').map((item) => item[1] as Row));

  await check('#4 a WhatsApp refusal reported while handling Meta\'s webhook leaves as a warning with its context and user id, and without Meta\'s User-Agent, for which Sentry\'s web-crawlers filter would drop it', () => {
    assert(SENTRY_CRAWLER.test(META_UA), 'the fixture\'s User-Agent should be one the filter drops');
    const refusal = sentEvents().find((event) => event.tags?.context === 'whatsapp-status-failed');
    assert(refusal, `no refusal event: ${show(sentEvents().map((event) => event.tags))}`);
    assert(refusal.level === 'warning' && refusal.tags.user_id === '7' && refusal.extra?.error_code === 131049, `the event: ${show([refusal.level, refusal.tags, refusal.extra])}`);
    assert(String(refusal.request?.url).endsWith('/api/webhook'), `request.url ${refusal.request?.url}`);
    assert(!SENTRY_CRAWLER.test(userAgentOf(refusal) ?? ''), `Sentry drops the event as a web crawler's: User-Agent ${userAgentOf(refusal)}`);
  });

  await check('#5 any other request keeps its User-Agent, so an error a real crawler causes on a page is still filtered', () => {
    const page = sentEvents().find((event) => event.exception?.values?.[0]?.value === 'smoke: a route failed');
    assert(userAgentOf(page ?? {}) === 'Googlebot/2.1', `User-Agent ${userAgentOf(page ?? {})}`);
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
