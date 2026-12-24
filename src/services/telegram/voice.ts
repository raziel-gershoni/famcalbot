/**
 * Telegram voice message functions
 *
 * Languages with show hosts (Hebrew, English, Russian) get the two-host show, or the calm single voice when the
 * person chose it in Settings (User.voiceFormat): an LLM writes the script and each line is spoken in its voice -
 * see ../voice-show/produce.ts.
 * Any other language keeps the 2-step narrator pipeline: an LLM condenses the summary,
 * then Gemini TTS reads it in the English anchor's voice.
 */

import { UserConfig } from '../../types';
import { IMessagingService, MessagingPlatform, MessageFormat } from '../messaging';
import { getMessagingService as getMessagingServiceByPlatform } from '../messaging';
import { startTypingInterval } from './command-pipeline';
import { getMessagingService } from './bot';
import { trackActivityAsync } from '../analytics-service';
import { checkFeatureAccess, incrementUsage } from '../subscription-service';
import { captureError } from '../../lib/error-capture';
import { formatVoiceCaption } from '../../utils/ai-footer';
import type { VoiceCondenserContext } from '../../prompts/voice-condenser';
import type { ProducedVoice, ShowKind } from '../voice-show/types';
import { liveGoogleChoices } from '../../lib/google-state';
import { errorKindForLog } from '../../lib/log-safe';

/**
 * Make the voice note for a summary: the show where the language has hosts, the
 * single narrator elsewhere.
 */
async function produceVoice(summary: string, user: UserConfig, kind: ShowKind, isNextWeek = false): Promise<ProducedVoice> {
  const { isShowLanguage, produceShowVoice } = await import('../voice-show/produce');
  if (isShowLanguage(user.language || 'en')) {
    return produceShowVoice(summary, user, kind, isNextWeek);
  }
  return produceNarratorVoice(summary, user, kind, isNextWeek);
}

/**
 * Step 1: LLM condenses the summary via generateAICompletion
 * Step 2: Gemini TTS speaks the condensed plain text
 */
async function produceNarratorVoice(summary: string, user: UserConfig, kind: ShowKind, isNextWeek: boolean): Promise<ProducedVoice> {
  const userLanguage = user.language || 'en';
  const { generateVoiceMessage } = await import('../voice-generator');
  const { buildVoiceCondenserPrompt, buildWeeklyVoiceCondenserPrompt } = await import('../../prompts/voice-condenser');
  const { generateAICompletion } = await import('../ai-provider');

  // The union of FamCal and the Google choices, as the voice show reads it
  const { resolveShowCalendars } = await import('../voice-show/context');
  const calendars = (await resolveShowCalendars(user)) ?? liveGoogleChoices(user);
  const spouseCalendar = calendars.find(cal => cal.labels.includes('spouse'));
  const hasKidsCalendars = calendars.some(cal => cal.labels.includes('kids'));

  const condenserContext: VoiceCondenserContext = {
    summary,
    locale: userLanguage,
    userName: user.name,
    spouseName: spouseCalendar?.personName,
    hasKidsCalendars,
    culture: user.culture,
    globalRules: user.globalRules,
    isNextWeek: kind === 'weekly' ? isNextWeek : undefined,
  };
  // Tomorrow and weather have no condenser of their own; they have always used the daily one.
  const condenserPrompt = kind === 'weekly'
    ? buildWeeklyVoiceCondenserPrompt(condenserContext)
    : buildVoiceCondenserPrompt(condenserContext);
  const condensedResult = await generateAICompletion(condenserPrompt);
  const condensedText = condensedResult.text;

  console.log(`[Voice] ${kind} summary condensed: ${summary.length} → ${condensedText.length} chars`);

  const { filePath, ttsMs, ttsModel, voiceName } = await generateVoiceMessage(condensedText, userLanguage);
  return {
    filePath,
    caption: formatVoiceCaption(condensedResult, ttsMs, ttsModel, user.isAdmin, voiceName),
    durationSeconds: Math.ceil(condensedText.length / 15),
  };
}

/**
 * A voice summary reached the user: the activity row and one use of the voice limit. The one
 * place both the daily and the weekly voice count, so the weekly show is metered like the daily.
 */
function recordVoiceSent(user: UserConfig, durationSeconds: number): void {
  trackActivityAsync(user.id, 'voice_summary_generated', { duration_seconds: durationSeconds });
  incrementUsage(user.id, 'voiceSummaries').catch(err => {
    console.error('[Subscription] Failed to increment voice usage:', err);
    captureError(err, 'voice-increment-usage', { user_id: user.id }, 'warning');
  });
}

/**
 * Send the note, count it right away, then the admin's caption in a try of its own. The caption is a
 * second send: when it fails the note has already reached the person, so that is logged and reported
 * as a warning only, and must not look like a failed voice (no apology, no admin warning, no lost use).
 */
async function sendNoteThenCaption(
  chatId: number | string,
  msgService: IMessagingService,
  filePath: string,
  voice: ProducedVoice,
  user: UserConfig
): Promise<void> {
  await msgService.sendVoice(chatId, filePath);
  recordVoiceSent(user, voice.durationSeconds);

  // The caption goes as separate text (WhatsApp doesn't support captions on audio)
  if (voice.caption && user.isAdmin) {
    try {
      await msgService.sendMessage(chatId, voice.caption, { format: MessageFormat.HTML });
    } catch (error) {
      console.error(`[Voice] Admin caption failed for user ${user.id} (the voice note was sent):`, error);
      captureError(error, 'voice-admin-caption', { user_id: user.id }, 'warning');
    }
  }
}

/** What sendVoiceMessage does about a note that could not be made or sent. */
/** The person's last WhatsApp message, for the typing indicator only: when Redis can't say, there is none and the note goes on. */
async function lastWhatsAppMessage(chatId: number | string, userId: number): Promise<string | undefined> {
  try {
    const { redis } = await import('../../utils/redis');
    const { REDIS_KEYS } = await import('../../config/redis-keys');
    return await redis.get<string>(REDIS_KEYS.waLastMsg(String(chatId))) || undefined;
  } catch (error) {
    console.warn(`[Voice] user ${userId}: no typing indicator, their last message could not be read (${errorKindForLog(error)})`);
    return undefined;
  }
}

export interface VoiceMessageOptions {
  /**
   * For a person whose text summary is off (spec 2026-12-24-block-suspends-design.md §1), so that nothing points at a text
   * that is not there: 'say-unavailable' says only that there is no voice message this time, and a function answers in the
   * apology's place. Unset: the text is above, and the apology says so.
   */
  onFailure?: 'say-unavailable' | (() => Promise<void>);
}

/**
 * Generate and send voice version of summary
 * Shows animated progress that gets deleted when voice arrives (optional)
 * Non-blocking - a failure is logged, answered in the chat (options.onFailure) and told to the admin, never thrown
 * @param kind - 'tomorrow' for the tomorrow summary, 'weather' for /weather, else 'daily'
 */
export async function sendVoiceMessage(
  chatId: number | string,
  summary: string,
  user: UserConfig,
  service?: IMessagingService,
  showProgress: boolean = true,
  platform: MessagingPlatform = MessagingPlatform.TELEGRAM,
  waMessageId?: string,
  kind: 'daily' | 'tomorrow' | 'weather' = 'daily',
  { onFailure }: VoiceMessageOptions = {}
): Promise<void> {
  let voiceFilePath: string | null = null;
  const msgService = service || (platform === MessagingPlatform.WHATSAPP
    ? getMessagingServiceByPlatform(MessagingPlatform.WHATSAPP)
    : getMessagingService());
  const userLanguage = user.language || 'en';

  const msgId = waMessageId ?? (platform === MessagingPlatform.WHATSAPP ? await lastWhatsAppMessage(chatId, user.id) : undefined);

  // Start typing indicator if enabled
  let stopTyping: (() => void) | null = null;
  if (showProgress) {
    stopTyping = startTypingInterval(chatId, msgService, platform === MessagingPlatform.WHATSAPP ? 'text' : 'audio', msgId);
  }

  try {
    console.log(`[Voice] Generating ${kind} voice message for user ${user.id}...`);

    const voice = await produceVoice(summary, user, kind);
    voiceFilePath = voice.filePath;

    // Stop typing indicator
    if (stopTyping) stopTyping();

    // Send voice via platform-agnostic service
    await sendNoteThenCaption(chatId, msgService, voiceFilePath, voice, user);

    console.log(`[Voice] Voice message sent successfully to user ${user.id}`);
  } catch (error) {
    console.error(`[Voice] Voice generation failed for user ${user.id}:`, error);

    if (stopTyping) stopTyping();

    // A 403 from Telegram means this chat will never accept our messages again. It is
    // not a voice-generation fault and there is nothing an admin can act on, so record
    // it and stay quiet - otherwise every scheduled run pages about the same user
    // forever. Checked before the apology below, which would simply be a third 403.
    const { describeDeliveryError } = await import('../../lib/delivery-errors');
    const { markUnreachableAfterSendFailure } = await import('../../lib/user-reachability');
    if (await markUnreachableAfterSendFailure(user, error)) return;

    // On its own: the admin hears of the failed note also when what goes out in its place fails
    try {
      if (typeof onFailure === 'function') {
        await onFailure();
      } else {
        const { getBotMessages } = await import('../../lib/bot-messages');
        const t = await getBotMessages(userLanguage);
        const errorText = onFailure === 'say-unavailable'
          ? t.errors?.voiceUnavailable || 'Voice message unavailable this time.'
          : t.errors?.voiceGenerationFailed || 'Voice message unavailable — your text summary is above.';
        await msgService.sendMessage(chatId, errorText);
        trackActivityAsync(user.id, 'user_error_shown', { error_type: 'voice_generation_failed' });
      }
    } catch (sendErr) {
      console.error(`[Voice] The answer to the failed voice note failed for user ${user.id}:`, sendErr);
      captureError(sendErr, 'voice-failure-answer', { user_id: user.id }, 'warning');
    }

    const { notifyAdminWarning } = await import('../../utils/error-notifier');
    await notifyAdminWarning(
      'Voice Generation',
      // Previously this asserted "Text summary was delivered successfully" as a
      // hardcoded string. It was not a check, and in the blocked-user case the text
      // send had already failed - so the warning reported a failure as a success.
      `Failed to generate voice message:\n${describeDeliveryError(error)}`,
      { userId: user.id, name: user.name }
    );
  } finally {
    if (voiceFilePath) {
      const { cleanupVoiceFile } = await import('../voice-generator');
      await cleanupVoiceFile(voiceFilePath).catch(err =>
        console.warn('[Voice] Voice file cleanup failed:', err)
      );
    }
  }
}

/**
 * Send a voice message for weekly summary (lookahead/next week)
 * Uses the weekly show (or the weekly condenser for languages without hosts)
 */
export async function sendWeeklyVoiceMessage(
  chatId: number | string,
  summary: string,
  user: UserConfig,
  isNextWeek: boolean = false,
  service?: IMessagingService,
  platform: MessagingPlatform = MessagingPlatform.TELEGRAM,
  waMessageId?: string
): Promise<void> {
  // The weekly show is a voice summary like the daily one: out of voice summaries, it is not
  // made (the text is already delivered), exactly as the daily voice is skipped (summary.ts).
  let voiceAllowed: boolean;
  try {
    voiceAllowed = (await checkFeatureAccess(user.id, 'voice_summary')).allowed;
  } catch (error) {
    // The plan check failed: no voice this time, and the failure reaches Sentry (the callers only log).
    console.error(`[Voice] Weekly voice access check failed for user ${user.id}:`, error);
    captureError(error, 'voice-weekly-access', { user_id: user.id });
    return;
  }
  if (!voiceAllowed) {
    console.log(`[Voice] Weekly voice skipped for user ${user.id}: voice summary limit reached`);
    return;
  }

  let voiceFilePath: string | null = null;
  const msgService = service || (platform === MessagingPlatform.WHATSAPP
    ? getMessagingServiceByPlatform(MessagingPlatform.WHATSAPP)
    : getMessagingService());
  const userLanguage = user.language || 'en';

  const msgId = waMessageId ?? (platform === MessagingPlatform.WHATSAPP ? await lastWhatsAppMessage(chatId, user.id) : undefined);

  const stopTyping = startTypingInterval(chatId, msgService, platform === MessagingPlatform.WHATSAPP ? 'text' : 'audio', msgId);

  try {
    console.log(`[Voice] Generating weekly voice message for user ${user.id}...`);

    const voice = await produceVoice(summary, user, 'weekly', isNextWeek);
    voiceFilePath = voice.filePath;

    if (stopTyping) stopTyping();

    // Send voice via platform-agnostic service
    await sendNoteThenCaption(chatId, msgService, voiceFilePath, voice, user);

    console.log(`[Voice] Weekly voice message sent successfully to user ${user.id}`);
  } catch (error) {
    console.error(`[Voice] Weekly voice generation failed for user ${user.id}:`, error);

    if (stopTyping) stopTyping();

    // Same terminal-403 handling as sendVoiceMessage above.
    const { describeDeliveryError: describeWeekly } = await import('../../lib/delivery-errors');
    const { markUnreachableAfterSendFailure } = await import('../../lib/user-reachability');
    if (await markUnreachableAfterSendFailure(user, error)) return;

    try {
      const { getBotMessages } = await import('../../lib/bot-messages');
      const t = await getBotMessages(userLanguage);
      const errorText = t.errors?.voiceGenerationFailed || 'Voice message unavailable — your text summary is above.';
      await msgService.sendMessage(chatId, errorText);
      trackActivityAsync(user.id, 'user_error_shown', { error_type: 'voice_generation_failed' });
    } catch (sendErr) {
      console.error('[Voice] Failed to send error message:', sendErr);
    }

    const { notifyAdminWarning } = await import('../../utils/error-notifier');
    await notifyAdminWarning(
      'Weekly Voice Generation',
      `Failed to generate weekly voice message:\n${describeWeekly(error)}`,
      { userId: user.id, name: user.name }
    );
  } finally {
    if (voiceFilePath) {
      const { cleanupVoiceFile } = await import('../voice-generator');
      await cleanupVoiceFile(voiceFilePath).catch(err =>
        console.warn('[Voice] Voice file cleanup failed:', err)
      );
    }
  }
}
