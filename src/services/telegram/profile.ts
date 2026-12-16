// The bot's Telegram profile (rebrand spec 2026-12-16 "Bot identity"): its display name, short description and
// description per language come from the catalogue (bot.profile in messages/), set through the Bot API at the process's
// start. Each field is read first and set only when Telegram's value differs, so a restart sets nothing twice. The
// default (no language_code, shown for any other language) takes the English values. A 429 ends the run: the next
// process start tries again. The photo and the Main Mini App URL are BotFather's.

import type { Api } from 'node-telegram-bot-api';
import { getBotMessages } from '../../lib/bot-messages';
import { captureError } from '../../lib/error-capture';
import { telegramErrorInfo } from '../../lib/telegram-errors';
import { getBot } from './bot';

export type ProfileApi = Pick<Api, 'getMyName' | 'setMyName' | 'getMyShortDescription' | 'setMyShortDescription' | 'getMyDescription' | 'setMyDescription'>;

interface ProfileTexts {
  name: string;
  shortDescription: string;
  description: string;
}

/** The languages with their own profile, then the default (no language_code), which shows the English texts. */
const TARGETS: { code: 'en' | 'he' | 'ru' | null; texts: 'en' | 'he' | 'ru' }[] = [
  { code: 'en', texts: 'en' },
  { code: 'he', texts: 'he' },
  { code: 'ru', texts: 'ru' },
  { code: null, texts: 'en' },
];

/** One profile field: how it is read and written through the Bot API. */
const FIELDS: { field: keyof ProfileTexts; get: (api: ProfileApi, lang: { language_code?: string }) => Promise<string>; set: (api: ProfileApi, value: string, lang: { language_code?: string }) => Promise<unknown> }[] = [
  { field: 'name', get: async (api, lang) => (await api.getMyName(lang)).name, set: (api, name, lang) => api.setMyName({ name, ...lang }) },
  { field: 'shortDescription', get: async (api, lang) => (await api.getMyShortDescription(lang)).short_description, set: (api, short_description, lang) => api.setMyShortDescription({ short_description, ...lang }) },
  { field: 'description', get: async (api, lang) => (await api.getMyDescription(lang)).description, set: (api, description, lang) => api.setMyDescription({ description, ...lang }) },
];

/** Brings the bot's name and descriptions in every language to the catalogue's. Never throws. */
export async function syncBotProfile(api: ProfileApi = getBot()): Promise<void> {
  for (const target of TARGETS) {
    const label = target.code ?? 'default';
    const lang = target.code ? { language_code: target.code } : {};
    let texts: ProfileTexts;
    try {
      texts = (await getBotMessages(target.texts)).profile as ProfileTexts;
    } catch (error) {
      console.error(`[bot-profile] ${label}: the catalogue could not be read:`, error);
      captureError(error, 'bot-profile', { language: label });
      continue;
    }
    for (const f of FIELDS) {
      try {
        if ((await f.get(api, lang)) === texts[f.field]) {
          console.log(`[bot-profile] ${f.field} ${label}: same`);
          continue;
        }
        await f.set(api, texts[f.field], lang);
        console.log(`[bot-profile] ${f.field} ${label}: set`);
      } catch (error) {
        const info = telegramErrorInfo(error);
        if (info?.kind === 'refused' && info.status === 429) {
          console.warn(`[bot-profile] ${f.field} ${label}: Telegram answered 429 (retry after ${info.retryAfterMs ?? '?'} ms); the rest waits for the next start`);
          return;
        }
        console.error(`[bot-profile] ${f.field} ${label}: failed`, error);
        captureError(error, 'bot-profile', { field: f.field, language: label }, 'warning');
      }
    }
  }
}
