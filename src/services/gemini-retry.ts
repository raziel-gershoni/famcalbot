/**
 * The one retry policy for a call to Gemini: the model through @google/genai (ai-provider's completions, the extraction
 * of a forwarded text, a voice note or a photo, the corrections, the speech check) and the speech request's own fetch
 * (gemini-tts). It is src/utils/fetch-retry.ts's loop with Gemini's verdict and a 2 s base, so an overload ("This model
 * is currently experiencing high demand", a 503) or no answer gets up to 3 more tries over about 14 s at most, each wait a
 * random part of 2 s, 4 s and 8 s. An answer that came back but could not be used (empty, not JSON, our own reading of it
 * failing) is asked again once, as before this policy: each try is a full paid call, and a second rarely helps.
 *
 * No timeout of our own (CLAUDE.md): a call runs to Gemini's own limit, and the retry is what handles its failure. A
 * 45 s cut on every completion dropped the voice show's script when the model took longer (December 2026).
 *
 * The voice show's lines are the one exception: dialogue-tts keeps its own per-line timeout and retries, from the voice
 * show's spec (docs/superpowers/specs/2026-10-12-two-host-voice-show-design.md).
 */

import { retryWithBackoff, type RetryOptions, type RetryVerdict } from '../utils/fetch-retry';

/** A retry n (0, 1, 2) waits random() * 2 s * 2^n at most. */
export const GEMINI_RETRY_BASE_MS = 2_000;

function statusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

/** An answer that could not be used is asked again this many times. */
const MAX_ANSWER_RETRIES = 1;

/**
 * The wait a 429 asks for in its RetryInfo ("retryDelay": "17s"): the speech request's TtsHttpError carries it, the
 * SDK's ApiError has it in its message (the API's JSON error).
 */
function askedWaitMs(error: unknown): number | undefined {
  const carried = (error as { retryAfterMs?: unknown } | null)?.retryAfterMs;
  if (typeof carried === 'number') return carried;
  const message = error instanceof Error ? error.message : '';
  const match = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(message);
  return match ? Math.ceil(Number(match[1]) * 1000) : undefined;
}

/**
 * Whether a failed Gemini call is worth another try. A 408, a 429 (the wait it asks for counts, and one over the loop's
 * 10 s cap fails at once: a spent quota is no blip) and a 5xx are; another 4xx (a bad request, a refused key, a file
 * Gemini will not read) is not. A failure with no status is: no answer (the fetch threw), or an answer the caller could
 * not use (empty, not JSON), which withGeminiRetry asks again only once.
 */
export function geminiRetryVerdict(error: unknown): RetryVerdict {
  const status = statusOf(error);
  if (status === undefined) return { retry: true };
  if (status === 408 || status === 429 || status >= 500) return { retry: true, askedMs: askedWaitMs(error) };
  return { retry: false };
}

/** No answer at all: the connection failed or was cut (fetch's TypeError, or an error with a system or undici code). */
function isNoAnswer(error: unknown): boolean {
  const codeOf = (e: unknown) => (e as { code?: unknown } | null)?.code;
  const hasNetworkCode = (e: unknown) => typeof codeOf(e) === 'string' && /^(E[A-Z]+|UND_ERR)/.test(codeOf(e) as string);
  if (hasNetworkCode(error) || hasNetworkCode((error as { cause?: unknown } | null)?.cause)) return true;
  return error instanceof TypeError && /fetch failed|terminated|network/i.test(error.message);
}

export interface GeminiRetryOptions {
  /** A caller's own verdict, e.g. "stop: the clip has no speech". Default geminiRetryVerdict. */
  retryable?: (error: unknown) => RetryVerdict;
  /** Once, before the last error is thrown. The caller logs its own failure; this is for why the loop stopped. */
  onGiveUp?: RetryOptions['onGiveUp'];
}

/** What stands in for a parse error, whose message quotes the model's answer. */
const unparsable = () => new SyntaxError('the answer could not be parsed (its text is not logged)');

/**
 * JSON.parse for a model's answer read outside withGeminiRetry (which does the same to a parse error thrown inside it): the
 * error it throws never quotes the answer, so it can be logged and reported.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw model JSON, read field by field by the caller
export function parseModelJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    throw unparsable();
  }
}

/**
 * Runs `attempt` (one Gemini call, and the reading of its answer when a bad answer is worth asking again) with the
 * policy above. Throws the last error once it gives up. The loop logs each retry as `<label> <message>`: a parse
 * error's message quotes the model's answer, which can hold a person's words, so it is replaced by one that does not.
 */
export function withGeminiRetry<T>(label: string, attempt: () => Promise<T>, options: GeminiRetryOptions = {}): Promise<T> {
  const verdictOf = options.retryable ?? geminiRetryVerdict;
  let answerRetries = 0;
  const retryable = (error: unknown): RetryVerdict => {
    const verdict = verdictOf(error);
    if (!verdict.retry || statusOf(error) !== undefined || isNoAnswer(error)) return verdict;
    // An answer we could not use: once more, then the caller's failure path.
    return answerRetries++ < MAX_ANSWER_RETRIES ? verdict : { retry: false };
  };
  return retryWithBackoff(
    async () => {
      try {
        return await attempt();
      } catch (error) {
        if (error instanceof SyntaxError) throw unparsable();
        throw error;
      }
    },
    {
      label,
      baseMs: GEMINI_RETRY_BASE_MS,
      retryable,
      onGiveUp: options.onGiveUp ?? ((error, info) => console.warn(`${label} gave up (${info.why})`)),
    },
  );
}
