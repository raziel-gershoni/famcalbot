/**
 * Kid Name Detection Callbacks
 * Handles user responses to kid name confirmation prompts
 */

import { redis } from '../utils/redis';
import { REDIS_KEYS } from '../config/redis-keys';
import { prisma } from '../utils/prisma';
import { getBot } from './telegram/bot';
import { getUserById } from './user-service';
import { getBotMessages, getBotMessagesForTelegramUser } from '../lib/bot-messages';
import { buildUrl } from '../config/urls';
import { CalendarAssignment } from '../types';
import { isFamcalId } from '../utils/calendar-helpers';
import { decodeCalendarId } from './native-calendar/event-store';
import { fillHtml } from '../utils/html';
import { liveGoogleChoices } from '../lib/google-state';
import { calendarIdForLog, callerForLog, errorKindForLog } from '../lib/log-safe';
import { captureError } from '../lib/error-capture';
import { MessagingPlatform } from './messaging/types';

interface KidNamePending {
  name: string;
  calendarId: string;
  userId: number;
}

/** Rule templates by language */
const RULE_TEMPLATES: Record<string, string> = {
  he: '{name} – מהילדים שלי',
  ru: '{name} — мой ребёнок',
  en: '{name} is my child',
};

/** What a question put back after a failed write keeps: its own 10 minutes (kid-name-detection.ts). */
const PENDING_TTL_S = 600;

/**
 * Handle kid name callback (yes/no button click). The tap takes the question (GETDEL) before anything is written, so a
 * second tap or a second delivery of this one finds it gone. A failure up to and including the write puts it back and
 * throws, so the next delivery tries again; after the write nothing throws, since the toast and the card only tell of it.
 */
export async function handleKidNameCallback(
  chatId: number,
  messageId: number,
  queryId: string,
  action: string,
  pendingId: string
): Promise<void> {
  const bot = getBot();

  // Take the pending data from Redis
  const raw = await redis.getdel(REDIS_KEYS.kidNamePending(pendingId));
  if (!raw) {
    // Expired: the question is answered in the language of the person who tapped it (the chat is theirs)
    const t = await getBotMessagesForTelegramUser(chatId);
    const caller = callerForLog(chatId, MessagingPlatform.TELEGRAM);
    try {
      await bot.answerCallbackQuery({ callback_query_id: queryId, text: t.kidNameDetection.expired });
    } catch (error) {
      captureError(error, 'kid-name-toast', { caller }, 'warning');
    }
    try {
      await bot.editMessageText({
        chat_id: chatId,
        message_id: messageId,
        text: t.kidNameDetection.expired,
        parse_mode: 'HTML',
      });
    } catch (error) {
      captureError(error, 'kid-name-card', { caller }, 'warning');
    }
    return;
  }

  const pending: KidNamePending = typeof raw === 'string' ? JSON.parse(raw) : raw as KidNamePending;
  let toast: string;
  let card: string;
  let settings: { text: string; url: string } | undefined;
  try {
    const user = await getUserById(pending.userId);
    if (!user) return;

    const lang = user.language || 'en';
    const t = await getBotMessages(lang);
    const kd = t.kidNameDetection || {};

    if (action === 'kidname_yes') {
      const ruleTemplate = RULE_TEMPLATES[lang] || RULE_TEMPLATES.en;
      const ruleText = ruleTemplate.replace('{name}', () => pending.name);
      const { text: answer, written } = isFamcalId(pending.calendarId)
        ? await confirmOnFamcal(user.id, pending, ruleText, kd)
        : await confirmOnGoogle(user.id, liveGoogleChoices(user), pending, ruleText, kd);

      const settingsPage = isFamcalId(pending.calendarId) ? 'calendars' : 'select-calendars';
      settings = { text: kd.openSettings || 'Open Settings', url: buildUrl(`/${lang}/${settingsPage}?user_id=${user.telegramId ?? user.id}`) };
      // The toast repeats the rule only when it was written; otherwise it says what the card says
      toast = written ? ruleText : answer;
      card = answer;
    } else {
      toast = card = kd.declined || 'Got it, thanks!';
    }
  } catch (error) {
    try {
      await redis.set(REDIS_KEYS.kidNamePending(pendingId), JSON.stringify(pending), { ex: PENDING_TTL_S });
    } catch (putBack) {
      // By its kind only: Upstash's message quotes the command, which holds the child's name
      captureError(new Error(errorKindForLog(putBack)), 'kid-name-put-back', { user_id: pending.userId }, 'warning');
    }
    throw error;
  }

  try {
    await bot.answerCallbackQuery({ callback_query_id: queryId, text: toast });
  } catch (error) {
    captureError(error, 'kid-name-toast', { user_id: pending.userId }, 'warning');
  }
  try {
    await bot.editMessageText({
      chat_id: chatId,
      message_id: messageId,
      text: card,
      parse_mode: 'HTML',
      ...(settings ? { reply_markup: { inline_keyboard: [[{ text: settings.text, web_app: { url: settings.url } }]] } } : {}),
    });
  } catch (error) {
    captureError(error, 'kid-name-card', { user_id: pending.userId }, 'warning');
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type KidNameTexts = any;

/** What a "Yes" answered: the card's text, and whether a rule or a name was written (the toast repeats the rule only then). */
interface KidNameAnswer {
  text: string;
  written: boolean;
}

/**
 * "Yes" on a Google calendar: the rule goes on its assignment (User.calendarAssignments, of the
 * choices that count: liveGoogleChoices), and the answer says so, naming the calendar. A calendar
 * that is no longer chosen gets nothing written and an answer that says so.
 */
async function confirmOnGoogle(
  userId: number,
  stored: CalendarAssignment[] | undefined | null,
  pending: KidNamePending,
  ruleText: string,
  kd: KidNameTexts
): Promise<KidNameAnswer> {
  const assignments: CalendarAssignment[] = stored ? [...stored] : [];
  const assignmentIndex = assignments.findIndex(a => a.calendarId === pending.calendarId);
  if (assignmentIndex === -1) {
    console.warn(`[KidName] user ${userId}: the Google calendar of the question is no longer chosen; nothing written`);
    return { text: kd.calendarGone, written: false };
  }
  assignments[assignmentIndex] = { ...assignments[assignmentIndex], rules: [ruleText] };
  await prisma.user.update({
    where: { id: userId },
    data: { calendarAssignments: assignments as unknown as object[] },
  });
  return {
    text: fillHtml(kd.confirmed, { calendar: assignments[assignmentIndex].name, name: pending.name }),
    written: true,
  };
}

/**
 * "Yes" on a FamCal calendar ("Google as a connection" spec §4): the child is the calendar's
 * person (NativeCalendar.personName), as the calendars page sets it, but only on a calendar
 * labelled kids that names no one yet: personName is read only there. Any other calendar
 * (unlabelled, birthdays, or a kids one that already names a child) gets the rule instead, as a
 * Google one does. Only the user's own calendar is written; a partner's is left as it is.
 */
async function confirmOnFamcal(userId: number, pending: KidNamePending, ruleText: string, kd: KidNameTexts): Promise<KidNameAnswer> {
  const cuid = decodeCalendarId(pending.calendarId);
  const calendar = cuid
    ? await prisma.nativeCalendar.findFirst({ where: { id: cuid, ownerUserId: userId, isDeleted: false } })
    : null;
  if (!calendar) {
    // A partner's calendar is theirs to set, so a plain thanks; a calendar that is gone (deleted since the question)
    // says nothing was added, as a Google one no longer chosen does
    const partners = cuid ? await prisma.nativeCalendar.count({ where: { id: cuid, isDeleted: false } }) : 0;
    console.warn(`[KidName] user ${userId}: ${calendarIdForLog(pending.calendarId)} is not a FamCal calendar of theirs (${partners ? 'a partner\'s' : 'gone'}); nothing written`);
    return { text: partners ? (kd.declined || 'Got it, thanks!') : kd.calendarGone, written: false };
  }
  if (calendar.labels.includes('kids') && !calendar.personName?.trim()) {
    await prisma.nativeCalendar.update({ where: { id: calendar.id }, data: { personName: pending.name } });
    return {
      text: fillHtml(kd.confirmedFamcal || '{calendar} is now {name}\'s calendar', { calendar: calendar.name, name: pending.name }),
      written: true,
    };
  }
  await prisma.nativeCalendar.update({ where: { id: calendar.id }, data: { rules: [ruleText] } });
  return {
    text: fillHtml(kd.confirmed || 'Added a rule to {calendar}: "{name} is my child"', { calendar: calendar.name, name: pending.name }),
    written: true,
  };
}
