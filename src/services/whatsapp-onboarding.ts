/**
 * WhatsApp Conversational Onboarding
 * Simple state machine for basic setup (language) via WhatsApp messages, ending with the "Address me as" question.
 * Complex flows (Google OAuth, calendar selection) redirect to web app via magic link.
 */

import { redis } from '../utils/redis';
import { REDIS_KEYS } from '../config/redis-keys';
import { updateUserById } from './user-service';
import { generateMagicLink } from './magic-link';
import { getWhatsAppService } from './messaging';
import { whatsAppIdHash } from './messaging/whatsapp-undelivered';
import { UserConfig } from '../types';
import { captureError } from '../lib/error-capture';
import { errorKindForLog } from '../lib/log-safe';
import { sendAddressQuestionWhatsApp } from './address-choice';


const ONBOARD_TTL = 3600; // 1 hour
/** As long as Meta delivers again a message it got no 200 for. */
const NEW_PERSON_SECONDS = 7 * 24 * 60 * 60;
/** How long a person whose language question failed has to write again and be asked. */
const ASK_NEXT_TIME_SECONDS = 7 * 24 * 60 * 60;

type OnboardStep = 'language' | 'done';

interface OnboardState {
  step: OnboardStep;
  userId: number;
}

function newPersonFailed(what: string, error: unknown): void {
  console.error(`[WhatsApp] Could not ${what} (${errorKindForLog(error)})`);
  captureError(error, 'wa-new-person', {}, 'warning');
}

/**
 * A message is about to make its sender's account. Written down before the account is, because a process killed between
 * the account and the end of the welcome leaves a delivery that finds someone it takes for an old user. Never throws.
 */
export async function noteNewPerson(messageId: string | undefined): Promise<void> {
  if (!messageId) return;
  try {
    await redis.set(REDIS_KEYS.waNewPerson(whatsAppIdHash(messageId)), '1', { ex: NEW_PERSON_SECONDS });
  } catch (error) {
    newPersonFailed('write down that a person is new; a run killed now leaves them with no welcome', error);
  }
}

/** Whether this message made its sender's account and their onboarding never began. When Redis cannot say, no. */
export async function isNewPersonsMessage(messageId: string | undefined): Promise<boolean> {
  if (!messageId) return false;
  try {
    return (await redis.get(REDIS_KEYS.waNewPerson(whatsAppIdHash(messageId)))) !== null;
  } catch (error) {
    newPersonFailed('read whether a person is new; read as not', error);
    return false;
  }
}

/** The new person was welcomed and asked for their language. Never throws. */
export async function newPersonWelcomed(messageId: string | undefined): Promise<void> {
  if (!messageId) return;
  try {
    await redis.del(REDIS_KEYS.waNewPerson(whatsAppIdHash(messageId)));
  } catch (error) {
    newPersonFailed('write down that a new person was welcomed', error);
  }
}

/**
 * Start onboarding for a new WhatsApp user
 */
export async function startOnboarding(phone: string, user: UserConfig): Promise<void> {
  const state: OnboardState = { step: 'language', userId: user.id };
  await redis.set(REDIS_KEYS.waOnboard(phone), JSON.stringify(state), { ex: ONBOARD_TTL });

  const waService = getWhatsAppService();
  await waService.sendMessage(phone,
    'Choose your language / בחירת שפה / Выберите язык', {
      whatsappButtons: [
        { id: 'lang_en', title: 'English' },
        { id: 'lang_he', title: 'עברית' },
        { id: 'lang_ru', title: 'Русский' },
      ],
    }
  );
}

/**
 * The welcome or the language question failed, and the message it answered is not handled again: the person's next one asks
 * for the language, within the week. Never throws.
 */
export async function askLanguageNextTime(phone: string, user: UserConfig): Promise<void> {
  const state: OnboardState = { step: 'language', userId: user.id };
  try {
    await redis.set(REDIS_KEYS.waOnboard(phone), JSON.stringify(state), { ex: ASK_NEXT_TIME_SECONDS });
  } catch (error) {
    newPersonFailed('keep the onboarding of a new person; they are not asked for their language', error);
  }
}

/**
 * Check if user is in onboarding flow. When Redis cannot say, no: their message is then read as anyone's, not dropped.
 */
export async function isInOnboarding(phone: string): Promise<boolean> {
  try {
    const state = await redis.get<string>(REDIS_KEYS.waOnboard(phone));
    return state !== null;
  } catch (error) {
    console.error(`[WhatsApp] Could not read whether a person is in onboarding (${errorKindForLog(error)}); read as not`);
    captureError(error, 'wa-onboarding', {}, 'warning');
    return false;
  }
}

/**
 * Handle a message during onboarding
 * Returns true if the message was handled by onboarding, false if it should be routed to normal commands
 */
export async function handleOnboardingMessage(phone: string, text: string): Promise<boolean> {
  const raw = await redis.get<string>(REDIS_KEYS.waOnboard(phone));
  if (!raw) return false;

  let state: OnboardState;
  try {
    // Upstash may return already-parsed object or raw string
    state = typeof raw === 'string' ? JSON.parse(raw) : raw as unknown as OnboardState;
  } catch (e) {
    captureError(e, 'wa-onboarding', {}, 'warning');
    await redis.del(REDIS_KEYS.waOnboard(phone));
    return false;
  }

  const waService = getWhatsAppService();

  if (state.step === 'language') {
    const input = text.trim();
    let language: string | null = null;

    if (input === 'lang_en' || input === '1' || input.toLowerCase() === 'english' || input.toLowerCase() === 'en') {
      language = 'en';
    } else if (input === 'lang_he' || input === '2' || input === 'עברית' || input.toLowerCase() === 'he') {
      language = 'he';
    } else if (input === 'lang_ru' || input === '3' || input.toLowerCase() === 'русский' || input.toLowerCase() === 'ru') {
      language = 'ru';
    }

    if (!language) {
      await waService.sendMessage(phone,
        'Choose your language / בחירת שפה / Выберите язык', {
          whatsappButtons: [
            { id: 'lang_en', title: 'English' },
            { id: 'lang_he', title: 'עברית' },
            { id: 'lang_ru', title: 'Русский' },
          ],
        }
      );
      return true;
    }

    // Load localized onboarding messages from i18n
    const { default: messages } = await import(`@/messages/${language}.json`);
    const t = messages.bot.onboarding;

    // Update user language
    await updateUserById(state.userId, { language });

    // The language is saved: each step from here on is on its own, so the last question is asked whatever the others did
    try {
      // Complete onboarding
      await redis.del(REDIS_KEYS.waOnboard(phone));
    } catch (error) {
      captureError(error, 'wa-onboarding-state', { user_id: state.userId }, 'warning');
    }

    // Message 1: Language confirmed + value prop
    try {
      await waService.sendMessage(phone, `${t.langConfirm}\n\n${t.valueProp}`);
    } catch (error) {
      captureError(error, 'wa-onboarding-confirm', { user_id: state.userId }, 'warning');
    }

    // Message 2: Sample summary + CTA with setup link
    try {
      const link = await generateMagicLink(state.userId, language);
      await waService.sendMessage(phone, `${t.sampleSummary}\n\n${t.ctaSetup}`, {
        whatsappUrlButton: {
          text: t.ctaButton,
          url: link,
        },
      });
    } catch (error) {
      captureError(error, 'wa-onboarding-setup', { user_id: state.userId }, 'warning');
    }

    // Message 3: "Address me as", the last one (address-choice.ts; the webhook reads the two buttons whenever they come)
    await sendAddressQuestionWhatsApp(phone, state.userId, language);
    return true;
  }

  // Unknown step, clear onboarding
  await redis.del(REDIS_KEYS.waOnboard(phone));
  return false;
}
