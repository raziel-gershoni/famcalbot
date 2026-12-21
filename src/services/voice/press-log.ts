/**
 * One log line per press on an edit or delete card (Telegram or WhatsApp): the press is the
 * write itself, so this line is how a change nobody expected is traced back to the press that
 * made it. It names the user id, the event id (a Google occurrence's id carries its date), the
 * scope and how the press ended, never a title or an address (`calendarIdForLog`).
 */

import { calendarIdForLog } from '../../lib/log-safe';
import type { RecurrenceScope } from '../calendar-provider/types';

export type CardPressOutcome = 'ok' | 'cancelled' | { failed: string };

export function logCardPress(press: {
  userId: number;
  kind: 'edit' | 'delete';
  platform: 'telegram' | 'whatsapp';
  outcome: CardPressOutcome;
  eventId: string | null | undefined;
  /** Both providers take a missing scope as the one occurrence. */
  scope: RecurrenceScope | undefined;
  calendarId: string;
}): void {
  const how = typeof press.outcome === 'string' ? press.outcome : `failed (${press.outcome.failed})`;
  console.log(
    `[confirm-press] user ${press.userId}: ${press.kind} ${how} on ${press.platform}, ` +
    `event ${press.eventId ?? 'none'}, scope ${press.scope ?? 'single'}, calendar ${calendarIdForLog(press.calendarId)}`
  );
}
