// The sky's style sheet (spec 2026-12-21-sky-revamp-design.md §6.3): the band at the top of every screen and the ink
// for what sits on it. AppScreen (./AppScreen.tsx) renders it after the theme and the screen.
//
// - The band (.ch-sky-band, ./SkyBand.tsx) is AppScreen's: absolute at the screen's top, full width, behind the content
//   (z-index -1 inside .ch-screen, which is its positioned stacking context, ./screen.ts) and takes no taps. Its height
//   is --ch-sky-h, which ScreenHeader puts on the root (src/lib/sky/use-sky.ts, publishSkyHeight); with none it is the
//   two top insets, a strip behind Telegram's buttons (0 in a browser and under Telegram's own header bar). Its colours
//   are the sky's three stops, an inline gradient from the clock (skyAt, src/lib/sky/sky.ts).
// - The strip (.ch-sky-strip, the same SkyBand): fixed over the two top insets (0 in a browser and under Telegram's own
//   header bar), the band's gradient sized to the band's height (--ch-sky-h) so at rest its top part is the band's, pixel for
//   pixel. Telegram styles its status bar and fullscreen buttons from the header colour (the sky's top), and a long screen's
//   page scrolls under them: the strip keeps the sky there. z-index 45: over the content (the highest is the handle's 40),
//   under the sheets' layer (50). The home's strip (data-sun) is hidden at rest, since the sun's glow reaches into the
//   insets, and fades in over the first 8 px of the page's scroll (a scroll timeline; a browser without it keeps the glow
//   whole and the strip off). The home's document scrolls on a wide Agenda only.
// - The ink: AppScreen writes the sky's ink on the root (data-sky-ink, day or night) and these tokens follow it:
//   --ch-sky-text and --ch-sky-text2 (the text on the sky), --ch-sky-round (a round button's ground), --ch-sky-plus-bg
//   and --ch-sky-plus-fg (the filled Add button). Their values are SKY_INK's, which smoke-sky holds at 4.5:1 over every
//   minute of the band. Before the client knows the sky (the server's render, a hydration) there is no ink and no
//   colour on the band, and the tokens are the page's own, so the title reads on the ground as it did before the sky.
// - A screen's header (ScreenHeader) sits on the band: its title and its in-page back button take the sky's text, the
//   button's focus ring too (the accent does not reach 3:1 on a night sky). Only while the band reaches under it: the
//   root's data-sky-head, which publishSkyHeight sets with the height and takes back with it (a height that cannot be
//   published leaves the band the strip, and the title on the page's ground in the page's ink).
// - The horizon (§6.3): under a screen's header the content rises over the sky as the home's sheet does. The published
//   height reaches a sheet's radius under the header (SKY_UNDER_HORIZON), and the band's ::after is that last stretch in
//   the screen's own ground (screen.ts: the page's, the grouped one, the page's again in the dark) with the sheet's two
//   top corners, so the sky shows in the corners only. Only while the band reaches under a header (data-sky-head), and
//   not on the home, whose header draws its own (HOME_TOP_CSS).

import { SKY_INK, SKY_TOP_INSETS, SKY_UNDER_HORIZON, type SkyInk } from '@/src/lib/sky/sky';

const inkTokens = (ink: SkyInk) => `  --ch-sky-text: ${SKY_INK[ink].text};
  --ch-sky-text2: ${SKY_INK[ink].text2};
  --ch-sky-round: ${SKY_INK[ink].round};
  --ch-sky-plus-bg: ${SKY_INK[ink].plusBg};
  --ch-sky-plus-fg: ${SKY_INK[ink].plusFg};`;

export const SKY_CSS = `
.ch-screen {
  --ch-sky-text: var(--ch-text);
  --ch-sky-text2: var(--ch-muted);
  --ch-sky-round: var(--ch-surface);
  --ch-sky-plus-bg: var(--ch-button);
  --ch-sky-plus-fg: var(--ch-button-text);
}
.ch-screen[data-sky-ink='day'] {
${inkTokens('day')}
}
.ch-screen[data-sky-ink='night'] {
${inkTokens('night')}
}
.ch-sky-band {
  position: absolute;
  inset-block-start: 0;
  inset-inline: 0;
  block-size: var(--ch-sky-h, calc(${SKY_TOP_INSETS}));
  z-index: -1;
  pointer-events: none;
}
.ch-sky-strip {
  position: fixed;
  inset-block-start: 0;
  inset-inline: 0;
  block-size: calc(${SKY_TOP_INSETS});
  background-size: 100% var(--ch-sky-h, calc(${SKY_TOP_INSETS}));
  background-repeat: no-repeat;
  z-index: 45;
  pointer-events: none;
}
.ch-sky-strip[data-sun='true'] {
  opacity: 0;
}
@keyframes ch-sky-strip-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@supports (animation-timeline: scroll()) {
  .ch-sky-strip[data-sun='true'] {
    animation: ch-sky-strip-in linear both;
    animation-timeline: scroll(root block);
    animation-range: 0 8px;
  }
}
@media (prefers-reduced-motion: reduce) {
  @supports (animation-timeline: scroll()) {
    /* A fade tied to the scroll is no motion: it stays under the theme's rule that turns every animation off (.ch-app *,
       which this selector outranks), so a page that scrolls under Telegram's buttons still gets the sky behind them */
    .ch-sky-strip[data-sun='true'] {
      animation: ch-sky-strip-in linear both !important;
      animation-timeline: scroll(root block) !important;
      animation-range: 0 8px !important;
    }
  }
}
.ch-screen[data-sky-head]:not(.ch-home) .ch-sky-band::after {
  content: '';
  position: absolute;
  inset-inline: 0;
  inset-block-end: 0;
  block-size: ${SKY_UNDER_HORIZON};
  border-start-start-radius: var(--ch-r-sheet);
  border-start-end-radius: var(--ch-r-sheet);
  background: var(--ch-bg);
}
.ch-screen.ch-grouped[data-sky-head]:not(.ch-home) .ch-sky-band::after {
  background: var(--ch-surface);
}
.ch-app.ch-grouped[data-theme='dark'][data-sky-head]:not(.ch-home) .ch-sky-band::after {
  background: var(--ch-bg);
}
.ch-screen[data-sky-head] .ch-screen-head {
  color: var(--ch-sky-text);
}
.ch-screen[data-sky-head] .ch-screen-head .ch-icon-btn {
  color: var(--ch-sky-text);
}
.ch-screen[data-sky-head] .ch-screen-head .ch-icon-btn:focus-visible {
  outline-color: var(--ch-sky-text);
}
`;
