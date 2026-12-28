/**
 * Voice message handler - main entry point
 * Orchestrates voice message processing: auth → feature check → download → gemini direct audio → route
 */

import { getBot, getMessagingService } from '../telegram';
import { getUserByTelegramId } from '../user-service';
import { MessageFormat, MessagingPlatform } from '../messaging/types';
import { VoiceIntentResult } from '../event-parser';
import { notAddressedTelemetry, processVoiceWithGemini } from './gemini-voice';
import { resolveUserTimezone } from '../../lib/timezone';
import { buildUrl } from '../../config/urls';
import { UserConfig } from '../../types';
import { getBotMessages } from '../../lib/bot-messages';
import { trackActivityAsync, addBreadcrumb, setUserContext } from '../analytics-service';
import { checkFeatureAccess } from '../subscription-service';
import { downloadVoiceFile, convertEditRequestToUpdates, UNAVAILABLE } from './event-resolution';
import { findIntentTarget, type IntentTargetError } from './intent-target';
import type { CalendarList } from './calendar-list';
import { sendAnchorQuestions, showEventConfirmation, showEditConfirmation, showDeleteConfirmation, zmanParseQuestion } from './confirmations';
import { getReminderSupport } from '../native-reminders/support';
import { primaryIntent, reminderPromptContext, resolveReminderIntents } from '../native-reminders/resolve';
import type { ReminderFailure } from '../native-reminders/resolve';
import { NO_SPEECH } from './speech-presence';
import { captureError } from '../../lib/error-capture';
import { startTypingInterval } from '../telegram/command-pipeline';
import { answerVoiceQuestion, isQuestionOnly } from '../calendar-questions/answer';
import { callerForLog } from '../../lib/log-safe';

interface TelegramVoice {
  file_id: string;
  file_unique_id: string;
  duration: number;
  mime_type?: string;
  file_size?: number;
}

/**
 * What the user is told when their calendars could not all be read and the event wasn't in the
 * rest: Google couldn't be reached (the summaries' copy), or the calendar fetch error.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function unavailableText(error: string, t: any): string {
  return error === UNAVAILABLE.google ? t.errors.googleUnreachable : t.errors.calendarFetch;
}

/** What the bot says when the event an edit or a delete names couldn't be found. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function targetErrorText(error: IntentTargetError, t: any, action: 'edit' | 'cancel'): string {
  if (error === 'no_last') return t.voice?.noLastEvent || `❌ No recent event found. Try specifying which event to ${action}.`;
  if (error === UNAVAILABLE.google || error === UNAVAILABLE.famcal) return unavailableText(error, t);
  if (error === 'no_events_found') return t.voice?.noEventsFound || '❌ No events found in that time range.';
  if (error === 'multiple_matches') return t.voice?.ambiguousEvent || '🤔 Found multiple matching events. Please be more specific.';
  return t.voice?.eventNotFound || `❌ Couldn't find the event to ${action === 'edit' ? 'edit' : 'delete'}.`;
}

/**
 * Handle EDIT intent - find event and show edit confirmation
 */
export async function handleEditIntent(
  chatId: number,
  messageId: number | undefined,
  intentResult: VoiceIntentResult,
  transcription: string,
  user: UserConfig,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  t: any,
  adminFooter?: string,
  // The reader's calendar list (calendar-list.ts), when it had one: an item number in it names the event
  list?: CalendarList | null
): Promise<void> {
  const messagingService = getMessagingService();

  const { hasUsableCalendar, getCalendarAssignmentsForUser } = await import('../calendar-provider');
  if (!(await hasUsableCalendar(user))) {
    await messagingService.sendMessage(chatId, t.voice?.noCalendar || 'Calendar not connected.', { format: MessageFormat.PLAIN });
    return;
  }
  const userCalendars = await getCalendarAssignmentsForUser(user);

  const target = await findIntentTarget(user, intentResult, transcription, userCalendars.map(c => c.calendarId), list);
  if ('error' in target) {
    await messagingService.sendMessage(chatId, targetErrorText(target.error, t, 'edit'), { format: MessageFormat.HTML });
    return;
  }
  const { event: targetEvent, calendarId: targetCalendarId } = target;

  const timezone = await resolveUserTimezone(user);
  const updates = convertEditRequestToUpdates(intentResult.editRequest, targetEvent, timezone, user.reminderTime);

  // A series on set weekdays can't have its days moved for more than one occurrence: say so
  // now, not after a card the user would confirm for nothing.
  if ((intentResult.scope === 'all' || intentResult.scope === 'following') && targetEvent.recurringEventId && targetEvent.eventId) {
    const { wouldRefuseFixedDays } = await import('../calendar-provider/native-provider');
    if (await wouldRefuseFixedDays(user, targetCalendarId, targetEvent.eventId, { ...updates, scope: intentResult.scope, recurringEventId: targetEvent.recurringEventId })) {
      await messagingService.sendMessage(chatId,
        t.voice?.fixedDaysMove || 'To move all of them to another day, delete the series and create it again.',
        { format: MessageFormat.HTML }
      );
      return;
    }
  }

  await showEditConfirmation(chatId, messageId, targetEvent, targetCalendarId, updates, transcription, user, intentResult.scope, adminFooter);
}

/**
 * Handle DELETE intent - find event and show delete confirmation
 */
export async function handleDeleteIntent(
  chatId: number,
  messageId: number | undefined,
  intentResult: VoiceIntentResult,
  transcription: string,
  user: UserConfig,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  t: any,
  adminFooter?: string,
  // The reader's calendar list (calendar-list.ts), when it had one: an item number in it names the event
  list?: CalendarList | null
): Promise<void> {
  const messagingService = getMessagingService();

  const { hasUsableCalendar, getCalendarAssignmentsForUser } = await import('../calendar-provider');
  if (!(await hasUsableCalendar(user))) {
    await messagingService.sendMessage(chatId, t.voice?.noCalendar || 'Calendar not connected.', { format: MessageFormat.PLAIN });
    return;
  }
  const userCalendars = await getCalendarAssignmentsForUser(user);

  const target = await findIntentTarget(user, intentResult, transcription, userCalendars.map(c => c.calendarId), list);
  if ('error' in target) {
    await messagingService.sendMessage(chatId, targetErrorText(target.error, t, 'cancel'), { format: MessageFormat.HTML });
    return;
  }

  await showDeleteConfirmation(chatId, messageId, target.event, target.calendarId, transcription, user, intentResult.scope, adminFooter);
}

/**
 * Handle incoming voice message for event creation
 */
export async function handleVoiceMessage(
  chatId: number,
  telegramId: number,
  voice: TelegramVoice
): Promise<void> {
  const messagingService = getMessagingService();
  let user: Awaited<ReturnType<typeof getUserByTelegramId>> | null = null;
  let stopTyping: (() => void) | null = null;
  let audioBuffer: Buffer | null = null;
  // The recording kept from a note that failed before this one, which this one clarifies
  let priorAudio: Buffer | null = null;
  // A question asked alongside actions, answered after them (calendar questions spec §6.4)
  let askAfter: { question: string; user: UserConfig } | null = null;

  addBreadcrumb('voice_processing_started', {
    duration: voice.duration,
    file_size: voice.file_size,
  }, 'voice');

  try {
    user = await getUserByTelegramId(telegramId);

    if (!user) {
      console.log(`[Voice] User ${callerForLog(telegramId, MessagingPlatform.TELEGRAM)} not found in database`);
      const t = await getBotMessages('en');
      await messagingService.sendMessage(chatId, t.voice.notRegistered, { format: MessageFormat.PLAIN });
      return;
    }

    const t = await getBotMessages(user.language || 'en');
    setUserContext(user.id);
    console.log(`[Voice] Starting voice handler for user ${user.id}, hasToken: ${!!user.googleRefreshToken}, voiceInputEnabled: ${user.voiceInputEnabled}`);

    if (!user.voiceInputEnabled) {
      console.log(`[Voice] Voice input disabled for user ${user.id}, sending settings prompt`);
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
      console.log(`[Voice] Voice events not available for user ${user.id}, reason: ${voiceEventAccess.reason}`);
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

    trackActivityAsync(user.id, 'voice_event_started', {
      language: user.language,
    });

    const { hasUsableCalendar, getCalendarAssignmentsForUser } = await import('../calendar-provider');
    if (!(await hasUsableCalendar(user))) {
      console.log(`[Voice] User ${user.id} has no usable calendar (google token: ${user.googleRefreshToken ? 'yes' : 'no'})`);
      await messagingService.sendMessage(chatId, t.voice.noCalendar, { format: MessageFormat.PLAIN });
      return;
    }
    const userCalendars = await getCalendarAssignmentsForUser(user);

    if (voice.duration >= 30) {
      await messagingService.sendMessage(chatId, t.voice.tooLong, { format: MessageFormat.PLAIN });
      return;
    }

    console.log(`[Voice] Starting typing indicator for user ${user.id}`);
    stopTyping = startTypingInterval(chatId, messagingService);

    const timezone = await resolveUserTimezone(user);
    // The person's next days, read while the note downloads: the reader names the item a change is about (never throws)
    const { readCalendarList } = await import('./calendar-list');
    const listRead = readCalendarList(user, userCalendars.map(c => c.calendarId), new Date(), timezone);

    console.log(`[Voice] Downloading voice file for user ${user.id}, file_id: ${voice.file_id}, duration: ${voice.duration}s`);
    audioBuffer = await downloadVoiceFile(voice.file_id);
    console.log(`[Voice] Downloaded ${audioBuffer.length} bytes`);

    // PR 10 polish: if a previous voice attempt failed and we stashed the
    // original audio, send BOTH audios to Gemini as separate inlineData
    // parts (byte-concat would produce an invalid OGG stream). The new
    // utterance is the authoritative one; the prior one is context.
    const { isInRetryMode, readRetryAudio, clearRetryMode } = await import('./audio-retry');
    if (await isInRetryMode(chatId)) {
      priorAudio = await readRetryAudio(chatId);
      await clearRetryMode(chatId);
    }

    addBreadcrumb('voice_downloaded', {
      file_size: audioBuffer.length,
    }, 'voice');

    // Recent-events context: best-effort lookup; empty if Redis is missing/cold.
    const { getRecentEvents, formatRecentEventsBlock } = await import('./recent-events-store');
    const recentEvents = await getRecentEvents(user.id);
    const recentBlock = formatRecentEventsBlock(recentEvents, timezone);
    // Native reminders (spec R3), checked once per message. Without support the prompt
    // has no reminder rules and everything below runs as before.
    const support = await getReminderSupport(user);
    const itemList = await listRead;
    const extraction = await processVoiceWithGemini(
      audioBuffer,
      user.language || 'en',
      userCalendars,
      timezone,
      recentBlock,
      priorAudio ?? undefined,
      support.supported ? await reminderPromptContext(user) : undefined,
      itemList
    );
    const { transcription, metrics, question } = extraction;
    let { intentResult, intentResults } = extraction;
    if (question && isQuestionOnly(intentResult, intentResults)) {
      // A note that only asks: its answer; today's reply when the question reader finds no question in it
      stopTyping();
      if (await answerVoiceQuestion(question, { user, platform: MessagingPlatform.TELEGRAM, chatId })) return;
    } else if (question) {
      askAfter = { question, user };
    }
    // How often the addressed check holds back what may be a real command
    const unaddressed = notAddressedTelemetry(intentResults ?? [intentResult]);
    if (unaddressed) trackActivityAsync(user.id, 'voice_not_addressed', unaddressed);
    // Each reminder gets its calendar, target and time before any card shows it
    let reminderFailures: ReminderFailure[] = [];
    if (support.supported) {
      const resolved = await resolveReminderIntents(user, intentResults ?? [intentResult], timezone);
      intentResults = resolved.intents;
      // Skip only an item resolution failed (not an edit or delete): the failures are asked about after its card
      intentResult = primaryIntent(resolved) ?? intentResult;
      reminderFailures = resolved.failures;
    }

    // Build admin footer from voice processing metrics
    const adminFooter = user.isAdmin
      ? `\n\n<i>📊 ${metrics.model} | ${metrics.inputTokens}→${metrics.outputTokens} tok | ${(metrics.durationMs / 1000).toFixed(1)}s</i>`
      : undefined;

    addBreadcrumb('voice_transcribed', {
      text_length: transcription?.length || 0,
      has_text: (transcription?.length ?? 0) > 0,
    }, 'voice');

    console.log(`[Voice] Intent detected: ${intentResult.intent}, confidence: ${intentResult.confidence}`);

    addBreadcrumb('voice_intent_detected', {
      intent: intentResult.intent,
      confidence: intentResult.confidence,
      has_event: !!intentResult.event,
    }, 'voice');

    // Stop typing before sending confirmation UI
    stopTyping();

    // PR 11: multi-event utterance — if Gemini returned 2+ valid CREATE intents,
    // route to the bulk confirmation card. Single-intent CREATE/EDIT/DELETE
    // continues through the existing flows below.
    const validBulk = (intentResults || []).filter(
      (r) => r.intent === 'create' && r.event && !r.error
    );
    if (validBulk.length > 1) {
      const { showBulkConfirmation } = await import('./bulk-confirmations');
      await showBulkConfirmation(chatId, validBulk, user, transcription, t, messagingService, timezone);
      await sendAnchorQuestions(chatId, reminderFailures, user.language || 'en', messagingService, user.id, true);
      return;
    }

    if (intentResult.intent === 'create') {
      if (intentResult.error === NO_SPEECH) {
        // A silent follow-up is not the clarification we invited. Retry mode was
        // already cleared to read priorAudio, so put the original recording back -
        // otherwise the clarification they send next is parsed without it.
        if (priorAudio && typeof chatId === 'number') {
          const { stashFailedAudio } = await import('./audio-retry');
          await stashFailedAudio(chatId, priorAudio);
        }
        // Silence or noise. Quoting an empty "I heard" and suggesting phrasings would
        // read as a misunderstanding; the user just needs to record again.
        await messagingService.sendMessage(chatId,
          t.voice.noSpeech || "🎤 I didn't hear anything in that voice message. Please try again.",
          { format: MessageFormat.PLAIN }
        );
        return;
      }
      if (!intentResult.event) {
        // A reminder anchored to an event that couldn't be found asks for a time instead
        if (reminderFailures.length > 0) {
          await sendAnchorQuestions(chatId, reminderFailures, user.language || 'en', messagingService, user.id, false);
          return;
        }
        // A reminder by zman the parser refused (a clock time with it, an anchor, an event): one line saying what to change
        const zmanQuestion = await zmanParseQuestion(intentResults?.length ? intentResults : [intentResult], user.language || 'en');
        if (zmanQuestion) {
          await messagingService.sendMessage(chatId, zmanQuestion, { format: MessageFormat.PLAIN });
          return;
        }
        const safeTranscription = transcription.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        await messagingService.sendMessage(chatId,
          `${t.voice.notUnderstood}\n\n` +
          `${t.voice.iHeard} "<i>${safeTranscription}</i>"\n\n` +
          `${t.voice.tryExamples}\n` +
          `• "${t.voice.example1}"\n` +
          `• "${t.voice.example2}"\n` +
          `• "${t.voice.example3}"`,
          { format: MessageFormat.HTML }
        );
        return;
      }
      // PR 10: HIGH-confidence skip-confirmation path. Gated on env flag —
      // off by default. Only triggers for non-recurring single events; recurring
      // events still go through the confirmation card so the user can pick scope
      // before commit.
      const { isAutoCreateEnabled, autoCreateEvent } = await import('./auto-create');
      if (
        intentResult.confidence === 'high' &&
        !intentResult.event.recurrence &&
        // A reminder with a notice (partner not on Telegram, time passed, no time set) waits for its card
        !intentResult.event.reminderNotice &&
        // Speech that seemed not meant for the device (TV, radio) waits for a tap
        !intentResult.notAddressed &&
        (await isAutoCreateEnabled())
      ) {
        const handled = await autoCreateEvent(user, intentResult.event, t, messagingService, chatId);
        if (handled) {
          await sendAnchorQuestions(chatId, reminderFailures, user.language || 'en', messagingService, user.id, true);
          return;
        }
      }
      await showEventConfirmation(chatId, undefined, intentResult.event, transcription, user, adminFooter, 'voice');
      await sendAnchorQuestions(chatId, reminderFailures, user.language || 'en', messagingService, user.id, true);

    } else if (intentResult.intent === 'edit') {
      await handleEditIntent(chatId, undefined, intentResult, transcription, user, t, adminFooter, itemList);

    } else if (intentResult.intent === 'delete') {
      await handleDeleteIntent(chatId, undefined, intentResult, transcription, user, t, adminFooter, itemList);
    }

  } catch (error) {
    if (stopTyping) stopTyping();
    console.error('[Voice] Error handling voice message:', error);
    captureError(error, 'voice-handler');

    if (user) {
      trackActivityAsync(user.id, 'voice_event_failed', {
        error_type: error instanceof Error ? error.message : 'unknown',
      });
    }

    const errorMessages = await getBotMessages(user?.language || 'en');
    // PR 10 polish: keep the failed audio for a 5-minute retry window. The
    // user's next message can be a short addendum that we'll combine with
    // the original audio. It is offered only when there is a recording to
    // combine it with: a note that never came down left nothing. When this
    // note was itself a clarification, the first recording is the one to keep.
    let kept = false;
    if (audioBuffer && typeof chatId === 'number') {
      const { stashFailedAudio } = await import('./audio-retry');
      kept = await stashFailedAudio(chatId, priorAudio ?? audioBuffer);
    }
    await messagingService.sendMessage(chatId, errorMessages.voice.geminiError + (kept ? errorMessages.voice.retryHint : ''), { format: MessageFormat.PLAIN });
  } finally {
    // The note's actions went their way above, whatever their end; its question is answered after them (never throws)
    if (askAfter) await answerVoiceQuestion(askAfter.question, { user: askAfter.user, platform: MessagingPlatform.TELEGRAM, chatId });
  }
}
