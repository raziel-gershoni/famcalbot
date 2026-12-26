// The drawing's CSS (the .zl-* classes), as a plain string like the app's other sheets. Colours are the app's own tokens (--ch-*,
// components/app-ui/theme.ts); what stands on the sky takes the ink the frame gives it (currentColor). `left`, `top` and transforms are
// the drawing's own places, which are mirrored in Hebrew by the drawing, so they are physical on purpose; everything else is logical.
// The page keeps clear --zl-top and --zl-bottom, which are Telegram's and the phone's insets unless the screen says otherwise (a card
// in the middle of a wide window has none).

import { SKY_TOP_INSETS } from '../sky/sky';
import { THUMB } from './colours';

/** What the drawing keeps clear at the top: Telegram's buttons and the phone's edge, or what the screen says. */
export const TOP_INSET = `var(--zl-top, calc(${SKY_TOP_INSETS}))`;
/** The tops of the wheel's and the list's sheets as measureLevels (metrics.ts) has them, for a sheet that stands there before the drawing does (an inset: its percents are of the height). */
export const WHEEL_SHEET_TOP = `max(${TOP_INSET}, clamp(40px, 6%, 52px))`;
export const LIST_SHEET_TOP = `calc(${WHEEL_SHEET_TOP} + clamp(20px, (100% - 560px) * 0.18, 48px))`;

export const ZMAN_LEVELS_CSS = `
.zl {
  position: absolute;
  inset: 0;
  overflow: hidden;
  touch-action: none;
  contain: strict;
  color: var(--ch-text);
  font-size: 16px;
  line-height: 1.4;
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
}
.zl button {
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  -webkit-tap-highlight-color: transparent;
}
.zl [hidden] {
  display: none;
}
.zl-inset-top,
.zl-inset-bottom {
  position: absolute;
  inset-block-start: 0;
  inset-inline-start: 0;
  inline-size: 0;
  visibility: hidden;
}
.zl-inset-top {
  block-size: ${TOP_INSET};
}
.zl-inset-bottom {
  block-size: var(--zl-bottom, max(env(safe-area-inset-bottom, 0px), var(--tg-safe-area-inset-bottom, 0px)));
}
.zl-layer {
  position: absolute;
  inset: 0;
  inline-size: 100%;
  block-size: 100%;
}
.zl-head {
  position: absolute;
  inset-block-start: 0;
  inset-inline: 0;
  block-size: 0;
}
.zl-titles {
  position: absolute;
  inset-inline: 108px calc(16px + var(--zl-end, 0px));
  inset-block-start: 10px;
  white-space: nowrap;
}
.zl-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  line-height: 25px;
}
.zl-place {
  margin: 0;
  font-size: 14px;
  line-height: 19px;
  color: var(--ch-muted);
  overflow: hidden;
  text-overflow: ellipsis;
}
/* The place as a button: the same words in the same place, with an arrow after them; the city is cut in a narrow line, the custom never. It answers in 44 px, over the title and a little
   under its own line, and ends where the date's button begins (engine.ts PLACE_FOOT). */
.zl-place.zl-picks {
  overflow: visible;
}
.zl .zl-place-pick {
  position: relative;
  display: flex;
  align-items: center;
  inline-size: fit-content;
  max-inline-size: 100%;
  border-radius: 6px;
}
.zl-place-pick::after {
  content: '';
  position: absolute;
  inset-block: -21px -4px;
  inset-inline: -4px;
}
.zl-place-pick span {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.zl .zl-place-pick span + span {
  flex: none;
  white-space: pre;
}
.zl-place-pick svg {
  flex: none;
  margin-inline-start: 2px;
  inline-size: 16px;
  block-size: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.zl-head-end {
  position: absolute;
  inset-inline-end: 10px;
  inset-block-start: 10px;
}
.zl-head-note {
  position: absolute;
  inset-inline: 16px;
  inset-block-start: 62px;
}
.zl-rows {
  position: absolute;
  inset: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  pointer-events: none;
}
.zl-rows:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -4px;
  border-radius: 28px;
}
.zl-rows li {
  position: absolute;
  left: 0;
  top: 0;
  inline-size: 0;
  block-size: 0;
}
.zl-rows li > span {
  position: absolute;
  left: 0;
  top: -10px;
  block-size: 20px;
  line-height: 20px;
  white-space: pre;
  transform-origin: 0 50%;
  font-size: 15px;
}
.zl-rows li > .zl-t {
  font-size: 16px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  direction: ltr;
}
.zl-rows li > .zl-f,
.zl-rows li > .zl-l {
  font-size: 13px;
}
.zl-rows li > .zl-f,
.zl-rows li.zl-w > .zl-n,
.zl-rows li > .zl-d {
  font-weight: 600;
}
.zl-status,
.zl-rows li > .zl-said {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
.zl-rows button {
  position: absolute;
  left: 0;
  top: 0;
  border-radius: 10px;
}
.zl-rows button:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 3px;
}
.zl button:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
.zl-sun {
  position: absolute;
  left: -30px;
  top: -30px;
  inline-size: 60px;
  block-size: 60px;
  border-radius: 50%;
  pointer-events: none;
}
.zl-sun svg {
  display: block;
  inline-size: 100%;
  block-size: 100%;
  overflow: visible;
}
.zl-sun:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -6px;
}
.zl-middle {
  position: absolute;
  left: 0;
  top: 0;
  inline-size: 0;
  block-size: 0;
  text-align: center;
  pointer-events: none;
}
.zl-middle-in {
  position: absolute;
  left: 0;
  top: 0;
  transform: translate(-50%, -50%);
  display: flex;
  flex-direction: column;
  align-items: center;
}
.zl-name {
  font-weight: 500;
  line-height: 1.22;
  text-wrap: balance;
}
.zl-time {
  margin-block: 2px 3px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
  line-height: 1.08;
  direction: ltr;
}
.zl-time[dir='rtl'] {
  direction: rtl;
}
.zl-time small {
  margin-inline-start: 0.3em;
  font-size: 0.46em;
  font-weight: 500;
  letter-spacing: 0;
}
.zl-under {
  line-height: 1.25;
  text-wrap: balance;
  white-space: pre-line;
}
.zl-foot {
  position: absolute;
  inset-inline: 0;
  inset-block-start: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  font-size: 14px;
  line-height: 20px;
  text-align: center;
  pointer-events: none;
}
.zl-foot p {
  margin: 0;
  max-inline-size: min(350px, calc(100% - 16px));
  text-wrap: balance;
}
.zl-foot p:empty {
  display: none;
}
.zl-foot .zl-hint {
  margin-block-start: 4px;
  font-size: 0.93em;
  opacity: 0.9;
}
.zl-mode {
  position: absolute;
  inset-inline-start: calc(50% - 102px);
  inline-size: 204px;
  block-size: 44px;
  display: flex;
  isolation: isolate;
  --zl-thumb: ${THUMB.light.ground};
  --zl-lift: ${THUMB.light.lift};
}
.zl-mode.zl-on-dark {
  --zl-thumb: ${THUMB.dark.ground};
  --zl-lift: ${THUMB.dark.lift};
}
.zl-mode::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -2;
  border-radius: 22px;
  background: currentColor;
  opacity: 0.1;
}
.zl-thumb {
  position: absolute;
  inset-block: 3px;
  inset-inline-start: 3px;
  z-index: -1;
  inline-size: 99px;
  border-radius: 19px;
  background: var(--zl-thumb);
  box-shadow: var(--zl-lift);
}
.zl .zl-view {
  flex: 1;
  block-size: 44px;
  border-radius: 22px;
  font-size: 15px;
}
.zl .zl-view[aria-checked='true'] {
  font-weight: 600;
}
.zl-date {
  position: absolute;
  touch-action: none;
}
.zl-arrows {
  position: absolute;
  left: 0;
  top: 0;
  inline-size: 88px;
  block-size: 44px;
  display: flex;
}
.zl-arrows::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 22px;
  background: currentColor;
  opacity: 0.1;
}
.zl .zl-arrow {
  position: relative;
  inline-size: 44px;
  block-size: 44px;
  display: grid;
  place-items: center;
  border-radius: 22px;
}
.zl .zl-arrow:focus-visible {
  outline-offset: -3px;
}
.zl-arrow::before {
  content: '';
  position: absolute;
  inset: 3px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0;
}
.zl-arrow:active:not([aria-disabled='true'])::before {
  opacity: 0.14;
}
.zl-arrow::after {
  content: '';
  position: absolute;
  inset: var(--zl-up, 0px) 0 var(--zl-down, 0px) 0;
}
.zl-arrow svg {
  inline-size: 24px;
  block-size: 24px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: opacity 0.2s;
}
.zl-arrow[aria-disabled='true'] svg {
  opacity: 0.32;
}
.zl .zl-back {
  position: absolute;
  left: 50%;
  top: 0;
  block-size: 44px;
  padding-inline: 10px 16px;
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 15px;
  font-weight: 500;
  white-space: nowrap;
  transform: translateX(-50%);
  transition: opacity 0.2s;
  isolation: isolate;
}
.zl-back::before {
  content: '';
  position: absolute;
  inset: 4px 0;
  z-index: -1;
  border-radius: 18px;
  background: var(--ch-surface);
}
.zl-back.zl-on-sky::before {
  background: none;
  border: 1.5px solid currentColor;
  opacity: 0.35;
}
.zl-back i {
  inline-size: 24px;
  block-size: 24px;
  margin-inline: -2px;
}
.zl-back svg {
  display: block;
  inline-size: 100%;
  block-size: 100%;
}
.zl .zl-back[hidden] {
  display: flex;
  visibility: hidden;
  opacity: 0;
  pointer-events: none;
}
.zl-edge {
  position: absolute;
  left: 0;
  top: 0;
  inset-inline: 108px 16px;
  display: flex;
  align-items: center;
  gap: 8px;
  block-size: 44px;
  font-size: 14px;
  color: var(--ch-muted);
}
.zl-edge i {
  inline-size: 20px;
  block-size: 20px;
  color: var(--ch-accent);
  animation: zl-turn 0.9s linear infinite;
}
.zl-edge svg {
  display: block;
  inline-size: 100%;
  block-size: 100%;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}
@keyframes zl-turn {
  to { transform: rotate(360deg); }
}
.zl .zl-retry {
  min-inline-size: 44px;
  block-size: 44px;
  padding-inline: 8px;
  color: var(--ch-accent);
  font-weight: 500;
}
@media (prefers-reduced-motion: reduce) {
  .zl .zl-back,
  .zl-arrow svg {
    transition: none;
  }
}
`;
