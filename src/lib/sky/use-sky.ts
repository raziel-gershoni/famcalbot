// The sky on a screen (spec 2026-12-21-sky-revamp-design.md §6.2 and §6.3): the clock that moves it once a minute,
// the context AppScreen hands it down in, and the band's height that a screen's header puts on the root.
//
// - The clock (useSkyNow): the minute the sky is drawn for, from one timer armed to the next whole minute. Nothing is
//   armed while the page is hidden; a return to the foreground (visibilitychange, Telegram's activated: iOS freezes
//   the timer with the app) reads the clock at once and arms one again. The server, and the client while it hydrates
//   the server's markup, know no clock (null), so both draw the same band (no colour, no ink) and the client fills it
//   in after. Nothing loops and nothing is asked of the network.
// - The sky (useScreenSky): skyAt over that minute and the device's stored times (sky-times.ts), the fallback day with
//   none. A page that is not the person's own (the connect pages, invite: spec §6.1) asks for the fallback day and
//   never reads the store, so a browser shared with another account never shows that person's day; one with times of its
//   own (`own`: the zmanim of someone without an account, at the city they picked) draws those, the fallback day until it
//   has them, and never reads the store either. AppScreen puts it in SkyContext; useSky reads it (null before the client knows the clock).
// - The band's height (useSkyHeight, publishSkyHeight): ScreenHeader's bottom edge from its screen's top goes on the
//   root as --ch-sky-h, the insets in CSS (so a change of Telegram's safe areas needs no new measure) and its own part
//   in px, with a sheet's radius under it (the horizon's corners, SKY_UNDER_HORIZON), on every commit and on its own resize (fonts, a rotation), and is taken back when the header goes. With it
//   the root gets data-sky-head, which gives the header the sky's ink (sky-css.ts); a height that cannot be measured
//   takes both back, so the title is never in the sky's ink on the page's ground.
//
// Client-safe: it counts no zman (the instants come from the device store) and touches window only in effects.

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useSyncExternalStore, type RefObject } from 'react';
import { onTelegramEvent } from '../telegram-ui';
import { SKY_TOP_INSETS, SKY_UNDER_HORIZON, skyAt, type SkyState, type SkyTimes } from './sky';
import { useStoredSky } from './sky-times';

const MINUTE = 60_000;

/** What the minute ticker reads and arms; DOM_SKY_CLOCK is the browser's, a smoke passes its own. */
export interface SkyClock {
  now: () => number;
  /** A timer; the returned function cancels it. */
  setTimer: (run: () => void, ms: number) => () => void;
  /** True while the page is in the background. */
  isHidden: () => boolean;
  /** Calls `cb` on every change of the page's visibility; returns the unsubscribe. */
  onVisibilityChange: (cb: () => void) => () => void;
}

export const DOM_SKY_CLOCK: SkyClock = {
  now: () => Date.now(),
  setTimer: (run, ms) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
  isHidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  onVisibilityChange: (cb) => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return () => {};
    document.addEventListener('visibilitychange', cb);
    return () => document.removeEventListener('visibilitychange', cb);
  },
};

/** The start of the minute `ms` falls in: what the sky is drawn for. */
const minuteOf = (ms: number) => Math.floor(ms / MINUTE) * MINUTE;

type MinuteStore = { subscribe: (onChange: () => void) => () => void; getSnapshot: () => number };
const minuteStores = new WeakMap<SkyClock, MinuteStore>();

/** The clock as a store React can read: the snapshot is the minute, and each subscriber has one timer at most. */
function minuteStore(clock: SkyClock): MinuteStore {
  const known = minuteStores.get(clock);
  if (known) return known;
  const store: MinuteStore = {
    getSnapshot: () => minuteOf(clock.now()),
    subscribe: (onChange) => {
      let cancel: (() => void) | null = null;
      const stop = () => {
        cancel?.();
        cancel = null;
      };
      // One timer to the next whole minute; none while hidden
      const arm = () => {
        stop();
        if (clock.isHidden()) return;
        const now = clock.now();
        cancel = clock.setTimer(() => {
          cancel = null;
          onChange();
          arm();
        }, MINUTE - (now - minuteOf(now)));
      };
      // Back in the foreground: the sky at once, then the timer again; hidden: the timer goes
      const shown = () => {
        if (clock.isHidden()) {
          stop();
          return;
        }
        onChange();
        arm();
      };
      arm();
      const offVisibility = clock.onVisibilityChange(shown);
      const offActivated = onTelegramEvent('activated', shown);
      return () => {
        stop();
        offVisibility();
        offActivated();
      };
    },
  };
  minuteStores.set(clock, store);
  return store;
}

const noClock = (): number | null => null;

/** The minute the sky is drawn for (epoch ms at its start), moving once a minute; null on the server and while hydrating. */
export function useSkyNow(clock: SkyClock = DOM_SKY_CLOCK): number | null {
  const store = minuteStore(clock);
  return useSyncExternalStore<number | null>(store.subscribe, store.getSnapshot, noClock);
}

/** A sky that is not the device's stored one: a day's instants and the zone they are in. */
export interface OwnSky {
  times: SkyTimes;
  zone: string;
}

export interface ScreenSkyOptions {
  /** A page that is not the person's own: the fallback day, and the device's stored times are never read. */
  fallback?: boolean;
  /** The page's own sky, null until it has one (the fallback day): given, null too, the device's stored times are never read. */
  own?: OwnSky | null;
  clock?: SkyClock;
}

/** The sky now, from the device's stored times or the page's own (the fallback day with none, or with `fallback`); null before the client knows the clock. */
export function useScreenSky({ fallback = false, own, clock = DOM_SKY_CLOCK }: ScreenSkyOptions = {}): SkyState | null {
  const stored = useStoredSky(!fallback && own === undefined);
  const now = useSkyNow(clock);
  const { times = null, zone = null } = (own === undefined ? stored : own) ?? {};
  return useMemo(() => (now === null ? null : skyAt(now, times, zone)), [now, times, zone]);
}

/** The sky of the screen (AppScreen provides it). */
export const SkyContext = createContext<SkyState | null>(null);

/** The sky of the nearest AppScreen: null outside one, on the server and while hydrating. */
export function useSky(): SkyState | null {
  return useContext(SkyContext);
}

/** The screen root `el` sits in (.ch-screen), by a walk up the tree. */
function screenRootOf(el: Element | null): HTMLElement | null {
  for (let n: Element | null = el; n; n = n.parentElement) {
    if ((n.getAttribute?.('class') ?? '').split(' ').includes('ch-screen')) return n as HTMLElement;
  }
  return null;
}

/** The root's top padding in px (the two top insets, .ch-screen's), 0 where it cannot be read. */
function topPadding(root: HTMLElement): number {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return 0;
  const px = parseFloat(window.getComputedStyle(root).paddingTop);
  return Number.isFinite(px) ? px : 0;
}

/**
 * The root's mark that the band reaches under its header: the header's rules in the sky's ink apply (sky-css.ts). The
 * home sets it with its own header's height (publishTopHeight, app/[locale]/(app)/dashboard/CalendarHome.tsx).
 */
export const SKY_HEAD = 'data-sky-head';

/**
 * Puts `el`'s bottom edge, from its screen's top, on the screen root as --ch-sky-h: the two top insets in CSS and the
 * rest in whole px (rounded up, so the band never stops a pixel short of the header), and a sheet's radius under it
 * (SKY_UNDER_HORIZON, behind the horizon's corners), and marks the root data-sky-head.
 * Returns the root it wrote on; null when the edge cannot be measured, and then the root's height and mark are taken
 * back (the band is the strip, and the header keeps the page's ink on the page's ground).
 */
export function publishSkyHeight(el: HTMLElement | null): HTMLElement | null {
  let root: HTMLElement | null = null;
  try {
    root = screenRootOf(el);
    if (!el || !root || typeof el.getBoundingClientRect !== 'function' || typeof root.getBoundingClientRect !== 'function') {
      clearSkyHeight(root);
      return null;
    }
    const below = Math.max(0, Math.ceil(el.getBoundingClientRect().bottom - root.getBoundingClientRect().top - topPadding(root)));
    if (!Number.isFinite(below)) throw new Error('the header has no box');
    const height = `calc(${SKY_TOP_INSETS} + ${below}px + ${SKY_UNDER_HORIZON})`;
    if (root.style.getPropertyValue?.('--ch-sky-h') !== height) root.style.setProperty('--ch-sky-h', height);
    if (!root.hasAttribute(SKY_HEAD)) root.setAttribute(SKY_HEAD, '');
    return root;
  } catch (err) {
    console.warn("[sky] the band's height could not be published; the header stays on the page's ground:", err);
    clearSkyHeight(root);
    return null;
  }
}

/** Takes --ch-sky-h and the mark back from `root`: the band is the default strip again, the header in the page's ink. */
function clearSkyHeight(root: HTMLElement | null): void {
  try {
    root?.style.removeProperty('--ch-sky-h');
    root?.removeAttribute(SKY_HEAD);
  } catch (err) {
    console.warn("[sky] the band's height could not be taken back:", err);
  }
}

/**
 * The band reaches down to `ref`'s bottom edge (a screen's header): published in a layout effect on every commit (before
 * the paint), and on the element's own resize; taken back in a layout cleanup when it goes, so a header that takes its
 * place in the same commit publishes after.
 */
export function useSkyHeight(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    publishSkyHeight(ref.current);
  });
  useLayoutEffect(() => {
    const root = screenRootOf(ref.current);
    return () => clearSkyHeight(root);
  }, [ref]);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof window === 'undefined' || typeof window.ResizeObserver !== 'function') return;
    let observer: ResizeObserver;
    try {
      observer = new window.ResizeObserver(() => publishSkyHeight(el));
      observer.observe(el);
    } catch (err) {
      console.warn("[sky] ResizeObserver failed; the band's height follows renders only:", err);
      return;
    }
    return () => observer.disconnect();
  }, [ref]);
}
