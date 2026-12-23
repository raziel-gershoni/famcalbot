/**
 * Messaging Service Abstraction Layer
 * Platform-agnostic interface for messaging platforms (Telegram, WhatsApp, etc.)
 */

import type { ReplyMarkup } from 'node-telegram-bot-api/types';

/**
 * Supported messaging platforms
 */
export enum MessagingPlatform {
  TELEGRAM = 'telegram',
  WHATSAPP = 'whatsapp',
}

/**
 * Message format types
 */
export enum MessageFormat {
  HTML = 'html',
  MARKDOWN = 'markdown',
  PLAIN = 'plain',
}

/**
 * Parsed command from user message
 */
export interface ParsedCommand {
  command: string;  // e.g., 'summary', 'weather'
  args?: string;    // e.g., 'tmrw', 'dtl'
}

/**
 * User context for platform-agnostic user identification
 */
export interface UserContext {
  callerId: number | string;  // Platform-specific user ID
  chatId: number | string;  // Platform-specific chat ID
  platform: MessagingPlatform;
  username?: string;
  firstName?: string;
  lastName?: string;
}

/**
 * Message options for sending messages
 */
/**
 * WhatsApp reply button (up to 3 per message)
 */
export interface WhatsAppReplyButton {
  id: string;     // Returned as interactive.button_reply.id when tapped
  title: string;  // Button label (max 20 chars)
}

/**
 * WhatsApp CTA URL button
 */
export interface WhatsAppUrlButton {
  text: string;   // Button label
  url: string;    // URL to open
}

/**
 * WhatsApp list message row
 */
export interface WhatsAppListRow {
  id: string;           // Returned as interactive.list_reply.id when selected
  title: string;        // Row title (max 24 chars)
  description?: string; // Optional description (max 72 chars)
}

/**
 * WhatsApp list message (up to 10 items)
 */
export interface WhatsAppListMessage {
  buttonText: string;   // Text on the button that opens the list (max 20 chars)
  sections: Array<{
    title?: string;     // Section header
    rows: WhatsAppListRow[];
  }>;
}

/**
 * Message options for sending messages
 */
export interface WhatsAppTemplate {
  name: string;        // Template name registered in Meta Business Manager
  language: string;    // Language code (e.g. 'en', 'he', 'ru')
  buttonPayload?: string;  // Quick reply button payload (e.g. "summary", "summary tmrw")
  bodyParams?: string[];   // The body's {{1}}, {{2}}... in order (the summary template's day); no newlines (Meta refuses them)
}

export interface MessageOptions {
  format?: MessageFormat;
  disablePreview?: boolean;
  replyMarkup?: ReplyMarkup;  // Telegram-specific keyboard markup
  whatsappButtons?: WhatsAppReplyButton[];  // WhatsApp reply buttons (max 3)
  whatsappUrlButton?: WhatsAppUrlButton;    // WhatsApp CTA URL button
  whatsappList?: WhatsAppListMessage;       // WhatsApp list message (up to 10 items)
  whatsappTemplate?: WhatsAppTemplate;      // WhatsApp template message (for proactive sends outside 24h window)
  telegramCta?: string;                     // If set, adds a Telegram CTA URL button with this display text (WA only)
  forceReply?: boolean;                     // Force user to reply to this message (TG only)
  inputPlaceholder?: string;                // Placeholder text in input field when forceReply is true
}

/**
 * Voice message options
 */
export interface VoiceOptions {
  caption?: string;
  duration?: number;
}

/**
 * Options for opening a streaming message session.
 */
export interface StreamMessageOptions extends MessageOptions {
  /** Localized placeholder shown while the model is generating. Empty string is allowed. */
  initialPlaceholder?: string;
  /** The account the answer is for (its own id), for the stream's error reports: the adapter knows only the chat. */
  userId?: number;
}

/**
 * Handle returned by streamMessage. Two phases:
 *  - **Stage phase**: pushStage(text) updates a regular sendMessage in-place
 *    via editMessageText. Use for static service messages ("Fetching…",
 *    "Composing…") that don't benefit from draft animation.
 *  - **Streaming phase**: the first pushDelta(accumulated) transitions to
 *    sendMessageDraft so LLM tokens animate live. The stage placeholder is
 *    deleted on transition so the user sees only the active animation.
 * finalize persists a real chat message; cancel surfaces an error.
 */
export interface StreamMessageHandle {
  /** Update the placeholder message with a new static text (uses editMessageText). No-op once streaming has started. */
  pushStage(text: string): void;
  /** Update the in-flight draft with the latest accumulated text. First call transitions out of stage phase into draft phase. */
  pushDelta(accumulated: string): void;
  /** Replace the in-flight UI with a real, persisted message. Returns the persisted messageId. Idempotent. */
  finalize(finalText: string, options?: MessageOptions): Promise<number | string>;
  /** Abort the stream and surface an error message to the user. Idempotent. */
  cancel(errorText: string, options?: MessageOptions): Promise<void>;
}

/**
 * Photo message options
 */
export interface PhotoOptions {
  caption?: string;
  format?: MessageFormat;
  replyMarkup?: ReplyMarkup;  // Telegram-specific keyboard markup
}

/**
 * Callback query from inline buttons
 */
export interface CallbackQuery {
  id: string;
  callerId: number | string;
  chatId?: number | string;
  data?: string;
  messageId?: number | string;
}

/**
 * Abstract messaging service interface
 * All messaging platforms must implement this interface
 */
export interface IMessagingService {
  /**
   * Send a text message
   * @returns Message ID for later editing/deletion
   */
  sendMessage(
    chatId: number | string,
    text: string,
    options?: MessageOptions
  ): Promise<number | string>;

  /**
   * Update an existing message
   */
  updateMessage(
    chatId: number | string,
    messageId: number | string,
    text: string,
    options?: MessageOptions
  ): Promise<void>;

  /**
   * Delete a message
   */
  deleteMessage(
    chatId: number | string,
    messageId: number | string
  ): Promise<void>;

  /**
   * Send a voice message
   */
  sendVoice(
    chatId: number | string,
    audioPath: string,
    options?: VoiceOptions
  ): Promise<void>;

  /**
   * Send a photo message
   * @returns Message ID
   */
  sendPhoto(
    chatId: number | string,
    photo: Buffer,
    options?: PhotoOptions
  ): Promise<number | string>;

  /**
   * Parse command from text message
   * Extracts command and arguments from platform-specific format
   */
  parseCommand(text: string): ParsedCommand | null;

  /**
   * Answer callback query (for inline buttons)
   */
  answerCallbackQuery(queryId: string, text?: string): Promise<void>;

  /**
   * Send typing indicator (TG: "typing..." bubble, WA: requires inbound messageId)
   * @param typingType - 'text' for typing, 'audio' for recording audio, 'photo' for uploading photo
   */
  sendTypingIndicator(chatId: number | string, messageId?: string, typingType?: 'text' | 'audio' | 'photo'): Promise<void>;

  /**
   * Open a streaming message session. On Telegram this uses sendMessageDraft
   * for animated in-place updates; on platforms without a streaming primitive
   * (WhatsApp) the handle buffers internally and emits a single message on
   * finalize.
   */
  streamMessage(
    chatId: number | string,
    options?: StreamMessageOptions
  ): Promise<StreamMessageHandle>;

  /**
   * Get platform name
   */
  getPlatform(): MessagingPlatform;

  /**
   * Convert text to platform-specific format
   * (e.g., HTML to Markdown for WhatsApp)
   */
  formatText(text: string, from: MessageFormat): string;
}
