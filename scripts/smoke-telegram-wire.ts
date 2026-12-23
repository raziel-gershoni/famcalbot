// Smoke test for what the Bot API client puts on the wire (src/services/telegram/bot.ts, src/services/messaging/telegram-adapter.ts,
// node-telegram-bot-api 2.x). The app's client (createTelegramApi) is built and a recording fetch, wrapped in a TelegramAdapter:
//   - sendMessage: one POST, reply_markup sent once as JSON, link previews off through link_preview_options;
//   - an edit: reply_markup sent once as JSON (never a string inside a string);
//   - a voice note and the weather photo: files with today's names and types (voice-….opus / application/octet-stream,
//     weather.png / image/png), plus caption and duration;
//   - a guest answer: `result` as JSON once; a draft: a numeric chat_id;
//   - the menu button: a Hebrew label with a left-to-right mark first (menuButtonLabel), English and Russian as written;
//   - no library retry or timeout: a lost answer, a gateway's 502 and a 429 each reach Telegram exactly once, also through the
//     client getBot() itself builds (the recorder stands in for the global fetch while it is built);
//   - one retry of our own, in the client: a connection that never got ready (a closed port, a name that does not resolve) is
//     asked again up to 3 times, an upload whole; a request that may have been sent (a reset, a closed socket) never is.
//     These run Node's real fetch against listeners on 127.0.0.1, with the waits skipped;
//   - the same over TLS: a reset inside the handshake is asked again, a reset once the connection was ready is not, though
//     both carry the one code ECONNRESET. What tells them apart is Node's channel undici:client:connectError
//     (src/lib/connect-failures.ts): a Node release that stops publishing it fails here first.
// 2.x sends a plain call as application/x-www-form-urlencoded (fields as strings, objects JSON-encoded once) and a call with a
// file as multipart/form-data. No network beyond 127.0.0.1: the fetch is the recorder, or the listener is ours.
//
//   npx tsx scripts/smoke-telegram-wire.ts

import diagnostics from 'node:diagnostics_channel';
import dns from 'node:dns';
import http from 'node:http';
import { createRequire } from 'node:module';
import net, { type AddressInfo, type Socket } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { InputFile } from 'node-telegram-bot-api';
import { createTelegramApi, getBot, menuButtonLabel, setUserMenuButton, TELEGRAM_API_OPTIONS } from '../src/services/telegram/bot';
import { guestAnswerArticle, TelegramAdapter } from '../src/services/messaging/telegram-adapter';
import { MessageFormat } from '../src/services/messaging/types';
import { __useRetryForTests } from '../src/utils/fetch-retry';
import { nodeFailure, tgFetchFailed } from './lib/fake-telegram';
import { localTls, throwawayCertificate, trusting } from './lib/local-tls';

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
const show = (v: unknown) => JSON.stringify(v);

/** One recorded request: the method, and its fields (text fields as sent; a file part as { filename, type, size }). */
type Sent = {
  url: string;
  method: string;
  contentType: string;
  /** The request carried an abort signal (the library's own timeout, when it has one) */
  signal: boolean;
  fields: Record<string, string>;
  files: Record<string, { filename: string; type: string; size: number }>;
};

type Answer = Response | Error;
function recorder(answers: Answer[] = []) {
  const sent: Sent[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const contentType = headers.get('content-type') ?? '';
    // Read the body the way a server would: urlencoded text, or multipart (the body is a stream)
    const raw = await new Response(init?.body as BodyInit).arrayBuffer();
    const form = await new Response(raw, { headers: { 'content-type': contentType } }).formData();
    const fields: Record<string, string> = {};
    const files: Sent['files'] = {};
    for (const [key, value] of form.entries()) {
      if (typeof value === 'string') fields[key] = value;
      else files[key] = { filename: value.name, type: value.type, size: value.size };
    }
    sent.push({ url, method: url.split('/').pop() ?? '', contentType, signal: init?.signal != null, fields, files });
    const next = answers[sent.length - 1];
    if (next instanceof Error) throw next;
    if (next) return next;
    // The default answer: ok, with a message-shaped result
    return json({ ok: true, result: { message_id: 4242, chat: { id: 555 }, date: 1 } });
  };
  return { sent, fetchImpl };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function build(answers: Answer[] = []) {
  const rec = recorder(answers);
  const api = createTelegramApi('123:test', { fetch: rec.fetchImpl as typeof fetch });
  return { ...rec, api, adapter: new TelegramAdapter(api) };
}

// ---- Real local failures ----

/** What fetch throws when the connection never opened, for the recorder. */
const neverOpened = () => new TypeError('fetch failed', { cause: nodeFailure('connect', 'ECONNREFUSED') });

/** Runs `fn` with the retry's waits skipped; each wait is counted, and `onWait` runs in its place. Returns the console lines too. */
async function withWaits(fn: (waits: number[]) => Promise<void>, onWait: (n: number) => void | Promise<void> = () => {}): Promise<string[]> {
  const waits: number[] = [];
  const lines: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
  __useRetryForTests({ random: () => 1, sleep: async ms => { waits.push(ms); await onWait(waits.length); } });
  try {
    await fn(waits);
  } finally {
    __useRetryForTests(null);
    console.warn = warn;
  }
  return lines;
}
async function failureOf(call: Promise<unknown>): Promise<{ code?: string; cause?: { cause?: unknown } } | null> {
  try { await call; return null; } catch (e) { return e as { code?: string; cause?: { cause?: unknown } }; }
}
/** A Bot API on 127.0.0.1 that keeps each request's method, type and bytes, and answers ok. */
function localBotApi() {
  const got: { method: string; contentType: string; body: Buffer }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      got.push({ method: req.url?.split('/').pop() ?? '', contentType: req.headers['content-type'] ?? '', body: Buffer.concat(chunks) });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { message_id: 4242 } }));
    });
  });
  const listen = (port = 0) => new Promise<number>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)); });
  const close = () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  return { got, listen, close };
}
/** A port on 127.0.0.1 nothing listens on. */
async function closedPort(): Promise<number> {
  const probe = localBotApi();
  const port = await probe.listen();
  await probe.close();
  return port;
}
/** A raw listener that counts the Bot API requests it was sent and lets `onRequest` end each connection its own way. */
async function rawServer(onRequest: (socket: Socket, nth: number) => void) {
  const state = { requests: 0 };
  const server = net.createServer(socket => {
    socket.on('error', () => { /* the reset this test makes */ });
    socket.on('data', data => { if (data.toString().includes('POST /bot')) onRequest(socket, ++state.requests); });
  });
  const port = await new Promise<number>(resolve => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
  return { state, port, stopListening: () => server.close() };
}
const codeUnder = (failure: Awaited<ReturnType<typeof failureOf>>) => (failure?.cause?.cause as { code?: string } | undefined)?.code;
const apiAt = (host: string) => createTelegramApi('123:test', { apiRoot: `http://${host}` });

/** The requests of the client getBot() builds (its recorder, set by the getBot() check). */
let botSent: Sent[] = [];

async function main() {
  const scratch = mkdtempSync(join(tmpdir(), 'smoke-telegram-wire-'));

  await check('sendMessage: one POST with the HTML mode, a force_reply sent once as JSON, link previews off through link_preview_options', async () => {
    const { adapter, sent } = build();
    const id = await adapter.sendMessage(555, 'Hello <b>there</b>', {
      format: MessageFormat.HTML,
      forceReply: true,
      inputPlaceholder: 'Type here',
      disablePreview: true,
    });
    assert(id === 4242, `message id ${id}`);
    assert(sent.length === 1, `requests ${sent.length}`);
    const r = sent[0];
    assert(r.url === 'https://api.telegram.org/bot123:test/sendMessage', r.url);
    assert(r.fields.chat_id === '555' && r.fields.text === 'Hello <b>there</b>' && r.fields.parse_mode === 'HTML', show(r.fields));
    assert(show(JSON.parse(r.fields.reply_markup)) === show({ force_reply: true, input_field_placeholder: 'Type here' }), r.fields.reply_markup);
    assert(show(JSON.parse(r.fields.link_preview_options)) === show({ is_disabled: true }), r.fields.link_preview_options);
    assert(!('disable_web_page_preview' in r.fields), 'the old preview field is sent');
  });

  await check('an edit: reply_markup is an inline keyboard sent once as JSON, never a string inside a string', async () => {
    const { adapter, sent } = build([json({ ok: true, result: true })]);
    const keyboard = { inline_keyboard: [[{ text: 'Done', callback_data: 'nr:done:1' }]] };
    await adapter.updateMessage(555, 77, 'Edited', { format: MessageFormat.HTML, disablePreview: true, replyMarkup: keyboard });
    assert(sent.length === 1 && sent[0].method === 'editMessageText', show(sent.map(s => s.method)));
    const f = sent[0].fields;
    assert(f.chat_id === '555' && f.message_id === '77' && f.text === 'Edited' && f.parse_mode === 'HTML', show(f));
    const markup = JSON.parse(f.reply_markup);
    assert(typeof markup === 'object' && show(markup) === show(keyboard), `reply_markup decodes to ${show(markup)}`);
    assert(show(JSON.parse(f.link_preview_options)) === show({ is_disabled: true }), f.link_preview_options);
  });

  await check('sendVoice: a multipart file part voice with the file\'s own name and application/octet-stream, plus caption and duration', async () => {
    const path = join(scratch, 'voice-smoke.opus');
    writeFileSync(path, Buffer.from('OggS-smoke-bytes'));
    const { adapter, sent } = build();
    await adapter.sendVoice(555, path, { caption: 'Your summary', duration: 42 });
    assert(sent.length === 1 && sent[0].method === 'sendVoice', show(sent.map(s => s.method)));
    const r = sent[0];
    assert(r.contentType.startsWith('multipart/form-data'), r.contentType);
    assert(show(r.files.voice) === show({ filename: 'voice-smoke.opus', type: 'application/octet-stream', size: 16 }), show(r.files));
    assert(r.fields.chat_id === '555' && r.fields.caption === 'Your summary' && r.fields.duration === '42', show(r.fields));
  });

  await check('sendPhoto: a Buffer goes as the part photo named weather.png of type image/png, with the caption, HTML mode and a keyboard', async () => {
    const { adapter, sent } = build();
    const keyboard = { inline_keyboard: [[{ text: 'Open', web_app: { url: 'https://example.com/w' } }]] };
    const id = await adapter.sendPhoto(555, Buffer.from('PNG-smoke-bytes'), { caption: 'Weather', format: MessageFormat.HTML, replyMarkup: keyboard });
    assert(id === 4242, `message id ${id}`);
    const r = sent[0];
    assert(r.method === 'sendPhoto' && r.contentType.startsWith('multipart/form-data'), `${r.method} ${r.contentType}`);
    assert(show(r.files.photo) === show({ filename: 'weather.png', type: 'image/png', size: 15 }), show(r.files));
    assert(r.fields.caption === 'Weather' && r.fields.parse_mode === 'HTML' && show(JSON.parse(r.fields.reply_markup)) === show(keyboard), show(r.fields));
  });

  await check('answerGuestQuery: the query id, and `result` decoded once is the article object', async () => {
    const { adapter, sent } = build([json({ ok: true, result: { inline_message_id: 'x' } })]);
    const article = guestAnswerArticle('Friday: free all day', { text: 'Open FamCal', url: 'https://t.me/famcal_test_bot' });
    await adapter.answerGuestQuery('gq-1', article);
    assert(sent.length === 1 && sent[0].method === 'answerGuestQuery', show(sent.map(s => s.method)));
    assert(sent[0].fields.guest_query_id === 'gq-1', show(sent[0].fields));
    const result = JSON.parse(sent[0].fields.result);
    assert(typeof result === 'object' && show(result) === show(article), `result decodes to ${show(result)}`);
  });

  await check('sendMessageDraft: chat_id is a number, with the draft id, the text and the HTML mode', async () => {
    const { adapter, api, sent } = build();
    const drafts: Array<Record<string, unknown>> = [];
    const original = api.sendMessageDraft.bind(api);
    api.sendMessageDraft = ((params: Parameters<typeof original>[0], signal?: AbortSignal) => {
      drafts.push(params as unknown as Record<string, unknown>);
      return original(params, signal);
    }) as typeof api.sendMessageDraft;
    const handle = await adapter.streamMessage('555', { initialPlaceholder: 'Working' });
    handle.pushDelta('Hello <b>wor');
    for (let i = 0; i < 100 && !sent.some(s => s.method === 'sendMessageDraft'); i++) await new Promise(r => setTimeout(r, 10));
    await handle.cancel('stop');
    const wire = sent.find(s => s.method === 'sendMessageDraft');
    assert(wire, show(sent.map(s => s.method)));
    assert(drafts.length >= 1 && typeof drafts[0].chat_id === 'number' && drafts[0].chat_id === 555, show(drafts));
    assert(typeof drafts[0].draft_id === 'number', show(drafts[0]));
    assert(wire.fields.chat_id === '555' && /^\d+$/.test(wire.fields.draft_id) && wire.fields.parse_mode === 'HTML', show(wire.fields));
    assert(wire.fields.text === 'Hello <b>wor</b>', wire.fields.text);
  });

  await check('no retry: a lost answer, a gateway\'s 502 page and a 429 each make exactly one request and throw', async () => {
    const lost = build([new TypeError('fetch failed')]);
    let thrown: unknown;
    try { await lost.adapter.sendMessage(555, 'hi'); } catch (e) { thrown = e; }
    assert((thrown as { code?: string } | undefined)?.code === 'EFETCH' && lost.sent.length === 1, `lost: ${(thrown as { code?: string } | undefined)?.code} after ${lost.sent.length}`);

    const page = build([new Response('<html>Bad Gateway</html>', { status: 502 })]);
    thrown = undefined;
    try { await page.adapter.sendMessage(555, 'hi'); } catch (e) { thrown = e; }
    assert((thrown as { code?: string } | undefined)?.code === 'EFETCH' && page.sent.length === 1, `502: ${(thrown as { code?: string } | undefined)?.code} after ${page.sent.length}`);

    const limited = build([json({ ok: false, error_code: 429, description: 'Too Many Requests: retry after 3', parameters: { retry_after: 3 } }, 429)]);
    thrown = undefined;
    try { await limited.adapter.sendMessage(555, 'hi'); } catch (e) { thrown = e; }
    assert((thrown as { code?: string } | undefined)?.code === 'ETELEGRAM' && limited.sent.length === 1, `429: ${(thrown as { code?: string } | undefined)?.code} after ${limited.sent.length}`);
  });

  await check('a connection that never opened (a closed port) is asked again: the message arrives once when the port opens', async () => {
    const port = await closedPort();
    const server = localBotApi();
    try {
      const lines = await withWaits(async waits => {
        const message = await apiAt(`127.0.0.1:${port}`).sendMessage({ chat_id: 555, text: 'hi' });
        assert(message.message_id === 4242 && waits.length === 2, `message ${message.message_id} after ${show(waits)}`);
      }, async n => { if (n === 2) await server.listen(port); });
      assert(server.got.length === 1 && server.got[0].method === 'sendMessage', show(server.got.map(g => g.method)));
      assert(lines.length === 2 && lines.every(l => l.startsWith('[telegram] ') && l.includes('sendMessage')), show(lines));
      assert(!lines.some(l => l.includes('123:test')), 'a line holds the token');
    } finally {
      await server.close();
    }
  });

  await check('every address refused (an AggregateError) and a name that does not resolve: 3 retries, then the library\'s own error, with one line that says it gave up', async () => {
    const port = await closedPort();
    const lookup = dns.lookup;
    // Two addresses for one name, without asking a name server
    dns.lookup = ((_host: string, _options: unknown, done: (e: null, a: { address: string; family: number }[]) => void) => done(null, [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }])) as unknown as typeof dns.lookup;
    try {
      const lines = await withWaits(async waits => {
        const failure = await failureOf(apiAt(`two.invalid:${port}`).sendMessage({ chat_id: 555, text: 'hi' }));
        const cause = failure?.cause?.cause;
        assert(cause instanceof AggregateError && cause.errors.length === 2, `the failure is not the two-address one: ${String(cause)}`);
        assert(failure?.code === 'EFETCH' && show(waits) === show([500, 1000, 2000]), `${failure?.code} after ${show(waits)}`);
      });
      assert(lines.length === 4 && lines[3].includes('sendMessage') && lines[3].includes('gave up after 3 retries'), show(lines));
    } finally {
      dns.lookup = lookup;
    }
    await withWaits(async waits => {
      // A label over 63 characters fails in the resolver itself: no name server is asked
      const failure = await failureOf(apiAt(`${'a'.repeat(64)}.invalid`).sendMessage({ chat_id: 555, text: 'hi' }));
      assert((failure?.cause?.cause as { syscall?: string } | undefined)?.syscall === 'getaddrinfo', String(failure?.cause?.cause));
      assert(failure?.code === 'EFETCH' && waits.length === 3, `${failure?.code} after ${show(waits)}`);
    });
  });

  await check('a request that may have been sent is never asked again: the connection reset, or closed, after it arrived', async () => {
    for (const [label, end] of [['reset', (s: Socket) => s.resetAndDestroy()], ['closed', (s: Socket) => s.end()]] as [string, (s: Socket) => void][]) {
      const server = await rawServer(end);
      try {
        await withWaits(async waits => {
          const failure = await failureOf(apiAt(`127.0.0.1:${server.port}`).sendMessage({ chat_id: 555, text: 'hi' }));
          assert(failure?.code === 'EFETCH' && server.state.requests === 1 && waits.length === 0, `${label}: ${failure?.code}, ${server.state.requests} requests, waits ${show(waits)}`);
        });
      } finally {
        server.stopListening();
      }
    }
  });

  await check('a kept-alive connection that dies under the second message, with nothing listening any more: still never asked again', async () => {
    const server = await rawServer((socket, nth) => {
      if (nth === 1) return void socket.write('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 38\r\n\r\n{"ok":true,"result":{"message_id":11}}');
      server.stopListening();
      socket.resetAndDestroy();
    });
    const api = apiAt(`127.0.0.1:${server.port}`);
    await withWaits(async waits => {
      await api.sendMessage({ chat_id: 555, text: 'one' });
      const failure = await failureOf(api.sendMessage({ chat_id: 555, text: 'two' }));
      assert(failure?.code === 'EFETCH' && server.state.requests === 2 && waits.length === 0, `${failure?.code}, ${server.state.requests} requests, waits ${show(waits)}`);
    });
  });

  // The certificate is made once; only the TLS checks trust it
  const certificate = throwawayCertificate();
  const secureApi = (port: number) => createTelegramApi('123:test', { apiRoot: `https://127.0.0.1:${port}` });
  /** No console line may hold any of these: the token, the chat, the address, the URL. */
  const leaks = (lines: string[]) => lines.filter(l => ['123:test', '555', '127.0.0.1', '://'].some(secret => l.includes(secret)));

  await check('TLS: a voice note whose first connection is reset inside the handshake arrives exactly once, whole, after one wait, and the line names the method, ECONNRESET and that the connection never got ready', () => trusting(certificate, async () => {
    const path = join(scratch, 'voice-handshake.opus');
    const bytes = Buffer.alloc(200_000, 'OggS-handshake-');
    writeFileSync(path, bytes);
    const got: { contentType: string; body: Buffer }[] = [];
    const server = await localTls(certificate, nth => nth === 1, (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        got.push({ contentType: req.headers['content-type'] ?? '', body: Buffer.concat(chunks) });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result: { message_id: 4242 } }));
      });
    });
    try {
      const lines = await withWaits(async waits => {
        await new TelegramAdapter(secureApi(server.port)).sendVoice(555, path, { caption: 'Your summary' });
        assert(waits.length === 1 && server.connections() === 2, `${server.connections()} connections, waits ${show(waits)}`);
      });
      assert(got.length === 1, `${got.length} requests`);
      const form = await new Response(new Uint8Array(got[0].body), { headers: { 'content-type': got[0].contentType } }).formData();
      const part = form.get('voice');
      assert(part instanceof Blob && Buffer.from(await part.arrayBuffer()).equals(bytes), 'the bytes that arrived are not the file\'s');
      assert(form.get('caption') === 'Your summary' && form.get('chat_id') === '555', show([...form.keys()]));
      assert(lines.length === 1 && /^\[telegram\] sendVoice: .*never got ready.*ECONNRESET/.test(lines[0]) && lines[0].includes('retry 1 of 3'), show(lines));
      assert(leaks(lines).length === 0, `a line holds a secret: ${show(leaks(lines))}`);
    } finally {
      await server.close();
    }
  }));

  await check('TLS: a reset in every handshake: 3 retries, then the library\'s own error (ECONNRESET under it), and the last line says it gave up', () => trusting(certificate, async () => {
    const server = await localTls(certificate, () => true, () => {});
    try {
      const lines = await withWaits(async waits => {
        const failure = await failureOf(secureApi(server.port).sendMessage({ chat_id: 555, text: 'hi' }));
        assert(failure?.code === 'EFETCH' && codeUnder(failure) === 'ECONNRESET', `${failure?.code}, ${String(failure?.cause?.cause)}`);
        assert(show(waits) === show([500, 1000, 2000]) && server.connections() === 4, `${server.connections()} connections, waits ${show(waits)}`);
      });
      assert(lines.length === 4 && lines[3].includes('sendMessage') && lines[3].includes('gave up after 3 retries'), show(lines));
      assert(leaks(lines).length === 0, `a line holds a secret: ${show(leaks(lines))}`);
    } finally {
      await server.close();
    }
  }));

  await check('TLS: a voice note that arrived whole before the reset is sent once, never again, though the failure carries the same code (ECONNRESET) as the handshake\'s', () => trusting(certificate, async () => {
    const path = join(scratch, 'voice-arrived.opus');
    writeFileSync(path, Buffer.alloc(200_000, 'OggS-arrived-'));
    let whole = 0;
    const server = await localTls(certificate, () => false, (req, _res, reset) => {
      req.on('error', () => { /* the reset this test makes */ });
      req.on('data', () => {});
      req.on('end', () => { whole++; reset(); });
    });
    try {
      await withWaits(async waits => {
        const failure = await failureOf(new TelegramAdapter(secureApi(server.port)).sendVoice(555, path));
        assert(failure?.code === 'EFETCH' && codeUnder(failure) === 'ECONNRESET', `${failure?.code}, ${String(failure?.cause?.cause)}`);
        assert(whole === 1 && server.connections() === 1 && waits.length === 0, `${whole} whole requests on ${server.connections()} connections, waits ${show(waits)}`);
      });
    } finally {
      await server.close();
    }
  }));

  await check('TLS: a reset in the middle of an upload is not asked again', () => trusting(certificate, async () => {
    // More than the sockets' buffers hold, so the client is still writing when the reset comes
    const bytes = Buffer.alloc(16_000_000, 'OggS-middle-');
    let requests = 0;
    let whole = 0;
    const server = await localTls(certificate, () => false, (req, _res, reset) => {
      requests++;
      req.on('error', () => { /* the reset this test makes */ });
      req.on('end', () => { whole++; });
      req.once('data', reset);
    });
    try {
      await withWaits(async waits => {
        const failure = await failureOf(new TelegramAdapter(secureApi(server.port)).sendPhoto(555, bytes));
        // The words differ by system here (a failed write, or a failed read), so only the outcome is asserted
        assert(failure?.code === 'EFETCH' && requests === 1 && whole === 0 && server.connections() === 1 && waits.length === 0, `${failure?.code}, ${requests} requests (${whole} whole) on ${server.connections()} connections, waits ${show(waits)}`);
      });
    } finally {
      await server.close();
    }
  }));

  await check('a second module instance (Next gives the scheduler and the routes one each) shares the remembered failures and does not subscribe again; a message with no error object is ignored', async () => {
    const connectError = diagnostics.channel('undici:client:connectError');
    /** Publishes one failure and counts how often a subscriber reads it: once more for every subscription. */
    const publish = () => {
      const failure = nodeFailure('read', 'ECONNRESET');
      let reads = 0;
      connectError.publish({ get error() { reads++; return failure; } });
      return { failure, reads };
    };
    createTelegramApi('123:test');
    const before = publish();
    assert(before.reads > 0, 'nothing subscribed');

    // A new copy of every src module, as another bundle has; the old copies are put back after
    const nodeRequire = createRequire(__filename);
    const src = join(__dirname, '..', 'src') + sep;
    const old = Object.entries(nodeRequire.cache).filter(([file]) => file.startsWith(src));
    for (const [file] of old) delete nodeRequire.cache[file];
    try {
      const secondBot = nodeRequire('../src/services/telegram/bot') as { createTelegramApi: typeof createTelegramApi };
      const secondErrors = nodeRequire('../src/lib/telegram-errors') as typeof import('../src/lib/telegram-errors');
      assert(secondBot.createTelegramApi !== createTelegramApi, 'the same instance was loaded again');
      secondBot.createTelegramApi('123:test');
      const after = publish();
      assert(after.reads === before.reads, `one failure is read ${after.reads} times, ${before.reads} before the second instance`);
      for (const { failure } of [before, after]) assert(secondErrors.connectionNeverOpened(tgFetchFailed(failure)), 'the second instance does not know the failure');
    } finally {
      for (const file of Object.keys(nodeRequire.cache)) if (file.startsWith(src)) delete nodeRequire.cache[file];
      for (const [file, module] of old) nodeRequire.cache[file] = module;
    }

    // Node rethrows what a subscriber throws as an uncaught exception, on the next tick
    const thrown: unknown[] = [];
    const onThrow = (error: unknown) => void thrown.push(error);
    process.on('uncaughtException', onThrow);
    try {
      for (const message of [undefined, null, {}, { error: null }, { error: 'read ECONNRESET' }]) connectError.publish(message);
      await new Promise(r => setImmediate(r));
    } finally {
      process.off('uncaughtException', onThrow);
    }
    assert(thrown.length === 0, `a subscriber threw: ${String(thrown[0])}`);
  });

  await check('an upload is sent again whole: a voice note from its file and a photo from its buffer', async () => {
    const path = join(scratch, 'voice-again.opus');
    const bytes = Buffer.alloc(200_000, 'OggS-again-');
    writeFileSync(path, bytes);
    for (const kind of ['voice', 'photo'] as const) {
      const port = await closedPort();
      const server = localBotApi();
      try {
        await withWaits(async waits => {
          const adapter = new TelegramAdapter(apiAt(`127.0.0.1:${port}`));
          if (kind === 'voice') await adapter.sendVoice(555, path, { caption: 'Your summary' });
          else await adapter.sendPhoto(555, bytes, { caption: 'Your summary' });
          assert(waits.length === 1, `${kind}: waits ${show(waits)}`);
        }, async () => { await server.listen(port); });
        assert(server.got.length === 1, `${kind}: ${server.got.length} requests`);
        const form = await new Response(new Uint8Array(server.got[0].body), { headers: { 'content-type': server.got[0].contentType } }).formData();
        const part = form.get(kind);
        assert(part instanceof Blob && Buffer.from(await part.arrayBuffer()).equals(bytes), `${kind}: the bytes that arrived are not the file's`);
        assert(form.get('caption') === 'Your summary' && form.get('chat_id') === '555', `${kind}: ${show([...form.keys()])}`);
      } finally {
        await server.close();
      }
    }
  });

  await check('an upload whose body is a one-time stream is not asked again, alone or inside a media group, and a line says so', async () => {
    const port = await closedPort();
    const once = () => new InputFile(new Response('bytes').body as ReadableStream<Uint8Array>, { filename: 'a.png' });
    const api = apiAt(`127.0.0.1:${port}`);
    const calls: [string, () => Promise<unknown>][] = [
      ['sendPhoto', () => api.sendPhoto({ chat_id: 555, photo: once() })],
      ['sendMediaGroup', () => api.sendMediaGroup({ chat_id: 555, media: [{ type: 'photo', media: once() }, { type: 'photo', media: 'file-id' }] })],
    ];
    for (const [method, call] of calls) {
      const lines = await withWaits(async waits => {
        const failure = await failureOf(call());
        assert((failure?.cause?.cause as { syscall?: string } | undefined)?.syscall === 'connect', `${method}: ${String(failure?.cause?.cause)}`);
        assert(waits.length === 0, `${method}: waits ${show(waits)}`);
      });
      assert(lines.length === 1 && lines[0].includes(method) && lines[0].includes('one-time stream'), show(lines));
    }
  });

  await check('a call the next one replaces (a typing indicator, a streamed draft) is not asked again: late, it would land over the answer', async () => {
    const { api, sent } = build([neverOpened(), neverOpened()]);
    await withWaits(async waits => {
      assert((await failureOf(api.sendChatAction({ chat_id: 555, action: 'typing' })))?.code === 'EFETCH', 'sendChatAction');
      assert((await failureOf(api.sendMessageDraft({ chat_id: 555, draft_id: 1, text: 'Hel' })))?.code === 'EFETCH', 'sendMessageDraft');
      assert(waits.length === 0 && sent.length === 2, `${sent.length} requests, waits ${show(waits)}`);
    });
  });

  await check('a guest answer (a caller with a loop of its own) is asked 4 times in all when nothing opens, not 16', async () => {
    const { adapter, sent } = build(Array.from({ length: 16 }, neverOpened));
    await withWaits(async waits => {
      const failure = await failureOf(adapter.answerGuestQuery('gq-1', guestAnswerArticle('Friday: free all day')));
      assert(failure?.code === 'EFETCH' && sent.length === 4 && waits.length === 3, `${failure?.code}, ${sent.length} requests, waits ${show(waits)}`);
    });
  });

  await check('a stage line asked again never lands over the final text: finalize and cancel wait for it, and a stage line behind it is dropped', async () => {
    for (const end of ['finalize', 'cancel'] as const) {
      const ok = json({ ok: true, result: { message_id: 4242 } });
      const { adapter, sent } = build([ok, neverOpened()]);
      let release = () => {};
      const held = new Promise<void>(resolve => { release = resolve; });
      await withWaits(async waits => {
        const handle = await adapter.streamMessage(555, { initialPlaceholder: 'Working' });
        handle.pushStage('Composing');
        for (let i = 0; i < 100 && waits.length === 0; i++) await new Promise(r => setTimeout(r, 5));
        assert(waits.length === 1, `the stage line did not fail first: ${show(sent.map(s => s.fields.text))}`);
        handle.pushStage('Nearly there');
        const done = end === 'finalize' ? handle.finalize('The answer') : handle.cancel('The answer');
        // Time enough for an answer that does not wait to go out before the stage line
        await new Promise(r => setTimeout(r, 50));
        release();
        await done;
        for (let i = 0; i < 100 && sent.length < 4; i++) await new Promise(r => setTimeout(r, 5));
      }, () => held);
      const texts = sent.map(s => s.fields.text);
      assert(show(texts) === show(['Working', 'Composing', 'Composing', 'The answer']), `${end}: ${show(texts)}`);
    }
  });

  await check('a placeholder whose delete is asked again while the answer (or an error) goes out: no draft lands after it, and no flush timer is left running', async () => {
    for (const end of ['finalize', 'cancel'] as const) {
      const ok = () => json({ ok: true, result: { message_id: 4242 } });
      // The placeholder, then the delete twice (its first connection never opened), then whatever follows
      const { adapter, sent } = build([ok(), neverOpened()]);
      let release = () => {};
      const held = new Promise<void>(resolve => { release = resolve; });
      const live = new Set<unknown>();
      const { setInterval: realSet, clearInterval: realClear } = globalThis;
      globalThis.setInterval = ((...args: Parameters<typeof realSet>) => { const timer = realSet(...args); live.add(timer); return timer; }) as typeof realSet;
      globalThis.clearInterval = ((timer: Parameters<typeof realClear>[0]) => { live.delete(timer); realClear(timer); }) as typeof realClear;
      try {
        await withWaits(async waits => {
          const handle = await adapter.streamMessage(555, { initialPlaceholder: 'Working' });
          handle.pushDelta('The ans');
          for (let i = 0; i < 100 && waits.length === 0; i++) await new Promise(r => setTimeout(r, 5));
          assert(waits.length === 1 && sent[1]?.method === 'deleteMessage', `the delete did not fail first: ${show(sent.map(s => s.method))}`);
          if (end === 'finalize') await handle.finalize('The answer');
          else await handle.cancel('The answer');
          release();
          for (let i = 0; i < 100 && sent.length < 4; i++) await new Promise(r => setTimeout(r, 5));
          // Time enough for a draft after the delete, and for one flush of a timer started then
          await new Promise(r => setTimeout(r, 400));
        }, () => held);
        const got = sent.map(s => s.method);
        assert(show(got) === show(['sendMessage', 'deleteMessage', 'sendMessage', 'deleteMessage']) && sent[2].fields.text === 'The answer', `${end}: ${show(got)}`);
        assert(live.size === 0, `${end}: ${live.size} interval(s) still running`);
      } finally {
        for (const timer of live) realClear(timer as Parameters<typeof realClear>[0]);
        Object.assign(globalThis, { setInterval: realSet, clearInterval: realClear });
      }
    }
  });

  await check('the first draft still on its way while the answer goes out starts no flush or safety timer after it', async () => {
    const { adapter, api } = build();
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    let drafts = 0;
    api.sendMessageDraft = (async () => { drafts++; await held; return true; }) as unknown as typeof api.sendMessageDraft;
    const started: unknown[] = [];
    const { setInterval: realSet, clearInterval: realClear } = globalThis;
    globalThis.setInterval = ((...args: Parameters<typeof realSet>) => { const timer = realSet(...args); started.push(timer); return timer; }) as typeof realSet;
    try {
      const handle = await adapter.streamMessage(555, { initialPlaceholder: 'Working' });
      handle.pushDelta('The ans');
      for (let i = 0; i < 100 && drafts === 0; i++) await new Promise(r => setTimeout(r, 5));
      assert(drafts === 1, 'no first draft');
      await handle.finalize('The answer');
      release();
      await new Promise(r => setTimeout(r, 20));
      assert(started.length === 0, `${started.length} interval(s) started after the answer`);
    } finally {
      globalThis.setInterval = realSet;
      for (const timer of started) realClear(timer as Parameters<typeof realClear>[0]);
    }
  });

  await check('a streamed answer that fails is reported with the account\'s id (the caller\'s userId), never the chat\'s', async () => {
    const sentry = createRequire(__filename)('@sentry/nextjs') as Record<string, unknown>;
    const real = sentry.withScope;
    const extras: unknown[] = [];
    sentry.withScope = (fn: (scope: unknown) => void) => fn({ setTag: () => {}, setLevel: () => {}, setExtras: (e: unknown) => extras.push(e) });
    const refused = () => json({ ok: false, error_code: 400, description: 'Bad Request: smoke' }, 400);
    const silenced = { warn: console.warn, error: console.error };
    Object.assign(console, { warn: () => {}, error: () => {} });
    try {
      // The placeholder and the error message are refused: two of the stream's reports
      const { adapter } = build([refused(), refused(), refused()]);
      const handle = await adapter.streamMessage(555, { initialPlaceholder: 'Working', userId: 41 });
      await handle.cancel('Something went wrong');
      assert(show(extras) === show([{ user_id: 41 }, { user_id: 41 }]), show(extras));
    } finally {
      sentry.withScope = real;
      Object.assign(console, silenced);
    }
  });

  await check('getBot() builds the client with TELEGRAM_API_OPTIONS: a lost answer and a gateway\'s 502 each make exactly one request, a connection that never opened is asked again, and no request carries a timeout', async () => {
    // 2.x's transport takes the global fetch when the client is built: the recorder stands in for it until getBot() has built
    // the one client (nothing earlier in this smoke calls getBot()). The URL holds the token, so no assertion prints it.
    process.env.TELEGRAM_BOT_TOKEN ||= '000000:fake';
    const rec = recorder([new TypeError('fetch failed'), new Response('<html>Bad Gateway</html>', { status: 502 }), neverOpened()]);
    botSent = rec.sent;
    const realFetch = globalThis.fetch;
    globalThis.fetch = rec.fetchImpl as typeof fetch;
    let bot: ReturnType<typeof getBot>;
    try {
      bot = getBot();
    } finally {
      globalThis.fetch = realFetch;
    }
    const codeOf = async () => {
      try { await bot.sendMessage({ chat_id: 555, text: 'hi' }); } catch (e) { return (e as { code?: string }).code; }
      return 'sent';
    };
    const requests = () => rec.sent.length;
    const lost = await codeOf();
    assert(lost === 'EFETCH' && requests() === 1, `lost: ${lost} after ${requests()} requests`);
    const page = await codeOf();
    assert(page === 'EFETCH' && requests() === 2, `502: ${page} after ${requests()} requests in all`);
    await withWaits(async waits => {
      const unopened = await codeOf();
      assert(unopened === 'sent' && requests() === 4 && waits.length === 1, `never opened: ${unopened} after ${requests()} requests in all`);
    });
    assert(rec.sent.every(r => r.method === 'sendMessage' && !r.signal), `methods ${show(rec.sent.map(r => r.method))}, signals ${show(rec.sent.map(r => r.signal))}`);
  });

  await check('setUserMenuButton: a Hebrew label goes with a left-to-right mark first (Telegram for Android drew it outside the button), English and Russian as written', async () => {
    // getBot() already built the one client above, with that check's recorder as its fetch: a new recorder stands in for
    // the global fetch only for clients built later, so the requests are read from the client's own (botSent).
    const before = botSent.length;
    for (const locale of ['he', 'en', 'ru']) await setUserMenuButton(555, locale, 7);
    const labels = botSent.slice(before)
      .filter(r => r.method === 'setChatMenuButton')
      .map(r => (JSON.parse(r.fields.menu_button) as { text: string }).text);
    assert(labels.length === 3, `${labels.length} setChatMenuButton requests: ${show(botSent.slice(before).map(r => r.method))}`);
    const [he, en, ru] = labels;
    assert(he === '‎פתיחה', `he: ${show(he)}`);
    assert(en === 'Open', `en: ${show(en)}`);
    assert(ru === 'Открыть', `ru: ${show(ru)}`);
  });

  await check('menuButtonLabel: the mark only before a label whose first letter is right-to-left', () => {
    const cases: [string, string][] = [
      ['פתיחה', '‎פתיחה'],
      ['1 פתיחה', '‎1 פתיחה'],
      ['فتح', '‎فتح'],
      ['Open', 'Open'],
      ['Открыть', 'Открыть'],
      ['Open פתיחה', 'Open פתיחה'],
    ];
    for (const [label, want] of cases) assert(menuButtonLabel(label) === want, `${show(label)} → ${show(menuButtonLabel(label))}, want ${show(want)}`);
  });

  await check('TELEGRAM_API_OPTIONS is { maxRetries: 0, timeoutMs: 0 }', () => {
    assert(show(TELEGRAM_API_OPTIONS) === show({ maxRetries: 0, timeoutMs: 0 }), show(TELEGRAM_API_OPTIONS));
  });

  rmSync(scratch, { recursive: true, force: true });
  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(err => {
  console.error('smoke crashed:', err);
  process.exit(1);
});
