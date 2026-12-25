/**
 * Answers a question about one's own calendar (spec docs/superpowers/specs/2026-12-17-calendar-questions-design.md §6):
 * the one function every entry point calls (typed text on Telegram and WhatsApp, a voice note's question on both), and
 * the Telegram typed-text route that puts it before today's reminder route.
 *
 * The order: the plan gate (ask_in_chat, Pro) before any model call; the person's zone; the question reader; then the
 * find, the model's words for the answer (reply.ts, §14; the code's list when it fails), the text and the send, and for
 * a voice note the spoken form. It is a reply to the person's own message, so it
 * never asks the Shabbat pause (scripts/smoke-pause.ts, NOT_PAUSED). No log line or Sentry field holds the question, a
 * title, a name or the answer.
 */

import type { UserConfig } from '../../types';
import { MessageFormat, MessagingPlatform, type IMessagingService, type MessageOptions } from '../messaging/types';
import { normalizeLocale, type Locale } from '../../utils/locale';
import { buildUrl } from '../../config/urls';
import { getLabel, TELEGRAM_CTA_LABELS } from '../../config/labels';
import { menuButtonLabel } from '../telegram/menu-button';
import { AskWindowError } from '../ask-in-chat/window';
import { leadRtl } from '../ask-in-chat/text';
import { MatchAllError } from '../voice/match-all';
import { readCalendarQuestion, type ReadCalendarQuestionOptions, type ReadCalendarQuestionResult } from './read';
import { findAnswer, type AnswerItem, type FoundAnswer } from './find';
import { ModelReplyError, writeReply, type ModelReply, type WriteReplyResult } from './reply';
import { answerText, personWord, wordsFor, type AnswerWords } from './text';
import { QUESTION_ONLY, type AskedQuestion } from './types';
import type { VoiceIntentResult } from '../event-parser';
import { callerForLog } from '../../lib/log-safe';

export type QuestionOutcome = 'answered' | 'notQuestion' | 'notAllowed';

export interface AnswerInput {
  user: UserConfig;
  /** The typed text, or a voice note's question in its own words. */
  text: string;
  platform: MessagingPlatform;
  chatId: number | string;
  source: 'typed' | 'voice';
}

export interface AnswerDeps {
  /** Whether the person's plan has ask_in_chat (checkFeatureAccess). */
  access?: (user: UserConfig) => Promise<boolean>;
  timezoneOf?: (user: UserConfig) => Promise<string>;
  read?: (text: string, options: ReadCalendarQuestionOptions) => Promise<ReadCalendarQuestionResult>;
  /** `now` is the reader's, so the days found are the days the question was read on. */
  find?: (user: UserConfig, question: AskedQuestion, tz: string, locale: Locale, now: Date) => Promise<FoundAnswer>;
  /** The model's words for the answer (writeReply): a null reply when it was not asked. Throws when it failed. */
  reply?: (text: string, items: AnswerItem[], ctx: { now: Date; tz: string; words: AnswerWords; googleGap: boolean; tag: string }) => Promise<WriteReplyResult>;
  words?: (locale: Locale) => Promise<Omit<AnswerWords, 'tz' | 'culture'>>;
  send?: (platform: MessagingPlatform, chatId: number | string, html: string, options: MessageOptions) => Promise<void>;
  /** The spoken result (speakOutcome, behind the admin switch). */
  speak?: (chatId: number | string, spoken: string, user: UserConfig, platform: MessagingPlatform) => Promise<void>;
  report?: (error: unknown, extra: Record<string, unknown>) => void;
  /** Telegram's typing indicator while the question is worked on (WhatsApp's runAsync and voice handler have their own); returns its stop. */
  typing?: (chatId: number | string) => Promise<() => void>;
}

/** The platform's messaging service: Telegram's is the one getBot() client, as commands.ts takes it; the factory builds WhatsApp's. */
async function serviceFor(platform: MessagingPlatform): Promise<IMessagingService> {
  if (platform === MessagingPlatform.TELEGRAM) return (await import('../telegram/bot')).getMessagingService();
  return (await import('../messaging/factory')).getMessagingService(platform);
}

async function defaultSend(platform: MessagingPlatform, chatId: number | string, html: string, options: MessageOptions): Promise<void> {
  await (await serviceFor(platform)).sendMessage(chatId, html, options);
}

async function defaultSpeak(chatId: number | string, spoken: string, user: UserConfig, platform: MessagingPlatform): Promise<void> {
  const { speakOutcome } = await import('../voice/tts-outcome');
  await speakOutcome(chatId, spoken, user, await serviceFor(platform));
}

async function defaultTyping(chatId: number | string): Promise<() => void> {
  const [{ startTypingInterval }, service] = await Promise.all([import('../telegram/command-pipeline'), serviceFor(MessagingPlatform.TELEGRAM)]);
  return startTypingInterval(chatId, service);
}

const defaults: Required<AnswerDeps> = {
  access: async user => (await (await import('../subscription-service')).checkFeatureAccess(user.id, 'ask_in_chat')).allowed,
  timezoneOf: async user => (await import('../../lib/timezone')).resolveUserTimezone(user),
  read: readCalendarQuestion,
  find: (user, question, tz, locale, now) => findAnswer(user, question, tz, locale, { now }),
  reply: (text, items, ctx) =>
    writeReply(text, items, {
      now: ctx.now,
      tz: ctx.tz,
      language: ctx.words.locale,
      whoseWord: p => personWord(p, ctx.words),
      googleGap: ctx.googleGap,
      logTag: ctx.tag,
    }),
  words: wordsFor,
  send: defaultSend,
  speak: defaultSpeak,
  report: (error, extra) => {
    void import('../../lib/error-capture').then(({ captureError }) => captureError(error, 'ask-calendar', extra));
  },
  typing: defaultTyping,
};

/** How a send looks on the platform: Telegram's Open button to the calendar home, WhatsApp's Telegram promotion. */
async function sendOptions(user: UserConfig, platform: MessagingPlatform, locale: Locale): Promise<MessageOptions> {
  if (platform === MessagingPlatform.WHATSAPP) return { format: MessageFormat.HTML, telegramCta: getLabel(TELEGRAM_CTA_LABELS, locale) };
  if (!user.telegramId) return { format: MessageFormat.HTML };
  const open = (await (await import('../../lib/bot-messages')).getBotMessages(locale)).menuButton.open as string;
  const url = buildUrl(`/${locale}/dashboard?user_id=${user.telegramId}`);
  return { format: MessageFormat.HTML, replyMarkup: { inline_keyboard: [[{ text: menuButtonLabel(open), web_app: { url } }]] } };
}

/**
 * The answer to `input`, sent. `notAllowed`: the plan has no ask_in_chat, nothing was asked of the model. `notQuestion`:
 * the reader says the text asks nothing of the calendar, nothing was sent (today's routes run). `answered`: a reply was
 * sent, the answer or a failure's line. Never throws.
 */
export async function answerCalendarQuestion(input: AnswerInput, deps: AnswerDeps = {}): Promise<QuestionOutcome> {
  const d = { ...defaults, ...deps };
  const { user, platform, chatId, source } = input;
  const locale = normalizeLocale(user.language);
  const tag = `[ask-calendar] user ${user.id}:`;

  let allowed: boolean;
  try {
    allowed = await d.access(user);
  } catch (error) {
    // Not known to be a question: today's routes answer the text as they would have
    console.warn(`${tag} source=${source} platform=${platform} the plan check failed; today's route answers`);
    d.report(error, { user_id: user.id, stage: 'access' });
    return 'notQuestion';
  }
  if (!allowed) {
    console.log(`${tag} source=${source} platform=${platform} not on a plan with ask_in_chat`);
    return 'notAllowed';
  }

  let words: Omit<AnswerWords, 'tz' | 'culture'> | null = null;
  const reply = async (line: string) => {
    words ??= await d.words(locale);
    await d.send(platform, chatId, leadRtl(line, locale), await sendOptions(user, platform, locale));
  };
  let stage = 'zone';
  let stopTyping: (() => void) | null = null;
  try {
    // The reader, a year's read and the matcher can take tens of seconds: Telegram shows the bot typing meanwhile
    if (platform === MessagingPlatform.TELEGRAM) {
      stopTyping = await d.typing(chatId).catch(error => {
        d.report(error, { user_id: user.id, stage: 'typing' });
        return null;
      });
    }
    const tz = await d.timezoneOf(user);
    stage = 'read';
    const now = new Date();
    const read = await d.read(input.text, { now, tz, language: locale });
    if (read.question.kind === 'notQuestion') {
      console.log(`${tag} source=${source} platform=${platform} not a question ai=${read.aiMs}`);
      return 'notQuestion';
    }
    const question = read.question;
    stage = 'find';
    const found = await d.find(user, question, tz, locale, now);
    words = await d.words(locale);
    const answerWords: AnswerWords = { ...words, tz, culture: user.culture ?? null };
    // The model words an answer that has items; nothing to show keeps the code's one line, with no call (§14.2 step 3)
    let reply: ModelReply | null = null;
    let made: 'model' | 'fallback' | 'none' = 'none';
    let replyMs = 0;
    if (found.items.length > 0 && !found.unknownPerson && (question.window.kind === 'days' || question.window.kind === 'open')) {
      stage = 'reply';
      const startedAt = Date.now();
      try {
        reply = (await d.reply(input.text, found.items, { now, tz, words: answerWords, googleGap: found.googleGap, tag })).reply;
        // A null reply is more than ANSWER_ITEMS_MAX items: the log line's found= and answer=fallback say so
        made = reply ? 'model' : 'fallback';
      } catch (error) {
        made = 'fallback';
        const why = error instanceof ModelReplyError ? 'it broke a rule twice' : 'the call failed';
        console.warn(`${tag} the model's answer could not be used (${why}); the list goes out`);
        d.report(error, { user_id: user.id, stage: 'reply' });
      }
      replyMs = Date.now() - startedAt;
    }
    const text = answerText(found, question, answerWords, reply);
    stage = 'send';
    stopTyping?.();
    stopTyping = null;
    await d.send(platform, chatId, text.html, await sendOptions(user, platform, locale));
    console.log(
      `${tag} source=${source} platform=${platform} kind=${question.what ? 'thing' : 'day'} dir=${question.direction} window=${question.window.kind} ` +
        `who=${question.who?.kind ?? 'none'} found=${found.items.length} lines=${text.lines} cut=${found.candidatesCut} gap=${found.googleGap ? 1 : 0} ai=${read.aiMs} ` +
        `answer=${made} ai2=${replyMs}`
    );
    if (source === 'voice') {
      d.speak(chatId, text.spoken, user, platform).catch(error => d.report(error, { user_id: user.id, stage: 'speak' }));
    }
    return 'answered';
  } catch (error) {
    const unreadable = error instanceof AskWindowError || error instanceof MatchAllError;
    console.warn(`${tag} source=${source} platform=${platform} failed at ${stage}: ${unreadable ? 'the model answer could not be read' : 'error'}`);
    d.report(error, { user_id: user.id, stage });
    try {
      words ??= await d.words(locale);
      const bot = unreadable ? null : await (await import('../../lib/bot-messages')).getBotMessages(locale);
      await reply(unreadable ? words.t.couldNotRead : (bot?.errors?.generic as string));
    } catch (sendError) {
      console.error(`${tag} the failure's reply could not be sent`);
      d.report(sendError, { user_id: user.id, stage: 'failure-reply' });
    }
    return 'answered';
  } finally {
    stopTyping?.();
  }
}

export interface RouteDeps {
  /** Today's typed reminder route (webhook-handlers' routeTypedReminderText): it never throws. */
  reminderStep: (chatId: number, telegramUserId: number, text: string, messageId: number) => Promise<void>;
  /**
   * Typed text that is no question and names no reminder: read for anything new and for a change to the calendar
   * (typed-route.ts, the 'change' mode; spec docs/superpowers/specs/2026-12-25-typed-events-design.md). It never throws.
   */
  changeStep?: (user: UserConfig, chatId: number, text: string, messageId: number) => Promise<void>;
  userOf?: (telegramUserId: number) => Promise<UserConfig | null>;
  hasReminderKeyword?: (text: string) => boolean;
  /**
   * Claims a message against Telegram's redelivery: the stop of the claim's keep-alive, or null when another delivery
   * of the same message holds it. The claim is never released: it expires, so a redelivery after the answer is skipped too.
   */
  claim?: (key: string) => Promise<(() => void) | null>;
  /** Whether the Pro line may go to this person now, marking it sent: once in PRO_LINE_GAP_S for typed text. */
  proLine?: (userId: number) => Promise<boolean>;
  answerDeps?: AnswerDeps;
}

async function defaultChangeStep(user: UserConfig, chatId: number, text: string, messageId: number): Promise<void> {
  const { handleTypedReminderText } = await import('../native-reminders/typed-route');
  await handleTypedReminderText(user, chatId, text, messageId, 'change');
}

/** The Pro line for typed text at most once in this many seconds a person (owner 2026-12-17: "once every several hours"). */
export const PRO_LINE_GAP_S = 6 * 60 * 60;

async function defaultProLine(userId: number): Promise<boolean> {
  try {
    const [{ redis }, { REDIS_KEYS }] = await Promise.all([import('../../utils/redis'), import('../../config/redis-keys')]);
    return (await redis.set(REDIS_KEYS.askCalendarProLine(userId), '1', { nx: true, ex: PRO_LINE_GAP_S })) === 'OK';
  } catch (error) {
    // Without Redis the line goes out: one more upsell costs less than none
    console.warn(`[ask-calendar] user ${userId}: the Pro line's gap could not be checked; sending it`);
    defaults.report(error, { user_id: userId, stage: 'pro-line-gap' });
    return true;
  }
}

async function defaultClaim(key: string): Promise<(() => void) | null> {
  const { acquireVoiceLock, keepVoiceLock } = await import('../../utils/redis-lock');
  return (await acquireVoiceLock(key)) ? keepVoiceLock(key) : null;
}

/**
 * A typed text in a Telegram chat that is no command, forward or invite (spec §6.1-6.2): in a private chat from an
 * account, the question first; text that is no question, and a reminder from a plan without questions, take the
 * reminder route as before; any other text from such a plan gets the Pro line with the plans button, at most once in
 * PRO_LINE_GAP_S. A group chat and a person with no account take the reminder route alone, as before. Never throws:
 * Telegram would redeliver the update.
 */
export async function routeTypedTelegramText(
  chatId: number,
  telegramUserId: number,
  text: string,
  messageId: number,
  chatType: string,
  deps: RouteDeps
): Promise<void> {
  if (text.startsWith('/')) return;
  const today = () => deps.reminderStep(chatId, telegramUserId, text, messageId);
  if (chatType !== 'private') return today();
  let user: UserConfig | null = null;
  try {
    const userOf = deps.userOf ?? (async (telegramId: number) => (await import('../user-service')).getUserByTelegramId(telegramId));
    user = await userOf(telegramUserId);
    if (!user) return today();
    // Telegram redelivers an update it got no answer to, and a question can take most of a minute (the typed reminder
    // route's lock, typed-route.ts, is the same): one delivery of a message is handled, the reminder step included.
    const stopClaim = await (deps.claim ?? defaultClaim)(`ask:${chatId}:${messageId}`);
    if (!stopClaim) {
      console.log(`[ask-calendar] user ${user.id}: message ${messageId} already being handled - skipping duplicate`);
      return;
    }
    try {
      const outcome = await answerCalendarQuestion({ user, text, platform: MessagingPlatform.TELEGRAM, chatId, source: 'typed' }, deps.answerDeps);
      if (outcome === 'answered') return;
      const isReminder = deps.hasReminderKeyword ?? (await import('../native-reminders/typed-route')).hasReminderKeyword;
      if (isReminder(text)) return await today();
      if (outcome === 'notQuestion') return await (deps.changeStep ?? defaultChangeStep)(user, chatId, text, messageId);
      if (!(await (deps.proLine ?? defaultProLine)(user.id))) {
        console.log(`[ask-calendar] user ${user.id}: source=typed platform=telegram not on a plan with ask_in_chat; the Pro line went out in the last ${PRO_LINE_GAP_S / 3600} h`);
        return;
      }
      await sendProOnly(user, chatId, deps.answerDeps);
    } finally {
      stopClaim();
    }
  } catch (error) {
    console.error(`[ask-calendar] typed route failed for user ${user?.id ?? callerForLog(telegramUserId, MessagingPlatform.TELEGRAM)}`);
    (deps.answerDeps?.report ?? defaults.report)(error, { stage: 'route' });
  }
}

/** The Pro line with the plans button: the site's plans section in the person's language (Ask in a chat's link). */
async function sendProOnly(user: UserConfig, chatId: number, deps: AnswerDeps = {}, source: 'typed' | 'voice' = 'typed'): Promise<void> {
  const d = { ...defaults, ...deps };
  const locale = normalizeLocale(user.language);
  const { t } = await d.words(locale);
  const { pageUrl } = await import('../../site/seo');
  // The English home has no path, so it gets its slash before the fragment
  const home = pageUrl(locale, '/').replace(/^(https?:\/\/[^/]+)$/, '$1/');
  console.log(`[ask-calendar] user ${user.id}: source=${source} platform=telegram not on a plan with ask_in_chat; the Pro line sent`);
  await d.send(MessagingPlatform.TELEGRAM, chatId, leadRtl(t.proOnly, locale), {
    format: MessageFormat.HTML,
    replyMarkup: { inline_keyboard: [[{ text: t.plansButton, url: `${home}#plans` }]] },
  });
}

/** A voice note that only asks about the calendar: the reader's QUESTION_ONLY, and nothing to create, change or remove. */
export function isQuestionOnly(intentResult: VoiceIntentResult, intentResults: VoiceIntentResult[] | undefined): boolean {
  return intentResult.error === QUESTION_ONLY && !(intentResults ?? [intentResult]).some(r => r.event || r.eventReference);
}

/**
 * A voice note's question (spec §6.4), from both voice handlers: alone, or after the note's actions. True when a reply
 * was sent: the answer, a failure's line, or on Telegram the Pro line for a plan without questions. False when nothing
 * was sent (the question reader found no question, or a WhatsApp plan without questions), so a note that only asked
 * gets today's not-understood reply. Never throws.
 */
export async function answerVoiceQuestion(
  question: string,
  at: { user: UserConfig; platform: MessagingPlatform; chatId: number | string },
  deps: { answerDeps?: AnswerDeps } = {}
): Promise<boolean> {
  const { user, platform, chatId } = at;
  try {
    const outcome = await answerCalendarQuestion({ user, text: question, platform, chatId, source: 'voice' }, deps.answerDeps);
    if (outcome === 'answered') return true;
    if (outcome === 'notAllowed' && platform === MessagingPlatform.TELEGRAM && typeof chatId === 'number') {
      await sendProOnly(user, chatId, deps.answerDeps, 'voice');
      return true;
    }
    return false;
  } catch (error) {
    console.error(`[ask-calendar] user ${user.id}: the voice question step failed`);
    (deps.answerDeps?.report ?? defaults.report)(error, { user_id: user.id, stage: 'voice' });
    return false;
  }
}
