// The home's region under the header (responsive home spec §1; owner 2026-12-06): the Month's
// (.ch-mv, MonthView) and the Agenda step's (.ch-agenda-region, AgendaRegion) are the same box,
// the stable viewport less the header and the tab bar (--ch-top-h, published by HomeTop) and the
// safe areas above it, down to the screen's bottom edge, a column that clips (the page never
// scrolls under it; its scrollers are its own). One set of declarations, so the two never differ.
// It is the sheet that rises over the sky (spec 2026-12-21-sky-revamp-design.md §5): the page's ground with a 28 px top,
// its top edge the horizon; the band reaches under its corners (HOME_TOP_CSS), and it clips its content to them.

/** The region's declarations, for a rule of each region's own class. */
export const REGION_DECLS = `
  position: relative;
  display: flex;
  flex-direction: column;
  block-size: calc(var(--tg-viewport-stable-height, 100dvh) - var(--ch-top-h, 0px) - var(--tg-safe-area-inset-top, 0px) - var(--tg-content-safe-area-inset-top, 0px));
  min-block-size: 0;
  overflow: hidden;
  border-start-start-radius: var(--ch-r-sheet);
  border-start-end-radius: var(--ch-r-sheet);
  background: var(--ch-bg);
`;
