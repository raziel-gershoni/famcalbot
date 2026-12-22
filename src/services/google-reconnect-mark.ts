/**
 * The once-per-outage mark of the summary's Google reconnect notice on WhatsApp (User.googleReconnectWaNotifiedAt;
 * spec docs/superpowers/specs/2026-12-22-whatsapp-quiet-design.md). Telegram's notice goes after every scheduled
 * summary that hits a dead or under-scoped token; WhatsApp's goes once, because a person who blocks or reports the
 * business number lowers its quality rating and there is no spare number.
 *
 * Set here, after the WhatsApp send succeeded. Cleared by every write that saves a new Google token (the clearing is
 * in those writes themselves: scripts/smoke-google-token-writers.ts lists them). Read from the row the summary pass
 * already loads, so a pass that has nothing to send makes no query.
 */

import { prisma } from '../utils/prisma';

/** The WhatsApp reconnect notice went out for the current outage. */
export async function markReconnectNoticeSentOnWhatsApp(userId: number, at: Date = new Date()): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data: { googleReconnectWaNotifiedAt: at } });
}
