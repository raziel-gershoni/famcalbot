/**
 * Event correction handler
 * Processes text or voice replies to pending event confirmations
 * Sends correction to Gemini and updates the confirmation message in-place
 */

import { getGemini, extractionConfig } from '../ai-provider';
import { withGeminiRetry } from '../gemini-retry';
import { ParsedEvent } from '../event-parser';
import { getMessagingService } from '../telegram';
import { MessageFormat } from '../messaging/types';
import { resolveUserTimezone } from '../../lib/timezone';
import { getBotMessages, getBotMessagesForTelegramUser } from '../../lib/bot-messages';
import { trackActivityAsync, addBreadcrumb } from '../analytics-service';
import { captureError } from '../../lib/error-capture';
import { AI_MODEL_ID } from '../../config/ai-models';
import { formatInTimeZone } from 'date-fns-tz';
import { getPendingEvent, removePendingEvent, showEventConfirmation } from './confirmations';
import { buildEventTimes, readRepeat } from './gemini-voice';
import { isSilent } from './speech-presence';
import { normalizeReminderTimes } from '../native-calendar/event-store';
import { zmanAfterEdit, zmanChoiceByOpinion } from '../native-reminders/resolve';
import { communityOfUser } from '../zmanim/spec';
import { redis } from '../../utils/redis';
import { REDIS_KEYS } from '../../config/redis-keys';
import { startTypingInterval } from '../telegram/command-pipeline';
import { keyForLog } from '../../lib/log-safe';

type CorrectionInput = { text: string } | { audioBuffer: Buffer; language: string };

/**
 * Build the correction prompt with current event context
 */
function buildCorrectionPrompt(
  event: ParsedEvent,
  calendars: { calendarId: string; name: string; labels: string[] }[],
  timezone: string
): string {
  const calendarList = calendars.map(c =>
    `- "${c.name || c.calendarId}" (ID: ${c.calendarId}, labels: ${c.labels.join(', ')})`
  ).join('\n');

  const startDateStr = formatInTimeZone(event.startTime, timezone, 'yyyy-MM-dd');
  const startTimeStr = formatInTimeZone(event.startTime, timezone, 'HH:mm');
  const endDateStr = formatInTimeZone(event.endTime, timezone, 'yyyy-MM-dd');
  const endTimeStr = formatInTimeZone(event.endTime, timezone, 'HH:mm');
  // A reminder has one time: without this the model gives it the usual hour
  const reminderNote = event.kind === 'reminder'
    ? '\nThis is a REMINDER: it has one time and no end. Return endDate and endTime equal to startDate and startTime.\n'
    : '';

  // The model reads a Hebrew date and the server converts it (hebrew-repeats spec §5); a repeat by the Hebrew date keeps its rule
  const hebrewNote = event.recurrence?.calendar === 'hebrew'
    ? '\nThis event repeats every year on its Hebrew date. Its start date is the day of the first occurrence. Do not change how it repeats.\n'
    : '';

  // A reminder by a halachic time (a zman): its start time is a placeholder, and how it is timed is not the model's to change
  const choosing = event.kind === 'reminder' && !!event.zmanChoices?.length;
  const byZman = event.kind === 'reminder' && (!!event.zmanSpec || choosing);
  const zmanNote = !byZman ? '' : '\nThis REMINDER is timed by a halachic time (a zman), not by a clock time: its start time of 00:00 is only a placeholder. Keep "allDay" true and "startTime" null unless the user gives a clock time. Change the date only if the user names a day. Never change how it is timed.\n'
    + (choosing
      ? 'The person has still to choose whose opinion counts the zman. If the correction names one, return it in "opinion" as exactly one of: "gra" (the GRA, Vilna Gaon), "mga" (the MGA, Magen Avraham), "halachaBerura" (Halacha Berura), "yalkutYosef" (Yalkut Yosef), "baalHatanya" (the Baal HaTanya, Alter Rebbe). Otherwise "opinion" is null.\n'
      : '');
  const opinionField = choosing ? ',\n  "opinion": "gra" | "mga" | "halachaBerura" | "yalkutYosef" | "baalHatanya" | null' : '';

  return `You are correcting a calendar event based on user feedback.
The user will provide their correction as text or voice.

CURRENT EVENT:
- Title: ${event.title}
- Start date: ${startDateStr}
- Start time: ${startTimeStr}
- End date: ${endDateStr}
- End time: ${endTimeStr}
- Location: ${event.location || 'none'}
- Calendar: ${event.calendarName || 'Primary'} (ID: ${event.calendarId || 'primary'})
- All day: ${event.allDay}
${reminderNote}${hebrewNote}${zmanNote}
USER'S CALENDARS:
${calendarList || '- Primary calendar (ID: primary)'}

TIMEZONE: ${timezone}

Apply the user's correction and return the updated event in JSON format.
Only change the fields the user mentioned. Keep everything else exactly as-is.
HEBREW DATES: when the user gives a date of the Hebrew calendar ("11 Tevet", "the 10th of Tevet 5770", "י״א בטבת", "15 швата"), NEVER convert it to a Gregorian date yourself. Return "hebrewDate" with the day, the month and the Hebrew year only if the user said one, and set "startDate" and "endDate" to null; the server works out the Gregorian date. Otherwise "hebrewDate" is null. The month is one of Tishrei, Cheshvan, Kislev, Tevet, Sh'vat, Adar, Adar I, Adar II, Nisan, Iyyar, Sivan, Tamuz, Av, Elul ("Adar" when the user does not say which in a leap year).

RESPOND IN JSON FORMAT ONLY:
{
  "title": "...",
  "startDate": "YYYY-MM-DD",
  "startTime": "HH:MM",
  "endDate": "YYYY-MM-DD",
  "endTime": "HH:MM",
  "allDay": false,
  "hebrewDate": {"day": 1-30, "month": "Tevet", "year": Hebrew year as a number or null} or null,
  "location": "..." or null,
  "calendarId": "..." or "primary",
  "calendarName": "..." or "Primary"${opinionField}
}`;
}

/**
 * Handle a correction to a pending event confirmation
 */
export async function handleEventCorrection(
  chatId: number,
  telegramId: number,
  pendingId: string,
  confirmationMessageId: number,
  correctionInput: CorrectionInput
): Promise<void> {
  const messagingService = getMessagingService();
  let stopTyping: (() => void) | null = null;

  try {
    const pending = await getPendingEvent(pendingId);

    if (!pending) {
      const t = await getBotMessagesForTelegramUser(telegramId);
      await messagingService.sendMessage(chatId,
        t.voice.expiredMessage,
        { format: MessageFormat.HTML }
      );
      return;
    }

    const { event, user, transcription, inputModality } = pending;

    // The same acoustic gate a new voice note passes (gemini-voice): the model invents words for
    // near-silence, so a quiet clip never reaches it. The pending confirmation stays, so the
    // user can reply again; the answer is the one a silent new voice note gets.
    if ('audioBuffer' in correctionInput && isSilent(correctionInput.audioBuffer)) {
      console.log(`[Correction] No speech detected (near-silent audio) for user ${user.id}, pending ${keyForLog(pendingId)}; correction not applied`);
      const t = await getBotMessages(user.language || correctionInput.language || 'en');
      await messagingService.sendMessage(chatId,
        t.voice?.noSpeech || "🎤 I didn't hear anything in that voice message. Please try again.",
        { format: MessageFormat.PLAIN }
      );
      return;
    }

    addBreadcrumb('event_correction_started', {
      user_id: user.id,
      input_type: 'text' in correctionInput ? 'text' : 'voice',
    }, 'voice');

    stopTyping = startTypingInterval(chatId, messagingService);

    const timezone = await resolveUserTimezone(user);
    const { getCalendarAssignmentsForUser } = await import('../calendar-provider');
    const userCalendars = await getCalendarAssignmentsForUser(user);
    const correctionPrompt = buildCorrectionPrompt(event, userCalendars, timezone);

    // Build Gemini request parts — text or audio in a single call
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const parts: any[] = [{ text: correctionPrompt }];

    if ('audioBuffer' in correctionInput) {
      parts.push({
        inlineData: {
          mimeType: 'audio/ogg',
          data: correctionInput.audioBuffer.toString('base64'),
        },
      });
    } else {
      parts.push({ text: `\n\nUSER'S CORRECTION: "${correctionInput.text}"` });
    }

    // Retried by the one Gemini policy (gemini-retry.ts).
    const response = await withGeminiRetry('[Correction Gemini]', () => getGemini().models.generateContent({
      model: AI_MODEL_ID,
      ...extractionConfig(AI_MODEL_ID),
      contents: [{ role: 'user', parts }],
    }));

    let responseText: string;
    try {
      responseText = response.text ?? '';
    } catch {
      throw new Error('Gemini returned empty response for correction');
    }
    if (!responseText) {
      throw new Error('Gemini returned empty response for correction');
    }

    // Extract JSON from response
    let jsonSource = responseText;
    const codeBlockMatch = responseText.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (codeBlockMatch) {
      jsonSource = codeBlockMatch[1];
    }
    const jsonMatch = jsonSource.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error('Failed to extract JSON from correction response');
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const parsed: any = JSON.parse(jsonMatch[0]);

    // A Hebrew date the user gave is resolved here, by the same reader as a new event, never by the model
    const hebrew = parsed.hebrewDate != null
      ? readRepeat({ ...parsed, recurrence: event.recurrence }, timezone, new Date())
      : null;
    const startDate = hebrew ? hebrew.startDate : parsed.startDate;
    const endDate = hebrew ? hebrew.endDate : parsed.endDate;

    // Build corrected ParsedEvent. A reminder's end is its start, whatever the model sent.
    const reminder = event.kind === 'reminder';
    const { start: startDateTime, end: endDateTime } = buildEventTimes(
      startDate,
      parsed.startTime,
      reminder ? startDate : endDate,
      reminder ? parsed.startTime : parsed.endTime,
      !!parsed.allDay,
      timezone
    );

    if (isNaN(startDateTime.getTime()) || isNaN(endDateTime.getTime())) {
      throw new Error('Invalid date/time in correction response');
    }

    // Validate calendarId against user's calendars
    const calendars = userCalendars;
    const matchedCalendar = calendars.find(c => c.calendarId === parsed.calendarId)
      || calendars.find(c => c.name?.toLowerCase() === (parsed.calendarName || '').toLowerCase());
    // Only one of the user's calendars, else the card's own: an unknown id (the literal 'primary'
    // the prompt shows for a card with no calendar) would send the event to Google. With neither,
    // the create site picks the default ("Google as a connection" spec §3).
    const resolvedCalendarId = matchedCalendar?.calendarId || event.calendarId;
    const resolvedCalendarName = matchedCalendar?.name || event.calendarName;

    const correctedEvent: ParsedEvent = {
      title: parsed.title || event.title,
      startTime: startDateTime,
      endTime: endDateTime,
      location: parsed.location || undefined,
      description: event.description,
      allDay: parsed.allDay ?? event.allDay,
      calendarId: resolvedCalendarId,
      calendarName: resolvedCalendarName,
      confidence: 'high',
      // A Hebrew date the user gave re-reads the repeat; otherwise it stays
      recurrence: hebrew?.recurrence ?? event.recurrence,
    };
    if (reminder) {
      // A reminder keeps who it is for and its main calendar, and stays zero-length.
      // The card works its notice out again from the corrected time.
      const times = normalizeReminderTimes(startDateTime, correctedEvent.allDay, timezone);
      Object.assign(correctedEvent, {
        startTime: times.startsAt,
        endTime: times.endsAt,
        calendarId: event.calendarId,
        calendarName: event.calendarName,
        kind: event.kind,
        forPerson: event.forPerson,
        anchor: event.anchor,
        forUserId: event.forUserId,
        forBoth: event.forBoth,
        forName: event.forName,
        reminderNotice: event.reminderNotice,
      });
      // A reminder by zman keeps its rule and its choices through a day change, and loses them to a clock time
      Object.assign(correctedEvent, zmanAfterEdit(event, correctedEvent, timezone));
      if (correctedEvent.zmanChoices?.length && parsed.opinion != null) {
        // A reply that names the opinion is the choice made: the card then has one rule, for the person to create
        const chosen = zmanChoiceByOpinion(correctedEvent, parsed.opinion, communityOfUser(user), timezone);
        if (chosen) {
          Object.assign(correctedEvent, {
            zmanSpec: chosen.zmanSpec,
            zmanChoices: undefined,
            startTime: chosen.startTime,
            endTime: chosen.endTime,
            reminderPaused: chosen.reminderPaused,
          });
        }
      }
    }

    // Clean up old pending event + reverse mapping
    await removePendingEvent(pendingId);
    await redis.del(REDIS_KEYS.pendingReply(chatId, confirmationMessageId));

    stopTyping();

    // Build admin footer
    const inputTokens = response.usageMetadata?.promptTokenCount || 0;
    const outputTokens = response.usageMetadata?.candidatesTokenCount || 0;
    const adminFooter = user.isAdmin
      ? `\n\n<i>📊 correction | ${AI_MODEL_ID} | ${inputTokens}→${outputTokens} tok</i>`
      : undefined;

    // Show updated confirmation — edits the original message in-place
    // showEventConfirmation creates a new pending event + new reverse mapping. A correction said aloud is answered
    // aloud; a typed one keeps what the card was made from.
    const modality = 'audioBuffer' in correctionInput ? 'voice' : inputModality;
    await showEventConfirmation(chatId, confirmationMessageId, correctedEvent, transcription, user, adminFooter, modality);

    trackActivityAsync(user.id, 'event_correction_applied', {
      language: user.language,
    });

    console.log(`[Correction] Applied correction for user ${user.id}, pending ${keyForLog(pendingId)}`);

  } catch (error) {
    if (stopTyping) stopTyping();
    console.error('[Correction] Error applying correction:', error);
    captureError(error, 'event-correction');

    const t = await getBotMessagesForTelegramUser(telegramId);
    await messagingService.sendMessage(chatId,
      t.voice?.correctionFailed || '❌ Could not apply correction. Please try again.',
      { format: MessageFormat.HTML }
    );
  }
}
