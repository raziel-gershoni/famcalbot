import { Api, InputFile, type TransportOptions } from 'node-telegram-bot-api';
import { IMessagingService, getTelegramService } from '../messaging';
import { menuButtonFor } from './menu-button';
import { rememberConnectFailures } from '../../lib/connect-failures';
import { connectionFailureCode, connectionNeverOpened } from '../../lib/telegram-errors';
import { retryWithBackoff } from '../../utils/fetch-retry';

let bot: Api | null = null;
let messagingService: IMessagingService | null = null;

/**
 * The one Bot API client's options. The library's own retries would send a message twice when an answer is lost, and
 * its 5-minute timeout would be one of our own: both off (CLAUDE.md, the third-party retry rule). What is asked again is
 * RetryingApi's to say.
 */
export const TELEGRAM_API_OPTIONS = { maxRetries: 0, timeoutMs: 0 } as const;

export { menuButtonLabel } from './menu-button';

/**
 * Set per-user menu button with localized text. Opens the dashboard webapp
 * in the user's preferred language.
 *
 * Android Telegram requires this to actually succeed for the button to
 * render — there's no fallback rendering like iOS has when the call fails.
 * Errors used to be swallowed with console.error only; now they're routed
 * to Sentry via captureError so silent regressions become visible.
 * `userId` is the account's id, for the log lines only.
 */
export async function setUserMenuButton(telegramId: number, locale: string, userId: number): Promise<void> {
  const botInstance = getBot();

  try {
    await botInstance.setChatMenuButton({
      chat_id: telegramId,
      menu_button: await menuButtonFor(telegramId, locale),
    });
    console.log(`✅ Menu button set for user ${userId} (${locale})`);
  } catch (error) {
    console.error(`❌ Failed to set menu button for user ${userId}:`, error);
    const { captureError } = await import('../../lib/error-capture');
    captureError(error, 'set-menu-button-per-user', { user_id: userId, locale }, 'warning');
  }
}

/** Calls the next one replaces: asked again late, a typing indicator or a streamed draft would land over the answer. */
const REPLACED_BY_THE_NEXT: ReadonlySet<string> = new Set(['sendChatAction', 'sendMessageDraft']);

/** True when the call uploads a one-time stream, at any depth: its first attempt used it up, so it can't be sent again whole. */
function hasOneTimeStream(value: unknown): boolean {
  if (value instanceof InputFile) return value.data instanceof ReadableStream;
  return typeof value === 'object' && value !== null && Object.values(value).some(hasOneTimeStream);
}

/**
 * The library's client with the app's one retry, in the one method every call goes through: a connection that never got
 * ready (connectionNeverOpened) is asked again, since Telegram got nothing. Any other failure may have been sent and is
 * thrown as it came. Each attempt encodes the request anew, so a file (fromPath reopens it) or a buffer goes whole.
 */
class RetryingApi extends Api {
  protected override request<R>(method: string, params?: Record<string, unknown>, signal?: AbortSignal): Promise<R> {
    return retryWithBackoff(() => super.request<R>(method, params, signal), {
      label: '[telegram]',
      // Only a connection that never got ready is asked again, so only that is ever said here
      describeError: error => `${method}: the connection never got ready (${connectionFailureCode(error)})`,
      retryable: error => {
        if (REPLACED_BY_THE_NEXT.has(method) || !connectionNeverOpened(error)) return { retry: false };
        if (!hasOneTimeStream(params)) return { retry: true };
        console.warn(`[telegram] ${method}: the connection never got ready, but the upload is a one-time stream, so it is not asked again`);
        return { retry: false };
      },
      onGiveUp: (_error, { retried, why }) => {
        // The caller logs the failure itself; this line only says that asking again did not help
        if (retried > 0) console.warn(`[telegram] ${method}: ${why}`);
      },
    });
  }
}

/** Builds the Bot API client. Only getBot() does in the app; the options are the smokes' (a recording fetch, a local listener). */
export function createTelegramApi(token: string, options: Pick<TransportOptions, 'apiRoot' | 'fetch'> = {}): Api {
  // Before the client's first request: a failure nobody listened for cannot be told from one after sending
  rememberConnectFailures();
  return new RetryingApi(token, { ...options, ...TELEGRAM_API_OPTIONS });
}

/** The Bot API client (webhook mode: Telegram's updates come to app/api/webhook, never by polling). */
export function getBot(): Api {
  if (bot) {
    return bot;
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN is not set');
  }

  bot = createTelegramApi(token);
  return bot;
}

/**
 * Get or create messaging service instance
 */
export function getMessagingService(): IMessagingService {
  if (!messagingService) {
    const botInstance = getBot();
    messagingService = getTelegramService(botInstance);
  }
  return messagingService;
}
