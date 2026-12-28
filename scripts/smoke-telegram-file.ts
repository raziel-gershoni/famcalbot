// Smoke test for reading a file a person sent the bot on Telegram (downloadTelegramFile, src/services/voice/event-resolution.ts:
// a voice note, a photo, a PDF; CLAUDE.md, the third-party retry rule). On 2026-12-28 one cut connection ended a voice note
// in "Couldn't process your voice message": this download was the one call that asked nothing again.
//  - F1 a download whose connection is cut is asked again, and the file comes whole
//  - F2 so is one whose body is cut off on the way, and one answered with a 5xx or a 429 (after the wait Telegram asks for)
//  - F3 a download that never gets through is tried 4 times, then throws, and the give-up is logged once
//  - F4 a refusal (a 404) is not asked again, and its error says the status
//  - F5 the step before it, getFile, reads only: a lost answer, a 429 and a 5xx are asked again; a refusal is not
//  - F6 a connection that never got ready is the client's own to ask again: the two loops do not multiply
//  - F7 no line and no error holds the bot's token or the file's address
//  - F8 no server code calls fetch around the retry policies: every file that does is listed here with its policy
// Real: event-resolution.ts, the Bot API client getBot() builds, fetch-retry.ts (its waits recorded, not slept). Faked: fetch. No network.
//
//   npx tsx scripts/smoke-telegram-file.ts

import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import { inspect } from 'node:util';

const TOKEN = '123456:file-smoke-token';
process.env.TELEGRAM_BOT_TOKEN = TOKEN;
const ROOT = path.resolve(__dirname, '..');

// @hebcal/core ships as an ES module only; what event-resolution.ts loads reaches it with require()
const M = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
const realResolve = M._resolveFilename;
M._resolveFilename = function (request, ...rest) {
  if (request === '@hebcal/core') return path.join(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
  return realResolve.call(this, request, ...rest);
};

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

let reported = false;
process.on('exit', () => {
  if (!reported) {
    process.stderr.write('FAIL  the smoke ended before its checks did (a promise that never settled)\n');
    process.exitCode = 1;
  }
});

type Answer = () => Response;
let getFileAnswers: Answer[] = [];
let fileAnswers: Answer[] = [];
let requests: ('getFile' | 'file')[] = [];
const PATH = 'voice/file_77.oga';
globalThis.fetch = (async (input: unknown) => {
  const url = input instanceof Request ? input.url : String(input);
  const kind = url === `https://api.telegram.org/file/bot${TOKEN}/${PATH}` ? 'file' : url.includes('/getFile') ? 'getFile' : null;
  if (!kind) throw new Error(`the smoke knows no such request: ${url}`);
  requests.push(kind);
  const next = (kind === 'file' ? fileAnswers : getFileAnswers).shift();
  if (!next) throw new Error(`the smoke scripted no more answers for ${kind}`);
  return next();
}) as typeof fetch;

/** Node's own shape of a connection cut once it was ready, and of one that never opened. */
const cut = (): never => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('read ECONNRESET'), { errno: -104, code: 'ECONNRESET', syscall: 'read' }) }); };
const neverOpened = (): never => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:443'), { code: 'ECONNREFUSED', syscall: 'connect' }) }); };
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const gotFile = json(200, { ok: true, result: { file_id: 'f', file_unique_id: 'u', file_path: PATH } });
const BYTES = Buffer.from('OggS the whole note');
const whole = () => new Response(new Uint8Array(BYTES));
const cutOff = () => new Response(new ReadableStream({
  start(controller) {
    controller.enqueue(new Uint8Array(BYTES.subarray(0, 4)));
    controller.error(new TypeError('terminated', { cause: new Error('other side closed') }));
  },
}));

let lines: string[] = [];
const allText: string[] = [];
const realLog = console.log;
for (const level of ['log', 'info', 'warn', 'error'] as const) {
  console[level] = (...args: unknown[]) => {
    const line = args.map(a => (typeof a === 'string' ? a : inspect(a))).join(' ');
    lines.push(line);
    allText.push(line);
  };
}

async function main() {
  const retry = await import('../src/utils/fetch-retry');
  const waits: number[] = [];
  retry.__useRetryForTests({ sleep: async ms => void waits.push(ms), random: () => 0.5, now: () => Date.parse('2026-12-28T06:16:26Z') });
  const { downloadTelegramFile, downloadVoiceFile } = await import('../src/services/voice/event-resolution');

  /** One download with these answers: the bytes or the error, and what was asked. */
  async function run(file: Answer[], info: Answer[] = [gotFile], download = downloadTelegramFile) {
    getFileAnswers = [...info];
    fileAnswers = [...file];
    requests = [];
    lines = [];
    waits.length = 0;
    let bytes: Buffer | null = null;
    let error: Error | null = null;
    try {
      bytes = await download('f');
    } catch (err) {
      error = err as Error;
      allText.push(inspect(err));
    }
    return { bytes, error, asked: requests.join(' '), waits: [...waits], lines: [...lines] };
  }
  const wholeAfter = (r: Awaited<ReturnType<typeof run>>, asked: string) => {
    assert(!r.error, `it threw ${r.error}`);
    assert(r.bytes?.equals(BYTES), `the bytes are ${r.bytes}`);
    assert(r.asked === asked, `asked: ${r.asked}`);
  };

  await check('F1 a download whose connection is cut is asked again, and the file comes whole', async () => {
    const r = await run([cut, whole]);
    wholeAfter(r, 'getFile file file');
    assert(r.waits.length === 1 && r.waits[0] === 250, `waits ${r.waits}`);
    assert(r.lines.some(l => l.includes('retry 1 of 3')), `no line says it was asked again: ${r.lines.join(' | ')}`);
    wholeAfter(await run([cut, whole], [gotFile], downloadVoiceFile), 'getFile file file');
  });

  await check('F2 so is a body cut off on the way, a 5xx and a 429 (after the wait it asks for)', async () => {
    wholeAfter(await run([cutOff, whole]), 'getFile file file');
    wholeAfter(await run([json(502, {}), whole]), 'getFile file file');
    const limited = await run([json(429, {}, { 'retry-after': '4' }), whole]);
    wholeAfter(limited, 'getFile file file');
    assert(limited.waits[0] === 4000, `waited ${limited.waits} for a Retry-After of 4 s`);
  });

  await check('F3 a download that never gets through is tried 4 times, throws, and the give-up is logged once', async () => {
    const r = await run([cut, cut, cut, cut, whole]);
    assert(r.error, 'it did not throw');
    assert(r.asked === 'getFile file file file file', `asked: ${r.asked}`);
    assert(r.lines.filter(l => l.includes('gave up after 3 retries')).length === 1, `the give-up: ${r.lines.join(' | ')}`);
  });

  await check('F4 a refusal is not asked again, and its error says the status', async () => {
    const r = await run([json(404, { ok: false }), whole]);
    assert(r.error?.message.includes('404'), `error ${r.error}`);
    assert(r.asked === 'getFile file', `asked: ${r.asked}`);
  });

  await check('F5 getFile reads only: a lost answer, a 429 and a 5xx are asked again; a refusal is not', async () => {
    wholeAfter(await run([whole], [cut, gotFile]), 'getFile getFile file');
    const limited = await run([whole], [json(429, { ok: false, error_code: 429, description: 'Too Many Requests: retry after 3', parameters: { retry_after: 3 } }), gotFile]);
    wholeAfter(limited, 'getFile getFile file');
    assert(limited.waits[0] === 3000, `waited ${limited.waits} for a retry_after of 3 s`);
    wholeAfter(await run([whole], [json(500, { ok: false, error_code: 500, description: 'Internal Server Error' }), gotFile]), 'getFile getFile file');
    const refused = await run([whole], [json(400, { ok: false, error_code: 400, description: 'Bad Request: file is too big' }), gotFile]);
    assert(refused.error?.message.includes('file is too big'), `error ${refused.error}`);
    assert(refused.asked === 'getFile', `asked: ${refused.asked}`);
  });

  await check('F6 a connection that never got ready is asked again by the client alone (4 attempts, not 16)', async () => {
    const r = await run([whole], Array.from({ length: 20 }, () => neverOpened));
    assert(r.error, 'it did not throw');
    assert(r.asked === 'getFile getFile getFile getFile', `asked: ${r.asked}`);
  });

  await check('F7 no line and no error holds the bot token or the file address', () => {
    assert(allText.length > 5, 'the smoke recorded nothing');
    const leak = allText.find(l => l.includes(TOKEN) || l.includes(PATH) || l.includes('api.telegram.org'));
    assert(!leak, `a line holds it: ${leak}`);
  });

  await check('F8 every server file that calls fetch itself is a retry policy, or has one around it', () => {
    const POLICY: Record<string, string> = {
      'src/utils/fetch-retry.ts': 'the third-party loop itself',
      'src/services/google-retry.ts': "googleFetch, the policy for Google's APIs",
      'src/services/gemini-tts.ts': 'synthesizeSpeech, inside withGeminiRetry',
      'src/services/weather/air-quality.ts': 'the dust reader, inside retryWithBackoff',
    };
    // What runs in a browser and calls our own /api: no third party, so no policy
    const BROWSER = [
      'telegram-connect-client.ts', 'web-push-client.ts', 'sign-in-again.ts', 'command-client.ts',
      ...['copy-client.ts', 'home-client.ts', 'zmanim-list.ts', 'reminder-client.ts', 'home-weather.ts', 'holidays-client.ts', 'editor-client.ts', 'month-mode-client.ts', 'fill-client.ts'].map(f => `calendar-view/${f}`),
    ].map(f => `src/lib/${f}`);
    const under = (dir: string) => (fs.readdirSync(path.join(ROOT, dir), { recursive: true }) as string[]).map(f => path.join(dir, f));
    const text = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
    // Every server file: the whole of src/, the routes, and the pages and modules of app/ that no 'use client' file is or loads as its own client
    const files = [...under('src'), ...under('app'), 'proxy.ts', 'instrumentation.ts']
      .filter(f => /\.tsx?$/.test(f) && !(f.startsWith('app/') && !/\/route\.tsx?$/.test(f) && (/^\s*['"]use client['"]/m.test(text(f)) || /-(client|api|lookup)\.ts$/.test(f))));
    assert(files.length > 400, `only ${files.length} files were read`);
    const calls = files.filter(f => text(f).split('\n').some(l => !/^\s*(\/\/|\*|\/\*)/.test(l) && /(^|[^\w.])(globalThis\.)?fetch\(/.test(l)));
    const thirdParty = BROWSER.filter(f => !calls.includes(f) || /fetch\(\s*[`'"]https?:/.test(text(f)));
    assert(thirdParty.length === 0, `listed as a browser's call to our own /api, and is not: ${thirdParty.join(', ')}`);
    const unknown = calls.filter(f => !(f in POLICY) && !BROWSER.includes(f));
    assert(unknown.length === 0, `fetch with no retry policy in ${unknown.join(', ')}: use src/utils/fetch-retry.ts`);
    const stale = Object.keys(POLICY).filter(f => !calls.includes(f));
    assert(stale.length === 0, `listed and calls no fetch: ${stale.join(', ')}`);
  });

  console.log = realLog;
  reported = true;
  for (const r of results) realLog(`${r.ok ? 'OK  ' : 'FAIL'} ${r.name}${r.ok ? '' : `: ${r.reason}`}`);
  const passed = results.filter(r => r.ok).length;
  realLog(`\n${passed}/${results.length} passed`);
  process.exit(passed === results.length ? 0 : 1);
}
main();
