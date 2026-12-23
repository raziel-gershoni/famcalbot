/**
 * The connections Node's fetch (undici) could not get ready: refused, timed out, or cut inside the TLS handshake. Nothing
 * of a request is written before its connection is ready, so a call that failed with one of these errors sent nothing.
 * The error alone does not say so: `read ECONNRESET` is also what a reset after the whole request arrived looks like.
 *
 * undici publishes such a failure on the diagnostics channel below, with the same error object that ends up under
 * `TypeError: fetch failed`, and never publishes a failure of a connection that was ready. So the process listens once and
 * remembers the objects. Were a Node release to stop publishing, nothing would be remembered and a cut handshake would
 * not be asked again: a lost message, never a double one (scripts/smoke-telegram-wire.ts fails on it).
 *
 * The set lives on globalThis: Next 16 gives the scheduler and the routes separate module instances, and the second must
 * read the first one's set and not subscribe again. It is weak, so a remembered error is freed with its last reader.
 * Server only.
 */

import { subscribe } from 'node:diagnostics_channel';

const CHANNEL = 'undici:client:connectError';

const shared = globalThis as { __famcalConnectFailures?: WeakSet<object> };

/** Starts remembering, once per process. Call it before the first request whose failure will be asked about. */
export function rememberConnectFailures(): void {
  if (shared.__famcalConnectFailures) return;
  const failures = (shared.__famcalConnectFailures = new WeakSet());
  subscribe(CHANNEL, message => {
    // Must not throw: Node would raise it as an uncaught exception
    const error = (message as { error?: unknown } | null | undefined)?.error;
    if (typeof error === 'object' && error !== null) failures.add(error);
  });
}

/** True when this very error object is one undici published for a connection that never got ready. */
export function isConnectFailure(error: unknown): boolean {
  return typeof error === 'object' && error !== null && shared.__famcalConnectFailures?.has(error) === true;
}
