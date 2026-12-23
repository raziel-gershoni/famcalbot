/**
 * Redis-based distributed lock for preventing duplicate executions
 * Uses Upstash Redis for serverless-friendly persistent state
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { redis } from './redis';
import { captureError } from '../lib/error-capture';
import { keyForLog } from '../lib/log-safe';

const VOICE_LOCK_KEY_PREFIX = 'voice:lock:';
// A voice note usually takes an extraction plus three matcher calls, about 50s at MEDIUM
// thinking. A Gemini call has no time limit of our own (src/services/gemini-retry.ts), so a
// job that runs longer keeps its lock alive (keepVoiceLock); this is how long it lasts after
// the last renewal, so a crashed job's lock still goes away.
const VOICE_LOCK_TTL_SECONDS = 120;

/** Whose work is running: the claim key of the Telegram update or WhatsApp message being handled; nobody's for anything else. */
const lockHolder = new AsyncLocalStorage<string>();

/**
 * Runs `work` as `holder`: the locks acquireVoiceLock takes inside carry its name, and the same holder may take one of them
 * again. Only for a holder that has one live run at a time (a webhook's delivery under its claim, handleDeliveryOnce): a
 * lock already in its name is then what a killed run left behind, and must not drop the delivery that redoes the work.
 */
export function asLockHolder<T>(holder: string, work: () => Promise<T>): Promise<T> {
  return lockHolder.run(holder, work);
}

/**
 * Try to acquire a lock for media message processing (voice, photo, …)
 * @param fileUniqueId - Unique file ID from Telegram (consistent across retries), or a caller's own name for the job. That
 *   name may hold a chat id (`ask:<chat>:<message>`), so the log shows its fingerprint (keyForLog), never the name.
 * @param ttlSeconds - Lock lifetime; default suits fast voice jobs. Slower jobs
 *   (e.g. image OCR + retry) should pass a longer TTL so the lock doesn't expire
 *   mid-processing and let a webhook retry double-process.
 * @returns true if lock acquired (or left behind by a killed run of the same holder, asLockHolder), false if already locked (duplicate)
 */
export async function acquireVoiceLock(
  fileUniqueId: string,
  ttlSeconds: number = VOICE_LOCK_TTL_SECONDS
): Promise<boolean> {
  const lockKey = `${VOICE_LOCK_KEY_PREFIX}${fileUniqueId}`;
  const holder = lockHolder.getStore();

  try {
    const result = await redis.set(lockKey, holder ?? Date.now(), { nx: true, ex: ttlSeconds });

    if (result === 'OK') {
      console.log(`[Voice Lock] Acquired ${keyForLog(fileUniqueId)}`);
      return true;
    }

    if (holder && (await redis.get<string | number>(lockKey)) === holder) {
      await redis.set(lockKey, holder, { ex: ttlSeconds });
      console.log(`[Voice Lock] Taken over ${keyForLog(fileUniqueId)}: a killed run of the same delivery left it`);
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
 * release. A renewal already on its way can still reach Redis after the stop, so it only ever
 * lengthens an expiry (GT) and cannot cut short what the caller wrote there since. A failed
 * renewal is logged, and the lock then lives out its last expiry.
 */
export function keepLockAlive(lockKey: string, ttlSeconds: number): () => void {
  const timer = setInterval(() => {
    redis.expire(lockKey, ttlSeconds, 'GT').catch(error => {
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
