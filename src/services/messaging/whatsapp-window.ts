/**
 * A person's WhatsApp window (spec docs/superpowers/specs/2026-12-20-whatsapp-window-sending-design.md): WhatsApp lets
 * the bot send free-form messages only within 24 hours of the person's last message or tap; outside it only a template
 * may go out. Every inbound message the webhook reads stores "open until" (Meta's timestamp + 24 h) in Redis, and a
 * scheduled send asks `whatsAppDirect` whether to send directly or the template. No database query either way.
 */

import { redis } from '../../utils/redis';
import { REDIS_KEYS } from '../../config/redis-keys';
import { captureError } from '../../lib/error-capture';
import { errorKindForLog } from '../../lib/log-safe';
import { metaInstant, noteWhatsAppHeardFrom } from './whatsapp-undelivered';

/** WhatsApp's customer service window. */
export const WINDOW_MS = 24 * 60 * 60 * 1000;
/** What must be left of the window to send directly: the time a summary takes to write, so it cannot close midway. */
export const SPARE_MS = 10 * 60 * 1000;

/**
 * Records the window an inbound message opened: `metaTimestamp` is the message's own `timestamp` (unix seconds, as Meta
 * sends it); missing, not a number or in the future, the receipt time stands in, so the window never outlasts Meta's.
 * A message handled late (a webhook retry) never shortens a window a newer one opened. Whatever its age, it also shows the
 * person's WhatsApp is alive, which ends a pause of undelivered summaries (whatsapp-undelivered.ts). Never throws.
 */
export async function noteWhatsAppWindow(userId: number, metaTimestamp: unknown, now: number = Date.now()): Promise<void> {
  const sentAt = metaInstant(metaTimestamp, now);
  await noteWhatsAppHeardFrom(userId, sentAt);
  const openUntil = sentAt + WINDOW_MS;
  if (openUntil <= now) return;
  try {
    const stored = Number(await redis.get<string | number>(REDIS_KEYS.waWindow(userId)));
    if (Number.isFinite(stored) && stored >= openUntil) return;
    await redis.set(REDIS_KEYS.waWindow(userId), String(openUntil), { px: openUntil - now });
  } catch (error) {
    console.error(`[wa-window] user ${userId}: could not record the window (${errorKindForLog(error)})`);
    captureError(error, 'wa-window', { user_id: userId, stage: 'record' }, 'warning');
  }
}

/**
 * Whether a scheduled send of `kind` goes directly (true) or as the template (false): direct while at least SPARE_MS of
 * the window is left. Logs one `[wa-window] user <id>: <kind> direct|template` line. A Redis failure is the template.
 */
export async function whatsAppDirect(userId: number, kind: string, now: number = Date.now()): Promise<boolean> {
  return windowOpen(userId, kind, 'template', now);
}

/** The same question for a message that is never a template: WhatsApp (true) or email (false), and the line says `email`. */
export async function whatsAppOrEmail(userId: number, kind: string, now: number = Date.now()): Promise<boolean> {
  return windowOpen(userId, kind, 'email', now);
}

async function windowOpen(userId: number, kind: string, otherwise: 'template' | 'email', now: number): Promise<boolean> {
  let openUntil = 0;
  try {
    const stored = await redis.get<string | number>(REDIS_KEYS.waWindow(userId));
    openUntil = stored == null ? 0 : Number(stored);
  } catch (error) {
    console.error(`[wa-window] user ${userId}: could not read the window (${errorKindForLog(error)}); ${kind} ${otherwise}`);
    captureError(error, 'wa-window', { user_id: userId, stage: 'read' }, 'warning');
    return false;
  }
  const direct = Number.isFinite(openUntil) && openUntil - now >= SPARE_MS;
  console.log(`[wa-window] user ${userId}: ${kind} ${direct ? 'direct' : otherwise}`);
  return direct;
}
