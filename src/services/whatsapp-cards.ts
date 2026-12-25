/**
 * The cards WhatsApp shows before something new is saved: one event or reminder (a voice note the bot isn't sure of, and
 * everything typed or forwarded), and the list for several typed at once. Nothing is saved before a tap, which comes back
 * to the webhook as its button's id: event_create, event_cancel and event_pick there, the list's two here
 * (handleWhatsAppBatchTap).
 *
 * Every card fits Meta's limits, because the Cloud API refuses one that does not (error 131009) and the person would then
 * get nothing: 1,024 characters in the body, at most 3 reply buttons of 20 characters, list rows of 24 and 72. What is cut
 * first is the quote of the person's own words, then a title or a place far too long; a list says how many more it holds.
 */

import { getWhatsAppService } from './messaging/factory';
import { MessageFormat } from './messaging/types';
import { getBotMessage, getBotMessages } from '../lib/bot-messages';
import { captureError } from '../lib/error-capture';
import { whatsappErrorCode } from '../lib/delivery-errors';
import type { ParsedEvent, VoiceIntentResult } from './event-parser';
import type { UserConfig } from '../types';
import { formatEventDateTime, formatReminderCard, hebrewCardParts, newPendingId, setPendingEvent, zmanChoiceWhens, type PendingEventData } from './voice/confirmations';
import { batchListWords, batchSummary, handleBulkCancel, handleBulkConfirmAll, keepBatch, showBatch } from './voice/bulk-confirmations';
import { refreshReminderNotice } from './native-reminders/resolve';
import { reminderZman } from './native-reminders/zman-view';

/** Meta's limit on the body of an interactive message (buttons or a list), in characters. */
export const WHATSAPP_CARD_BODY_MAX = 1024;
/** Meta's limits on a list row: its title and its description, in characters. */
const ROW_TITLE_MAX = 24;
const ROW_DESCRIPTION_MAX = 72;
/** What is left of a title or a place when the card is over the limit without any quote. */
const LONG_FIELD_MAX = 200;
/** A list's line keeps this much of its title, so one long title does not push the others out. */
const LIST_TITLE_MAX = 100;
/** A quote cut shorter than this says nothing: it is left out. */
const QUOTE_MIN = 20;

/** Text cut to fit one of WhatsApp's limits, ending in "…" where it was cut, never between an emoji's two halves. */
function clipForWhatsApp(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

/** The card with the person's words quoted under it, the quote cut to what is left of the body. */
function withQuote(card: string, words: string): string {
  const frame = (quote: string) => `${card}\n\n_"${quote}"_`;
  if (frame(words).length <= WHATSAPP_CARD_BODY_MAX) return frame(words);
  const room = WHATSAPP_CARD_BODY_MAX - frame('').length;
  return room >= QUOTE_MIN ? frame(clipForWhatsApp(words, room)) : clipForWhatsApp(card, WHATSAPP_CARD_BODY_MAX);
}

/** One event or reminder, waiting for a tap (10 minutes). `words` is what the person said or wrote, quoted under it. */
export async function sendWhatsAppEventCard(
  phone: string,
  user: UserConfig,
  event: ParsedEvent,
  words: string,
  timezone: string,
  inputModality?: PendingEventData['inputModality']
): Promise<void> {
  const language = user.language || 'en';
  const t = await getBotMessages(language);
  const wa = t.whatsapp || {};
  const reminder = event.kind === 'reminder';

  const pendingId = newPendingId(`wa:${phone}`);
  const pendingEvent = reminder ? await refreshReminderNotice(event, timezone, new Date(), user) : event;
  // The shared setter, as on Telegram: the user's Google token is stored sealed
  await setPendingEvent(pendingId, { event: pendingEvent, user, transcription: words, ...(inputModality ? { inputModality } : {}) });

  const cardOf = async (shown: ParsedEvent): Promise<string> => {
    if (reminder) return formatReminderCard(shown, language, timezone, 'whatsapp', user);
    const hebrew = await hebrewCardParts(shown, user, language, timezone);
    const dateTimeStr = formatEventDateTime(shown, language, t.voice?.allDay || 'All day', timezone) + (hebrew.line ? `\n${hebrew.line}` : '');
    const locationStr = shown.location ? `\n📍 ${shown.location}` : '';
    const noticeStr = hebrew.notices.map(notice => `\n\n_${notice}_`).join('');
    return `*${wa.createEvent || 'Create event?'}*\n\n*${shown.title}*\n${dateTimeStr}${locationStr}${noticeStr}`;
  };
  let card = await cardOf(pendingEvent);
  if (card.length > WHATSAPP_CARD_BODY_MAX) {
    const { title, location } = pendingEvent;
    card = await cardOf({ ...pendingEvent, title: clipForWhatsApp(title, LONG_FIELD_MAX), location: location && clipForWhatsApp(location, LONG_FIELD_MAX) });
  }
  const cardText = withQuote(card, words);

  // A partner who can't be pinged: confirming keeps the reminder as the creator's
  const createTitle = pendingEvent.reminderNotice === 'partner_not_on_telegram'
    ? t.nativeReminders.card.keepAsMine
    : wa.createButton || '✅ Create';
  const cancel = { id: `event_cancel:${pendingId}`, title: wa.cancelButton || '❌ Cancel' };

  // A reminder by zman whose opinion was unsaid: one reply button per opinion (named alone, WhatsApp's 20
  // characters; the card body has each one's time) in place of Create. WhatsApp has at most 3 reply buttons, so with
  // 3 or more opinions the same card goes as a list: a row per opinion (its name, and its time as the description),
  // then Cancel. A tap on a row arrives as its id, like a button's.
  const choiceView = reminder && pendingEvent.allDay && pendingEvent.zmanChoices?.length
    ? await reminderZman(pendingEvent, user, language, timezone)
    : null;
  const waService = getWhatsAppService();
  if (choiceView?.choices && choiceView.choices.length > 2) {
    const whens = await zmanChoiceWhens(pendingEvent, choiceView, language, timezone);
    await waService.sendMessage(phone, cardText, {
      whatsappList: {
        buttonText: wa.zmanChoose,
        sections: [{
          title: t.nativeReminders.zman.whichOpinion,
          rows: [
            ...choiceView.choices.map((c, i) => ({
              id: `event_pick:${c.index}:${pendingId}`,
              title: clipForWhatsApp(c.name, ROW_TITLE_MAX),
              ...(whens[i] ? { description: clipForWhatsApp(whens[i], ROW_DESCRIPTION_MAX) } : {}),
            })),
            { id: cancel.id, title: clipForWhatsApp(cancel.title, ROW_TITLE_MAX) },
          ],
        }],
      },
    });
  } else {
    const buttons = choiceView?.choices
      ? [...choiceView.choices.map((c) => ({ id: `event_pick:${c.index}:${pendingId}`, title: c.name })), cancel]
      : [{ id: `event_create:${pendingId}`, title: createTitle }, cancel];
    await waService.sendMessage(phone, cardText, { whatsappButtons: buttons });
  }
}

/** The list's body: the lines that fit, then how many more it holds. The heading says how many there are in all. */
async function listBody(creates: VoiceIntentResult[], user: UserConfig, t: Awaited<ReturnType<typeof getBotMessages>>, timezone: string): Promise<string> {
  const clipped = creates.map(it => ({ ...it, event: { ...it.event!, title: clipForWhatsApp(it.event!.title, LIST_TITLE_MAX) } }));
  const words = await batchListWords(clipped, user, t, timezone);
  // The words are in Telegram's HTML: what counts is their length once they are WhatsApp's
  const service = getWhatsAppService();
  const wa = (html: string) => service.formatText(html, MessageFormat.HTML);
  const heading = wa(words.heading);
  const lines = words.lines.map(wa);
  const notices = words.notices.length > 0 ? `\n\n${words.notices.map(wa).join('\n')}` : '';
  const more = await Promise.all(lines.map((_, i) => getBotMessage(user.language || 'en', 'partnerChanges.more', { count: String(lines.length - i) })));
  const body = (kept: number) => `${heading}\n\n${[...lines.slice(0, kept), ...(kept < lines.length ? [more[kept]] : [])].join('\n')}${notices}`;
  let kept = lines.length;
  while (kept > 1 && body(kept).length > WHATSAPP_CARD_BODY_MAX) kept--;
  return clipForWhatsApp(body(kept), WHATSAPP_CARD_BODY_MAX);
}

/**
 * Several new items: one list with Create and Cancel for all of them, as Telegram's "Confirm all" (the same batch), and a
 * card of its own for a reminder whose opinion the person has to choose (showBatch).
 */
export async function sendWhatsAppBatch(phone: string, user: UserConfig, creates: VoiceIntentResult[], words: string, timezone: string): Promise<void> {
  const t = await getBotMessages(user.language || 'en');
  const waService = getWhatsAppService();
  await showBatch(creates, user, t, {
    list: async listed => {
      const pendingId = await keepBatch(listed, user, words, 'text');
      await waService.sendMessage(phone, await listBody(listed, user, t, timezone), {
        whatsappButtons: [
          { id: `bulk_confirm:${pendingId}`, title: t.whatsapp.createButton },
          { id: `bulk_cancel:${pendingId}`, title: t.whatsapp.cancelButton },
        ],
      });
      return pendingId;
    },
    card: event => sendWhatsAppEventCard(phone, user, event, words, timezone, 'text'),
    note: html => waService.sendMessage(phone, html, { format: MessageFormat.HTML }),
    // Graph answered with an error: nothing was sent. A lost answer may be a card on the screen
    nothingArrived: error => whatsappErrorCode(error) !== null,
  });
}

/**
 * A tap on the list's Create or Cancel (`bulk_confirm:<pendingId>`, `bulk_cancel:<pendingId>`), answered in the language of
 * `user`, who tapped. The list's buttons stay on the screen, so a tap on one that was already used is told it expired.
 */
export async function handleWhatsAppBatchTap(phone: string, user: UserConfig, callbackData: string): Promise<void> {
  const waService = getWhatsAppService();
  const t = await getBotMessages(user.language || 'en');
  const pendingId = callbackData.slice(callbackData.indexOf(':') + 1);

  if (callbackData.startsWith('bulk_cancel:')) {
    await waService.sendMessage(phone, (await handleBulkCancel(pendingId)) ? t.voice.bulkCancelled : t.whatsapp.eventExpired);
    return;
  }

  let result: Awaited<ReturnType<typeof handleBulkConfirmAll>>;
  try {
    result = await handleBulkConfirmAll(pendingId);
  } catch (error) {
    if (!(error instanceof Error && error.message === 'bulk_pending_expired')) throw error;
    await waService.sendMessage(phone, t.whatsapp.eventExpired);
    return;
  }
  // The items are saved: from here on a failure is not the tap's
  try {
    await waService.sendMessage(phone, batchSummary(t, result), { format: MessageFormat.HTML });
  } catch (error) {
    captureError(error, 'wa-bulk-summary', { user_id: user.id }, 'warning');
  }
}
