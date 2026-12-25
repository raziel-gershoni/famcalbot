/**
 * Voice callback handlers
 * Processes user confirmation/cancellation of event creation, editing, and deletion
 */

import { getBot } from '../telegram';
import { recurrenceFields, repeatInput } from '../recurrence-fields';
import { createCalendarFor, providerForCalendar } from '../calendar-provider';
import { isFamcalId } from '../../utils/calendar-helpers';
import type { CreateEventResult, UpdateEventResult, DeleteEventResult } from '../calendar-provider';
import { buildUrl } from '../../config/urls';
import { getBotMessages, getBotMessagesForTelegramUser } from '../../lib/bot-messages';
import { trackActivityAsync } from '../analytics-service';
import { captureError } from '../../lib/error-capture';
import { incrementUsage } from '../subscription-service';
import { trackCreatedEvent } from './event-resolution';
import { writeFailureText } from './write-failure';
import { resolveUserTimezone } from '../../lib/timezone';
import { reminderCreateFields, zmanAnalytics } from '../native-reminders/resolve';
import { calendarIdForLog, callerForLog } from '../../lib/log-safe';
import { MessagingPlatform } from '../messaging/types';
import { logCardPress } from './press-log';
import {
  chooseZmanOpinion,
  getPendingEvent,
  takePendingEvent,
  getPendingEdit,
  removePendingEdit,
  getPendingDelete,
  removePendingDelete,
  escapeHtml,
  formatEventDateTime,
  formatReminderCreated,
  hebrewCardParts,
  type PendingEventData,
} from './confirmations';

/**
 * Handle event creation callback (when user clicks Create or Cancel)
 */
export async function handleEventCallback(
  chatId: number,
  messageId: number,
  queryId: string,
  action: string,
  pendingId: string,
  claimed?: PendingEventData
): Promise<void> {
  const bot = getBot();

  // The tap claims the pending event (a second tap at the same moment finds it gone); an opinion tap already did
  const pending = claimed ?? await takePendingEvent(pendingId);

  if (!pending) {
    const t = await getBotMessagesForTelegramUser(chatId);
    // A late tap's answer is refused ("query is too old") on every delivery: the card says it all the same
    try {
      await bot.answerCallbackQuery({ callback_query_id: queryId, text: t.voice.expired });
    } catch (error) {
      captureError(error, 'voice-expired-progress', { user_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
    }
    await bot.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text: t.voice.expiredMessage,
      parse_mode: 'HTML'
    });
    return;
  }

  const { event, user } = pending;
  const t = await getBotMessages(user.language || 'en');

  if (action === 'cancel') {
    try {
      await bot.answerCallbackQuery({ callback_query_id: queryId, text: t.voice.cancelled });
    } catch (error) {
      captureError(error, 'voice-cancel-progress', { user_id: user.id }, 'warning');
    }
    await bot.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text: t.voice.cancelledMessage,
      parse_mode: 'HTML'
    });
    return;
  }

  if (action === 'create') {
    // The card is already taken, so a failure to show progress must not stop the create
    try {
      await bot.answerCallbackQuery({ callback_query_id: queryId, text: t.voice.creating });
    } catch (error) {
      captureError(error, 'voice-create-progress', { user_id: user.id }, 'warning');
    }
    try {
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: t.voice.creatingInCalendar,
        parse_mode: 'HTML'
      });
    } catch (error) {
      captureError(error, 'voice-create-progress', { user_id: user.id }, 'warning');
    }

    // The calendar it goes to decides: a Google one needs the token, a FamCal one never does
    const calendarId = await createCalendarFor(user, event);
    if (!isFamcalId(calendarId) && !user.googleRefreshToken) {
      console.log(`[Voice] user ${user.id}: a create on a Google calendar with no Google token; asked to connect`);
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: `${t.voice.notConnected}\n\n${t.voice.connectFirst}`,
        parse_mode: 'HTML'
      });
      return;
    }

    const provider = providerForCalendar(calendarId);
    const result: CreateEventResult = await provider.createEvent(
      user,
      calendarId,
      {
        title: event.title,
        startTime: event.startTime,
        endTime: event.endTime,
        location: event.location,
        description: event.description,
        allDay: event.allDay,
        ...repeatInput(await recurrenceFields(user, provider.name, event)),
        ...reminderCreateFields(event),
      }
    );

    if (result.success) {
      // The event exists: nothing below may throw, or Telegram delivers the tap again and the card says "expired"
      const reminder = event.kind === 'reminder';
      if (result.eventId) {
        // "Change it" is kept per Telegram id: an account with no Telegram has none (it would share one key).
        if (user.telegramId != null) {
          trackCreatedEvent(user.telegramId, result.eventId, calendarId, event)
            .catch(err => captureError(err, 'voice-track-event', { user_id: user.id }, 'warning'));
        }

        // Recent-events: feed the sliding window so follow-ups like "move it"
        // resolve via by_description against the most recent CRUD (PR 9).
        const { pushRecentEvent } = await import('./recent-events-store');
        await pushRecentEvent(user.id, {
          provider: provider.name,
          calendarId,
          eventId: result.eventId,
          title: event.title,
          startsAt: event.startTime.toISOString(),
          endsAt: event.endTime.toISOString(),
          action: 'create',
        });
      }

      trackActivityAsync(user.id, 'voice_event_created', {
        calendar_id: calendarIdForLog(calendarId),
      });
      if (reminder) {
        trackActivityAsync(user.id, 'native_reminder_created', {
          for_partner: event.forUserId != null,
          ...(event.forBoth ? { for_both: true } : {}),
          all_day: event.allDay,
          recurring: !!event.recurrence,
          ...zmanAnalytics(event),
        });
      }
      incrementUsage(user.id, 'voiceEvents').catch(err =>
        console.error('[Subscription] Failed to increment voice events:', err)
      );

      // PR 12: voice-in → voice-out. Mirror modality on the success outcome.
      if (pending.inputModality === 'voice') {
        try {
          const { speakOutcome, formatOutcomeLine, formatReminderOutcomeLine } = await import('./tts-outcome');
          const { getMessagingService } = await import('../telegram/bot');
          const line = reminder
            ? await formatReminderOutcomeLine(event, user.language || 'en', await resolveUserTimezone(user), user)
            : formatOutcomeLine('created', event.title, user.language || 'en');
          speakOutcome(chatId, line, user, getMessagingService())
            .catch(err => captureError(err, 'voice-create-spoken', { user_id: user.id }, 'warning'));
        } catch (error) {
          captureError(error, 'voice-create-spoken', { user_id: user.id }, 'warning');
        }
      }

      try {
        const timezone = await resolveUserTimezone(user);
        const hebrew = await hebrewCardParts({ ...event, calendarId }, user, user.language || 'en', timezone);
        const dateTimeStr = formatEventDateTime(event, user.language || 'en', t.voice.allDay, timezone)
          + (hebrew.line ? `\n${hebrew.line}` : '')
          + hebrew.notices.map(notice => `\n<i>${notice}</i>`).join('');
        const linkButton = result.eventLink
          ? `\n\n<a href="${result.eventLink}">${t.voice.openInCalendar}</a>`
          : '';

        await bot.editMessageText({
          chat_id: chatId,
          message_id: messageId,
          text: reminder
            ? await formatReminderCreated(event, user.language || 'en', timezone, user)
            : `${t.voice.created}\n\n` +
              `<b>${escapeHtml(event.title)}</b>\n` +
              `${dateTimeStr}${linkButton}`,
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true }
        });
      } catch (error) {
        captureError(error, 'voice-create-card', { user_id: user.id }, 'warning');
        try {
          await bot.editMessageText({
            chat_id: chatId,
            message_id: messageId,
            text: `${t.voice.created}\n\n<b>${escapeHtml(event.title)}</b>`,
            parse_mode: 'HTML'
          });
        } catch (plainError) {
          captureError(plainError, 'voice-create-card-plain', { user_id: user.id }, 'warning');
        }
      }
    } else if (result.error === 'FORBIDDEN' || (result.error === 'PERMISSION_DENIED' && isFamcalId(calendarId))) {
      // No grant fixes this: the calendar is not theirs to add to (built-in), or Google refuses
      // it (a read-only calendar, an event they don't organize)
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: t.nativeReminders?.permissionDenied || "You can't change this one.",
        parse_mode: 'HTML'
      });
    } else if (result.error === 'PERMISSION_DENIED') {
      const upgradeUrl = buildUrl(`/refresh-token?user_id=${user.telegramId}&scope=write`);

      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: `${t.voice.permissionRequired}\n\n${t.voice.permissionMessage}`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[
            { text: t.voice.grantAccess, web_app: { url: upgradeUrl } }
          ]]
        }
      });
    } else if (result.error === 'TOKEN_EXPIRED') {
      const refreshUrl = buildUrl(`/refresh-token?user_id=${user.telegramId}&scope=write`);

      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: `${t.voice.accessExpired}\n\n${t.voice.accessExpiredMessage}`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[
            { text: t.voice.reauthorize, web_app: { url: refreshUrl } }
          ]]
        }
      });
    } else {
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: writeFailureText(result, t, 'create', { userId: user.id, calendarId }),
        parse_mode: 'HTML'
      });
    }
  }
}

/**
 * A tap on one of the opinion buttons of a reminder by zman whose opinion was unsaid: that opinion becomes the
 * reminder's rule, and it is created exactly as a Create tap creates it (the same path, so the reply, the analytics
 * and the recent-events are the same). A card that has expired gets the expired answer.
 */
export async function handleEventChoiceCallback(
  chatId: number,
  messageId: number,
  queryId: string,
  index: number,
  pendingId: string
): Promise<void> {
  const chosen = await chooseZmanOpinion(pendingId, index);
  if (!chosen.ok && chosen.reason !== 'expired') {
    // No such choice, or a failure before the create: the card stays for another tap
    const t = await getBotMessages(chosen.pending.user.language || 'en');
    await getBot().answerCallbackQuery({ callback_query_id: queryId, text: t.voice.unknownError });
    return;
  }
  // Created from the claimed reminder; an expired card (or one another tap took) gets the expired answer
  await handleEventCallback(chatId, messageId, queryId, 'create', pendingId, chosen.ok ? chosen.pending : undefined);
}

/**
 * Handle edit callback (when user clicks Confirm Edit or Cancel)
 */
export async function handleEditCallback(
  chatId: number,
  messageId: number,
  queryId: string,
  action: string,
  pendingId: string
): Promise<void> {
  const bot = getBot();

  const pending = await getPendingEdit(pendingId);

  if (!pending) {
    const t = await getBotMessagesForTelegramUser(chatId);
    try {
      await bot.answerCallbackQuery({ callback_query_id: queryId, text: t.voice.expired });
    } catch (error) {
      captureError(error, 'voice-expired-progress', { user_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
    }
    await bot.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text: t.voice.expiredMessage,
      parse_mode: 'HTML'
    });
    return;
  }

  const { originalEvent, calendarId, updates, user, scope } = pending;
  const t = await getBotMessages(user.language || 'en');
  const press = { userId: user.id, kind: 'edit' as const, platform: 'telegram' as const, eventId: originalEvent.eventId, scope, calendarId };

  await removePendingEdit(pendingId);

  if (action === 'cancel') {
    logCardPress({ ...press, outcome: 'cancelled' });
    try {
      await bot.answerCallbackQuery({ callback_query_id: queryId, text: t.voice?.cancelled || 'Cancelled' });
    } catch (error) {
      captureError(error, 'voice-cancel-progress', { user_id: user.id }, 'warning');
    }
    await bot.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text: t.voice?.cancelledMessage || '❌ Edit cancelled.',
      parse_mode: 'HTML'
    });
    return;
  }

  if (action === 'confirm') {
    // As in the create: the card is already taken, so a failure to show progress must not stop the edit
    try {
      await bot.answerCallbackQuery({ callback_query_id: queryId, text: t.voice?.updating || 'Updating...' });
    } catch (error) {
      captureError(error, 'voice-edit-progress', { user_id: user.id }, 'warning');
    }
    try {
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: t.voice?.updatingEvent || '⏳ Updating event...',
        parse_mode: 'HTML'
      });
    } catch (error) {
      captureError(error, 'voice-edit-progress', { user_id: user.id }, 'warning');
    }

    // A Google calendar needs the token; a FamCal one never does
    if (!isFamcalId(calendarId) && !user.googleRefreshToken) {
      console.log(`[Voice] user ${user.id}: a change on a Google calendar with no Google token; asked to connect`);
      logCardPress({ ...press, outcome: { failed: 'NOT_CONNECTED' } });
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: `${t.voice?.notConnected || '❌ Not connected'}\n\n${t.voice?.connectFirst || 'Please connect your calendar first.'}`,
        parse_mode: 'HTML'
      });
      return;
    }

    const eventId = originalEvent.eventId;
    if (!eventId) {
      logCardPress({ ...press, outcome: { failed: 'NO_EVENT_ID' } });
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: t.voice?.eventNotFound || '❌ Could not find the event to update.',
        parse_mode: 'HTML'
      });
      return;
    }

    const provider = providerForCalendar(calendarId);
    const result: UpdateEventResult = await provider.updateEvent(
      user,
      calendarId,
      eventId,
      {
        ...updates,
        scope: scope,
        recurringEventId: originalEvent.recurringEventId,
      }
    );
    logCardPress({ ...press, outcome: result.success ? 'ok' : { failed: result.error ?? 'unknown' } });

    if (result.success) {
      // The event is changed: nothing below may throw (see the create)
      // Recent-events: refresh the sliding window with the edited event (PR 9).
      const { pushRecentEvent } = await import('./recent-events-store');
      await pushRecentEvent(user.id, {
        provider: provider.name,
        calendarId,
        eventId: originalEvent.eventId || '',
        recurringEventId: originalEvent.recurringEventId,
        title: updates.title || originalEvent.summary,
        startsAt: (updates.startTime ?? new Date(originalEvent.start)).toISOString(),
        endsAt: (updates.endTime ?? new Date(originalEvent.end)).toISOString(),
        action: 'edit',
      });

      const linkButton = result.eventLink
        ? `\n\n<a href="${result.eventLink}">${t.voice?.openInCalendar || 'Open in Calendar'}</a>`
        : '';

      const editedMsg = t.voice?.edited || '✅ <b>Event updated!</b>';

      try {
        await bot.editMessageText({
          chat_id: chatId,
          message_id: messageId,
          text: `${editedMsg}\n\n` +
            `📅 ${escapeHtml(updates.title || originalEvent.summary)}${linkButton}`,
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true }
        });
      } catch (error) {
        captureError(error, 'voice-edit-card', { user_id: user.id }, 'warning');
        try {
          await bot.editMessageText({ chat_id: chatId, message_id: messageId, text: editedMsg, parse_mode: 'HTML' });
        } catch (plainError) {
          captureError(plainError, 'voice-edit-card-plain', { user_id: user.id }, 'warning');
        }
      }

      // A reminder moved to another time was re-armed: its pings still on screen say
      // where it went, and lose their buttons (spec §7).
      if (result.clearedPings?.length) {
        const { stripMovedPings } = await import('../native-reminders/moved-pings');
        await stripMovedPings(result.clearedPings, originalEvent, updates, user);
      }
    } else if (result.error === 'FORBIDDEN' || (result.error === 'PERMISSION_DENIED' && isFamcalId(calendarId))) {
      // No grant fixes this: the item is not theirs to change (built-in), or Google refuses it
      // (a read-only calendar, an event they don't organize)
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: t.nativeReminders?.permissionDenied || "You can't change this one.",
        parse_mode: 'HTML'
      });
    } else if (result.error === 'PERMISSION_DENIED') {
      const upgradeUrl = buildUrl(`/refresh-token?user_id=${user.telegramId}&scope=write`);
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: `${t.voice?.permissionRequired || '🔐 Permission required'}\n\n${t.voice?.permissionMessage || 'Please grant calendar write access.'}`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[
            { text: t.voice?.grantAccess || 'Grant Access', web_app: { url: upgradeUrl } }
          ]]
        }
      });
    } else if (result.error === 'TOKEN_EXPIRED') {
      const refreshUrl = buildUrl(`/refresh-token?user_id=${user.telegramId}&scope=write`);
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: `${t.voice?.accessExpired || '🔑 Access expired'}\n\n${t.voice?.accessExpiredMessage || 'Please re-authorize.'}`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[
            { text: t.voice?.reauthorize || 'Re-authorize', web_app: { url: refreshUrl } }
          ]]
        }
      });
    } else {
      // Not found, a series on set weekdays that can't move its days (only one occurrence, or a new series), and every
      // other failure: one sentence each, in the person's language
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: writeFailureText(result, t, 'update', { userId: user.id, calendarId }),
        parse_mode: 'HTML'
      });
    }
  }
}

/**
 * Handle delete callback (when user clicks Delete or Keep)
 */
export async function handleDeleteCallback(
  chatId: number,
  messageId: number,
  queryId: string,
  action: string,
  pendingId: string
): Promise<void> {
  const bot = getBot();

  const pending = await getPendingDelete(pendingId);

  if (!pending) {
    const t = await getBotMessagesForTelegramUser(chatId);
    try {
      await bot.answerCallbackQuery({ callback_query_id: queryId, text: t.voice.expired });
    } catch (error) {
      captureError(error, 'voice-expired-progress', { user_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
    }
    await bot.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text: t.voice.expiredMessage,
      parse_mode: 'HTML'
    });
    return;
  }

  const { event, calendarId, user, scope } = pending;
  const t = await getBotMessages(user.language || 'en');
  const press = { userId: user.id, kind: 'delete' as const, platform: 'telegram' as const, eventId: event.eventId, scope, calendarId };

  await removePendingDelete(pendingId);

  if (action === 'cancel') {
    logCardPress({ ...press, outcome: 'cancelled' });
    try {
      await bot.answerCallbackQuery({ callback_query_id: queryId, text: t.voice?.kept || 'Kept' });
    } catch (error) {
      captureError(error, 'voice-cancel-progress', { user_id: user.id }, 'warning');
    }
    await bot.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text: t.voice?.keptMessage || '✅ Event kept.',
      parse_mode: 'HTML'
    });
    return;
  }

  if (action === 'confirm') {
    // As in the create: the card is already taken, so a failure to show progress must not stop the delete
    try {
      await bot.answerCallbackQuery({ callback_query_id: queryId, text: t.voice?.deleting || 'Deleting...' });
    } catch (error) {
      captureError(error, 'voice-delete-progress', { user_id: user.id }, 'warning');
    }
    try {
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: t.voice?.deletingEvent || '⏳ Deleting event...',
        parse_mode: 'HTML'
      });
    } catch (error) {
      captureError(error, 'voice-delete-progress', { user_id: user.id }, 'warning');
    }

    // A Google calendar needs the token; a FamCal one never does
    if (!isFamcalId(calendarId) && !user.googleRefreshToken) {
      console.log(`[Voice] user ${user.id}: a change on a Google calendar with no Google token; asked to connect`);
      logCardPress({ ...press, outcome: { failed: 'NOT_CONNECTED' } });
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: `${t.voice?.notConnected || '❌ Not connected'}\n\n${t.voice?.connectFirst || 'Please connect your calendar first.'}`,
        parse_mode: 'HTML'
      });
      return;
    }

    const eventId = event.eventId;
    if (!eventId) {
      logCardPress({ ...press, outcome: { failed: 'NO_EVENT_ID' } });
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: t.voice?.eventNotFound || '❌ Could not find the event to delete.',
        parse_mode: 'HTML'
      });
      return;
    }

    const provider = providerForCalendar(calendarId);
    const result: DeleteEventResult = await provider.deleteEvent(
      user,
      calendarId,
      eventId,
      { scope: scope, recurringEventId: event.recurringEventId }
    );
    logCardPress({ ...press, outcome: result.success ? 'ok' : { failed: result.error ?? 'unknown' } });

    if (result.success) {
      // The event is gone: nothing below may throw (see the create)
      // Recent-events: drop the deleted event from the sliding window so the
      // user doesn't see "the meeting" resolve to a tombstone (PR 9).
      const { removeRecentEvent, pushRecentEvent } = await import('./recent-events-store');
      if (event.eventId) {
        await removeRecentEvent(user.id, event.eventId);
        // Also push a 'delete' marker so any follow-up "undo" / "actually keep
        // it" has provenance. Cheap; same window.
        await pushRecentEvent(user.id, {
          provider: provider.name,
          calendarId,
          eventId: event.eventId,
          recurringEventId: event.recurringEventId,
          title: event.summary,
          startsAt: event.start,
          endsAt: event.end,
          action: 'delete',
        });
      }

      const deletedMsg = t.voice?.deleted || '✅ <b>Event deleted!</b>';
      try {
        await bot.editMessageText({
          chat_id: chatId,
          message_id: messageId,
          text: `${deletedMsg}\n\n` +
            `📅 <s>${escapeHtml(event.summary)}</s>`,
          parse_mode: 'HTML'
        });
      } catch (error) {
        captureError(error, 'voice-delete-card', { user_id: user.id }, 'warning');
        try {
          await bot.editMessageText({ chat_id: chatId, message_id: messageId, text: deletedMsg, parse_mode: 'HTML' });
        } catch (plainError) {
          captureError(plainError, 'voice-delete-card-plain', { user_id: user.id }, 'warning');
        }
      }
    } else if (result.error === 'FORBIDDEN' || (result.error === 'PERMISSION_DENIED' && isFamcalId(calendarId))) {
      // No grant fixes this: the item is not theirs to delete (built-in), or Google refuses it
      // (a read-only calendar, an event they don't organize)
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: t.nativeReminders?.permissionDenied || "You can't change this one.",
        parse_mode: 'HTML'
      });
    } else if (result.error === 'PERMISSION_DENIED') {
      const upgradeUrl = buildUrl(`/refresh-token?user_id=${user.telegramId}&scope=write`);
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: `${t.voice?.permissionRequired || '🔐 Permission required'}\n\n${t.voice?.permissionMessage || 'Please grant calendar write access.'}`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[
            { text: t.voice?.grantAccess || 'Grant Access', web_app: { url: upgradeUrl } }
          ]]
        }
      });
    } else if (result.error === 'TOKEN_EXPIRED') {
      const refreshUrl = buildUrl(`/refresh-token?user_id=${user.telegramId}&scope=write`);
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: `${t.voice?.accessExpired || '🔑 Access expired'}\n\n${t.voice?.accessExpiredMessage || 'Please re-authorize.'}`,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[
            { text: t.voice?.reauthorize || 'Re-authorize', web_app: { url: refreshUrl } }
          ]]
        }
      });
    } else {
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: writeFailureText(result, t, 'delete', { userId: user.id, calendarId }),
        parse_mode: 'HTML'
      });
    }
  }
}

/**
 * PR 10: Voice Undo callback — handles the "↩️ Undo (30s)" button shown after
 * a HIGH-confidence auto-created event. Looks up the undo token, deletes the
 * event via the provider, and replaces the success message with a confirmation.
 *
 * Idempotent on the user side: an expired or already-consumed token is treated
 * as a no-op with a friendly message.
 */
export async function handleVoiceUndoCallback(
  chatId: number,
  messageId: number,
  queryId: string,
  token: string,
  callbackUserId: number
): Promise<void> {
  const bot = await getBot();
  // A late tap's answer is refused on every delivery: it must not stop the work
  try {
    await bot.answerCallbackQuery({ callback_query_id: queryId, text: '⏳' });
  } catch (error) {
    captureError(error, 'voice-undo-progress', { user_id: callerForLog(callbackUserId, MessagingPlatform.TELEGRAM) }, 'warning');
  }

  const { getUserByTelegramId } = await import('../user-service');
  const user = await getUserByTelegramId(callbackUserId);
  if (!user) return;
  const t = await getBotMessages(user.language || 'en');

  const { handleUndoCallback } = await import('./auto-create');
  const result = await handleUndoCallback(user, token);

  if (result.ok) {
    // Removed: a throw would only bring the tap again
    try {
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: t.voice?.undone || '↩️ <b>Event removed.</b>',
        parse_mode: 'HTML',
      });
    } catch (error) {
      captureError(error, 'voice-undo-card', { user_id: user.id }, 'warning');
    }
  } else if (result.reason === 'expired') {
    await bot.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text: t.voice?.undoExpired || '⌛ Undo window expired — event kept.',
      parse_mode: 'HTML',
    });
  } else {
    await bot.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text: t.voice?.undoFailed || '❌ Could not undo. Try editing or deleting from the calendar.',
      parse_mode: 'HTML',
    });
  }
}

/**
 * PR 11: Bulk multi-event confirmation callback. Confirms or cancels the
 * entire batch shown in showBulkConfirmation.
 */
export async function handleBulkCallback(
  chatId: number,
  messageId: number,
  queryId: string,
  action: 'confirm' | 'cancel',
  pendingId: string
): Promise<void> {
  const bot = getBot();
  try {
    await bot.answerCallbackQuery({ callback_query_id: queryId, text: '⏳' });
  } catch (error) {
    captureError(error, 'voice-bulk-progress', { user_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
  }

  if (action === 'cancel') {
    const { handleBulkCancel } = await import('./bulk-confirmations');
    const user = await handleBulkCancel(pendingId);
    const t = user ? await getBotMessages(user.language || 'en') : await getBotMessagesForTelegramUser(chatId);
    await bot.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text: t.voice?.bulkCancelled || '❌ Batch cancelled.',
      parse_mode: 'HTML',
    });
    return;
  }

  // confirm
  const { handleBulkConfirmAll } = await import('./bulk-confirmations');
  let result: Awaited<ReturnType<typeof handleBulkConfirmAll>>;
  try {
    result = await handleBulkConfirmAll(pendingId);
  } catch (err) {
    const t = await getBotMessagesForTelegramUser(chatId);
    if (err instanceof Error && err.message === 'bulk_pending_expired') {
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: t.voice.expiredMessage,
        parse_mode: 'HTML',
      });
      return;
    }
    captureError(err, 'voice-bulk-callback');
    await bot.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text: t.voice?.unknownError || '❌ Something went wrong.',
      parse_mode: 'HTML',
    });
    return;
  }

  // The batch is done: its summary failing is not the batch failing
  const t = await getBotMessages(result.user.language || 'en');
  let summary: string;
  if (result.failureCount === 0) {
    summary = (t.voice?.bulkAllCreated || '✅ Created {count} events.').replace('{count}', String(result.successCount));
  } else if (result.successCount === 0) {
    summary = (t.voice?.bulkAllFailed || '❌ Could not create the events. Please try again.');
  } else {
    const partialMsg = t.voice?.bulkPartial || '⚠️ Created {ok} of {total}. Failures:\n{errors}';
    summary = partialMsg
      .replace('{ok}', String(result.successCount))
      .replace('{total}', String(result.successCount + result.failureCount))
      .replace('{errors}', result.failureMessages.map((e) => `• ${e}`).join('\n'));
  }
  try {
    await bot.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text: summary,
      parse_mode: 'HTML',
    });
  } catch (error) {
    captureError(error, 'voice-bulk-summary', { user_id: result.user.id, step: 'edit' }, 'warning');
    try {
      await bot.sendMessage({ chat_id: chatId, text: summary, parse_mode: 'HTML' });
    } catch (sendError) {
      captureError(sendError, 'voice-bulk-summary', { user_id: result.user.id, step: 'message' }, 'warning');
    }
  }
}

/**
 * PR 10 polish: quick-correction shortcut button handler. Stashes the
 * "awaiting field reply" state and prompts the user for the focused field.
 * The user's next message will be intercepted by the quick-correction
 * reply handler and merged into the pending event in place.
 */
export async function handleQuickFixCallback(
  chatId: number,
  messageId: number,
  queryId: string,
  field: 'time' | 'day' | 'cal',
  pendingId: string
): Promise<void> {
  const bot = getBot();
  const pending = await getPendingEvent(pendingId);
  if (!pending) {
    try {
      await bot.answerCallbackQuery({ callback_query_id: queryId, text: '⏰' });
    } catch (error) {
      captureError(error, 'voice-expired-progress', { user_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
    }
    const t = await getBotMessagesForTelegramUser(chatId);
    await bot.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text: t.voice.expiredMessage,
      parse_mode: 'HTML',
    });
    return;
  }

  try {
    await bot.answerCallbackQuery({ callback_query_id: queryId });
  } catch (error) {
    captureError(error, 'voice-quick-fix-progress', { user_id: pending.user.id }, 'warning');
  }
  const t = await getBotMessages(pending.user.language || 'en');
  const { setQuickCorrection } = await import('./quick-correction');
  await setQuickCorrection(chatId, { pendingId, field, messageId });

  const prompt =
    field === 'time' ? (t.voice?.askTime || 'What time? (reply with text or voice)') :
    field === 'day' ? (t.voice?.askDay || 'What day? (reply with text or voice)') :
    (t.voice?.askCal || 'Which calendar? (reply with text or voice)');

  await bot.sendMessage({ chat_id: chatId, text: prompt });
}

/**
 * PR 13 polish: per-event edit from the bulk confirmation card. Pops event #N
 * out of the batch (discarding the rest) and re-renders as a single-event
 * confirmation card with full quick-correction polish.
 */
export async function handleBulkEditCallback(
  chatId: number,
  messageId: number,
  queryId: string,
  index: number,
  pendingId: string
): Promise<void> {
  const bot = getBot();
  try {
    await bot.answerCallbackQuery({ callback_query_id: queryId, text: '✏️' });
  } catch (error) {
    captureError(error, 'voice-bulk-edit-progress', { user_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
  }

  const { popEventFromBatch } = await import('./bulk-confirmations');
  const { showEventConfirmation } = await import('./confirmations');
  const popped = await popEventFromBatch(pendingId, index);
  if (!popped) {
    const t = await getBotMessagesForTelegramUser(chatId);
    await bot.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text: t.voice.batchExpired,
      parse_mode: 'HTML',
    });
    return;
  }

  // Re-render the bulk message as a brief acknowledgement, then send a fresh
  // single-event card. We don't try to keep N-1 events alive — simpler model.
  const t = await getBotMessages(popped.user.language || 'en');
  const splitTemplate = t.voice?.bulkSplitOff || `✏️ Editing #{n} only — the other events were not created. You can re-dictate them.`;
  const splitMsg = splitTemplate.replace('{n}', String(index + 1));
  // The batch is already gone, so the card below is sent whatever this edit does
  try {
    await bot.editMessageText({ text: splitMsg, chat_id: chatId, message_id: messageId, parse_mode: 'HTML' });
  } catch (error) {
    captureError(error, 'voice-bulk-split', { user_id: popped.user.id }, 'warning');
  }
  await showEventConfirmation(chatId, undefined, popped.event, popped.transcription, popped.user, undefined, popped.inputModality);
}
