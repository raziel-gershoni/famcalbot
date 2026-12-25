/**
 * Typed text in the bot's chat: "remind me…" messages (spec §3.1, R4), and everything else that is no question.
 *
 * The 'reminder' mode: a message that names a reminder goes to the same text-mode extraction as a forwarded one, marked as typed so "me" is the
 * user. Every create it yields is a reminder, resolved like a voice one, and always gets
 * the card (typed text never auto-creates); edits and deletes take the existing chat flows.
 * The webhook sends text here only for users who have native reminders, so nobody else
 * sees a change.
 *
 * The 'change' mode (docs/superpowers/specs/2026-12-25-typed-events-design.md, which widened
 * 2026-12-19-calendar-aware-reader-design.md §2.5): text in a private Telegram chat that the question reader called no
 * question and that names no reminder, for a person with voice events and a usable calendar. It acts on everything the
 * reader finds, as voice does: a card for what is new (events and reminders as read, never auto-created), a question for
 * a reminder that can't be placed, one line for a zman the parser refused, then the first edit or delete, with the
 * calendar list. Something new whose time couldn't be read gets one line, when nothing else was answered. Most such text
 * is ordinary chat, so there is no "On it…" note and nothing found gets no reply; a failure with nothing sent gets the
 * short try-again line (owner 2026-12-20). Both modes give the reader the person's next days (calendar-list.ts), and
 * share the cards (showNew) and the change (routeChange).
 */

import { getMessagingService } from '../telegram';
import { MessageFormat } from '../messaging/types';
import type { IMessagingService } from '../messaging/types';
import { getBotMessages } from '../../lib/bot-messages';
import { resolveUserTimezone } from '../../lib/timezone';
import { captureError } from '../../lib/error-capture';
import { errorKindForLog } from '../../lib/log-safe';
import { acquireVoiceLock } from '../../utils/redis-lock';
import { addBreadcrumb } from '../analytics-service';
import { startTypingInterval } from '../telegram/command-pipeline';
import { processTextWithGemini } from '../forward-event/gemini-text';
import { handleEditIntent, handleDeleteIntent } from '../voice';
import { sendAnchorQuestions, showEventConfirmation, zmanParseQuestion } from '../voice/confirmations';
import { showBulkConfirmation } from '../voice/bulk-confirmations';
import type { ParsedEvent, VoiceIntentResult } from '../event-parser';
import type { UserConfig } from '../../types';
import { reminderPromptContext, resolveReminderIntents, type ReminderFailure } from './resolve';
import { getReminderSupport } from './support';
import { readCalendarList, type CalendarList } from '../voice/calendar-list';

/**
 * Words that send typed text to extraction, matched as case-insensitive substrings
 * (spec §3.1). The Hebrew plural "תזכורות" is added because "תזכורת" isn't inside it.
 */
export const REMINDER_KEYWORDS: readonly string[] = [
  'remind', 'reminder', "don't forget", 'dont forget',
  'תזכיר', 'תזכירי', 'תזכורת', 'תזכורות', 'להזכיר', 'אל תשכח', 'אל תשכחי',
  'напомни', 'напомина', 'не забудь',
];

/** Phone keyboards type a curly apostrophe ("don’t"), so it counts as a straight one. */
const APOSTROPHES = /[‘’ʼ`´]/g;

export function hasReminderKeyword(text: string): boolean {
  const normalized = text.toLowerCase().replace(APOSTROPHES, "'");
  return REMINDER_KEYWORDS.some(keyword => normalized.includes(keyword));
}

/**
 * A create from typed text is always a reminder (R4): one the model read as an event
 * becomes a reminder at its start, with no duration. Edits and deletes pass through.
 */
export function asTypedReminder(result: VoiceIntentResult): VoiceIntentResult {
  if (result.intent !== 'create' || !result.event) return result;
  const event = result.event;
  return { ...result, event: { ...event, kind: 'reminder', endTime: new Date(event.startTime.getTime()) } };
}

type CreateResult = VoiceIntentResult & { event: ParsedEvent };

/** What every reply to one typed message needs. */
interface TypedContext {
  chatId: number;
  user: UserConfig;
  text: string;
  timezone: string;
  service: IMessagingService;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the bot message tree, as getBotMessages returns it
  t: any;
  adminFooter?: string;
  /** The reader's calendar list, when it could be read. */
  list: CalendarList | null;
}

/** 'reminder': text that names a reminder. 'change': other typed text, read for anything new and for a change. */
export type TypedMode = 'reminder' | 'change';

export interface TypedDeps {
  /** Whether the person's plan has voice events (checkFeatureAccess 'voice_events'), asked in the 'change' mode. */
  voiceEvents?: (user: UserConfig) => Promise<boolean>;
}

/** The card for what is new: one card, or the bulk card for several. Nothing is saved before a tap. */
async function showNew(ctx: TypedContext, creates: CreateResult[]): Promise<void> {
  if (creates.length > 1) {
    await showBulkConfirmation(ctx.chatId, creates, ctx.user, ctx.text, ctx.t, ctx.service, ctx.timezone, 'text');
  } else if (creates.length === 1) {
    await showEventConfirmation(ctx.chatId, undefined, creates[0].event, ctx.text, ctx.user, ctx.adminFooter, 'text');
  }
}

/**
 * Answers with what extraction found: reminder cards (and a question for each reminder
 * that can't be placed), an edit or delete card, or "not understood". `results` are
 * already coerced by asTypedReminder, so every create is a reminder.
 */
async function routeTypedIntents(ctx: TypedContext, results: VoiceIntentResult[]): Promise<void> {
  // Each reminder's calendar, target and time, as for voice (Task 11). No selfOnly: typed
  // text is the user's own words, so "remind Dana…" may be for the partner. This is also
  // what sets forName, which the card's "for Dana" and the reply read.
  const { intents, failures } = await resolveReminderIntents(ctx.user, results, ctx.timezone);
  const creates = intents.filter((r): r is CreateResult => r.intent === 'create' && !!r.event && !r.error);
  if (creates.length > 0 || failures.length > 0) {
    await showNew(ctx, creates);
    // "an hour before the dentist" with no dentist found: ask for a time instead (sends
    // nothing when every reminder was placed). Asking is the answer, so no "not understood".
    await sendAnchorQuestions(ctx.chatId, failures, ctx.user.language || 'en', ctx.service, ctx.user.id, creates.length > 0);
    return;
  }

  const change = intents.find(isChange);
  if (change) {
    await routeChange(ctx, change);
  } else {
    // A reminder by zman the parser refused (a clock time with it, an anchor, an event): one line saying what to change
    const zmanQuestion = await zmanParseQuestion(intents, ctx.user.language || 'en');
    await ctx.service.sendMessage(ctx.chatId, zmanQuestion ?? ctx.t.nativeReminders.typed.notUnderstood, { format: MessageFormat.PLAIN });
  }
}

const isChange = (result: VoiceIntentResult) => result.intent === 'edit' || result.intent === 'delete';

/** An edit or a delete: the chat's flow, given the list so an item number names its event. */
async function routeChange(ctx: TypedContext, change: VoiceIntentResult): Promise<void> {
  if (change.intent === 'edit') {
    await handleEditIntent(ctx.chatId, undefined, change, ctx.text, ctx.user, ctx.t, ctx.adminFooter, ctx.list);
  } else {
    await handleDeleteIntent(ctx.chatId, undefined, change, ctx.text, ctx.user, ctx.t, ctx.adminFooter, ctx.list);
  }
}

async function voiceEventsAllowed(user: UserConfig): Promise<boolean> {
  const { checkFeatureAccess } = await import('../subscription-service');
  return (await checkFeatureAccess(user.id, 'voice_events')).allowed;
}

/** What the reader found, by kind, for the log: counts only. A zman the parser refused is one of the unreadable. */
function countRead(results: VoiceIntentResult[]) {
  const is = (test: (r: VoiceIntentResult) => boolean) => results.filter(test).length;
  return {
    event: is(r => r.intent === 'create' && !!r.event && r.event.kind !== 'reminder'),
    reminder: is(r => r.intent === 'create' && r.event?.kind === 'reminder'),
    edit: is(r => r.intent === 'edit'),
    delete: is(r => r.intent === 'delete'),
    unreadable: is(r => r.intent === 'create' && !r.event && !r.nothingFound),
  };
}

interface TypedAnswer {
  /** The parts that reached the person, in order: card, bulk, question, zman, edit, delete, unclear. */
  sent: string[];
  failed: Array<{ part: string; error: unknown }>;
}

/**
 * The 'change' mode's answer to what the reader found: the cards for what is new, a question for each reminder that
 * couldn't be placed, the line for a refused zman, then the first edit or delete. Each part is on its own, so one that
 * fails leaves the others. `results` are as read: an event stays an event. Never throws; the caller reports the failures.
 */
async function answerTyped(ctx: TypedContext, results: VoiceIntentResult[]): Promise<TypedAnswer> {
  const answer: TypedAnswer = { sent: [], failed: [] };
  /** Runs one part, which says whether it sent anything. */
  const part = async (name: string, run: () => Promise<boolean>) => {
    try {
      if (await run()) answer.sent.push(name);
    } catch (error) {
      answer.failed.push({ part: name, error });
    }
  };
  const language = ctx.user.language || 'en';

  // Reminders that can't be resolved are left out, so the events beside them still get their card
  let intents = results.filter(r => r.event?.kind !== 'reminder');
  let failures: ReminderFailure[] = [];
  if (intents.length < results.length) {
    await part('resolve', async () => {
      // No selfOnly, as in the reminder mode: these are the person's own words
      ({ intents, failures } = await resolveReminderIntents(ctx.user, results, ctx.timezone));
      return false;
    });
  }

  // An event with a remark in `error` still gets its card, as a single one does in voice: nothing is saved before a tap
  const creates = intents.filter((r): r is CreateResult => r.intent === 'create' && !!r.event);
  if (creates.length > 0) await part(creates.length > 1 ? 'bulk' : 'card', async () => (await showNew(ctx, creates), true));
  if (failures.length > 0) {
    await part('question', async () => (await sendAnchorQuestions(ctx.chatId, failures, language, ctx.service, ctx.user.id, answer.sent.length > 0), true));
  }
  await part('zman', async () => {
    const line = await zmanParseQuestion(results, language);
    if (line) await ctx.service.sendMessage(ctx.chatId, line, { format: MessageFormat.PLAIN });
    return !!line;
  });
  const change = results.find(isChange);
  if (change) await part(change.intent, async () => (await routeChange(ctx, change), true));

  // Something new with no day or time that could be read: said only when the message got no other answer
  if (answer.sent.length === 0 && answer.failed.length === 0 && countRead(results).unreadable > 0) {
    await part('unclear', async () => (await ctx.service.sendMessage(ctx.chatId, ctx.t.nativeReminders.typed.eventUnclear, { format: MessageFormat.PLAIN }), true));
  }
  return answer;
}

/**
 * Typed text that is no question and names no reminder: everything the reader finds is answered (answerTyped), and
 * ordinary chat is left alone. A failure after the plan check, with nothing sent, is answered with the try-again line;
 * one in the plan check is not (whether the step runs for this person is not known, as the question step's own plan
 * check falls back to the reminder route). Once a part reached the person, another part's failure is a warning only,
 * and they are not told anything failed. The lines say counts, parts and the failure's kind, never the text. Never throws.
 */
async function handleTypedChange(user: UserConfig, chatId: number, text: string, deps: TypedDeps): Promise<void> {
  const tag = `[typed-change] user ${user.id}:`;
  const service = getMessagingService();
  let stopTyping: (() => void) | null = null;
  let stage = 'plan';
  try {
    if (!(await (deps.voiceEvents ?? voiceEventsAllowed)(user))) {
      console.log(`${tag} no voice events on the plan; not read`);
      return;
    }
    stage = 'calendar';
    const { hasUsableCalendar, getCalendarAssignmentsForUser } = await import('../calendar-provider');
    if (!(await hasUsableCalendar(user))) {
      console.log(`${tag} no usable calendar; not read`);
      return;
    }
    stopTyping = startTypingInterval(chatId, service);
    const calendars = await getCalendarAssignmentsForUser(user);
    const timezone = await resolveUserTimezone(user);
    stage = 'read';
    const [list, support] = await Promise.all([
      readCalendarList(user, calendars.map(c => c.calendarId), new Date(), timezone),
      getReminderSupport(user),
    ]);
    // Reminder rules only for a person who has reminders, as the voice reader does
    const reminders = support.supported ? await reminderPromptContext(user) : undefined;
    const { intentResults, metrics } = await processTextWithGemini(text, user.language || 'en', calendars, timezone, reminders, 'typed', list);
    stopTyping();
    stopTyping = null;
    const counts = Object.entries(countRead(intentResults));
    if (counts.every(([, n]) => n === 0)) {
      console.log(`${tag} read nothing; no reply`);
      return;
    }
    console.log(`${tag} read ${counts.map(([kind, n]) => `${kind}=${n}`).join(' ')}`);
    stage = 'words';
    const t = await getBotMessages(user.language || 'en');
    const adminFooter = user.isAdmin
      ? `\n\n<i>📊 ${metrics.model} | ${metrics.inputTokens}→${metrics.outputTokens} tok | ${(metrics.durationMs / 1000).toFixed(1)}s</i>`
      : undefined;
    const { sent, failed } = await answerTyped({ chatId, user, text, timezone, service, t, adminFooter, list }, intentResults);
    const nothingSent = sent.length === 0 && failed.length > 0;
    for (const { part, error } of nothingSent ? failed.slice(1) : failed) captureError(error, 'typed-change-part', { user_id: user.id, part }, 'warning');
    if (nothingSent) {
      stage = failed[0].part;
      throw failed[0].error;
    }
    const lost = failed.map(({ part, error }) => `${part} (${errorKindForLog(error)})`).join(', ');
    console.log(`${tag} sent ${sent.join(',')}${lost ? `; failed ${lost}` : ''}`);
  } catch (error) {
    stopTyping?.();
    stopTyping = null;
    captureError(error, 'typed-change', { user_id: user.id, stage });
    if (stage === 'plan') {
      console.error(`${tag} failed at plan (${errorKindForLog(error)}); no reply, the plan is not known`);
      return;
    }
    console.error(`${tag} failed at ${stage} (${errorKindForLog(error)}); answered with the try-again line`);
    try {
      const t = await getBotMessages(user.language || 'en');
      await service.sendMessage(chatId, t.nativeReminders.typed.changeFailed, { format: MessageFormat.PLAIN });
    } catch (sendError) {
      console.error(`${tag} the try-again line could not be sent (${errorKindForLog(sendError)})`);
      captureError(sendError, 'typed-change', { user_id: user.id, stage: 'failure-reply' });
    }
  } finally {
    stopTyping?.();
  }
}

/**
 * Handles one typed message: in the 'reminder' mode one that has a reminder keyword, for a user with native
 * reminders; in the 'change' mode one that is no question and names no reminder (handleTypedChange).
 * `messageId` is the user's message, which keys the duplicate-delivery lock. Never throws.
 */
export async function handleTypedReminderText(
  user: UserConfig,
  chatId: number,
  text: string,
  messageId: number,
  mode: TypedMode = 'reminder',
  deps: TypedDeps = {},
): Promise<void> {
  // Telegram redelivers an update it got no answer to, and extraction plus a match can take
  // most of a minute, so the same message would otherwise run twice. The lock expires.
  if (!(await acquireVoiceLock(`typed:${chatId}:${messageId}`))) {
    console.log(`[NativeReminders] user ${user.id}: typed message ${messageId} already being handled - skipping duplicate`);
    return;
  }
  if (mode === 'change') return handleTypedChange(user, chatId, text, deps);

  const service = getMessagingService();
  const t = await getBotMessages(user.language || 'en');
  let processingId: number | string | null = null;
  let stopTyping: (() => void) | null = null;

  // "On it…" stands in while the model reads, and goes once the answer is ready.
  const clearProcessing = async () => {
    stopTyping?.();
    stopTyping = null;
    if (processingId === null) return;
    const id = processingId;
    processingId = null;
    await service.deleteMessage(chatId, id).catch(() => {});
  };

  addBreadcrumb('typed_reminder_started', { user_id: user.id, text_length: text.length }, 'native_reminders');

  try {
    processingId = await service.sendMessage(chatId, t.nativeReminders.typed.processing, { format: MessageFormat.PLAIN });
    stopTyping = startTypingInterval(chatId, service);

    const { hasUsableCalendar, getCalendarAssignmentsForUser } = await import('../calendar-provider');
    if (!(await hasUsableCalendar(user))) {
      await clearProcessing();
      await service.sendMessage(chatId, t.voice.noCalendar, { format: MessageFormat.PLAIN });
      return;
    }
    const calendars = await getCalendarAssignmentsForUser(user);
    const timezone = await resolveUserTimezone(user);
    const [reminders, list] = await Promise.all([
      reminderPromptContext(user), // the user's and the ACTIVE partner's names
      readCalendarList(user, calendars.map(c => c.calendarId), new Date(), timezone),
    ]);

    const { intentResults, metrics } = await processTextWithGemini(
      text, user.language || 'en', calendars, timezone, reminders, 'typed', list
    );
    const adminFooter = user.isAdmin
      ? `\n\n<i>📊 ${metrics.model} | ${metrics.inputTokens}→${metrics.outputTokens} tok | ${(metrics.durationMs / 1000).toFixed(1)}s</i>`
      : undefined;
    addBreadcrumb('typed_reminder_extracted', { intents: intentResults.map(r => r.intent).join(',') }, 'native_reminders');

    await clearProcessing();
    await routeTypedIntents({ chatId, user, text, timezone, service, t, adminFooter, list }, intentResults.map(asTypedReminder));
  } catch (error) {
    await clearProcessing();
    console.error('[NativeReminders] Typed reminder failed:', error);
    captureError(error, 'native-reminders-typed');
    await service.sendMessage(chatId, t.nativeReminders.typed.notUnderstood, { format: MessageFormat.PLAIN }).catch(() => {});
  }
}
