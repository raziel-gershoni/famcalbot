/**
 * The settings link on WhatsApp, in one place: the answer to a tap on a template's Settings button, and a scheduled
 * settings notice (a partner accepted the invite, Copy to Google needs reconnecting, the setup nudge), which goes out
 * as that same link while the person's 24-hour window is open and as the Settings template otherwise
 * (docs/superpowers/specs/2026-12-20-whatsapp-window-sending-design.md). Its scheduled callers ask the pause first.
 */

import { getWhatsAppService } from './messaging/factory';
import { generateMagicLink } from './magic-link';
import { getBotMessages } from '../lib/bot-messages';
import { buildWhatsAppTemplate } from './messaging/whatsapp-template';
import { whatsAppDirect } from './messaging/whatsapp-window';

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

/** A scheduled settings notice: the link itself while the window is open, else the template whose tap sends it. Throws a refused send. */
export async function sendWhatsAppSettingsNotice(user: LinkUser, chatId: string): Promise<void> {
  if (await whatsAppDirect(user.id, 'settings')) {
    await sendWhatsAppSettingsLink(chatId, user);
    return;
  }
  await getWhatsAppService().sendMessage(chatId, '', { whatsappTemplate: buildWhatsAppTemplate(user.language || 'en', 'settings') });
}
