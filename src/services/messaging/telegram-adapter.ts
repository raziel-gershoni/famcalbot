/**
 * Telegram Messaging Adapter
 * Implements IMessagingService for Telegram platform
 */

import { Api, InputFile } from 'node-telegram-bot-api';
import { fromPath } from 'node-telegram-bot-api/node';
import type { InlineKeyboardMarkup, ReplyMarkup } from 'node-telegram-bot-api/types';
import {
  IMessagingService,
  MessagingPlatform,
  MessageFormat,
  MessageOptions,
  VoiceOptions,
  PhotoOptions,
  ParsedCommand,
  StreamMessageHandle,
  StreamMessageOptions,
} from './types';
import { captureError } from '../../lib/error-capture';
import { connectionNeverOpened, telegramErrorInfo, telegramRefusalSays } from '../../lib/telegram-errors';
import { retryWithBackoff, type RetryVerdict } from '../../utils/fetch-retry';
import { callerForLog } from '../../lib/log-safe';

/**
 * The one result answerGuestQuery posts in a chat the bot is not in (Bot API 10.0 Guest Mode): an article whose text is
 * the answer, with no link preview, and a url button where one is wanted (a web_app button is not allowed outside the
 * bot's own chat). Narrower than the library's InlineQueryResultArticle, which it satisfies.
 */
export interface GuestAnswerArticle {
  type: 'article';
  id: string;
  title: string;
  input_message_content: { message_text: string; link_preview_options: { is_disabled: true } };
  reply_markup?: { inline_keyboard: { text: string; url: string }[][] };
}

/** The article for an answer: the text as it is, the first line (64 characters at most) as its title, and an optional url button. */
export function guestAnswerArticle(text: string, button?: { text: string; url: string }): GuestAnswerArticle {
  return {
    type: 'article',
    id: 'a',
    title: Array.from(text.split('\n')[0]).slice(0, 64).join(''),
    input_message_content: { message_text: text, link_preview_options: { is_disabled: true } },
    ...(button ? { reply_markup: { inline_keyboard: [[{ text: button.text, url: button.url }]] } } : {}),
  };
}

/**
 * Whether a failed Bot API call is worth another attempt, for retryWithBackoff: no answer (EFETCH, which is also a 5xx
 * whose body is not Telegram's JSON, a gateway's page), a 429 (after the `retry_after` Telegram asks for) and a 5xx are;
 * every other refusal (a 400 "query already answered", a 403) is not. An answer under 500 that is not JSON (EPARSE, a
 * proxy's page) has no status in node-telegram-bot-api 2.x and is not retried (under 0.66 a proxy's HTML 429 was). Nor is
 * a connection that never opened: the client has asked that again itself (RetryingApi, telegram/bot.ts), and two loops
 * would multiply.
 */
export function telegramRetryVerdict(error: unknown): RetryVerdict {
  const info = telegramErrorInfo(error);
  if (info?.kind === 'no-answer') return { retry: !connectionNeverOpened(error) };
  if (info?.kind !== 'refused') return { retry: false };
  if (info.status === 429) return { retry: true, ...(info.retryAfterMs !== null ? { askedMs: info.retryAfterMs } : {}) };
  return { retry: info.status >= 500 };
}

// Telegram-side flush cadence for sendMessageDraft updates. Drafts are
// animated, so 250ms feels live without overwhelming the API.
const DRAFT_FLUSH_INTERVAL_MS = 250;
// Telegram drafts auto-dismiss at 30s. Finalize early to avoid losing text.
const DRAFT_SAFETY_GUARD_MS = 25_000;
// Telegram message size cap is 4096; the sanitizer can append up to ~50 chars
// of closing tags when many remain unclosed, so cap truncation lower.
const DRAFT_MAX_TEXT_CHARS = 4040;

// Tags Telegram parses in HTML mode. Anything else gets stripped during
// sanitization so it doesn't break the parse_mode pass.
const TG_HTML_TAGS = new Set([
  'b', 'strong',
  'i', 'em',
  'u', 'ins',
  's', 'strike', 'del',
  'tg-spoiler',
  'code',
  'pre',
  'blockquote',
  'a',
]);

/**
 * Make a streamed-mid-flight HTML buffer safe to send with parse_mode='HTML'.
 *
 * The LLM emits tokens like `<b>Hello wor` and Telegram rejects unclosed
 * tags with a 400. We:
 *   1. Strip any trailing partial tag (text ending in `<` or `<b` etc.)
 *   2. Strip any trailing partial HTML entity (`&am` waiting for `p;`)
 *   3. Append closing tags in reverse order for any opener still on the stack
 *
 * Stray `<` mid-text (e.g. the LLM writes `3 < 5` instead of `3 &lt; 5`) is
 * NOT fixed here — that would error in the buffered path too. Treating it as
 * out of scope for this helper.
 */
export function sanitizeStreamingHtml(text: string): string {
  // 1. Strip trailing partial tag.
  let cleaned = text.replace(/<[^>]*$/, '');
  // 2. Strip trailing partial entity reference.
  cleaned = cleaned.replace(/&[a-zA-Z#0-9]*$/, '');

  // 3. Walk the tag sequence and track unclosed openers.
  const openStack: string[] = [];
  const tagPattern = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g;
  let match: RegExpExecArray | null;
  while ((match = tagPattern.exec(cleaned)) !== null) {
    const isClosing = match[1] === '/';
    const tagName = match[2].toLowerCase();
    if (!TG_HTML_TAGS.has(tagName)) continue;
    if (isClosing) {
      const lastIdx = openStack.lastIndexOf(tagName);
      if (lastIdx !== -1) openStack.splice(lastIdx, 1);
    } else {
      openStack.push(tagName);
    }
  }

  let suffix = '';
  for (let i = openStack.length - 1; i >= 0; i--) {
    suffix += `</${openStack[i]}>`;
  }
  return cleaned + suffix;
}

export class TelegramAdapter implements IMessagingService {
  private bot: Api;

  constructor(bot: Api) {
    this.bot = bot;
  }

  async sendMessage(
    chatId: number | string,
    text: string,
    options?: MessageOptions
  ): Promise<number> {
    let parseMode: 'HTML' | 'Markdown' | undefined;
    if (options?.format === MessageFormat.HTML) {
      parseMode = 'HTML';
    } else if (options?.format === MessageFormat.MARKDOWN) {
      parseMode = 'Markdown';
    }

    // Reply markup (keyboards or force reply)
    let replyMarkup: ReplyMarkup | undefined;
    if (options?.forceReply) {
      replyMarkup = {
        force_reply: true,
        ...(options.inputPlaceholder && { input_field_placeholder: options.inputPlaceholder }),
      };
    } else if (options?.replyMarkup) {
      replyMarkup = options.replyMarkup;
    }

    const message = await this.bot.sendMessage({
      chat_id: chatId,
      text,
      ...(parseMode && { parse_mode: parseMode }),
      // Disable link preview
      ...(options?.disablePreview && { link_preview_options: { is_disabled: true } }),
      ...(replyMarkup && { reply_markup: replyMarkup }),
    });
    return message.message_id;
  }

  async updateMessage(
    chatId: number | string,
    messageId: number | string,
    text: string,
    options?: MessageOptions
  ): Promise<void> {
    let parseMode: 'HTML' | 'Markdown' | undefined;
    if (options?.format === MessageFormat.HTML) {
      parseMode = 'HTML';
    } else if (options?.format === MessageFormat.MARKDOWN) {
      parseMode = 'Markdown';
    }

    // Reply markup: an edit takes only an inline keyboard (any other kind cannot be shown in an edit, so it is dropped)
    let replyMarkup: InlineKeyboardMarkup | undefined;
    if (options?.replyMarkup) {
      if (options.replyMarkup.inline_keyboard) {
        replyMarkup = options.replyMarkup as InlineKeyboardMarkup;
      } else {
        console.warn(`[telegram] Dropped a reply markup that is not an inline keyboard from an edit of message ${messageId}`);
      }
    }

    try {
      await this.bot.editMessageText({
        chat_id: chatId,
        message_id: messageId as number,
        text,
        ...(parseMode && { parse_mode: parseMode }),
        // Disable link preview
        ...(options?.disablePreview && { link_preview_options: { is_disabled: true } }),
        ...(replyMarkup && { reply_markup: replyMarkup }),
      });
    } catch (error) {
      // Ignore "message is not modified" errors
      if (!telegramRefusalSays(error, 'message is not modified')) {
        throw error;
      }
    }
  }

  async deleteMessage(
    chatId: number | string,
    messageId: number | string
  ): Promise<void> {
    try {
      await this.bot.deleteMessage({ chat_id: chatId, message_id: messageId as number });
    } catch (error) {
      // Ignore deletion errors (message may already be deleted)
      console.warn('Failed to delete message:', error);
    }
  }

  async sendVoice(
    chatId: number | string,
    audioPath: string,
    options?: VoiceOptions
  ): Promise<void> {
    // fromPath names the part after the file (voice-….opus) and types it application/octet-stream, as before
    await this.bot.sendVoice({
      chat_id: chatId,
      voice: await fromPath(audioPath),
      ...(options?.caption && { caption: options.caption }),
      ...(options?.duration && { duration: options.duration }),
    });
  }

  async sendPhoto(
    chatId: number | string,
    photo: Buffer,
    options?: PhotoOptions
  ): Promise<number> {
    let parseMode: 'HTML' | 'Markdown' | undefined;
    if (options?.format === MessageFormat.HTML) {
      parseMode = 'HTML';
    } else if (options?.format === MessageFormat.MARKDOWN) {
      parseMode = 'Markdown';
    }

    const message = await this.bot.sendPhoto({
      chat_id: chatId,
      photo: new InputFile(photo, { filename: 'weather.png', contentType: 'image/png' }),
      ...(options?.caption && { caption: options.caption }),
      ...(parseMode && { parse_mode: parseMode }),
      ...(options?.replyMarkup && { reply_markup: options.replyMarkup }),
    });
    return message.message_id;
  }

  parseCommand(text: string): ParsedCommand | null {
    // Telegram commands start with /
    if (!text.startsWith('/')) {
      return null;
    }

    // Remove the leading /
    const withoutSlash = text.slice(1);

    // Split on first space to separate command from args
    const spaceIndex = withoutSlash.indexOf(' ');

    if (spaceIndex === -1) {
      // No arguments
      return {
        command: withoutSlash.toLowerCase(),
      };
    }

    // Has arguments
    return {
      command: withoutSlash.slice(0, spaceIndex).toLowerCase(),
      args: withoutSlash.slice(spaceIndex + 1).trim(),
    };
  }

  async sendTypingIndicator(chatId: number | string, _messageId?: string, typingType?: 'text' | 'audio' | 'photo'): Promise<void> {
    try {
      const action = typingType === 'audio' ? 'record_voice' : typingType === 'photo' ? 'upload_photo' : 'typing';
      await this.bot.sendChatAction({ chat_id: chatId, action });
    } catch {
      // Non-critical — ignore errors
    }
  }

  async answerCallbackQuery(queryId: string, text?: string): Promise<void> {
    await this.bot.answerCallbackQuery({ callback_query_id: queryId, ...(text ? { text } : {}) });
  }

  /**
   * Answer a guest query once (Guest Mode): the article is posted in the chat where the bot was mentioned, as the bot.
   * Retried through the one third-party loop (src/utils/fetch-retry.ts) on no answer, a 429 and a 5xx; throws the last
   * error. A retry after an answer that was lost on the way gets Telegram's "query already answered" 400.
   */
  async answerGuestQuery(guestQueryId: string, result: GuestAnswerArticle): Promise<void> {
    await retryWithBackoff(
      () => this.bot.answerGuestQuery({ guest_query_id: guestQueryId, result }),
      { label: '[ask] answerGuestQuery', retryable: telegramRetryVerdict },
    );
  }

  async streamMessage(
    chatId: number | string,
    options?: StreamMessageOptions
  ): Promise<StreamMessageHandle> {
    // Phase 1: send a regular sendMessage as the stage placeholder. We edit
    // it in place via editMessageText for each stage transition — drafts are
    // designed for actively-streaming content, not static service text.
    // Phase 2: the first pushDelta transitions us into draft mode for live
    // animated LLM streaming. We delete the placeholder and open a draft.
    let placeholderMessageId: number | string | null = null;
    let lastStageText: string | null = null;
    // The stage edits, one after the other. The final text waits for them: one the client asks again would land over it.
    let stageEdits: Promise<void> = Promise.resolve();
    try {
      const initialText = options?.initialPlaceholder ?? ' ';
      placeholderMessageId = await this.sendMessage(chatId, initialText, {
        format: MessageFormat.HTML,
      });
      lastStageText = initialText;
    } catch (error) {
      captureError(error, 'stream-message-placeholder-init', { chat_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
    }

    // Streaming-phase state (only initialized when pushDelta first fires).
    const draftId = (Date.now() & 0x7fffffff) || 1;
    let latestText = '';
    let lastSentText: string | null = null;
    let flushTimer: NodeJS.Timeout | null = null;
    let safetyTimer: NodeJS.Timeout | null = null;
    let streamingStarted = false;
    let finalized = false;
    let cancelled = false;
    // When the 25s safety guard fires, we send a real message to persist the
    // in-flight text before the ephemeral draft expires. finalize then edits
    // that message in place — so callers that depend on a stable messageId
    // (e.g. for share-button updates) keep working in the overrun case.
    let safetySentMessageId: number | string | null = null;
    let safetyInFlight: Promise<void> | null = null;

    const callSendMessageDraft = async (text: string): Promise<void> => {
      const truncated = text.slice(0, DRAFT_MAX_TEXT_CHARS);
      const safe = sanitizeStreamingHtml(truncated);
      // Drafts go only to private chats, whose ids are numbers
      await this.bot.sendMessageDraft({ chat_id: Number(chatId), draft_id: draftId, text: safe, parse_mode: 'HTML' });
    };

    const flush = async (): Promise<void> => {
      if (finalized || cancelled) return;
      if (latestText === lastSentText) return;
      const toSend = latestText;
      try {
        await callSendMessageDraft(toSend);
        lastSentText = toSend;
      } catch (error) {
        captureError(error, 'stream-message-draft-flush', { chat_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
      }
    };

    const teardownTimers = (): void => {
      if (flushTimer) {
        clearInterval(flushTimer);
        flushTimer = null;
      }
      if (safetyTimer) {
        clearTimeout(safetyTimer);
        safetyTimer = null;
      }
    };

    const startStreamingPhase = async (firstAccumulated: string): Promise<void> => {
      if (streamingStarted || finalized || cancelled) return;
      streamingStarted = true;
      latestText = firstAccumulated;

      // Delete the stage placeholder so the user only sees the active draft.
      if (placeholderMessageId !== null) {
        try {
          await this.deleteMessage(chatId, placeholderMessageId);
        } catch (error) {
          captureError(error, 'stream-message-placeholder-delete', { chat_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
        }
        placeholderMessageId = null;
      }

      try {
        await callSendMessageDraft(latestText);
        lastSentText = latestText;
      } catch (error) {
        captureError(error, 'stream-message-draft-init', { chat_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
      }

      flushTimer = setInterval(() => {
        void flush();
      }, DRAFT_FLUSH_INTERVAL_MS);

      safetyTimer = setTimeout(() => {
        if (finalized || cancelled) return;
        // Mark finalized BEFORE the async send to close the race window
        // with finalize() / cancel().
        finalized = true;
        teardownTimers();
        safetyInFlight = (async () => {
          try {
            const safeText = sanitizeStreamingHtml(latestText || ' ');
            safetySentMessageId = await this.sendMessage(chatId, safeText, {
              format: MessageFormat.HTML,
            });
          } catch (error) {
            captureError(error, 'stream-message-safety-finalize', { chat_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
          }
        })();
      }, DRAFT_SAFETY_GUARD_MS);
    };

    return {
      pushStage: (text: string) => {
        if (streamingStarted || finalized || cancelled) return;
        if (placeholderMessageId === null) return;
        if (text === lastStageText) return;
        const stageText = text;
        const messageId = placeholderMessageId;
        lastStageText = stageText;
        // Not awaited by the caller: editMessageText is best-effort, the next
        // stage or streaming transition can recover.
        stageEdits = stageEdits.then(async () => {
          if (streamingStarted || finalized || cancelled) return;
          await this.updateMessage(chatId, messageId, stageText, { format: MessageFormat.HTML });
        }).catch(error => {
          captureError(error, 'stream-message-stage-update', { chat_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
        });
      },
      pushDelta: (accumulated: string) => {
        if (finalized || cancelled) return;
        if (!streamingStarted) {
          void startStreamingPhase(accumulated);
          return;
        }
        latestText = accumulated;
      },
      finalize: async (finalText: string, finalizeOptions?: MessageOptions) => {
        // Phase 1 (no streaming happened): edit the placeholder in place
        // with the final text + keyboard, so we don't leave debris.
        if (!streamingStarted && placeholderMessageId !== null && !finalized) {
          finalized = true;
          await stageEdits;
          try {
            await this.updateMessage(chatId, placeholderMessageId, finalText, {
              ...options,
              ...finalizeOptions,
            });
          } catch (error) {
            captureError(error, 'stream-message-finalize-placeholder', { chat_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
            // Recover with a fresh send so the user still gets the text.
            return this.sendMessage(chatId, finalText, { ...options, ...finalizeOptions });
          }
          return placeholderMessageId;
        }

        // Phase 2: safety guard already fired — wait for its send, then
        // edit the safety message in place for a stable messageId.
        if (finalized && safetyInFlight) {
          await safetyInFlight;
          if (safetySentMessageId !== null) {
            try {
              await this.updateMessage(chatId, safetySentMessageId, finalText, {
                ...options,
                ...finalizeOptions,
              });
            } catch (error) {
              captureError(error, 'stream-message-finalize-update', { chat_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
            }
            return safetySentMessageId;
          }
          return this.sendMessage(chatId, finalText, { ...options, ...finalizeOptions });
        }
        if (finalized) return 0;
        finalized = true;
        teardownTimers();
        const messageId = await this.sendMessage(chatId, finalText, {
          ...options,
          ...finalizeOptions,
        });
        return messageId;
      },
      cancel: async (errorText: string, cancelOptions?: MessageOptions) => {
        if (finalized || cancelled) return;
        cancelled = true;
        teardownTimers();

        // Phase 1 (still showing stage placeholder): edit it with the error
        // so we don't leave a stale "Composing…" above the error.
        if (!streamingStarted && placeholderMessageId !== null) {
          await stageEdits;
          try {
            await this.updateMessage(chatId, placeholderMessageId, errorText, {
              format: MessageFormat.HTML,
              ...cancelOptions,
            });
            return;
          } catch (error) {
            captureError(error, 'stream-message-cancel-edit', { chat_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
            // fall through to fresh send
          }
        }

        try {
          await this.sendMessage(chatId, errorText, cancelOptions);
        } catch (error) {
          captureError(error, 'stream-message-cancel', { chat_id: callerForLog(chatId, MessagingPlatform.TELEGRAM) }, 'warning');
        }
      },
    };
  }

  getPlatform(): MessagingPlatform {
    return MessagingPlatform.TELEGRAM;
  }

  formatText(text: string, from: MessageFormat): string {
    // Telegram natively supports HTML, so if input is HTML, return as-is
    if (from === MessageFormat.HTML) {
      return text;
    }

    // If input is Markdown, convert to HTML for Telegram
    if (from === MessageFormat.MARKDOWN) {
      return this.markdownToHtml(text);
    }

    // Plain text
    return text;
  }

  /**
   * Convert basic Markdown to HTML for Telegram
   */
  private markdownToHtml(markdown: string): string {
    return markdown
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')  // **bold** → <b>bold</b>
      .replace(/\*(.+?)\*/g, '<b>$1</b>')      // *bold* → <b>bold</b>
      .replace(/_(.+?)_/g, '<i>$1</i>')        // _italic_ → <i>italic</i>
      .replace(/`(.+?)`/g, '<code>$1</code>'); // `code` → <code>code</code>
  }
}
