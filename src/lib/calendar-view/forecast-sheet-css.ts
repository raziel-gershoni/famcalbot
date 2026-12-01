// The forecast sheet's CSS (the .ch-fc-* classes, app/[locale]/(app)/dashboard/ForecastSheet.tsx). A plain module, outside
// the 'use client' sheet, as the sun sheet's is (zmanim-sheet-css.ts); the sheet re-exports it. The app's tokens only: the
// text and muted colours on the sheet, the accent for a warning's icon, the separator between the days. One large number
// (the temperature now); everything else at the sun sheet's sizes.

export const FORECAST_SHEET_CSS = `
.ch-fc-place {
  margin: 0;
  font-size: 14px;
  color: var(--ch-muted);
}
.ch-fc-warnings {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 12px 0 0;
  padding: 0;
  list-style: none;
}
.ch-fc-warning {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 15px;
  line-height: 1.35;
}
.ch-fc-warning svg,
.ch-fc-day-warn svg {
  flex: none;
  color: var(--ch-accent);
}
.ch-fc-now {
  margin-block: 16px 0;
}
.ch-fc-now-main {
  /* The icon is left of the number in every language (the numbers read left to right), as in the header; the block
     itself sits at the start edge. */
  direction: ltr;
  display: inline-flex;
  align-items: center;
  gap: 10px;
}
.ch-fc-now-main svg {
  flex: none;
  color: var(--ch-muted);
}
.ch-fc-now-temp {
  font-size: 44px;
  font-weight: 600;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}
.ch-fc-now-condition {
  margin: 4px 0 0;
  font-size: 16px;
  line-height: 1.3;
}
.ch-fc-now-range {
  margin: 2px 0 0;
  font-size: 14px;
  color: var(--ch-muted);
  font-variant-numeric: tabular-nums;
}
.ch-fc-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  margin: 10px 0 0;
  padding: 0;
  list-style: none;
  font-size: 13px;
  line-height: 1.35;
  color: var(--ch-muted);
  font-variant-numeric: tabular-nums;
}
.ch-fc-title {
  margin: 20px 0 6px;
  font-size: 15px;
  font-weight: 600;
}
.ch-fc-steps {
  /* Positioned, so it is the containing block of each step's reader line (.ch-visually-hidden, position: absolute): an
     absolutely positioned box escapes a scroll box that is not, and the lines along the row would widen the whole sheet,
     which would then scroll sideways. */
  position: relative;
  display: flex;
  gap: 2px;
  margin: 0;
  padding: 0 0 6px;
  list-style: none;
  overflow-x: auto;
  /* Free scrolling with the platform's own momentum: no snap points (on iOS they cut a fling short at the next hour). */
  overscroll-behavior-x: contain;
  scrollbar-width: thin;
}
.ch-fc-steps:focus-visible {
  outline: 2px solid var(--ch-accent);
  outline-offset: 2px;
  border-radius: 8px;
}
.ch-fc-step {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  min-inline-size: 52px;
  padding: 4px 6px;
  font-variant-numeric: tabular-nums;
}
.ch-fc-step.is-new-day {
  border-inline-start: 1px solid var(--ch-separator);
}
.ch-fc-step svg {
  flex: none;
  color: var(--ch-muted);
}
.ch-fc-step-day {
  /* The day's name over its first step ("Tomorrow", "מחרתיים") runs on from the column's start over the next columns (whose
     names are empty) instead of widening its column. */
  align-self: flex-start;
  inline-size: 0;
  overflow: visible;
  block-size: 16px;
  font-size: 12px;
  font-weight: 600;
  line-height: 16px;
  white-space: nowrap;
}
.ch-fc-step-time {
  font-size: 12px;
  line-height: 16px;
  color: var(--ch-muted);
}
.ch-fc-step-temp {
  font-size: 15px;
  font-weight: 600;
  line-height: 20px;
  white-space: nowrap;
}
.ch-fc-step-rain {
  block-size: 14px;
  font-size: 11px;
  line-height: 14px;
  color: var(--ch-muted);
  white-space: nowrap;
}
.ch-fc-days {
  margin: 0;
  padding: 0;
  list-style: none;
}
.ch-fc-day {
  border-block-end: 1px solid var(--ch-separator);
}
.ch-fc-day:last-child {
  border-block-end: 0;
}
.ch-fc-day-btn {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto auto;
  align-items: center;
  column-gap: 12px;
  row-gap: 2px;
  inline-size: 100%;
  min-block-size: 48px;
  padding-block: 8px;
  padding-inline: 0;
  border: 0;
  background: none;
  color: inherit;
  font-family: inherit;
  font-size: 15px;
  line-height: inherit;
  text-align: start;
  cursor: pointer;
}
.ch-fc-day-btn:focus-visible {
  outline: 2px solid var(--ch-accent);
  outline-offset: 2px;
  border-radius: 8px;
}
.ch-fc-day-name {
  min-inline-size: 0;
  font-size: 15px;
  line-height: 1.3;
}
.ch-fc-day-btn svg {
  flex: none;
  color: var(--ch-muted);
}
.ch-fc-day-range {
  font-size: 15px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ch-fc-chevron {
  transition: transform 0.15s ease;
}
.ch-fc-day-btn[aria-expanded='true'] .ch-fc-chevron {
  transform: rotate(180deg);
}
.ch-fc-day-rain,
.ch-fc-day-warn {
  grid-column: 1 / -1;
  font-size: 13px;
  line-height: 1.35;
  color: var(--ch-muted);
}
.ch-fc-day-rain::first-letter {
  text-transform: uppercase;
}
.ch-fc-day-warn {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  color: var(--ch-text);
}
.ch-fc-day-detail {
  padding-block: 2px 12px;
}
.ch-fc-day-detail .ch-fc-facts {
  margin-block-start: 6px;
}
`;
