/**
 * WhatsApp Template Message Builder
 * Templates with quick reply buttons for proactive sends.
 * User taps button → opens service window → we send full content as free-form.
 */

import { WhatsAppTemplate } from './types';
import { getBotMessage } from '../../lib/bot-messages';
import { captureError } from '../../lib/error-capture';
import { resolveUserTimezone, type TimezoneUser } from '../../lib/timezone';
import { TIMEZONE } from '../../config/constants';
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

/** A summary command's argument that names its day: the summary template's button sends "summary <yyyy-MM-dd>". */
export const SUMMARY_DAY_ARG = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The daily or tomorrow summary's tap-to-open template: `zehayom_summary_<lang>`, its button the summary command with
 * the day it names ("summary 2026-12-22", so a later tap still makes that day: `summaryDayIsTomorrow`), its body's one
 * parameter that day (`day`, yyyy-MM-dd) in the person's words, set off by commas inside the sentence: "Monday,
 * December 21,", "יום שני, 21 בדצמבר,", "среду, 23 декабря," (the Russian body reads «на {{1}} готова», so the weekday
 * is in the accusative). The weekday is the catalogue's (`whatsapp.summaryWeekday`), the day and month Intl's, read as
 * the UTC day the date names.
 */
export async function buildWhatsAppSummaryTemplate(language: string, day: string): Promise<WhatsAppTemplate> {
  const lang = templateLanguage(language);
  const noon = new Date(`${day}T12:00:00Z`);
  const [weekday, dayTemplate] = await Promise.all([
    getBotMessage(lang, `whatsapp.summaryWeekday.${WEEKDAY_KEYS[noon.getUTCDay()]}`),
    getBotMessage(lang, 'whatsapp.summaryDay'),
  ]);
  const date = new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : lang, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(noon);
  const words = dayTemplate.replace('{weekday}', weekday).replace('{date}', date);
  return { name: `${SUMMARY_TEMPLATE_PREFIX}_${lang}`, language: lang, buttonPayload: `summary ${day}`, bodyParams: [words] };
}

/** The day a summary template names: the person's today on their zone's clock at `now`, the next day for "summary tmrw". */
export function summaryTemplateDay(buttonPayload: string, now: Date, zone: string): string {
  const today = localDate(now, zone);
  return buttonPayload === 'summary tmrw' ? nextDate(today) : today;
}

/**
 * A tap on the summary template's button (`day`, the day it names): the tap's tomorrow on the person's clock makes the
 * tomorrow summary; the tap's today, a day already past (an old message) or any other makes today's.
 */
export function summaryDayIsTomorrow(day: string, now: Date, zone: string): boolean {
  return day === nextDate(localDate(now, zone));
}

/**
 * The person's zone for the summary template's day and for a tap on it: the lookup's answer, or the default zone when
 * the lookup throws (Redis down), logged and reported, so the template still goes and the tap still answers.
 */
export async function summaryZone(user: TimezoneUser): Promise<string> {
  try {
    return await resolveUserTimezone(user);
  } catch (error) {
    console.warn(`[wa-summary] user ${user.id}: the zone could not be read; the day is read on ${TIMEZONE}'s clock`, error);
    captureError(error, 'whatsapp-summary-zone', { user_id: user.id }, 'warning');
    return TIMEZONE;
  }
}
