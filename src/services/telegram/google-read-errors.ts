import { MessageFormat, type IMessagingService } from '../messaging';
import type { StreamMessageHandle } from '../messaging/types';
import { getBotMessages } from '../../lib/bot-messages';
import type { UserConfig } from '../../types';

/**
 * The answers to Google's failures, shared by the on-demand daily summary, /week and
 * /nextweek (Ruling R14: one copy, so they cannot drift):
 * - a dead token or missing permissions get the token / scopes texts and an admin warning.
 *   The token is kept: a cleared one made a FamCal user's Google choices stale relics
 *   (liveGoogleChoices), while a kept one keeps answering 'scopes' until a reconnect replaces it;
 * - an outage (R13), after the reader's quick retry, gets "couldn't reach Google Calendar"
 *   with no admin notice; an open draft collapses into the answer.
 * Returns false for anything else, so the pipeline's own error text and admin notice apply.
 */
export async function answerGoogleReadError(
  error: Error,
  ctx: {
    chatId: number | string;
    user: UserConfig;
    userLanguage: string;
    messagingService: IMessagingService;
    streamHandle?: StreamMessageHandle;
    /**
     * A scheduled WhatsApp summary whose person already heard of this outage (User.googleReconnectWaNotifiedAt): the
     * token and scopes texts are not sent again, while the log line and the admin warning go as always.
     */
    skipReconnectText?: boolean;
  }
): Promise<boolean> {
  const { chatId, user, userLanguage, messagingService, streamHandle, skipReconnectText } = ctx;

  // An open draft ("Looking at the week ahead...") turns into the answer, so no stage message
  // is left above it; without a draft the answer is a new message.
  const sendOrCancelDraft = async (text: string) => {
    if (streamHandle) {
      await streamHandle.cancel(text, { format: MessageFormat.HTML });
    } else {
      await messagingService.sendMessage(chatId, text, { format: MessageFormat.HTML });
    }
  };

  if (error.message === 'GOOGLE_INSUFFICIENT_SCOPES') {
    const t = await getBotMessages(userLanguage);
    const scopesMessage = `${t.insufficientScopes.title}\n\n${t.insufficientScopes.message}`;
    if (!skipReconnectText) await sendOrCancelDraft(scopesMessage);
    console.warn(`[GoogleRead] user ${user.id}: the Google token lacks permissions; token kept, asked to reconnect`);

    const { notifyAdminWarning } = await import('../../utils/error-notifier');
    await notifyAdminWarning(
      'Insufficient Scopes',
      `User ${user.id} has a token with insufficient scopes. Token kept, awaiting re-authorization.`
    );
    return true;
  }

  if (error.message === 'GOOGLE_TOKEN_EXPIRED') {
    const t = await getBotMessages(userLanguage);
    const expiredMessage = `${t.tokenExpired.title}\n\n${t.tokenExpired.message}`;
    if (!skipReconnectText) await sendOrCancelDraft(expiredMessage);

    const { notifyAdminWarning } = await import('../../utils/error-notifier');
    await notifyAdminWarning(
      'Token Expired',
      `User ${user.id} needs to refresh their Google Calendar token`
    );
    return true;
  }

  // Ruling R13: Google couldn't be reached, even after the reader's quick retry. It isn't
  // the user's token, so they're told to try again in a minute, and no admin is paged.
  if (error.message === 'GOOGLE_FETCH_FAILED') {
    const t = await getBotMessages(userLanguage);
    const unreachable: string = t.errors.googleUnreachable;
    await sendOrCancelDraft(unreachable);
    return true;
  }

  return false;
}
