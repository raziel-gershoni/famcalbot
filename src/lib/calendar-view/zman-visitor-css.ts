// The CSS of the zmanim screen's page for someone without an account (the .ch-zv-* classes: the page, Join, the brand, the card that
// asks for a city) and of its city sheet (.ch-zp-*). A plain module, outside the 'use client' files that render it (ZmanimVisitor.tsx,
// ZmanPlaceSheet.tsx in app/[locale]/(app)/dashboard); the drawing and what is round it have their own (zman-screen-css.ts).
//
// The page is all sky, since there is no home under the drawing: the screen's band (components/app-ui/sky-css.ts) is as tall as the
// window. In the city sheet everything over the Close button scrolls as one, with the search held at its top; while something is
// searched on a phone the search and its results are all there is, and with the keyboard open the sheet stands in what is left of the
// window (--zp-top and --zp-height, from the visual viewport).

export const ZMAN_VISITOR_CSS = `
.ch-zv {
  --ch-sky-h: var(--tg-viewport-stable-height, 100dvh);
}
.ch-zv-join {
  position: relative;
  isolation: isolate;
  display: flex;
  align-items: center;
  block-size: 36px;
  margin-block-start: 4px;
  padding-inline: 14px;
  border-radius: 18px;
  color: inherit;
  font-size: 14px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  text-decoration: none;
  touch-action: manipulation;
}
.ch-zv-join::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  background: currentColor;
  opacity: 0.1;
}
.ch-zv-join:active::before {
  opacity: 0.2;
}
.ch-zv-join::after {
  content: '';
  position: absolute;
  inset-block: -8px 0;
  inset-inline: -4px;
}
.ch-zv-brand {
  display: flex;
  align-items: center;
  block-size: 44px;
  padding-inline: 12px;
  color: inherit;
  font-size: 16px;
  font-weight: 600;
  text-decoration: none;
  touch-action: manipulation;
}
/* A short phone's browser: the brand keeps to the upper part of its strip, or it would take the taps of the city's button under it. */
@media (max-width: 599px) and (max-height: 659px) {
  .ch-zv .ch-zs-top {
    align-items: flex-start;
  }
  .ch-zv-brand {
    block-size: 32px;
  }
}
.ch-zv-join:focus-visible,
.ch-zv-brand:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -2px;
  border-radius: 18px;
}
.ch-zv-pick {
  display: flow-root;
  padding-block-start: 44px;
}
.ch-zv-pick .ch-home-card {
  max-inline-size: 448px;
  margin-inline: auto;
  background: var(--ch-bg);
}
@media (max-width: 480px) {
  .ch-zv-pick .ch-home-card {
    margin-inline: 16px;
  }
}
`;

export const ZMAN_PLACE_CSS = `
.ch-zp-view {
  display: contents;
}
.ch-sheet:has(> .ch-zp) {
  display: flex;
  flex-direction: column;
  block-size: min(88vh, 100%);
  overflow: hidden;
}
.ch-zp {
  flex: 1;
  min-block-size: 0;
  margin-inline: -16px;
  padding-inline: 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.ch-zp-choices {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-block-end: 6px;
}
.ch-zp-choices .ch-sheet-heading {
  margin: 0;
}
.ch-zp-near {
  inline-size: 100%;
  min-block-size: 48px;
}
.ch-zp-near svg {
  flex: none;
  inline-size: 20px;
  block-size: 20px;
}
.ch-zp-near:disabled {
  cursor: default;
}
.ch-zp-privacy {
  margin: -4px 0 0;
  font-size: 13px;
  text-align: center;
  color: var(--ch-muted);
}
.ch-zp-answer {
  padding: 10px 14px;
  border-radius: var(--ch-r-band);
  background: var(--ch-surface);
  font-size: 14px;
  line-height: 1.45;
}
.ch-zp-answer:empty {
  display: none;
}
/* The whole line answers, in 44 px; only its end looks like a link. */
.ch-zp-app {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0 6px;
  min-block-size: 44px;
  margin-block: -6px;
  font-size: 14px;
  color: var(--ch-muted);
  text-decoration: none;
  touch-action: manipulation;
}
.ch-zp-app span {
  color: var(--ch-accent);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.ch-zp-city {
  position: relative;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ch-accent);
  font: inherit;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
  touch-action: manipulation;
}
.ch-zp-city::after {
  content: '';
  position: absolute;
  inset-block: -12px;
  inset-inline: -8px;
}
.ch-zp-search {
  position: sticky;
  inset-block-start: 0;
  z-index: 1;
  padding-block: 4px 8px;
  background: var(--ch-bg);
}
.ch-zp-field {
  display: flex;
  align-items: center;
  block-size: 48px;
  padding-inline-start: 14px;
  border-radius: var(--ch-r-band);
  background: var(--ch-surface);
}
.ch-zp-field:focus-within {
  outline: 2px solid var(--ch-accent);
  outline-offset: -2px;
}
.ch-zp-field > svg {
  flex: none;
  inline-size: 20px;
  block-size: 20px;
  color: var(--ch-muted);
}
.ch-zp-input {
  flex: 1;
  min-inline-size: 0;
  block-size: 100%;
  padding: 0 10px;
  border: 0;
  background: transparent;
  color: var(--ch-text);
  font: inherit;
  font-size: 16px;
  outline: none;
  -webkit-appearance: none;
  appearance: none;
}
.ch-zp-input::placeholder {
  color: var(--ch-muted);
  opacity: 1;
}
.ch-zp-input::-webkit-search-cancel-button {
  display: none;
}
.ch-zp-cancel {
  display: grid;
  place-items: center;
  flex: none;
  inline-size: 48px;
  block-size: 48px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ch-muted);
  cursor: pointer;
  touch-action: manipulation;
}
.ch-zp-cancel svg {
  inline-size: 20px;
  block-size: 20px;
}
.ch-zp-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.ch-zp-list li + li {
  border-block-start: 1px solid var(--ch-separator);
}
.ch-zp-row {
  display: flex;
  align-items: center;
  gap: 8px;
  inline-size: 100%;
  min-block-size: 48px;
  padding: 4px;
  border: 0;
  background: transparent;
  color: var(--ch-text);
  font: inherit;
  font-size: 16px;
  text-align: start;
  cursor: pointer;
  touch-action: manipulation;
}
.ch-zp-row[aria-current] {
  font-weight: 600;
}
.ch-zp-row svg {
  flex: none;
  inline-size: 20px;
  block-size: 20px;
  color: var(--ch-accent);
}
.ch-zp-name {
  flex: 1;
}
.ch-zp-country {
  font-size: 13px;
  font-weight: 400;
  color: var(--ch-muted);
}
.ch-zp-none {
  margin: 12px 4px;
  font-size: 15px;
  color: var(--ch-muted);
}
.ch-zp-app:focus-visible,
.ch-zp-cancel:focus-visible,
.ch-zp-row:focus-visible,
.ch-zp-city:focus-visible {
  outline: 2px solid var(--ch-accent);
  outline-offset: -2px;
  border-radius: 10px;
}
.ch-zp-view.has-keyboard > .ch-sheet-layer {
  inset-block: var(--zp-top) auto;
  block-size: var(--zp-height);
}
.ch-zp-view.has-keyboard > .ch-sheet-layer > .ch-sheet {
  block-size: 100%;
  max-block-size: 100%;
  padding-block-end: 0;
}
.ch-zp-view.has-keyboard .ch-sheet-close {
  display: none;
}
@media (max-width: 599px) {
  .ch-zp-view.is-searching .ch-zp-choices {
    display: none;
  }
}
@media (min-width: 600px) {
  .ch-sheet-card:not(.is-full) > .ch-sheet:has(> .ch-zp) {
    block-size: min(720px, 85vh, 100%);
    padding-block-start: 16px;
  }
}
@media (max-height: 540px) {
  .ch-zp-view.is-searching .ch-zp-choices {
    display: none;
  }
}
`;
