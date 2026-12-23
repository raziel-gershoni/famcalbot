/**
 * One delivery of a webhook handled once, for Telegram's updates and WhatsApp's messages (webhook-handlers.ts).
 *
 * The answer goes out only after the work, so a slow one can outlast the platform's wait, and the same thing is delivered
 * again. Its key is claimed first, and the claim becomes a "done" mark at the end. A second delivery is answered 200 and
 * dropped once the work is done; before that it gets a 503, so the platform asks again, and finds the mark, or no claim
 * when the process that held it was killed (a deploy, an out-of-memory crash), and then it is handled in full. A failure
 * gives the claim back and goes on to the caller, whose 500 brings the next delivery. With Redis down it is handled unclaimed.
 */

import { redis } from '../utils/redis';
import { asLockHolder, keepLockAlive } from '../utils/redis-lock';
import { captureError } from '../lib/error-capture';
import { errorKindForLog } from '../lib/log-safe';

/** A claim, renewed while a live process works (keepLockAlive): a killed process's is gone this long after its last renewal. */
const CLAIM_SECONDS = 30;
const DONE = 'done';

export interface Delivery {
  /** The Redis key of what was delivered, the same in every delivery of it; it holds no person's data. */
  key: string;
  /** What it is, for the log ("Telegram update 71"). */
  name: string;
  /** The Sentry context of a claim that Redis failed. */
  reportAs: string;
  /** How long it is remembered once handled: longer than the platform goes on delivering what it got no 200 for. */
  doneSeconds: number;
}

export async function handleDeliveryOnce(
  { key, name, reportAs, doneSeconds }: Delivery,
  res: { status(code: number): { json(data: unknown): void } },
  work: () => Promise<void>
): Promise<void> {
  const claimFailed = (what: string) => (error: unknown) => {
    console.error(`[Webhook] ${name} ${what} (${errorKindForLog(error)})`);
    captureError(error, reportAs, {}, 'warning');
  };

  let claimed: boolean;
  try {
    claimed = (await redis.set(key, 'working', { nx: true, ex: CLAIM_SECONDS })) === 'OK';
  } catch (error) {
    claimFailed('could not be claimed; handled all the same')(error);
    await work();
    return;
  }
  if (!claimed) {
    // A claim that cannot be read is asked about again, never handled beside its holder
    const state = await redis.get<string>(key).catch(claimFailed('is claimed and its claim could not be read'));
    const done = state === DONE;
    if (done) console.log(`[Webhook] ${name} was delivered again: skipped`);
    else if (state !== undefined) console.log(`[Webhook] ${name} was delivered again while it is handled: answered 503, to be asked again`);
    res.status(done ? 200 : 503).json({ ok: done });
    return;
  }

  const stopRenewing = keepLockAlive(key, CLAIM_SECONDS);
  try {
    // The locks taken inside are this delivery's, so a later one takes over the ones a killed process left behind
    await asLockHolder(key, work);
  } catch (error) {
    stopRenewing();
    await redis.del(key).catch(claimFailed('could not give its claim back'));
    throw error;
  }
  stopRenewing();
  await redis.set(key, DONE, { ex: doneSeconds }).catch(claimFailed('is handled but could not be marked done'));
}
