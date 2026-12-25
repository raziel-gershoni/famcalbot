'use client';

// The app's bottom sheet (the approved mockups' sheet): a scrim, a panel from the
// bottom with a grab bar, and a Close button at its end, which is the browser's stand-in
// for Telegram's BackButton. Used by the item sheet (D5); D6's send sheet and menu can
// use it too. It doesn't touch Telegram's BackButton itself: one owner decides what that
// button does (the screen's, AppScreen's onBack, which the container sets).
//
// - A dialog (role="dialog", aria-modal) with its own label. Focus moves into the panel
//   when it opens and back to whatever had it (the tapped row) when it closes.
// - It keeps focus while open (Plan E: over the Month's picked layout the page behind it
//   is some 30 day buttons and two chevrons, each of which would change the day): Tab
//   and Shift+Tab go round its own controls, and focus that lands outside it (a
//   keyboard's or a screen reader's) comes back to the panel.
// - Escape (wherever focus is), a tap on the scrim and the Close button all call onClose,
//   unless `closeDisabled` (a sheet that must not close while it works: a disconnect in
//   flight): then the Close button is disabled and the other two do nothing.
// - Two sheets can be open (the map sheet over an item's details): the one later on the page is on top, whichever was
//   drawn last. Only it traps focus and answers Escape.
// - A double tap's second tap lands on whatever a sheet put under the finger, or left there: a tap within 300 ms of a
//   sheet opening or closing does nothing in a sheet, so it never picks a choice, confirms a Delete or closes the sheet
//   it has just opened.
// - `variant="full"` (the editor): the panel fills the screen, with no grab bar and no Close
//   button of its own, since its content brings a Cancel in a header and a Save bar. The
//   rest (the dialog, the focus, Escape, the scrim) is the same.
// - `variant="clear"` (the zmanim screen): the panel covers the whole window (a card on a wide one) and paints nothing, so
//   the page shows through the scrim wherever its content does not draw; the content brings its own Close. Where the
//   content leaves the panel bare, a tap reaches the scrim. Its content acts on the finger's own events and not on clicks
//   alone, so the second tap of a double tap is kept from it as it goes down, too.
// - Rendered in place, not in a portal, so it inherits the app's tokens (.ch-app) and direction.
//   It is position: fixed: no ancestor of a screen may set transform or filter.

import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';

export interface BottomSheetProps {
  /** The dialog's accessible name. */
  label: string;
  /** The Close button's text. */
  closeLabel: string;
  onClose: () => void;
  /**
   * 'full' fills the screen and brings its own controls (the editor); 'clear' covers it, brings its own controls and
   * draws its own ground (the zmanim screen). Default 'sheet'.
   */
  variant?: 'sheet' | 'full' | 'clear';
  /** The sheet cannot be closed now: the Close button is disabled, and Escape and the scrim do nothing. */
  closeDisabled?: boolean;
  /**
   * On a window 600 px wide or more the sheet is a centred card instead of a bottom sheet (CSS only; the
   * home's sheets); the full variant only when the window is also 521 px tall or more, so a phone held
   * sideways keeps the full-height editor. Default false.
   */
  card?: boolean;
  children: ReactNode;
}

type Focusable = { focus?: (options?: { preventScroll?: boolean }) => void };
type TreeNode = { parentNode: TreeNode | null };

/** Whether `node` is `root` or inside it (a walk up the tree: the target of any event). */
function inside(root: TreeNode, node: unknown): boolean {
  for (let n = node as TreeNode | null; n; n = n.parentNode) if (n === root) return true;
  return false;
}

/** What a keyboard reaches by Tab: enabled controls, links with an href, and anything with a tabindex of 0 or more. */
export const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex^="-"])';

/** Whether Tab can reach it: a control that is not drawn (hidden, or in a part that is) is passed over. True where the browser cannot say. */
const isShown = (el: HTMLElement): boolean => typeof el.checkVisibility !== 'function' || el.checkVisibility({ visibilityProperty: true });

/** The panel's tabbable controls, in document order. */
function controlsIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(TABBABLE)).filter(isShown);
}

/** The open sheets' panels in the page's order: only the last one, the one on top, owns the focus trap and Escape. */
const openSheets: HTMLElement[] = [];
/** When a sheet last opened or closed, on the clock taps are stamped with (Event.timeStamp's, performance.now()). */
let sheetsChangedAt = Number.NEGATIVE_INFINITY;
/** The longest gap between a double tap's two taps. */
const DOUBLE_TAP_MS = 300;

/** Puts a panel among the open ones, before the first that comes after it on the page (one drawn again goes back to its place). */
function addSheet(panel: HTMLElement) {
  const isAfter = (other: HTMLElement) => {
    const order = panel.compareDocumentPosition(other);
    return (order & 1) === 0 && (order & 4) !== 0; // DOCUMENT_POSITION_DISCONNECTED, DOCUMENT_POSITION_FOLLOWING
  };
  const at = openSheets.findIndex(isAfter);
  openSheets.splice(at === -1 ? openSheets.length : at, 0, panel);
}

/** The second tap of a double tap: it was meant for what was there before the sheets changed. */
const isSecondTap = (e: { timeStamp: number }) => e.timeStamp - sheetsChangedAt < DOUBLE_TAP_MS;

export function BottomSheet({ label, closeLabel, onClose, variant = 'sheet', closeDisabled = false, card = false, children }: BottomSheetProps) {
  const panel = useRef<HTMLDivElement>(null);
  /** The clear variant: the last press was a double tap's second one, and so is the click it ends in. */
  const early = useRef(false);
  const requestClose = () => {
    if (!closeDisabled) onClose();
  };
  const close = useRef(requestClose);
  useEffect(() => {
    close.current = requestClose;
  });

  // Focus in on open, out on close; while open, focus that lands outside comes back and
  // Escape closes the sheet wherever focus is. The listeners go before focus goes back.
  // With two sheets open the top one owns both, or each would pull focus from the other.
  useEffect(() => {
    const previous = document.activeElement as Focusable | null;
    const el = panel.current;
    if (!el) return;
    addSheet(el);
    sheetsChangedAt = performance.now();
    const onTop = () => openSheets[openSheets.length - 1] === el;
    if (onTop()) el.focus({ preventScroll: true });
    const onFocusIn = (e: Event) => {
      if (onTop() && !inside(el as unknown as TreeNode, e.target)) el.focus({ preventScroll: true });
    };
    const onDocumentKey = (e: Event) => {
      const key = (e as unknown as { key?: string }).key;
      if (key === 'Escape' && onTop() && !inside(el as unknown as TreeNode, e.target)) close.current();
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('keydown', onDocumentKey);
    return () => {
      openSheets.splice(openSheets.indexOf(el), 1);
      sheetsChangedAt = performance.now();
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('keydown', onDocumentKey);
      if (previous && typeof previous.focus === 'function') previous.focus({ preventScroll: true });
    };
  }, []);

  const onClickCapture = (e: MouseEvent<HTMLDivElement>) => {
    if (!isSecondTap(e) && !(early.current && e.detail > 0)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  const onPointerDownCapture = (e: PointerEvent<HTMLDivElement>) => {
    early.current = isSecondTap(e);
    if (early.current) e.stopPropagation();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      requestClose();
      return;
    }
    if (e.key !== 'Tab' || !panel.current) return;
    // Tab goes round the sheet's own controls.
    const controls = controlsIn(panel.current);
    const active = document.activeElement;
    if (controls.length === 0) {
      e.preventDefault();
      return;
    }
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (e.shiftKey && (active === first || active === panel.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div className={card ? (variant === 'full' ? 'ch-sheet-layer ch-sheet-card is-full' : 'ch-sheet-layer ch-sheet-card') : 'ch-sheet-layer'} onClickCapture={onClickCapture} onPointerDownCapture={variant === 'clear' ? onPointerDownCapture : undefined}>
      <div className="ch-sheet-backdrop" aria-hidden="true" onClick={requestClose} />
      <div ref={panel} className={variant === 'sheet' ? 'ch-sheet' : `ch-sheet ch-sheet-${variant}`} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onKeyDown={onKeyDown}>
        {variant !== 'sheet' ? null : <div className="ch-sheet-grab" aria-hidden="true" />}
        {children}
        {variant !== 'sheet' ? null : (
          <button type="button" className="ch-btn ch-sheet-close" disabled={closeDisabled} onClick={requestClose}>
            {closeLabel}
          </button>
        )}
      </div>
    </div>
  );
}
