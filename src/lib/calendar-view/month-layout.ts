// The one Month screen's layout rules (responsive home, release 2; spec §1–§4): the two
// media queries, the upright split's heights, a square's size class and the month under
// a scroll. Pure and client-safe: no React, no window, no imports.

/** Wide: the Month sits side by side with its day list (spec §1). */
export const WIDE_QUERY = '(min-width: 600px) and (orientation: landscape)';
/** Short: the header drops a line (spec §1). */
export const SHORT_QUERY = '(max-height: 520px) and (orientation: landscape)';
/**
 * Short and upright (a 375 x 667 or 360 x 640 phone, owner 2026-11-26): on the Month tab the header is one line, so
 * the split's day list keeps about 120 px instead of 46 to 76. From 701 px the full header is back, with the sun's room
 * under it (36 px, spec 2026-12-21-sky-revamp-design.md §11 D2): on phones up to about 760 px tall the Month's rows give
 * that room first, down to ROW_SHORT_MIN_PX (in fullscreen, 93 px of top insets: 375 x 740 rows 44 to 39, 393 x 720
 * rows 42 to 36), and near 701 px the list can fall under LIST_MIN_PX (393 x 701: 121 to 103). The query stays at
 * 700 px (2026-12-22): the owner took the room's cost, and 736 px would take the full header (weather, zman lines, sun)
 * off the Month on 701 to 736 px phones; smoke-month-layout pins these numbers.
 */
export const SHORT_UPRIGHT_QUERY = '(max-height: 700px) and (orientation: portrait)';

/**
 * The split's drag handle, its touch area's reach below the bar (the bar and it make the 44 px tap;
 * none above, so it never covers the month's last week row), and the movement that still counts as a tap.
 */
export const HANDLE_PX = 22;
export const HANDLE_TOUCH_PX = 22;
export const HANDLE_TAP_PX = 12;
/** The squares' grid's inline padding, both sides together: MONTH_SQUARES_CSS and the weekday row pad half each side, and a cell is (width − it) / 7. */
export const GRID_PAD_PX = 12;
/** The day list never gets less than this when the split is collapsed. */
export const LIST_MIN_PX = 120;
/** A week row's least height, and its least on a short screen. */
export const ROW_MIN_PX = 44;
export const ROW_SHORT_MIN_PX = 36;
/** The list's strip left under a grown month. */
export const PEEK_PX = 44;
/** The month's week rows in the upright split. */
export const SPLIT_ROWS = 6;
/** With wide squares (a tablet held upright), the rows grow to a large square's height while the list keeps this share of the region. */
export const SPLIT_GROW_LIST_SHARE = 0.2;
/** How long a settle (a snap or a handle release) takes. */
export const SETTLE_MS = 220;

/**
 * The upright split's layouts: collapsed (the month and the list), the month grown over the list, or the
 * selected day's week (one row) over the list. home-storage.ts's MonthSplit is the same three.
 */
export type SplitLayout = 'split' | 'grown' | 'week';

export interface SplitHeights {
  rowPx: number;
  scrollerPx: number;
  listPx: number;
}

const NONE: SplitHeights = { rowPx: 0, scrollerPx: 0, listPx: 0 };

const positive = (n: number) => Number.isFinite(n) && n > 0;

/**
 * The upright split's heights in a region `h` px tall under `chrome` px of bar and
 * weekday line, for cells `cellWidth` px wide. The region runs down to the screen's bottom
 * edge, the bottom safe area (`endInset`, the home indicator) included: the list scrolls under
 * it and pads its own end by it. Collapsed: square-ish rows (0.9 of the width) in 0.6 of the
 * region that leave the list at least LIST_MIN_PX (the safe area counts), the rows shrinking
 * toward ROW_SHORT_MIN_PX first; squares wide enough for names (a tablet held upright, owner
 * 2026-11-26) grow to SQUARE_LARGE_MIN_PX, so a six-week month shows names too, while the list
 * keeps SPLIT_GROW_LIST_SHARE of the region. Grown: the month takes all but the handle and the list's peek,
 * PEEK_PX clear of the safe area. Week (owner 2026-12-06): one row of the collapsed split's height (at least
 * ROW_MIN_PX), the selected day's week, and the list all the rest. Anything not finite and positive gives zeros (an inset, 0).
 */
export function splitHeights(h: number, chrome: number, cellWidth: number, layout: SplitLayout, endInset = 0): SplitHeights {
  if (!positive(h) || !positive(cellWidth) || !Number.isFinite(chrome)) return { ...NONE };
  if (layout === 'week') {
    // The split's row, but never under the tap floor: a small phone's split squeezes its rows to leave the list
    // LIST_MIN_PX, and the week leaves it all the rest anyway.
    const rowPx = Math.max(ROW_MIN_PX, splitHeights(h, chrome, cellWidth, 'split', endInset).rowPx);
    return { rowPx, scrollerPx: rowPx, listPx: Math.max(0, h - chrome - rowPx - HANDLE_PX) };
  }
  if (layout === 'grown') {
    const inset = positive(endInset) ? endInset : 0;
    const scrollerPx = Math.max(0, h - chrome - HANDLE_PX - PEEK_PX - inset);
    return { rowPx: Math.floor(scrollerPx / SPLIT_ROWS), scrollerPx, listPx: PEEK_PX + inset };
  }
  const squareish = Math.round(cellWidth * 0.9);
  let rowPx = Math.max(ROW_MIN_PX, Math.min(squareish, Math.floor((h * 0.6 - chrome) / SPLIT_ROWS)));
  if (rowPx < SQUARE_LARGE_MIN_PX && squareish >= SQUARE_LARGE_MIN_PX && h - chrome - SPLIT_ROWS * SQUARE_LARGE_MIN_PX - HANDLE_PX >= h * SPLIT_GROW_LIST_SHARE) {
    rowPx = SQUARE_LARGE_MIN_PX;
  }
  if (h - chrome - SPLIT_ROWS * rowPx - HANDLE_PX < LIST_MIN_PX) {
    rowPx = Math.max(ROW_SHORT_MIN_PX, Math.floor((h - chrome - HANDLE_PX - LIST_MIN_PX) / SPLIT_ROWS));
  }
  const scrollerPx = SPLIT_ROWS * rowPx;
  return { rowPx, scrollerPx, listPx: Math.max(0, h - chrome - scrollerPx - HANDLE_PX) };
}

export type SquareKind = 'small' | 'medium' | 'large';

export interface SquareSize {
  kind: SquareKind;
  /** The chip lines a large square draws, "+N" included; 0 for small and medium. */
  lines: number;
  big: boolean;
}

/** A large square's least height (it draws names from here), and a medium one's. */
export const SQUARE_LARGE_MIN_PX = 82;
export const SQUARE_MEDIUM_MIN_PX = 60;
/** One chip line's height, and the square's own head, in the normal and the big square. */
export const SQUARE_SLOT_PX = 18;
export const SQUARE_SLOT_BIG_PX = 21;
export const SQUARE_USED_PX = 35;
export const SQUARE_USED_BIG_PX = 41;
export const SQUARE_MAX_LINES = 7;

/**
 * A month square `h` × `w` px: small (a date and a dot) under SQUARE_MEDIUM_MIN_PX high or 44
 * wide, medium (the date and counts) under SQUARE_LARGE_MIN_PX high, else large with as many chip lines as
 * fit, 1 to SQUARE_MAX_LINES; big (110 × 100 or more) uses the roomier type.
 */
export function squareSize(h: number, w: number): SquareSize {
  if (!Number.isFinite(h) || !Number.isFinite(w) || h < SQUARE_MEDIUM_MIN_PX || w < 44) return { kind: 'small', lines: 0, big: false };
  if (h < SQUARE_LARGE_MIN_PX) return { kind: 'medium', lines: 0, big: false };
  const big = w >= 110 && h >= 100;
  const used = big ? SQUARE_USED_BIG_PX : SQUARE_USED_PX;
  const slot = big ? SQUARE_SLOT_BIG_PX : SQUARE_SLOT_PX;
  return { kind: 'large', lines: Math.max(1, Math.min(SQUARE_MAX_LINES, Math.floor((h - used) / slot))), big };
}

/** The index of the month under the middle of a pane `paneHeight` tall scrolled to `scrollTop`, of `count` months one pane each. */
export function monthAtScroll(scrollTop: number, paneHeight: number, count: number): number {
  if (!Number.isFinite(scrollTop) || !positive(paneHeight) || !Number.isFinite(count) || count <= 0) return 0;
  return Math.max(0, Math.min(count - 1, Math.floor((scrollTop + paneHeight / 2) / paneHeight)));
}
