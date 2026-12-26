'use client';

// The zmanim screen, opened from the clock button in the home's header or by a link (spec
// docs/superpowers/specs/2026-12-25-zmanim-levels-design.md): the day's zmanim as a line that scrolls through the days, bends into a
// wheel and closes into the whole day's circle. This file is the shell; the drawing is src/lib/zman-levels (engine.ts), which knows
// nothing of React, the network, the device or Telegram and says what it wants.
//
// - The dialog is the kit's BottomSheet in its clear form: the whole window, over the scrim, and a card on a wide one. Escape, the
//   focus trap and the double tap are its own. The drawing's sheet stands in it, from the list's height to the whole screen, and a
//   tap on the home over it closes. Telegram's Back closes from any level (through cancelRef, the picker first when it is open);
//   where there is no such button a Close stands at the end of the title's line, at every level.
// - The days come through days-loader.ts, 14 at a time: the first ones open on the home's today, more follow the scroll on both
//   sides. Until the first answer the list's sheet stands empty with a spinner; a failure there says so with Retry. An edge that is
//   on its way or failed says so in the list itself (the drawing's line); a far day's window that is on its way or failed, and in the
//   circle an edge a swipe was held at, in a pill over the days there are. A touch on the drawing puts a failed one away; "Back to
//   now" and a day that is there already let go of the far one. Days by another place make the drawing again, on the day it was on.
// - With no saved place the zone stands in for its name, and the editor's note with its way to Settings is over the date in the list;
//   with no place at all there is that note alone, in a sheet as tall as it is, and no drawing.
// - A link to the zmanim opens the whole day's circle straight away (`circle`; the button opens the list). Until it is
//   drawn the empty sheet covers the window as the circle will. Where there is no circle (a low screen, no sunrise that day) it is the list.
// - The clock is the home's: once a minute, not while the page is hidden, and at once when it shows again. The drawing passes
//   midnight by itself.
// - The date opens the home's date sheet over the screen. The circle's view (Watch or Study) is remembered on the device.
// - While the circle covers the whole window its sky's top is Telegram's header colour (useTopColour, AppScreen).
//
// The server counts and sends instants; the words come from the messages (zman-levels/words.ts). Client component: it never imports
// the zmanim service. Its CSS is src/lib/calendar-view/zman-screen-css.ts and the drawing's ZMAN_LEVELS_CSS.

import { useEffect, useEffectEvent, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { Loader2, X } from 'lucide-react';
import { instantDay } from '@/src/lib/calendar-view/format';
import { zoneLabel } from '@/src/lib/calendar-view/home-client';
import { readZmanCircle, writeZmanCircle } from '@/src/lib/calendar-view/home-storage';
import type { PickerMode } from '@/src/lib/calendar-view/picker-model';
import type { DayKey, WeekStart } from '@/src/lib/calendar-view/types';
import { useMediaQuery } from '@/src/lib/calendar-view/use-media';
import { MIN_YEAR_BIRTH } from '@/src/lib/calendar-view/year-limits';
import { CIRCLE_QUERY, ZMAN_SCREEN_CSS } from '@/src/lib/calendar-view/zman-screen-css';
import type { ZmanimApi, ZmanimCountedDay } from '@/src/lib/calendar-view/zmanim-list';
import { pacedColour } from '@/src/lib/sky/paced-colour';
import { DOM_SKY_CLOCK, useSkyNow, type SkyClock } from '@/src/lib/sky/use-sky';
import { groundHex, hasTelegramBackButton } from '@/src/lib/telegram-ui';
import { countedBy, createDaysLoader, NO_DAYS, type DaysLoader, type DaysNow } from '@/src/lib/zman-levels/days-loader';
import { createZmanLevels, ZMAN_LEVELS_CSS, type ZmanLevels } from '@/src/lib/zman-levels/engine';
import { drawingWords } from '@/src/lib/zman-levels/words';
import { useAppScheme, useTopColour } from '@/components/app-ui/AppScreen';
import { BottomSheet } from '@/components/app-ui/BottomSheet';
import { Notice } from '@/components/app-ui/Notice';
import { StateCard } from '@/components/app-ui/StateCard';
import { DatePickerSheet } from './DatePickerSheet';

export interface ZmanimSheetProps {
  /** The page's own user_id, as CalendarHomeProps carries it (never swapped). */
  userId: number;
  locale: string;
  /** The home's today in the person's zone: the day the screen opens on. */
  today: DayKey;
  /** For the date sheet: the home's week, whether it shows Hebrew dates, and the calendar its Month is in. */
  weekStart: WeekStart;
  hebrewDates: boolean;
  pickerMode: PickerMode;
  /** Opened by a link: on the whole day's circle, not on the list. */
  circle?: boolean;
  /** The request for a range of days: the real one, or a smoke's. */
  load: ZmanimApi['range'];
  /** The home's clock and timers. */
  clock: Pick<SkyClock, 'now' | 'setTimer'>;
  /** The way to Settings, for the note about a place that is not saved. */
  onOpenSettings: () => void;
  onClose: () => void;
  /** The browser could not make the drawing: worth a report. */
  onBroken: (error: unknown) => void;
  /** What Telegram's Back does while the screen is open: the date sheet first, then the screen. */
  cancelRef: MutableRefObject<(() => void) | null>;
}

/** From here the clear sheet is a card, and Telegram's header is not over it (theme.ts, .ch-sheet-card). */
const CARD_QUERY = '(min-width: 600px)';
/** Telegram is told a new header colour at most this often: the sky under a sun in the hand is another one in every frame. */
const HEADER_MS = 120;

export function ZmanimSheet({ userId, locale, today, weekStart, hebrewDates, pickerMode, circle = false, load, clock, onOpenSettings, onClose, onBroken, cancelRef }: ZmanimSheetProps) {
  const t = useTranslations('calendarHome');
  const scheme = useAppScheme();
  const dark = scheme === 'dark';
  const isCard = useMediaQuery(CARD_QUERY);
  const hasCircle = useMediaQuery(CIRCLE_QUERY);
  const setTopColour = useTopColour();
  const [ownBack] = useState(hasTelegramBackButton);
  const [openedOn] = useState(today);
  const [homeClock] = useState<SkyClock>(() => ({ ...DOM_SKY_CLOCK, ...clock }));
  const minute = useSkyNow(homeClock);
  const host = useRef<HTMLDivElement>(null);
  const loader = useRef<DaysLoader | null>(null);
  const [now, setNow] = useState<DaysNow>(NO_DAYS);
  const [drawing, setDrawing] = useState<ZmanLevels | null>(null);
  /** The side whose days a swipe in the circle waits for. */
  const [held, setHeld] = useState<'before' | 'after' | null>(null);
  /** The day a drawing that was taken away was on (another place, another language); null while it followed now. */
  const left = useRef<DayKey | null>(null);
  /** The next drawing opens on the circle: a link asks for the first one, and one drawn again stays where it was. */
  const onCircle = useRef(circle);
  const [broken, setBroken] = useState(false);
  const [picking, setPicking] = useState<{ day: DayKey; today: DayKey } | null>(null);

  useEffect(() => {
    const days = createDaysLoader((from, count) => load(userId, from, count), setNow);
    loader.current = days;
    days.open(openedOn);
    return () => {
      days.dispose();
      loader.current = null;
    };
  }, [userId, load, openedOn]);

  // ---- The drawing: one while the days are counted by the same place, in the same language ----
  const first: ZmanimCountedDay | undefined = now.days[0];
  const place = first?.place ?? null;
  const counted = first && place ? countedBy(first) : null;
  const dayNow = (tz: string): DayKey => instantDay(new Date(homeClock.now()).toISOString(), tz) ?? openedOn;

  /** The colour at the top of the circle, for Telegram's header; in the card of a wide window the page is there. */
  const circleTop = useRef<string | null>(null);
  const [header] = useState(() => pacedColour(setTopColour, homeClock.setTimer, HEADER_MS));
  /** Opened by a link: until the circle is drawn the empty sheet covers the window as it will, in the page's own ground. */
  const isWhole = circle && hasCircle && drawing === null && (first === undefined || place !== null);
  const ground = isWhole ? groundHex('plain', scheme) : null;
  const showTop = useEffectEvent(() => header.set(isCard ? null : (circleTop.current ?? ground)));
  useEffect(() => showTop(), [isCard, ground]);
  useEffect(() => () => header.set(null), [header]);

  const draw = useEffectEvent((el: HTMLDivElement, days: DaysNow['days']): ZmanLevels => {
    const { tz, community, place: at } = days[0];
    const words = drawingWords(t, locale, tz, {
      place: `${at?.source === 'saved' && at.name !== '' ? at.name : zoneLabel(tz, locale)} · ${t(`zmanimList.community.${community}`)}`,
      hebrewMonths: locale === 'ru' ? (t.raw('hebrewMonthGenitive') as string[]) : undefined,
    });
    // The drawing asks in the middle of a frame, and the first time before it is returned: it is answered after
    const later = (run: () => void) => queueMicrotask(run);
    return createZmanLevels(el, {
      days,
      words,
      rtl: locale === 'he',
      now: homeClock.now(),
      dark,
      memory: readZmanCircle(),
      at: left.current,
      circle: onCircle.current,
      onView: (view) => later(() => loader.current?.view(view)),
      onWantDay: (day) => later(() => (day === null ? loader.current?.dismiss() : loader.current?.open(day === 'now' ? dayNow(tz) : day))),
      onRetry: (side) => loader.current?.retry(side),
      onHeld: (side) => later(() => setHeld(side)),
      onPickDate: (day) => setPicking({ day, today: dayNow(tz) }),
      onOutside: () => onClose(),
      onRemember: writeZmanCircle,
      onTopColour: (colour) => {
        circleTop.current = colour;
        showTop();
      },
    });
  });
  const reportBroken = useEffectEvent(onBroken);
  const latest = useRef(now);
  useEffect(() => {
    latest.current = now;
  }, [now]);
  useEffect(() => {
    const el = host.current;
    if (counted === null || !el) return;
    let made: ZmanLevels;
    try {
      made = draw(el, latest.current.days);
    } catch (error) {
      reportBroken(error);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- whether the browser can draw is known only once it was tried
      setBroken(true);
      return;
    }
    // The day may be out of the days there are: it is asked for. A device whose clock is days off the server's opens on the home's today
    if (left.current || made.scene.today < 0) made.goToDay(left.current ?? openedOn);
    if (!el.contains(document.activeElement)) made.focus();
    setDrawing(made);
    return () => {
      setDrawing(null);
      setHeld(null);
      left.current = made.at;
      onCircle.current = made.level === 2;
      made.destroy();
      circleTop.current = null;
      header.set(null);
    };
  }, [counted, locale, openedOn, broken, header]);

  useEffect(() => {
    if (!drawing) return;
    drawing.setDays(now.days);
    drawing.setEdges({ before: now.before, after: now.after });
  }, [drawing, now]);
  useEffect(() => {
    if (minute !== null) drawing?.setNow(homeClock.now());
  }, [drawing, minute, homeClock]);
  useEffect(() => drawing?.setDark(dark), [drawing, dark]);

  const back = () => (picking ? setPicking(null) : onClose());
  const goBack = useEffectEvent(back);
  useEffect(() => {
    cancelRef.current = () => goBack();
    return () => {
      cancelRef.current = null;
    };
  }, [cancelRef]);

  /** What the pill over the drawing says: the far window that was asked for, else the side a swipe waits for. */
  const awaited = now.window !== 'idle' ? now.window : held ? now[held] : 'idle';
  /** A touch on the drawing goes on with the days there are. */
  const letGo = () => {
    if (awaited !== 'failed') return;
    drawing?.giveUp();
    if (now.window === 'failed') loader.current?.dismiss();
  };
  const retry = () => (broken ? setBroken(false) : loader.current?.retry(now.window === 'idle' && held ? held : 'replace'));

  const settings = { label: t('editor.zmanOpenSettings'), onClick: onOpenSettings };
  const close = ownBack ? null : (
    <button type="button" className="ch-zs-close" aria-label={t('actions.close')} onClick={onClose}>
      <X aria-hidden="true" />
    </button>
  );
  const noPlace = first !== undefined && place === null;
  const failed = broken || (first === undefined && now.window === 'failed');
  const spinner = <Loader2 size={28} className="ch-spin" aria-hidden="true" />;

  return (
    <>
      <BottomSheet variant="clear" label={t('zmanimList.title')} closeLabel={t('actions.close')} onClose={onClose} card>
        <style>{ZMAN_LEVELS_CSS}</style>
        <style>{ZMAN_SCREEN_CSS}</style>
        {noPlace || broken ? null : <div ref={host} className="ch-zs-host" hidden={counted === null} onPointerDownCapture={letGo} onKeyDownCapture={letGo} />}
        {drawing ? (
          <>
            {createPortal(close, drawing.headEnd)}
            {place?.source === 'zone' ? createPortal(<Notice action={settings}>{t('editor.zmanZoneOnly')}</Notice>, drawing.headNote) : null}
            {awaited === 'loading' ? (
              <div className="ch-zs-jump" role="status">
                {spinner}
                <span className="ch-visually-hidden">{t('zmanimList.loading')}</span>
              </div>
            ) : null}
            {awaited === 'failed' ? (
              <div className="ch-zs-jump is-failed" role="alert">
                <span>{t('zmanimList.failedTitle')}</span>
                <button type="button" className="ch-zs-retry" onClick={retry}>
                  {t('actions.retry')}
                </button>
              </div>
            ) : null}
          </>
        ) : (
          <div className={`ch-zs-sheet${noPlace ? ' is-note' : failed ? '' : ' is-wait'}${isWhole ? ' is-whole' : ''}`}>
            <div className="ch-zs-head">
              <h2 className="ch-zs-title">{t('zmanimList.title')}</h2>
              {close}
            </div>
            {noPlace ? (
              <Notice action={settings}>{t('editor.zmanNoPlace')}</Notice>
            ) : failed ? (
              <StateCard title={t('zmanimList.failedTitle')} body={t('zmanimList.failedBody')} action={{ label: t('actions.retry'), onClick: retry }} />
            ) : (
              <div className="ch-zs-wait" role="status">
                {spinner}
                <span className="ch-visually-hidden">{t('zmanimList.loading')}</span>
              </div>
            )}
          </div>
        )}
      </BottomSheet>
      {picking && drawing ? (
        <DatePickerSheet
          label={t('zmanim.levels.pickDate')}
          value={picking.day}
          today={picking.today}
          weekStart={weekStart}
          hebrewDates={hebrewDates}
          mode={pickerMode}
          minYear={MIN_YEAR_BIRTH}
          onPick={(day) => {
            setPicking(null);
            drawing.goToDay(day);
          }}
          onClose={() => setPicking(null)}
          card
        />
      ) : null}
    </>
  );
}
