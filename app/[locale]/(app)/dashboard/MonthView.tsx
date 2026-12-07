'use client';

// The Month (responsive home release 2, spec §1–§4; Rulings 1–10): one screen, the month
// and the selected day's list together. Presentational: CalendarHome owns the store, the
// fetches, the focus (the month sought and the selected day), the view (kept for the session), and
// Telegram's BackButton and swipes. This file lays the parts out and measures the room.
//
// - The region (.ch-mv) is the rest of the viewport under the header and the tab bar
//   (--ch-top-h) and the safe areas above, down to the screen's bottom edge, and clips: the
//   page never scrolls on the Month, only the pane's months and the day's list do (two inner
//   scrollers). The bottom safe area (the home indicator) is inside it: the list scrolls under
//   it and pads its own end by it, the wide pane's months end above it, and the grown split's
//   peek stays clear of it (a hidden probe measures it with the region).
// - Wide (WIDE_QUERY: 600 px or wider and landscape): the pane and the day's list side by side,
//   2fr 1fr, the pane first in reading order, so on the right in Hebrew. The pane fills the
//   region's height, so no split height (scrollerPx null).
// - Upright: the split. The pane on top, its scroller as tall as splitHeights says for the
//   region measured (collapsed or grown), then the handle, then the list filling the rest. The
//   scroller's height animates over 200 ms (none under prefers-reduced-motion). Grown, a tap on
//   a square selects it and collapses, and the list is a peek whose tap collapses. The week
//   (owner 2026-12-06): the week pane (WeekPane) instead of the month's, one row of the
//   collapsed split's height over the list; its steps go to the container (onStepWeek). Wide
//   ignores it, as it ignores grown.
// - The live handle (owner 2026-12-07; live-split.ts): upright, the region is the home's live
//   controller's target. While a finger drags the handle the region carries data-live and the
//   area's height (--ch-live-pane, the pane clipped by clip-path) and the month scroller's
//   (--ch-live-scroller), the selected week's month's squares shifted inline between the week and
//   the split (its shift layer, never its box: the scroller snaps to the box and would follow it),
//   and the pane under the finger (the week's below the week's height); on release that is cleared
//   in the same task as the state that starts the transition from there (a fold, the week's close or
//   open at their end phase, or the scroller's own), so nothing jumps.
// - The region is measured before the pane mounts (a layout effect, before paint), so the pane
//   opens on the split's real height; one ResizeObserver on the region follows it after (the
//   window's resize where there is none).
// - The banners and "N calendars aren't available · Choose again" go at the top of the list's
//   scroller (spec §1), above the day's header; a source that failed on the selected day is a
//   row under the header, with Retry for that day's month (its pill may be off screen).
// - A row tapped in the list opens D's ItemSheet: the container holds the selection (its
//   BackButton closes the sheet), and the sheet shows the row as the latest answer has it, else
//   as it was tapped. The jump to a date is the editor's date sheet. Both sit outside the region.
// - Drag to move (editor upgrades spec §4): with `drag`, the region and the sheets sit in a
//   DragLayer (DragSurface), so the list's rows and the large squares' chips lift and drop on
//   any square; resting on a chevron scrolls the pane a month (Ruling 5). The Agenda has none.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslations } from 'next-intl';
import { MIN_YEAR_BIRTH } from '@/src/lib/calendar-view/year-limits';
import { sameItemRow, type AgendaRow } from '@/src/lib/calendar-view/agenda';
import { monthFirstDay, monthOf, weekRowOf, type MonthKey } from '@/src/lib/calendar-view/grid';
import type { HomeView, MonthSplit } from '@/src/lib/calendar-view/home-storage';
import { monthBarPx, withWeekRow, type MonthFocus, type MonthModel, type MonthNotice } from '@/src/lib/calendar-view/month';
import { GRID_PAD_PX, SETTLE_MS, WIDE_QUERY, splitHeights, type SplitLayout } from '@/src/lib/calendar-view/month-layout';
import type { MonthMode } from '@/src/lib/calendar-view/month-mode';
import type { DayStatus } from '@/src/lib/calendar-view/store';
import type { DayKey, SourceName, WeekStart } from '@/src/lib/calendar-view/types';
import { useMediaQuery } from '@/src/lib/calendar-view/use-media';
import { DatePickerSheet } from './DatePickerSheet';
import { DayPanel } from './DayPanel';
import { DragLayer, type DragLayerProps } from './DragSurface';
import { ItemSheet, type SheetActions } from './ItemSheet';
import { MonthPane, nextFrame, reducedMotion, type MonthPaneHandle, type PaneFold } from './MonthPane';
import { SPLIT_HANDLE_CSS, SplitHandle } from './SplitHandle';
import { WeekPane } from './WeekPane';
import { useLiveSplit, type LiveGeometry, type LiveTarget } from './live-split';
import { REGION_DECLS } from './region-css';

/** Drag to move: the DragLayer's props but its month turn, which MonthView gives the pane (Ruling 5). */
export type MonthDrag = Omit<DragLayerProps, 'children' | 'onNav'>;

export interface MonthViewProps {
  /** The facts the Month draws with: the pinned ones, or the last ones through a store drop. */
  today: DayKey;
  tz: string;
  weekStart: WeekStart;
  hebrewDates: boolean;
  /** The calendar the Month counts its months in: the span's, the focus's and the seek's months are of its kind. */
  monthMode: MonthMode;
  /** The bar's Gregorian | Hebrew switch: the other calendar (shown only with Hebrew dates). */
  onMonthMode?: (mode: MonthMode) => void;
  /** Show the selected day's Daf Yomi page (CalendarHomeProps.dafYomi). */
  dafYomi?: boolean;
  /** The span's months, oldest first (grid.ts spanMonths), memoized. */
  months: readonly MonthKey[];
  /** monthModels(store): a month's model, or null (it then draws as loading). */
  getMonth: (month: MonthKey) => MonthModel | null;
  /** weekModels(store) in the Month's calendar: the week holding a day, or null (the week draws it loading). */
  getWeek: (day: DayKey) => MonthModel | null;
  /** The week's step (a chevron, a swipe, a lifted item on a chevron): the container moves the selection 7 days. */
  onStepWeek: (delta: -1 | 1) => void;
  /** The month the pane was last sent to, and the day the list shows. */
  focus: MonthFocus;
  /** Where the pane goes: its month on mount, and again on each new seq (Today, the jump). */
  seek: { month: MonthKey; seq: number };
  /** The upright split: collapsed, the month grown, or the week (the session's view). */
  split: MonthSplit;
  /** The handle, the peek, a square while grown: the next view (the week's step up is the Agenda). */
  onSplit: (next: HomeView, opts?: { select?: DayKey }) => void;
  /** Upright, a visually hidden "Agenda" button before the handle (a screen reader's way back; a click is the handle's tap). */
  onAgenda?: () => void;
  /** The week was opened from the Agenda step (read on mount): its pane opens from 0 (owner 2026-12-07). */
  openFromAgenda?: boolean;
  /** The selected day's list: dayRows(store, day), dayStatus(store, day) and dayNotices(store, day). */
  dayRows: { rows: AgendaRow[]; status: DayStatus; notices: MonthNotice[] };
  /** homeNotices(store).unavailableCalendars: chosen Google calendars that are gone. */
  unavailableCalendars: number;
  /** The home's banners (HomeBanners), at the top of the list on the Month (spec §1). */
  banners: ReactNode;
  /** The row whose item sheet is open, or null. The container holds it. */
  selected: AgendaRow | null;
  /** A tap on a row: open its sheet (the row), or close it (null). */
  onSelect: (row: AgendaRow | null) => void;
  /** The open sheet's reminder actions (the container owns the request). */
  sheetActions?: SheetActions;
  /** A tap on a square: that day selected. */
  onSelectDay: (day: DayKey) => void;
  /** The pane's reports, for the container's wanted months and the span. */
  onMonthInView: (month: MonthKey) => void;
  onNearMonths: (months: MonthKey[]) => void;
  onNeedMonths: (edge: 'before' | 'after') => void;
  /** The bar's Today: today selected and its month sought. */
  onToday: () => void;
  /** A tap on the month's name: the jump to a date. */
  onJump?: () => void;
  /** Retry on a month's pill: the container asks that month's window again. */
  onRetryMonth: (month: MonthKey, source: SourceName) => void;
  /** "Choose again": the existing select-calendars page. */
  onChooseCalendars: () => void;
  /** The jump's sheet while it is open: the day it opens on, the day picked, and its close. The container holds it (its BackButton closes it). */
  jump?: { value: DayKey; onPick: (day: DayKey) => void; onClose: () => void } | null;
  /** Drag to move; absent: nothing lifts. */
  drag?: MonthDrag;
}

/** The region's size and its bottom safe area (the probe's height). */
type Box = { h: number; w: number; inset: number };

/**
 * The fold between the split and the week (owner 2026-12-06) while it runs: into the week ('fold':
 * the month stays, clipped from the split's height to the week row's while the selected week moves
 * to the top, and the week comes after) or out of it ('unfold': the month comes clipped to the row
 * with the week at the top, and opens). `row` of `weeks` is the selected week in its month. And
 * between the week and the Agenda (owner 2026-12-07): 'close' (the week stays while its pane closes
 * to 0, then the Agenda step comes) and 'open' (the week comes, mounted from the Agenda, with its
 * pane at 0, and opens); `row` and `weeks` are 0 there. Phase 0 is the start, drawn first, phase 1
 * the end, two frames later, which the CSS animates to.
 */
type Fold = { kind: 'fold' | 'unfold' | 'close' | 'open'; row: number; weeks: number; phase: 0 | 1 };

/**
 * The fold a change of the split's layout starts: from the split into the week while the selected day
 * lies in the month in view (`paneMonth`), out of the week into the split; none under reduced motion,
 * wide, or for any other change. A step back during a fold drops it (the month is still there).
 */
function foldFor(was: SplitLayout | null, now: SplitLayout | null, running: Fold | null, paneMonth: MonthKey | null, selected: DayKey, monthMode: MonthViewProps['monthMode'], weekStart: MonthViewProps['weekStart']): Fold | null {
  if (reducedMotion()) return null;
  if (was === 'split' && now === 'week') {
    const at = paneMonth ? weekRowOf(paneMonth, selected, weekStart) : null;
    return at ? { kind: 'fold', ...at, phase: 0 } : null;
  }
  if (was === 'week' && now === 'split' && running?.kind !== 'fold') {
    const at = weekRowOf(monthOf(selected, monthMode), selected, weekStart);
    return at ? { kind: 'unfold', ...at, phase: 0 } : null;
  }
  return null;
}

/** The open sheet's item as the selected day's latest rows have it (a refetch may have changed it), else as it was tapped. */
function latestRow(rows: readonly AgendaRow[], selected: AgendaRow): AgendaRow {
  return sameItemRow(rows, selected) ?? selected;
}

function StateIcon() {
  return (
    <svg className="ch-icon ch-state-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5.5M12 16.5v.01" />
    </svg>
  );
}

/** "N calendars aren't available · Choose again", once, at the top of the list (Ruling 4, spec §1). DayPanel brings AGENDA_CSS. */
function UnavailableRow({ count, onChooseCalendars }: { count: number; onChooseCalendars: () => void }) {
  const t = useTranslations('calendarHome');
  return (
    <div className="ch-states">
      <div className="ch-state" role="status">
        <StateIcon />
        <span className="ch-state-text">{t('state.unavailable', { count })}</span>
        <button type="button" className="ch-btn ch-state-action" onClick={onChooseCalendars}>
          {t('actions.chooseAgain')}
        </button>
      </div>
    </div>
  );
}

/**
 * The jump to a date (owner 2026-11-17): the editor's date sheet over the reach's years (1900 …
 * 2100), opening on the selected day or the month in view in the Month's calendar (its Hebrew side
 * while Hebrew months show), with the Gregorian | Hebrew switch while the home shows Hebrew dates.
 */
function JumpSheet({ value, onPick, onClose, today, weekStart, hebrewDates, monthMode }: NonNullable<MonthViewProps['jump']> & Pick<MonthViewProps, 'today' | 'weekStart' | 'hebrewDates' | 'monthMode'>) {
  const t = useTranslations('calendarHome');
  return (
    <DatePickerSheet
      label={t('month.jumpSheet')}
      value={value}
      today={today}
      weekStart={weekStart}
      hebrewDates={hebrewDates}
      mode={monthMode}
      minYear={MIN_YEAR_BIRTH}
      onPick={onPick}
      onClose={onClose}
      card
    />
  );
}

export function MonthView(props: MonthViewProps) {
  const { drag, jump, selected, dayRows, today, tz, weekStart, hebrewDates, monthMode, onSelect, sheetActions } = props;
  const paneRef = useRef<MonthPaneHandle | null>(null);
  const onNav = useCallback((delta: -1 | 1) => paneRef.current?.step(delta), []);
  const sheetRow = selected ? latestRow(dayRows.rows, selected) : null;
  const view = (
    <>
      <MonthRegion {...props} paneRef={paneRef} />
      {sheetRow ? <ItemSheet row={sheetRow} today={today} tz={tz} onClose={() => onSelect(null)} actions={sheetActions} /> : null}
      {jump ? <JumpSheet {...jump} today={today} weekStart={weekStart} hebrewDates={hebrewDates} monthMode={monthMode} /> : null}
    </>
  );
  return drag ? (
    <DragLayer {...drag} onNav={onNav}>
      {view}
    </DragLayer>
  ) : (
    view
  );
}

/** The region: measured, then the pane, the handle (upright) and the day's list. */
function MonthRegion({
  today,
  tz,
  weekStart,
  hebrewDates,
  monthMode,
  onMonthMode,
  dafYomi,
  months,
  getMonth,
  getWeek,
  onStepWeek,
  focus,
  seek,
  split,
  onSplit,
  onAgenda,
  openFromAgenda,
  dayRows,
  unavailableCalendars,
  banners,
  onSelect,
  onSelectDay,
  onMonthInView,
  onNearMonths,
  onNeedMonths,
  onToday,
  onJump,
  onRetryMonth,
  onChooseCalendars,
  paneRef,
}: MonthViewProps & { paneRef: RefObject<MonthPaneHandle | null> }) {
  const wide = useMediaQuery(WIDE_QUERY);
  const regionRef = useRef<HTMLDivElement | null>(null);
  const insetRef = useRef<HTMLSpanElement | null>(null);
  /** The region's size; null until measured (the pane and the list wait for it, before paint). */
  const [box, setBox] = useState<Box | null>(null);

  const measure = useCallback(() => {
    const el = regionRef.current;
    if (!el) return;
    const next = { h: el.clientHeight, w: el.clientWidth, inset: insetRef.current?.clientHeight ?? 0 };
    setBox((was) => (was && was.h === next.h && was.w === next.w && was.inset === next.inset ? was : next));
  }, []);

  // The first measure, before paint.
  useLayoutEffect(() => {
    measure();
  }, [measure]);

  // Then one ResizeObserver on the region (a rotation, Telegram's expand, the header's height)
  // and the probe (Telegram's safe area arriving); where there is none (an old WebView), the
  // window's resizes stand in.
  useEffect(() => {
    const el = regionRef.current;
    if (!el) return;
    let observer: ResizeObserver | null = null;
    if (typeof window.ResizeObserver === 'function') {
      try {
        observer = new window.ResizeObserver(measure);
        observer.observe(el);
        if (insetRef.current) observer.observe(insetRef.current);
      } catch (err) {
        console.warn('[month view] ResizeObserver failed, following the window instead:', err);
        observer = null;
      }
    }
    if (observer) return () => observer.disconnect();
    window.addEventListener('resize', measure, { passive: true });
    return () => window.removeEventListener('resize', measure);
  }, [measure]);

  /** The upright split's layout; null when wide (the side-by-side layout has none). */
  const layout = wide ? null : split;
  const grown = layout === 'grown';
  const cellPx = box ? (box.w - GRID_PAD_PX) / 7 : 0;
  const heights = box && layout ? splitHeights(box.h, monthBarPx(hebrewDates), cellPx, layout, box.inset) : null;
  /** The collapsed split's heights: the month's while it folds into the week. */
  const splitPx = box && layout ? splitHeights(box.h, monthBarPx(hebrewDates), cellPx, 'split', box.inset) : null;

  // The fold (owner 2026-12-06): started in the render that sees the layout change, so the month is never
  // unmounted and mounted again in between; the month in view is the pane's own report.
  const [paneMonth, setPaneMonth] = useState<MonthKey | null>(null);
  const reportInView = useCallback(
    (month: MonthKey) => {
      setPaneMonth(month);
      onMonthInView(month);
    },
    [onMonthInView],
  );
  const [fold, setFold] = useState<Fold | null>(() =>
    openFromAgenda === true && layout === 'week' && !reducedMotion() ? { kind: 'open', row: 0, weeks: 0, phase: 0 } : null,
  );
  // The latest onSplit, for the close's end (its timer outlives the render that started it).
  const liveSplit = useRef(onSplit);
  useLayoutEffect(() => {
    liveSplit.current = onSplit;
  });
  // The handle: up from the week closes the week's pane first, then the Agenda step comes; anything else at once.
  const step = useCallback(
    (next: HomeView) => {
      if (next === 'agenda' && layout === 'week' && !reducedMotion()) setFold({ kind: 'close', row: 0, weeks: 0, phase: 0 });
      else onSplit(next);
    },
    [layout, onSplit],
  );
  /**
   * What a live release decided with its layout change: its fold (starting at its end, from where the finger left the
   * area) or none at all (the scroller's own height change); null when no live release is behind the change.
   */
  const [settled, setSettled] = useState<{ fold: Fold | null } | null>(null);
  const [seenLayout, setSeenLayout] = useState<SplitLayout | null>(layout);
  if (seenLayout !== layout) {
    setSeenLayout(layout);
    setFold(settled !== null ? settled.fold : foldFor(seenLayout, layout, fold, paneMonth, focus.selected, monthMode, weekStart));
    if (settled !== null) setSettled(null);
  }
  /** While a finger drags the handle: the pane under it (the week's below the week's height, else the month's). */
  const [livePane, setLivePane] = useState<'week' | 'month' | null>(null);
  // Phase 0 is drawn first; two frames later (so the start has been styled) the end, then SETTLE_MS to the end of it.
  useEffect(() => {
    if (!fold) return;
    if (fold.phase === 0) {
      let inner: (() => void) | null = null;
      const outer = nextFrame(() => {
        inner = nextFrame(() => setFold((f) => (f === fold ? { ...fold, phase: 1 } : f)));
      });
      return () => {
        outer();
        inner?.();
      };
    }
    const timer = setTimeout(() => {
      setFold((f) => (f === fold ? null : f));
      if (fold.kind === 'close') liveSplit.current('agenda');
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [fold]);

  // The week's row (at least the tap floor: a small phone's split squeezes its rows, the week doesn't).
  const weekRowPx = box && layout ? splitHeights(box.h, monthBarPx(hebrewDates), cellPx, 'week', box.inset).rowPx : 0;
  // The week shows once its row has a height (a region measured with room for it), and the fold into it has ended;
  // while a finger drags, the pane under it.
  const week = livePane !== null ? livePane === 'week' : layout === 'week' && weekRowPx > 0 && fold?.kind !== 'fold';
  // The month's scroller: the layout's, or the split's while it folds into the week.
  const monthPx = layout === 'week' ? splitPx?.scrollerPx : heights?.scrollerPx;
  const scrollerPx = monthPx !== undefined && monthPx > 0 ? monthPx : null;
  const into = fold !== null && (fold.kind === 'fold') === (fold.phase === 1);
  const paneFold: PaneFold | null =
    fold && splitPx && (fold.kind === 'fold' || fold.kind === 'unfold') ? { row: fold.row, weeks: fold.weeks, clipPx: into ? weekRowPx : splitPx.scrollerPx, shift: into } : null;
  // The week's pane between the week and the Agenda: its full height (the bar, the weekday row, the row) or 0.
  const weekClip = fold && (fold.kind === 'close' || fold.kind === 'open') ? ((fold.kind === 'close') === (fold.phase === 0) ? monthBarPx(hebrewDates) + weekRowPx : 0) : null;

  // The day a drag folds the month into the week around (owner 2026-12-07, "dragging can show one date range, releasing
  // jumps to another"): the selected day when it is in the month in view; else today when it is; else that month's first
  // day. The drag shows that day's week, and a release on the week or the Agenda selects it, so what the finger saw is
  // what it gets.
  const anchorMonth = paneMonth ?? monthOf(focus.selected, monthMode);
  const anchorDay =
    monthOf(focus.selected, monthMode) === anchorMonth ? focus.selected : monthOf(today, monthMode) === anchorMonth ? today : monthFirstDay(anchorMonth) || focus.selected;
  // While the month folds into the week or a finger drags between them, the selected week's row draws all 7 days, as the
  // week row does (a month's row leaves another month's days blank), so no day comes or goes at the hand-over.
  const fillRow = livePane === 'month' || fold?.kind === 'fold' || fold?.kind === 'unfold';
  const paneGetMonth = useMemo(() => {
    if (!fillRow) return getMonth;
    const week = getWeek(anchorDay);
    const month = monthOf(anchorDay, monthMode);
    return (key: MonthKey) => {
      const model = getMonth(key);
      return model && week && key === month ? withWeekRow(model, week, anchorDay) : model;
    };
  }, [fillRow, getMonth, getWeek, anchorDay, monthMode]);

  // The handle that follows the finger (owner 2026-12-07; live-split.ts): this region is the controller's target while
  // upright. A frame writes the region directly (data-live and two CSS variables, and the selected week's month shifted
  // inline), never rendering but when the pane under the finger changes; a release clears that and starts the transition
  // from there: the fold or the week's close and open at their end phase, or beyond the split the scroller's own.
  const live = useLiveSplit();
  const bar = monthBarPx(hebrewDates);
  const geometry: LiveGeometry | null =
    box && layout !== null && splitPx && weekRowPx > 0
      ? { week: bar + weekRowPx, split: bar + splitPx.scrollerPx, grown: bar + splitHeights(box.h, bar, cellPx, 'grown', box.inset).scrollerPx }
      : null;
  const current = useRef({ geometry, bar, layout, fold, livePane, anchorDay, selected: focus.selected, monthMode, weekStart, onSplit });
  useLayoutEffect(() => {
    current.current = { geometry, bar, layout, fold, livePane, anchorDay, selected: focus.selected, monthMode, weekStart, onSplit };
  });
  /** The month's shift layer moved inline during a drag, to clear on release. */
  const shifted = useRef<HTMLElement | null>(null);
  /** The live state off the region: its attribute, its variables and the shifted month's transform (its shift layer's). */
  const clearLive = useCallback(() => {
    const region = regionRef.current;
    region?.removeAttribute('data-live');
    region?.style.removeProperty('--ch-live-pane');
    region?.style.removeProperty('--ch-live-scroller');
    if (shifted.current) shifted.current.style.transform = '';
    shifted.current = null;
  }, []);
  const [target] = useState<LiveTarget>(() => {
    /** The anchor day's week in its month (the month in view): its row and the month's rows. */
    const anchor = () => {
      const c = current.current;
      const month = monthOf(c.anchorDay, c.monthMode);
      const at = weekRowOf(month, c.anchorDay, c.weekStart);
      return at ? { month, ...at } : null;
    };
    return {
      geometry: () => current.current.geometry,
      frame(h) {
        const c = current.current;
        const geo = c.geometry;
        const region = regionRef.current;
        if (!geo || !region) return;
        if (c.fold) setFold(null);
        const pane = h < geo.week ? 'week' : 'month';
        if (c.livePane !== pane) {
          current.current = { ...c, livePane: pane };
          setLivePane(pane);
        }
        region.setAttribute('data-live', '');
        region.style.setProperty('--ch-live-pane', `${h}px`);
        region.style.setProperty('--ch-live-scroller', `${(h <= geo.split ? geo.split : h) - c.bar}px`);
        // Between the week and the split the selected week's month moves up by what is left of the way to the week.
        const at = pane === 'month' && h < geo.split ? anchor() : null;
        // The month's shift layer, never its box: the scroller snaps to the box and would follow it (owner 2026-12-07).
        const box = at ? (paneRef.current?.monthShift?.(at.month) ?? null) : null;
        if (shifted.current && shifted.current !== box) shifted.current.style.transform = '';
        shifted.current = box;
        if (box && at) {
          const p = Math.max(0, Math.min(1, (h - geo.week) / (geo.split - geo.week)));
          box.style.transform = `translateY(${(-(1 - p) * at.row * 100) / at.weeks}%)`;
        }
      },
      settle(next, h) {
        const c = current.current;
        const geo = c.geometry;
        clearLive();
        current.current = { ...c, livePane: null };
        setLivePane(null);
        if (!geo) return;
        const fromWeekPane = h < geo.week;
        let fold: Fold | null = null;
        if (!reducedMotion()) {
          if (fromWeekPane) {
            if (next === 'agenda') fold = { kind: 'close', row: 0, weeks: 0, phase: 1 };
            else if (next === 'week') fold = { kind: 'open', row: 0, weeks: 0, phase: 1 };
          } else {
            const at = anchor();
            if (at && next === 'week') fold = { kind: 'fold', row: at.row, weeks: at.weeks, phase: 1 };
            else if (at && next === 'split' && h < geo.split) fold = { kind: 'unfold', row: at.row, weeks: at.weeks, phase: 1 };
          }
        }
        // Into the Agenda the week's pane closes first (the close's end then gives the Agenda the region).
        const layoutNext: HomeView = fold?.kind === 'close' ? 'week' : next;
        // Onto the week or the Agenda the anchor day becomes the selected one (the week the finger saw).
        const select = (next === 'week' || next === 'agenda') && c.anchorDay !== c.selected ? c.anchorDay : undefined;
        if (layoutNext !== c.layout) {
          setSettled({ fold });
          c.onSplit(layoutNext, select ? { select } : undefined);
        } else {
          setFold(fold);
        }
      },
    };
  });
  const upright = layout !== null;
  useLayoutEffect(() => {
    if (!live || !upright || !box) return;
    live.register(target);
    return () => {
      live.register(null);
      // Unregistered mid-drag (the window turned wide, the region going): nothing settles it, so its live state goes here.
      clearLive();
      current.current = { ...current.current, livePane: null };
      setLivePane(null);
    };
  }, [live, upright, box, target, clearLive]);

  // Grown, a tap on a square selects it and collapses, so the person sees that day's list.
  const selectDay = useCallback(
    (day: DayKey) => {
      onSelectDay(day);
      if (grown) onSplit('split');
    },
    [onSelectDay, onSplit, grown],
  );
  const collapse = useCallback(() => onSplit('split'), [onSplit]);
  // Retry on the list's failed row: the selected day's month in the Month's calendar, for that source.
  const selectedDay = focus.selected;
  const retryDay = useCallback((source: SourceName) => onRetryMonth(monthOf(selectedDay, monthMode), source), [onRetryMonth, selectedDay, monthMode]);

  const className = wide ? 'ch-mv is-wide' : grown ? 'ch-mv is-split is-grown' : week ? 'ch-mv is-split is-week' : 'ch-mv is-split';
  const t = useTranslations('calendarHome');
  return (
    <div className={className} ref={regionRef}>
      <style>{MONTH_VIEW_CSS}</style>
      <span className="ch-mv-inset" ref={insetRef} aria-hidden="true" />
      {box ? (
        <>
          {week ? (
            <WeekPane
              key={monthMode}
              ref={paneRef}
              today={today}
              weekStart={weekStart}
              hebrewDates={hebrewDates}
              monthMode={monthMode}
              onMonthMode={onMonthMode}
              getWeek={getWeek}
              selected={livePane === 'week' ? anchorDay : focus.selected}
              rowPx={weekRowPx}
              cellPx={cellPx}
              clipPx={weekClip}
              onSelectDay={onSelectDay}
              onStepWeek={onStepWeek}
              onToday={onToday}
              onJump={onJump}
              onMonthInView={reportInView}
              onNearMonths={onNearMonths}
            />
          ) : (
            <MonthPane
              key={monthMode}
              ref={paneRef}
              months={months}
              today={today}
              weekStart={weekStart}
              hebrewDates={hebrewDates}
              monthMode={monthMode}
              onMonthMode={onMonthMode}
              getMonth={paneGetMonth}
              selected={focus.selected}
              seek={livePane === 'month' ? { month: monthOf(anchorDay, monthMode), seq: seek.seq } : seek}
              scrollerPx={scrollerPx}
              fold={paneFold}
              onSelectDay={selectDay}
              onMonthInView={reportInView}
              onNearMonths={onNearMonths}
              onNeedMonths={onNeedMonths}
              onToday={onToday}
              onJump={onJump}
              onRetryMonth={onRetryMonth}
              onChooseCalendars={onChooseCalendars}
            />
          )}
          {layout === null ? null : (
            <>
              <style>{SPLIT_HANDLE_CSS}</style>
              {onAgenda ? (
                <button type="button" className="ch-visually-hidden" onClick={onAgenda}>
                  {t('tabs.agenda')}
                </button>
              ) : null}
              <SplitHandle split={layout} onToggle={step} />
            </>
          )}
          <DayPanel
            day={focus.selected}
            today={today}
            tz={tz}
            hebrewDates={hebrewDates}
            dafYomi={dafYomi}
            rows={dayRows.rows}
            status={dayRows.status}
            notices={dayRows.notices}
            onRetry={retryDay}
            onChooseCalendars={onChooseCalendars}
            top={
              banners || unavailableCalendars > 0 ? (
                <>
                  {banners}
                  {unavailableCalendars > 0 ? <UnavailableRow count={unavailableCalendars} onChooseCalendars={onChooseCalendars} /> : null}
                </>
              ) : undefined
            }
            peek={grown}
            onPeek={collapse}
            onOpenItem={onSelect}
          />
        </>
      ) : null}
    </div>
  );
}

/**
 * The region's styles, on the home's tokens. The region is the stable viewport less the header
 * and the tab bar (--ch-top-h, published by HomeTop) and the safe areas above it, down to the
 * screen's bottom edge, and clips; inside it a column (upright: the pane at the split's height,
 * the handle, the list filling the rest) or a 2fr 1fr grid (wide: the pane and the list, each
 * the region's height, the list's start edge a separator). The bottom safe area: the list pads
 * its own end by it (DAY_PANEL_CSS), the wide pane by it too (its scroller ends above it, still
 * whole months tall), and .ch-mv-inset, a hidden probe out of the flow, is as tall as it, so the
 * grown split keeps its peek clear of it. The handle's 44 px touch area reaches 22 px over the
 * list's top (never over the pane's last week row), so it sits above it (z-index 1). The split's
 * height change animates on the pane's scroller (its inline block-size is what changes), none
 * under reduced motion. The parts bring their own styles (the pane the squares' and its own,
 * the list the Agenda's rows and its own; the handle's is rendered with it here). Logical
 * properties only; no hover; overflow only on the region (the pane's and the list's scrollers
 * are their own).
 */
export const MONTH_VIEW_CSS = `
.ch-mv {${REGION_DECLS}}
.ch-mv-inset {
  position: absolute;
  inset-block-start: 0;
  inset-inline-start: 0;
  inline-size: 0;
  block-size: max(env(safe-area-inset-bottom, 0px), var(--tg-safe-area-inset-bottom, 0px));
  visibility: hidden;
  pointer-events: none;
}
.ch-mv.is-split > .ch-pane {
  flex: none;
}
.ch-mv.is-split > .ch-dp {
  flex: 1 1 0;
  block-size: auto;
  min-block-size: 0;
}
.ch-mv.is-split > .ch-handle {
  z-index: 1;
}
.ch-mv .ch-pane-scroller {
  transition: block-size 200ms ease-out;
}
.ch-mv[data-live] > .ch-pane {
  block-size: var(--ch-live-pane) !important;
  clip-path: inset(0);
  transition: none !important;
}
.ch-mv[data-live] .ch-pane-scroller {
  block-size: var(--ch-live-scroller) !important;
  transition: none;
}
.ch-mv.is-wide {
  display: grid;
  grid-template-columns: 2fr 1fr;
  grid-template-rows: minmax(0, 1fr);
}
.ch-mv.is-wide > .ch-pane,
.ch-mv.is-wide > .ch-dp {
  min-block-size: 0;
  block-size: 100%;
}
.ch-mv.is-wide > .ch-pane {
  padding-block-end: max(env(safe-area-inset-bottom, 0px), var(--tg-safe-area-inset-bottom, 0px));
}
.ch-mv.is-wide > .ch-dp {
  border-inline-start: 1px solid var(--ch-separator);
}
@media (prefers-reduced-motion: reduce) {
  .ch-mv .ch-pane-scroller {
    transition: none;
  }
}
`;
