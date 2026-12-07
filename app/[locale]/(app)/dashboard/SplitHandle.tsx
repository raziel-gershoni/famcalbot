'use client';

// The Month's split handle (spec 2026-11-19 §3, plan Task 5): the bar between the month and the
// day's list on an upright window. A real button with four steps (owner 2026-12-06): the month
// grown over the list, the split, the selected day's week, and the Agenda (the calendar gone, the
// handle on top of it). A drag moves one step: down grows (Agenda → week → split → grown), up
// shrinks (grown → split → week → Agenda). A tap or Enter/Space toggles the split and the grown
// month as before, from the week opens the split and from the Agenda the week. ArrowUp and
// ArrowDown step as a drag up and down does. Its name says what a tap does: "Show the month
// bigger" / "smaller", and on the Agenda "Show the week". It is never a drag source (an item lifted from a list is the drag
// library's; this is not), and only it carries touch-action: none so the finger moves the bar, not
// the page.
//
// The bar takes 22 px (HANDLE_PX); its touch area reaches 22 px below it (HANDLE_TOUCH_PX: padding
// plus a negative margin at its end, so the layout still gives it 22 px), 44 px in all, the home's
// tap floor. Nothing reaches above the bar: there it would cover the month's last week row (a tap on
// a square would resize the split, a drop there would miss); below it is the list's top.
//
// Pointer events with capture: on release, a move under HANDLE_TAP_PX is a tap (toggle), a longer
// one down grows a step, up shrinks one. Inside a home the live controller (live-split.ts, owner
// 2026-12-07) takes the gesture at pointerdown: the area then follows the finger and the controller
// settles the release (its tap included), and the handle only keeps its click guard. A click within CLICK_AFTER_UP_MS of a pointer gesture's release is
// that gesture's own (already answered), so it never toggles twice; any other click (the keyboard's,
// an assistive technology's, also after a drag that sent no click) toggles.

import { useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { useTranslations } from 'next-intl';
import type { HomeView } from '@/src/lib/calendar-view/home-storage';
import { HANDLE_PX, HANDLE_TAP_PX, HANDLE_TOUCH_PX } from '@/src/lib/calendar-view/month-layout';
import { useLiveSplit, type LiveEvents } from './live-split';

export interface SplitHandleProps {
  /** The step now: grown (the list is a peek), the split, the week, or the Agenda. */
  split: HomeView;
  onToggle: (next: HomeView) => void;
}

/** The steps from the most calendar to the least. */
const STEPS: readonly HomeView[] = ['grown', 'split', 'week', 'agenda'];

/**
 * Where a gesture takes the view: a tap toggles the split and the grown month (from the week, the
 * split; from the Agenda, the week); up shrinks the calendar a step, down grows it one. null: nothing
 * to do (up from the Agenda, down from grown).
 */
export function handleStep(split: HomeView, gesture: 'tap' | 'up' | 'down'): HomeView | null {
  if (gesture === 'tap') return split === 'split' ? 'grown' : split === 'agenda' ? 'week' : 'split';
  const at = STEPS.indexOf(split) + (gesture === 'up' ? 1 : -1);
  return STEPS[at] ?? null;
}

/** A click this soon after a pointer gesture's release is that gesture's own click (a drag may send none). */
const CLICK_AFTER_UP_MS = 1000;

export function SplitHandle({ split, onToggle }: SplitHandleProps) {
  const t = useTranslations('calendarHome');
  const startY = useRef<number | null>(null);
  // When a pointer gesture ended (its event's timeStamp): the click the browser sends after it is already answered.
  const upAt = useRef<number | null>(null);
  const grown = split === 'grown';
  // The home's live controller (owner 2026-12-07): a drag the area follows; when it takes a gesture, the release is its.
  const live = useLiveSplit();
  const owned = useRef(false);
  /** The pointer the handle's gesture is with; another one (a second finger) is ignored until it ends. */
  const activeId = useRef<number | null>(null);

  /** Goes where the gesture takes the split; false when there is nowhere to go. */
  const go = (gesture: 'tap' | 'up' | 'down'): boolean => {
    const next = handleStep(split, gesture);
    if (next === null) return false;
    onToggle(next);
    return true;
  };
  const toggle = () => void go('tap');

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    // A second finger while a gesture runs (this handle's, or the controller's from another handle) does nothing.
    if ((activeId.current !== null && activeId.current !== event.pointerId) || live?.busy() === true) return;
    activeId.current = event.pointerId;
    upAt.current = null;
    startY.current = event.clientY;
    owned.current = live?.begin({ pointerId: event.pointerId, clientY: event.clientY, pointerType: event.pointerType, buttons: event.buttons }, split, event.currentTarget as unknown as LiveEvents) === true;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch (err) {
      // A pointer that is already gone: the gesture still ends in pointerup or pointercancel.
      console.warn('[month] split handle: pointer capture failed:', err instanceof Error ? err.message : String(err));
    }
  };
  const onPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerId !== activeId.current) return;
    activeId.current = null;
    const from = startY.current;
    startY.current = null;
    if (from === null) return;
    upAt.current = event.timeStamp;
    if (owned.current) {
      owned.current = false;
      return;
    }
    const dy = event.clientY - from;
    if (dy > HANDLE_TAP_PX) go('down');
    else if (dy < -HANDLE_TAP_PX) go('up');
    else toggle();
  };
  const onPointerCancel = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerId !== activeId.current) return;
    activeId.current = null;
    startY.current = null;
    upAt.current = null;
    owned.current = false;
  };
  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    const up = upAt.current;
    upAt.current = null;
    if (up !== null && event.timeStamp >= up && event.timeStamp - up < CLICK_AFTER_UP_MS) return;
    // A click the browser sends after a live gesture that began on another handle (the Agenda's) is that gesture's.
    if (live?.clickSuppressed() === true) return;
    toggle();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    upAt.current = null;
    // The arrows step as a drag does (the week has no other way in from a keyboard); taken only when they move it.
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (go(event.key === 'ArrowUp' ? 'up' : 'down')) event.preventDefault();
  };

  return (
    <button
      type="button"
      className="ch-handle"
      aria-expanded={grown}
      aria-label={grown ? t('month.showSmaller') : split === 'agenda' ? t('month.showWeek') : t('month.showBigger')}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      <span className="ch-handle-pill" aria-hidden="true" />
    </button>
  );
}

/** The handle's styles: 22 px of bar, its 44 px tap area reaching below it only; tokens only, logical properties. */
export const SPLIT_HANDLE_CSS = `
.ch-handle {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: content-box;
  inline-size: 100%;
  block-size: ${HANDLE_PX}px;
  padding-block: 0 ${HANDLE_TOUCH_PX}px;
  padding-inline: 0;
  margin-block: 0 -${HANDLE_TOUCH_PX}px;
  border: 0;
  background: transparent;
  color: var(--ch-muted);
  cursor: pointer;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
}
.ch-handle-pill {
  inline-size: 36px;
  block-size: 5px;
  border-radius: 3px;
  background: currentColor;
  opacity: 0.55;
}
.ch-handle:focus-visible {
  outline: 2px solid var(--ch-accent);
  outline-offset: -2px;
  border-radius: 8px;
}
`;
