'use client';

// The zmanim screen for someone without an account, or in a browser that is not signed in (spec
// docs/superpowers/specs/2026-12-26-zmanim-visitor-design.md): what a link to the zmanim opens in place of the gate's card
// (PageGate.tsx, TelegramDashboardRedirect.tsx, each in a chunk of its own). The screen is ZmanimSheet as a page, on the whole day's
// circle; this file gives it a place, a sky and the ways on.
//
// - The place is a listed city and a custom: what the person picked last on this device, else the city of the device's own time zone
//   (guessCity) in the city's default custom, else none, and then a card asks for a city with the city sheet open over it. Only what
//   was picked is kept, on the device and nowhere else (writeZmanPlace), never a guess. A custom picked at the guessed city keeps the
//   city with it: the two are one choice there.
// - The days are the city's (fetchCityZmanimRange). Another city or custom asks for them again round the day on the screen; the day,
//   the level and the old days stay until they come. Today is the city's own day.
// - The sky is the city's: the times of its today out of the days that came. The page is all sky, as there is no home under it.
// - Nothing closes the page. Telegram's Back is there only while the city sheet or the date sheet is open, and closes that.
// - Join leads to the bot's chat in Telegram and to the website's home in a browser. In a browser the brand's name stands over the
//   drawing, where Telegram has its own buttons.
//
// Nothing here logs the city, the custom, a day or a position. Client component: it never imports the zmanim service.

import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useTranslations } from 'next-intl';
import { instantDay } from '@/src/lib/calendar-view/format';
import { deviceTimeZone } from '@/src/lib/calendar-view/home-client';
import { readZmanPlace, writeZmanPlace } from '@/src/lib/calendar-view/home-storage';
import { reportToSentry } from '@/src/lib/calendar-view/report';
import type { DayKey } from '@/src/lib/calendar-view/types';
import { ZMAN_SCREEN_CSS } from '@/src/lib/calendar-view/zman-screen-css';
import { ZMAN_VISITOR_CSS } from '@/src/lib/calendar-view/zman-visitor-css';
import { fetchCityZmanimRange, type CityAsk, type ZmanCommunity, type ZmanimCountedDay } from '@/src/lib/calendar-view/zmanim-list';
import type { GateLinks } from '@/src/lib/gate-links';
import { skyTimesFromList } from '@/src/lib/sky/sky-times';
import { DOM_SKY_CLOCK, useSkyNow, type SkyClock } from '@/src/lib/sky/use-sky';
import { openTelegramLink, telegramWebApp } from '@/src/lib/telegram-ui';
import { cityBySlug } from '@/src/site/cities';
import { guessCity } from '@/src/site/city-guess';
import { localeHref } from '@/src/site/zmanim/links';
import { AppScreen } from '@/components/app-ui/AppScreen';
import { StateCard } from '@/components/app-ui/StateCard';
import { ZmanimSheet } from './ZmanimSheet';
import { ZmanPlaceSheet } from './ZmanPlaceSheet';

/** What the times are counted by; no city while none is known, and no custom for the city's default. */
interface VisitorPlace {
  slug: string | null;
  community: ZmanCommunity | null;
}

/** The place the screen opens on: the one kept on the device while the city is still listed, else a guess. */
function firstPlace(): VisitorPlace {
  const kept = readZmanPlace();
  if (kept && cityBySlug(kept.slug)) return kept;
  return { slug: guessCity(deviceTimeZone() ?? '')?.slug ?? null, community: null };
}

const askOf = ({ slug, community }: VisitorPlace): CityAsk | null => (slug === null ? null : { slug, community });
/** What tells one ask from another. */
const keyOf = ({ slug, community }: VisitorPlace): string => `${slug} ${community ?? ''}`;

export interface ZmanimVisitorProps {
  locale: string;
  /** Where Join leads inside Telegram: the bot's chat. */
  links: GateLinks;
  inTelegram: boolean;
  /** The page's clock; a smoke passes its own. */
  clock?: SkyClock;
}

export default function ZmanimVisitor({ locale, links, inTelegram, clock = DOM_SKY_CLOCK }: ZmanimVisitorProps) {
  const t = useTranslations('calendarHome');
  const tCommon = useTranslations('common');
  const [place, setPlace] = useState(firstPlace);
  const [isPickingCity, setIsPickingCity] = useState(place.slug === null);
  const [isPickingDay, setIsPickingDay] = useState(false);
  /** The last days that came with the city's today among them. */
  const [came, setCame] = useState<readonly ZmanimCountedDay[] | null>(null);
  /** The custom the last answer was counted by, and what was asked for: the city's default is the server's to say. */
  const [counted, setCounted] = useState<{ by: string; community: ZmanCommunity } | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  const root = useRef<HTMLDivElement>(null);
  /** The choice as it is now, also for an answer of the device that was asked for before it (near me). */
  const chosen = useRef(place);
  /** The city whose sky was asked for. */
  const skyOf = useRef<string | null>(null);
  const minute = useSkyNow(clock);

  /** The day it is now in a zone, by the minute the page is drawn for. */
  const dayIn = (tz: string): DayKey => {
    const now = new Date(minute ?? clock.now()).toISOString();
    return instantDay(now, tz) ?? now.slice(0, 10);
  };

  const choose = (next: VisitorPlace) => {
    chosen.current = next;
    setPlace(next);
    const ask = askOf(next);
    if (ask) writeZmanPlace(ask);
  };
  const pickCity = (slug: string) => {
    choose({ ...chosen.current, slug });
    setIsPickingCity(false);
  };

  // The city sheet gives the focus back to the button that opened it; a custom picked there has drawn the screen again, with another one
  const wasPickingCity = useRef(isPickingCity);
  useEffect(() => {
    const isClosed = wasPickingCity.current && !isPickingCity;
    wasPickingCity.current = isPickingCity;
    if (isClosed && !root.current?.contains(document.activeElement)) root.current?.querySelector<HTMLElement>('.zl-place-pick')?.focus({ preventScroll: true });
  }, [isPickingCity]);

  const ask = askOf(place);
  const load = async (ofCity: CityAsk, from: string, count: number) => {
    const answer = await fetchCityZmanimRange(ofCity, from, count);
    if (answer.kind === 'ok' && keyOf(ofCity) === keyOf(chosen.current)) {
      setCounted({ by: keyOf(ofCity), community: answer.days[0].community });
      void takeSky(ofCity, answer.days);
    }
    return answer;
  };
  /** The sky is by the city's today: out of the days that came, or, when a far day was asked for, by a request for today alone, once a city. */
  const takeSky = async (ofCity: CityAsk, days: readonly ZmanimCountedDay[]) => {
    const today = instantDay(new Date(clock.now()).toISOString(), days[0].tz);
    if (today === null || days.some((day) => day.day === today)) {
      skyOf.current = ofCity.slug;
      if (today !== null) setCame(days);
    } else if (skyOf.current !== ofCity.slug) {
      skyOf.current = ofCity.slug;
      const answer = await fetchCityZmanimRange(ofCity, today, 1);
      if (answer.kind === 'ok' && chosen.current.slug === ofCity.slug) setCame(answer.days);
    }
  };

  // Until another city's days come the sky stays the last one's, as the drawing does
  const today = came?.find((day) => day.day === dayIn(day.tz));
  const ownSky = useMemo(() => {
    const times = today && skyTimesFromList(today);
    return today && times ? { times, zone: today.tz } : null;
  }, [today]);

  const home = localeHref(locale, '/');
  const toBot = (e: MouseEvent) => {
    // Without Telegram's script the plain link is the way there is
    if (telegramWebApp() && openTelegramLink(links.telegram)) e.preventDefault();
  };
  const join = (
    <a className="ch-zv-join" href={inTelegram ? links.telegram : home} onClick={inTelegram ? toBot : undefined}>
      {t('zmanim.visitor.join')}
    </a>
  );
  const brand = inTelegram ? null : (
    <a className="ch-zv-brand" href={home}>
      {tCommon('appName')}
    </a>
  );

  const city = place.slug === null ? undefined : cityBySlug(place.slug);
  const onBack = isPickingCity ? () => setIsPickingCity(false) : isPickingDay ? () => cancelRef.current?.() : null;
  return (
    <AppScreen rootRef={root} className="ch-zv" ownSky={ownSky} onBack={onBack}>
      <style>{ZMAN_VISITOR_CSS}</style>
      {ask && city ? (
        <ZmanimSheet
          locale={locale}
          today={dayIn(city.timeZone)}
          weekStart={0}
          hebrewDates
          pickerMode="gregorian"
          circle
          load={(from, count) => load(ask, from, count)}
          clock={clock}
          visitor={{ askedBy: keyOf(place), onPickPlace: () => setIsPickingCity(true), end: join, top: brand, onPicking: setIsPickingDay }}
          onBroken={(error) => reportToSentry(error, 'zmanim-draw', { visitor: true })}
          cancelRef={cancelRef}
        />
      ) : (
        <main className="ch-zv-pick">
          <style>{ZMAN_SCREEN_CSS}</style>
          {brand ? <div className="ch-zs-top">{brand}</div> : null}
          <StateCard title={t('zmanim.visitor.pickTitle')} body={t('zmanim.visitor.pickBody')} action={{ label: t('zmanim.visitor.pickButton'), onClick: () => setIsPickingCity(true) }} />
        </main>
      )}
      {isPickingCity ? (
        <ZmanPlaceSheet
          locale={locale}
          slug={place.slug}
          community={place.community ?? (counted?.by === keyOf(place) ? counted.community : null)}
          inTelegram={inTelegram}
          appHref={inTelegram ? null : links.zmanim}
          onPickCity={pickCity}
          onPickCustom={(community) => choose({ ...chosen.current, community })}
          onClose={() => setIsPickingCity(false)}
        />
      ) : null}
    </AppScreen>
  );
}
