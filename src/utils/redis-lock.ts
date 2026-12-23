/**
 * Redis-based distributed lock for preventing duplicate executions
 * Uses Upstash Redis for serverless-friendly persistent state
 */

import { redis } from './redis';
import { captureError } from '../lib/error-capture';
import { keyForLog } from '../lib/log-safe';

const VOICE_LOCK_KEY_PREFIX = 'voice:lock:';
// A voice note usually takes an extraction plus three matcher calls, about 50s at MEDIUM
// thinking. A Gemini call has no time limit of our own (src/services/gemini-retry.ts), so a
// job that runs longer keeps its lock alive (keepVoiceLock); this is how long it lasts after
// the last renewal, so a crashed job's lock still goes away.
const VOICE_LOCK_TTL_SECONDS = 120;

/**
 * Try to acquire a lock for media message processing (voice, photo, …)
 * @param fileUniqueId - Unique file ID from Telegram (consistent across retries), or a caller's own name for the job. That
 *   name may hold a chat id (`ask:<chat>:<message>`), so the log shows its fingerprint (keyForLog), never the name.
 * @param ttlSeconds - Lock lifetime; default suits fast voice jobs. Slower jobs
 *   (e.g. image OCR + retry) should pass a longer TTL so the lock doesn't expire
 *   mid-processing and let a webhook retry double-process.
 * @returns true if lock acquired, false if already locked (duplicate)
 */
export async function acquireVoiceLock(
  fileUniqueId: string,
  ttlSeconds: number = VOICE_LOCK_TTL_SECONDS
): Promise<boolean> {
  const lockKey = `${VOICE_LOCK_KEY_PREFIX}${fileUniqueId}`;

  try {
    const result = await redis.set(lockKey, Date.now(), { nx: true, ex: ttlSeconds });

    if (result === 'OK') {
      console.log(`[Voice Lock] Acquired ${keyForLog(fileUniqueId)}`);
      return true;
    }

    console.log(`[Voice Lock] Already held ${keyForLog(fileUniqueId)} - duplicate detected`);
    return false;
  } catch (error) {
    console.error('[Voice Lock] Error acquiring lock:', error);
    captureError(error, 'redis-lock', {}, 'warning');
    // On error, allow execution (better to have duplicates than no execution)
    return true;
  }
}

/**
 * Keeps a lock alive while its job runs: every third of `ttlSeconds` its expiry is pushed back
 * to `ttlSeconds`, so a long job (a Gemini read runs to Gemini's own limit) is never run twice
 * by a webhook retry that lands after a fixed expiry. Returns the stop; call it before the
 * release. A failed renewal is logged, and the lock then lives out its last expiry.
 */
export function keepLockAlive(lockKey: string, ttlSeconds: number): () => void {
  const timer = setInterval(() => {
    redis.expire(lockKey, ttlSeconds).catch(error => {
      console.error('[Lock] Could not extend a lock:', error);
      captureError(error, 'redis-lock', {}, 'warning');
    });
  }, Math.max(1, Math.floor(ttlSeconds / 3)) * 1000);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** keepLockAlive for acquireVoiceLock's lock, with the same TTL it was taken with. */
export function keepVoiceLock(fileUniqueId: string, ttlSeconds: number = VOICE_LOCK_TTL_SECONDS): () => void {
  return keepLockAlive(`${VOICE_LOCK_KEY_PREFIX}${fileUniqueId}`, ttlSeconds);
}

/**
 * Release the lock after voice message processing completes
 * @param fileUniqueId - Unique file ID from Telegram
 */
export async function releaseVoiceLock(fileUniqueId: string): Promise<void> {
  const lockKey = `${VOICE_LOCK_KEY_PREFIX}${fileUniqueId}`;

  try {
    await redis.del(lockKey);
    console.log(`[Voice Lock] Released ${keyForLog(fileUniqueId)}`);
  } catch (error) {
    console.error('[Voice Lock] Error releasing lock:', error);
    captureError(error, 'redis-lock', {}, 'warning');
    // Non-fatal - lock will auto-expire via TTL
  }
}
