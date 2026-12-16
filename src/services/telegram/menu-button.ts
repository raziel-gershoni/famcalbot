// The Telegram menu button's shape: its label as Telegram gets it, a person's button and the bot's default. No Bot API
// client here (bot.ts calls Telegram), so a smoke that stubs bot.ts still reaches the real buttons.

import { getBotMessages } from '../../lib/bot-messages';
import { buildUrl } from '../../config/urls';

/**
 * The menu button's label as Telegram gets it. Telegram for Android lays the label out in a box 60% of the screen wide,
 * aligned to the paragraph's start, and sizes the button to the text alone (BotCommandsMenuView in DrKLO/Telegram): a
 * right-to-left label (Hebrew) sits at that box's right edge, outside the button, over the message field. A
 * left-to-right mark (U+200E) first makes the paragraph left-to-right, so the label starts inside the button; the word
 * itself still reads right to left, and the other apps show the mark as nothing.
 */
export function menuButtonLabel(label: string): string {
  return /^[^\p{L}]*[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(label) ? `‎${label}` : label;
}

/** A Telegram menu button that opens a Mini App page. */
export interface WebAppMenuButton {
  type: 'web_app';
  text: string;
  web_app: { url: string };
}

/** A person's menu button: their dashboard in their language. `telegramId` is the chat's id (never user.id). */
export async function menuButtonFor(telegramId: number, locale: string): Promise<WebAppMenuButton> {
  const messages = await getBotMessages(locale);
  return { type: 'web_app', text: menuButtonLabel(messages.menuButton.open), web_app: { url: buildUrl(`/${locale}/dashboard?user_id=${telegramId}`) } };
}

/** The bot's default menu button (no chat): the English dashboard, for a chat with no button of its own. */
export function defaultMenuButton(): WebAppMenuButton {
  return { type: 'web_app', text: 'Dashboard', web_app: { url: buildUrl('/en/dashboard') } };
}
