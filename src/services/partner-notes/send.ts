// The partner's note itself (docs/superpowers/specs/2026-12-08-partner-calendar-notes-design.md): its words, in the
// partner's language, clock and week, and its delivery. Telegram, with an Open button to the calendar home; an account
// with no chat and a browser with notifications on gets a browser notification; anyone else is not told (WhatsApp's
// messages outside its 24-hour window need an approved template). A normal notification, not a silent one, and not
// paused on Shabbat and Yom Tov: it answers the writer's action, as the partner's "Done by" note does.
//
// Logs: `[partner-note]` with the user ids, the count, the channel or why not. Never a title, a name or the text.

import type { NativeEvent } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { getBotMessages } from '../../lib/bot-messages';
import { resolveUserTimezoneById } from '../../lib/timezone';
import { markUnreachableAfterSendFailure } from '../../lib/user-reachability';
import { appPageUrl } from '../../lib/web-session';
import { isolateAuto } from '../../lib/bidi-isolate';
import { formatDayShort } from '../../lib/calendar-view/format';
import type { WeekStart } from '../../lib/calendar-view/types';
import { buildUrl } from '../../config/urls';
import { escapeHtml } from '../../utils/html';
import { localDate } from '../../utils/day-events';
import { normalizeLocale, type Locale } from '../../utils/locale';
import { weekStartOfUser } from '../../utils/locale-rules';
import { copyWhen } from '../event-copy/card';
import { itemZone } from '../calendar-write/item-info';
import { getBot, menuButtonLabel } from '../telegram/bot';
import { canReachByPush, PUSH_DEVICE_COUNT, pushDeviceCountOf } from '../web-push/reach';
import type { NoteItem, PartnerChange } from './batch';

/**
 * When a line's item is: the Send a copy card's words (a one-off's date and time, or its days all day; a series' repeat
 * and usual time), except that a reminder is never "all day": a date-only one is its day, or its repeat. A repeat starts
 * in lower case, as it follows the title on the line ("Swim, every week on Friday, 17:00–18:00").
 */
export function noteWhen(source: NativeEvent, locale: Locale, zone: string, weekStart: WeekStart): string {
  if (source.kind === 'REMINDER' && source.allDay && !source.rrule) return formatDayShort(localDate(source.startsAt, itemZone(source)), locale);
  const words = copyWhen(source, locale, zone, weekStart, { allDayWords: !(source.kind === 'REMINDER' && source.allDay) });
  return source.rrule ? words.charAt(0).toLocaleLowerCase(locale) + words.slice(1) : words;
}

/** The note's words: the HTML message, and the notification's title and plain body. */
export async function partnerNoteWords(
  changes: PartnerChange[],
  writerName: string,
  locale: Locale,
  zone: string,
  weekStart: WeekStart
): Promise<{ html: string; title: string; body: string }> {
  const t = (await getBotMessages(locale)).partnerChanges as Record<string, string>;
  const fill = (template: string, values: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');
  const whenOf = (item: NoteItem) => {
    const when = noteWhen(item.source, locale, zone, weekStart);
    return item.tail ? fill(t[item.tail], { when }) : when;
  };
  const line = (change: PartnerChange, title: string) => fill(t[change.verb], { item: `${title}, ${whenOf(change.item)}` });
  const header = fill(t.header, { name: isolateAuto(escapeHtml(writerName)) });
  const htmlLines = changes.map((c) => line(c, `<b>${isolateAuto(escapeHtml(c.item.source.title))}</b>`));
  // Telegram takes 4096 characters: the lines that fit, then "and N more" (the notification's body keeps the same ones).
  let kept = htmlLines.length;
  const moreLine = (n: number) => fill(t.more, { count: String(n) });
  const length = (n: number) => [header, ...htmlLines.slice(0, n), ...(n < htmlLines.length ? [moreLine(htmlLines.length - n)] : [])].join('\n').length;
  while (kept > 1 && length(kept) > NOTE_MAX_CHARS) kept--;
  const more = kept < changes.length ? [moreLine(changes.length - kept)] : [];
  return {
    html: [header, ...htmlLines.slice(0, kept), ...more].join('\n'),
    title: fill(t.pushTitle, { name: isolateAuto(writerName) }),
    body: [...changes.slice(0, kept).map((c) => line(c, isolateAuto(c.item.source.title))), ...more].join('\n'),
  };
}

/** Telegram's limit on a message, with room to spare. */
const NOTE_MAX_CHARS = 4000;

/** Tell the partner what the writer changed in their calendar (one note for every change of one write or one batch). */
export async function sendPartnerNote(writerId: number, partnerId: number, changes: PartnerChange[]): Promise<void> {
  const who = `[partner-note] user ${partnerId}: ${changes.length} change(s) from user ${writerId}`;
  const [writer, partner] = await Promise.all([
    prisma.user.findUnique({ where: { id: writerId }, select: { name: true, englishName: true } }),
    prisma.user.findUnique({
      where: { id: partnerId },
      select: {
        id: true, language: true, culture: true, location: true, googleRefreshToken: true, telegramId: true,
        whatsappPhone: true, whatsappBsuid: true, suspendedAt: true, unreachableSince: true, ...PUSH_DEVICE_COUNT,
      },
    }),
  ]);
  if (!writer || !partner) {
    console.warn(`${who} not sent: the account is gone`);
    return;
  }
  if (partner.suspendedAt) {
    console.log(`${who} not sent: the account is suspended`);
    return;
  }
  const byPush = !partner.telegramId && canReachByPush({ ...partner, pushDeviceCount: pushDeviceCountOf(partner) });
  if (!partner.telegramId && !byPush) {
    console.log(`[partner-note] skipped user ${partnerId}: no Telegram`);
    return;
  }
  if (partner.telegramId && partner.unreachableSince) {
    console.log(`${who} not sent: the chat refuses the bot's messages`);
    return;
  }
  const language = normalizeLocale(partner.language);
  const zone = await resolveUserTimezoneById(partner.id, partner.location);
  const words = await partnerNoteWords(changes, writer.name || writer.englishName, language, zone, weekStartOfUser(partner, zone));

  if (byPush) {
    const { sendWebPush } = await import('../web-push/send');
    const result = await sendWebPush({ id: partner.id }, {
      kind: 'partner-change',
      title: words.title,
      body: words.body,
      url: appPageUrl(language, 'dashboard', partner.id),
      // Its own tag: a later note never replaces one not seen yet
      tag: `partner-change-${writerId}-${Date.now()}`,
      lang: language,
    });
    console.log(`${who} sent by push to ${result.sent} of ${result.total} devices`);
    return;
  }

  const open = (await getBotMessages(language)).menuButton.open as string;
  const url = buildUrl(`/${language}/dashboard?user_id=${partner.telegramId}`);
  try {
    await getBot().sendMessage({
      chat_id: Number(partner.telegramId),
      text: words.html,
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[{ text: menuButtonLabel(open), web_app: { url } }]] },
    });
    console.log(`${who} sent by telegram`);
  } catch (error) {
    if (await markUnreachableAfterSendFailure(partner, error)) {
      console.log(`${who} not sent: the chat refuses the bot's messages`);
      return;
    }
    throw error;
  }
}
