/**
 * Forwarded message handler
 * Processes forwarded text messages for event creation, editing, and deletion
 */

import { getBot, getMessagingService } from '../telegram';
import { getUserByTelegramId } from '../user-service';
import { MessagingPlatform, MessageFormat } from '../messaging/types';
import { readForwardedText } from './read-text';
import { resolveUserTimezone } from '../../lib/timezone';
import { buildUrl } from '../../config/urls';
import { getBotMessages } from '../../lib/bot-messages';
import { trackActivityAsync, addBreadcrumb, setUserContext } from '../analytics-service';
import { checkFeatureAccess } from '../subscription-service';
import { sendAnchorQuestions, showEventConfirmation } from '../voice/confirmations';
import { handleEditIntent, handleDeleteIntent } from '../voice';
import { captureError } from '../../lib/error-capture';
import { startTypingInterval } from '../telegram/command-pipeline';
import { callerForLog } from '../../lib/log-safe';

const MAX_TEXT_LENGTH = 2000;

/**
 * Handle forwarded text message for event creation
 */
export async function handleForwardedMessage(
  chatId: number,
  telegramId: number,
  messageText: string
): Promise<void> {
  const messagingService = getMessagingService();
  let user: Awaited<ReturnType<typeof getUserByTelegramId>> | null = null;
  let stopTyping: (() => void) | null = null;

  addBreadcrumb('forward_processing_started', {
    text_length: messageText.length,
  }, 'forward');

  try {
    user = await getUserByTelegramId(telegramId);

    if (!user) {
      console.log(`[Forward] User ${callerForLog(telegramId, MessagingPlatform.TELEGRAM)} not found in database`);
      const t = await getBotMessages('en');
      await messagingService.sendMessage(chatId, t.voice.notRegistered, { format: MessageFormat.PLAIN });
      return;
    }

    setUserContext(user.id);
    console.log(`[Forward] Starting forward handler for user ${user.id}`);
    const t = await getBotMessages(user.language || 'en');

    if (!user.voiceInputEnabled) {
      console.log(`[Forward] Voice input disabled for user ${user.id}`);
      const bot = getBot();
      const settingsUrl = buildUrl(`/${user.language || 'en'}/settings?user_id=${user.telegramId ?? user.id}`);
      await bot.sendMessage({
        chat_id: chatId,
        text: t.voice.featureDisabled,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[
            { text: t.voice.enableInSettings, web_app: { url: settingsUrl } }
          ]]
        }
      });
      return;
    }

    const voiceEventAccess = await checkFeatureAccess(user.id, 'voice_events');
    if (!voiceEventAccess.allowed) {
      console.log(`[Forward] Voice events not available for user ${user.id}`);
      const bot = getBot();
      const upgradeUrl = buildUrl(`/${user.language || 'en'}/subscription?user_id=${user.telegramId ?? user.id}`);
      const upgradeMessage = t.subscription.voiceEventsRequired;

      await bot.sendMessage({
        chat_id: chatId,
        text: upgradeMessage,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[
            { text: t.subscription?.upgradeButton || '⭐ Upgrade to Pro', web_app: { url: upgradeUrl } }
          ]]
        }
      });
      return;
    }

    trackActivityAsync(user.id, 'forward_event_started', {
      language: user.language,
    });

    // Matches the voice and image handlers, which are already source-aware. The
    // previous token-only gate turned every forwarded message from a NATIVE user
    // into "no calendar", since their googleRefreshToken is '' by definition.
    const { hasUsableCalendar, getCalendarAssignmentsForUser } = await import('../calendar-provider');
    if (!(await hasUsableCalendar(user))) {
      console.log(`[Forward] User ${user.id} has no usable calendar (google token: ${user.googleRefreshToken ? 'yes' : 'no'})`);
      await messagingService.sendMessage(chatId, t.voice.noCalendar, { format: MessageFormat.PLAIN });
      return;
    }
    const userCalendars = await getCalendarAssignmentsForUser(user);

    if (messageText.length > MAX_TEXT_LENGTH) {
      await messagingService.sendMessage(chatId, t.voice.forwardTooLong, { format: MessageFormat.PLAIN });
      return;
    }

    console.log(`[Forward] Starting typing indicator for user ${user.id}`);
    stopTyping = startTypingInterval(chatId, messagingService);

    const timezone = await resolveUserTimezone(user);
    const { intentResult, intentResults, failures: reminderFailures, metrics } = await readForwardedText(user, messageText, userCalendars, timezone);

    // Build admin footer from processing metrics
    const adminFooter = user.isAdmin
      ? `\n\n<i>📊 ${metrics.model} | ${metrics.inputTokens}→${metrics.outputTokens} tok | ${(metrics.durationMs / 1000).toFixed(1)}s</i>`
      : undefined;

    addBreadcrumb('forward_intent_detected', {
      intent: intentResult.intent,
      confidence: intentResult.confidence,
      has_event: !!intentResult.event,
    }, 'forward');

    console.log(`[Forward] Intent detected: ${intentResult.intent}, confidence: ${intentResult.confidence}`);

    // Stop typing before sending confirmation UI
    stopTyping();

    // Several events in one message: one card for all of them, as for voice
    const validBulk = (intentResults || []).filter(r => r.intent === 'create' && r.event && !r.error);
    if (validBulk.length > 1) {
      const { showBulkConfirmation } = await import('../voice/bulk-confirmations');
      await showBulkConfirmation(chatId, validBulk, user, messageText, t, messagingService, timezone);
      await sendAnchorQuestions(chatId, reminderFailures, user.language || 'en', messagingService, user.id, true);
      return;
    }

    if (intentResult.intent === 'create') {
      if (!intentResult.event) {
        // A reminder anchored to an event that couldn't be found asks for a time instead
        if (reminderFailures.length > 0) {
          await sendAnchorQuestions(chatId, reminderFailures, user.language || 'en', messagingService, user.id, false);
          return;
        }
        // No event found or low confidence
        await messagingService.sendMessage(chatId, t.voice.forwardNotUnderstood, { format: MessageFormat.HTML });
        return;
      }
      await showEventConfirmation(chatId, undefined, intentResult.event, messageText, user, adminFooter);
      await sendAnchorQuestions(chatId, reminderFailures, user.language || 'en', messagingService, user.id, true);

    } else if (intentResult.intent === 'edit') {
      await handleEditIntent(chatId, undefined, intentResult, messageText, user, t, adminFooter);

    } else if (intentResult.intent === 'delete') {
      await handleDeleteIntent(chatId, undefined, intentResult, messageText, user, t, adminFooter);
    }

  } catch (error) {
    if (stopTyping) stopTyping();
    console.error('[Forward] Error handling forwarded message:', error);
    captureError(error, 'forward-handler');

    if (user) {
      trackActivityAsync(user.id, 'forward_event_failed', {
        error_type: error instanceof Error ? error.message : 'unknown',
      });
    }

    const errorMessages = await getBotMessages(user?.language || 'en');
    await messagingService.sendMessage(chatId, errorMessages.voice.forwardNotUnderstood || errorMessages.voice.geminiError, { format: MessageFormat.PLAIN });
  }
}
