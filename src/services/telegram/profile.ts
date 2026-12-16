// The bot's Telegram profile (rebrand spec 2026-12-16 "Bot identity"): its display name, short description and
// description per language come from the catalogue (bot.profile in messages/), set through the Bot API at the process's
// start in production. The default (no language_code) carries the English texts; a language gets a dedicated text only
// where its own differs from the default (else none, so it shows the default): fewer setMyName calls, which Telegram
// limits tightly. Each field is read first and set only when it differs, so a restart sets nothing twice. A 429 skips the
// rest of that field (the others go on) and schedules one retry after Telegram's wait. The photo and the Main Mini App
// URL are BotFather's.

import type { Api } from 'node-telegram-bot-api';
import { getBotMessages } from '../../lib/bot-messages';
import { captureError } from '../../lib/error-capture';
import { telegramErrorInfo } from '../../lib/telegram-errors';
import { getBot } from './bot';

export type ProfileApi = Pick<Api, 'getMyName' | 'setMyName' | 'getMyShortDescription' | 'setMyShortDescription' | 'getMyDescription' | 'setMyDescription'>;

type Lang = 'en' | 'he' | 'ru';
type Field = 'name' | 'shortDescription' | 'description';
type Texts = Record<Field, string>;
type LangParam = { language_code?: string };

/** The default first (English, for every language with no text of its own), then each language's own. */
const TARGETS: (Lang | null)[] = [null, 'he', 'ru', 'en'];

/** One profile field: how it is read and written through the Bot API. */
const FIELDS: { field: Field; get: (api: ProfileApi, lang: LangParam) => Promise<string>; set: (api: ProfileApi, value: string, lang: LangParam) => Promise<unknown> }[] = [
  { field: 'name', get: async (api, lang) => (await api.getMyName(lang)).name, set: (api, name, lang) => api.setMyName({ name, ...lang }) },
  { field: 'shortDescription', get: async (api, lang) => (await api.getMyShortDescription(lang)).short_description, set: (api, short_description, lang) => api.setMyShortDescription({ short_description, ...lang }) },
  { field: 'description', get: async (api, lang) => (await api.getMyDescription(lang)).description, set: (api, description, lang) => api.setMyDescription({ description, ...lang }) },
];

/** Telegram's wait when a 429 gives none. */
const DEFAULT_WAIT_MS = 60_000;

const state = { retryPending: false };

export interface ProfileSyncOptions {
  /** Runs `run` after `ms` (default: an unref'd timer, so a pending retry never keeps the process up). */
  retryLater?: (run: () => void, ms: number) => void;
}

/** Brings the bot's name and descriptions in every language to the catalogue's. Never throws. */
export async function syncBotProfile(api: ProfileApi = getBot(), opts: ProfileSyncOptions = {}): Promise<void> {
  let texts: Record<Lang, Texts>;
  try {
    const [en, he, ru] = await Promise.all((['en', 'he', 'ru'] as Lang[]).map(async (l) => (await getBotMessages(l)).profile as Texts));
    texts = { en, he, ru };
  } catch (error) {
    console.error('[bot-profile] the catalogue could not be read:', error);
    captureError(error, 'bot-profile');
    return;
  }

  let waitMs = 0;
  for (const f of FIELDS) {
    for (const target of TARGETS) {
      const label = target ?? 'default';
      const lang: LangParam = target ? { language_code: target } : {};
      const fallback = texts.en[f.field];
      // A language whose text is the default's has none of its own: it shows the default
      const wanted = target === null ? fallback : texts[target][f.field] === fallback ? '' : texts[target][f.field];
      try {
        const current = await f.get(api, lang);
        // An empty answer is "no text of its own"; an API that answers with the default's text instead means the same
        if (current === wanted || (wanted === '' && current === fallback)) {
          console.log(`[bot-profile] ${f.field} ${label}: same`);
          continue;
        }
        await f.set(api, wanted, lang);
        console.log(`[bot-profile] ${f.field} ${label}: set`);
      } catch (error) {
        const info = telegramErrorInfo(error);
        if (info?.kind === 'refused' && info.status === 429) {
          const ms = info.retryAfterMs ?? DEFAULT_WAIT_MS;
          waitMs = Math.max(waitMs, ms);
          console.warn(`[bot-profile] ${f.field} ${label}: Telegram answered 429 (retry after ${ms} ms); the rest of ${f.field} waits for the retry`);
          break;
        }
        console.error(`[bot-profile] ${f.field} ${label}: failed`, error);
        captureError(error, 'bot-profile', { field: f.field, language: label }, 'warning');
      }
    }
  }

  if (waitMs > 0 && !state.retryPending) {
    state.retryPending = true;
    const later = opts.retryLater ?? ((run: () => void, ms: number) => void setTimeout(run, ms).unref());
    later(() => {
      state.retryPending = false;
      void syncBotProfile(api, opts);
    }, waitMs);
  }
}
