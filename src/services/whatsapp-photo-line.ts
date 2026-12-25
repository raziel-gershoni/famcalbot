/**
 * A photo or a PDF sent to the bot on WhatsApp gets one line: they are read on Telegram, not in this chat, with the link
 * that opens the bot there or connects it (spec docs/superpowers/specs/2026-12-25-whatsapp-typed-events-design.md §3).
 * At most once in 10 minutes a person, so an album gets one line. It answers the person's own message, so it is not paused.
 */

import { redis } from '../utils/redis';
import { REDIS_KEYS } from '../config/redis-keys';
import { DEFAULT_BOT_USERNAME } from '../lib/gate-links';
import { getBotMessages } from '../lib/bot-messages';
import { captureError } from '../lib/error-capture';
import { errorKindForLog } from '../lib/log-safe';
import { isIdentifierBlocked, isUserSuspended } from '../lib/user-moderation';
import type { UserConfig } from '../types';
import { getWhatsAppService } from './messaging/factory';
import { isInOnboarding } from './whatsapp-onboarding';

const PHOTO_LINE_GAP_SECONDS = 10 * 60;

/** Whether the line may go out now, marking it sent. Without Redis it goes out: one more line costs less than no answer. */
async function claimLine(userId: number): Promise<boolean> {
  try {
    return (await redis.set(REDIS_KEYS.waPhotoLine(userId), '1', { nx: true, ex: PHOTO_LINE_GAP_SECONDS })) === 'OK';
  } catch (error) {
    console.warn(`[wa-photo] user ${userId}: whether the line went out lately could not be checked (${errorKindForLog(error)}); sending it`);
    captureError(error, 'wa-photo-line-gap', { user_id: userId }, 'warning');
    return true;
  }
}

/**
 * Answers a photo or a document from `user`, whose message came from the id `from`, with the number its contact names.
 * Nothing for a suspended or blocked person, or one still in the first-run questions. Never throws.
 */
export async function answerPhotoOnWhatsApp(user: UserConfig, from: string, contactPhone: string | null): Promise<void> {
  const tag = `[wa-photo] user ${user.id}:`;
  try {
    const whatsappPhone = contactPhone ?? user.whatsappPhone;
    if (isUserSuspended(user) || (whatsappPhone && await isIdentifierBlocked({ whatsappPhone }))) {
      console.log(`${tag} suspended or blocked; no answer`);
      return;
    }
    if (await isInOnboarding(from)) {
      console.log(`${tag} in the first-run questions; no answer`);
      return;
    }
    if (!(await claimLine(user.id))) {
      console.log(`${tag} the line went out in the last ${PHOTO_LINE_GAP_SECONDS / 60} minutes`);
      return;
    }
    const { whatsapp } = await getBotMessages(user.language || 'en');
    await getWhatsAppService().sendMessage(from, whatsapp.photoOnTelegram, {
      whatsappUrlButton: { text: whatsapp.photoButton, url: `https://t.me/${process.env.TELEGRAM_BOT_USERNAME || DEFAULT_BOT_USERNAME}?start=connect` },
    });
    console.log(`${tag} the line about photos sent`);
  } catch (error) {
    console.error(`${tag} the line about photos could not be sent (${errorKindForLog(error)})`);
    captureError(error, 'wa-photo-line', { user_id: user.id }, 'warning');
  }
}
