/**
 * The notice that a way into the account was added (web sign-in spec §2.10, web sign-up spec 2026-11-03 §2.11): a
 * Google or email way added in Settings, the calendar's Google account used for the first time (§2.17), the ways a
 * Join brought in (each one named: the proved way and any other the merge moved), or Telegram connected to an account
 * made on famcal.bot. So a stolen session can't add a way quietly, it goes to the ways that were there BEFORE the
 * change, never to one just added:
 * - an account with Telegram: its chat, as in 6b;
 * - one with WhatsApp alone (the phone, else the BSUID): there while its 24-hour window is open (whatsAppOrEmail), since
 *   Meta refuses free text outside it; with the window closed, a country Meta refuses (130497) or a refused send, by
 *   email. Never a template. A person in such a country with no address to email is tried on WhatsApp all the same;
 * - an account with no chat (hasChat, src/lib/has-chat.ts), and every Telegram connect (the chat is the new way): by
 *   email.
 * The email goes to the account's email way, else to its Google way's address, never the way of the kind just added
 * (sendNoticeEmail, with the notices' own budget: 3 a day per account, then 10 a day in all).
 * A Google or email notice names the way with the address masked (maskEmail) and says where to remove it; Telegram
 * can't be removed in Settings, so its notice says to write to privacy@famcal.bot.
 *
 * It is the answer to the person's own action, so the Shabbat pause doesn't hold it (CLAUDE.md; scripts/smoke-pause.ts
 * lists this file and email-send.ts as NOT_PAUSED). A notice that can't go out (no address to send to, the account's or
 * the day's notices spent, the mail or Telegram refused) is a security event: one `[signin-notice] SECURITY:` line and a
 * captured warning. It never throws: the way is made either way. No log line holds an address. It answers where the notice
 * went (SignInNoticeRoute), and Settings says that and nothing more.
 */

import enMessages from '../../../messages/en.json';
import heMessages from '../../../messages/he.json';
import ruMessages from '../../../messages/ru.json';
import { captureError } from '../../lib/error-capture';
import { hasChat } from '../../lib/has-chat';
import { SafeSignInError, safeErrorSummary } from './safe-error';
import { normalizeLocale, type Locale } from '../../utils/locale';
import { getWhatsAppChatId } from '../user-service';
import { getWhatsAppService } from '../messaging';
import { whatsAppCountryBlocked } from '../messaging/whatsapp-country-block';
import { noteWhatsAppSent } from '../messaging/whatsapp-undelivered';
import { whatsAppOrEmail } from '../messaging/whatsapp-window';
import { whatsappErrorCode } from '../../lib/delivery-errors';
import type { UserConfig } from '../../types';
import { maskEmail } from './email-address';
import { sendNoticeEmail, type NoticeRefusal } from './email-send';
import { noticeAddress, type IdentityKind } from './identities';

export type SignInNoticeEvent =
  | {
      kind: IdentityKind;
      /** The way's address, as stored; the notice shows it masked */
      address: string;
      /** added: from Settings; calendar: the first sign-in with the calendar's Google account */
      via: 'added' | 'calendar';
    }
  | {
      /** The way the person proved, which the Join brought in */
      kind: IdentityKind;
      address: string;
      via: 'joined';
      /** The other ways T gained with it (mergePlan's ways beyond the proved one): the notice names each of them too */
      also: Array<{ kind: IdentityKind; address: string }>;
    }
  | { kind: 'telegram'; via: 'connected' };

/** Where the notice went: a chat that took it, an email, or nowhere (refused, or nothing to send it to). */
export type SignInNoticeRoute = 'telegram' | 'whatsapp' | 'email' | 'none';

type NoticeCopy = typeof enMessages.signinNotice;
const WORDS: Record<Locale, NoticeCopy> = {
  en: enMessages.signinNotice,
  he: heMessages.signinNotice,
  ru: ruMessages.signinNotice,
};

/** The ways the event adds to the account: the notice must not go to any of them, and names each one. */
function gainedWays(event: SignInNoticeEvent): Array<{ kind: IdentityKind; address: string }> {
  if (event.kind === 'telegram') return [];
  return [{ kind: event.kind, address: event.address }, ...(event.via === 'joined' ? event.also : [])];
}

/** The notice's text in the person's language. */
function noticeText(copy: NoticeCopy, event: SignInNoticeEvent): string {
  if (event.kind === 'telegram') return copy.telegramConnected;
  if (event.via === 'joined') {
    // One way of each kind per account: a Join that brought both names both
    const ways = gainedWays(event);
    const google = ways.find(w => w.kind === 'google');
    const email = ways.find(w => w.kind === 'email');
    if (google && email) return copy.joinedBoth.replace('{google}', maskEmail(google.address)).replace('{email}', maskEmail(email.address));
  }
  const template = event.via === 'calendar' ? copy.calendarGoogle
    : event.via === 'joined' ? (event.kind === 'google' ? copy.joinedGoogle : copy.joinedEmail)
    : event.kind === 'google' ? copy.addedGoogle : copy.addedEmail;
  return template.replace('{address}', maskEmail(event.address));
}

/** Each refusal of the notices' budget, as the SECURITY line says it. */
const REFUSED: Record<NoticeRefusal, string> = {
  'notice-account-day': "the account's notices are spent",
  'notice-budget': "the day's notices are spent",
  'store-down': "the notices' count could not be read",
};

/** A notice that did not go out: the security line and a captured warning, with the user id and why only. */
function dropped(user: UserConfig, what: string, why: string): 'none' {
  console.error(`[signin-notice] SECURITY: notice for user ${user.id} not sent (${why})`);
  captureError(new SafeSignInError(`signin-notice not sent: ${why}`), 'signin-notice', { user_id: user.id, purpose: what }, 'warning');
  return 'none';
}

/**
 * The notice in the person's WhatsApp chat: true once WhatsApp took it. False when it would not arrive (the window is
 * closed, or Meta refuses the country and it `canEmail`: with no address, the try costs one refusal at worst) and when
 * WhatsApp refused it (logged and captured): the caller emails it.
 */
async function sentOnWhatsApp(user: UserConfig, chatId: string, text: string, what: string, canEmail: boolean): Promise<boolean> {
  if (canEmail && (await whatsAppCountryBlocked(user.id, 'sign-in notice'))) return false;
  if (!(await whatsAppOrEmail(user.id, 'sign-in notice'))) return false;
  try {
    await noteWhatsAppSent(user.id, await getWhatsAppService().sendMessage(chatId, text));
  } catch (error) {
    const why = String(whatsappErrorCode(error) ?? safeErrorSummary(error));
    console.error(`[signin-notice] user ${user.id}: WhatsApp refused the ${what} notice (${why}); by email instead`);
    captureError(new SafeSignInError(`signin-notice refused by WhatsApp: ${why}`), 'signin-notice', { user_id: user.id, purpose: what }, 'warning');
    return false;
  }
  console.log(`[signin-notice] user ${user.id}: the ${what} notice was sent on WhatsApp`);
  return true;
}

export async function sendSignInNotice(user: UserConfig, event: SignInNoticeEvent): Promise<SignInNoticeRoute> {
  const what = `${event.kind} (${event.via})`;
  try {
    const copy = WORDS[normalizeLocale(user.language)];
    const text = noticeText(copy, event);
    // The account's email way, else its Google way's address, never a kind just added
    const addressBefore = () => noticeAddress(user.id, gainedWays(event).map(w => w.kind));
    let to: Awaited<ReturnType<typeof noticeAddress>> | undefined;

    // The chat, when it was there before: never for a Telegram connect, whose chat is the way just added
    if (event.kind !== 'telegram' && hasChat(user)) {
      if (user.telegramId) {
        // Loaded here, as google-connect.ts does: the bot module pulls in the whole Telegram client
        const { getMessagingService } = await import('../telegram/bot');
        await getMessagingService().sendMessage(user.telegramId, text);
        console.log(`[signin-notice] user ${user.id}: the ${what} notice was sent on Telegram`);
        return 'telegram';
      }
      // hasChat without Telegram is WhatsApp: the phone, else the BSUID
      const chatId = getWhatsAppChatId(user);
      if (chatId) {
        to = await addressBefore();
        if (await sentOnWhatsApp(user, chatId, text, what, to !== null)) return 'whatsapp';
      }
    }

    // No chat before, or WhatsApp can't carry it
    if (to === undefined) to = await addressBefore();
    if (!to) return dropped(user, what, 'no address to send it to');
    const subject = event.kind === 'telegram' ? copy.emailSubjectTelegram : copy.emailSubject;
    const outcome = await sendNoticeEmail({ to: to.address, locale: user.language, subject, lines: [text, copy.emailWhy], userId: user.id });
    if (outcome !== 'sent') return dropped(user, what, REFUSED[outcome]);
    console.log(`[signin-notice] user ${user.id}: the ${what} notice was emailed to the ${to.kind} way`);
    return 'email';
  } catch (error) {
    return dropped(user, what, safeErrorSummary(error));
  }
}
