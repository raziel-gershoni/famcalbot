// Bulk confirmation surface for multi-event utterances.
//
// Stores the batch in Redis under voice:pending:batch:<id> for 10 minutes;
// the user sees a numbered list with three buttons:
//   ✅ Confirm all
//   ❌ Cancel all
//
// Per-event Edit/Skip is intentionally deferred — the simpler "confirm-all
// or cancel" surface is much easier to ship safely and bulk batches are rare
// enough that mistakes can be re-dictated. The plan calls out per-event Edit
// as a future polish increment.

import { redis } from '../../utils/redis';
import { REDIS_KEYS } from '../../config/redis-keys';
import { createCalendarFor, providerForCalendar } from '../calendar-provider';
import type { CreateEventResult } from '../calendar-provider';
import { recurrenceFields, recurrenceNotice, repeatInput, targetOf } from '../recurrence-fields';
import { hebrewRepeatCard } from './hebrew-repeat-card';
import { pushRecentEvent } from './recent-events-store';
import { claimPending, escapeHtml, formatEventDateTime, formatReminderWhenWithRule, showEventConfirmation } from './confirmations';
import { reminderCreateFields, zmanAnalytics } from '../native-reminders/resolve';
import { reminderZman } from '../native-reminders/zman-view';
import { trackActivityAsync } from '../analytics-service';
import { getBotMessage, getBotMessages } from '../../lib/bot-messages';
import { writeFailureReason } from './write-failure';
import { trackCreatedEvent } from './event-resolution';
import { captureError } from '../../lib/error-capture';
import { nothingArrived } from '../../lib/telegram-errors';
import { openUser, sealUser } from './pending-seal';
import type { ParsedEvent, VoiceIntentResult } from '../event-parser';
import type { UserConfig } from '../../types';
import type { IMessagingService } from '../messaging/types';
import { MessageFormat } from '../messaging/types';
import { withPartnerNoteBatch } from '../partner-notes/batch';
import { keyForLog } from '../../lib/log-safe';

const BATCH_TTL_SECONDS = 10 * 60;

// Maximum number of events the bulk surface will accept. The Gemini prompt
// caps this, but defense-in-depth in case the parser sees a longer array.
const MAX_BATCH_SIZE = 10;

interface BulkPendingPayload {
  intents: VoiceIntentResult[];
  user: UserConfig;
  transcription: string;
  /** What the message was, kept for a card taken out of the list: only a voice note's result is spoken. */
  inputModality?: 'voice' | 'text' | 'image';
}

export async function setPendingBatch(
  pendingId: string,
  payload: BulkPendingPayload
): Promise<void> {
  // The user's Google token is stored sealed (pending-seal.ts); getPendingBatch opens it
  await redis.set(REDIS_KEYS.pendingBatch(pendingId), { ...payload, user: sealUser(payload.user) }, { ex: BATCH_TTL_SECONDS });
}

export async function getPendingBatch(pendingId: string): Promise<BulkPendingPayload | null> {
  const data = await redis.get<BulkPendingPayload>(REDIS_KEYS.pendingBatch(pendingId));
  if (!data) return null;
  // Redis hands the batch back as JSON, its times as strings: confirming called
  // toISOString() on them after the first create and threw (spec §11.1).
  for (const intent of data.intents) {
    if (intent.event) {
      intent.event.startTime = new Date(intent.event.startTime);
      intent.event.endTime = new Date(intent.event.endTime);
    }
  }
  // A token no key opens reads as an expired batch (callers answer bulk_pending_expired)
  let user: UserConfig;
  try {
    user = openUser(data.user);
  } catch (error) {
    console.error('[Voice] Pending batch token does not decrypt:', error);
    captureError(error, 'voice-confirmations', { pending_id: keyForLog(pendingId) }, 'warning');
    return null;
  }
  return { ...data, user };
}

/** The batch for the tap that acts on it, taken (claimPending, as the single cards are); null when it is gone. */
async function takePendingBatch(pendingId: string): Promise<BulkPendingPayload | null> {
  const pending = await getPendingBatch(pendingId);
  return pending && (await claimPending(REDIS_KEYS.pendingBatch(pendingId), 'batch', pendingId)) ? pending : null;
}

/**
 * Render and send the bulk confirmation message. Returns the pendingId that
 * the bulk callback handler will receive on confirm/cancel, or null when the
 * list is left with fewer than two once the opinions to choose are out (each is then its own card).
 *
 * A reminder by zman whose opinion is still to be chosen (zmanChoices) never goes in the list: "Confirm all" cannot
 * choose for the person. It is sent as its own card, with its opinion buttons, right after the list.
 *
 * Throws only while nothing was shown: under a working list or card, "could not process" would make the person send it
 * all again. A later card that fails is named in one message at the end.
 */
export async function showBulkConfirmation(
  chatId: number,
  intents: VoiceIntentResult[],
  user: UserConfig,
  transcription: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  t: any,
  service: IMessagingService,
  timezone: string,
  inputModality: 'voice' | 'text' | 'image' = 'voice'
): Promise<string | null> {
  // Filter to CREATE intents with valid event payloads. Edit/Delete in batches
  // is far rarer and harder to render compactly; we drop those (the user can
  // re-dictate them as separate utterances). Cap at MAX_BATCH_SIZE.
  const all = intents
    .filter((i) => i.intent === 'create' && i.event)
    .slice(0, MAX_BATCH_SIZE);
  const choosing = all.filter((i) => i.event!.kind === 'reminder' && !!i.event!.zmanChoices?.length);
  const creates = all.filter((i) => !choosing.includes(i));

  let pendingId: string | null = null;
  let cards = choosing;
  if (creates.length >= 2 || choosing.length === 0) {
    pendingId = await showBulkList(chatId, creates, user, transcription, t, service, timezone, inputModality);
  } else {
    // What is left once the opinions to choose are out is one or none: not a batch any more, so a card of its own
    cards = [...creates, ...choosing];
  }

  let shown = pendingId !== null;
  const notShown: string[] = [];
  for (const it of cards) {
    if (it.event!.zmanChoices?.length) {
      console.log(`[zman-voice] user ${user.id}: a reminder with ${it.event!.zmanChoices.length} opinions to choose from is sent as its own card, not in the bulk list`);
    }
    try {
      await showEventConfirmation(chatId, undefined, it.event!, transcription, user, undefined, inputModality);
      shown = true;
    } catch (error) {
      if (!shown) throw error;
      captureError(error, 'voice-bulk-card', { user_id: user.id }, 'warning');
      // With the answer lost the card may be on the screen, so it is not called missing
      if (nothingArrived(error)) notShown.push(`${escapeHtml(it.event!.title)} — ${t.voice.unknownError}`);
    }
  }
  if (notShown.length > 0) {
    try {
      await service.sendMessage(chatId, notShown.join('\n'), { format: MessageFormat.HTML });
    } catch (error) {
      captureError(error, 'voice-bulk-card-note', { user_id: user.id }, 'warning');
    }
  }
  return pendingId;
}

/** The numbered list with Confirm all / Cancel all, for two or more intents that can be created as they are. */
async function showBulkList(
  chatId: number,
  creates: VoiceIntentResult[],
  user: UserConfig,
  transcription: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  t: any,
  service: IMessagingService,
  timezone: string,
  inputModality: 'voice' | 'text' | 'image'
): Promise<string> {
  const pendingId = `bulk:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;

  // Persist the *full* original intent shape so we can iterate uniformly on
  // confirm. Drop heavy fields by re-serializing through JSON.
  const serialized: VoiceIntentResult[] = creates.map((i) => ({
    intent: i.intent,
    confidence: i.confidence,
    event: i.event,
    scope: i.scope,
  }));

  await setPendingBatch(pendingId, {
    intents: serialized,
    user,
    transcription,
    inputModality,
  });

  const language = user.language || 'en';
  // A reminder by zman: its time at its recipient's place and its rule (null for the rest)
  const views = await Promise.all(creates.map((it) => (it.event?.kind === 'reminder' ? reminderZman(it.event, user, language, timezone) : null)));
  const lines = await Promise.all(creates.map(async (it, i) => {
    const ev = it.event as ParsedEvent;
    const view = views[i];
    // A Hebrew repeat names its Hebrew date, as the single card does (spec §5), worded for
    // the calendar "Confirm all" creates it on; the bare mark stays for the rest
    const hebrew = ev.recurrence?.calendar === 'hebrew'
      ? (await hebrewRepeatCard(ev, await targetOf(user, ev), language, timezone)).line
      : null;
    const hebrewLine = hebrew ? ` · ${escapeHtml(hebrew)}` : '';
    const recurringMark = ev.recurrence && !hebrew ? ' 🔁' : '';
    if (ev.kind === 'reminder') {
      const title = await getBotMessage(language, 'nativeReminders.card.title', { title: `<b>${escapeHtml(ev.title)}</b>` });
      const forPartner = ev.forUserId != null && ev.forBoth
        ? ` · ${await getBotMessage(language, 'nativeReminders.card.forBoth')}${view ? ` · ${await getBotMessage(language, 'nativeReminders.zman.eachOwnPlace')}` : ''}`
        : ev.forUserId != null && ev.forName
        ? ` · ${await getBotMessage(language, 'nativeReminders.card.forPartner', { name: escapeHtml(ev.forName) })}`
        : '';
      // "Confirm all" must not create one that won't ping without saying so
      const notice = ev.reminderNotice === 'time_passed' || ev.reminderNotice === 'no_time_set'
        ? ` · <i>${await getBotMessage(language, `nativeReminders.bulk.${ev.reminderNotice === 'time_passed' ? 'timePassed' : 'noTimeSet'}`)}</i>`
        : '';
      // A one-off by zman inside its recipient's paused Shabbat or Yom Tov is created, and the list says it will not be sent
      const paused = view && ev.reminderPaused ? ` · <i>${await getBotMessage(language, ev.reminderPaused === 'one' ? 'nativeReminders.zman.pausedOneShort' : 'nativeReminders.zman.pausedShort')}</i>` : '';
      return `${i + 1}. ${title}${recurringMark} — ${formatReminderWhenWithRule(ev, view, language, timezone)}${forPartner}${hebrewLine}${notice}${paused}`;
    }
    const when = formatEventDateTime(ev, language, t.voice?.allDay || 'All day', timezone);
    return `${i + 1}. <b>${escapeHtml(ev.title)}</b>${recurringMark} — ${when}${hebrewLine}`;
  }));

  // "Confirm all" keeps a reminder for a partner who can't be pinged as the creator's: say so
  const unreachable = await Promise.all(creates
    .filter((it) => it.event?.reminderNotice === 'partner_not_on_telegram')
    .map((it) => getBotMessage(language, 'nativeReminders.card.partnerNotOnTelegram', { name: escapeHtml(it.event?.forName || '') })));
  // Google can't repeat by the Hebrew date: "Confirm all" creates those once, so say so first
  const onceFlags = await Promise.all(creates.map(async (it) =>
    it.event?.recurrence?.calendar === 'hebrew' && !!recurrenceNotice(await targetOf(user, it.event), it.event.recurrence)));
  const googleOnce = onceFlags.some(Boolean);
  const hebrewNotice = googleOnce ? [await getBotMessage(language, 'hebrewRepeat.notice.google')] : [];
  // A time counted from the time zone's main city (no place saved) is said once, not per line
  const zoneNotes = await Promise.all(creates.map(async (it, i) => {
    const view = views[i];
    if (view?.source !== 'zone') return null;
    return view.forPartner
      ? getBotMessage(language, 'nativeReminders.zman.zoneOnlyPartner', { name: escapeHtml(it.event?.forName || '') })
      : getBotMessage(language, 'nativeReminders.zman.zoneOnly');
  }));
  const notices = [...new Set([...unreachable, ...hebrewNotice, ...zoneNotes.filter((n): n is string => n !== null)])].map((notice) => `<i>${notice}</i>`);

  const heading = (t.voice?.bulkFound || '📋 Found {count} events. Confirm all?').replace('{count}', String(creates.length));
  const body = `${heading}\n\n${lines.join('\n')}${notices.length > 0 ? `\n\n${notices.join('\n')}` : ''}`;

  const confirmLabel = t.voice?.bulkConfirmAll || '✅ Confirm all';
  const cancelLabel = t.voice?.bulkCancelAll || '❌ Cancel all';

  // Per-event edit row(s). Tapping ✏️ #N pops just that event into a single
  // confirmation card (with full quick-correction polish) and discards the
  // rest of the bulk — user can re-dictate the others.
  const editButtons = creates.map((_, i) => ({
    text: `✏️ #${i + 1}`,
    callback_data: `bulk_edit:${i}:${pendingId}`,
  }));
  // 4 per row keeps mobile-friendly button width.
  const editRows: typeof editButtons[] = [];
  for (let i = 0; i < editButtons.length; i += 4) {
    editRows.push(editButtons.slice(i, i + 4));
  }

  await service.sendMessage(chatId, body, {
    format: MessageFormat.HTML,
    replyMarkup: {
      inline_keyboard: [
        [
          { text: confirmLabel, callback_data: `bulk_confirm:${pendingId}` },
          { text: cancelLabel, callback_data: `bulk_cancel:${pendingId}` },
        ],
        ...editRows,
      ],
    },
  });

  return pendingId;
}

/**
 * Pop a single event out of the pending batch and discard the rest. Used by
 * the ✏️ #N callback to refocus on one event of the batch via the standard
 * single-event confirmation card.
 */
export async function popEventFromBatch(
  pendingId: string,
  index: number
): Promise<{ user: UserConfig; event: ParsedEvent; transcription: string; inputModality?: 'voice' | 'text' | 'image' } | null> {
  const pending = await getPendingBatch(pendingId);
  if (!pending) return null;
  if (index < 0 || index >= pending.intents.length) return null;
  if (!(await claimPending(REDIS_KEYS.pendingBatch(pendingId), 'batch', pendingId))) return null;
  const intent = pending.intents[index];
  if (intent.intent !== 'create' || !intent.event) return null;
  return { user: pending.user, event: intent.event, transcription: pending.transcription, inputModality: pending.inputModality };
}

/**
 * Process a "Confirm all" tap. Iterates pending intents through the
 * provider's createEvent in sequence, collecting per-item failures and
 * returning a summary. Failures do not abort the batch.
 */
export async function handleBulkConfirmAll(pendingId: string): Promise<{
  user: UserConfig;
  successCount: number;
  failureCount: number;
  failureMessages: string[];
}> {
  const pending = await takePendingBatch(pendingId);
  if (!pending) {
    throw new Error('bulk_pending_expired');
  }

  // A failed event is listed with its reason in the person's language, never the provider's text or code
  const t = await getBotMessages(pending.user.language || 'en');
  let success = 0;
  let failed = 0;
  const errors: string[] = [];

  // One note to the partner for every event of the batch put on their calendar (partner calendar notes spec)
  await withPartnerNoteBatch(async () => {
    for (let i = 0; i < pending.intents.length; i++) {
      const intent = pending.intents[i];
      if (intent.intent !== 'create' || !intent.event) {
        failed++;
        errors.push(`#${i + 1}: ${t.voice.unknownError}`);
        continue;
      }
      const ev = intent.event;
      let calId: string;
      let provider: ReturnType<typeof providerForCalendar>;
      let result: CreateEventResult;
      try {
        // Each to its own calendar's provider; an unplaced one to the default (spec §3)
        calId = await createCalendarFor(pending.user, ev);
        provider = providerForCalendar(calId);
        result = await provider.createEvent(pending.user, calId, {
          title: ev.title,
          startTime: ev.startTime,
          endTime: ev.endTime,
          location: ev.location,
          description: ev.description,
          allDay: ev.allDay,
          ...repeatInput(await recurrenceFields(pending.user, provider.name, ev)),
          ...reminderCreateFields(ev),
        });
      } catch (error) {
        // This item's failure alone: the ones before it exist, and the ones after it are still to be made
        captureError(error, 'voice-bulk-item', { user_id: pending.user.id, item: i + 1 });
        failed++;
        errors.push(`#${i + 1}: ${escapeHtml(ev.title)} — ${t.voice.unknownError}`);
        continue;
      }
      if (result.success && result.eventId) {
        success++;
        if (ev.kind === 'reminder') {
          trackActivityAsync(pending.user.id, 'native_reminder_created', { bulk: true, for_partner: ev.forUserId != null, ...(ev.forBoth ? { for_both: true } : {}), all_day: ev.allDay, ...zmanAnalytics(ev) });
        }
        // "Cancel that" reaches the batch's last reminder, as after a card (spec §11.3)
        if (ev.kind === 'reminder' && pending.user.telegramId != null) {
          trackCreatedEvent(pending.user.telegramId, result.eventId, calId, ev)
            .catch(err => captureError(err, 'voice-track-event', { user_id: pending.user.id }, 'warning'));
        }
        await pushRecentEvent(pending.user.id, {
          provider: provider.name,
          calendarId: calId,
          eventId: result.eventId,
          title: ev.title,
          startsAt: ev.startTime.toISOString(),
          endsAt: ev.endTime.toISOString(),
          action: 'create',
        });
      } else {
        failed++;
        errors.push(`#${i + 1}: ${escapeHtml(ev.title)} — ${writeFailureReason(result, t, 'create', { userId: pending.user.id, calendarId: calId })}`);
      }
    }
  });

  return { user: pending.user, successCount: success, failureCount: failed, failureMessages: errors };
}

export async function handleBulkCancel(pendingId: string): Promise<UserConfig | null> {
  return (await takePendingBatch(pendingId))?.user ?? null;
}
