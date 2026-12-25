/**
 * A forwarded message read for items: the one sequence the bot's forwarded-text handlers (Telegram's, and WhatsApp's
 * whatsapp-typed.ts) and the calendar home's Fill from text share (docs/superpowers/specs/2026-12-09-fill-from-text-design.md). In forwarded text "me" is whoever wrote
 * it, so the prompt names no partner and every reminder is the reader's own (spec §3.1 of native reminders); reminders
 * are resolved only for a plan that has them. The caller decides what to show.
 */

import type { CalendarAssignment, UserConfig } from '../../types';
import type { VoiceIntentResult } from '../event-parser';
import { processTextWithGemini, type TextProcessingMetrics } from './gemini-text';
import { getReminderSupport } from '../native-reminders/support';
import { primaryIntent, reminderPromptContext, resolveReminderIntents, type ReminderFailure } from '../native-reminders/resolve';

export interface ForwardedRead {
  /** The item to act on when there is one (an item resolution failed is skipped: its failure is asked about). */
  intentResult: VoiceIntentResult;
  /** Every item read, resolved. */
  intentResults: VoiceIntentResult[];
  /** Reminders that couldn't be placed (their event or zman wasn't found). */
  failures: ReminderFailure[];
  metrics: TextProcessingMetrics;
}

/** `now` is when the message was sent, for one that can be read hours later (WhatsApp's). */
export async function readForwardedText(user: UserConfig, text: string, calendars: CalendarAssignment[], timezone: string, now: Date = new Date()): Promise<ForwardedRead> {
  const support = await getReminderSupport(user);
  const extraction = await processTextWithGemini(
    text,
    user.language || 'en',
    calendars,
    timezone,
    support.supported ? await reminderPromptContext(user, { withPartner: false }) : undefined,
    'forwarded',
    null,
    now
  );
  const read: ForwardedRead = {
    intentResult: extraction.intentResult,
    intentResults: extraction.intentResults ?? [extraction.intentResult],
    failures: [],
    metrics: extraction.metrics,
  };
  if (!support.supported) return read;
  const resolved = await resolveReminderIntents(user, read.intentResults, timezone, { selfOnly: true });
  return { ...read, intentResults: resolved.intents, intentResult: primaryIntent(resolved) ?? read.intentResult, failures: resolved.failures };
}
