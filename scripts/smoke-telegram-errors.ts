// Smoke test: every reader of a failed Bot API call reads node-telegram-bot-api 2.x's errors through the one helper,
// telegramErrorInfo (src/lib/telegram-errors.ts), and gets for each failure what it got under 0.66: the guest answer's
// retry verdict, the refund's refusal, the guest answer's log words and "already answered", the reminder pass's "try
// again on a later tick", the blocked-user flag and the reason stored with it (without 2.x's "403: " prefix), and the
// edits' "message is not modified" / "message to edit not found" checks (telegramRefusalSays). And connectionNeverOpened,
// the proof the client's own retry asks for: true only when every failure under fetch's error is one of opening the
// connection (the shapes are the ones Node 22, 24 and 26 gave for real local failures, 2026-12-23), or when undici itself
// published the very error as a connection that failed before it was ready (undici:client:connectError).
//
// The failures are the library's own classes (scripts/lib/fake-telegram.ts). Nothing is faked but the env (fake values
// from ci-smokes); no DB, Redis or network.
//
// Run: npx tsx scripts/smoke-telegram-errors.ts

import diagnostics from 'node:diagnostics_channel';
import Module from 'node:module';
import path from 'node:path';
import { nodeFailure, tgFetchFailed, tgNoAnswer, tgRefused, tgServerPage, tgUnreadable } from './lib/fake-telegram';

// @hebcal/core is ESM-only and tsx loads src/ as CommonJS: the reminder pass and the guest answer read its ESM build.
const ModuleInternals = Module as unknown as { _resolveFilename: (request: string, parent: unknown, isMain: boolean) => string };
const resolveFilename = ModuleInternals._resolveFilename;
ModuleInternals._resolveFilename = function (request, parent, isMain) {
  if (request === '@hebcal/core') return path.resolve(__dirname, '../node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, parent, isMain);
};

type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];

function check(name: string, fn: () => void) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, reason: err instanceof Error ? err.message : String(err) });
  }
}

function assert(cond: boolean, message: string): void {
  if (!cond) throw new Error(message);
}

const show = (value: unknown) => JSON.stringify(value);

/** One row of the table: what each reader says of one failure (undefined: not asked of this row). */
interface Row {
  label: string;
  error: Error;
  info: unknown;
  verdict: unknown;
  refusal: string | null;
  refusalText?: string;
  alreadyAnswered: boolean;
  passing: boolean;
  unreachable: boolean;
  described: string;
}

async function main() {
  const { connectionNeverOpened, telegramErrorInfo, telegramRefusalSays } = await import('../src/lib/telegram-errors');
  const { createTelegramApi } = await import('../src/services/telegram/bot');
  const { telegramRetryVerdict } = await import('../src/services/messaging/telegram-adapter');
  const { telegramRefusal } = await import('../src/services/admin-refund');
  const { refusalText, alreadyAnswered } = await import('../src/services/ask-in-chat/handler');
  const { isPassingFailure } = await import('../src/services/native-reminders/pass');
  const { isUnreachableError, describeDeliveryError } = await import('../src/lib/delivery-errors');

  const noAnswer = tgNoAnswer();
  const serverPage = tgServerPage(502);
  const unreadable = tgUnreadable();
  const flattened = new Error('ETELEGRAM: 403 Forbidden: bot was blocked by the user');

  const rows: Row[] = [
    {
      label: '400 query is too old', error: tgRefused(400, 'Bad Request: query is too old'),
      info: { kind: 'refused', status: 400, description: 'Bad Request: query is too old', retryAfterMs: null },
      verdict: { retry: false }, refusal: 'Bad Request: query is too old', refusalText: 'HTTP 400 Bad Request: query is too old',
      alreadyAnswered: false, passing: false, unreachable: false, described: 'Bad Request: query is too old',
    },
    {
      label: '400 query has already been answered', error: tgRefused(400, 'Bad Request: query has already been answered'),
      info: { kind: 'refused', status: 400, description: 'Bad Request: query has already been answered', retryAfterMs: null },
      verdict: { retry: false }, refusal: 'Bad Request: query has already been answered', refusalText: 'HTTP 400 Bad Request: query has already been answered',
      alreadyAnswered: true, passing: false, unreachable: false, described: 'Bad Request: query has already been answered',
    },
    {
      label: '403 bot was blocked by the user', error: tgRefused(403, 'Forbidden: bot was blocked by the user'),
      info: { kind: 'refused', status: 403, description: 'Forbidden: bot was blocked by the user', retryAfterMs: null },
      verdict: { retry: false }, refusal: 'Forbidden: bot was blocked by the user', refusalText: 'HTTP 403 Forbidden: bot was blocked by the user',
      alreadyAnswered: false, passing: false, unreachable: true, described: 'Forbidden: bot was blocked by the user',
    },
    {
      label: '403 with words not known to mean blocked', error: tgRefused(403, 'Forbidden: something new'),
      info: { kind: 'refused', status: 403, description: 'Forbidden: something new', retryAfterMs: null },
      verdict: { retry: false }, refusal: 'Forbidden: something new',
      alreadyAnswered: false, passing: false, unreachable: false, described: 'Forbidden: something new',
    },
    {
      label: '429 retry after 3', error: tgRefused(429, 'Too Many Requests: retry after 3', 3),
      info: { kind: 'refused', status: 429, description: 'Too Many Requests: retry after 3', retryAfterMs: 3000 },
      verdict: { retry: true, askedMs: 3000 }, refusal: null, refusalText: 'HTTP 429 Too Many Requests: retry after 3',
      alreadyAnswered: false, passing: true, unreachable: false, described: 'Too Many Requests: retry after 3',
    },
    {
      label: '500 Internal Server Error (Telegram\'s JSON)', error: tgRefused(500, 'Internal Server Error'),
      info: { kind: 'refused', status: 500, description: 'Internal Server Error', retryAfterMs: null },
      verdict: { retry: true }, refusal: null, refusalText: 'HTTP 500 Internal Server Error',
      alreadyAnswered: false, passing: true, unreachable: false, described: 'Internal Server Error',
    },
    {
      label: 'no answer (fetch threw)', error: noAnswer,
      info: { kind: 'no-answer', code: 'EFETCH' },
      verdict: { retry: true }, refusal: null, refusalText: 'no answer (EFETCH)',
      alreadyAnswered: false, passing: true, unreachable: false, described: noAnswer.message,
    },
    {
      label: 'a gateway\'s HTML 502 (now EFETCH, still retried)', error: serverPage,
      info: { kind: 'no-answer', code: 'EFETCH' },
      verdict: { retry: true }, refusal: null, refusalText: 'no answer (EFETCH)',
      alreadyAnswered: false, passing: true, unreachable: false, described: serverPage.message,
    },
    {
      label: 'an answer under 500 that is not JSON (EPARSE: no status in 2.x, so the guest answer no longer retries it)', error: unreadable,
      info: { kind: 'unreadable', code: 'EPARSE' },
      verdict: { retry: false }, refusal: null, refusalText: 'no answer (EPARSE)',
      alreadyAnswered: false, passing: true, unreachable: false, described: unreadable.message,
    },
    {
      label: 'not a Telegram error (our own bug)', error: new Error('boom'),
      info: null,
      verdict: { retry: false }, refusal: null, refusalText: 'no answer (Error)',
      alreadyAnswered: false, passing: true, unreachable: false, described: 'boom',
    },
    {
      label: 'a flattened message (the structure lost on the way)', error: flattened,
      info: null,
      verdict: { retry: false }, refusal: null,
      alreadyAnswered: false, passing: true, unreachable: true, described: flattened.message,
    },
  ];

  for (const row of rows) {
    check(`${row.label}: every reader says what it said under 0.66`, () => {
      const got = {
        info: telegramErrorInfo(row.error),
        verdict: telegramRetryVerdict(row.error),
        refusal: telegramRefusal(row.error),
        ...(row.refusalText !== undefined ? { refusalText: refusalText(row.error) } : {}),
        alreadyAnswered: alreadyAnswered(row.error),
        passing: isPassingFailure(row.error),
        unreachable: isUnreachableError(row.error),
        described: describeDeliveryError(row.error),
      };
      const want = {
        info: row.info,
        verdict: row.verdict,
        refusal: row.refusal,
        ...(row.refusalText !== undefined ? { refusalText: row.refusalText } : {}),
        alreadyAnswered: row.alreadyAnswered,
        passing: row.passing,
        unreachable: row.unreachable,
        described: row.described,
      };
      for (const key of Object.keys(want) as (keyof typeof want)[]) {
        assert(show(got[key]) === show(want[key]), `${key}: got ${show(got[key])}, want ${show(want[key])}`);
      }
    });
  }

  check('the reason stored for a blocked user is Telegram\'s words, without 2.x\'s "403: " prefix', () => {
    const blocked = tgRefused(403, 'Forbidden: bot was blocked by the user');
    assert(blocked.message === '403: Forbidden: bot was blocked by the user', `the library's message changed: ${blocked.message}`);
    assert(describeDeliveryError(blocked) === 'Forbidden: bot was blocked by the user', describeDeliveryError(blocked));
  });

  check('telegramRefusalSays (the adapter\'s and the reminders\' edit checks) reads a refusal\'s words: "message is not modified" and "message to edit not found" match, the same words in a plain error or no answer do not', () => {
    const notModified = tgRefused(400, 'Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message');
    assert(telegramRefusalSays(notModified, 'message is not modified'), notModified.message);
    assert(telegramRefusalSays(tgRefused(400, 'Bad Request: message to edit not found'), 'message to edit not found'), 'not found');
    assert(!telegramRefusalSays(notModified, 'message to edit not found'), 'the other words matched');
    assert(!telegramRefusalSays(new Error('Bad Request: message is not modified'), 'message is not modified'), 'a plain error read as a refusal');
    assert(!telegramRefusalSays(tgNoAnswer('editMessageText', 'message is not modified'), 'message is not modified'), 'no answer read as a refusal');
  });

  const refused = nodeFailure('connect', 'ECONNREFUSED');
  const timedOut = nodeFailure('connect', 'ETIMEDOUT');
  const reset = nodeFailure('read', 'ECONNRESET');
  const connectTimeout = Object.assign(new Error('Connect Timeout Error (attempted address: 127.0.0.1:443, timeout: 10000ms)'), { name: 'ConnectTimeoutError', code: 'UND_ERR_CONNECT_TIMEOUT' });
  const neverOpened: [string, unknown][] = [
    ['one address refused', refused],
    ['one address timed out in connect', timedOut],
    ['no route', nodeFailure('connect', 'EHOSTUNREACH')],
    ['every address failed (an AggregateError)', new AggregateError([timedOut, nodeFailure('connect', 'ENETUNREACH')])],
    ['the name was not found', nodeFailure('getaddrinfo', 'ENOTFOUND')],
    ['the name server did not answer', nodeFailure('getaddrinfo', 'EAI_AGAIN')],
    ['undici\'s connect timeout', connectTimeout],
  ];
  const mayHaveBeenSent: [string, unknown][] = [
    ['read ECONNRESET', reset],
    ['write EPIPE', nodeFailure('write', 'EPIPE')],
    ['a timeout after connecting (read ETIMEDOUT)', nodeFailure('read', 'ETIMEDOUT')],
    ['the other side closed', Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' })],
    ['no headers in time', Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' })],
    ['a connection dropped in the TLS handshake (it names no system call)', nodeFailure(undefined, 'ECONNRESET')],
    ['a connect code with no system call', nodeFailure(undefined, 'ECONNREFUSED')],
    ['a mixed AggregateError', new AggregateError([refused, reset])],
    ['a mixed AggregateError, the reset first', new AggregateError([reset, refused])],
    ['a mixed AggregateError that says connect itself', Object.assign(new AggregateError([refused, reset]), { syscall: 'connect', code: 'ECONNREFUSED' })],
    ['an empty AggregateError', new AggregateError([])],
    ['no reason given', undefined],
    ['a reason that is not an error', 'connect ECONNREFUSED'],
  ];

  check('connectionNeverOpened: true for a failed connect, a failed name lookup and undici\'s connect timeout, alone or as every error of an AggregateError; telegramRetryVerdict leaves them to the client, which has asked again already', () => {
    for (const [label, cause] of neverOpened) {
      const error = tgFetchFailed(cause);
      assert(connectionNeverOpened(error), `${label}: not read as never opened`);
      assert(show(telegramRetryVerdict(error)) === show({ retry: false }), `${label}: a second loop asks again (${show(telegramRetryVerdict(error))})`);
      assert(isPassingFailure(error), `${label}: the reminder pass no longer tries again on a later tick`);
    }
  });

  check('connectionNeverOpened: false for anything that may have been sent (a reset, a closed socket, a timeout after connecting, a mixed or empty AggregateError, an unknown shape), and telegramRetryVerdict stays as it was', () => {
    for (const [label, cause] of mayHaveBeenSent) {
      const error = tgFetchFailed(cause);
      assert(!connectionNeverOpened(error), `${label}: read as never opened`);
      assert(show(telegramRetryVerdict(error)) === show({ retry: true }), `${label}: ${show(telegramRetryVerdict(error))}`);
    }
  });

  check('connectionNeverOpened: the same shapes are true once undici published that very error (undici:client:connectError), and only that one: not a twin, not a mixed AggregateError that holds it, not outside a Bot API call', () => {
    createTelegramApi('123:test');
    const publish = (error: unknown) => diagnostics.channel('undici:client:connectError').publish({ error });
    const shapes: [string, () => Error][] = [
      ['read ECONNRESET', () => nodeFailure('read', 'ECONNRESET')],
      ['a connection dropped in the TLS handshake (it names no system call)', () => nodeFailure(undefined, 'ECONNRESET')],
      ['a mixed AggregateError', () => new AggregateError([nodeFailure('connect', 'ECONNREFUSED'), nodeFailure('read', 'ECONNRESET')])],
    ];
    for (const [label, make] of shapes) {
      const [published, twin] = [make(), make()];
      publish(published);
      const error = tgFetchFailed(published);
      assert(connectionNeverOpened(error), `${label}: published, but not read as never opened`);
      assert(show(telegramRetryVerdict(error)) === show({ retry: false }), `${label}: a second loop asks again`);
      assert(!connectionNeverOpened(tgFetchFailed(twin)), `${label}: one that was not published is read as never opened`);
      assert(!connectionNeverOpened(tgFetchFailed(new AggregateError([published, twin]))), `${label}: an AggregateError undici did not publish is read as never opened`);
      assert(!connectionNeverOpened(new TypeError('fetch failed', { cause: published })), `${label}: read outside a Bot API call`);
    }
  });

  check('connectionNeverOpened: false for a refusal, a gateway\'s page, an unreadable answer, and a connect error that did not come from a Bot API call', () => {
    for (const error of [noAnswer, serverPage, unreadable, tgRefused(500, 'Internal Server Error'), refused, new TypeError('fetch failed', { cause: refused }), new Error('our own', { cause: new TypeError('fetch failed', { cause: refused }) }), null, 'connect ECONNREFUSED']) {
      assert(!connectionNeverOpened(error), String(error));
    }
  });

  check('a WhatsApp error classifies as before: 131026 is unreachable, 131047 is not, and neither is a Telegram error', () => {
    const waError = (code: number) => new Error(`WhatsApp API error: ${show({ error: { message: 'x', type: 'OAuthException', code, error_data: { messaging_product: 'whatsapp', details: 'x' }, fbtrace_id: 'abc' } })}`);
    assert(isUnreachableError(waError(131026)), '131026 not classified');
    assert(!isUnreachableError(waError(131047)), '131047 classified');
    assert(isUnreachableError(Object.assign(new Error('x'), { whatsappError: { code: 131026 } })), 'status error not classified');
    assert(telegramErrorInfo(waError(131026)) === null, 'a WhatsApp error read as a Telegram one');
  });

  check('a non-error (a string, null) is no Telegram error and nothing reads it as a refusal', () => {
    assert(telegramErrorInfo('ETELEGRAM') === null && telegramErrorInfo(null) === null, 'a non-error was read');
    assert(show(telegramRetryVerdict(null)) === show({ retry: false }) && telegramRefusal(null) === null && !alreadyAnswered(null) && isPassingFailure(null), 'a non-error was classified');
  });

  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.reason ? `\n      ${r.reason}` : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
