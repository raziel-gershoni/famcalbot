'use client';

// The calendar home's header (spec §7.2, the approved layout A): the day and, when the
// route says so, its Hebrew date ("Thursday, 15 October" over "4 Cheshvan 5787"), both
// from the server's today, never the device's clock; "Times in <zone>" when the device
// is in another zone (§7.1); and 44 px buttons: "+" (add an event or a reminder, only
// when the user can add one, home editing spec §2), Send to chat (only for an account with a chat, 6c-1), the zmanim button (a clock with a small sun, ZmanimIcon, owner 2026-12-27; a date on
// a button reads as one that opens a calendar; today's zmanim, only for the Jewish calendar) and the ⋯ menu. Under the buttons, at the header's end edge, the weather at the person's place: the place as
// they typed it, the temperature now with the weather now's icon over today's low-high with today's small icon (owner
// 2026-12-08), as many of the next days as fit (the weekday, the icon and the high), and a quiet line for a sharav or a
// dust storm today or tomorrow; nothing where there is none. One button that opens the full forecast (ForecastSheet). With
// four buttons under 348 px (a narrow phone: the buttons take a row of their own), the CSS shows the weather's corner
// beside the day instead (the temperature now over today's low-high; the place and the days are in the forecast) and the
// zman lines go (the zmanim button opens them). Until the first answer the day is a placeholder bar. Before the
// day's heading, its short forms ("Thu 26 Nov", and "26 Nov" where that has no room), hidden but on a short phone held
// upright on the Month tab, where the header is one line (HOME_SHELL_CSS) and the long day stays the heading for screen
// readers.
// Under the date lines, two lines at the person's place: the zman that passed last ("Sunset 16:42", "Yesterday: Midnight
// 23:24" before today's first) over the next one still ahead ("Tzeit 16:58", "Tomorrow: Dawn 05:01" once today's are
// past); zmanWindowOf in zmanim-list.ts picks both from the sun sheet's own lists. One quiet button that opens the zmanim
// sheet, each time in the accent for the candle lighting and the end of Shabbat or Yom Tov, as in the sheet. Each line is
// running text with the time touching the name (no space between them), so a name too long for the column keeps its time
// after its last word (owner 2026-11-29).

import { useLocale, useTranslations } from 'next-intl';
import { MapPin } from 'lucide-react';
import { daysBetween, formatDayLong, formatDayMonth, formatDayShort, formatForecastWeekday, formatTime, formatWeekdayLong, shabbatOf } from '@/src/lib/calendar-view/format';
import { hebrewFullDate } from '@/src/lib/calendar-view/hebrew-date';
import { hasChag, holidayTitles, isPortion, monthLanded, useHolidays, useNextHoliday } from '@/src/lib/calendar-view/holidays-client';
import { zoneLabel } from '@/src/lib/calendar-view/home-client';
import { HEADER_DAYS, type HomeWeather } from '@/src/lib/calendar-view/home-weather';
import { UNKNOWN_WEATHER_ICON, WARNING_ICONS, WEATHER_ICONS } from './weather-icons';
import { dayWords, nearWarnings, nowLook, warningWords, type ForecastT } from '@/src/lib/calendar-view/forecast-view';
import type { DayKey } from '@/src/lib/calendar-view/types';
import { zmanLineName } from '@/src/lib/calendar-view/zman-words';
import { WINDOW_ROW_KEYS, type ZmanAt, type ZmanWindow } from '@/src/lib/calendar-view/zmanim-list';

export interface HomeHeaderProps {
  /** The server's today; null until the first answer. */
  today: DayKey | null;
  hebrewDates: boolean;
  /** The zone the times are in, only when the device's zone differs; else null. */
  zone: string | null;
  sendOpen: boolean;
  menuOpen: boolean;
  /** Opens the Send sheet; absent for an account with no chat (no Telegram, no WhatsApp), and there is no Send button. */
  onSend?: () => void;
  onMenu: () => void;
  /** Opens the editor for a new item; absent when the user can add neither kind, and there is no "+". */
  onAdd?: () => void;
  addOpen?: boolean;
  /** Opens the zmanim sheet; absent for anyone but the Jewish calendar (and before the first answer), and there is no zmanim button. */
  onZmanim?: () => void;
  zmanimOpen?: boolean;
  /** Today's weather under the buttons: 'loading' is a placeholder; null or absent (no place, no forecast) shows nothing. */
  weather?: HomeWeather | 'loading' | null;
  /** Opens the full forecast (the weather block is then a button); absent, the block is an image. */
  onWeather?: () => void;
  /** Whether the forecast sheet is open, for the button's aria-expanded. */
  weatherOpen?: boolean;
  /** The home's clock for the weather's warning lines: one whose end hour has come is not shown (absent, none has ended). */
  weatherNowMs?: number;
  /** The zman that passed last and the next one under the date lines, a tap away from the zmanim sheet; null or absent (or no zmanim button) shows nothing. */
  zmanWindow?: ZmanWindow | null;
}

/**
 * What the header says about the weather, worked out once for the block and the narrow header's corner: the temperature now
 * with the icon of the weather now (nowLook: the step holding the home's clock `nowMs`, in its night form), today's low-high
 * with today's icon (the day's most notable weather) beside it (owner 2026-12-08), the next days, the warnings (nearWarnings:
 * a sharav or a dust storm today or tomorrow, not yet over at `nowMs`) and the one label that says it all (the place, today,
 * the weather now, each day, the warnings and, with `opens`, that it opens the forecast). Null while it loads or with none.
 */
function useWeatherWords(weather: HomeWeather | 'loading' | null | undefined, nowMs: number, opens: boolean) {
  const t = useTranslations('calendarHome.header');
  const forecastT = useTranslations('calendarHome.forecast');
  const locale = useLocale();
  if (!weather || weather === 'loading') return null;
  const f: ForecastT = (key, values) => forecastT(key, values);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const today = weather.days[0];
  const later = weather.days.slice(1, 1 + HEADER_DAYS);
  const look = nowLook(weather, nowMs);
  // The temperature from the same step as the icon (the forecast sheet's pairing); the answer's own before any step
  const now = number.format(look.step?.temp ?? weather.now);
  const low = number.format(today.low);
  const high = number.format(today.high);
  const warnings = nearWarnings(weather, nowMs).map((warning) => ({ warning, text: warningWords(f, warning, weather, false) }));
  const label = [
    // A day whose weather now is its own weather says it once ("Clear sky, from 15° to 24°. Now 22°.")
    look.condition === today.condition
      ? t('weatherSteady', { place: weather.place, condition: today.condition, low, high, now })
      : t('weather', { place: weather.place, condition: today.condition, low, high, nowCondition: look.condition, now }),
    ...later.map((day) => t('weatherDay', { weekday: dayWords(f, day.date, today.date, formatWeekdayLong(day.date, locale)), condition: day.condition, high: number.format(day.high) })),
    ...warnings.map((w) => `${w.text}.`),
    ...(opens ? [f('open')] : []),
  ].join(' ');
  return {
    place: weather.place,
    nowIcon: look.icon,
    nowText: t('weatherNow', { now }),
    todayIcon: today.icon,
    rangeText: t('weatherRange', { low, high }),
    days: later.map((day) => ({ date: day.date, name: formatForecastWeekday(day.date, locale), icon: day.icon, high: t('weatherNow', { now: number.format(day.high) }) })),
    warnings,
    label,
  };
}

type WeatherWords = NonNullable<ReturnType<typeof useWeatherWords>>;

/** The temperature now with the weather now's icon, over today's low-high with today's small icon: the block's and the corner's. */
function TodayParts({ words }: { words: WeatherWords }) {
  const NowIcon = WEATHER_ICONS[words.nowIcon] ?? UNKNOWN_WEATHER_ICON;
  const TodayIcon = WEATHER_ICONS[words.todayIcon] ?? UNKNOWN_WEATHER_ICON;
  return (
    <>
      <span className="ch-head-weather-now">
        <NowIcon size={22} aria-hidden="true" focusable="false" />
        <bdi dir="ltr">{words.nowText}</bdi>
      </span>
      <span className="ch-head-weather-range">
        <TodayIcon size={14} aria-hidden="true" focusable="false" />
        <bdi dir="ltr">{words.rangeText}</bdi>
      </span>
    </>
  );
}

/** A quiet line per warning, its icon in the accent: part of the forecast, not a banner (owner 2026-12-01). */
function WarningLines({ words, narrow }: { words: WeatherWords; narrow?: boolean }) {
  return (
    <>
      {words.warnings.map(({ warning, text }) => {
        const WarnIcon = WARNING_ICONS[warning.kind];
        return (
          <span key={`${warning.kind}-${warning.date}`} className={narrow ? 'ch-head-weather-warn is-narrow' : 'ch-head-weather-warn'} data-kind={warning.kind} aria-hidden="true">
            <WarnIcon size={14} aria-hidden="true" focusable="false" />
            <span>{text}</span>
          </span>
        );
      })}
    </>
  );
}

/**
 * The weather at the person's place, under the buttons. With `onOpen` (the home has an answer) it is one button that opens
 * the full forecast (ForecastSheet), its label saying it all; without one it is an image with the same words. Its parts are
 * hidden from readers, and every part is a span (a button holds phrasing content only). The days are in the answer's order,
 * tomorrow first; the strip shows as many as fit (CSS). Under them, the warning lines.
 */
function WeatherBlock({ weather, words, onOpen, open }: { weather: HomeWeather | 'loading'; words: WeatherWords | null; onOpen?: () => void; open?: boolean }) {
  if (weather === 'loading' || !words) {
    return (
      <div className="ch-head-weather-ghost" aria-hidden="true">
        <span className="ch-head-weather-ghost-place" />
        <span className="ch-head-weather-ghost-now" />
        <span className="ch-head-weather-ghost-range" />
      </div>
    );
  }
  const parts = (
    <>
      {words.place ? (
        <span className="ch-head-weather-place" aria-hidden="true">
          <MapPin size={14} aria-hidden="true" focusable="false" />
          <bdi>{words.place}</bdi>
        </span>
      ) : null}
      <span className="ch-head-weather-row" aria-hidden="true">
        <span className="ch-head-weather-today">
          <TodayParts words={words} />
        </span>
        <span className="ch-head-weather-days">
          {words.days.map((day) => {
            const DayIcon = WEATHER_ICONS[day.icon] ?? UNKNOWN_WEATHER_ICON;
            return (
              <span key={day.date} className="ch-head-weather-day">
                <span className="ch-head-weather-day-name">{day.name}</span>
                <DayIcon size={16} aria-hidden="true" focusable="false" />
                <bdi dir="ltr" className="ch-head-weather-day-high">{day.high}</bdi>
              </span>
            );
          })}
        </span>
      </span>
      <WarningLines words={words} />
    </>
  );
  return onOpen ? (
    <button type="button" className="ch-head-weather" aria-label={words.label} aria-haspopup="dialog" aria-expanded={open ?? false} onClick={onOpen}>
      {parts}
    </button>
  ) : (
    <div className="ch-head-weather" role="img" aria-label={words.label}>
      {parts}
    </div>
  );
}

/**
 * The narrow header's weather (owner 2026-12-08): under 348 px the four buttons take a row of their own, and the CSS shows
 * this corner beside the day and its Hebrew date instead of the block under the buttons: the temperature now over today's
 * low-high, one button with the block's label that opens the forecast (an image without `onOpen`). Its ghost while the
 * weather loads. Rendered only beside four buttons; the CSS hides it at any other width.
 */
function WeatherCorner({ weather, words, onOpen, open }: { weather: HomeWeather | 'loading'; words: WeatherWords | null; onOpen?: () => void; open?: boolean }) {
  if (weather === 'loading' || !words) {
    return (
      <div className="ch-head-now-ghost" aria-hidden="true">
        <span className="ch-head-weather-ghost-now" />
        <span className="ch-head-weather-ghost-range" />
      </div>
    );
  }
  return onOpen ? (
    <button type="button" className="ch-head-now" aria-label={words.label} aria-haspopup="dialog" aria-expanded={open ?? false} onClick={onOpen}>
      <TodayParts words={words} />
    </button>
  ) : (
    <div className="ch-head-now" role="img" aria-label={words.label}>
      <TodayParts words={words} />
    </div>
  );
}

export function SendIcon() {
  return (
    <svg className="ch-flip" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M22 2L11 13" />
      <path d="M22 2l-7 20-4-9-9-4 20-7z" />
    </svg>
  );
}

/**
 * The zmanim: a clock with a small sun at its corner (owner 2026-12-27: the screen shows the sun going round the day, which a plain clock
 * no longer told). lucide has none, so it is drawn here in lucide's way: 24 px, strokes of 2. The three rays that would meet the clock are
 * left out.
 */
function ZmanimIcon() {
  return (
    <svg className="ch-zman-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M18.44 10.39A8.4 8.4 0 1 1 13.61 5.56" />
      <path d="M10.6 8.8v4.6l2.9 1.7" />
      <circle cx="18.4" cy="5.6" r="2" fill="currentColor" stroke="none" />
      <path strokeWidth="1.6" d="M22.2 5.6L23.1 5.6M21.09 8.29L21.72 8.92M15.71 2.91L15.08 2.28M18.4 1.8L18.4 0.9M21.09 2.91L21.72 2.28" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      <circle cx="5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="19" cy="12" r="1.8" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true" focusable="false">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

/** One of the two lines: the name (with "Yesterday:" or "Tomorrow:" when it is that day's) and the time. */
function ZmanLine({ zman, className }: { zman: ZmanAt; className: string }) {
  const t = useTranslations('calendarHome');
  const locale = useLocale();
  const name = zmanLineName(t, zman.row);
  const shown = zman.when === 'yesterday' ? t('header.lastZmanYesterday', { name }) : zman.when === 'tomorrow' ? t('header.nextZmanTomorrow', { name }) : name;
  return (
    <span className={WINDOW_ROW_KEYS.includes(zman.row.key) || zman.row.fast ? `${className} is-key` : className} aria-hidden="true">
      <span className="ch-head-zman-name">{shown}</span>
      <bdi dir="ltr" className="ch-head-zman-time">{formatTime(zman.row.at, zman.tz, locale)}</bdi>
    </span>
  );
}

/** The zman that passed last over the next one: one button that opens the sun sheet, its label both lines in words. */
function ZmanWindowLines({ lines, open, onOpen }: { lines: ZmanWindow; open: boolean; onOpen: () => void }) {
  const t = useTranslations('calendarHome');
  const locale = useLocale();
  const words = (zman: ZmanAt) => ({ name: zmanLineName(t, zman.row), time: formatTime(zman.row.at, zman.tz, locale) });
  const { last, next } = lines;
  const label = [
    last ? (last.when === 'yesterday' ? t('header.lastZmanLabelYesterday', words(last)) : t('header.lastZmanLabel', words(last))) : null,
    next ? (next.when === 'tomorrow' ? t('header.nextZmanLabelTomorrow', words(next)) : t('header.nextZmanLabel', words(next))) : null,
  ].filter(Boolean).join('. ');
  return (
    <button type="button" className="ch-head-zman" aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={onOpen}>
      {last ? <ZmanLine zman={last} className="ch-head-zman-row is-last" /> : null}
      {next ? <ZmanLine zman={next} className="ch-head-zman-row is-next" /> : null}
    </button>
  );
}

export function HomeHeader({ today, hebrewDates, zone, sendOpen, menuOpen, onSend, onMenu, onAdd, addOpen, onZmanim, zmanimOpen, weather, onWeather, weatherOpen, weatherNowMs, zmanWindow }: HomeHeaderProps) {
  const t = useTranslations('calendarHome');
  const locale = useLocale();
  // calendarHome.hebrewMonthGenitive: only Russian reads it (Ruling R9).
  const genitive = locale === 'ru' ? (t.raw('hebrewMonthGenitive') as string[]) : undefined;
  const title = today ? formatDayLong(today, locale) : '';
  const hebrew = today && hebrewDates ? hebrewFullDate(today, locale, genitive) : '';
  // This week's parasha (and its special Shabbat) on the Hebrew date's line, all week: the portions of
  // the first Saturday on or after today, which may fall in next month. They are no holiday: they
  // never make the holiday line and never hide the countdown.
  const shabbat = today ? shabbatOf(today) : null;
  const months = today ? [...new Set([today.slice(0, 7), (shabbat ?? today).slice(0, 7)])] : [];
  const loaded = useHolidays(months, locale, hebrewDates);
  const todays = loaded[today ?? ''];
  const holidays = todays?.filter((h) => !isPortion(h));
  const portions = (shabbat ? loaded[shabbat] : undefined)?.filter(isPortion) ?? [];
  // On a day with no holiday line (known once the month has landed), a muted countdown to the next
  // holiday worth naming, counted in whole days from the server's today, on the Hebrew date's line.
  const quiet = !!today && monthLanded(today.slice(0, 7), locale) && !(holidays && holidays.length > 0);
  const next = useNextHoliday(today, locale, hebrewDates && quiet);
  const away = today && next ? daysBetween(today, next.day) : Number.NaN;
  const countdown = !holidays?.length && away >= 1 && next
    ? (away === 1 ? t('header.nextHolidayTomorrow', { name: next.name }) : t('header.nextHoliday', { name: next.name, count: away }))
    : '';
  const words = useWeatherWords(weather, weatherNowMs ?? 0, !!onWeather && weather !== 'loading');
  // The buttons the header shows (the menu always): with four, under 348 px they take a row of their own, and the CSS
  // (data-buttons="4") moves the weather beside the day and leaves the zman lines to the clock (owner 2026-12-08).
  const buttons = 1 + (onAdd ? 1 : 0) + (onSend ? 1 : 0) + (onZmanim ? 1 : 0);
  const weatherOpens = weather === 'loading' ? undefined : onWeather;

  return (
    <header className="ch-head" data-buttons={buttons}>
      <div className="ch-head-text">
        {title && today ? (
          <>
            <p className="ch-head-short" aria-hidden="true">
              <span className="ch-head-short-day">{formatDayShort(today, locale)}</span>
              <span className="ch-head-short-date">{formatDayMonth(today, locale)}</span>
            </p>
            <h1 className="ch-head-title">{title}</h1>
          </>
        ) : (
          <div className="ch-head-ghost" aria-hidden="true">
            <span className="ch-head-ghost-title" />
            <span className="ch-head-ghost-sub" />
          </div>
        )}
        {hebrew ? (
          <p className="ch-head-sub ch-head-line">
            {hebrew}
            {portions.map((portion) => <span key={portion.kind} className="ch-head-next"><bdi>{portion.title}</bdi></span>)}
            {countdown ? <span className="ch-head-next"><bdi>{countdown}</bdi></span> : null}
          </p>
        ) : null}
        {holidays && holidays.length > 0 ? (
          <p className={hasChag(holidays) ? 'ch-head-sub ch-day-holiday is-chag' : 'ch-head-sub ch-day-holiday'}>
            <bdi>{holidayTitles(holidays)}</bdi>
          </p>
        ) : null}
        {zmanWindow && onZmanim ? <ZmanWindowLines lines={zmanWindow} open={zmanimOpen ?? false} onOpen={onZmanim} /> : null}
        {zone ? <p className="ch-head-zone">{t('shell.timesIn', { zone: zoneLabel(zone, locale) })}</p> : null}
        {weather && buttons === 4 ? <WeatherCorner weather={weather} words={words} onOpen={weatherOpens} open={weatherOpen} /> : null}
        {words && buttons === 4 && words.warnings.length > 0 ? (
          <div className="ch-head-now-warns" aria-hidden="true">
            <WarningLines words={words} narrow />
          </div>
        ) : null}
      </div>
      <div className="ch-head-side">
        <div className="ch-head-buttons">
          {onAdd ? (
            <button type="button" className="ch-icon-btn ch-head-add" aria-label={t('header.add')} aria-haspopup="dialog" aria-expanded={addOpen ?? false} onClick={onAdd}>
              <PlusIcon />
            </button>
          ) : null}
          {onSend ? (
            <button
              type="button"
              className="ch-icon-btn"
              aria-label={t('header.send')}
              aria-haspopup="dialog"
              aria-expanded={sendOpen}
              onClick={onSend}
            >
              <SendIcon />
            </button>
          ) : null}
          {onZmanim ? (
            <button type="button" className="ch-icon-btn" aria-label={t('header.zmanim')} aria-haspopup="dialog" aria-expanded={zmanimOpen ?? false} onClick={onZmanim}>
              <ZmanimIcon />
            </button>
          ) : null}
          <button
            type="button"
            className="ch-icon-btn"
            aria-label={t('header.menu')}
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            onClick={onMenu}
          >
            <MoreIcon />
          </button>
        </div>
        {weather ? <WeatherBlock weather={weather} words={words} onOpen={weatherOpens} open={weatherOpen} /> : null}
      </div>
    </header>
  );
}
