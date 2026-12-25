// The app's look (spec 2026-10-19 §4; the sky revamp, spec 2026-12-21-sky-revamp-design.md §5): the colour tokens and
// the typeface, plus the pieces every screen shares (buttons, chips, the bottom sheet). It began as the calendar home's
// own, and every --ch-* and ch-* name is kept.
//
// The colours are the app's own, the same on every open: every value is ./tokens.ts's (APP_TOKENS), the one module the
// public site's style sheet reads too. No token reads Telegram's theme (--tg-theme-*): Telegram decides only light or
// dark (useAppScheme, data-theme). The light ground, text and accent go through app/globals.css's own tokens (--bg-white,
// --text-primary, --brand-primary-dark), whose values APP_TOKENS holds as well (smoke-app-ui keeps them equal); the app's
// layouts import globals.css. The shades the theme once mixed in the browser from Telegram's colours (color-mix) are
// mixed once in tokens.ts, so every browser paints the same value. The light and the dark block are one list of tokens
// (tokenBlock) over the two palettes, which have the same keys.
//
// The typeface is Rubik (@fontsource/rubik, served from the app's own build: the (app), (connect) and site layouts import
// its weights), with today's system stack behind it while it loads (font-display: swap) or where it fails.
//
// The theme scope is the .ch-app class, carried by AppScreen (a whole screen):
//   <div className="ch-app" data-theme={scheme} dir={…}>
//     <style>{APP_THEME_CSS}</style>
//     …
//
// The frame (the height, the safe areas) and the page root's paint belong to .ch-screen
// (./screen.ts), never to the theme scope: the tokens are the whole of .ch-app.
//
// Rules: nothing smaller than 11 px; every tap target at least 44 px; logical
// properties only, so RTL needs no overrides; no hover styles (touch only).
//
// Plan E's tokens, for the tab bar and the Month (E6 and E7 read only these and the ones above):
// - The tabs: --ch-tab-track behind both; --ch-tab-on, --ch-tab-on-text and --ch-tab-shadow for the selected one.
// - Whose an item is (spec §7.3), never told by colour alone:
//   - the viewer's items are filled: a timed one is --ch-mine-soft under
//     --ch-mine-soft-text; all-day items and bars are --ch-mine-solid under
//     --ch-mine-solid-text;
//   - the partner's are outlined: a timed one is a 1 px --ch-partner-line border on the
//     page's background with --ch-partner-line-text; all-day items and bars are
//     --ch-partner-soft under --ch-partner-soft-text, with the same 1 px --ch-partner-line
//     border;
//   - picked's dots: a filled --ch-dot-mine, or a 1.5 px --ch-dot-partner ring.
//   The partner's shades are fixed (orange, as D's person chip). The marks (the lines, rings, dots and the solid fill)
//   keep 3:1 against what they sit on, and every text colour 4.5:1.
// - Today's number: a sun-gold disc (--ch-today) under --ch-today-text, ringed in --ch-today-ring (a deeper gold on
//   the light page, where the gold alone is under 3:1; the disc's own gold on the dark one). As plain text on the
//   page (picked, when today isn't selected) it reads --ch-accent.
// - The selected day: --ch-selected with --ch-selected-text (the theme's text and
//   background, swapped).
// - The Today pill: --ch-pill-bg, --ch-pill-line and --ch-pill-text. Month titles:
//   --ch-month-title. Both are the accent pulled a fifth towards the text.
// - Each calendar's own colour (spec 2026-10-19 §3.2, §3.3): a mark drawn in it carries
//   the class has-cal and its tones for both looks as --cal-{fill,text,line}-{l,d}
//   (colours.ts, calendarVars); the rules below pick the set as --cal-fill, --cal-text
//   and --cal-line by data-theme. Without a usable colour a mark keeps the tokens above.
// - A disabled chevron: --ch-disabled, faint on purpose (the button is also disabled). Every text colour keeps D's
//   floor: an unselected tab's label reads --ch-muted (the spec's secondary text).
// - A danger tag's ground (plan A, Tag tone="danger"): --ch-danger-soft, the page's background with a tenth of the danger
//   colour mixed in; its text is --ch-danger.
// - The banners' and the accent icon buttons' ground: --ch-accent-soft, the page's
//   background with 14% of the accent mixed in.
// - The switch's thumb: --ch-switch-thumb and its shadow, --ch-switch-thumb-shadow, a literal-text token (a shadow has no
//   colour to resolve). White on the light page's plum track; on the dark page's cream track it is the button's ink.
// - Near a limit (W1b, the Meter): --ch-warn is the fill's orange and --ch-warn-text the count's, on the card
//   (--ch-section): the fill keeps 3:1 and the text 4.5:1.

import { APP_TOKENS } from './tokens';
import { TG_SIDE_INSET } from './screen';

const L = APP_TOKENS.light;
const D = APP_TOKENS.dark;

/** A palette as the token list reads it: the dark one must hold every key of the light one. */
type Palette = { readonly [K in keyof typeof L]: string };

/** The app's font: Rubik, then the system stack it had before (spec 2026-12-21 §5). */
export const APP_FONT_STACK = "'Rubik', system-ui, -apple-system, 'Segoe UI', Roboto, Heebo, Inter, sans-serif";

/** Every --ch-* colour token of one look. `brand` is how the ground, the text and the accent are written. */
const tokenBlock = (P: Palette, brand: { bg: string; text: string; accent: string }) => `  --ch-bg: ${brand.bg};
  --ch-text: ${brand.text};
  --ch-hint: ${P.hint};
  --ch-muted: ${P.muted};
  --ch-accent: ${brand.accent};
  --ch-surface: ${P.surface};
  --ch-section: ${P.section};
  --ch-separator: ${P.separator};
  --ch-button: ${P.button};
  --ch-button-text: ${P.buttonText};
  --ch-danger: ${P.danger};
  --ch-card: ${P.card};
  --ch-card-separator: ${P.cardSeparator};
  --ch-done: ${P.done};
  --ch-chip-bg: ${P.chipBg};
  --ch-chip-text: ${P.chipText};
  --ch-outline: ${P.outline};
  --ch-scrim: ${P.scrim};
  --ch-sheet-shadow: ${P.sheetShadow};
  --ch-tab-track: var(--ch-surface);
  --ch-tab-on: ${P.tabOn};
  --ch-tab-on-text: var(--ch-text);
  --ch-tab-shadow: ${P.tabShadow};
  --ch-pill-shadow: ${P.pillShadow};
  --ch-mine-soft: ${P.mineSoft};
  --ch-mine-soft-text: ${P.mineSoftText};
  --ch-mine-solid: var(--ch-button);
  --ch-mine-solid-text: var(--ch-button-text);
  --ch-partner-soft: ${P.partnerSoft};
  --ch-partner-soft-text: ${P.partnerSoftText};
  --ch-partner-line: ${P.partnerLine};
  --ch-partner-line-text: ${P.partnerLineText};
  --ch-dot-mine: var(--ch-accent);
  --ch-dot-partner: ${P.dotPartner};
  --ch-today: ${P.today};
  --ch-today-text: ${P.todayText};
  --ch-today-ring: ${P.todayRing};
  --ch-selected: var(--ch-text);
  --ch-selected-text: var(--ch-bg);
  --ch-pill-bg: var(--ch-card);
  --ch-pill-line: ${P.pillLine};
  --ch-pill-text: ${P.pillText};
  --ch-disabled: ${P.disabled};
  --ch-month-title: ${P.monthTitle};
  --ch-accent-soft: ${P.accentSoft};
  --ch-danger-soft: ${P.dangerSoft};
  --ch-switch-thumb: ${P.switchThumb};
  --ch-switch-thumb-shadow: ${P.switchThumbShadow};
  --ch-warn: ${P.warn};
  --ch-warn-text: ${P.warnText};`;

/**
 * The kit's corner radii (spec 2026-12-21 §5): cards, sheets, day bands and pills. Declared on .ch-app and on the
 * website's :root, which draws the kit's sheet outside any .ch-app (its phone menu).
 */
export const APP_RADII = `  --ch-r-card: 18px;
  --ch-r-sheet: 28px;
  --ch-r-band: 15px;
  --ch-r-pill: 999px;`;

export const APP_THEME_CSS = `
.ch-app {
${tokenBlock(L, { bg: 'var(--bg-white)', text: 'var(--text-primary)', accent: 'var(--brand-primary-dark)' })}
  color-scheme: light;
  background: var(--ch-bg);
  color: var(--ch-text);
  font-family: ${APP_FONT_STACK};
${APP_RADII}
  font-size: 16px;
  line-height: 1.4;
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
  -webkit-tap-highlight-color: transparent;
}
.ch-app[data-theme='dark'] {
${tokenBlock(D, D)}
  color-scheme: dark;
}
.ch-app .has-cal {
  --cal-fill: var(--cal-fill-l);
  --cal-text: var(--cal-text-l);
  --cal-line: var(--cal-line-l);
}
.ch-app[data-theme='dark'] .has-cal {
  --cal-fill: var(--cal-fill-d);
  --cal-text: var(--cal-text-d);
  --cal-line: var(--cal-line-d);
}
.ch-app *,
.ch-app *::before,
.ch-app *::after {
  box-sizing: border-box;
}
.ch-visually-hidden {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
.ch-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 44px;
  min-width: 44px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--ch-r-band);
  background: var(--ch-surface);
  color: var(--ch-accent);
  font-family: inherit;
  font-size: 15px;
  font-weight: 500;
  line-height: 1.2;
  text-align: center;
  cursor: pointer;
  touch-action: manipulation;
}
.ch-btn:focus-visible,
.ch-tap:focus-visible {
  outline: 2px solid var(--ch-accent);
  outline-offset: 2px;
}
.ch-btn-primary {
  background: var(--ch-button);
  color: var(--ch-button-text);
}
.ch-chip {
  display: inline-block;
  max-inline-size: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-radius: var(--ch-r-pill);
  padding: 1px 7px;
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  background: var(--ch-chip-bg);
  color: var(--ch-chip-text);
}
.ch-chip-outline {
  background: transparent;
  color: var(--ch-muted);
  border: 1px solid var(--ch-outline);
  padding: 0 6px;
  font-weight: 400;
}
.ch-sheet-layer {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
}
.ch-sheet-layer:not(:has(> .ch-sheet-full)) {
  padding-block-start: calc(var(--tg-safe-area-inset-top, 0px) + var(--tg-content-safe-area-inset-top, 0px));
  padding-inline: ${TG_SIDE_INSET};
}
/* The clear sheet covers the window, under Telegram's buttons too: its content keeps off them itself. */
.ch-sheet-layer:has(> .ch-sheet-clear) {
  padding-block-start: 0;
}
.ch-sheet-backdrop {
  position: absolute;
  inset: 0;
  background: var(--ch-scrim);
  touch-action: none;
}
/* The panel is the page's ground in both looks, as the home's own sheet is: its Close button and the chips, cards
   and rows on --ch-surface keep their shape on it (dark --ch-section is the surface itself). */
.ch-sheet {
  position: relative;
  max-block-size: min(88vh, 100%);
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--ch-bg);
  color: var(--ch-text);
  border-start-start-radius: var(--ch-r-sheet);
  border-start-end-radius: var(--ch-r-sheet);
  box-shadow: var(--ch-sheet-shadow);
  padding: 8px 16px calc(16px + max(env(safe-area-inset-bottom, 0px), var(--tg-safe-area-inset-bottom, 0px)));
  animation: ch-sheet-in 180ms ease-out;
  outline: none;
}
.ch-sheet-grab {
  inline-size: 40px;
  block-size: 5px;
  border-radius: 3px;
  background: var(--ch-outline);
  margin: 2px auto 14px;
}
.ch-sheet-close {
  display: flex;
  inline-size: 100%;
  min-height: 48px;
  margin-block-start: 16px;
  color: var(--ch-text);
}
.ch-sheet-close:disabled {
  opacity: 0.6;
  cursor: default;
}
.ch-sheet-full {
  flex: 1;
  display: flex;
  flex-direction: column;
  max-block-size: none;
  overflow: hidden;
  padding: 0;
  padding-inline: ${TG_SIDE_INSET};
  border-radius: 0;
  background: var(--ch-surface);
}
.ch-app[data-theme='dark'] .ch-sheet-full {
  background: var(--ch-bg);
}
.ch-sheet-clear {
  flex: 1;
  max-block-size: none;
  overflow: hidden;
  padding: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  pointer-events: none;
}
.ch-sheet-clear > * {
  pointer-events: auto;
}
@media (min-width: 600px) {
  .ch-sheet-card:not(.is-full) {
    justify-content: center;
    align-items: center;
    padding: 16px;
    padding-block-start: calc(16px + var(--tg-safe-area-inset-top, 0px) + var(--tg-content-safe-area-inset-top, 0px));
    padding-inline: calc(16px + ${TG_SIDE_INSET});
    padding-block-end: calc(16px + max(env(safe-area-inset-bottom, 0px), var(--tg-safe-area-inset-bottom, 0px)));
  }
  .ch-sheet-card:not(.is-full) > .ch-sheet {
    inline-size: 480px;
    max-inline-size: 100%;
    max-block-size: min(85vh, 100%);
    border-radius: var(--ch-r-sheet);
    padding-block-end: 16px;
    animation: ch-card-in 180ms ease-out;
  }
  .ch-sheet-card:not(.is-full) > .ch-sheet-clear {
    flex: none;
    block-size: min(860px, 100%);
    max-block-size: none;
    padding: 0;
  }
  .ch-sheet-card .ch-sheet-grab {
    display: none;
  }
}
@media (min-width: 600px) and (min-height: 521px) {
  .ch-sheet-card.is-full {
    justify-content: center;
    align-items: center;
    padding: 16px;
    padding-block-start: calc(16px + var(--tg-safe-area-inset-top, 0px) + var(--tg-content-safe-area-inset-top, 0px));
    padding-inline: calc(16px + ${TG_SIDE_INSET});
    padding-block-end: calc(16px + max(env(safe-area-inset-bottom, 0px), var(--tg-safe-area-inset-bottom, 0px)));
  }
  .ch-sheet-card.is-full > .ch-sheet-full {
    flex: none;
    inline-size: 640px;
    max-inline-size: 100%;
    block-size: min(85vh, 100%);
    max-block-size: min(85vh, 100%);
    padding: 0;
    border-radius: var(--ch-r-sheet);
    overflow: hidden;
    animation: ch-card-in 180ms ease-out;
  }
  /* The card's layer already keeps below Telegram's buttons: the editor's header inside it clears no top inset again. */
  .ch-sheet-card.is-full .ch-editor-head {
    padding-block-start: 8px;
  }
}
@keyframes ch-card-in {
  from { transform: scale(0.96); opacity: 0; }
  to { transform: none; opacity: 1; }
}
@keyframes ch-sheet-in {
  from { transform: translateY(24px); opacity: 0; }
  to { transform: none; opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .ch-app *,
  .ch-app *::before,
  .ch-app *::after {
    animation: none !important;
    transition: none !important;
    scroll-behavior: auto !important;
  }
}
`;
