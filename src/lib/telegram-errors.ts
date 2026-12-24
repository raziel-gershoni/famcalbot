import { isConnectFailure } from './connect-failures';

/**
 * What a failed Bot API call says, read from node-telegram-bot-api 2.x's errors by their `code` and fields (never
 * `instanceof`: the package ships an ESM and a CJS build, and a class from one is not the other's).
 * - refused: Telegram answered `{ ok: false }` (its status and words; a 429's wait in ms).
 * - no-answer: fetch threw, or a 5xx came back that is not Telegram's JSON (a gateway's page).
 * - unreadable: an answer under 500 that is not JSON (a proxy's page); its status is lost.
 * Anything else (our own bug, another library's error) is null.
 */
export type TelegramErrorInfo =
  | { kind: 'refused'; status: number; description: string; retryAfterMs: number | null }
  | { kind: 'no-answer'; code: string }
  | { kind: 'unreadable'; code: string };

export function telegramErrorInfo(error: unknown): TelegramErrorInfo | null {
  if (!(error instanceof Error)) return null;
  const e = error as Error & { code?: unknown; errorCode?: unknown; description?: unknown; parameters?: { retry_after?: unknown } };
  if (e.code === 'ETELEGRAM' && typeof e.errorCode === 'number') {
    const after = e.parameters?.retry_after;
    return {
      kind: 'refused',
      status: e.errorCode,
      description: typeof e.description === 'string' ? e.description : e.message,
      retryAfterMs: typeof after === 'number' ? after * 1000 : null,
    };
  }
  if (e.code === 'EFETCH' || e.code === 'ETIMEOUT') return { kind: 'no-answer', code: e.code };
  if (e.code === 'EPARSE') return { kind: 'unreadable', code: e.code };
  return null;
}

/** True when Telegram refused the call in words that contain `words` (an edit's "message is not modified", ...). */
export function telegramRefusalSays(error: unknown, words: string): boolean {
  const info = telegramErrorInfo(error);
  return info?.kind === 'refused' && info.description.includes(words);
}

/** One failure under fetch's error that is about opening the connection: `connect`, the name lookup, undici's connect timeout. */
function isOpeningFailure(cause: unknown): boolean {
  if (typeof cause !== 'object' || cause === null) return false;
  const { errors, syscall, code } = cause as { errors?: unknown; syscall?: unknown; code?: unknown };
  // Node tries a host's addresses one by one: an AggregateError holds one failure per address, and each must be proof
  if (Array.isArray(errors)) return errors.length > 0 && errors.every(isOpeningFailure);
  return syscall === 'connect' || syscall === 'getaddrinfo' || code === 'UND_ERR_CONNECT_TIMEOUT';
}

/** The reason Node gives under fetch's `TypeError: fetch failed`, when that is what failed a Bot API call. */
function reasonUnder(error: unknown): unknown {
  if (telegramErrorInfo(error)?.kind !== 'no-answer') return undefined;
  const fetchFailure = (error as Error).cause;
  return fetchFailure instanceof Error ? fetchFailure.cause : undefined;
}

/**
 * True only when a Bot API call's connection provably never got ready, so nothing was sent and asking again cannot send
 * twice: undici published that very error as a failed connection (connect-failures.ts: a reset inside the TLS handshake is
 * known only so), or its shape is one of opening a connection. Everything else is false, because the request may have
 * arrived: a reset once the connection was ready (the same `read ECONNRESET`), a closed socket, a timeout after
 * connecting, a mix of the two kinds, and any shape not known here.
 */
export function connectionNeverOpened(error: unknown): boolean {
  const reason = reasonUnder(error);
  return isConnectFailure(reason) || isOpeningFailure(reason);
}

/**
 * True when a failed send reached nobody: Telegram refused it, its connection never got ready, or it is no Bot API error
 * at all (our own failure before the call). After a lost or unreadable answer it is false: the person may have the message.
 */
export function nothingArrived(error: unknown): boolean {
  const info = telegramErrorInfo(error);
  return info === null || info.kind === 'refused' || connectionNeverOpened(error);
}

/** The system's code for a connection that failed (ECONNRESET, ETIMEDOUT, ...), for a log line: never the message, which can hold an address. */
export function connectionFailureCode(error: unknown): string {
  const code = (reasonUnder(error) as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : 'no code';
}
