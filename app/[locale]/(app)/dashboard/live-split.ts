'use client';

// The handle that follows the finger (owner 2026-12-07, "start with A": the handle only; pulling the
// list itself is not built). On an upright window the split's handle steps the home through four
// heights of the calendar area over it: the Agenda (none), the week, the month and the grown month.
// While a finger drags it, the area follows the finger continuously through them; on release it
// settles on the nearest step, or, after a flick, on the next one in the flick's direction, and the
// target (MonthView) animates there from where the finger left it.
//
// - One controller per home (CalendarHome makes it, LiveSplitContext carries it, every SplitHandle
//   starts it), because a gesture outlives the handle it began on: from the Agenda step a drag down
//   gives the region to the Month (enterWeek) mid-gesture, so the controller listens on the window,
//   not on the handle's pointer capture.
// - It takes a gesture only when a target (the Month's region) is registered, or from the Agenda
//   (whose region has none: the Month registers once it mounts, and gets the current height at once).
// - Under HANDLE_TAP_PX of movement the gesture is a tap (host.tap on release, the handle's tap rule);
//   past it the area follows: the start step's height plus the move, clamped to 0 … the grown height,
//   written once per animation frame (the target writes the region directly, no React render).
// - The release's velocity is the move over the VELOCITY_MS before the release itself (a finger held
//   still before lifting is no flick); a cancel (a system gesture) goes back to the start step.
// - The moves and the release are heard on the handle the gesture began on as well as on the window
//   (WebKit sends a touch's events to the element it began on, even once it has left the page); an
//   event heard on both counts once. A gesture that heard nothing for STALE_MS lost its release: the
//   next pointerdown ends it (back to its start), and a mouse moving with no button held releases it. After a gesture that began on the Agenda step's handle (which gives way to
//   the Month's, a tap included) clicks are suppressed for CLICK_AFTER_MS, so a click the browser sends
//   to the handle that replaced it never steps again; any other handle's own click guard covers its click.
// - Pure but for the window and the frame scheduler the host passes; no React here but the context.

import { createContext, useContext } from 'react';
import type { HomeView } from '@/src/lib/calendar-view/home-storage';
import { HANDLE_TAP_PX } from '@/src/lib/calendar-view/month-layout';

/** The calendar area's height over the handle at each step but the Agenda (0), in CSS px. */
export interface LiveGeometry {
  week: number;
  split: number;
  grown: number;
}

/** A flick: this fast or faster at the release goes to the next step in its direction. */
export const FLICK_PX_PER_MS = 0.5;
/** The release's velocity is the move over this last stretch. */
const VELOCITY_MS = 100;
/** A click this soon after a gesture is the gesture's own. */
const CLICK_AFTER_MS = 1000;
/** A gesture that heard nothing for this long is over (its release was lost): a new pointerdown replaces it. */
const STALE_MS = 1000;

const ORDER: readonly HomeView[] = ['agenda', 'week', 'split', 'grown'];

/** A step's height over the handle. */
export function stepHeight(view: HomeView, geo: LiveGeometry): number {
  return view === 'agenda' ? 0 : geo[view];
}

/**
 * Where a release at height `h` moving at `velocity` (px/ms, down positive) settles: the nearest step;
 * with a flick, the first step strictly beyond `h` in its direction, the last one when there is none.
 */
export function liveTarget(h: number, velocity: number, geo: LiveGeometry): HomeView {
  const steps = ORDER.map((view) => ({ view, at: stepHeight(view, geo) }));
  if (Number.isFinite(velocity) && Math.abs(velocity) >= FLICK_PX_PER_MS) {
    const beyond = velocity > 0 ? steps.find((s) => s.at > h) : [...steps].reverse().find((s) => s.at < h);
    return (beyond ?? (velocity > 0 ? steps[steps.length - 1] : steps[0])).view;
  }
  return steps.reduce((best, s) => (Math.abs(s.at - h) < Math.abs(best.at - h) ? s : best)).view;
}

/** What the controller drives: the Month's region (MonthView), while it is mounted upright. */
export interface LiveTarget {
  /** The steps' heights; null before the region is measured. */
  geometry(): LiveGeometry | null;
  /** The area at height `h` (one call per animation frame while a finger drags). */
  frame(h: number): void;
  /** The finger left at `h`: animate to `next` and make it the view (`from` is where the gesture began). */
  settle(next: HomeView, h: number, from: HomeView): void;
}

/** A pointer event as the controller reads it. */
export interface LivePointer {
  pointerId: number;
  clientY: number;
  pointerType?: string;
  /** The buttons held: 0 on a mouse's move means its release was lost. */
  buttons?: number;
}

/** Something pointer events reach: the window, or the handle the gesture began on. */
export interface LiveEvents {
  addEventListener(type: string, fn: (event: LivePointer) => void): void;
  removeEventListener(type: string, fn: (event: LivePointer) => void): void;
}

export interface LiveHost {
  /** Where the gesture's moves and release are heard (the window). */
  win: LiveEvents;
  /** Runs `run` on the next animation frame; returns its cancel. */
  frame(run: () => void): () => void;
  /** A clock in ms (performance.now). */
  now(): number;
  /** From the Agenda, the first move down: the view becomes the week, without its open animation. */
  enterWeek?(): void;
  /** A release that never moved past the tap: the handle's tap rule from `from`. */
  tap?(from: HomeView): void;
}

/** The home's own steps, bound after every render (they change with its state). */
export type LiveSteps = Required<Pick<LiveHost, 'enterWeek' | 'tap'>>;

export interface LiveSplit {
  /**
   * A handle's pointerdown: true when the controller takes the gesture (the handle then leaves its release to it).
   * `el` is the handle: its moves and release are heard there too, so a gesture goes on when that handle leaves the page
   * (WebKit sends a touch's events to the element it began on, even detached).
   */
  begin(event: LivePointer, from: HomeView, el?: LiveEvents | null): boolean;
  /** A gesture is running (a second finger on a handle is then ignored). */
  busy(): boolean;
  /** The Month's region registers on mount (and null on unmount). */
  register(target: LiveTarget | null): void;
  /** True for CLICK_AFTER_MS after a gesture from the Agenda step: a handle's click then does nothing. */
  clickSuppressed(): boolean;
  /** The home's latest enterWeek and tap (CalendarHome binds them after each render). */
  bind(steps: LiveSteps): void;
  /** The home unmounts: the listeners and the pending frame go. */
  dispose(): void;
}

type Gesture = {
  id: number;
  startY: number;
  startH: number;
  from: HomeView;
  h: number;
  maxMove: number;
  live: boolean;
  samples: { t: number; y: number }[];
  /** The handle the gesture began on (heard as well as the window), and when the gesture last heard anything. */
  el: LiveEvents | null;
  lastAt: number;
};

export function createLiveSplit(host: LiveHost): LiveSplit {
  let target: LiveTarget | null = null;
  let g: Gesture | null = null;
  let cancelFrame: (() => void) | null = null;
  let suppressUntil = -Infinity;
  let steps: Partial<LiveSteps> = { enterWeek: host.enterWeek, tap: host.tap };
  /** The last event handled: the same event heard on the handle and then on the window counts once. */
  let lastEvent: LivePointer | null = null;

  const draw = () => {
    if (cancelFrame) return;
    cancelFrame = host.frame(() => {
      cancelFrame = null;
      if (g?.live && target) target.frame(g.h);
    });
  };

  const listen = (on: LiveEvents | null, add: boolean) => {
    if (!on) return;
    const method = add ? on.addEventListener.bind(on) : on.removeEventListener.bind(on);
    method('pointermove', onMove);
    method('pointerup', onUp);
    method('pointercancel', onCancel);
  };

  const stop = () => {
    listen(host.win, false);
    listen(g?.el ?? null, false);
    cancelFrame?.();
    cancelFrame = null;
  };

  /** Whether `event` is this gesture's and not already handled (heard on the handle, then on the window). */
  const mine = (gesture: Gesture | null, event: LivePointer): gesture is Gesture => {
    if (!gesture || event.pointerId !== gesture.id || event === lastEvent) return false;
    lastEvent = event;
    gesture.lastAt = host.now();
    return true;
  };

  /** The move over the last VELOCITY_MS up to now (the release counts: a finger held still before lifting is no flick). */
  const velocity = (gesture: Gesture, y: number): number => {
    const t = host.now();
    gesture.samples.push({ t, y });
    const first = gesture.samples.find((s) => t - s.t <= VELOCITY_MS) ?? { t, y };
    const dt = t - first.t;
    return dt > 0 ? (y - first.y) / dt : 0;
  };

  function onMove(event: LivePointer) {
    const gesture = g;
    if (!mine(gesture, event)) return;
    // A mouse moving with no button held: its release never reached us.
    if (event.pointerType === 'mouse' && event.buttons === 0) {
      lastEvent = null;
      onUp(event);
      return;
    }
    const dy = event.clientY - gesture.startY;
    gesture.maxMove = Math.max(gesture.maxMove, Math.abs(dy));
    const t = host.now();
    gesture.samples.push({ t, y: event.clientY });
    while (gesture.samples.length > 1 && t - gesture.samples[0].t > VELOCITY_MS) gesture.samples.shift();
    if (!gesture.live) {
      if (Math.abs(dy) < HANDLE_TAP_PX) return;
      if (gesture.from === 'agenda') {
        // Nothing above the Agenda: only a move down goes live, and it gives the region to the Month.
        if (dy <= 0) return;
        gesture.live = true;
        steps.enterWeek?.();
      } else {
        gesture.live = true;
      }
    }
    const geo = target?.geometry() ?? null;
    gesture.h = Math.max(0, Math.min(geo ? geo.grown : Infinity, gesture.startH + dy));
    draw();
  }

  function onUp(event: LivePointer) {
    const gesture = g;
    if (!mine(gesture, event)) return;
    stop();
    g = null;
    if (gesture.from === 'agenda') suppressUntil = host.now() + CLICK_AFTER_MS;
    if (!gesture.live) {
      if (gesture.maxMove < HANDLE_TAP_PX) steps.tap?.(gesture.from);
      return;
    }
    const geo = target?.geometry() ?? null;
    if (!target || !geo) return;
    target.frame(gesture.h);
    target.settle(liveTarget(gesture.h, velocity(gesture, event.clientY), geo), gesture.h, gesture.from);
  }

  function onCancel(event: LivePointer) {
    const gesture = g;
    if (!mine(gesture, event)) return;
    stop();
    g = null;
    if (gesture.from === 'agenda') suppressUntil = host.now() + CLICK_AFTER_MS;
    if (gesture.live && target) target.settle(gesture.from, gesture.h, gesture.from);
  }

  /** A gesture that heard nothing for STALE_MS: its release was lost; it goes back to where it began. */
  const endStale = () => {
    const gesture = g;
    if (!gesture || host.now() - gesture.lastAt <= STALE_MS) return;
    stop();
    g = null;
    if (gesture.live && target) target.settle(gesture.from, gesture.h, gesture.from);
  };

  return {
    begin(event, from, el = null) {
      endStale();
      if (g) return false;
      const geo = target?.geometry() ?? null;
      if (!geo && from !== 'agenda') return false;
      const startH = geo ? stepHeight(from, geo) : 0;
      const now = host.now();
      g = { id: event.pointerId, startY: event.clientY, startH, from, h: startH, maxMove: 0, live: false, samples: [{ t: now, y: event.clientY }], el, lastAt: now };
      lastEvent = null;
      listen(host.win, true);
      listen(el, true);
      return true;
    },
    busy() {
      endStale();
      return g !== null;
    },
    register(next) {
      target = next;
      if (next && g?.live) next.frame(g.h);
    },
    clickSuppressed() {
      return host.now() < suppressUntil;
    },
    bind(next) {
      steps = next;
    },
    dispose() {
      stop();
      g = null;
    },
  };
}

/** The home's controller, for the handles under it; null outside a home (a handle then steps on release only). */
export const LiveSplitContext = createContext<LiveSplit | null>(null);

export function useLiveSplit(): LiveSplit | null {
  return useContext(LiveSplitContext);
}
