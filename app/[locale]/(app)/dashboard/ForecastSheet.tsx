'use client';

// The full forecast at the person's saved place, opened from the weather in the home's header (spec
// docs/superpowers/specs/2026-12-01-full-forecast-design.md). A bottom sheet of the kit (a centred card on a wide window),
// with the sun sheet's rhythm and the app's tokens:
//
// - the title and the place under it;
// - today's and tomorrow's sharav and dust storms not yet over, one line each (topWarnings), the flame or the wind in the
//   accent;
// - now: the temperature of the step holding the moment (the sheet's one large number) with its icon and condition, today's low and
//   high, and the facts: feels like, the wind, the humidity, the UV and today's sunrise and sunset;
// - "Hour by hour": every hourly step MET gives from the one holding the moment the sheet opened, a row that scrolls
//   sideways (from the start edge, so from the right in Hebrew), the day's name over the first step of each new day;
// - "Day by day": a row per day (today first), named Today, Tomorrow, the day after tomorrow, then by its weekday, its icon, the rain phrase and low and high, and a later day's
//   warnings; tapping one opens its steps (hours, then MET's 6-hour blocks with their low and high) and its facts, and
//   tapping it again closes it (one day open at a time).
//
// The answer is the home's (src/lib/calendar-view/home-weather.ts): the server words the conditions, the rain and the
// wind's direction; every other word is here. Times are the place's, read from the steps' wall text; numbers sit in
// <bdi dir="ltr"> (or, inside a sentence, a left-to-right isolate) so a negative reads right inside Hebrew. Its CSS lives in src/lib/calendar-view/forecast-sheet-css.ts.

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronDown } from 'lucide-react';
import { BottomSheet } from '@/components/app-ui/BottomSheet';
import { isolateLtr } from '@/src/lib/bidi-isolate';
import { formatForecastWeekday, formatWeekdayLong } from '@/src/lib/calendar-view/format';
import { FORECAST_SHEET_CSS } from '@/src/lib/calendar-view/forecast-sheet-css';
import { dayWords, hourRow, laterWarnings, liveSteps, nowLook, stepClock, stepsOfDay, topWarnings, warningWords, type ForecastT } from '@/src/lib/calendar-view/forecast-view';
import type { HomeWeather, HomeWeatherDay, HomeWeatherStep } from '@/src/lib/calendar-view/home-weather';
import { UNKNOWN_WEATHER_ICON, WARNING_ICONS, WEATHER_ICONS } from './weather-icons';

export { FORECAST_SHEET_CSS };

export interface ForecastSheetProps {
  weather: HomeWeather;
  locale: string;
  /** The moment the sheet opened: the steps that ended by then are not shown. */
  nowMs: number;
  onClose: () => void;
}

/** The number words the sheet shares with its rows: a temperature and a low–high, in the person's numerals. */
interface Numbers {
  deg: (n: number) => string;
  range: (low: number, high: number) => string;
  whole: (n: number) => string;
}

function StepRow({ steps, label, locale, today, f, n }: { steps: HomeWeatherStep[]; label: string; locale: string; today: string; f: ForecastT; n: Numbers }) {
  return (
    // Focusable so a keyboard can scroll it (it holds nothing focusable of its own)
    <ol className="ch-fc-steps" aria-label={label} tabIndex={0}>
      {steps.map((step, i) => {
        const date = step.time.slice(0, 10);
        const newDay = i > 0 && date !== steps[i - 1].time.slice(0, 10);
        const Icon = WEATHER_ICONS[step.icon] ?? UNKNOWN_WEATHER_ICON;
        const block = step.hours !== 1 && step.low !== null && step.high !== null;
        const time = stepClock(step);
        const temp = block ? n.range(step.low as number, step.high as number) : n.deg(step.temp);
        const spoken = block
          ? f(step.rain ? 'blockLabelRain' : 'blockLabel', { time, hours: step.hours, condition: step.condition, low: n.whole(step.low as number), high: n.whole(step.high as number), rain: step.rain ?? '' })
          : f(step.rain ? 'stepLabelRain' : 'stepLabel', { time, condition: step.condition, temp: n.whole(step.temp), rain: step.rain ?? '' });
        return (
          <li key={`${step.time}-${step.at}`} className={newDay ? 'ch-fc-step is-new-day' : 'ch-fc-step'}>
            <span className="ch-visually-hidden">{newDay ? `${dayWords(f, date, today, formatWeekdayLong(date, locale))}, ${spoken}` : spoken}</span>
            <span className="ch-fc-step-day" aria-hidden="true">{newDay ? dayWords(f, date, today, formatForecastWeekday(date, locale)) : ''}</span>
            <bdi dir="ltr" className="ch-fc-step-time" aria-hidden="true">{time}</bdi>
            <Icon size={22} aria-hidden="true" focusable="false" />
            <bdi dir="ltr" className="ch-fc-step-temp" aria-hidden="true">{temp}</bdi>
            <span className="ch-fc-step-rain" aria-hidden="true">{step.rain ?? ''}</span>
          </li>
        );
      })}
    </ol>
  );
}

function DayFacts({ day, f, n }: { day: HomeWeatherDay; f: ForecastT; n: Numbers }) {
  return (
    <ul className="ch-fc-facts">
      {day.sunrise ? <li>{f('sunrise', { time: day.sunrise })}</li> : null}
      {day.sunset ? <li>{f('sunset', { time: day.sunset })}</li> : null}
      {day.uvMax !== null ? <li>{f('uv', { value: n.whole(day.uvMax) })}</li> : null}
      <li>{f('wind', { speed: n.whole(day.windMax), dir: day.windDir })}</li>
      <li>{f('humidity', { value: n.whole(day.humidity) })}</li>
    </ul>
  );
}

export function ForecastSheet({ weather, locale, nowMs, onClose }: ForecastSheetProps) {
  const t = useTranslations('calendarHome');
  const f: ForecastT = (key, values) => t(`forecast.${key}`, values);
  const [open, setOpen] = useState<string | null>(null);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const n: Numbers = {
    whole: (value) => number.format(value),
    deg: (value) => t('header.weatherNow', { now: number.format(value) }),
    range: (low, high) => t('header.weatherRange', { low: number.format(low), high: number.format(high) }),
  };
  const today = weather.days[0];
  const steps = liveSteps(weather.steps, nowMs);
  const hours = hourRow(steps);
  const near = topWarnings(weather, nowMs);
  // Now is the step holding the moment (its icon has the night form); with every step over, today's (the header's rule too)
  const now = nowLook(weather, nowMs);
  const current = now.step;
  const NowIcon = WEATHER_ICONS[now.icon] ?? UNKNOWN_WEATHER_ICON;
  const title = f('title');

  return (
    <BottomSheet label={title} closeLabel={t('actions.close')} onClose={onClose} card>
      <style>{FORECAST_SHEET_CSS}</style>
      <div className="ch-fc">
        <h2 className="ch-sheet-heading">{title}</h2>
        {weather.place ? (
          <p className="ch-fc-place">
            <bdi>{weather.place}</bdi>
          </p>
        ) : null}
        {near.length > 0 ? (
          <ul className="ch-fc-warnings">
            {near.map((warning) => {
              const Icon = WARNING_ICONS[warning.kind];
              return (
                <li key={`${warning.kind}-${warning.date}`} className="ch-fc-warning" data-kind={warning.kind}>
                  <Icon size={18} aria-hidden="true" focusable="false" />
                  <span>{warningWords(f, warning, weather, true)}</span>
                </li>
              );
            })}
          </ul>
        ) : null}
        <section className="ch-fc-now">
          <div className="ch-fc-now-main">
            <NowIcon size={32} aria-hidden="true" focusable="false" />
            <bdi dir="ltr" className="ch-fc-now-temp">{n.deg(current?.temp ?? weather.now)}</bdi>
          </div>
          <p className="ch-fc-now-condition">{now.condition}</p>
          <p className="ch-fc-now-range">
            <bdi dir="ltr">{n.range(today.low, today.high)}</bdi>
          </p>
          <ul className="ch-fc-facts">
            <li>{f('feelsLike', { temp: isolateLtr(n.whole(weather.feelsLike)) })}</li>
            <li>{f('wind', { speed: n.whole(weather.wind), dir: weather.windDir })}</li>
            <li>{f('humidity', { value: n.whole(weather.humidity) })}</li>
            <li>{f('uv', { value: n.whole(weather.uv) })}</li>
            {today.sunrise ? <li>{f('sunrise', { time: today.sunrise })}</li> : null}
            {today.sunset ? <li>{f('sunset', { time: today.sunset })}</li> : null}
          </ul>
        </section>
        {hours.length > 0 ? (
          <section>
            <h3 className="ch-fc-title">{f('hoursTitle')}</h3>
            <StepRow steps={hours} label={f('hoursTitle')} locale={locale} today={today.date} f={f} n={n} />
          </section>
        ) : null}
        <section>
          <h3 className="ch-fc-title">{f('daysTitle')}</h3>
          <ul className="ch-fc-days">
            {weather.days.map((day) => {
              const isOpen = open === day.date;
              const DayIcon = WEATHER_ICONS[day.icon] ?? UNKNOWN_WEATHER_ICON;
              const name = dayWords(f, day.date, today.date, formatWeekdayLong(day.date, locale));
              const later = laterWarnings(weather, day.date);
              const daySteps = stepsOfDay(steps, day.date);
              const detailId = `ch-fc-day-${day.date}`;
              const spoken = [
                f('dayLabel', { weekday: name, condition: day.condition, low: n.whole(day.low), high: n.whole(day.high) }),
                day.rain,
                ...later.map((w) => warningWords(f, w, weather, true)),
              ].filter(Boolean).join('. ');
              return (
                <li key={day.date} className="ch-fc-day">
                  <button type="button" className="ch-fc-day-btn" aria-expanded={isOpen} aria-controls={isOpen ? detailId : undefined} aria-label={spoken} onClick={() => setOpen(isOpen ? null : day.date)}>
                    <span className="ch-fc-day-name">{name}</span>
                    <DayIcon size={22} aria-hidden="true" focusable="false" />
                    <bdi dir="ltr" className="ch-fc-day-range">{n.range(day.low, day.high)}</bdi>
                    <ChevronDown size={18} className="ch-fc-chevron" aria-hidden="true" focusable="false" />
                    {day.rain ? <span className="ch-fc-day-rain">{day.rain}</span> : null}
                    {later.map((warning) => {
                      const Icon = WARNING_ICONS[warning.kind];
                      return (
                        <span key={`${warning.kind}-${warning.date}`} className="ch-fc-day-warn" data-kind={warning.kind}>
                          <Icon size={16} aria-hidden="true" focusable="false" />
                          <span>{warningWords(f, warning, weather, true)}</span>
                        </span>
                      );
                    })}
                  </button>
                  {isOpen ? (
                    <div className="ch-fc-day-detail" id={detailId}>
                      {daySteps.length > 0 ? <StepRow steps={daySteps} label={name} locale={locale} today={today.date} f={f} n={n} /> : null}
                      <DayFacts day={day} f={f} n={n} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </BottomSheet>
  );
}
