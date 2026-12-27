import { intlLocale } from '@/src/lib/calendar-view/format';

// A question about one's own calendar and its answer, as the chat shows them (the bot's calendar questions, on Telegram and on
// WhatsApp): the sample family's dentist, on the day and at the hours the hero's card and Agenda show. The answer's words are the
// model's own in the bot, so these are the site's sample and no bot string; its day is written as the bot's code writes one
// (shortDay, src/services/calendar-questions/text.ts: the weekday and the date).

type Translate = (key: string, values?: Record<string, string>) => string;

/** `thursday`: the sample week's day, yyyy-MM-dd. */
export function AskChat({ t, locale, thursday }: { t: Translate; locale: string; thursday: string }) {
  const weekday = new Intl.DateTimeFormat(intlLocale(locale), { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${thursday}T12:00:00Z`));
  const day = t('bot.askInChat.date', { weekday, date: `${thursday.slice(8, 10)}.${thursday.slice(5, 7)}` });
  return (
    <figure className="site-ask">
      <div className="site-ask-chat">
        <p className="site-bubble site-bubble-out">{t('landing.sample.question')}</p>
        <p className="site-bubble site-bubble-in">{t('landing.sample.answer', { day })}</p>
      </div>
      <figcaption className="site-ping-caption">{t('landing.demo.askCaption')}</figcaption>
    </figure>
  );
}
