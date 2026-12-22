// The calendar home's own styles (spec §7.1 Layout, §7.2; the approved layout A): the
// header, the banners, the send and menu sheets' options and the holiday cells. The tokens
// are APP_THEME_CSS's (components/app-ui/theme.ts, on .ch-app), the frame and the parts
// every screen shares are APP_SCREEN_CSS's (components/app-ui/screen.ts), and the home's
// root carries all three classes: .ch-app .ch-screen .ch-home.
//
// - Logical properties only; nothing under 11 px; every tap at least 44 px; no hover
//   styles (touch only). The header sits in the frame's document-level scroll.
// - The header's day keeps at least 120 px beside the buttons (narrower, a long date such as "יום רביעי, 30 בספטמבר"
//   wraps in three lines). The gaps narrow with the header's width instead of switching at a phone's size (owner
//   2026-12-06: wider phones get the airier header, narrower ones a tighter one): the gap between the buttons runs from 4
//   to 8 px and the gap between the day and the buttons from 8 to 12 px, each its least plus a quarter of --ch-head-ease,
//   which grows from 0 px at a 348 px header to 16 px at 364 px (100cqi, the header's wrapper .ch-home-top being the
//   container). So between 348 and 364 px the gaps take exactly what the day's 120 px leave beside four buttons
//   (16 + 16 + 4 × 44 + 120 + 8 + 3 × 4 = 348), and from 364 px they are the 8 and 12 px of before. The usual three
//   buttons (the + for who can add, Send, the menu) stay beside the day from a 320 px phone. With four (the zmanim clock for
//   the Jewish calendar) below 348 px two columns cannot fit, so the buttons drop to a row of their own under the day, at
//   the end, and the container query gives the gaps back their 8 and 12 px there. That wrap is the side column's
//   (.ch-head-side holds the buttons and, under them, the weather block, which is never wider than the buttons' row). The
//   weather block takes the side column's width and adds nothing to it: inline-size: 0 makes its own width count as
//   nothing when the column is sized (so the buttons alone set it, 140 to 148 px with three, 188 to 200 px with four), and
//   min-inline-size: 100% then stretches it to the column's width. Inside, the place line cuts with an ellipsis and the days strip drops the days that do not fit
//   (it wraps them to a second line its fixed height hides), the later days first: about three days beside four
//   buttons, two beside three, and none beside two (no event or reminder kind, or no Jewish calendar: 96 px leave the
//   strip under 38 px). A wrapped line always keeps its first item, so the strip starts with an empty zero-width one
//   (::before): without it the first day would stay on the line, spilling past the strip's start edge.
// - With four buttons under 348 px (a narrow phone, or a 375 px one in Display Zoom at 320) the buttons take a row of their
//   own, and the half-empty rows beside the day and under the buttons gave events about 300 of 580 px (owner 2026-12-08). There
//   the header's text column is a grid of the whole width: the day and its Hebrew date beside the weather's corner (.ch-head-now:
//   the temperature now over today's low-high, a button that opens the forecast), the other lines under them, and no zman lines
//   (the clock opens them) and no block under the buttons (the place and the days are in the forecast). The header goes from
//   about 277 to about 153 px. The header says how many buttons it shows (data-buttons), so the rule reads the count, not a
//   guess from the width.
// - The header's Hebrew date, this week's parasha (and special Shabbat) and the countdown share a
//   line, joined by dots (.ch-head-line, each part after the date is a .ch-head-next). When
//   they don't fit, a part starts the next line and its dot falls before the line's
//   start, clipped by overflow: clip: no stray dot.
// - Each zman line is running text, not a wrapping flex row (owner 2026-11-29): a flex row wraps whole items, so beside
//   four buttons a name wider than the text column ("סוף זמן קריאת שמע (גר״א)", 161 px, in a column of 131 to 186 px on a
//   phone) took a line of its own and its time a third. The time touches the name in the markup, so it stays after the
//   name's last word; a long name takes two lines, never a line of time alone.
// - The holiday cells (.ch-day-holiday) come first, ahead of the header's rules, as they
//   were ahead of them when the theme held them: a header line that is also a holiday cell
//   keeps the same winner.
// - The sky (spec 2026-12-21-sky-revamp-design.md §5, §6.2): the header and the tab bar sit on the home's band, and the
//   sky's ink decides every colour on it. While the band reaches under them (the root's data-sky-head, the header's height
//   published) and the client knows the sky (data-sky-ink), the wrapper (.ch-home-top) points the page's colour tokens at
//   the sky's (--ch-sky-*, components/app-ui/sky-css.ts): the text and the accent at the sky's text, the quiet lines at its
//   second text, the grounds (the round buttons, the tab bar's track, the placeholders) at its translucent round, and the
//   filled ones (the Add button, the selected tab) at its filled ink. So the rules below read the page's tokens and are on
//   the sky's ink there, and on the page's ground (before the sky is known) they are as before. The header's buttons are
//   round (44 px), the Add one filled. smoke-sun-layer holds every colour these rules read to the ones the sky remaps, and
//   the text on the round grounds at 4.5:1 at every minute.

import { SHORT_UPRIGHT_QUERY } from '@/src/lib/calendar-view/month-layout';

export const HOME_SHELL_CSS = `
.ch-day-holiday {
  color: var(--ch-muted);
}
.ch-day-holiday.is-chag {
  color: var(--ch-accent);
}
.ch-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  /* The gaps' ease (see the note at the top): 0 px where the header is 348 px wide or narrower, up to 16 px at 364 px. */
  --ch-head-ease: clamp(0px, 100cqi - 348px, 16px);
  column-gap: calc(8px + var(--ch-head-ease) / 4);
  row-gap: 12px;
  padding: 16px 16px 12px;
}
.ch-head-text {
  flex: 1 1 120px;
  /* Never narrower than its longest word (Russian's "Воскресенье," is wider than 120 px at 22 px): the buttons wrap
     instead of the word running into them. The one-line headers below shrink it to 0, cutting with an ellipsis. */
  min-inline-size: min-content;
}
.ch-head-title {
  margin: 0;
  font-size: 22px;
  font-weight: 600;
  line-height: 1.25;
}
/* Rubik is wider than the system font it replaced, and the weekdays are the title's longest words: each language is drawn
   the least tighter that keeps the header's height (spec 2026-12-21 §5; scripts/smoke-title-fit.ts measures every day of a
   year at every width). English's "Wednesday," (129 px at 22 px) fits the 120 px the day keeps beside four buttons from
   348 px and beside three from 320 px. Russian's "Понедельник," (155 px) fits the 146 px a 390 px phone leaves beside
   four; its two long weekdays fit no 120 px column in any font (the system font drew them at about 147 and 143 px), so
   narrower they put four buttons on a row of their own, as before. Hebrew needs nothing. */
.ch-head-title:lang(en) {
  letter-spacing: -0.045em;
}
.ch-head-title:lang(ru) {
  letter-spacing: -0.04em;
}
.ch-head-title::first-letter,
.ch-head-short::first-letter {
  text-transform: uppercase;
}
.ch-head-short {
  display: none;
}
.ch-head-sub {
  margin: 2px 0 0;
  font-size: 14px;
  color: var(--ch-muted);
}
.ch-head-line {
  display: flex;
  flex-wrap: wrap;
  column-gap: 1em;
  overflow: clip;
}
.ch-head-next {
  position: relative;
  margin-inline-start: -1em;
  padding-inline-start: 1em;
}
.ch-head-next::before {
  content: '·';
  content: '·' / '';
  position: absolute;
  inset-inline-start: 0;
  inline-size: 1em;
  text-align: center;
}
.ch-head-zone {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--ch-muted);
}
.ch-head-zman {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  row-gap: 2px;
  max-inline-size: 100%;
  min-height: 44px;
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  font-family: inherit;
  font-size: 14px;
  line-height: inherit;
  color: var(--ch-muted);
  text-align: start;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.ch-head-zman-row {
  display: block;
  max-inline-size: 100%;
}
.ch-head-zman-name {
  margin-inline-end: 0.4em;
}
.ch-head-zman-time {
  font-variant-numeric: tabular-nums;
}
.ch-head-zman-row.is-next .ch-head-zman-time {
  color: var(--ch-text);
  font-weight: 600;
}
.ch-head-zman-row.is-key .ch-head-zman-time {
  color: var(--ch-accent);
}
.ch-head-zman:focus-visible {
  outline: 2px solid var(--ch-accent);
  outline-offset: 2px;
  border-radius: 6px;
}
.ch-head-ghost {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-block-start: 4px;
}
.ch-head-ghost-title,
.ch-head-ghost-sub {
  display: block;
  border-radius: 8px;
  background: var(--ch-surface);
  animation: ch-pulse 1.4s ease-in-out infinite;
}
.ch-head-ghost-title {
  block-size: 22px;
  inline-size: 70%;
}
.ch-head-ghost-sub {
  block-size: 14px;
  inline-size: 40%;
}
.ch-head-side {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: flex-end;
  gap: 10px;
  margin-inline-start: auto;
}
.ch-head-buttons {
  display: flex;
  gap: calc(4px + var(--ch-head-ease) / 4);
}
.ch-head-buttons .ch-icon-btn {
  border-radius: 50%;
}
.ch-head-buttons .ch-head-add {
  background: var(--ch-button);
  color: var(--ch-button-text);
}
.ch-screen.ch-home[data-sky-head][data-sky-ink] .ch-home-top {
  --ch-text: var(--ch-sky-text);
  --ch-muted: var(--ch-sky-text2);
  --ch-hint: var(--ch-sky-text2);
  --ch-accent: var(--ch-sky-text);
  --ch-surface: var(--ch-sky-round);
  --ch-accent-soft: var(--ch-sky-round);
  --ch-button: var(--ch-sky-plus-bg);
  --ch-button-text: var(--ch-sky-plus-fg);
  --ch-tab-track: var(--ch-sky-round);
  --ch-tab-on: var(--ch-sky-plus-bg);
  --ch-tab-on-text: var(--ch-sky-plus-fg);
  --ch-tab-shadow: none;
  color: var(--ch-sky-text);
}
@container (inline-size < 348px) {
  .ch-head {
    column-gap: 12px;
  }
  .ch-head-buttons {
    gap: 8px;
  }
}
.ch-head-weather,
.ch-head-weather-ghost {
  display: flex;
  flex-direction: column;
  /* Takes the side column's width and adds nothing to it (see the note at the top): its own width counts as 0 when the
     column is sized, and the minimum then stretches it to the column's width. */
  inline-size: 0;
  min-inline-size: 100%;
  font-variant-numeric: tabular-nums;
}
.ch-head-weather {
  gap: 4px;
}
button.ch-head-weather {
  /* The block as the button that opens the full forecast: no look of its own (the header's look is unchanged), a 44 px
     target at least, and a visible focus. */
  align-items: stretch;
  min-block-size: 44px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: none;
  color: inherit;
  font-family: inherit;
  line-height: inherit;
  text-align: start;
  cursor: pointer;
}
button.ch-head-weather:focus-visible {
  outline: 2px solid var(--ch-accent);
  outline-offset: 2px;
}
.ch-head-weather-warn {
  /* A sharav or a dust storm today or tomorrow, part of the forecast: the block's muted words, the icon in the accent. The
     text wraps inside the column, which it never widens (the block's inline-size: 0). */
  display: flex;
  align-items: flex-start;
  gap: 4px;
  font-size: 13px;
  line-height: 1.3;
  color: var(--ch-muted);
}
.ch-head-weather-warn svg {
  flex: none;
  margin-block-start: 2px;
  color: var(--ch-accent);
}
.ch-head-weather-place {
  display: flex;
  align-items: center;
  gap: 4px;
  min-inline-size: 0;
  font-size: 13px;
  line-height: 1.25;
  color: var(--ch-muted);
}
.ch-head-weather-place svg {
  flex: none;
}
.ch-head-weather-place bdi {
  min-inline-size: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.ch-head-weather-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.ch-head-weather-today {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: flex-start;
}
.ch-head-weather-now {
  /* The icon is left of the number in every language (the numbers read left to right): the row does not mirror in Hebrew. */
  direction: ltr;
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--ch-text);
  font-size: 22px;
  font-weight: 600;
  line-height: 1.25;
}
.ch-head-weather-now svg {
  flex: none;
  color: var(--ch-muted);
}
.ch-head-weather-range {
  /* Today's low-high with today's small icon left of the numbers in every language, as the temperature's row. */
  direction: ltr;
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 14px;
  color: var(--ch-muted);
}
.ch-head-weather-range svg {
  flex: none;
  color: var(--ch-muted);
}
.ch-head-weather-days {
  /* As many days as fit: a day that does not fit wraps to a second line the fixed height hides, so the later days drop first. */
  display: flex;
  flex: 1 1 0;
  flex-wrap: wrap;
  justify-content: flex-end;
  column-gap: 8px;
  min-width: 0;
  block-size: 52px;
  overflow: hidden;
}
.ch-head-weather-days::before {
  /* A wrapping line always keeps its first item, so with no room for even one column that day would stay on the first line
     and spill past the strip's start edge. This empty first item (0 wide, with the column gap after it) makes the first
     day need 8 + 30 px like any other, so it wraps to the hidden line when it does not fit. It is a column tall: alone on
     the first line it still gives that line a column's height, so the second line starts below the strip, where it is hidden. */
  content: '';
  flex: none;
  inline-size: 0;
  block-size: 52px;
}
.ch-head-weather-day {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  inline-size: 30px;
  block-size: 52px;
  line-height: 16px;
}
.ch-head-weather-day-name {
  font-size: 12px;
  color: var(--ch-muted);
}
.ch-head-weather-day svg {
  flex: none;
  color: var(--ch-muted);
}
.ch-head-weather-day-high {
  font-size: 13px;
  color: var(--ch-text);
}
.ch-head-weather-ghost {
  align-items: flex-end;
  gap: 8px;
  padding-block-start: 4px;
}
.ch-head-weather-ghost-place,
.ch-head-weather-ghost-now,
.ch-head-weather-ghost-range {
  display: block;
  border-radius: 8px;
  background: var(--ch-surface);
  animation: ch-pulse 1.4s ease-in-out infinite;
}
.ch-head-weather-ghost-place {
  block-size: 13px;
  inline-size: 90px;
}
.ch-head-weather-ghost-now {
  block-size: 22px;
  inline-size: 64px;
}
.ch-head-weather-ghost-range {
  block-size: 14px;
  inline-size: 48px;
}
.ch-head-now,
.ch-head-now-ghost,
.ch-head-now-warns {
  display: none;
}
.ch-head-now {
  /* The narrow header's weather (owner 2026-12-08): the temperature now over today's low-high, at the end edge beside the
     day and its Hebrew date, shown only by the container query below. */
  flex-direction: column;
  align-items: flex-end;
  align-self: start;
  font-variant-numeric: tabular-nums;
}
button.ch-head-now {
  min-block-size: 44px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: none;
  color: inherit;
  font-family: inherit;
  line-height: inherit;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
button.ch-head-now:focus-visible {
  outline: 2px solid var(--ch-accent);
  outline-offset: 2px;
}
.ch-head-now-ghost {
  flex-direction: column;
  align-items: flex-end;
  align-self: start;
  gap: 6px;
  padding-block-start: 4px;
}
.ch-head-now-warns {
  flex-direction: column;
  gap: 2px;
  margin-block-start: 4px;
}
@container (inline-size < 348px) {
  /* Four buttons under 348 px take a row of their own (the note at the top), so the day's lines have the whole width (owner
     2026-12-08): the weather's corner sits beside the day and its Hebrew date, its warning lines under the day's lines, and
     the zman lines and the block under the buttons go (the clock and the corner open them). The Month's one-line header on
     a short phone comes later, with the same weight, and wins. */
  .ch-head[data-buttons="4"] .ch-head-text {
    flex-basis: 100%;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    column-gap: 8px;
  }
  .ch-head[data-buttons="4"] .ch-head-text > * {
    grid-column: 1 / -1;
  }
  .ch-head[data-buttons="4"] .ch-head-title,
  .ch-head[data-buttons="4"] .ch-head-ghost {
    grid-column: 1;
    grid-row: 1;
  }
  .ch-head[data-buttons="4"] .ch-head-line {
    grid-column: 1;
    grid-row: 2;
  }
  .ch-head[data-buttons="4"] .ch-head-now,
  .ch-head[data-buttons="4"] .ch-head-now-ghost {
    display: flex;
    grid-column: 2;
    grid-row: 1 / span 2;
  }
  .ch-head[data-buttons="4"] .ch-head-now-warns {
    display: flex;
  }
  .ch-head[data-buttons="4"] .ch-head-zman,
  .ch-head[data-buttons="4"] .ch-head-weather,
  .ch-head[data-buttons="4"] .ch-head-weather-ghost {
    display: none;
  }
}
.ch-banners {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 4px 16px 0;
}
.ch-banner {
  display: flex;
  align-items: center;
  gap: 12px;
  inline-size: 100%;
  min-height: 56px;
  margin: 0;
  padding: 10px 14px;
  border: 0;
  border-radius: var(--ch-r-card);
  background: var(--ch-surface);
  color: var(--ch-text);
  font-family: inherit;
  font-size: 15px;
  text-align: start;
  text-decoration: none;
  cursor: pointer;
  touch-action: manipulation;
}
.ch-banner-accent,
.ch-banner-telegram {
  background: var(--ch-accent-soft);
}
.ch-banner-icon {
  flex: none;
  inline-size: 22px;
  block-size: 22px;
  color: var(--ch-accent);
}
.ch-banner-warn .ch-banner-icon {
  color: var(--ch-danger);
}
.ch-banner-text {
  display: block;
  flex: 1;
  min-width: 0;
}
.ch-banner-title {
  display: block;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.3;
}
.ch-banner-body {
  display: block;
  margin-block-start: 2px;
  font-size: 13px;
  line-height: 1.35;
  color: var(--ch-muted);
}
.ch-banner-action {
  flex: none;
  max-inline-size: 40%;
  font-size: 14px;
  font-weight: 600;
  color: var(--ch-accent);
  text-align: end;
}
.ch-banner-chevron {
  flex: none;
  inline-size: 18px;
  block-size: 18px;
  color: var(--ch-muted);
}
/* Connect Telegram (6c-1): the banner holds its own button and the close, so the banner itself is no button */
.ch-banner-split {
  gap: 0;
  padding: 0;
  cursor: default;
}
.ch-banner-main {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 12px;
  min-inline-size: 0;
  min-height: 56px;
  margin: 0;
  padding-block: 10px;
  padding-inline: 14px 4px;
  border: 0;
  border-radius: var(--ch-r-card);
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 15px;
  text-align: start;
  cursor: pointer;
  touch-action: manipulation;
}
.ch-banner-main:disabled {
  cursor: default;
}
.ch-banner-close {
  flex: none;
  display: grid;
  place-items: center;
  inline-size: 44px;
  block-size: 44px;
  margin-inline-end: 6px;
  padding: 0;
  border: 0;
  border-radius: var(--ch-r-band);
  background: transparent;
  color: var(--ch-muted);
  cursor: pointer;
  touch-action: manipulation;
}
.ch-banner-close svg {
  inline-size: 18px;
  block-size: 18px;
}
.ch-banner-line {
  margin: 0;
  padding-inline: 14px;
  font-size: 13px;
  line-height: 1.35;
  color: var(--ch-muted);
}
.ch-banner-line.is-problem {
  color: var(--ch-danger);
}
/* Get reminders on this device (6c-2): the icon, the words and the close on top, the iPhone steps under them, and the two
   actions (Turn on, Connect Telegram) in a row that wraps on a narrow phone */
.ch-banner-push {
  flex-direction: column;
  align-items: stretch;
  gap: 0;
  padding: 0;
  cursor: default;
}
.ch-banner-push-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-block-start: 10px;
  padding-inline-start: 14px;
}
.ch-banner-steps {
  margin: 6px 0 0;
  padding-inline: 34px 14px;
  font-size: 13px;
  line-height: 1.35;
  color: var(--ch-muted);
}
.ch-banner-steps li {
  margin-block: 2px;
  overflow-wrap: anywhere;
}
.ch-banner-push-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 14px 10px;
}
.ch-banner-push-actions .ch-btn {
  font-size: 14px;
  font-weight: 600;
}
.ch-options {
  list-style: none;
  margin: 0;
  padding: 0;
}
.ch-option-li {
  border-block-end: 1px solid var(--ch-separator);
}
.ch-option-li:last-child {
  border-block-end: 0;
}
.ch-option {
  display: flex;
  align-items: center;
  gap: 14px;
  inline-size: 100%;
  min-height: 60px;
  margin: 0;
  padding: 8px 0;
  border: 0;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 16px;
  text-align: start;
  cursor: pointer;
  touch-action: manipulation;
}
.ch-option[aria-disabled='true'] {
  opacity: 0.55;
  cursor: default;
}
.ch-option-compact {
  min-height: 52px;
  padding: 4px 0;
}
.ch-option-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  inline-size: 40px;
  block-size: 40px;
  border-radius: var(--ch-r-band);
  background: var(--ch-surface);
  color: var(--ch-accent);
}
.ch-option-icon svg {
  inline-size: 22px;
  block-size: 22px;
}
.ch-option-icon-sm {
  inline-size: 34px;
  block-size: 34px;
  border-radius: 10px;
}
.ch-option-icon-sm svg {
  inline-size: 19px;
  block-size: 19px;
}
.ch-option-text {
  display: block;
  flex: 1;
  min-width: 0;
}
.ch-option-title {
  display: block;
  font-size: 16px;
  line-height: 1.3;
}
.ch-option-hint {
  display: block;
  margin-block-start: 2px;
  font-size: 13px;
  color: var(--ch-muted);
}
.ch-send-result {
  margin: 12px 0 0;
  padding: 10px 12px;
  border-radius: var(--ch-r-band);
  background: var(--ch-surface);
  font-size: 14px;
}
.ch-send-result.is-problem {
  color: var(--ch-danger);
}
.ch-send-signin {
  inline-size: 100%;
  margin-block-start: 12px;
}
@keyframes ch-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.55; }
}
/* A short phone held upright, on the Month tab (owner 2026-11-26): the header is one line, the day's short form over
   the Hebrew date beside the buttons, so the Month's day list keeps its room (a 375 x 667 phone: about 76 px of list
   with the full header, 124 with this one). The day shows its weekday only where the text column has 140 px (a
   container query: the widest short form, "שלישי 28 בספט׳", is about 122 px), else the date alone (at most about 73 px,
   so it fits beside four buttons on a 320 px phone): a cut never lands on the day's number, which in Hebrew would read
   as another day. The Hebrew date's line is cut with an ellipsis where it has no room. So the header is the buttons'
   44 px and 6 above and below; the loading placeholder fits in that too. The long day stays the heading for screen readers; the holiday, the zman lines, the parasha and
   countdown and the weather go, as on a phone held sideways. */
@media ${SHORT_UPRIGHT_QUERY} {
  .ch-home-top.is-month .ch-head {
    flex-wrap: nowrap;
    align-items: center;
    gap: 12px;
    padding: 6px 16px;
  }
  .ch-home-top.is-month .ch-head-text {
    display: block;
    flex: 1 1 0;
    min-inline-size: 0;
    container-type: inline-size;
  }
  .ch-home-top.is-month .ch-head-short {
    display: block;
    margin: 0;
    font-size: 17px;
    font-weight: 600;
    line-height: 1.25;
    white-space: nowrap;
    overflow: clip;
    text-overflow: ellipsis;
  }
  .ch-home-top.is-month .ch-head-short-day {
    display: none;
  }
  @container (inline-size >= 140px) {
    .ch-home-top.is-month .ch-head-short-day {
      display: inline;
    }
    .ch-home-top.is-month .ch-head-short-date {
      display: none;
    }
  }
  .ch-home-top.is-month .ch-head-line {
    display: block;
    white-space: nowrap;
    overflow: clip;
    text-overflow: ellipsis;
  }
  .ch-home-top.is-month .ch-head-ghost {
    gap: 4px;
    padding-block-start: 0;
  }
  .ch-home-top.is-month .ch-head-title {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: clip;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .ch-home-top.is-month .ch-head-sub {
    margin: 0;
  }
  .ch-home-top.is-month .ch-day-holiday,
  .ch-home-top.is-month .ch-head-zman,
  .ch-home-top.is-month .ch-head-next,
  .ch-home-top.is-month .ch-head-weather,
  .ch-home-top.is-month .ch-head-weather-ghost,
  .ch-home-top.is-month .ch-head-now,
  .ch-home-top.is-month .ch-head-now-ghost,
  .ch-home-top.is-month .ch-head-now-warns {
    display: none;
  }
}
@media (max-height: 520px) and (orientation: landscape) {
  /* A short window (a phone held sideways): the header is one line, the date, the Hebrew date, the temperature and the
     buttons; the header's holiday line (only the header's: the day lists keep theirs), the zman lines, the parasha and
     countdown and the weather's place, range and days go. */
  .ch-head {
    flex-wrap: nowrap;
    align-items: center;
    gap: 12px;
    padding: 6px 16px;
  }
  .ch-head-text {
    display: flex;
    flex: 1 1 0;
    min-inline-size: 0;
    flex-wrap: wrap;
    align-items: baseline;
    column-gap: 12px;
  }
  .ch-head-title {
    font-size: 17px;
    line-height: 1.25;
    white-space: nowrap;
  }
  .ch-head-sub {
    margin: 0;
  }
  .ch-head-zone {
    flex-basis: 100%;
    margin: 0;
  }
  .ch-head .ch-day-holiday,
  .ch-head-zman,
  .ch-head-next,
  .ch-head-weather-place,
  .ch-head-weather-range,
  .ch-head-weather-days,
  .ch-head-weather-warn {
    display: none;
  }
  .ch-head-side {
    flex-direction: row-reverse;
    align-items: center;
    gap: 12px;
  }
  .ch-head-weather,
  .ch-head-weather-ghost {
    inline-size: auto;
    min-inline-size: 0;
  }
}
`;
