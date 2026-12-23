/**
 * A person in a country Meta doesn't let our WhatsApp number message (error 130497; spec
 * docs/superpowers/specs/2026-12-23-cleanup-batch-design.md §4). The status webhook marks them for 7 days, and every
 * scheduled WhatsApp send asks `whatsAppCountryBlocked` first, before anything is made for it. The first one after the
 * 7 days goes out as the retry; a new refusal starts another 7. It is not User.unreachableSince, which would take the
 * person out of everything: their Telegram copies and the replies to their own messages go on. No database query.
 */

import { redis } from '../../utils/redis';
import { REDIS_KEYS } from '../../config/redis-keys';
import { captureError } from '../../lib/error-capture';
import { errorKindForLog } from '../../lib/log-safe';

const COUNTRY_BLOCK_TTL_SECONDS = 7 * 24 * 60 * 60;

/** Marks the person after a 130497. Never throws: a lost mark costs one more refused send. */
export async function markCountryBlocked(userId: number): Promise<void> {
  try {
    await redis.set(REDIS_KEYS.waCountryBlocked(userId), '1', { ex: COUNTRY_BLOCK_TTL_SECONDS });
    console.warn(`[wa-country] user ${userId}: Meta refuses their country (130497); no scheduled WhatsApp sends for 7 days`);
  } catch (error) {
    console.error(`[wa-country] user ${userId}: could not record the refusal (${errorKindForLog(error)})`);
    captureError(error, 'wa-country', { user_id: userId, stage: 'record' }, 'warning');
  }
}

/**
 * Whether a send of `kind` to the person must be left out: true logs the one line, and the caller sends nothing on
 * WhatsApp and marks nothing as sent. A Redis failure is false: the send goes, and Meta refuses it at worst.
 */
export async function whatsAppCountryBlocked(userId: number, kind: string): Promise<boolean> {
  try {
    if ((await redis.get(REDIS_KEYS.waCountryBlocked(userId))) == null) return false;
  } catch (error) {
    console.error(`[wa-country] user ${userId}: could not read the mark (${errorKindForLog(error)}); ${kind} goes out`);
    captureError(error, 'wa-country', { user_id: userId, stage: 'read' }, 'warning');
    return false;
  }
  console.log(`[wa-country] skipped ${kind} on WhatsApp for user ${userId}: Meta refuses their country (130497)`);
  return true;
}
