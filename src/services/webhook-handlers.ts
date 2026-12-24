/**
 * Platform-specific webhook handlers
 * Handles incoming messages from Telegram and WhatsApp
 */

/** Minimal request/response types for webhook handlers */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface WebhookRequest { body: any }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface WhatsAppEntry { changes?: { value?: any }[] }
interface WebhookResponse { status(code: number): { json(data: unknown): void } }
import { NO_SPEECH } from './voice/speech-presence';
import {
  handleStartCommand,
  handleSummaryCommand,
  handleWeatherCommand,
  handleFeedbackCommand,
  handleSupportCommand,
  handleConnectCommand,
  getBot
} from './telegram';
import { handleGuestMessage } from './ask-in-chat/handler';
import { getUserByWhatsAppPhone, getUserByWhatsAppId, getUserByWhatsAppBsuid, getOrCreateUserByWhatsApp, getUserByTelegramId, updateWhatsAppBsuid, updateWhatsAppPhone } from './user-service';
import { UserConfig } from '../types';
import { guessLanguageFromText } from '../utils/locale';
import { MessagingPlatform, MessageFormat, getWhatsAppService } from './messaging';
import type { WhatsAppAdapter } from './messaging/whatsapp-adapter';
import { handleVoiceMessage, handleEventCallback, handleEditCallback, handleDeleteCallback } from './voice';
import { handlePreCheckoutQuery, handleSuccessfulPayment } from './payment-handler';
import { setUserContext, addBreadcrumb } from './analytics-service';
import { captureError } from '../lib/error-capture';
import { callerForLog, errorKindForLog, waMessageForLog } from '../lib/log-safe';
import { isIdentifierBlocked, isUserSuspended } from '../lib/user-moderation';
import type { ReminderFailure } from './native-reminders/resolve';
import { writeFailureText, writeFailureReason } from './voice/write-failure';
import { logCardPress } from './voice/press-log';

/** How long an update handled to the end is remembered. */
const UPDATE_DONE_SECONDS = 300;

/**
 * How long a WhatsApp message handled to the end is remembered: as long as Meta goes on delivering one it got no 200 for,
 * with growing waits. The delivery after a 503 can come hours later, and a retry goes to every app that reads the number,
 * so ours sees again a message that failed in another one.
 */
const WHATSAPP_DONE_SECONDS = 7 * 24 * 60 * 60;
/**
 * A WhatsApp message that still fails this long after it was sent is given up (answered 200): WhatsApp's 24 hours for a
 * free reply are over, so the person could not be answered any more, and Meta would go on asking for the rest of its 7 days.
 */
const WHATSAPP_GIVE_UP_MS = 24 * 60 * 60 * 1000;

/**
 * Handle a Telegram webhook update, once (handleDeliveryOnce). A payment and its pre-checkout question are never claimed:
 * they must not wait for a dead process's claim, and creditPayment already credits a charge once.
 */
export async function handleTelegramWebhook(
  req: WebhookRequest,
  res: WebhookResponse
): Promise<void> {
  const update = req.body;
  if (update.update_id === undefined || update.pre_checkout_query || update.message?.successful_payment) {
    await handleTelegramUpdate(req, res);
    return;
  }
  const { REDIS_KEYS } = await import('../config/redis-keys');
  const { handleDeliveryOnce } = await import('./webhook-claim');
  await handleDeliveryOnce({
    key: REDIS_KEYS.telegramUpdate(update.update_id),
    name: `Telegram update ${update.update_id}`,
    reportAs: 'telegram-update-claim',
    doneSeconds: UPDATE_DONE_SECONDS,
  }, res, () => handleTelegramUpdate(req, res));
}

async function handleTelegramUpdate(
  req: WebhookRequest,
  res: WebhookResponse
): Promise<void> {
  // Note: Webhook secret verification is handled at the API route level (app/api/webhook/route.ts)
  const update = req.body;

  // The sender's Telegram id, from whichever update type this is
  const telegramId = update.message?.from?.id
    || update.callback_query?.from?.id
    || update.pre_checkout_query?.from?.id
    || update.guest_message?.from?.id;

  // Moderation gate: drop everything from blocked or suspended Telegram users (a guest message's caller too), but for a
  // payment: Telegram has taken the Stars, so it is credited, and nothing is sent. The pre-checkout question is dropped,
  // so they can't start one.
  const paid = Boolean(update.message?.successful_payment);
  let refused = false;
  let existingUser: UserConfig | null = null;
  if (telegramId) {
    refused = await isIdentifierBlocked({ telegramId });
    if (refused && !paid) {
      console.log(`[Moderation] Dropped Telegram update from blocked id ${callerForLog(telegramId, MessagingPlatform.TELEGRAM)}`);
      res.status(200).json({ ok: true });
      return;
    }
    existingUser = await getUserByTelegramId(telegramId);
    // Sentry's user is the account's id, as on every other surface; a sender with no account has none
    if (existingUser) setUserContext(existingUser.id);

    // Hearing from them proves the chat accepts our messages again, so lift any
    // unreachable flag. Fire-and-forget: this runs on every inbound update and must
    // not add latency or fail the webhook. No-ops for everyone who was never flagged.
    // (A guest message comes from another chat, so it proves nothing about their private one.)
    if (existingUser?.unreachableSince && !update.guest_message) {
      const { clearUserUnreachable } = await import('../lib/user-reachability');
      clearUserUnreachable(existingUser.id).catch(() => {});
    }

    if (existingUser && isUserSuspended(existingUser)) {
      refused = true;
      if (!paid) {
        console.log(`[Moderation] Dropped Telegram update from suspended user ${existingUser.id}`);
        res.status(200).json({ ok: true });
        return;
      }
    }
  }

  // The sender in the log lines and breadcrumbs below: their account's id, or their Telegram id when they have none
  const caller = existingUser?.id ?? (telegramId ? callerForLog(telegramId, MessagingPlatform.TELEGRAM) : undefined);

  // Add breadcrumb for webhook type
  const isForwarded = update.message?.text && (update.message.forward_origin || update.message.forward_from || update.message.forward_from_chat || update.message.forward_date);
  const webhookType = update.guest_message ? 'guest_message'
    : update.pre_checkout_query ? 'pre_checkout'
    : update.message?.successful_payment ? 'successful_payment'
    : update.callback_query ? 'callback_query'
    : update.message?.voice ? 'voice_message'
    : update.message?.photo ? 'photo_message'
    : isForwarded ? 'forwarded_message'
    : update.message?.text ? 'text_message'
    : 'unknown';

  addBreadcrumb('webhook_received', {
    type: webhookType,
    update_id: update.update_id,
    user_id: caller,
  }, 'webhook');

  // Ask FamCal in a chat (Guest Mode, Bot API 10.0): someone mentioned the bot in a chat it is not in. Routed before
  // every other dispatch so it never reaches the message paths (they create accounts and parse events); the gate above
  // has already dropped a blocked or suspended caller, and its lookup by telegramId is the caller's account.
  if (update.guest_message) {
    await handleGuestMessage(update.guest_message, existingUser);
    res.status(200).json({ ok: true });
    return;
  }

  // Handle pre-checkout query (Telegram Stars payment validation)
  if (update.pre_checkout_query) {
    await handlePreCheckoutQuery(update.pre_checkout_query);
    res.status(200).json({ ok: true });
    return;
  }

  // Handle successful payment (Telegram Stars)
  if (update.message?.successful_payment) {
    const chatId = update.message.chat.id;
    await handleSuccessfulPayment(chatId, update.message.from.id, update.message.successful_payment, { quiet: refused });
    res.status(200).json({ ok: true });
    return;
  }

  // Handle callback queries (inline keyboard button clicks)
  if (update.callback_query) {
    const callbackQuery = update.callback_query;
    const chatId = callbackQuery.message?.chat.id;
    const callbackUserId = callbackQuery.from.id;
    const data = callbackQuery.data;
    const queryId = callbackQuery.id;

    // Add breadcrumb for callback action
    addBreadcrumb('callback_received', {
      // The button's kind only: the rest can be a pending card's id, which holds the chat's
      button: data?.split(':')[0],
      user_id: caller,
    }, 'user_action');

    if (chatId && data) {
      if (data.startsWith('event_create:') || data.startsWith('event_cancel:')) {
        // Handle event creation callbacks
        const [action] = data.split(':').slice(0, 2);
        const actionType = action.replace('event_', '');
        const fullPendingId = data.substring(action.length + 1); // Get everything after "event_create:" or "event_cancel:"
        const messageId = callbackQuery.message?.message_id;
        if (messageId) {
          await handleEventCallback(chatId, messageId, queryId, actionType, fullPendingId);
        }
      } else if (data.startsWith('event_pick:')) {
        // A reminder by zman whose opinion was unsaid: a tap on one of its opinion buttons.
        // data shape: event_pick:<index>:<pendingId>
        const rest = data.substring('event_pick:'.length);
        const colon = rest.indexOf(':');
        const index = Number(rest.slice(0, colon));
        const messageId = callbackQuery.message?.message_id;
        if (messageId && colon > 0 && Number.isInteger(index)) {
          const { handleEventChoiceCallback } = await import('./voice/callbacks');
          await handleEventChoiceCallback(chatId, messageId, queryId, index, rest.slice(colon + 1));
        } else {
          console.error(`[zman-voice] an opinion button with data ${JSON.stringify(data)} is malformed`);
          await getBot().answerCallbackQuery({ callback_query_id: queryId }).catch((err: unknown) => console.error('[zman-voice] could not answer the malformed button:', err));
        }
      } else if (data.startsWith('edit_confirm:') || data.startsWith('edit_cancel:')) {
        // Handle event edit callbacks
        const [action] = data.split(':').slice(0, 1);
        const actionType = action.replace('edit_', '');
        const fullPendingId = data.substring(action.length + 1);
        const messageId = callbackQuery.message?.message_id;
        if (messageId) {
          await handleEditCallback(chatId, messageId, queryId, actionType, fullPendingId);
        }
      } else if (data.startsWith('delete_confirm:') || data.startsWith('delete_cancel:')) {
        // Handle event delete callbacks
        const [action] = data.split(':').slice(0, 1);
        const actionType = action.replace('delete_', '');
        const fullPendingId = data.substring(action.length + 1);
        const messageId = callbackQuery.message?.message_id;
        if (messageId) {
          await handleDeleteCallback(chatId, messageId, queryId, actionType, fullPendingId);
        }
      } else if (data.startsWith('kidname_yes:') || data.startsWith('kidname_no:')) {
        // Handle kid name detection callbacks
        const action = data.startsWith('kidname_yes') ? 'kidname_yes' : 'kidname_no';
        const pendingId = data.substring(action.length + 1);
        const messageId = callbackQuery.message?.message_id;
        if (messageId) {
          const { handleKidNameCallback } = await import('./kid-name-callbacks');
          await handleKidNameCallback(chatId, messageId, queryId, action, pendingId);
        }
      } else if (data.startsWith('voice_undo:')) {
        // PR 10: Undo button on auto-create skip path
        const token = data.substring('voice_undo:'.length);
        const messageId = callbackQuery.message?.message_id;
        if (messageId) {
          const { handleVoiceUndoCallback } = await import('./voice/callbacks');
          await handleVoiceUndoCallback(chatId, messageId, queryId, token, callbackUserId);
        }
      } else if (data.startsWith('bulk_confirm:') || data.startsWith('bulk_cancel:')) {
        // PR 11: bulk multi-event confirmation
        const action = data.startsWith('bulk_confirm:') ? 'confirm' : 'cancel';
        const pendingId = data.substring(action === 'confirm' ? 'bulk_confirm:'.length : 'bulk_cancel:'.length);
        const messageId = callbackQuery.message?.message_id;
        if (messageId) {
          const { handleBulkCallback } = await import('./voice/callbacks');
          await handleBulkCallback(chatId, messageId, queryId, action, pendingId);
        }
      } else if (data.startsWith('bulk_edit:')) {
        // PR 13 polish: per-event edit on bulk confirmation. Pop event #N
        // into a single-event card and discard the rest of the batch.
        const rest = data.substring('bulk_edit:'.length);
        const colon = rest.indexOf(':');
        if (colon > 0) {
          const index = parseInt(rest.slice(0, colon), 10);
          const pendingId = rest.slice(colon + 1);
          const messageId = callbackQuery.message?.message_id;
          if (messageId && Number.isFinite(index)) {
            const { handleBulkEditCallback } = await import('./voice/callbacks');
            await handleBulkEditCallback(chatId, messageId, queryId, index, pendingId);
          }
        }
      } else if (data.startsWith('event_fix:')) {
        // PR 10 polish: quick-correction shortcut buttons
        // data shape: event_fix:<field>:<pendingId> where field ∈ {time,day,cal}
        const rest = data.substring('event_fix:'.length);
        const colon = rest.indexOf(':');
        if (colon > 0) {
          const field = rest.slice(0, colon) as 'time' | 'day' | 'cal';
          const pendingId = rest.slice(colon + 1);
          const messageId = callbackQuery.message?.message_id;
          if (messageId) {
            const { handleQuickFixCallback } = await import('./voice/callbacks');
            await handleQuickFixCallback(chatId, messageId, queryId, field, pendingId);
          }
        }
      } else if (data.startsWith('tgc:') || data.startsWith('tgc-no:')) {
        // Connect Telegram's question (src/services/telegram-connect.ts): Connect or Cancel. The spinner is answered
        // here, before the handler's reply.
        await getBot().answerCallbackQuery({ callback_query_id: queryId }).catch((err: unknown) => console.error('[tg-connect] could not answer the button:', err));
        const { handleConnectPress, handleConnectCancel } = await import('./telegram-connect');
        const languageCode = callbackQuery.from.language_code;
        if (data.startsWith('tgc:')) await handleConnectPress(chatId, callbackUserId, data.slice('tgc:'.length), languageCode);
        else await handleConnectCancel(chatId, callbackUserId, data.slice('tgc-no:'.length), languageCode);
      } else if (data.startsWith('gd:')) {
        // "Address me as" (address-choice.ts): saved for the presser's own account; the handler answers the spinner
        const { handleAddressPress } = await import('./address-choice');
        await handleAddressPress(chatId, callbackQuery.message?.message_id, queryId, callbackUserId, data);
      } else if (data.startsWith('cp:')) {
        // A calendar button under a copy of an event (event-copy/bot.ts): the handler answers the spinner itself
        const messageId = callbackQuery.message?.message_id;
        const { handleCopyPress } = await import('./event-copy/bot');
        if (messageId) await handleCopyPress(chatId, messageId, queryId, callbackUserId, data);
        else await getBot().answerCallbackQuery({ callback_query_id: queryId }).catch((err: unknown) => console.error('[event-copy] could not answer a copy button with no message:', err));
      } else if (data.startsWith('nr:')) {
        // Native reminder ping: ✅ Done / 💤 Snooze. The handler answers the tap itself.
        const { handleNativeReminderCallback } = await import('./native-reminders/callbacks');
        await handleNativeReminderCallback(callbackQuery);
      } else {
        // A button nothing here handles (a retired prefix): answer it, or its spinner hangs.
        try {
          await getBot().answerCallbackQuery({ callback_query_id: queryId });
        } catch {
          // The spinner times out by itself
        }
      }
    }

    res.status(200).json({ ok: true });
    return;
  }

  // Handle reply-to-message corrections (text or voice reply to a pending event confirmation)
  if (update.message?.reply_to_message && (update.message.text || update.message.voice)) {
    const chatId = update.message.chat.id;
    const replyUserId = update.message.from.id;
    const repliedToMsgId = update.message.reply_to_message.message_id;

    const { redis } = await import('../utils/redis');
    const { REDIS_KEYS } = await import('../config/redis-keys');
    const pendingId = await redis.get<string>(REDIS_KEYS.pendingReply(chatId, repliedToMsgId));

    if (pendingId) {
      addBreadcrumb('reply_correction_received', {
        user_id: caller,
        input_type: update.message.voice ? 'voice' : 'text',
      }, 'user_action');

      console.log(`[Webhook] Reply correction from user ${caller} to message ${repliedToMsgId}`);

      try {
        let correctionInput: { text: string } | { audioBuffer: Buffer; language: string };

        if (update.message.voice) {
          const { downloadVoiceFile } = await import('./voice/event-resolution');
          const audioBuffer = await downloadVoiceFile(update.message.voice.file_id);
          const user = await import('./user-service').then(m => m.getUserByTelegramId(replyUserId));
          correctionInput = { audioBuffer, language: user?.language || 'en' };
        } else {
          correctionInput = { text: update.message.text };
        }

        const { handleEventCorrection } = await import('./voice/correction-handler');
        await handleEventCorrection(chatId, replyUserId, pendingId, repliedToMsgId, correctionInput);
      } catch (error) {
        console.error('[Webhook] Error in correction handler:', error);
      }

      res.status(200).json({ ok: true });
      return;
    }
    // Not a reply to a pending confirmation — fall through to normal handling
  }

  // PR 10 polish: quick-correction reply handler. If the user just tapped
  // ⏰/📅/📁 on a confirmation card, the next text or voice message is a
  // focused field correction. Intercept it before normal voice/text routing.
  if (update.message?.chat?.id && (update.message.text || update.message.voice)) {
    const chatId = update.message.chat.id;
    const { getQuickCorrection, clearQuickCorrection, extractFieldPatch, applyFieldPatch } = await import('./voice/quick-correction');
    const quickState = await getQuickCorrection(chatId);
    if (quickState) {
      try {
        const { getPendingEvent, removePendingEvent, showEventConfirmation } = await import('./voice/confirmations');
        const pending = await getPendingEvent(quickState.pendingId);
        if (!pending) {
          await clearQuickCorrection(chatId);
          // Confirmation expired; do not consume the message — let normal
          // routing pick it up so user isn't silently dropped.
        } else {
          const { resolveUserTimezone } = await import('../lib/timezone');
          const { getCalendarAssignmentsForUser } = await import('./calendar-provider');
          const tz = await resolveUserTimezone(pending.user);
          const userCals = await getCalendarAssignmentsForUser(pending.user);
          let audioBuffer: Buffer | null = null;
          if (update.message.voice) {
            const { downloadVoiceFile } = await import('./voice/event-resolution');
            audioBuffer = await downloadVoiceFile(update.message.voice.file_id);
          }
          const patch = await extractFieldPatch(
            quickState.field,
            audioBuffer,
            update.message.text ?? null,
            pending.event,
            userCals,
            pending.user.language || 'en',
            tz
          );
          await clearQuickCorrection(chatId);
          if (patch) {
            // Apply patch to the pending event and re-render the confirmation
            // card in place via showEventConfirmation(messageId=...).
            const patched = applyFieldPatch(pending.event, patch, tz);
            await removePendingEvent(quickState.pendingId);
            await showEventConfirmation(
              chatId,
              quickState.messageId,
              patched,
              pending.transcription,
              pending.user,
              undefined,
              pending.inputModality
            );
          } else {
            const { getBotMessages } = await import('../lib/bot-messages');
            const t = await getBotMessages(pending.user.language || 'en');
            const { getBot } = await import('./telegram');
            await getBot().sendMessage({ chat_id: chatId, text: t.voice?.fixFailed || "❌ I couldn't apply that — please tap the button again or send a fresh voice message." });
          }
          res.status(200).json({ ok: true });
          return;
        }
      } catch (err) {
        console.error('[QuickCorrection] reply handler failed:', err);
        await clearQuickCorrection(chatId);
      }
    }
  }

  // Handle voice messages for event creation
  if (update.message?.voice) {
    const chatId = update.message.chat.id;
    const voiceUserId = update.message.from.id;
    const voice = update.message.voice;
    const fileUniqueId = voice.file_unique_id;

    // Add breadcrumb for voice message
    addBreadcrumb('voice_message_received', {
      user_id: caller,
      duration: voice.duration,
      file_size: voice.file_size,
    }, 'user_action');

    console.log(`[Webhook] Voice message received from user ${caller}, file_unique_id: ${fileUniqueId}, duration: ${voice.duration}s`);

    // Use Redis lock to prevent duplicate processing on webhook retries
    const { acquireVoiceLock, keepVoiceLock, releaseVoiceLock } = await import('../utils/redis-lock');
    const lockAcquired = await acquireVoiceLock(fileUniqueId);

    if (!lockAcquired) {
      console.log(`[Webhook] Voice message ${fileUniqueId} already being processed - skipping duplicate`);
      res.status(200).json({ ok: true });
      return;
    }

    // Process voice message; the lock lives as long as the job does
    const stopRenewing = keepVoiceLock(fileUniqueId);
    try {
      await handleVoiceMessage(chatId, voiceUserId, voice);
    } catch (error) {
      console.error('[Webhook] Error in voice handler:', error);
    } finally {
      stopRenewing();
      await releaseVoiceLock(fileUniqueId);
    }

    res.status(200).json({ ok: true });
    return;
  }

  // Handle one part of an album (photos, a video, documents sharing a media_group_id).
  // A part is only stored here and the webhook answers at once (Telegram holds the album's
  // next part until it does); one background read per album reads them all together. It is
  // never also handled as a single photo or document below.
  {
    const { isAlbumPart, handleAlbumPart } = await import('./image-event');
    if (isAlbumPart(update.message)) {
      const albumFrom = update.message.from;
      if (albumFrom) {
        addBreadcrumb('album_part_received', {
          user_id: caller,
          media_group_id: update.message.media_group_id,
        }, 'user_action');
        console.log(`[Webhook] Album part received from user ${caller}, media_group_id: ${update.message.media_group_id}`);
        try {
          await handleAlbumPart(update.message);
        } catch (error) {
          console.error('[Webhook] Error in album handler:', error);
          captureError(error, 'album-webhook');
        }
      }
      res.status(200).json({ ok: true });
      return;
    }
  }

  // Handle invitation photos for event creation
  if (update.message?.photo && update.message.photo.length > 0) {
    const chatId = update.message.chat.id;
    const from = update.message.from;
    if (!from) {
      // No sender (e.g. channel post) — nothing to attribute the event to.
      res.status(200).json({ ok: true });
      return;
    }
    const photoUserId = from.id;
    // Telegram sends ascending resolutions; the last is the highest.
    const photo = update.message.photo[update.message.photo.length - 1];
    const caption = update.message.caption;
    const fileUniqueId = photo.file_unique_id;

    addBreadcrumb('photo_message_received', {
      user_id: caller,
      file_size: photo.file_size,
    }, 'user_action');

    console.log(`[Webhook] Photo received from user ${caller}, file_unique_id: ${fileUniqueId}`);

    // Reuse the generic Redis lock to dedupe webhook retries. Image OCR can be
    // slower than voice, so use a longer TTL to avoid mid-processing expiry.
    const IMAGE_LOCK_TTL_SECONDS = 180;
    const { acquireVoiceLock, keepVoiceLock, releaseVoiceLock } = await import('../utils/redis-lock');
    const lockAcquired = await acquireVoiceLock(fileUniqueId, IMAGE_LOCK_TTL_SECONDS);
    if (!lockAcquired) {
      console.log(`[Webhook] Photo ${fileUniqueId} already being processed - skipping duplicate`);
      res.status(200).json({ ok: true });
      return;
    }

    const stopRenewing = keepVoiceLock(fileUniqueId, IMAGE_LOCK_TTL_SECONDS);
    try {
      const { handleImageMessage } = await import('./image-event');
      await handleImageMessage(chatId, photoUserId, photo, from, caption);
    } catch (error) {
      console.error('[Webhook] Error in image handler:', error);
    } finally {
      stopRenewing();
      await releaseVoiceLock(fileUniqueId);
    }

    res.status(200).json({ ok: true });
    return;
  }

  // Handle documents: a PDF or an image sent as a file is read like a photo; any other
  // document gets a polite "send a photo or PDF". Telegram also sets message.document on a
  // GIF/animation ("for backward compatibility"); that stays ignored, as before.
  if (update.message?.document && !update.message.animation) {
    const chatId = update.message.chat.id;
    const from = update.message.from;
    if (!from) {
      res.status(200).json({ ok: true });
      return;
    }
    const document = update.message.document;
    const fileUniqueId = document.file_unique_id;

    addBreadcrumb('document_message_received', {
      user_id: caller,
      mime_type: document.mime_type,
      file_size: document.file_size,
    }, 'user_action');
    console.log(`[Webhook] Document received from user ${caller}, file_unique_id: ${fileUniqueId}, mime: ${document.mime_type}`);

    // Same webhook-retry dedupe and lock lifetime as a photo (a PDF read is as slow).
    const { acquireVoiceLock, keepVoiceLock, releaseVoiceLock } = await import('../utils/redis-lock');
    const lockAcquired = await acquireVoiceLock(fileUniqueId, 180);
    if (!lockAcquired) {
      console.log(`[Webhook] Document ${fileUniqueId} already being processed - skipping duplicate`);
      res.status(200).json({ ok: true });
      return;
    }

    const stopRenewing = keepVoiceLock(fileUniqueId, 180);
    try {
      const { handleDocumentMessage } = await import('./image-event');
      await handleDocumentMessage(chatId, from.id, document, from, update.message.caption);
    } catch (error) {
      console.error('[Webhook] Error in document handler:', error);
      captureError(error, 'document-webhook');
    } finally {
      stopRenewing();
      await releaseVoiceLock(fileUniqueId);
    }

    res.status(200).json({ ok: true });
    return;
  }

  // Handle forwarded text messages for event creation
  if (update.message?.text && (update.message.forward_origin || update.message.forward_from
      || update.message.forward_from_chat || update.message.forward_date)) {
    const chatId = update.message.chat.id;
    const fwdUserId = update.message.from.id;
    const fwdText = update.message.text;

    addBreadcrumb('forwarded_message_received', {
      user_id: caller,
      text_length: fwdText.length,
    }, 'user_action');

    console.log(`[Webhook] Forwarded message received from user ${caller}, length: ${fwdText.length}`);

    try {
      const { handleForwardedMessage } = await import('./forward-event');
      await handleForwardedMessage(chatId, fwdUserId, fwdText);
    } catch (error) {
      console.error('[Webhook] Error in forward handler:', error);
    }

    res.status(200).json({ ok: true });
    return;
  }

  if (!update.message || !update.message.text) {
    // Not a text message, ignore
    res.status(200).json({ ok: true });
    return;
  }

  const chatId = update.message.chat.id;
  const textUserId = update.message.from.id;
  const text = update.message.text;

  // Add breadcrumb for text command
  addBreadcrumb('text_message_received', {
    user_id: caller,
    command: text.startsWith('/') ? text.split(' ')[0] : undefined,
    is_command: text.startsWith('/'),
  }, 'user_action');

  // Route to appropriate command handler
  if (text.startsWith('/start')) {
    // Pass Telegram user info for auto-registration
    // Extract args for deep links (e.g., /start feedback from t.me/BotName?start=feedback)
    const args = text.replace('/start', '').trim();
    await handleStartCommand(chatId, textUserId, MessagingPlatform.TELEGRAM, update.message.from, args || undefined, update.message.chat.type);
  } else if (text.startsWith('/summary')) {
    const args = text.replace('/summary', '').trim();
    await handleSummaryCommand(chatId, textUserId, MessagingPlatform.TELEGRAM, args || undefined);
  } else if (text.startsWith('/weather')) {
    const args = text.replace('/weather', '').trim();
    await handleWeatherCommand(chatId, textUserId, MessagingPlatform.TELEGRAM, args || undefined);
  } else if (text.startsWith('/feedback')) {
    const args = text.replace('/feedback', '').trim();
    await handleFeedbackCommand(chatId, textUserId, args || undefined);
  } else if (text.startsWith('/terms')) {
    // Telegram's rules for a bot that takes payments: /terms and /paysupport must answer
    await handleSupportCommand(chatId, textUserId, 'terms');
  } else if (text.startsWith('/support')) {
    await handleSupportCommand(chatId, textUserId, 'support');
  } else if (text.startsWith('/paysupport')) {
    const args = text.replace('/paysupport', '').trim();
    await handleSupportCommand(chatId, textUserId, 'paysupport', args || undefined);
  } else if (text.startsWith('/connect')) {
    await handleConnectCommand(chatId, textUserId, MessagingPlatform.TELEGRAM);
  } else {
    // Free-text "accept <token>" — pair-invite acceptance via plain message
    const { parseAcceptCommand, handlePairAccept } = await import('./telegram/pair-handler');
    const token = parseAcceptCommand(text);
    if (token) {
      const { getOrCreateUser } = await import('./user-service');
      const { user, created } = await getOrCreateUser(textUserId, update.message.from);
      // A first message that made the account: "Address me as" once, after its reply, as /start does (address-choice.ts)
      const { askNewTelegramPerson, noteNewTelegramPerson } = await import('./address-choice');
      const noted = created && (await noteNewTelegramPerson(user.id));
      // It can be someone's first message (it creates the account): every reply ends with the Privacy Policy and the Terms, as /start's do
      const locale = user.language || 'en';
      const [{ getBotMessages }, { policyLinks }] = await Promise.all([import('../lib/bot-messages'), import('../lib/plan-disclosure')]);
      const links = policyLinks((await getBotMessages(locale)).policy, locale, 'html');
      await handlePairAccept(chatId, user.id, token, locale, MessagingPlatform.TELEGRAM, links);
      await askNewTelegramPerson(chatId, user.id, locale, { created, noted });
    } else {
      // A question about one's own calendar first (private chats, ask_in_chat plans); otherwise the reminder route as before
      const { routeTypedTelegramText } = await import('./calendar-questions/answer');
      await routeTypedTelegramText(chatId, textUserId, text, update.message.message_id, update.message.chat.type, { reminderStep: routeTypedReminderText });
    }
  }

  res.status(200).json({ ok: true });
}

/**
 * Typed text that names a reminder ("remind me…", spec §3.1) goes to the native reminders'
 * typed route, for users who have them (R3, R4). Other typed text is ignored here, and so
 * is this for everyone else. It runs after the calendar question step (routeTypedTelegramText,
 * src/services/calendar-questions/answer.ts) found no question. Never throws: Telegram would
 * redeliver a failed update.
 */
async function routeTypedReminderText(chatId: number, telegramUserId: number, text: string, messageId: number): Promise<void> {
  if (text.startsWith('/')) return;
  try {
    const { hasReminderKeyword, handleTypedReminderText } = await import('./native-reminders/typed-route');
    if (!hasReminderKeyword(text)) return;
    const user = await getUserByTelegramId(telegramUserId);
    if (!user) return;
    const { getReminderSupport } = await import('./native-reminders/support');
    if (!(await getReminderSupport(user)).supported) return;

    addBreadcrumb('typed_reminder_received', { user_id: user.id, text_length: text.length }, 'user_action');
    console.log(`[Webhook] Typed reminder text from user ${user.id}, length: ${text.length}`);
    await handleTypedReminderText(user, chatId, text, messageId);
  } catch (error) {
    console.error('[Webhook] Error in typed reminder route:', error);
    captureError(error, 'typed-reminder-route');
  }
}

/**
 * The account a WhatsApp message is from: by the id it came from, then by the BSUID and the phone number in its contact (the
 * number only when the message came from a BSUID: otherwise it is the id already asked). Never makes one.
 */
async function findWhatsAppSender(fromId: string, bsuid: string | undefined, phone: string | null): Promise<UserConfig | null> {
  return await getUserByWhatsAppId(fromId)
    ?? (bsuid ? await getUserByWhatsAppBsuid(bsuid) : null)
    ?? (phone && phone !== fromId ? await getUserByWhatsAppPhone(phone) : null);
}

/**
 * Saves the WhatsApp id the account lacks, the BSUID or the phone number, when the message names it: a later message can
 * carry only that one, and the commands look the person up again by the id the message came from. Both columns are unique,
 * so an id another account has is refused (P2002): told by its kind only, and the message goes on.
 */
async function saveWhatsAppIds(user: UserConfig, bsuid: string | undefined, phone: string | null): Promise<void> {
  const notSaved = (id: string, context: string, error: unknown) => {
    const kind = errorKindForLog(error);
    console.error(`[WhatsApp] Could not save the ${id} of user ${user.id} (${kind})`);
    captureError(new Error(kind), context, { user_id: user.id }, 'warning');
  };
  if (bsuid && !user.whatsappBsuid) {
    try {
      await updateWhatsAppBsuid(user.id, bsuid);
      user.whatsappBsuid = bsuid;
    } catch (error) {
      notSaved('BSUID', 'wa-bsuid-backfill', error);
    }
  }
  if (phone && !user.whatsappPhone) {
    try {
      await updateWhatsAppPhone(user.id, phone);
      user.whatsappPhone = phone;
    } catch (error) {
      notSaved('phone number', 'wa-phone-backfill', error);
    }
  }
}

/** A person's own message on WhatsApp: it opens the 24-hour window, ends a pause of undelivered summaries and lifts an unreachable flag. */
async function heardOnWhatsApp(user: UserConfig, timestamp: unknown): Promise<void> {
  const { noteWhatsAppWindow } = await import('./messaging/whatsapp-window');
  await noteWhatsAppWindow(user.id, timestamp);
  await liftUnreachable(user);
}

/** Hearing from them proves WhatsApp reaches them again (the Telegram webhook does the same). clearUserUnreachable logs its own failures. */
async function liftUnreachable(user: UserConfig): Promise<void> {
  if (!user.unreachableSince) return;
  const { clearUserUnreachable } = await import('../lib/user-reachability');
  await clearUserUnreachable(user.id);
}

/** The messages with no words that open the 24-hour window. Meta doesn't say a reaction or an "unsupported" one (an edit too) does. */
const WORDLESS_OPENS_WINDOW = new Set(['image', 'video', 'sticker', 'document', 'location', 'contacts']);

/**
 * A message with nothing to answer: it only shows that WhatsApp reaches the person, who is looked up, never created. One
 * that may open no window records none, because a send in a window that isn't open is lost; it still ends the pause. Never
 * throws: there is nothing in it to do again, so Meta isn't asked for another delivery.
 */
async function noteWordlessMessage(message: { type?: string; timestamp?: unknown }, fromId: string, bsuid: string | undefined, phone: string | null): Promise<void> {
  // WhatsApp's own notice (the person's number changed), not their message
  if (message.type === 'system') return;
  try {
    const sender = await findWhatsAppSender(fromId, bsuid, phone);
    if (!sender) return;
    if (message.type && WORDLESS_OPENS_WINDOW.has(message.type)) {
      await heardOnWhatsApp(sender, message.timestamp);
      return;
    }
    const { metaInstant, noteWhatsAppHeardFrom } = await import('./messaging/whatsapp-undelivered');
    await noteWhatsAppHeardFrom(sender.id, metaInstant(message.timestamp, Date.now()));
    await liftUnreachable(sender);
  } catch (error) {
    console.error(`[WhatsApp] Could not note a message with no words (${errorKindForLog(error)})`);
    captureError(error, 'whatsapp-wordless-message', undefined, 'warning');
  }
}

/**
 * Handle WhatsApp webhook updates: the statuses in the payload, then its message, once (handleDeliveryOnce), as a Telegram
 * update. A message whose handling throws is a 500, and Meta delivers the whole payload again. So a status can come any
 * number of times, before a claim could tell: a delivery or a refusal noted twice changes nothing, and what else a failed
 * one does (the report, the flags) is done the first time only.
 */
export async function handleWhatsAppWebhook(
  req: WebhookRequest,
  res: WebhookResponse
): Promise<void> {
  const body = req.body;

  // Meta can put several entries, and several changes in each, in one payload. Ignore those for other phone numbers
  // (same Meta app, different bots). With our number's id set, one that names no phone_number_id isn't ours either.
  const ourPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const entries: WhatsAppEntry[] = body.entry ?? [];
  const values = entries.flatMap(entry => entry?.changes ?? []).map(change => change?.value)
    .filter(value => value && (!ourPhoneId || value.metadata?.phone_number_id === ourPhoneId));

  // Log delivery status callbacks (sent, delivered, read, failed)
  const statuses = values.flatMap(value => value.statuses ?? []) as Array<{
    id: string;
    status: string;
    recipient_id: string;
    timestamp: string;
    errors?: Array<{ code: number; title: string; message?: string }>;
  }>;
  if (statuses.length > 0) {
    // What arrived, and what Meta refused, for the summaries that pause when none arrives (Redis only, never throws)
    const { firstWhatsAppFailure, noteWhatsAppArrived, noteWhatsAppRefused } = await import('./messaging/whatsapp-undelivered');
    for (const status of statuses) {
      const errorInfo = status.errors?.[0];
      if (status.status === 'delivered' || status.status === 'read') await noteWhatsAppArrived(status.id, status.timestamp);
      if (status.status === 'failed') {
        await noteWhatsAppRefused(status.id);
        // Done again, it would flag a person who wrote since, or start the country mark's 7 days over
        if (!(await firstWhatsAppFailure(status.id))) {
          console.log(`[WhatsApp Status] failed msg=${waMessageForLog(status.id)} was delivered again: skipped`);
          continue;
        }
        // Who it was for, by their FamCal id: the recipient's number stays out of the logs and Sentry
        let failedUser: UserConfig | null = null;
        try {
          failedUser = await getUserByWhatsAppId(/^\d+$/.test(status.recipient_id) ? `+${status.recipient_id}` : status.recipient_id);
        } catch (lookupError) {
          console.error(`[WhatsApp Status] Could not read the recipient of msg=${waMessageForLog(status.id)}:`, lookupError);
          captureError(lookupError, 'whatsapp-status-recipient', { message_id: waMessageForLog(status.id) }, 'warning');
        }
        const metaError = errorInfo
          ? `code=${errorInfo.code} title="${errorInfo.title}" ${errorInfo.message || ''}`
          : '';
        console.error(`[WhatsApp Status] FAILED msg=${waMessageForLog(status.id)} user=${failedUser?.id ?? 'unknown'}`, metaError);
        // Surface every Meta delivery failure to Sentry so they're not lost in stdout.
        // 131026 (Message undeliverable) and 131047 (24h window) are the common ones — they typically
        // mean policy/state issues (closed 24h window, recipient not on WA, ToS not accepted).
        captureError(
          new Error(`WhatsApp delivery failed: ${errorInfo?.title || 'unknown'} (code ${errorInfo?.code ?? '?'})`),
          'whatsapp-status-failed',
          {
            message_id: waMessageForLog(status.id),
            user_id: failedUser?.id,
            error_code: errorInfo?.code,
            error_title: errorInfo?.title,
            error_message: errorInfo?.message,
          },
          'warning',
        );
        // A recipient Meta says can never receive is skipped from now on, like a blocked Telegram chat; one in a country
        // Meta refuses (130497) gets no scheduled WhatsApp send for 7 days.
        if (errorInfo) {
          try {
            const { isUnreachableError, isCountryBlockedError } = await import('../lib/delivery-errors');
            const failure = Object.assign(new Error(`WhatsApp delivery failed: ${errorInfo.title}`), { whatsappError: errorInfo });
            const countryBlocked = isCountryBlockedError(failure);
            if (countryBlocked || isUnreachableError(failure)) {
              if (failedUser && countryBlocked) {
                const { markCountryBlocked } = await import('./messaging/whatsapp-country-block');
                await markCountryBlocked(failedUser.id);
              } else if (failedUser) {
                const { markUnreachableAfterWhatsAppFailure } = await import('../lib/user-reachability');
                await markUnreachableAfterWhatsAppFailure(failedUser, failure);
              } else {
                console.warn(`[WhatsApp Status] No user for the failed recipient of msg=${waMessageForLog(status.id)}; nothing to flag`);
              }
            }
          } catch (statusError) {
            console.error('[WhatsApp Status] Could not flag the unreachable recipient:', statusError);
            captureError(statusError, 'whatsapp-status-unreachable', { message_id: waMessageForLog(status.id) }, 'warning');
          }
        }
      } else {
        console.log(`[WhatsApp Status] ${status.status} msg=${waMessageForLog(status.id)}`);
      }
    }
  }

  const value = values.find(v => v.messages?.length > 0);
  if (!value) {
    res.status(200).json({ ok: true });
    return;
  }

  const message = value.messages[0];
  if (!message.from) {
    res.status(200).json({ ok: true });
    return;
  }

  const { metaInstant, whatsAppIdHash } = await import('./messaging/whatsapp-undelivered');
  const name = `WhatsApp message ${waMessageForLog(message.id)}`;
  const work = () => handleWhatsAppMessage(value, message, res);
  try {
    if (!message.id) {
      await work();
      return;
    }
    const { REDIS_KEYS } = await import('../config/redis-keys');
    const { handleDeliveryOnce } = await import('./webhook-claim');
    await handleDeliveryOnce({
      key: REDIS_KEYS.waDedup(whatsAppIdHash(message.id)),
      name,
      reportAs: 'whatsapp-message-claim',
      doneSeconds: WHATSAPP_DONE_SECONDS,
    }, res, work);
  } catch (error) {
    const now = Date.now();
    if (now - metaInstant(message.timestamp, now) < WHATSAPP_GIVE_UP_MS) throw error;
    console.error(`[Webhook] ${name} still fails a day after it was sent: given up (${errorKindForLog(error)})`);
    captureError(error, 'whatsapp-message-given-up', { api_route: '/api/webhook' });
    res.status(200).json({ ok: true });
  }
}

/** One message a person sent on WhatsApp. What it throws is a 500, so Meta delivers the message again. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function handleWhatsAppMessage(value: any, message: any, res: WebhookResponse): Promise<void> {
  const rawPhone = message.from;
  const waMessageId = message.id;

  // Detect BSUID vs phone number — don't blindly add + prefix
  const isBsuid = !rawPhone.match(/^\+?\d+$/);
  const fromId = isBsuid ? rawPhone : (rawPhone.startsWith('+') ? rawPhone : `+${rawPhone}`);

  // Extract BSUID and phone from webhook metadata (ExternalUserId)
  const externalUserId = value?.contacts?.[0]?.user_id as string | undefined;  // BSUID
  const contactPhone = value?.contacts?.[0]?.wa_id as string | undefined;      // phone (may be absent)

  const candidatePhone = contactPhone
    ? (contactPhone.startsWith('+') ? contactPhone : `+${contactPhone}`)
    : (isBsuid ? null : fromId);
  /** The BSUID to save on an account that has none. */
  const bsuid = isBsuid ? fromId : externalUserId;
  // The gate after every lookup: a suspended person, or a blocked one whose message carries no phone number (the gate
  // before the lookups had nothing to check, and the blocklist holds no BSUID), told by the number on their account
  const droppedAsRefused = async (account: UserConfig): Promise<boolean> => {
    let refused: string | null = null;
    if (isUserSuspended(account)) refused = 'suspended';
    else if (!candidatePhone && account.whatsappPhone && await isIdentifierBlocked({ whatsappPhone: account.whatsappPhone })) refused = 'blocked';
    if (!refused) return false;
    console.log(`[Moderation] Dropped WhatsApp message from ${refused} user ${account.id}`);
    res.status(200).json({ ok: true });
    return true;
  };

  // A voice note goes the way of a text up to the account and the welcome; it has no words for the code that reads them
  const isVoiceNote = message.type === 'audio';

  // Support text messages, template quick reply button taps, interactive button replies, and list selections
  const text = isVoiceNote ? '' : message.text?.body || message.button?.payload || message.interactive?.button_reply?.id || message.interactive?.list_reply?.id;

  if (!text && !isVoiceNote) {
    await noteWordlessMessage(message, fromId, externalUserId, candidatePhone);
    res.status(200).json({ ok: true });
    return;
  }

  const from = fromId;

  // Extract contact name from webhook payload
  const contactName = value?.contacts?.[0]?.profile?.name;

  // Moderation gate: drop incoming WhatsApp messages from blocked phones, voice notes included.
  // (Done before an account can be made, so a blocked-and-deleted phone never re-registers.)
  if (candidatePhone && await isIdentifierBlocked({ whatsappPhone: candidatePhone })) {
    // The blocklist holds no BSUID: saved on their account, it is what tells them when a later message carries only it
    if (bsuid) {
      try {
        const blocked = await getUserByWhatsAppPhone(candidatePhone);
        if (blocked) await saveWhatsAppIds(blocked, bsuid, candidatePhone);
      } catch (error) {
        captureError(error, 'wa-blocked-bsuid', undefined, 'warning');
      }
    }
    console.log('[Moderation] Dropped a WhatsApp message from a blocked phone');
    res.status(200).json({ ok: true });
    return;
  }

  // Google connect claim: a message with gc_<pendingId> from the OAuth finish page's
  // wa.me link. Before auto-registration: the sender is only looked up, never created, and
  // the token is committed only if they are the account that started the consent.
  if (text.includes('gc_')) {
    const { findGoogleConnectId, handleGoogleConnectWhatsApp } = await import('./google-connect');
    const pendingId = findGoogleConnectId(text);
    if (pendingId) {
      const sender = await findWhatsAppSender(from, externalUserId, candidatePhone);
      if (sender) {
        await saveWhatsAppIds(sender, bsuid, candidatePhone);
        if (await droppedAsRefused(sender)) return;
        const { noteWhatsAppWindow } = await import('./messaging/whatsapp-window');
        await noteWhatsAppWindow(sender.id, message.timestamp);
      }
      await handleGoogleConnectWhatsApp(from, sender, pendingId, text);
      res.status(200).json({ ok: true });
      return;
    }
  }

  // Auto-register: get existing user or create new one (BSUID-aware)
  const { noteNewPerson, isNewPersonsMessage, newPersonWelcomed } = await import('./whatsapp-onboarding');
  let isNewUser = false;
  let user = await findWhatsAppSender(from, externalUserId, candidatePhone);
  if (user) {
    // An account this same message made, in a run that was killed before the welcome was over
    isNewUser = await isNewPersonsMessage(waMessageId);
  } else {
    await noteNewPerson(waMessageId);
    const normalizedPhone = contactPhone ? (contactPhone.startsWith('+') ? contactPhone : `+${contactPhone}`) : (isBsuid ? undefined : fromId);
    // A first message in Hebrew or Russian starts the person in that language, so the welcome is not English
    // (the language buttons still follow it). A tap on a button or list row, or a voice note, has no words to read.
    const typed: string | undefined = message.text?.body;
    const made = await getOrCreateUserByWhatsApp(from, contactName, externalUserId, normalizedPhone, typed ? guessLanguageFromText(typed) : undefined);
    user = made.user;
    isNewUser = made.created;
    // Another message made the account at the same moment and is the one welcomed: this one, delivered again, is no new person's
    if (!isNewUser) await newPersonWelcomed(waMessageId);
  }

  // Before a refused person's message is dropped: a later one of theirs can carry only the id saved here
  await saveWhatsAppIds(user, bsuid, candidatePhone);

  // Drop further activity from suspended and blocked users.
  if (await droppedAsRefused(user)) return;

  // Their message opens WhatsApp's 24-hour window: scheduled sends go directly while it is open (whatsapp-window.ts)
  if (user) await heardOnWhatsApp(user, message.timestamp);

  const lowerText = text.toLowerCase().trim();
  // A button's id is our own; a message the person typed is told by its length only
  const buttonId = message.text?.body ? null : text;
  console.log(`[WhatsApp] Processing ${isVoiceNote ? 'a voice note' : buttonId === null ? `a message of ${text.length} chars` : `button ${buttonId}`} from user ${user?.id ?? 'unknown'} (${isNewUser ? 'new' : 'existing'})`);

  // Outside the try below: what it throws is a 500, and Meta delivers the note again. A new person's goes on to the welcome
  if (isVoiceNote && !isNewUser) {
    await handleWhatsAppVoiceNote(from, user, message);
    res.status(200).json({ ok: true });
    return;
  }

  try {
    const waService = getWhatsAppService();
    const { getBotMessages } = await import('../lib/bot-messages');
    const locale = user.language || 'en';
    const t = await getBotMessages(locale);
    const wa = t.whatsapp || {};

    // New user: send welcome + start onboarding + link TG prompt. The welcome ends with the Privacy Policy and the Terms
    // (the notice that comes with the first request for data), as plain "label: url" lines: it is sent as plain text
    if (isNewUser) {
      const { policyLinks } = await import('../lib/plan-disclosure');
      const welcomeMsg = `${(wa.welcome || 'Welcome to ZeHayom, {name}! 👋').replace('{name}', user.name)}\n\n${policyLinks(t.policy, locale, 'text')}`;
      const { startOnboarding, askLanguageNextTime } = await import('./whatsapp-onboarding');
      try {
        await waService.sendMessage(from, welcomeMsg);
        await startOnboarding(from, user);
      } catch (error) {
        // This message is not handled again, and to the next one they are no longer new
        await askLanguageNextTime(from, user);
        throw error;
      }
      await newPersonWelcomed(waMessageId);

      // Prompt to link Telegram account
      const botUsername = process.env.TELEGRAM_BOT_USERNAME;
      if (botUsername) {
        try {
          await waService.sendMessage(from, wa.linkTelegramPrompt || 'Already on Telegram? Link your account in one tap:', {
            whatsappUrlButton: {
              text: wa.linkTelegramButton || 'Link Telegram',
              url: `https://t.me/${botUsername}?start=connect`
            }
          });
        } catch (error) {
          captureError(error, 'wa-link-telegram-prompt', { user_id: user.id }, 'warning');
        }
      }

      res.status(200).json({ ok: true });
      return;
    }

    // "Address me as" (address-choice.ts): the two buttons that end onboarding, read whenever they are tapped, so
    // before the onboarding: its state can outlive the question (a delete that failed), and it takes any text for a language
    {
      const { genderOfWhatsAppButton, answerAddressWhatsApp } = await import('./address-choice');
      const chosen = genderOfWhatsAppButton(text);
      if (chosen) {
        await answerAddressWhatsApp(from, user.id, chosen, locale);
        res.status(200).json({ ok: true });
        return;
      }
    }

    // Check if user is in onboarding flow
    const { isInOnboarding, handleOnboardingMessage } = await import('./whatsapp-onboarding');
    if (await isInOnboarding(from)) {
      const handled = await handleOnboardingMessage(from, text);
      if (handled) {
        res.status(200).json({ ok: true });
        return;
      }
    }

    // Free-text "accept <token>" — pair-invite acceptance via plain message
    {
      const { parseAcceptCommand, handlePairAccept } = await import('./telegram/pair-handler');
      const acceptToken = parseAcceptCommand(text);
      if (acceptToken) {
        await handlePairAccept(from, user.id, acceptToken, locale, MessagingPlatform.WHATSAPP);
        res.status(200).json({ ok: true });
        return;
      }
    }

    // Handle link code: "link ABC123"
    if (lowerText.startsWith('link ')) {
      const code = text.replace(/^link\s+/i, '').trim().toUpperCase();
      if (code.length >= 4) {
        const { redeemLinkCode } = await import('./account-linking');
        const result = await redeemLinkCode(code, from);

        if (result.success) {
          // The WhatsApp account's Google connection stayed behind (see redeemLinkCode)
          const reconnectGoogle: Record<string, string> = {
            en: 'Only your Google Calendar connection didn\'t carry over. You can reconnect it from your dashboard.',
            he: 'רק החיבור ליומן Google לא עבר. אפשר לחבר אותו מחדש מלוח הבקרה.',
            ru: 'Не перенеслось только подключение к Google Календарю. Подключить его заново можно в панели.',
          };
          const linked = wa.linkSuccess || 'Accounts linked!';
          await waService.sendMessage(from, result.reconnectGoogle
            ? `${linked}\n\n${reconnectGoogle[locale] ?? reconnectGoogle.en}`
            : linked);
          if (result.user?.telegramId) {
            await notifyTelegramAboutWhatsApp(result.user.telegramId, 'accounts linked');
          }
        } else {
          const errorMessages: Record<string, string> = {
            invalid_or_expired: wa.linkInvalidCode || 'Invalid or expired link code.',
            already_linked: wa.linkAlreadyLinked || 'Already linked.',
            telegram_user_not_found: wa.linkTgNotFound || 'Telegram user not found.',
            phone_in_use: wa.linkPhoneInUse || 'Phone already linked.',
          };
          await waService.sendMessage(from, errorMessages[result.error || 'unknown'] || wa.linkError || 'Something went wrong.');
        }
        res.status(200).json({ ok: true });
        return;
      }
    }

    // Handle settings/setup command — send magic link
    if (lowerText === 'settings' || lowerText === 'setup') {
      const { sendWhatsAppSettingsLink } = await import('./whatsapp-settings-link');
      await sendWhatsAppSettingsLink(from, user);
      res.status(200).json({ ok: true });
      return;
    }

    // Route to command handlers
    const commandUserId = from;
    const tgId = user.telegramId;

    // Helper: run command async (fire-and-forget) to avoid webhook timeout. A linked Telegram chat is told which
    // command ran, unless `notifyTelegram` is false (a typed question is no command: final review I2).
    const runAsync = (fn: () => Promise<void>, cmdName: string, { notifyTelegram = true }: { notifyTelegram?: boolean } = {}) => {
      // Return 200 immediately, process command in background
      res.status(200).json({ ok: true });

      // WA: fire typing indicator with repeating interval + stash message ID for voice
      let clearWaTyping: (() => void) | undefined;
      if (waMessageId) {
        waService.sendTypingIndicator(from, waMessageId).catch(() => {});
        const typingInterval = setInterval(() => {
          waService.sendTypingIndicator(from, waMessageId).catch(() => {});
        }, 4000);
        clearWaTyping = () => clearInterval(typingInterval);

        Promise.all([import('../utils/redis'), import('../config/redis-keys')]).then(([{ redis }, { REDIS_KEYS: RK }]) =>
          redis.set(RK.waLastMsg(from), waMessageId, { ex: 60 })
        ).catch(() => {});
      }

      fn()
        .then(() => { if (tgId && notifyTelegram) notifyTelegramAboutWhatsApp(tgId, cmdName).catch(e => captureError(e, 'wa-tg-notify', {}, 'warning')); })
        .catch(err => whatsAppCommandFailed(from, user, cmdName, err))
        .finally(() => { if (clearWaTyping) clearWaTyping(); });
    };

    if (lowerText === 'start' || lowerText === 'help' || lowerText === 'menu') {
      await waService.sendMessage(from, wa.menuPrompt || 'What would you like?', {
        whatsappList: {
          buttonText: wa.menuButton || 'View Options',
          sections: [{
            title: wa.menuSummaries || 'Summaries',
            rows: [
              { id: 'summary', title: wa.menuToday || '📅 Today', description: wa.menuTodayDesc || "Today's calendar" },
              { id: 'summary tmrw', title: wa.menuTomorrow || '📅 Tomorrow', description: wa.menuTomorrowDesc || "Tomorrow's calendar" },
              { id: 'lookahead', title: wa.menuThisWeek || '📅 This Week', description: wa.menuThisWeekDesc || 'Week ahead' },
              { id: 'nextweek', title: wa.menuNextWeek || '📅 Next Week', description: wa.menuNextWeekDesc || 'Next week' },
              { id: 'weather', title: wa.menuWeather || '🌤 Weather', description: wa.menuWeatherDesc || 'Weather forecast' },
            ],
          }, {
            title: wa.menuSettings || 'Settings',
            rows: [
              { id: 'settings', title: wa.menuSettingsItem || '⚙️ Settings', description: wa.menuSettingsDesc || 'Open settings' },
            ],
          }],
        },
      });
      if (tgId) await notifyTelegramAboutWhatsApp(tgId, 'start');
    } else if (lowerText.startsWith('summary')) {
      const args = lowerText.replace('summary', '').trim();
      runAsync(() => handleSummaryCommand(from, commandUserId, MessagingPlatform.WHATSAPP, args || undefined), 'summary');
      return;
    } else if (lowerText.startsWith('weather')) {
      const args = lowerText.replace('weather', '').trim();
      runAsync(() => handleWeatherCommand(from, commandUserId, MessagingPlatform.WHATSAPP, args || undefined), 'weather');
      return;
    } else if (lowerText === 'lookahead' || lowerText === 'week') {
      const { handleLookaheadCommand } = await import('./telegram');
      runAsync(() => handleLookaheadCommand(from, commandUserId, MessagingPlatform.WHATSAPP), 'lookahead');
      return;
    } else if (lowerText === 'nextweek') {
      const { handleNextWeekCommand } = await import('./telegram');
      runAsync(() => handleNextWeekCommand(from, commandUserId, MessagingPlatform.WHATSAPP), 'nextweek');
      return;
    } else if (lowerText.startsWith('feedback ')) {
      const feedbackText = text.replace(/^feedback\s+/i, '').trim();
      runAsync(() => handleFeedbackCommand(from, commandUserId, feedbackText, { platform: MessagingPlatform.WHATSAPP }), 'feedback');
      return;
    } else if (lowerText.startsWith('event_create:') || lowerText.startsWith('event_cancel:') || lowerText.startsWith('event_pick:') ||
               lowerText.startsWith('edit_confirm:') || lowerText.startsWith('edit_cancel:') ||
               lowerText.startsWith('delete_confirm:') || lowerText.startsWith('delete_cancel:')) {
      // Voice event callbacks from WhatsApp reply buttons
      await handleWhatsAppVoiceCallback(from, user, text);
    } else if (!isNewUser && !lowerText.startsWith('link ')) {
      // Unknown command — show menu
      const sendMenu = () => waService.sendMessage(from, wa.menuPrompt || 'What would you like?', {
        whatsappList: {
          buttonText: wa.menuButton || 'View Options',
          sections: [{
            title: wa.menuSummaries || 'Summaries',
            rows: [
              { id: 'summary', title: wa.menuToday || '📅 Today', description: wa.menuTodayDesc || "Today's calendar" },
              { id: 'summary tmrw', title: wa.menuTomorrow || '📅 Tomorrow', description: wa.menuTomorrowDesc || "Tomorrow's calendar" },
              { id: 'lookahead', title: wa.menuThisWeek || '📅 This Week', description: wa.menuThisWeekDesc || 'Week ahead' },
              { id: 'nextweek', title: wa.menuNextWeek || '📅 Next Week', description: wa.menuNextWeekDesc || 'Next week' },
              { id: 'weather', title: wa.menuWeather || '🌤 Weather', description: wa.menuWeatherDesc || 'Weather forecast' },
            ],
          }, {
            title: wa.menuSettings || 'Settings',
            rows: [
              { id: 'settings', title: wa.menuSettingsItem || '⚙️ Settings', description: wa.menuSettingsDesc || 'Open settings' },
            ],
          }],
        },
      });
      if (buttonId === null) {
        // Typed text: a question about one's own calendar first (spec 2026-12-17 §6.2); otherwise the menu as before
        runAsync(async () => {
          const { answerCalendarQuestion } = await import('./calendar-questions/answer');
          const outcome = await answerCalendarQuestion({ user, text, platform: MessagingPlatform.WHATSAPP, chatId: from, source: 'typed' });
          if (outcome !== 'answered') await sendMenu();
        }, 'question', { notifyTelegram: false });
        return;
      }
      await sendMenu();
    }
  } catch (error) {
    await whatsAppCommandFailed(from, user, 'message', error);
  }

  res.status(200).json({ ok: true });
}

/** The voice note of a person who has an account, read under a lock on its file. One with no file has nothing to read. */
async function handleWhatsAppVoiceNote(phone: string, user: UserConfig, message: { audio?: { id?: string }; timestamp?: unknown }): Promise<void> {
  const mediaId = message.audio?.id;
  if (!mediaId) return;
  // Duplicate-prevention lock keyed by mediaId. Meta retries delivery on
  // non-2xx or slow responses; without this lock, a retry would re-run
  // the all-HIGH bulk auto-create loop and produce N duplicate events.
  const { acquireVoiceLock, keepVoiceLock, releaseVoiceLock } = await import('../utils/redis-lock');
  if (!(await acquireVoiceLock(mediaId))) {
    console.log(`[WhatsApp Voice] Media ${mediaId} already being processed — skipping duplicate`);
    return;
  }
  const stopRenewing = keepVoiceLock(mediaId);
  try {
    const { metaInstant } = await import('./messaging/whatsapp-undelivered');
    await handleWhatsAppVoice(phone, user, mediaId, new Date(metaInstant(message.timestamp, Date.now())));
  } finally {
    stopRenewing();
    await releaseVoiceLock(mediaId);
  }
}

/**
 * What a WhatsApp message asked for failed once its account was read: it is reported, and the person gets one line. Never
 * throws, so Meta is answered 200: part of the reply may have gone out, and another delivery would send it again.
 */
async function whatsAppCommandFailed(to: string, user: UserConfig, command: string, error: unknown): Promise<void> {
  captureError(error, 'whatsapp-command', { user_id: user.id, command });
  try {
    const { getBotMessages } = await import('../lib/bot-messages');
    const t = await getBotMessages(user.language || 'en');
    await getWhatsAppService().sendMessage(to, t.whatsapp.genericError);
  } catch (sendError) {
    captureError(sendError, 'wa-command-error-send', { user_id: user.id }, 'warning');
  }
}

/** WhatsApp's limits on a list row: its title and its description, in characters. */
const WHATSAPP_ROW_TITLE_MAX = 24;
const WHATSAPP_ROW_DESCRIPTION_MAX = 72;

/** Text cut to fit WhatsApp's limit, ending in "…" where it was cut. */
function clipForWhatsApp(text: string, max: number): string {
  const characters = [...text];
  return characters.length <= max ? text : `${characters.slice(0, max - 1).join('')}…`;
}

/**
 * Handle WhatsApp voice message for event creation. Meta can deliver a note hours after it was sent (a failure, a deploy),
 * so its "tomorrow" is counted from `sentAt`; whether a reminder's time has passed is still asked of the clock, so one
 * that came too late gets its card.
 */
async function handleWhatsAppVoice(phone: string, user: UserConfig, mediaId: string, sentAt: Date): Promise<void> {
  const waService = getWhatsAppService();
  const { getBotMessages } = await import('../lib/bot-messages');
  const t = await getBotMessages(user.language || 'en');
  const wa = t.whatsapp || {};
  // A question asked alongside actions, answered after them (calendar questions spec §6.4)
  let askAfter: string | null = null;

  try {

    // Check voice input enabled
    if (!user.voiceInputEnabled) {
      const { generateMagicLink } = await import('./magic-link');
      const link = await generateMagicLink(user.id, user.language || 'en');
      await waService.sendMessage(phone, t.voice?.featureDisabled || 'Voice input is disabled. Enable it in settings.', {
        format: MessageFormat.HTML,
        whatsappUrlButton: { text: t.voice?.enableInSettings || 'Open Settings', url: link },
      });
      return;
    }

    // Check feature access
    const { checkFeatureAccess } = await import('./subscription-service');
    const voiceEventAccess = await checkFeatureAccess(user.id, 'voice_events');
    if (!voiceEventAccess.allowed) {
      await waService.sendMessage(phone, t.subscription.voiceEventsRequired, { format: MessageFormat.HTML });
      return;
    }

    const { hasUsableCalendar, getCalendarAssignmentsForUser } = await import('./calendar-provider');
    if (!(await hasUsableCalendar(user))) {
      await waService.sendMessage(phone, t.voice?.noCalendar || 'Please connect your Google Calendar first.');
      return;
    }
    const userCalendars = await getCalendarAssignmentsForUser(user);

    // Send processing message
    await waService.sendMessage(phone, t.voice?.processing || 'Processing your voice message...');

    // Download audio from WhatsApp
    const adapter = waService as WhatsAppAdapter;
    const audioBuffer = await adapter.downloadMedia(mediaId);

    console.log(`[WhatsApp Voice] Downloaded ${audioBuffer.length} bytes from media ${mediaId}`);

    // Process with Gemini (same pipeline as Telegram)
    const { resolveUserTimezone } = await import('../lib/timezone');
    const timezone = await resolveUserTimezone(user);
    const { processVoiceWithGemini, notAddressedTelemetry } = await import('./voice/gemini-voice');
    const { getRecentEvents, formatRecentEventsBlock } = await import('./voice/recent-events-store');
    const recentEvents = await getRecentEvents(user.id);
    const recentBlock = formatRecentEventsBlock(recentEvents, timezone);
    // Native reminders (spec R3): only users linked to Telegram, where the ping goes
    const { getReminderSupport } = await import('./native-reminders/support');
    const { reminderPromptContext, resolveReminderIntents, reminderCreateFields, refreshReminderNotice, primaryIntent, zmanAnalytics, isByZman } =
      await import('./native-reminders/resolve');
    const support = await getReminderSupport(user);
    const extraction = await processVoiceWithGemini(
      audioBuffer,
      user.language || 'en',
      userCalendars,
      timezone,
      recentBlock,
      undefined,
      support.supported ? await reminderPromptContext(user) : undefined,
      undefined,
      sentAt
    );
    const { transcription, question } = extraction;
    let { intentResult, intentResults } = extraction;
    const { answerVoiceQuestion, isQuestionOnly } = await import('./calendar-questions/answer');
    if (question && isQuestionOnly(intentResult, intentResults)) {
      // A note that only asks: its answer; today's reply when the question reader finds no question in it
      if (await answerVoiceQuestion(question, { user, platform: MessagingPlatform.WHATSAPP, chatId: phone })) return;
    } else if (question) {
      askAfter = question;
    }
    // How often the addressed check holds back what may be a real command
    const unaddressed = notAddressedTelemetry(intentResults ?? [intentResult]);
    if (unaddressed) {
      const { trackActivityAsync } = await import('./analytics-service');
      trackActivityAsync(user.id, 'voice_not_addressed', { ...unaddressed, platform: 'whatsapp' });
    }
    let reminderFailures: ReminderFailure[] = [];
    if (support.supported) {
      const resolved = await resolveReminderIntents(user, intentResults ?? [intentResult], timezone);
      intentResults = resolved.intents;
      // Skip only an item resolution failed (not an edit or delete): the failures are asked about after its card
      intentResult = primaryIntent(resolved) ?? intentResult;
      reminderFailures = resolved.failures;
    }
    // `answered`: the note already has an answer or its event. Without one the first question is all the person gets, so
    // its failure is the note's; after one, a question that fails is only itself.
    const askAboutReminders = async (answered: boolean) => {
      for (const failure of reminderFailures) {
        try {
          const { anchorQuestion } = await import('./voice/confirmations');
          await waService.sendMessage(phone, await anchorQuestion(failure, user.language || 'en', false));
          answered = true;
        } catch (error) {
          if (!answered) throw error;
          captureError(error, 'wa-reminder-question', { user_id: user.id }, 'warning');
        }
      }
    };

    console.log(`[WhatsApp Voice] Intent: ${intentResult.intent}, confidence: ${intentResult.confidence}`);

    // Multi-event flow on WhatsApp: only auto-create when EVERY entry is
    // HIGH confidence and non-recurring. Mixed-confidence (any LOW or
    // MEDIUM) or any recurring event in the batch routes to a "use TG"
    // hint — bulk medium-card UX would be too noisy on WhatsApp's button
    // surface, and recurring events need scope decisions per event.
    const validBulkWa = (intentResults || []).filter((r) => r.intent === 'create' && r.event && !r.error);
    if (validBulkWa.length > 1) {
      // A reminder with a notice (partner not on Telegram, time passed, no time set) needs its card first,
      // and so does speech that seemed not meant for the device (TV, radio), and a reminder by zman (its card
      // says its time, and asks the opinion when none was said)
      const allHigh = validBulkWa.every(
        (r) => r.confidence === 'high' && !r.event!.recurrence && !r.event!.reminderNotice && !r.notAddressed && !isByZman(r.event!)
      );
      if (!allHigh) {
        await waService.sendMessage(
          phone,
          wa.bulkUseTelegram ||
            `📋 I heard ${validBulkWa.length} events at once. For mixed-confidence batches please dictate them on Telegram, or one at a time here.`
        );
        return;
      }

      // All-HIGH bulk auto-create. Iterate sequentially through the provider
      // so partial failures are reported clearly rather than aborting silently.
      const { createCalendarFor, providerForCalendar } = await import('./calendar-provider');
      const { recurrenceFields, repeatInput } = await import('./recurrence-fields');
      const { pushRecentEvent } = await import('./voice/recent-events-store');
      const { incrementUsage } = await import('./subscription-service');
      const { trackActivityAsync } = await import('./analytics-service');

      let successCount = 0;
      const failures: string[] = [];
      const successTitles: string[] = [];

      // One note to the partner for every event of the batch put on their calendar (partner calendar notes spec)
      const { withPartnerNoteBatch } = await import('./partner-notes/batch');
      await withPartnerNoteBatch(async () => {
        for (let i = 0; i < validBulkWa.length; i++) {
          const ev = validBulkWa[i].event!;
          let calId: string;
          let provider: ReturnType<typeof providerForCalendar>;
          let result: Awaited<ReturnType<typeof provider.createEvent>>;
          try {
            // Each to its own calendar's provider; an unplaced one to the default (spec §3)
            calId = await createCalendarFor(user, ev);
            provider = providerForCalendar(calId);
            result = await provider.createEvent(user, calId, {
              title: ev.title,
              startTime: ev.startTime,
              endTime: ev.endTime,
              location: ev.location,
              description: ev.description,
              allDay: ev.allDay,
              ...repeatInput(await recurrenceFields(user, provider.name, ev)),
              ...reminderCreateFields(ev),
            });
          } catch (error) {
            // Only this event's failure: the others are made, or were
            captureError(error, 'wa-bulk-item', { user_id: user.id }, 'warning');
            failures.push(`#${i + 1}: ${ev.title} — ${writeFailureReason({}, t, 'create', { userId: user.id })}`);
            continue;
          }
          if (result.success && result.eventId) {
            successCount++;
            successTitles.push(ev.title);
            if (ev.kind === 'reminder') {
              trackActivityAsync(user.id, 'native_reminder_created', { platform: 'whatsapp', auto: true, bulk: true, ...zmanAnalytics(ev) });
            }
            await pushRecentEvent(user.id, {
              provider: provider.name,
              calendarId: calId,
              eventId: result.eventId,
              title: ev.title,
              startsAt: ev.startTime.toISOString(),
              endsAt: ev.endTime.toISOString(),
              action: 'create',
            });
            incrementUsage(user.id, 'voiceEvents').catch((e) =>
              captureError(e, 'usage-increment', { user_id: user.id }, 'warning')
            );
          } else {
            failures.push(`#${i + 1}: ${ev.title} — ${writeFailureReason(result, t, 'create', { userId: user.id, calendarId: calId })}`);
          }
        }
      });

      // A row is a creation in the admin's usage, whatever its count
      if (successCount > 0) {
        trackActivityAsync(user.id, 'voice_event_created', {
          platform: 'whatsapp',
          auto: true,
          bulk: true,
          count: successCount,
        });
      }

      let summary: string;
      if (failures.length === 0) {
        summary = (wa.bulkAllCreated || `✅ Created ${successCount} events:\n{titles}`)
          .replace('{count}', String(successCount))
          .replace('{titles}', successTitles.map((t) => `• ${t}`).join('\n'));
      } else if (successCount === 0) {
        summary = wa.bulkAllFailed || `❌ Could not create the events. Please re-dictate.`;
      } else {
        summary = (wa.bulkPartial || `⚠️ Created {ok} of {total}.\nFailures:\n{errors}`)
          .replace('{ok}', String(successCount))
          .replace('{total}', String(validBulkWa.length))
          .replace('{errors}', failures.map((e) => `• ${e}`).join('\n'));
      }
      try {
        await waService.sendMessage(phone, summary);
      } catch (error) {
        // With nothing made, the note itself failed
        if (successCount === 0) throw error;
        captureError(error, 'wa-bulk-summary', { user_id: user.id }, 'warning');
      }
      await askAboutReminders(true);
      return;
    }

    if (intentResult.intent === 'create' && intentResult.event) {
      // WhatsApp voice flow:
      //   HIGH confidence + non-recurring → auto-create (no confirmation)
      //   LOW confidence  → plain reject (try-again prompt, no TG redirect —
      //                     a single misheard event isn't worth a context switch)
      //   MEDIUM         → confirmation card (existing behavior)
      // Recurring events always go through the card so the user can choose
      // scope before commit.
      if (intentResult.confidence === 'low') {
        await waService.sendMessage(
          phone,
          wa.voiceLowConf || `🤔 I'm not confident I understood. Could you try again?`
        );
        await askAboutReminders(true);
        return;
      }

      const reminder = intentResult.event.kind === 'reminder';
      if (
        intentResult.confidence === 'high' &&
        !intentResult.event.recurrence &&
        !intentResult.event.reminderNotice &&
        // A reminder by zman waits for its card: it shows the time, and asks the opinion when none was said
        !isByZman(intentResult.event) &&
        // Speech that seemed not meant for the device (TV, radio) waits for a tap
        !intentResult.notAddressed
      ) {
        // Auto-create directly. No confirmation, no Undo button (WhatsApp
        // template/button surface is constrained — see TG flow for full Undo).
        const { createCalendarFor, providerForCalendar } = await import('./calendar-provider');
        const { recurrenceFields, repeatInput } = await import('./recurrence-fields');
        const calId = await createCalendarFor(user, intentResult.event);
        const provider = providerForCalendar(calId);
        const result = await provider.createEvent(user, calId, {
          title: intentResult.event.title,
          startTime: intentResult.event.startTime,
          endTime: intentResult.event.endTime,
          location: intentResult.event.location,
          description: intentResult.event.description,
          allDay: intentResult.event.allDay,
          ...repeatInput(await recurrenceFields(user, provider.name, intentResult.event)),
          ...reminderCreateFields(intentResult.event),
        });
        if (result.success) {
          if (result.eventId) {
            const { pushRecentEvent } = await import('./voice/recent-events-store');
            await pushRecentEvent(user.id, {
              provider: provider.name,
              calendarId: calId,
              eventId: result.eventId,
              title: intentResult.event.title,
              startsAt: intentResult.event.startTime.toISOString(),
              endsAt: intentResult.event.endTime.toISOString(),
              action: 'create',
            });
          }
          const { incrementUsage } = await import('./subscription-service');
          const { trackActivityAsync } = await import('./analytics-service');
          trackActivityAsync(user.id, 'voice_event_created', { platform: 'whatsapp', auto: true });
          if (reminder) trackActivityAsync(user.id, 'native_reminder_created', { platform: 'whatsapp', auto: true, ...zmanAnalytics(intentResult.event) });
          incrementUsage(user.id, 'voiceEvents').catch((e) =>
            captureError(e, 'usage-increment', { user_id: user.id }, 'warning')
          );
          // The event exists: from here on a failure is not the note's
          let createdLine = t.voice?.created || '✅ Event created!';
          if (reminder) {
            try {
              const { reminderCreatedLine } = await import('./voice/confirmations');
              createdLine = await reminderCreatedLine(intentResult.event, user.language || 'en', timezone, false, user);
            } catch (error) {
              captureError(error, 'wa-created-line', { user_id: user.id, step: 'words' }, 'warning');
            }
          }
          try {
            // The created line is HTML (<b>): the adapter turns it into WhatsApp's bold; the *title* is WhatsApp's own
            await waService.sendMessage(phone, `${createdLine}\n\n*${intentResult.event.title}*`, { format: MessageFormat.HTML });
          } catch (error) {
            captureError(error, 'wa-created-line', { user_id: user.id, step: 'send' }, 'warning');
          }
        } else {
          await waService.sendMessage(phone, writeFailureText(result, t, 'create', { userId: user.id, calendarId: calId }), { format: MessageFormat.HTML });
        }
        await askAboutReminders(true);
        return;
      }

      // MEDIUM confidence — fall through to the existing confirmation card.
      const { setPendingEvent, formatEventDateTime, formatReminderCard, hebrewCardParts } = await import('./voice/confirmations');

      const pendingId = `wa:${phone}:${Date.now()}`;
      const pendingEvent = reminder ? await refreshReminderNotice(intentResult.event, timezone, new Date(), user) : intentResult.event;
      // The shared setter, as on Telegram: the user's Google token is stored sealed
      await setPendingEvent(pendingId, { event: pendingEvent, user, transcription });
      let card: string;
      if (reminder) {
        card = await formatReminderCard(pendingEvent, user.language || 'en', timezone, 'whatsapp', user);
      } else {
        const hebrew = await hebrewCardParts(intentResult.event, user, user.language || 'en', timezone);
        const dateTimeStr = formatEventDateTime(intentResult.event, user.language || 'en', t.voice?.allDay || 'All day', timezone)
          + (hebrew.line ? `\n${hebrew.line}` : '');
        const locationStr = intentResult.event.location ? `\n📍 ${intentResult.event.location}` : '';
        const noticeStr = hebrew.notices.map(notice => `\n\n_${notice}_`).join('');
        card = `*${wa.createEvent || 'Create event?'}*\n\n*${intentResult.event.title}*\n${dateTimeStr}${locationStr}${noticeStr}`;
      }
      // A partner who can't be pinged: confirming keeps the reminder as the creator's
      const createTitle = pendingEvent.reminderNotice === 'partner_not_on_telegram'
        ? t.nativeReminders.card.keepAsMine
        : wa.createButton || '✅ Create';

      // A reminder by zman whose opinion was unsaid: one reply button per opinion (named alone, WhatsApp's 20
      // characters; the card body has each one's time) in place of Create. WhatsApp has at most 3 reply buttons, so with
      // 3 or more opinions the same card goes as a list: a row per opinion (its name, and its time as the description),
      // then Cancel. A tap on a row arrives as its id, like a button's.
      const { reminderZman } = await import('./native-reminders/zman-view');
      const choiceView = reminder && pendingEvent.allDay && pendingEvent.zmanChoices?.length
        ? await reminderZman(pendingEvent, user, user.language || 'en', timezone)
        : null;
      const cancel = { id: `event_cancel:${pendingId}`, title: wa.cancelButton || '❌ Cancel' };
      const cardText = `${card}\n\n_"${transcription}"_`;

      if (choiceView?.choices && choiceView.choices.length > 2) {
        const { zmanChoiceWhens } = await import('./voice/confirmations');
        const whens = await zmanChoiceWhens(pendingEvent, choiceView, user.language || 'en', timezone);
        await waService.sendMessage(phone, cardText, {
          whatsappList: {
            buttonText: wa.zmanChoose,
            sections: [{
              title: t.nativeReminders.zman.whichOpinion,
              rows: [
                ...choiceView.choices.map((c, i) => ({
                  id: `event_pick:${c.index}:${pendingId}`,
                  title: clipForWhatsApp(c.name, WHATSAPP_ROW_TITLE_MAX),
                  ...(whens[i] ? { description: clipForWhatsApp(whens[i], WHATSAPP_ROW_DESCRIPTION_MAX) } : {}),
                })),
                { id: cancel.id, title: clipForWhatsApp(cancel.title, WHATSAPP_ROW_TITLE_MAX) },
              ],
            }],
          },
        });
      } else {
        const buttons = choiceView?.choices
          ? [...choiceView.choices.map((c) => ({ id: `event_pick:${c.index}:${pendingId}`, title: c.name })), cancel]
          : [{ id: `event_create:${pendingId}`, title: createTitle }, cancel];
        await waService.sendMessage(phone, cardText, { whatsappButtons: buttons });
      }
      await askAboutReminders(true);
    } else if (reminderFailures.length > 0) {
      // A reminder anchored to an event that couldn't be found asks for a time instead
      await askAboutReminders(false);
    } else if (intentResult.error === NO_SPEECH) {
      // Silence or noise - there is no transcript to quote back.
      await waService.sendMessage(phone, t.voice?.noSpeech || "🎤 I didn't hear anything in that voice message. Please try again.");
    } else {
      // A reminder by zman the parser refused (a clock time with it, an anchor, an event): one line saying what to change
      const { zmanParseQuestion } = await import('./voice/confirmations');
      const zmanQuestion = await zmanParseQuestion(intentResults ?? [intentResult], user.language || 'en');
      if (zmanQuestion) {
        await waService.sendMessage(phone, zmanQuestion);
      } else {
        const safeTranscription = transcription || '';
        await waService.sendMessage(phone,
          `${t.voice?.notUnderstood || "I couldn't understand that."}\n\n_${t.voice.iHeard} "${safeTranscription}"_\n\n${t.voice?.tryExamples || 'Try something like:'}\n• "${t.voice?.example1 || 'Meeting tomorrow at 3pm'}"\n• "${t.voice?.example2 || 'Dentist on Thursday at 10'}"`,
        );
      }
    }

    const { trackActivityAsync } = await import('./analytics-service');
    trackActivityAsync(user.id, 'voice_event_started', { language: user.language, platform: 'whatsapp' });
  } catch (error) {
    console.error('[WhatsApp Voice] Error:', error);
    await waService.sendMessage(phone, wa.voiceError || 'Sorry, could not process your voice message.').catch(e => captureError(e, 'wa-voice-error-send', { user_id: user.id }, 'warning'));
  } finally {
    // The note's actions went their way above, whatever their end; its question is answered after them (never throws)
    if (askAfter) {
      const { answerVoiceQuestion } = await import('./calendar-questions/answer');
      await answerVoiceQuestion(askAfter, { user, platform: MessagingPlatform.WHATSAPP, chatId: phone });
    }
  }
}

/**
 * Handle voice event callbacks from WhatsApp reply buttons, answered in the language of `user`, who tapped
 */
async function handleWhatsAppVoiceCallback(phone: string, user: UserConfig, callbackData: string, claimed?: import('./voice/confirmations').PendingEventData): Promise<void> {
  const waService = getWhatsAppService();
  const { getBotMessages } = await import('../lib/bot-messages');
  const t = await getBotMessages(user.language || 'en');
  const wa = t.whatsapp || {};

  try {
    const [action, ...pendingIdParts] = callbackData.split(':');
    // event_pick:<index>:<pendingId>, a tap on one of a reminder's opinion buttons; the rest: <action>:<pendingId>
    const pickedIndex = action === 'event_pick' ? Number(pendingIdParts.shift()) : null;
    const pendingId = pendingIdParts.join(':');

    if (action === 'event_pick') {
      // The opinion chosen becomes the reminder's rule; creating it is then the Create tap's own path
      const { chooseZmanOpinion } = await import('./voice/confirmations');
      const chosen = pickedIndex !== null && Number.isInteger(pickedIndex) ? await chooseZmanOpinion(pendingId, pickedIndex) : null;
      if (!chosen) {
        console.error(`[zman-voice] a WhatsApp opinion button with data ${JSON.stringify(callbackData)} is malformed`);
        await waService.sendMessage(phone, wa.genericError || 'Something went wrong. Please try again.');
        return;
      }
      if (!chosen.ok && chosen.reason !== 'expired') {
        // No such choice, or a failure before the create: the card stays for another tap
        await waService.sendMessage(phone, wa.genericError || 'Something went wrong. Please try again.');
        return;
      }
      // The tap has claimed the reminder; creating it is then the Create tap's own path. An expired one (or one another tap
      // took) is answered by the create below as expired
      await handleWhatsAppVoiceCallback(phone, user, `event_create:${pendingId}`, chosen.ok ? chosen.pending : undefined);
      return;
    }

    if (action === 'event_create') {
      // The tap claims the pending reminder (a second tap at the same moment finds it gone); an opinion tap already did
      const { takePendingEvent } = await import('./voice/confirmations');
      const pending = claimed ?? await takePendingEvent(pendingId);

      if (!pending) {
        await waService.sendMessage(phone, wa.eventExpired || 'This confirmation has expired.');
        return;
      }

      const { recurrenceFields, repeatInput } = await import('./recurrence-fields');
      const { createCalendarFor, providerForCalendar } = await import('./calendar-provider');
      const { reminderCreateFields, zmanAnalytics } = await import('./native-reminders/resolve');
      const calId = await createCalendarFor(pending.user, pending.event);
      const provider = providerForCalendar(calId);
      const result = await provider.createEvent(
        pending.user,
        calId,
        {
          title: pending.event.title,
          startTime: new Date(pending.event.startTime),
          endTime: new Date(pending.event.endTime),
          location: pending.event.location,
          allDay: pending.event.allDay,
          ...repeatInput(await recurrenceFields(pending.user, provider.name, pending.event)),
          ...reminderCreateFields(pending.event),
        }
      );

      if (result.success) {
        const reminder = pending.event.kind === 'reminder';
        const { incrementUsage } = await import('./subscription-service');
        const { trackActivityAsync } = await import('./analytics-service');
        trackActivityAsync(pending.user.id, 'voice_event_created', { platform: 'whatsapp' });
        if (reminder) trackActivityAsync(pending.user.id, 'native_reminder_created', { platform: 'whatsapp', ...zmanAnalytics(pending.event) });
        incrementUsage(pending.user.id, 'voiceEvents').catch(e => captureError(e, 'usage-increment', { user_id: pending.user.id }, 'warning'));

        // Recent-events: feed the sliding window so follow-ups resolve via context (PR 9).
        if (result.eventId) {
          const { pushRecentEvent } = await import('./voice/recent-events-store');
          await pushRecentEvent(pending.user.id, {
            provider: provider.name,
            calendarId: calId,
            eventId: result.eventId,
            title: pending.event.title,
            startsAt: new Date(pending.event.startTime).toISOString(),
            endsAt: new Date(pending.event.endTime).toISOString(),
            action: 'create',
          });
        }

        // The event exists: from here on a failure is not the tap's
        let createdLine = t.voice?.created || '✅ Event created!';
        let pausedLine = '';
        if (reminder) {
          try {
            const { reminderCreatedLine, reminderPausedNote } = await import('./voice/confirmations');
            const { resolveUserTimezone } = await import('../lib/timezone');
            const timezone = await resolveUserTimezone(pending.user);
            createdLine = await reminderCreatedLine(pending.event, pending.user.language || 'en', timezone, false, pending.user);
            const pausedNote = await reminderPausedNote(pending.event, pending.user.language || 'en');
            if (pausedNote) pausedLine = `\n\n_${pausedNote}_`;
          } catch (error) {
            captureError(error, 'wa-created-line', { user_id: pending.user.id, step: 'words' }, 'warning');
          }
        }
        try {
          await waService.sendMessage(phone, `${createdLine}\n\n*${pending.event.title}*${pausedLine}`, { format: MessageFormat.HTML });
        } catch (error) {
          captureError(error, 'wa-created-line', { user_id: pending.user.id, step: 'send' }, 'warning');
        }
      } else {
        await waService.sendMessage(phone, writeFailureText(result, t, 'create', { userId: pending.user.id, calendarId: calId }), { format: MessageFormat.HTML });
      }
    } else if (action === 'event_cancel') {
      const { removePendingEvent } = await import('./voice/confirmations');
      await removePendingEvent(pendingId);
      await waService.sendMessage(phone, `❌ ${wa.eventCancelled || 'Event creation cancelled.'}`);
    } else if (action === 'edit_confirm') {
      const { getPendingEdit, removePendingEdit } = await import('./voice/confirmations');
      const pending = await getPendingEdit(pendingId);
      if (!pending) {
        await waService.sendMessage(phone, wa.eventExpired || 'This confirmation has expired.');
        return;
      }
      const { providerForCalendar } = await import('./calendar-provider');
      const provider = providerForCalendar(pending.calendarId);
      const result = await provider.updateEvent(
        pending.user,
        pending.calendarId,
        pending.originalEvent.eventId!,
        { ...pending.updates, scope: pending.scope, recurringEventId: pending.originalEvent.recurringEventId }
      );
      await removePendingEdit(pendingId);
      logCardPress({ userId: pending.user.id, kind: 'edit', platform: 'whatsapp', outcome: result.success ? 'ok' : { failed: result.error ?? 'unknown' }, eventId: pending.originalEvent.eventId, scope: pending.scope, calendarId: pending.calendarId });
      if (result.success) {
        await waService.sendMessage(phone, `✅ ${wa.eventUpdated || 'Event updated!'}`);
      } else {
        await waService.sendMessage(phone, writeFailureText(result, t, 'update', { userId: pending.user.id, calendarId: pending.calendarId }), { format: MessageFormat.HTML });
      }
      // A moved reminder's pings are on Telegram, whichever chat moved it (spec §7)
      if (result.clearedPings?.length) {
        const { stripMovedPings } = await import('./native-reminders/moved-pings');
        await stripMovedPings(result.clearedPings, pending.originalEvent, pending.updates, pending.user);
      }
    } else if (action === 'edit_cancel') {
      const { getPendingEdit, removePendingEdit } = await import('./voice/confirmations');
      const pending = await getPendingEdit(pendingId);
      if (pending) logCardPress({ userId: pending.user.id, kind: 'edit', platform: 'whatsapp', outcome: 'cancelled', eventId: pending.originalEvent.eventId, scope: pending.scope, calendarId: pending.calendarId });
      await removePendingEdit(pendingId);
      await waService.sendMessage(phone, `❌ ${wa.editCancelled || 'Edit cancelled.'}`);
    } else if (action === 'delete_confirm') {
      const { getPendingDelete, removePendingDelete } = await import('./voice/confirmations');
      const pending = await getPendingDelete(pendingId);
      if (!pending) {
        await waService.sendMessage(phone, wa.eventExpired || 'This confirmation has expired.');
        return;
      }
      const { providerForCalendar } = await import('./calendar-provider');
      const provider = providerForCalendar(pending.calendarId);
      const result = await provider.deleteEvent(
        pending.user,
        pending.calendarId,
        pending.event.eventId!,
        pending.scope ? { scope: pending.scope, recurringEventId: pending.event.recurringEventId } : { recurringEventId: pending.event.recurringEventId }
      );
      await removePendingDelete(pendingId);
      logCardPress({ userId: pending.user.id, kind: 'delete', platform: 'whatsapp', outcome: result.success ? 'ok' : { failed: result.error ?? 'unknown' }, eventId: pending.event.eventId, scope: pending.scope, calendarId: pending.calendarId });
      if (result.success) {
        await waService.sendMessage(phone, `✅ ${wa.eventDeleted || 'Event deleted!'}`);
      } else {
        await waService.sendMessage(phone, writeFailureText(result, t, 'delete', { userId: pending.user.id, calendarId: pending.calendarId }), { format: MessageFormat.HTML });
      }
    } else if (action === 'delete_cancel') {
      const { getPendingDelete, removePendingDelete } = await import('./voice/confirmations');
      const pending = await getPendingDelete(pendingId);
      if (pending) logCardPress({ userId: pending.user.id, kind: 'delete', platform: 'whatsapp', outcome: 'cancelled', eventId: pending.event.eventId, scope: pending.scope, calendarId: pending.calendarId });
      await removePendingDelete(pendingId);
      await waService.sendMessage(phone, `❌ ${wa.deleteCancelled || 'Delete cancelled.'}`);
    }
  } catch (error) {
    console.error('[WhatsApp Voice Callback] Error:', error);
    await waService.sendMessage(phone, wa.genericError || 'Something went wrong. Please try again.').catch(e => captureError(e, 'wa-callback-error-send', { user_id: user.id }, 'warning'));
  }
}

/**
 * Send notification to Telegram when command comes from WhatsApp
 */
async function notifyTelegramAboutWhatsApp(telegramId: number, command: string): Promise<void> {
  try {
    const bot = getBot();
    await bot.sendMessage({ chat_id: telegramId, text: `📱 <b>WhatsApp Command:</b> /${command}\n<i>Response sent to WhatsApp</i>`, parse_mode: 'HTML' });
  } catch (error) {
    console.error('[WhatsApp] Failed to notify Telegram:', error);
  }
}
