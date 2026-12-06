'use client';

// The Month's week (owner 2026-12-06; responsive home spec §3, amended): the upright split's third
// height, the selected day's week in one row over the day's list. Presentational, as MonthPane: the
// container (MonthView, under CalendarHome) owns the store, the selection and the fetches, and hands
// the week's model here through getWeek.
//
// - The bar is the month's (PaneBar): the selected day's month and its other calendar's months as
//   the title (the jump to a date), ‹ › a week each (drop targets while an item is lifted, as the
//   month's), the Gregorian | Hebrew switch, Today while the selected day isn't today. The weekday
//   row is the month's too.
// - The row: all 7 days real, the neighbouring month's included (month.ts buildWeek), drawn by the
//   month's squares (MonthSquaresGrid) at the collapsed split's row height (splitHeights 'week'),
//   with the holidays of every month in it. No pills over it: the selected day's list says a
//   failure, with Retry.
// - A week step moves the selected day 7 days (owner's decision 2: the list follows), so the row
//   always shows the day the list shows. The pane never selects by itself: a chevron, a swipe and
//   the handle's step ask the container (onStepWeek), a tap on a square selects (onSelectDay).
// - The swipe (decision 1): a finger or a pen moving 40 px mostly sideways over the row steps a
//   week, the next one for a move towards the start edge (left in LTR, right in RTL: the row moves
//   with the finger). A mouse uses the chevrons. A press held still for the drag's lift delay (an
//   item lifted, or refused) and a drag the drag layer holds (useLiftGuard) are never a swipe. A
//   square's click within a second of a swipe is the swipe's own: it selects nothing.
// - A new week slides in from the side it came from (150 ms, none under reduced motion).
// - Into the Agenda and out of it (owner 2026-12-07) MonthView cuts the pane's height (clipPx) from
//   its full height to 0 or back, so the handle and the list rise or come down with it.
// - It reports the selected day's month as in view and that month and its neighbours as near, on
//   mount and when the month changes, so the container fetches the week's days.
// - Mobile Mini App rules: 44 px taps (the squares aside, as the month's), nothing under 11 px,
//   logical properties, no hover, the theme's tokens.

import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type Ref } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { addMonths, monthOf, weekOf, type MonthKey } from '@/src/lib/calendar-view/grid';
import { retryFailedHolidays } from '@/src/lib/calendar-view/holidays-client';
import { canStepWeek, loadingWeek, monthBarPx, type MonthModel } from '@/src/lib/calendar-view/month';
import { squareSize } from '@/src/lib/calendar-view/month-layout';
import type { MonthMode } from '@/src/lib/calendar-view/month-mode';
import { monthTitle } from '@/src/lib/calendar-view/month-title';
import type { DayKey, WeekStart } from '@/src/lib/calendar-view/types';
import { LIFT_DELAY_MS, LIFT_TOLERANCE_PX, useLiftGuard } from './DragSurface';
import { MONTH_PANE_CSS, PaneBar, WEEKDAYS_PX, WeekdayRow, type MonthPaneHandle } from './MonthPane';
import { MONTH_SQUARES_CSS, MonthSquaresGrid } from './MonthSquares';

export interface WeekPaneProps {
  today: DayKey;
  weekStart: WeekStart;
  hebrewDates: boolean;
  /** The calendar the title counts its month in. */
  monthMode: MonthMode;
  /** A tap on the switch: the other calendar. The switch shows only with it and Hebrew dates. */
  onMonthMode?: (mode: MonthMode) => void;
  /** weekModels(store) in the Month's calendar: the week holding a day, or null (it then draws as loading). */
  getWeek: (day: DayKey) => MonthModel | null;
  /** The day the list shows: its week is the row, pressed in its square. */
  selected: DayKey;
  /** The row's height (splitHeights 'week') and a square's width (the region's width less GRID_PAD_PX, a seventh). */
  rowPx: number;
  cellPx: number;
  /**
   * The week ↔ Agenda animation (owner 2026-12-07, MonthView's): the pane cut to this height (its bar, weekday row
   * and row, or less) while it closes into the Agenda or opens from it; null or absent otherwise.
   */
  clipPx?: number | null;
  /** A tap on a square (the selected one included). */
  onSelectDay: (day: DayKey) => void;
  /** A week back or on (a chevron, a swipe, a lifted item resting on a chevron): the container moves the selection 7 days. */
  onStepWeek: (delta: -1 | 1) => void;
  /** Today: the container selects today. */
  onToday: () => void;
  /** A tap on the title: the jump to a date. */
  onJump?: () => void;
  /** The selected day's month, and it with its neighbours, when that month changes. */
  onMonthInView: (month: MonthKey) => void;
  onNearMonths: (months: MonthKey[]) => void;
  /** React 19's ref prop: step (a week). */
  ref?: Ref<MonthPaneHandle>;
}

/** How far a finger must move sideways to turn the week, and how much more sideways than up or down. */
export const SWIPE_PX = 40;
const SWIPE_RATIO = 1.5;
/** A square's click this soon after a swipe is the swipe's own: it selects nothing. */
const CLICK_AFTER_SWIPE_MS = 1000;

/** The page's clock for the swipe's click guard (performance.now, Date.now where there is none). */
function now(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

/**
 * Where a finished gesture over the week turns it: 1 the next week, -1 the previous one, null
 * none. A finger's or a pen's move (any pointer but a mouse) of SWIPE_PX or more, SWIPE_RATIO
 * times more sideways than up or down; the next week for a move towards the start edge (left
 * in LTR, right in RTL). Never while `lifted` (a drag holds the finger).
 */
export function weekSwipe(dx: number, dy: number, pointerType: string, rtl: boolean, lifted: boolean): -1 | 1 | null {
  if (lifted || pointerType === 'mouse' || !Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) <= SWIPE_RATIO * Math.abs(dy)) return null;
  return (rtl ? dx > 0 : dx < 0) ? 1 : -1;
}

/** The week holding `day` when its model fits this week start, else the loading one (a day never looks free before it is answered). */
function modelFor(getWeek: WeekPaneProps['getWeek'], day: DayKey, weekStart: WeekStart, today: DayKey, mode: MonthMode): MonthModel {
  const model = getWeek(day);
  const first = weekOf(day, weekStart)[0];
  return model && first !== undefined && model.weeks[0]?.[0]?.day === first ? model : loadingWeek(day, weekStart, today, mode);
}

const noop = () => undefined;

/** A gesture over the row: where it began, and whether the finger stayed still for the lift delay before it moved. */
type Gesture = { id: number; x: number; y: number; at: number; moved: boolean; long: boolean };

export function WeekPane(props: WeekPaneProps) {
  const { today, weekStart, hebrewDates, monthMode, getWeek, selected, rowPx, cellPx, clipPx, ref } = props;
  const t = useTranslations('calendarHome');
  const locale = useLocale();
  const rtl = locale === 'he';
  const live = useRef<WeekPaneProps>(props);
  useLayoutEffect(() => {
    live.current = props;
  });

  const month = monthOf(selected, monthMode);
  const days = weekOf(selected, weekStart);
  const first = days[0] ?? '';
  const model = modelFor(getWeek, selected, weekStart, today, monthMode);
  const monthsKey = [...new Set(days.map((d) => monthOf(d, monthMode)).filter(Boolean))].join(',');
  const holidayMonths = useMemo(() => (monthsKey ? monthsKey.split(',') : []), [monthsKey]);

  // The slide: a new week comes in from the side it came from; the same week keeps it.
  const [shown, setShown] = useState<{ first: DayKey; slide: 'start' | 'end' | null }>({ first, slide: null });
  if (shown.first !== first) setShown({ first, slide: first > shown.first ? 'end' : 'start' });
  const slide = shown.first === first ? shown.slide : first > shown.first ? 'end' : 'start';

  const step = useCallback((delta: -1 | 1) => {
    const p = live.current;
    if (canStepWeek(p.selected, delta, p.today, p.monthMode)) p.onStepWeek(delta);
  }, []);
  useImperativeHandle(ref, () => ({ step }), [step]);

  // The reports: the selected day's month in view and it with its neighbours near, once per month.
  const reported = useRef<MonthKey | null>(null);
  useEffect(() => {
    if (!month || reported.current === month) return;
    // A month whose holidays failed is asked again on the next month change (not on the first report), as the month's.
    if (reported.current !== null) retryFailedHolidays();
    reported.current = month;
    const p = live.current;
    p.onMonthInView(month);
    p.onNearMonths([addMonths(month, -1), month, addMonths(month, 1)].filter(Boolean));
  }, [month]);

  // The swipe.
  const liftGuard = useLiftGuard();
  const gesture = useRef<Gesture | null>(null);
  /** When a swipe ended (now()): a square's click right after it is the swipe's own. */
  const swipedAt = useRef<number | null>(null);
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    swipedAt.current = null;
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp, moved: false, long: false };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId || g.moved) return;
    if (Math.hypot(event.clientX - g.x, event.clientY - g.y) <= LIFT_TOLERANCE_PX) return;
    g.moved = true;
    // Still for the lift delay before it moved: the drag's press (a lift, or a refused one), not a swipe.
    g.long = event.timeStamp - g.at >= LIFT_DELAY_MS;
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    gesture.current = null;
    if (!g || g.id !== event.pointerId) return;
    const delta = weekSwipe(event.clientX - g.x, event.clientY - g.y, event.pointerType, rtl, g.long || liftGuard());
    if (delta === null) return;
    swipedAt.current = now();
    step(delta);
  };
  const onPointerCancel = () => {
    gesture.current = null;
  };

  // A square's tap selects its day, unless it is the click a swipe just left (the finger lifted on a square).
  const selectDay = useCallback((day: DayKey) => {
    const at = swipedAt.current;
    swipedAt.current = null;
    if (at !== null && now() - at < CLICK_AFTER_SWIPE_MS) return;
    live.current.onSelectDay(day);
  }, []);
  const goToday = useCallback(() => live.current.onToday(), []);
  const jump = useCallback(() => live.current.onJump?.(), []);
  const toggleMode = useCallback(() => {
    const p = live.current;
    p.onMonthMode?.(p.monthMode === 'hebrew' ? 'gregorian' : 'hebrew');
  }, []);
  const prev = useCallback(() => step(-1), [step]);
  const next = useCallback(() => step(1), [step]);

  const { title, subtitle } = month ? monthTitle(month, locale, hebrewDates) : { title: '', subtitle: '' };
  const showMode = hebrewDates && props.onMonthMode !== undefined;
  const barStyle = { '--ch-pane-bar': `${monthBarPx(hebrewDates) - WEEKDAYS_PX}px` } as CSSProperties;
  const clipped = clipPx !== undefined && clipPx !== null;
  // The animation to or from the Agenda: cut to clipPx, its height animated by MONTH_PANE_CSS's .is-folding.
  const rootStyle: CSSProperties = clipped ? { ...barStyle, blockSize: `${Math.max(0, clipPx)}px`, overflow: 'hidden' } : barStyle;
  const daysClass = ['ch-week-days', slide ? 'is-slide' : '', slide ? `is-from-${slide}` : ''].filter(Boolean).join(' ');

  return (
    <section className={clipped ? 'ch-pane is-week is-folding' : 'ch-pane is-week'} dir={rtl ? 'rtl' : 'ltr'} style={rootStyle}>
      <style>{MONTH_SQUARES_CSS}</style>
      <style>{MONTH_PANE_CSS}</style>
      <style>{WEEK_PANE_CSS}</style>
      <PaneBar
        title={title}
        subtitle={hebrewDates ? subtitle : null}
        prev={{ label: t('month.previousWeek'), disabled: !canStepWeek(selected, -1, today, monthMode), onClick: prev }}
        next={{ label: t('month.nextWeek'), disabled: !canStepWeek(selected, 1, today, monthMode), onClick: next }}
        mode={showMode ? { hebrew: monthMode === 'hebrew', onToggle: toggleMode } : null}
        onToday={selected !== today ? goToday : null}
        onJump={jump}
      />
      <WeekdayRow weekStart={weekStart} />
      <div
        className="ch-week"
        style={{ blockSize: `${rowPx}px` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      >
        <div key={first} className={daysClass}>
          <MonthSquaresGrid
            model={model}
            month={month}
            today={today}
            selected={selected}
            hebrewDates={hebrewDates}
            size={squareSize(rowPx, cellPx)}
            onSelectDay={selectDay}
            onRetryMonth={noop}
            onChooseCalendars={noop}
            holidayMonths={holidayMonths}
          />
        </div>
      </div>
    </section>
  );
}

/**
 * The week's own styles (the bar, the weekday row and the squares are the month's). The row is
 * the split's week height (set inline), clips, and lets the browser pan only up and down
 * (touch-action: pan-y), so a sideways finger reaches the swipe. A new week slides 24 px in from
 * the side it came from: --ch-week-slide is 1 for a later week (from the end) and -1 for an
 * earlier one, the RTL keyframes mirrored; none under reduced motion. Logical properties only
 * (translateX is the slide's, mirrored by hand); nothing under 11 px; no hover.
 */
export const WEEK_PANE_CSS = `
.ch-week {
  flex: none;
  overflow: hidden;
  touch-action: pan-y;
}
.ch-week-days {
  block-size: 100%;
}
.ch-week-days.is-from-end {
  --ch-week-slide: 1;
}
.ch-week-days.is-from-start {
  --ch-week-slide: -1;
}
.ch-week-days.is-slide {
  animation: ch-week-slide 150ms ease-out;
}
@keyframes ch-week-slide {
  from { transform: translateX(calc(var(--ch-week-slide, 0) * 24px)); opacity: 0.4; }
  to { transform: none; opacity: 1; }
}
.ch-pane[dir='rtl'] .ch-week-days.is-slide {
  animation-name: ch-week-slide-rtl;
}
@keyframes ch-week-slide-rtl {
  from { transform: translateX(calc(var(--ch-week-slide, 0) * -24px)); opacity: 0.4; }
  to { transform: none; opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .ch-week-days.is-slide {
    animation: none;
  }
}
`;
