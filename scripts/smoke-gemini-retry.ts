// Smoke test for the one Gemini retry policy, src/services/gemini-retry.ts (CLAUDE.md, the third-party retry rule),
// and the callers whose failure it fixes (December 2026: voice notes failed after a 45 s cut on every completion and
// after one 1 s retry of Gemini's "high demand" 503):
//
//   v   geminiRetryVerdict: 408, 429 (with the wait its retryDelay asks), 5xx and no status are retried; any other 4xx
//       is not.
//   l   withGeminiRetry runs fetch-retry's loop with a 2 s base: up to 3 retries, waits of random() * 2 s * 2^n, for an
//       overload or no answer; an answer that could not be used is asked again once; a refusal fails at once; a 429
//       asking more than 10 s fails at once (the speech request's 429 carries its ask too); a parse error's text (the
//       model's words) never reaches the error or a console line.
//   a   generateAICompletion (the real ai-provider, its SDK call faked) sends no abort signal (no timeout of our own),
//       and rides out three 503s.
//   s   a summary the model could not write is '' (deliverSummary answers it with the person's own "could not
//       generate" line and makes no voice note), never the old English apology; the week lookahead throws, so the
//       command pipeline answers with its busy line, which a 503 now gets (isAIOverloadError).
//   t   the speech request has no time limit of its own: only a caller's timeoutMs sets a signal.
//   k   a media job's lock is kept alive while the job runs (keepLockAlive), and the command pipeline has no time limit
//       of its own, so a long Gemini read is neither run twice nor answered "took too long" while it still runs.
//
// No network: the SDK's generateContent and global fetch are replaced; the loop's waits are recorded, not slept.
//   npx tsx scripts/smoke-gemini-retry.ts

import Module from 'node:module';
import path from 'node:path';
import type { CalendarAssignment, UserConfig } from '../src/types';
import type { WeekLookahead } from '../src/services/week-lookahead';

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

const show = (v: unknown) => JSON.stringify(v);

// ---- Module fakes: Sentry; @hebcal/core is ESM-only and claude.ts imports it (see smoke-summary-prompt-parity.ts) ----

const ModuleInternals = Module as unknown as {
  new (id: string): { filename: string; loaded: boolean; exports: unknown };
  _resolveFilename: (request: string, ...rest: unknown[]) => string;
  _cache: Record<string, unknown>;
};
const resolveFilename = ModuleInternals._resolveFilename;
ModuleInternals._resolveFilename = function (request: string, ...rest: unknown[]) {
  if (request === '@hebcal/core') return path.resolve(__dirname, '../node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, ...rest);
};
function stub(file: string, exports: Record<string, unknown>) {
  const filename = path.resolve(__dirname, '../src', file);
  const mod = new ModuleInternals(filename);
  Object.assign(mod, { filename, loaded: true, exports });
  ModuleInternals._cache[filename] = mod;
}

const captured: string[] = [];
stub('lib/error-capture.ts', {
  captureError: (_error: unknown, context: string) => { captured.push(context); },
  captureWarning: () => {},
  captureInfo: () => {},
});
stub('utils/error-notifier.ts', { notifyAdminWarning: async () => {}, notifyAdminError: async () => {} });
stub('services/analytics-service.ts', { trackActivityAsync: () => {}, addBreadcrumb: () => {} });
const expires: Array<[string, number]> = [];
stub('utils/redis.ts', { redis: { expire: async (key: string, seconds: number) => { expires.push([key, seconds]); return 1; } } });

// ---- Console capture: every line the run prints, to check what reaches the logs ----

const lines: string[] = [];
const original = { log: console.log, warn: console.warn, error: console.error };
for (const level of ['log', 'warn', 'error'] as const) {
  console[level] = (...args: unknown[]) => {
    lines.push(args.map(a => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : show(a))).join(' '));
  };
}

// ---- The loop's seam: waits recorded, jitter at its ceiling ----

const waits: number[] = [];

/** Gemini's SDK error, as @google/genai throws it: the status and the API's JSON body as the message. */
function apiError(status: number, body: object = {}): Error {
  const error = new Error(JSON.stringify({ error: { code: status, ...body } })) as Error & { status: number };
  error.name = 'ApiError';
  error.status = status;
  return error;
}

function reset() {
  waits.length = 0;
  lines.length = 0;
  captured.length = 0;
}

async function main() {
  const { __useRetryForTests } = await import('../src/utils/fetch-retry');
  __useRetryForTests({ sleep: async (ms: number) => { waits.push(ms); }, random: () => 1 });
  const { geminiRetryVerdict, parseModelJson, withGeminiRetry, GEMINI_RETRY_BASE_MS } = await import('../src/services/gemini-retry');
  const ai = await import('../src/services/ai-provider');
  const { generateSummary, generateWeekLookahead } = await import('../src/services/claude');
  const { isAIOverloadError } = await import('../src/services/telegram/command-pipeline');
  const { synthesizeSpeech } = await import('../src/services/gemini-tts');

  // The real client, with its one network call replaced.
  const requests: Array<{ config?: Record<string, unknown> }> = [];
  let answers: Array<Error | string> = [];
  const models = ai.getGemini().models as unknown as { generateContent: (request: { config?: Record<string, unknown> }) => Promise<unknown> };
  models.generateContent = async (request) => {
    requests.push(request);
    const next = answers.shift();
    if (next === undefined) throw new Error('the test gave no answer for this call');
    if (next instanceof Error) throw next;
    return { text: next, candidates: [{ finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } };
  };

  await check('v: 408, 429, 500, 503, 504 and no status are retried; 400, 401, 403 and 404 are not', async () => {
    for (const status of [408, 429, 500, 503, 504]) assert(geminiRetryVerdict(apiError(status)).retry, `${status} not retried`);
    for (const status of [400, 401, 403, 404]) assert(!geminiRetryVerdict(apiError(status)).retry, `${status} retried`);
    assert(geminiRetryVerdict(new TypeError('fetch failed')).retry, 'no answer not retried');
    assert(geminiRetryVerdict(new Error('Gemini returned empty response')).retry, 'an empty answer not retried');
  });

  await check("v: a 429's retryDelay is the wait it asks for", async () => {
    const error = apiError(429, { status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '17s' }] });
    const verdict = geminiRetryVerdict(error);
    assert(verdict.retry && verdict.askedMs === 17_000, show(verdict));
  });

  await check('l: two 503s, then an answer: 3 calls, waits of 2 s and 4 s', async () => {
    let calls = 0;
    const got = await withGeminiRetry('[t]', async () => {
      calls++;
      if (calls < 3) throw apiError(503, { status: 'UNAVAILABLE' });
      return 'ok';
    });
    assert(got === 'ok' && calls === 3, `got ${got} after ${calls} calls`);
    assert(show(waits) === show([GEMINI_RETRY_BASE_MS, 2 * GEMINI_RETRY_BASE_MS]) && GEMINI_RETRY_BASE_MS === 2000, `waits ${show(waits)}`);
  });

  await check('l: four 503s: the 4th error is thrown after 3 retries (2 s, 4 s, 8 s)', async () => {
    let calls = 0;
    const errors: Error[] = [];
    let thrown: unknown;
    try {
      await withGeminiRetry('[t]', async () => {
        calls++;
        const error = apiError(503);
        errors.push(error);
        throw error;
      });
    } catch (error) {
      thrown = error;
    }
    assert(calls === 4 && thrown === errors[3], `calls ${calls}, the last error thrown: ${thrown === errors[3]}`);
    assert(show(waits) === show([2000, 4000, 8000]), `waits ${show(waits)}`);
  });

  await check('l: a 400 fails at once', async () => {
    let calls = 0;
    let thrown: unknown;
    try {
      await withGeminiRetry('[t]', async () => { calls++; throw apiError(400); });
    } catch (error) {
      thrown = error;
    }
    assert(calls === 1 && (thrown as { status?: number }).status === 400 && waits.length === 0, `calls ${calls}, waits ${show(waits)}`);
  });

  await check('l: a 429 asking 30 s fails at once; one asking 3 s waits 3 s', async () => {
    const quota = apiError(429, { details: [{ retryDelay: '30s' }] });
    let calls = 0;
    try {
      await withGeminiRetry('[t]', async () => { calls++; throw quota; });
    } catch { /* expected */ }
    assert(calls === 1 && waits.length === 0, `30 s: calls ${calls}, waits ${show(waits)}`);

    calls = 0;
    const got = await withGeminiRetry('[t]', async () => {
      calls++;
      if (calls === 1) throw apiError(429, { details: [{ retryDelay: '3s' }] });
      return 'ok';
    });
    assert(got === 'ok' && show(waits) === show([3000]), `3 s: waits ${show(waits)}`);
  });

  await check("l: a parse error's text (the model's words) reaches neither the error nor a console line", async () => {
    const words = 'Dentist with Noa';
    let thrown: unknown;
    try {
      await withGeminiRetry('[t]', async () => JSON.parse(`{"title": "${words}" oops`));
    } catch (error) {
      thrown = error;
    }
    assert(thrown instanceof SyntaxError, `thrown ${String(thrown)}`);
    assert(!thrown.message.includes(words), `the error says: ${thrown.message}`);
    assert(waits.length === 1, `a bad answer is asked again once: waits ${show(waits)}`);
    const leaked = lines.filter(line => line.includes(words));
    assert(leaked.length === 0, `console lines with the words: ${show(leaked)}`);
  });

  await check('l: an answer that could not be used is asked again once; no answer (fetch failed) up to 3 times', async () => {
    let calls = 0;
    try {
      await withGeminiRetry('[t]', async () => { calls++; throw new Error('Gemini returned empty response'); });
    } catch { /* expected */ }
    assert(calls === 2, `an empty answer: ${calls} calls`);

    calls = 0;
    try {
      await withGeminiRetry('[t]', async () => { calls++; throw new TypeError('fetch failed'); });
    } catch { /* expected */ }
    assert(calls === 4, `no answer: ${calls} calls`);

    calls = 0;
    const reset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    try {
      await withGeminiRetry('[t]', async () => { calls++; throw reset; });
    } catch { /* expected */ }
    assert(calls === 4, `a cut connection: ${calls} calls`);
  });

  await check("l: the speech request's 429 carries the wait its RetryInfo asks for; 40 s fails at once", async () => {
    const realFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response(JSON.stringify({ error: { code: 429, message: 'Resource has been exhausted', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '40s' }] } }), { status: 429 });
    }) as typeof fetch;
    let thrown: unknown;
    try {
      await withGeminiRetry('[TTS]', () => synthesizeSpeech({ apiKey: 'k', model: 'm', text: 'hello', voiceName: 'Schedar' }));
    } catch (error) {
      thrown = error;
    } finally {
      globalThis.fetch = realFetch;
    }
    assert((thrown as { retryAfterMs?: number }).retryAfterMs === 40_000, `retryAfterMs ${show((thrown as { retryAfterMs?: number })?.retryAfterMs)}`);
    assert(calls === 1 && waits.length === 0, `calls ${calls}, waits ${show(waits)}`);
  });

  await check('a: generateAICompletion sends no abort signal and rides out three 503s', async () => {
    requests.length = 0;
    answers = [apiError(503), apiError(503), apiError(503), 'the summary'];
    const result = await ai.generateAICompletion('prompt');
    assert(result.text === 'the summary', `text ${result.text}`);
    assert(requests.length === 4, `${requests.length} requests`);
    for (const request of requests) {
      assert(request.config && !('abortSignal' in request.config), `config ${show(Object.keys(request.config ?? {}))}`);
    }
  });

  await check('a: generateAICompletion gives up at once on a 400 and keeps its status', async () => {
    requests.length = 0;
    answers = [apiError(400)];
    let thrown: unknown;
    try {
      await ai.generateAICompletion('prompt');
    } catch (error) {
      thrown = error;
    }
    assert(requests.length === 1 && (thrown as { status?: number }).status === 400, `requests ${requests.length}, ${String(thrown)}`);
  });

  await check("s: a summary the model could not write is '', not the English apology, and Sentry hears of it", async () => {
    answers = [apiError(503), apiError(503), apiError(503), apiError(503)];
    const text = await generateSummary(
      [], [], [], 'Dana', 'Dana', 'female', undefined, undefined, undefined, 'primary',
      new Date('2026-12-02T10:00:00Z'), false, undefined, undefined, 'he', undefined, false, undefined, 'Asia/Jerusalem',
    );
    assert(text === '', `the summary: ${show(text)}`);
    assert(captured.includes('claude-ai-summary'), `captured ${show(captured)}`);
    assert(!lines.some(line => line.includes('Sorry, I could not generate')), 'the apology was printed');
  });

  await check('s: the week lookahead throws (the command pipeline answers it), and a 503 is the busy line', async () => {
    answers = [apiError(503), apiError(503), apiError(503), apiError(503)];
    const start = new Date('2026-12-03T09:00:00Z');
    const lookahead = {
      events: [{ summary: 'Dentist', start, end: new Date('2026-12-03T10:00:00Z'), day: '2026-12-03', calendarName: 'Home', calendarId: 'home', isAllDay: false }],
      dateRange: { start, end: new Date('2026-12-09T22:00:00Z') },
      timezone: 'Asia/Jerusalem',
    } as unknown as WeekLookahead;
    const user = { id: 1, name: 'Dana', englishName: 'Dana', gender: 'female', language: 'he', culture: 'jewish', globalRules: [] } as unknown as UserConfig;
    const calendars = [{ calendarId: 'home', calendarName: 'Home', labels: [] }] as unknown as CalendarAssignment[];
    let thrown: unknown;
    let text: string | undefined;
    try {
      text = await generateWeekLookahead(lookahead, user, 'he', undefined, false, undefined, calendars);
    } catch (error) {
      thrown = error;
    }
    assert(text === undefined && (thrown as { status?: number }).status === 503, `text ${show(text)}, thrown ${String(thrown)}`);
    assert(isAIOverloadError(thrown), 'a 503 is not the busy line');
  });

  await check("j: a model's answer read outside the loop that does not parse throws an error that never quotes it", async () => {
    assert(parseModelJson('{"a": 1}').a === 1, 'a good answer was not read');
    let thrown: unknown;
    try { parseModelJson('{"title": Dentist with Noa}'); } catch (e) { thrown = e; }
    assert(thrown instanceof SyntaxError && !String(thrown.stack).includes('Dentist') && thrown.cause === undefined, `thrown ${String(thrown)}`);
  });

  await check("t: the speech request sets no time limit of its own; a caller's timeoutMs does", async () => {
    const signals: unknown[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      signals.push(init?.signal);
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: Buffer.alloc(4).toString('base64') } }] } }] }), { status: 200 });
    }) as typeof fetch;
    try {
      await synthesizeSpeech({ apiKey: 'k', model: 'm', text: 'hello', voiceName: 'Schedar' });
      await synthesizeSpeech({ apiKey: 'k', model: 'm', text: 'hello', voiceName: 'Schedar', timeoutMs: 20_000 });
    } finally {
      globalThis.fetch = realFetch;
    }
    assert(signals[0] === undefined, 'a signal without timeoutMs');
    assert(signals[1] instanceof AbortSignal, 'no signal with timeoutMs');
  });

  await check("k: a lock is kept alive every third of its TTL while the job runs, and not after it stops", async () => {
    const { keepLockAlive } = await import('../src/utils/redis-lock');
    expires.length = 0;
    const stop = keepLockAlive('voice:lock:f1', 3);
    await new Promise(resolve => setTimeout(resolve, 2_300));
    stop();
    const renewed = expires.length;
    await new Promise(resolve => setTimeout(resolve, 1_200));
    assert(renewed === 2 && expires.every(([key, seconds]) => key === 'voice:lock:f1' && seconds === 3), `renewals ${show(expires)}`);
    assert(expires.length === renewed, `renewed after the stop: ${show(expires)}`);
  });

  await check('k: the command pipeline lets a long operation finish (no "took too long" of its own)', async () => {
    const { executeCommand } = await import('../src/services/telegram/command-pipeline');
    // Any timer of a minute or more fires at once: a limit of our own would win the race.
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) =>
      realSetTimeout(fn, (ms ?? 0) >= 10_000 ? 0 : ms, ...rest)) as typeof setTimeout;
    const sent: string[] = [];
    let delivered: unknown;
    try {
      const ok = await executeCommand({
        chatId: 1,
        language: 'en',
        messagingService: {
          sendTypingIndicator: async () => {},
          sendMessage: async (_chat: unknown, text: string) => { sent.push(text); },
        } as never,
        errorKey: 'generic',
        commandName: 'Smoke',
        operation: () => new Promise<string>(resolve => realSetTimeout(() => resolve('the answer'), 50)),
        onSuccess: async result => { delivered = result; },
      });
      assert(ok === true, 'executeCommand did not finish');
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    assert(delivered === 'the answer' && sent.length === 0, `delivered ${show(delivered)}, sent ${show(sent)}`);
  });

  __useRetryForTests(null);
  Object.assign(console, original);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n      ${r.reason}`}`);
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch(error => {
  Object.assign(console, original);
  console.error(error);
  process.exit(1);
});
