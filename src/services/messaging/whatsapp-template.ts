/**
 * WhatsApp Template Message Builder
 * Templates with quick reply buttons for proactive sends.
 * User taps button → opens service window → we send full content as free-form.
 */

import { WhatsAppTemplate } from './types';
import { getBotMessage } from '../../lib/bot-messages';
import { localDate, nextDate } from '../../utils/day-events';

const TEMPLATE_PREFIX = 'famcal_notify';
/** The summary's own template (Utility, approved by Meta 2026-12-21): its body names the day, {{1}}. */
const SUMMARY_TEMPLATE_PREFIX = 'zehayom_summary';
const SUPPORTED_LANGUAGES = ['en', 'he', 'ru'];
const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

const templateLanguage = (language: string) => (SUPPORTED_LANGUAGES.includes(language) ? language : 'en');

/**
 * Build a WhatsApp template for a proactive message.
 * When buttonPayload is set, the template's quick reply button will carry
 * that payload, which maps to an existing command (e.g. "summary", "weather").
 */
export function buildWhatsAppTemplate(language: string, buttonPayload?: string): WhatsAppTemplate {
  const lang = templateLanguage(language);
  return {
    name: `${TEMPLATE_PREFIX}_${lang}`,
    language: lang,
    ...(buttonPayload && { buttonPayload }),
  };
}

/**
 * The daily or tomorrow summary's tap-to-open template: `zehayom_summary_<lang>`, its button the command the tap runs
 * ("summary" or "summary tmrw"), its body's one parameter the day the summary is for (`day`, yyyy-MM-dd) in the
 * person's words: "Monday, December 21", "יום שני, 21 בדצמבר", "среду, 23 декабря" (the Russian body reads «на {{1}}»,
 * so the weekday is in the accusative). The weekday is the catalogue's (`whatsapp.summaryWeekday`), the day and month
 * Intl's, read as the UTC day the date names.
 */
export async function buildWhatsAppSummaryTemplate(language: string, buttonPayload: string, day: string): Promise<WhatsAppTemplate> {
  const lang = templateLanguage(language);
  const noon = new Date(`${day}T12:00:00Z`);
  const [weekday, dayTemplate] = await Promise.all([
    getBotMessage(lang, `whatsapp.summaryWeekday.${WEEKDAY_KEYS[noon.getUTCDay()]}`),
    getBotMessage(lang, 'whatsapp.summaryDay'),
  ]);
  const date = new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : lang, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(noon);
  const words = dayTemplate.replace('{weekday}', weekday).replace('{date}', date);
  return { name: `${SUMMARY_TEMPLATE_PREFIX}_${lang}`, language: lang, buttonPayload, bodyParams: [words] };
}

/** The day a summary template names: the person's today on their zone's clock at `now`, the next day for "summary tmrw". */
export function summaryTemplateDay(buttonPayload: string, now: Date, zone: string): string {
  const today = localDate(now, zone);
  return buttonPayload === 'summary tmrw' ? nextDate(today) : today;
}
