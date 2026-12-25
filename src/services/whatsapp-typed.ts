/**
 * What a person types or forwards to the bot on WhatsApp, once it is no command and no question (spec
 * docs/superpowers/specs/2026-12-25-whatsapp-typed-events-design.md): what is new in it gets a card, as on Telegram
 * (typed-answer.ts decides for both), and nothing is saved before a tap. WhatsApp has no change flow, so the reader gets
 * no calendar list, and an edit or a delete gets the menu, as ordinary chat does.
 *
 * It answers the person's own message, so it does not ask the Shabbat pause. No log line or Sentry field holds the text, a
 * title, a place, a name or a number.
 */

import { getWhatsAppService } from './messaging/factory';
import type { UserConfig } from '../types';
import { resolveUserTimezone } from '../lib/timezone';
import { processTextWithGemini } from './forward-event/gemini-text';
import { readForwardedText } from './forward-event/read-text';
import { reminderPromptContext } from './native-reminders/resolve';
import { getReminderSupport } from './native-reminders/support';
import { answerTyped, readForLog, settleTyped, type TypedRead } from './native-reminders/typed-answer';
import { sendAnchorQuestions } from './voice/confirmations';
import { sendWhatsAppBatch, sendWhatsAppEventCard } from './whatsapp-cards';

/** What the text holds: a forwarded one with its reminders resolved as the reader's own, a typed one as read. */
async function readText(user: UserConfig, text: string, timezone: string, { forwarded, sentAt }: { forwarded: boolean; sentAt: Date }): Promise<TypedRead> {
  const { getCalendarAssignmentsForUser } = await import('./calendar-provider');
  const calendars = await getCalendarAssignmentsForUser(user);
  if (forwarded) {
    const { intentResults, failures } = await readForwardedText(user, text, calendars, timezone, sentAt);
    return { results: intentResults, failures };
  }
  // Reminder rules only for a person who has reminders, as the voice reader does
  const reminders = (await getReminderSupport(user)).supported ? await reminderPromptContext(user) : undefined;
  const { intentResults } = await processTextWithGemini(text, user.language || 'en', calendars, timezone, reminders, 'typed', null, sentAt);
  return { results: intentResults };
}

/**
 * Answers what is new in the text. False when there is nothing to answer (a plan with no voice events, no usable calendar,
 * ordinary chat, a change): the caller sends the menu. Throws when it failed with nothing sent: the caller reports it and
 * sends the error line. `sentAt` is when the person sent it, which its "tomorrow" counts from: Meta can deliver it hours later.
 */
export async function answerWhatsAppText(user: UserConfig, phone: string, text: string, how: { forwarded: boolean; sentAt: Date }): Promise<boolean> {
  const tag = `[typed-wa] user ${user.id}:`;
  const { checkFeatureAccess } = await import('./subscription-service');
  if (!(await checkFeatureAccess(user.id, 'voice_events')).allowed) {
    console.log(`${tag} no voice events on the plan; not read, the menu`);
    return false;
  }
  const { hasUsableCalendar } = await import('./calendar-provider');
  if (!(await hasUsableCalendar(user))) {
    console.log(`${tag} no usable calendar; not read, the menu`);
    return false;
  }

  const timezone = await resolveUserTimezone(user);
  const read = await readText(user, text, timezone, how);
  const found = readForLog(read);
  console.log(`${tag} read ${found ?? 'nothing'}`);
  if (found) {
    const service = getWhatsAppService();
    // WhatsApp's italics end at a line break, so the quote is one line
    const words = text.replace(/\s*\n\s*/g, ' ').trim();
    const answer = await answerTyped(user, timezone, read, {
      showNew: creates => creates.length > 1
        ? sendWhatsAppBatch(phone, user, creates, words, timezone)
        : sendWhatsAppEventCard(phone, user, creates[0].event, words, timezone, 'text'),
      ask: (failures, answered) => sendAnchorQuestions(phone, failures, user.language || 'en', service, user.id, answered),
      say: async line => void (await service.sendMessage(phone, line)),
    });
    const lost = settleTyped(answer, tag, 'typed-whatsapp-part', user.id);
    if (lost) throw lost.error;
    if (answer.sent.length > 0) return true;
  }
  console.log(`${tag} nothing to answer; the menu`);
  return false;
}
