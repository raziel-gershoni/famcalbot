/**
 * Scheduled WhatsApp summaries that never arrive (spec docs/superpowers/specs/2026-12-23-cleanup-batch-design.md §10).
 * WhatsApp takes a message for a phone that is gone and keeps it for up to 30 days, so a person who comes back would get
 * dozens at once. The daily, tomorrow and weather-only summaries ask `whatsAppSummariesPaused` before anything is made
 * for them (after the pause for Shabbat and the country mark): once nothing was delivered for 3 days and at least 3
 * summaries were sent in that time, only one a week goes out, until any message to the person arrives or they write.
 *
 * All of it is in Redis, with no database query: the person's undelivered summaries by the time sent (what is left once
 * a delivery, a refusal or the person's own message took the rest out), and whose message each id is, so a status, which
 * carries only the id, finds the person. An id holds the recipient's phone number, so it is kept only as its SHA-256.
 * Nothing here throws, and a Redis failure lets the summary go.
 */

import { createHash } from 'node:crypto';
import { redis } from '../../utils/redis';
import { REDIS_KEYS } from '../../config/redis-keys';
import { captureError } from '../../lib/error-capture';
import { errorKindForLog } from '../../lib/log-safe';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/**
 * As long as WhatsApp keeps an undelivered message, and the most the Privacy Policy lets a cache copy last: whose message
 * an id is, and each undelivered summary, end 30 days after their own send, whatever is sent later. A summary is a field
 * of the person's hash with its own expiry, since a whole key's would have to outlive its newest one. A shorter life
 * breaks the pause: a Shabbat or Yom Tov can put a retry off for days, and the last 3 sends must still be there.
 */
const KEEP_SECONDS = 30 * 24 * 60 * 60;
/** For an id whose status came first: with the mark's minutes before it, still under 30 days. Only its "read" can follow. */
const SETTLED_KEEP_SECONDS = 29 * 24 * 60 * 60;

/** With nothing delivered for this long, and this many summaries sent in that time, the summaries pause. */
export const PAUSE_AFTER_MS = 3 * DAY_MS;
export const MIN_SENDS = 3;
/** The week between retries, 2 hours short: the same hour a week later can come early by the clock change and the run's own pace. */
const RETRY_AFTER_MS = 7 * DAY_MS - 2 * HOUR_MS;
/** The retry is one summary's: the other kind asking in the same hour, before this one is written down, is left out. */
const RETRY_CLAIM_SECONDS = 60 * 60;
/** A status can come before its send is written down (moments); a reply's, which nothing writes down, leaves the same mark. */
const EARLY_STATUS_SECONDS = 10 * 60;

/** As long as Meta asks again for a payload it got no 200 for. */
const FAILURE_SEEN_SECONDS = 7 * 24 * 60 * 60;

const ARRIVED = 'arrived';
const REFUSED = 'refused';

/** A WhatsApp message id as a Redis key may hold it: it has the phone number in it, so its SHA-256 only. */
export const whatsAppIdHash = (messageId: string | number): string => createHash('sha256').update(String(messageId)).digest('hex');

function failed(what: string, stage: string, error: unknown, userId?: number): void {
  console.error(`[wa-undelivered] ${userId === undefined ? '' : `user ${userId}: `}could not ${what} (${errorKindForLog(error)})`);
  captureError(error, 'wa-undelivered', { user_id: userId, stage }, 'warning');
}

/** Meta's `timestamp` (unix seconds, a string or a number) as epoch ms; missing, not a number or in the future, `now`. */
export function metaInstant(timestamp: unknown, now: number): number {
  const seconds = typeof timestamp === 'number' ? timestamp : typeof timestamp === 'string' ? Number(timestamp) : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, now) : now;
}

/** The person's phone was reached at `at`: every summary sent up to then came with it. */
async function reached(userId: number, at: number, hash?: string): Promise<void> {
  const key = REDIS_KEYS.waUndelivered(userId);
  const sent = await redis.hgetall<Record<string, number | string>>(key);
  // The arrived one by its id: Meta's clock is in whole seconds, so its time can read a moment before the send's
  const came = Object.entries(sent ?? {}).filter(([id, sentAt]) => id === hash || Number(sentAt) <= at).map(([id]) => id);
  if (came.length === 0) return;
  const cleared = Number(await redis.hdel(key, ...came));
  if (cleared >= MIN_SENDS) console.log(`[wa-undelivered] user ${userId}: a message arrived; ${cleared} undelivered summaries no longer counted`);
}

/** Writes down whose message the id is, and settles a status that came first. */
async function rememberSend(userId: number, hash: string, now: number): Promise<void> {
  const key = REDIS_KEYS.waSent(hash);
  if ((await redis.set(key, String(userId), { nx: true, ex: KEEP_SECONDS })) === 'OK') return;
  const early = await redis.get<string | number>(key);
  // The person stands in for the mark, so a later "read" finds them
  await redis.set(key, String(userId), { ex: SETTLED_KEEP_SECONDS });
  if (early === ARRIVED) await reached(userId, now, hash);
  else if (early === REFUSED) await redis.hdel(REDIS_KEYS.waUndelivered(userId), hash);
}

/** A scheduled summary WhatsApp took, by the id it answered with. */
export async function noteWhatsAppSummarySent(userId: number, messageId: string | number | undefined, now: number = Date.now()): Promise<void> {
  if (!messageId) {
    console.warn(`[wa-undelivered] user ${userId}: a summary was sent with no message id; not counted`);
    return;
  }
  try {
    const hash = whatsAppIdHash(messageId);
    const key = REDIS_KEYS.waUndelivered(userId);
    // Counted before the id is written down: a status in between finds no person and leaves its mark for rememberSend
    // One transaction, so an entry never exists without its life
    await redis.multi().hset(key, { [hash]: now }).hexpire(key, hash, KEEP_SECONDS).exec();
    await rememberSend(userId, hash, now);
  } catch (error) {
    failed('write down a summary', 'record', error, userId);
  }
}

/** Any other scheduled message or notice to the person: not counted, but its arrival ends the pause. */
export async function noteWhatsAppSent(userId: number, messageId: string | number | undefined): Promise<void> {
  if (!messageId) return;
  try {
    await rememberSend(userId, whatsAppIdHash(messageId), Date.now());
  } catch (error) {
    failed('write down a message', 'record', error, userId);
  }
}

/** A "delivered" or "read" status. The same one again changes nothing: it clears what was sent up to its own time only. */
export async function noteWhatsAppArrived(messageId: string, timestamp: unknown, now: number = Date.now()): Promise<void> {
  let userId: number | undefined;
  try {
    const hash = whatsAppIdHash(messageId);
    const key = REDIS_KEYS.waSent(hash);
    if ((await redis.set(key, ARRIVED, { nx: true, ex: EARLY_STATUS_SECONDS })) === 'OK') return;
    const owner = Number(await redis.get<string | number>(key));
    if (!Number.isInteger(owner) || owner <= 0) return;
    userId = owner;
    await reached(userId, metaInstant(timestamp, now), hash);
  } catch (error) {
    failed('record a delivery', 'delivered', error, userId);
  }
}

/** A "failed" status: Meta refused the message and keeps nothing, so it isn't counted. It proves nothing either way. */
export async function noteWhatsAppRefused(messageId: string): Promise<void> {
  let userId: number | undefined;
  try {
    const hash = whatsAppIdHash(messageId);
    const key = REDIS_KEYS.waSent(hash);
    if ((await redis.set(key, REFUSED, { nx: true, ex: EARLY_STATUS_SECONDS })) === 'OK') return;
    const owner = Number(await redis.get<string | number>(key));
    if (!Number.isInteger(owner) || owner <= 0) return;
    userId = owner;
    await redis.hdel(REDIS_KEYS.waUndelivered(userId), hash);
  } catch (error) {
    failed('record a refusal', 'refused', error, userId);
  }
}

/**
 * Whether a "failed" status is read for the first time: Meta delivers a payload again for 7 days when a message in it was
 * not answered 200. A failure of Redis is a first time.
 */
export async function firstWhatsAppFailure(messageId: string): Promise<boolean> {
  try {
    return (await redis.set(REDIS_KEYS.waFailureSeen(whatsAppIdHash(messageId)), '1', { nx: true, ex: FAILURE_SEEN_SECONDS })) === 'OK';
  } catch (error) {
    failed('mark a refusal as read', 'refused-once', error);
    return true;
  }
}

/** The person wrote, tapped or reacted at `at` (noteWhatsAppWindow calls it; the webhook itself for what opens no window). */
export async function noteWhatsAppHeardFrom(userId: number, at: number): Promise<void> {
  try {
    await reached(userId, at);
  } catch (error) {
    failed('record their message', 'inbound', error, userId);
  }
}

/**
 * Whether a scheduled summary (`kind` names it) must be left out: true logs the one line, and the caller sends nothing on
 * WhatsApp and marks nothing as sent. False for everyone else, for the week's one retry, and when Redis fails.
 */
export async function whatsAppSummariesPaused(userId: number, kind: string, now: number = Date.now()): Promise<boolean> {
  try {
    const rows = await redis.hgetall<Record<string, number | string>>(REDIS_KEYS.waUndelivered(userId));
    const sentAt = Object.values(rows ?? {}).map(Number).sort((a, b) => a - b);
    if (sentAt.length < MIN_SENDS || now - sentAt[0] < PAUSE_AFTER_MS) return false;
    if (now - sentAt[sentAt.length - 1] >= RETRY_AFTER_MS && (await redis.set(REDIS_KEYS.waUndeliveredRetry(userId), '1', { nx: true, ex: RETRY_CLAIM_SECONDS })) === 'OK') {
      console.log(`[wa-undelivered] user ${userId}: ${kind} goes out as the week's retry`);
      return false;
    }
    console.log(`[wa-undelivered] skipped ${kind} on WhatsApp for user ${userId}: ${sentAt.length} sent, none delivered`);
    return true;
  } catch (error) {
    failed(`read what was delivered; ${kind} goes out`, 'read', error, userId);
    return false;
  }
}
