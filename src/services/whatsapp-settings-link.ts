/**
 * The settings link on WhatsApp, in one place: the answer to a tap on a Settings button (the template's, or the reply
 * button of a notice), and a settings notice (a partner accepted the invite, Copy to Google needs reconnecting), which
 * goes out as its own words with a Settings reply button while the person's 24-hour window is open and as the Settings
 * template otherwise (docs/superpowers/specs/2026-12-20-whatsapp-window-sending-design.md). Either button makes the link
 * at the tap: a sign-in link lasts minutes and works once. Its scheduled callers ask the pause first.
 */

import { getWhatsAppService } from './messaging/factory';
import { MessageFormat } from './messaging/types';
import { generateMagicLink } from './magic-link';
import { getBotMessages } from '../lib/bot-messages';
import { buildWhatsAppTemplate } from './messaging/whatsapp-template';
import { whatsAppDirect } from './messaging/whatsapp-window';
import { whatsAppCountryBlocked } from './messaging/whatsapp-country-block';
import { noteWhatsAppSent } from './messaging/whatsapp-undelivered';

type LinkUser = { id: number; language?: string | null };

/** The settings page's sign-in link with its button, sent to `chatId` (the person's WhatsApp chat). */
export async function sendWhatsAppSettingsLink(chatId: string, user: LinkUser): Promise<void> {
  const locale = user.language || 'en';
  const wa = (await getBotMessages(locale)).whatsapp || {};
  const link = await generateMagicLink(user.id, locale);
  await getWhatsAppService().sendMessage(chatId, wa.settingsPrompt || 'Open your settings:', {
    whatsappUrlButton: { text: wa.settingsButton || 'Open Settings', url: link },
  });
}

/**
 * A settings notice: while the window is open, `notice` (HTML, the words the Telegram copy carries) with a Settings
 * reply button whose tap sends the link; else the template whose tap sends it. False when it was left out because Meta
 * refuses the person's country (whatsapp-country-block.ts): the caller marks nothing as sent. Throws a refused send.
 */
export async function sendWhatsAppSettingsNotice(user: LinkUser, chatId: string, notice: string): Promise<boolean> {
  if (await whatsAppCountryBlocked(user.id, 'settings notice')) return false;
  if (await whatsAppDirect(user.id, 'settings')) {
    const wa = (await getBotMessages(user.language || 'en')).whatsapp || {};
    const noticeId = await getWhatsAppService().sendMessage(chatId, notice, {
      format: MessageFormat.HTML,
      whatsappButtons: [{ id: 'settings', title: wa.settingsButton || 'Open Settings' }],
    });
    await noteWhatsAppSent(user.id, noticeId);
    return true;
  }
  const templateId = await getWhatsAppService().sendMessage(chatId, '', { whatsappTemplate: buildWhatsAppTemplate(user.language || 'en', 'settings') });
  await noteWhatsAppSent(user.id, templateId);
  return true;
}
