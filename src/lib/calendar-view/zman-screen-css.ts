// The zmanim screen's CSS (the .ch-zs-* classes): what stands round the drawing (src/lib/zman-levels, whose own is css.ts there). A
// plain module, outside the 'use client' sheet (app/[locale]/(app)/dashboard/ZmanimSheet.tsx), as the other sheets' are.
//
// Until the drawing is there the list's sheet stands in its place, at the height the drawing will have it (LIST_SHEET_TOP), so
// nothing moves when it comes; opened by a link, on the circle, it covers the window as the circle will. In the card of a wide window nothing of the phone's or Telegram's is over the drawing: its layer keeps
// clear of them (.ch-sheet-card, components/app-ui/theme.ts).

import { LIST_SHEET_TOP, TOP_INSET, WHEEL_SHEET_TOP } from '../zman-levels/css';

/**
 * Where the circle has room (measureLevels fits): the window, or the card of a wide one, which keeps 16 px over and under it. What
 * Telegram takes at the top is not counted: a window so low that it matters is no phone's.
 */
export const CIRCLE_QUERY = '(min-height: 540px) and (max-width: 599px), (min-height: 572px)';

export const ZMAN_SCREEN_CSS = `
.ch-zs-host {
  position: absolute;
  inset: 0;
}
.ch-zs-sheet {
  position: absolute;
  inset-inline: 0;
  inset-block: ${LIST_SHEET_TOP} 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  box-sizing: border-box;
  padding: 10px 16px calc(16px + max(env(safe-area-inset-bottom, 0px), var(--tg-safe-area-inset-bottom, 0px)));
  border-start-start-radius: var(--ch-r-sheet);
  border-start-end-radius: var(--ch-r-sheet);
  background: var(--ch-bg);
  box-shadow: var(--ch-sheet-shadow);
}
.ch-zs-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  min-block-size: 44px;
  margin-inline-end: -6px;
}
.ch-zs-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  line-height: 25px;
}
.ch-zs-sheet.is-wait .ch-zs-title {
  padding-inline-start: 92px;
}
/* On a visitor's page a wider button stands beside the title: the title keeps to one line, as the drawing fits it. */
main .ch-zs-sheet.is-wait .ch-zs-title {
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (max-width: 389px) {
  main .ch-zs-sheet.is-wait .ch-zs-title {
    font-size: 16px;
  }
}
/* And where the circle of a short phone (metrics.ts, under 620 px of room) will have that button 14 px higher, it waits there. */
@media (max-width: 599px) {
  main .ch-zs-sheet.is-whole .ch-zs-head > a {
    transform: translateY(clamp(-14px, (100dvh - max(env(safe-area-inset-bottom, 0px), var(--tg-safe-area-inset-bottom, 0px)) - max(${TOP_INSET}, clamp(40px, 6dvh, 52px)) - 620px) * 100, 0px));
  }
}
.ch-zs-close {
  display: grid;
  place-items: center;
  flex: none;
  inline-size: 44px;
  block-size: 44px;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  cursor: pointer;
  touch-action: manipulation;
}
.ch-zs-close:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -3px;
  border-radius: var(--ch-r-pill);
}
.ch-zs-close svg {
  inline-size: 24px;
  block-size: 24px;
}
.ch-zs-wait {
  display: flex;
  align-items: center;
  justify-content: center;
  min-block-size: min(280px, 50%);
  color: var(--ch-accent);
}
.ch-zs-sheet .ch-home-card {
  margin: 8px 0 0;
}
.ch-zs-sheet .ch-notice,
.zl-head-note .ch-notice {
  background: var(--ch-surface);
}
.zl-head-note .ch-notice {
  padding: 10px 14px 0;
  font-size: 13px;
  line-height: 1.35;
}
/* The drawing's own buttons take the ink they stand on; the note's is a link like every notice's. */
.zl-head-note .ch-notice-action {
  color: var(--ch-accent);
  font-weight: 600;
}
.ch-zs-jump {
  position: absolute;
  inset-block-start: 50%;
  inset-inline: 0;
  inline-size: fit-content;
  max-inline-size: calc(100% - 32px);
  min-block-size: 48px;
  min-inline-size: 48px;
  box-sizing: border-box;
  margin-inline: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border-radius: var(--ch-r-pill);
  background: var(--ch-bg);
  color: var(--ch-text);
  box-shadow: var(--ch-sheet-shadow);
  font-size: 15px;
}
.ch-zs-jump.is-failed {
  padding-inline: 18px 8px;
}
.ch-zs-jump .ch-spin {
  color: var(--ch-accent);
}
.ch-zs-retry {
  min-block-size: 44px;
  min-inline-size: 44px;
  padding-inline: 10px;
  border: 0;
  background: none;
  color: var(--ch-accent);
  font-family: inherit;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  touch-action: manipulation;
}
.ch-zs-retry:focus-visible {
  outline: 2px solid var(--ch-accent);
  outline-offset: -3px;
  border-radius: var(--ch-r-pill);
}
/* What a visitor's page has over the drawing (the brand in a browser): in the strip over the wheel's sheet, over the drawing itself. */
.ch-zs-top {
  position: absolute;
  z-index: 1;
  inset-inline: 0;
  inset-block-start: 0;
  block-size: ${WHEEL_SHEET_TOP};
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ch-sky-text);
  pointer-events: none;
}
.ch-zs-top > * {
  pointer-events: auto;
}
@media (max-height: 540px) {
  /* The list alone takes nearly all of a low screen. */
  .ch-zs-top {
    display: none;
  }
  .ch-zs-sheet {
    inset-block-start: max(${TOP_INSET}, 16px);
  }
}
/* The circle covers the window, with its title where the wheel's is: the ground over the sheet is its shadow, one flat piece. */
.ch-zs-sheet.is-whole {
  inset-block-start: ${WHEEL_SHEET_TOP};
  border-radius: 0;
  box-shadow: 0 -240px 0 0 var(--ch-bg);
}
/* With no place there is only a note: the sheet is as tall as it, at the bottom of a phone and in the middle of a wide window. */
.ch-zs-sheet.is-note {
  inset-block-start: auto;
  max-block-size: 100%;
}
@media (min-width: 600px) {
  .ch-zs-sheet.is-note {
    inset-block-start: 0;
    block-size: fit-content;
    margin-block: auto;
    border-radius: var(--ch-r-sheet);
  }
  .ch-sheet-card > .ch-sheet-clear {
    --zl-top: 0px;
    --zl-bottom: 0px;
  }
  .ch-zs-sheet {
    padding-block-end: 16px;
  }
  /* The visitor's page (its <main>): the sheet rises on the page's own sky, with no shade that the card's edges would cut off. */
  main.ch-sheet-card .ch-zs-sheet:not(.is-whole) {
    box-shadow: none;
  }
  /* The card has the room that is left under what stands over it. */
  .ch-zs-top {
    position: relative;
    flex: none;
    block-size: 44px;
  }
  main.ch-sheet-card > .ch-zs-top + .ch-sheet-clear.ch-sheet {
    flex: 0 1 860px;
    block-size: auto;
    min-block-size: 0;
  }
}
/* A low card keeps all its room, or the circle would not fit: the brand stands over the card's own empty top. */
@media (min-width: 600px) and (max-height: 620px) {
  .ch-zs-top {
    position: absolute;
    block-size: 32px;
  }
}
`;
