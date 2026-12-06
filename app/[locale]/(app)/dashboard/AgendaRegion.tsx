'use client';

// The Agenda step (owner 2026-12-06: "next swipe up shows agenda"): on an upright window the split's
// handle has a fourth step past the week, where the calendar is gone and the Agenda fills the region
// under the header. The handle stays on top of it (a drag down or a tap brings the week back), and
// the Agenda scrolls inside the region, as the Month's day list does, so the header and the handle
// stay put. CalendarHome renders it, not the Month's chunk: the Agenda is the first screen of every
// open (decision 2B), so it never waits for the Month to load.
//
// - The region is the Month's box (region-css.ts), clipping; the handle's 44 px touch area reaches
//   over the scroller's top, above its sticky day bands (z-index 3 over their 2; under the sheets'
//   50), so it stays whole once the Agenda scrolls. The bands stick to the scroller's top (the
//   Agenda's own rule keeps them under Telegram's safe areas, which are the page's).
// - The scroller keeps its scroll to itself and pads its end by the bottom safe area (the home
//   indicator), as the day list does. `top` (the home's banners) comes first in it, as above the
//   Agenda tab.
// - Logical properties only; no hover; tokens only.

import type { ReactNode } from 'react';
import type { HomeView } from '@/src/lib/calendar-view/home-storage';
import { REGION_DECLS } from './region-css';
import { SPLIT_HANDLE_CSS, SplitHandle } from './SplitHandle';

export interface AgendaRegionProps {
  /** The handle's step from the Agenda (the week). */
  onStep: (next: HomeView) => void;
  /** The home's banners, first in the scroller. */
  top?: ReactNode;
  /** The Agenda (AgendaView). */
  children?: ReactNode;
}

export function AgendaRegion({ onStep, top, children }: AgendaRegionProps) {
  return (
    <div className="ch-agenda-region">
      <style>{AGENDA_REGION_CSS}</style>
      <style>{SPLIT_HANDLE_CSS}</style>
      <SplitHandle split="agenda" onToggle={onStep} />
      <div className="ch-agenda-scroller">
        {top}
        {children}
      </div>
    </div>
  );
}

/** The Agenda step's styles: the region's box, the handle over the scroller, the scroller its own. */
export const AGENDA_REGION_CSS = `
.ch-agenda-region {${REGION_DECLS}}
.ch-agenda-region > .ch-handle {
  flex: none;
  z-index: 3;
}
.ch-agenda-scroller {
  flex: 1 1 0;
  min-block-size: 0;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-block-end: max(env(safe-area-inset-bottom, 0px), var(--tg-safe-area-inset-bottom, 0px));
}
.ch-agenda-scroller .ch-day-head {
  top: 0;
}
`;
