// Skip-confirm flow for HIGH-confidence CREATE intents. When the bot is
// genuinely confident about what the user dictated, we skip the confirmation
// card and create the event immediately, replacing it with a "Done — tap to
// undo" message that's live for 30 seconds.
//
// SAFETY: gated behind AdminSettings.voiceAutoCreateHighConf (admin panel).
// Defaults to false — the feature does not auto-activate on first deploy and
// admin can flip it on/off without redeploys via the admin panel.
//
// Multi-event batches (PR 11) intentionally never auto-create even at HIGH
// confidence: a single mistaken parse in a 5-event batch is much louder than
// a single one-off, and the bulk confirmation card already groups them.

import crypto from 'crypto';
import { redis } from '../../utils/redis';
import { REDIS_KEYS } from '../../config/redis-keys';
import { createCalendarFor, providerForCalendar } from '../calendar-provider';
import { recurrenceFields, repeatInput } from '../recurrence-fields';
import type { ParsedEvent } from '../event-parser';
import type { UserConfig } from '../../types';
import type { IMessagingService } from '../messaging/types';
import { MessageFormat } from '../messaging/types';
import { pushRecentEvent } from './recent-events-store';
import { resolveUserTimezone } from '../../lib/timezone';
import { escapeHtml, formatEventDateTime, formatReminderCreated } from './confirmations';
import { isByZman, reminderCreateFields, zmanAnalytics } from '../native-reminders/resolve';
import { trackActivityAsync } from '../analytics-service';
import { trackCreatedEvent } from './event-resolution';
import { captureError } from '../../lib/error-capture';
import { connectionNeverOpened, telegramErrorInfo } from '../../lib/telegram-errors';

const UNDO_TTL_SECONDS = 30;
/** Once undone, the token stays this long, so that a later tap hears "removed" too and not "expired, event kept". */
const UNDONE_TTL_SECONDS = 24 * 60 * 60;

/**
 * Read-through cached AdminSettings flag (voiceAutoCreateHighConf). Defaults
 * to false on Redis or DB errors so the user-facing flow stays conservative.
 */
export async function isAutoCreateEnabled(): Promise<boolean> {
  const { getVoiceAutoCreateHighConf } = await import('../reminder-cache');
  return getVoiceAutoCreateHighConf();
}

interface UndoPayload {
  userId: number;
  provider: 'google' | 'native';
  calendarId: string;
  eventId: string;
  recurringEventId?: string;
}

/**
 * Generate an opaque undo token, persist the cancellation context for
 * UNDO_TTL_SECONDS, and return both the token and a plaintext callback id
 * for inline-button wiring.
 */
async function storeUndoToken(payload: UndoPayload): Promise<string> {
  const token = crypto.randomBytes(8).toString('hex');
  await redis.set(REDIS_KEYS.undoToken(token), JSON.stringify(payload), { ex: UNDO_TTL_SECONDS });
  return token;
}

/** Read an undo token's payload without consuming it. */
async function readUndoToken(token: string): Promise<UndoPayload | null> {
  const key = REDIS_KEYS.undoToken(token);
  const raw = await redis.get<string | UndoPayload>(key);
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as UndoPayload;
    } catch {
      return null;
    }
  }
  return raw as UndoPayload;
}

/**
 * Auto-create the event without a confirmation card. Returns the messaging
 * surface that the caller should send (text + inline keyboard) so the existing
 * platform adapters wire it up consistently.
 *
 * Returns false when no event was left behind: the caller falls back to the standard
 * confirmation flow (a misparse-prone result feels less bad inside a card). Once the
 * event exists and stays, returns true and never throws: a card, or "send it again",
 * would create a second one.
 */
export async function autoCreateEvent(
  user: UserConfig,
  event: ParsedEvent,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  t: any,
  service: IMessagingService,
  chatId: number | string
): Promise<boolean> {
  if (!(await isAutoCreateEnabled())) return false;
  // A reminder by zman is shown its card first, with the time and the rule (and the opinion to choose): never made unseen
  if (isByZman(event)) {
    console.log(`[zman-voice] user ${user.id}: a reminder by zman is not auto-created; it gets its card`);
    return false;
  }

  // The calendar it goes to picks the provider; an unplaced event takes the default (spec §3)
  const calendarId = await createCalendarFor(user, event);
  const provider = providerForCalendar(calendarId);
  const result = await provider.createEvent(user, calendarId, {
    title: event.title,
    startTime: event.startTime,
    endTime: event.endTime,
    location: event.location,
    description: event.description,
    allDay: event.allDay,
    ...repeatInput(await recurrenceFields(user, provider.name, event)),
    ...reminderCreateFields(event),
  });
  if (!result.success || !result.eventId) return false;

  // "Cancel that" reaches a reminder made without a card too (spec §11.3)
  if (event.kind === 'reminder' && user.telegramId != null) {
    trackCreatedEvent(user.telegramId, result.eventId, calendarId, event)
      .catch(err => captureError(err, 'voice-track-event', { user_id: user.id }, 'warning'));
  }

  // Feed recent-events for follow-up references.
  await pushRecentEvent(user.id, {
    provider: provider.name,
    calendarId,
    eventId: result.eventId,
    title: event.title,
    startsAt: event.startTime.toISOString(),
    endsAt: event.endTime.toISOString(),
    action: 'create',
  });

  let token: string | null = null;
  try {
    token = await storeUndoToken({
      userId: user.id,
      provider: provider.name,
      calendarId,
      eventId: result.eventId,
    });
  } catch (error) {
    // The message goes out without its Undo button
    captureError(error, 'voice-auto-create-undo', { user_id: user.id }, 'warning');
  }

  const reminder = event.kind === 'reminder';
  const plainSummary = `${t.voice?.created || '✅ Event created!'}\n\n📅 <b>${escapeHtml(event.title)}</b>`;
  let summary = plainSummary;
  try {
    const timezone = await resolveUserTimezone(user);
    if (reminder) {
      summary = await formatReminderCreated(event, user.language || 'en', timezone, user);
    } else {
      const dateTimeStr = formatEventDateTime(event, user.language || 'en', t.voice?.allDay || 'All day', timezone);
      const locationStr = event.location ? `\n📍 ${escapeHtml(event.location)}` : '';
      summary = `${plainSummary}\n${dateTimeStr}${locationStr}`;
    }
  } catch (error) {
    captureError(error, 'voice-auto-create-words', { user_id: user.id }, 'warning');
  }
  const undoLabel = t.voice?.undo || '↩️ Undo (30s)';

  try {
    await service.sendMessage(chatId, summary, {
      format: MessageFormat.HTML,
      ...(token && {
        replyMarkup: {
          inline_keyboard: [[{ text: undoLabel, callback_data: `voice_undo:${token}` }]],
        },
      }),
    });
  } catch (err) {
    captureError(err, 'voice-auto-create-message', { user_id: user.id }, 'warning');
    // Taken back only when the person cannot have seen the message, so no unseen event is left behind and the card asks.
    // With no answer they may have seen it: the event stays and counts as shown.
    if (telegramErrorInfo(err)?.kind === 'refused' || connectionNeverOpened(err)) {
      try {
        const removed = await provider.deleteEvent(user, calendarId, result.eventId, { scope: 'single' });
        if (removed.success || removed.error === 'NOT_FOUND') return false;
        throw new Error(`The event could not be taken back: ${removed.error ?? 'no code'}`);
      } catch (delErr) {
        captureError(delErr, 'voice-auto-create-rollback', { user_id: user.id }, 'warning');
      }
      // The event is still there, so no card (it would create a second one): the plain line, once
      try {
        await service.sendMessage(chatId, plainSummary, { format: MessageFormat.HTML });
      } catch (plainError) {
        captureError(plainError, 'voice-auto-create-plain', { user_id: user.id }, 'warning');
      }
    }
  }

  if (reminder) {
    trackActivityAsync(user.id, 'native_reminder_created', {
      auto: true,
      for_partner: event.forUserId != null,
      ...(event.forBoth ? { for_both: true } : {}),
      all_day: event.allDay,
      ...zmanAnalytics(event),
    });
  }
  return true;
}

/**
 * Process an undo button tap. Deletes the just-created event and removes it
 * from the recent-events list. Idempotent: a missing or expired token is a no-op, and
 * an event that is already gone counts as removed. The token outlives the undo, so a second
 * tap, or the same one delivered again, gets the same answer.
 */
export async function handleUndoCallback(
  user: UserConfig,
  token: string
): Promise<{ ok: boolean; reason?: 'expired' | 'failed' }> {
  // Read, not consumed: a wrong-user click must not lock out the legitimate owner.
  const payload = await readUndoToken(token);
  if (!payload) return { ok: false, reason: 'expired' };

  // Permission check: only the original creator's user may undo.
  if (payload.userId !== user.id) return { ok: false, reason: 'failed' };

  const provider = providerForCalendar(payload.calendarId);
  const result = await provider.deleteEvent(user, payload.calendarId, payload.eventId, {
    scope: 'single',
    recurringEventId: payload.recurringEventId,
  });
  // Gone already: an earlier tap removed it
  if (!result.success && result.error !== 'NOT_FOUND') return { ok: false, reason: 'failed' };

  try {
    await redis.set(REDIS_KEYS.undoToken(token), JSON.stringify(payload), { ex: UNDONE_TTL_SECONDS });
  } catch (error) {
    // The event is removed all the same: only a tap after the 30 seconds would hear "expired"
    captureError(error, 'voice-undo-token', { user_id: user.id }, 'warning');
  }

  const { removeRecentEvent } = await import('./recent-events-store');
  await removeRecentEvent(user.id, payload.eventId);
  return { ok: true };
}
