// The public site's one style sheet (spec 2026-10-28-public-website §5): the app's own colour values, light and dark
// from the device's setting in CSS alone (no script, so a server-rendered page never flashes), the app's font stack
// (Rubik, then the system stack: the sky revamp's palette and typeface, decision D1, with no sky; the (site) layout imports
// Rubik's weights from the app's own build), and the site's layout. Served as /site.css (app/site.css/route.ts), which the
// (site) layout links in <head>.
//
// - The colours are APP_TOKENS (components/app-ui/tokens.ts), the module the app's theme reads too, set as the app's own
//   --ch-* tokens on :root and again under prefers-color-scheme: dark. So the kit's parts the site uses (the menu's
//   BottomSheet, .ch-btn) and the hero's live app parts paint as they do in the app. The app's brand tokens
//   (--bg-white, --text-primary, --brand-primary-dark), which the theme's light block reads, are set too, for a .ch-app
//   scope on the page (the hero's demo).
// - The two start buttons are the brands' colours in shades that keep 4.5:1 under their white label (#0088cc and
//   #25D366 do not): --site-telegram and --site-whatsapp.
// - Logical properties only, so Hebrew needs no overrides; nothing under 13 px; every tap target at least 44 px; no
//   hover styles (nothing depends on a pointer); no horizontal overflow at 320 px, with nothing clipped to hide one.
// - Two motions on the whole site, the hero's (its own rules) and the sun on the zmanim circle, which moves only as the reader
//   scrolls, and the loading spinners (Near me's on the zmanim index, the
//   sign-in ways'); prefers-reduced-motion stops them all.
// - The kit's BottomSheet slides in, one motion more: on the site it just appears.
// - The sign-in pages (/signin, /signin/add-google, /signup: SIGNIN_CSS) draw Google's button in Google's own colours
//   (GOOGLE_BUTTON), as its branding rules ask, as tokens like the brands' start buttons.

import { createHash } from 'node:crypto';
import { APP_TOKENS } from '@/components/app-ui/tokens';
import { APP_FONT_STACK, APP_RADII, APP_THEME_CSS } from '@/components/app-ui/theme';
import { ZMANIM_SHEET_CSS } from '@/src/lib/calendar-view/zmanim-sheet-css';
import { SKY_INK } from '@/src/lib/sky/sky';

const L = APP_TOKENS.light;
const D = APP_TOKENS.dark;

/** The start buttons' brand shades (white label at 5.4:1 and 5.1:1; at least 3:1 against the dark page). */
export const BRAND = { telegram: '#1b6fa8', whatsapp: '#0b7d5e', onBrand: '#ffffff' } as const;

/**
 * "Continue with Google" in Google's own button colours (its Sign in with Google branding: the light and the dark
 * theme's fill, label and 1 px stroke), so the button reads as Google's in both. Read by smoke-signin-page as they are.
 */
export const GOOGLE_BUTTON = {
  light: { bg: '#ffffff', text: '#1f1f1f', border: '#747775' },
  dark: { bg: '#131314', text: '#e3e3e3', border: '#8e918f' },
} as const;

/** The site's colours, light and dark, as the app's token names. Read by the contrast smoke as they are. */
export const SITE_PALETTE = {
  light: {
    '--ch-bg': L.bg,
    '--ch-text': L.text,
    '--ch-hint': L.hint,
    '--ch-muted': L.muted,
    '--ch-accent': L.accent,
    '--ch-surface': L.surface,
    '--ch-section': L.section,
    '--ch-separator': L.separator,
    '--ch-button': L.button,
    '--ch-button-text': L.buttonText,
    '--ch-card': L.card,
    '--ch-card-separator': L.cardSeparator,
    '--ch-outline': L.outline,
    '--ch-accent-soft': L.accentSoft,
    '--ch-chip-bg': L.chipBg,
    '--ch-chip-text': L.chipText,
    '--ch-danger': L.danger,
  },
  dark: {
    '--ch-bg': D.bg,
    '--ch-text': D.text,
    '--ch-hint': D.hint,
    '--ch-muted': D.muted,
    '--ch-accent': D.accent,
    '--ch-surface': D.surface,
    '--ch-section': D.section,
    '--ch-separator': D.separator,
    '--ch-button': D.button,
    '--ch-button-text': D.buttonText,
    '--ch-card': D.card,
    '--ch-card-separator': D.cardSeparator,
    '--ch-outline': D.outline,
    '--ch-accent-soft': D.accentSoft,
    '--ch-chip-bg': D.chipBg,
    '--ch-chip-text': D.chipText,
    '--ch-danger': D.danger,
  },
} as const;

const declarations = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join('\n');

const TOKENS_CSS = `
:root {
  --bg-white: ${L.bg};
  --text-primary: ${L.text};
  --brand-primary-dark: ${L.accent};
  --ch-scrim: ${L.scrim};
  --ch-sheet-shadow: ${L.sheetShadow};
  --site-telegram: ${BRAND.telegram};
  --site-whatsapp: ${BRAND.whatsapp};
  --site-on-brand: ${BRAND.onBrand};
  --site-google-bg: ${GOOGLE_BUTTON.light.bg};
  --site-google-text: ${GOOGLE_BUTTON.light.text};
  --site-google-border: ${GOOGLE_BUTTON.light.border};
  --site-shadow-bubble: 0 6px 20px rgba(43, 31, 69, 0.08);
  --site-shadow-phone: 0 18px 48px rgba(43, 31, 69, 0.14);
  --site-zman-ink: ${SKY_INK.day.text};
  --site-zman-ink-2: ${SKY_INK.day.text2};
  --site-zman-face: ${SKY_INK.night.text};
${APP_RADII}
${declarations(SITE_PALETTE.light)}
}
@media (prefers-color-scheme: dark) {
  :root {
    --ch-scrim: ${D.scrim};
    --ch-sheet-shadow: ${D.sheetShadow};
    --site-google-bg: ${GOOGLE_BUTTON.dark.bg};
    --site-google-text: ${GOOGLE_BUTTON.dark.text};
    --site-google-border: ${GOOGLE_BUTTON.dark.border};
${declarations(SITE_PALETTE.dark)}
  }
}
`;

const BASE_CSS = `
html:has(.site) {
  background-color: var(--ch-bg);
  color-scheme: light dark;
  /* The sticky header is 65 px: a jump to an anchor (#how, #start, /terms#cancel) and a focused element scrolled into
     view land below it, with room to spare (WCAG 2.4.11) */
  scroll-padding-block-start: 80px;
}
body {
  margin: 0;
}
.site,
.site-header,
.site-footer {
  color: var(--ch-text);
  font-family: ${APP_FONT_STACK};
  line-height: 1.55;
}
.site {
  min-height: 100vh;
  background: var(--ch-bg);
  font-size: 17px;
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
  -webkit-tap-highlight-color: transparent;
}
.site *,
.site *::before,
.site *::after {
  box-sizing: border-box;
}
/* The resets weigh nothing (:where), so any of the site's classes overrides them. */
:where(.site, .site-header, .site-footer) :where(h1, h2, h3, p, ul, ol, li, dl, dd, figure, blockquote) {
  margin: 0;
}
:where(.site, .site-header, .site-footer) :where(ul, ol) {
  padding: 0;
  list-style: none;
}
:where(.site, .site-header, .site-footer) :where(a) {
  color: inherit;
}
.site :focus-visible {
  outline: 2px solid var(--ch-accent);
  outline-offset: 2px;
}
.site-wrap {
  inline-size: 100%;
  max-inline-size: 1120px;
  margin-inline: auto;
  padding-inline: 16px;
}
@media (min-width: 720px) {
  .site-wrap {
    padding-inline: 32px;
  }
}
.site-icon {
  flex: none;
  inline-size: 20px;
  block-size: 20px;
}
`;

const CHROME_CSS = `
.site-header {
  position: sticky;
  inset-block-start: 0;
  z-index: 40;
  background: var(--ch-bg);
  border-block-end: 1px solid var(--ch-separator);
}
.site-header-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-block-size: 64px;
}
.site-logo {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-block-size: 44px;
  color: var(--ch-text);
  font-size: 20px;
  font-weight: 800;
  text-decoration: none;
}
.site-logo img {
  border-radius: 9px;
}
.site-nav {
  display: flex;
  gap: 2px;
  margin-inline-start: 20px;
}
.site-nav a {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
  padding-inline: 12px;
  border-radius: 10px;
  color: var(--ch-text);
  font-size: 16px;
  font-weight: 500;
  text-decoration: none;
}
.site-header-end {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-inline-start: auto;
}
.site-langs {
  display: flex;
  align-items: center;
  gap: 2px;
}
.site-langs a {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
  min-inline-size: 44px;
  padding-inline: 10px;
  border-radius: 10px;
  color: var(--ch-text);
  font-size: 15px;
  text-decoration: none;
}
.site-langs a[aria-current='true'] {
  background: var(--ch-surface);
  font-weight: 650;
}
.site-langs-icon {
  color: var(--ch-muted);
  margin-inline-end: 4px;
}
@media (max-width: 1029.98px) {
  .site-wide-only {
    display: none !important;
  }
}
@media (min-width: 1030px) {
  .site-phone-only {
    display: none !important;
  }
}
.site-jump {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
  padding-inline: 16px;
  border-radius: 12px;
  background: var(--ch-button);
  color: var(--ch-button-text);
  font-size: 16px;
  font-weight: 600;
  text-decoration: none;
}
.site-signin-header {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
  padding-inline: 12px;
  border-radius: 10px;
  color: var(--ch-text);
  font-size: 16px;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
}
.site-menu-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  inline-size: 44px;
  block-size: 44px;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: var(--ch-surface);
  color: var(--ch-text);
  font: inherit;
  cursor: pointer;
  touch-action: manipulation;
}
.site-menu-button svg {
  inline-size: 22px;
  block-size: 22px;
}
.site .ch-sheet {
  animation: none;
  font-size: 17px;
}
.site-menu-section + .site-menu-section {
  margin-block-start: 20px;
}
.site-menu-label {
  display: block;
  margin-block-end: 4px;
  color: var(--ch-muted);
  font-size: 14px;
  font-weight: 600;
}
.site-menu-list a {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-block-size: 52px;
  border-block-end: 1px solid var(--ch-separator);
  color: var(--ch-text);
  font-size: 18px;
  text-decoration: none;
}
.site-menu-list li:last-child a {
  border-block-end: 0;
}
.site-menu-list a[aria-current='true'] {
  font-weight: 650;
}
.site-menu-list svg {
  color: var(--ch-accent);
}
.site-starts {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}
.site-start {
  display: inline-flex;
  flex: 1 1 220px;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-block-size: 56px;
  padding-inline: 22px;
  border-radius: 14px;
  color: var(--site-on-brand);
  font-size: 18px;
  font-weight: 650;
  line-height: 1.2;
  text-align: center;
  text-decoration: none;
}
.site-start[data-channel='telegram'] {
  background: var(--site-telegram);
}
.site-start[data-channel='whatsapp'] {
  background: var(--site-whatsapp);
}
.site-start[data-channel='browser'] {
  background: var(--ch-bg);
  color: var(--ch-text);
  box-shadow: inset 0 0 0 1px var(--ch-outline);
}
.site-start[data-channel='browser'] svg {
  color: var(--ch-accent);
}
.site-start svg {
  flex: none;
  inline-size: 22px;
  block-size: 22px;
}
.site-starts-compact {
  flex-wrap: nowrap;
  gap: 8px;
}
.site-starts-compact .site-start {
  flex: none;
  gap: 8px;
  min-block-size: 44px;
  padding-inline: 14px;
  border-radius: 12px;
  font-size: 15px;
}
.site-starts-compact .site-start svg {
  inline-size: 18px;
  block-size: 18px;
}
/* The wide header (four links, the language switcher, Sign in, two buttons) is longest in Russian, and its row stops growing with
   the page's 1120 px: at the base spacing it needs 1173 px in Russian and 1115 in English and has 1056, so at every wide width it
   takes the tight spacing and no label wraps: smaller gaps and inline padding, the links at 15 px (the switcher's size), and no
   globe. Every tap target keeps its 44 px block size. So tightened it needs a window of 1029 px in Russian: the wide header starts at 1030. */
@media (min-width: 1030px) {
  .site-header-row {
    gap: 4px;
  }
  .site-nav {
    margin-inline-start: 4px;
  }
  .site-nav a {
    padding-inline: 6px;
    font-size: 15px;
    white-space: nowrap;
  }
  .site-header-end {
    gap: 2px;
  }
  .site-header .site-langs a {
    padding-inline: 4px;
  }
  .site-header .site-langs-icon {
    display: none;
  }
  .site-starts-compact .site-start {
    gap: 6px;
    padding-inline: 8px;
  }
  .site-signin-header {
    padding-inline: 6px;
    font-size: 15px;
  }
}
@media (max-width: 559.98px) {
  .site-starts:not(.site-starts-compact) {
    flex-direction: column;
  }
  .site-starts:not(.site-starts-compact) .site-start {
    flex: none;
    inline-size: 100%;
  }
}
.site-honest {
  max-inline-size: 48ch;
  margin-block-start: 12px;
  color: var(--ch-muted);
  font-size: 15px;
  line-height: 1.45;
}
.site-footer {
  margin-block-start: 0;
  padding-block: 40px 32px;
  border-block-start: 1px solid var(--ch-separator);
  background: var(--ch-surface);
  font-size: 15px;
}
.site-footer-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px 32px;
}
.site-footer-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0 4px;
  margin-inline: -10px;
}
.site-footer-links a {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
  padding-inline: 10px;
  color: var(--ch-text);
  text-decoration: none;
}
.site-footer .site-langs {
  flex-wrap: wrap;
  margin-block-start: 16px;
  margin-inline: -10px;
}
.site-footer .site-langs a[aria-current='true'] {
  background: var(--ch-bg);
}
.site-footer-meta {
  margin-block-start: 20px;
  color: var(--ch-muted);
}
.site-footer-meta p + p {
  margin-block-start: 2px;
}
.site-footer-sources {
  margin-block-start: 16px;
  color: var(--ch-muted);
  font-size: 13px;
  line-height: 1.5;
}
/* Its links stay inline, in the sentence, as .site-legal a and .site-article a do (a link inside a sentence is not a 44 px
   target: a block or a flex box would break the sentence into pieces) */
.site-footer-sources a {
  color: inherit;
  text-decoration: underline;
  text-underline-offset: 3px;
}
/* The Copernicus notice is English, so it is a block of its own, left to right and flush left in every language (its dir
   makes the default text-align: start the left edge, in the Hebrew page too) */
.site-footer-notice {
  display: block;
  margin-block-start: 8px;
}
`;


const LANDING_CSS = `
.site-h1 {
  font-size: 40px;
  font-weight: 800;
  line-height: 1.04;
  letter-spacing: -0.02em;
}
.site-h1-line {
  display: block;
}
.site-h2 {
  font-size: 28px;
  font-weight: 750;
  line-height: 1.15;
  letter-spacing: -0.015em;
}
.site-h3 {
  font-size: 19px;
  font-weight: 650;
  line-height: 1.3;
}
.site-h1:lang(he),
.site-h2:lang(he) {
  letter-spacing: 0;
}
.site-lead {
  max-inline-size: 40em;
  margin-block-start: 12px;
  color: var(--ch-muted);
  font-size: 18px;
}
.site-section {
  padding-block: 64px;
}
.site-band {
  background: var(--ch-surface);
}
.site-final {
  background: var(--ch-card);
}
.site-final .site-starts {
  max-inline-size: 640px;
  margin-block-start: 28px;
}
@media (min-width: 720px) {
  .site-h1 {
    font-size: 48px;
  }
  .site-h2 {
    font-size: 36px;
  }
  .site-section {
    padding-block: 96px;
  }
}
@media (min-width: 1000px) {
  .site-h1 {
    font-size: 58px;
  }
}
.site-hero {
  padding-block: 40px 64px;
}
.site-hero .site-h1 {
  max-inline-size: 22ch;
}
.site-hero-grid {
  display: grid;
  gap: 40px;
  margin-block-start: 24px;
}
.site-hero-text {
  max-inline-size: 36rem;
}
.site-hero-lead {
  margin-block-end: 28px;
  color: var(--ch-muted);
  font-size: 19px;
  line-height: 1.5;
}
@media (min-width: 720px) {
  .site-hero {
    padding-block: 64px 56px;
  }
  .site-hero + .site-section {
    padding-block-start: 48px;
  }
  .site-hero-lead {
    font-size: 21px;
  }
}
@media (min-width: 1000px) {
  .site-hero .site-h1 {
    max-inline-size: none;
  }
  .site-hero-grid {
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    gap: 56px;
    margin-block-start: 36px;
  }
  .site-hero .site-starts {
    flex-direction: column;
  }
  .site-hero .site-start {
    flex: none;
    inline-size: 100%;
  }
}
.site-demo {
  display: grid;
  gap: 20px;
  margin: 0;
}
.site-demo-chat {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-inline-size: 340px;
}
@media (min-width: 640px) {
  .site-demo {
    grid-template-columns: minmax(0, 270px) minmax(0, 320px);
    align-items: start;
    gap: 24px;
  }
  .site-demo-chat {
    margin-block-start: 32px;
  }
}
.site-bubble {
  padding: 10px 14px;
  border-radius: 18px;
  font-size: 15px;
  line-height: 1.45;
}
.site-bubble-out {
  align-self: flex-end;
  border-end-end-radius: 6px;
  background: var(--ch-accent-soft);
}
.site-bubble-in {
  border: 1px solid var(--ch-separator);
  border-end-start-radius: 6px;
  background: var(--ch-section);
  box-shadow: var(--site-shadow-bubble);
}
.site-voice {
  display: flex;
  align-items: center;
  gap: 10px;
  inline-size: 240px;
  max-inline-size: 100%;
}
.site-voice-play {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  inline-size: 36px;
  block-size: 36px;
  border-radius: 50%;
  background: var(--ch-button);
  color: var(--ch-button-text);
}
.site-voice-play svg {
  inline-size: 16px;
  block-size: 16px;
  margin-inline-start: 2px;
}
.site-voice-wave {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 2px;
  block-size: 28px;
}
.site-voice-wave span {
  flex: 1;
  max-inline-size: 3px;
  block-size: 30%;
  border-radius: 2px;
  background: var(--ch-accent);
}
.site-voice-wave span:nth-child(3n + 1) {
  block-size: 55%;
}
.site-voice-wave span:nth-child(4n + 2) {
  block-size: 85%;
}
.site-voice-wave span:nth-child(5n + 3) {
  block-size: 40%;
}
.site-voice-wave span:nth-child(7n) {
  block-size: 100%;
}
.site-voice-time {
  color: var(--ch-muted);
  font-size: 13px;
}
.site-card {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.site-card-title,
.site-card-event {
  font-weight: 700;
}
.site-card-event {
  margin-block: 8px 2px;
}
.site-card-line {
  display: flex;
  align-items: center;
  gap: 8px;
}
.site-card-icon {
  flex: none;
  inline-size: 16px;
  block-size: 16px;
  color: var(--ch-accent);
}
.site-card-from {
  margin-block-start: 8px;
  color: var(--ch-muted);
  font-size: 14px;
  font-style: italic;
}
.site-keys {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  margin-block-start: 6px;
}
.site-key {
  display: flex;
  align-items: center;
  justify-content: center;
  min-block-size: 40px;
  padding-inline: 8px;
  border-radius: 10px;
  background: var(--ch-accent-soft);
  color: var(--ch-accent);
  font-size: 15px;
  font-weight: 600;
  text-align: center;
}
.site-keys-ping {
  grid-template-columns: repeat(3, 1fr);
}
.site-key-wide {
  grid-column: 1 / -1;
}
.site-phone {
  overflow: hidden;
  inline-size: 100%;
  max-inline-size: 340px;
  border: 1px solid var(--ch-outline);
  border-radius: 28px;
  background: var(--ch-bg);
  box-shadow: var(--site-shadow-phone);
}
.site-phone-screen {
  padding-block: 8px;
}
.site-demo-app {
  background: var(--ch-bg);
}
.site-demo-dark {
  display: none;
}
@media (prefers-color-scheme: dark) {
  .site-demo-light {
    display: none;
  }
  .site-demo-dark {
    display: block;
  }
  .site-bubble-in {
    box-shadow: none;
  }
  .site-phone {
    box-shadow: none;
  }
}
.site-demo-app .ch-more {
  display: none;
}
.site-demo-app .ch-agenda {
  padding-block-end: 8px;
}
.site-demo-app .ch-days > .ch-day:first-child .ch-row-li:first-child {
  border-radius: 12px;
  background: var(--ch-accent-soft);
}
@keyframes site-rise {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@keyframes site-tap {
  0%,
  100% {
    background: var(--ch-accent-soft);
    color: var(--ch-accent);
  }
  50% {
    background: var(--ch-button);
    color: var(--ch-button-text);
  }
}
@media (prefers-reduced-motion: no-preference) {
  .site-demo-card {
    animation: site-rise 450ms cubic-bezier(0.2, 0.7, 0.2, 1) 600ms both;
  }
  .site-key-create {
    animation: site-tap 520ms ease-in-out 1500ms both;
  }
  .site-demo-app .ch-days > .ch-day:first-child .ch-row-li:first-child {
    animation: site-rise 500ms ease-out 2100ms both;
  }
}
.site-steps {
  display: grid;
  gap: 32px;
  margin-block-start: 40px;
}
@media (min-width: 860px) {
  .site-steps {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
.site-step p {
  margin-block-start: 8px;
  max-inline-size: 34em;
}
.site-step-number {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  inline-size: 40px;
  block-size: 40px;
  margin-block-end: 16px;
  border-radius: 50%;
  background: var(--ch-accent-soft);
  color: var(--ch-accent);
  font-size: 18px;
  font-weight: 700;
}
.site-note {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  max-inline-size: 44em;
  margin-block-start: 40px;
  color: var(--ch-muted);
  font-size: 16px;
}
.site-note .site-icon {
  margin-block-start: 2px;
  color: var(--ch-accent);
}
/* The day's zmanim in one circle (components/site/ZmanCircle.tsx): the words, and the screen's circle over its sky and land */
.site-zman {
  padding-block-start: 0;
}
.site-zman-grid {
  display: grid;
  gap: 32px;
  align-items: center;
}
.site-zman .site-h2 {
  text-wrap: balance;
}
.site-zman-open {
  display: inline-flex;
  align-items: center;
  min-block-size: 52px;
  margin-block-start: 24px;
  padding-inline: 24px;
  border-radius: 14px;
  background: var(--ch-button);
  color: var(--ch-button-text);
  font-size: 18px;
  font-weight: 650;
  text-decoration: none;
}
.site-zman-picture {
  /* The dial's size, and the horizon: the height the sun sets at (86 degrees from the top), a little over the dial's middle */
  --zman-dial: min(260px, 52vw);
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  grid-template-rows: 1fr auto 1fr;
  align-items: center;
  justify-items: center;
  gap: 6px;
  min-block-size: calc(var(--zman-dial) + 128px);
  padding: 16px 6px;
  /* clip, not hidden: hidden would make the picture the scroll container that the sun's view() timeline follows, and it never scrolls */
  overflow: clip;
  border: 1px solid var(--ch-outline);
  border-radius: 28px;
  background: var(--ch-bg);
  color: var(--ch-text);
  text-decoration: none;
  box-shadow: var(--site-shadow-phone);
}
.site-zman-picture::before {
  content: '';
  position: absolute;
  inset-inline: 0;
  inset-block: 0 calc(50% + var(--zman-dial) * 0.032);
  background: var(--zman-sky);
}
.site-zman-name {
  position: relative;
  color: var(--site-zman-ink);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.2;
  text-align: center;
}
.site-zman-top {
  grid-column: 1 / -1;
  align-self: end;
  /* Clear of the sun's rays as it goes by */
  margin-block-end: calc(var(--zman-dial) * 0.09);
}
.site-zman-rise,
.site-zman-set {
  /* Beside its dot, its last line over the horizon however many it takes */
  align-self: end;
  margin-block-end: calc(var(--zman-dial) * 0.532 + 8px);
}
.site-zman-rise {
  justify-self: end;
}
.site-zman-set {
  justify-self: start;
}
.site-zman-low {
  grid-column: 1 / -1;
  align-self: start;
  margin-block-start: calc(var(--zman-dial) * 0.05);
  color: var(--ch-text);
}
.site-zman-dial {
  position: relative;
  display: grid;
  inline-size: var(--zman-dial);
  block-size: var(--zman-dial);
}
.site-zman-dial > * {
  /* One over the other in their order (the mirrored ring is a layer of its own, and would cover the rest) */
  position: relative;
  grid-area: 1 / 1;
}
.site-zman-ring {
  border-radius: 50%;
  background: radial-gradient(circle closest-side, var(--site-zman-face) 94%, transparent 94.4%), var(--zman-ring);
}
/* The gradient goes clockwise: the mirror turns it over (the dots and the sun are placed mirrored) */
.is-mirrored .site-zman-ring {
  transform: scaleX(-1);
}
.site-zman-dots {
  inline-size: 100%;
  block-size: 100%;
  overflow: visible;
}
.site-zman-dot {
  fill: var(--site-zman-face);
  stroke: var(--site-zman-ink);
  stroke-width: 1.5;
}
.site-zman-arm {
  --zman-at: var(--zman-now);
  display: grid;
  justify-items: center;
  align-items: start;
  transform: rotate(var(--zman-at));
}
.site-zman-sun {
  inline-size: 21%;
  aspect-ratio: 1;
  margin-block-start: -9%;
  /* Its own rays stay upright on the way */
  transform: rotate(calc(-1 * var(--zman-at)));
}
.site-zman-sun svg {
  display: block;
  inline-size: 100%;
  block-size: 100%;
}
.site-zman-middle {
  display: flex;
  flex-direction: column;
  align-items: center;
  align-self: center;
  gap: 2px;
  color: var(--site-zman-ink);
}
.site-zman-word {
  font-size: 34px;
  font-weight: 750;
  line-height: 1.1;
}
.site-zman-address {
  color: var(--site-zman-ink-2);
  font-size: 14px;
  font-weight: 600;
}
@media (min-width: 360px) {
  .site-zman-name {
    font-size: 14px;
  }
}
@media (min-width: 390px) {
  .site-zman-name {
    font-size: 15px;
  }
}
@media (min-width: 860px) {
  .site-zman-grid {
    grid-template-columns: minmax(0, 5fr) minmax(0, 6fr);
    gap: 56px;
  }
  .site-zman-picture {
    --zman-dial: min(300px, 26vw);
    padding-inline: 12px;
  }
  .site-zman-name {
    font-size: 17px;
  }
  .site-zman-word {
    font-size: 44px;
  }
  .site-zman-address {
    font-size: 17px;
  }
}
@media (prefers-color-scheme: dark) {
  .site-zman-ring {
    background: radial-gradient(circle closest-side, var(--site-zman-face) 94%, transparent 94.4%), var(--zman-ring-dark);
  }
  .site-zman-picture {
    box-shadow: none;
  }
}
/* An angle, so that it can move between two (a plain custom property jumps) */
@property --zman-at {
  syntax: '<angle>';
  inherits: true;
  initial-value: 0deg;
}
@keyframes site-zman-day {
  from {
    --zman-at: var(--zman-from);
  }
}
@media (prefers-reduced-motion: no-preference) {
  @supports (animation-timeline: view()) {
    .site-zman-arm {
      animation: site-zman-day linear both;
      animation-timeline: view();
      animation-range: entry 80% cover 50%;
    }
  }
}
.site-groups {
  margin-block-start: 40px;
}
@media (min-width: 860px) {
  .site-groups {
    columns: 2;
    column-gap: 24px;
  }
}
.site-group {
  break-inside: avoid;
  margin-block-end: 24px;
  padding: 6px 20px 14px;
  border-radius: 18px;
  background: var(--ch-section);
}
.site-group-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-block: 14px 6px;
  font-size: 18px;
  font-weight: 700;
}
.site-tag {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--ch-accent-soft);
  color: var(--ch-accent);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
  vertical-align: 1px;
}
.site-list-row {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding-block: 12px;
  border-block-start: 1px solid var(--ch-separator);
  font-size: 16px;
  line-height: 1.45;
}
.site-list-row:first-child {
  border-block-start: 0;
}
.site-list-icon {
  margin-block-start: 1px;
  color: var(--ch-accent);
}
/* The Jewish calendar group's last row: a link to the public zmanim pages, the whole row tall */
.site-list-row-link {
  align-items: center;
  padding-block: 0;
}
.site-zm-circle {
  margin-block-start: 8px;
}
.site-list-link {
  display: inline-flex;
  align-items: center;
  min-block-size: 48px;
  padding-block: 8px;
  color: var(--ch-accent);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
}
/* What a group needs in Settings (the Jewish calendar's culture), under its list */
.site-group-note {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding-block: 12px 4px;
  border-block-start: 1px solid var(--ch-separator);
  color: var(--ch-muted);
  font-size: 15px;
  line-height: 1.45;
}
.site-group-note .site-icon {
  margin-block-start: 1px;
  color: var(--ch-accent);
}
.site-ping,
.site-ask {
  margin: 8px 0 6px;
}
.site-ask-chat {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  max-inline-size: 400px;
}
.site-ask .site-bubble-in {
  background: var(--ch-surface);
  border-color: transparent;
  box-shadow: none;
}
.site-ping-message {
  max-inline-size: 320px;
}
.site-ping .site-bubble-in {
  background: var(--ch-surface);
  border-color: transparent;
  box-shadow: none;
}
.site-ping-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
}
.site-ping-for {
  color: var(--ch-muted);
}
.site-ping-caption {
  margin-block-start: 10px;
  color: var(--ch-muted);
  font-size: 14px;
}
.site-table {
  inline-size: 100%;
  margin-block-start: 32px;
  border-collapse: collapse;
  font-size: 16px;
  line-height: 1.45;
}
.site-table th,
.site-table td {
  padding: 14px 12px;
  border-block-end: 1px solid var(--ch-separator);
  text-align: start;
  vertical-align: top;
}
.site-table thead th {
  color: var(--ch-muted);
  font-size: 15px;
  font-weight: 650;
}
.site-table th[scope='row'] {
  inline-size: 34%;
  font-weight: 600;
}
.site-cell {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.site-cell .site-icon {
  margin-block-start: 2px;
}
.site-cell-yes {
  color: var(--ch-accent);
}
.site-cell-no {
  color: var(--ch-muted);
}
@media (max-width: 719.98px) {
  .site-table thead {
    display: none;
  }
  .site-table,
  .site-table tbody,
  .site-table tr,
  .site-table th,
  .site-table td {
    display: block;
  }
  .site-table tr {
    padding-block: 14px;
    border-block-end: 1px solid var(--ch-separator);
  }
  .site-table th,
  .site-table td {
    padding: 0;
    border: 0;
  }
  .site-table th[scope='row'] {
    inline-size: auto;
    margin-block-end: 6px;
  }
  .site-table td {
    display: grid;
    grid-template-columns: 96px minmax(0, 1fr);
    gap: 8px;
    padding-block: 3px;
  }
  .site-table td::before {
    content: attr(data-channel);
    color: var(--ch-muted);
    font-size: 15px;
    font-weight: 600;
  }
}
.site-plans {
  display: grid;
  gap: 16px;
  margin-block-start: 32px;
}
@media (min-width: 860px) {
  .site-plans {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 20px;
  }
}
.site-plan {
  padding: 24px;
  border: 1px solid var(--ch-separator);
  border-radius: 20px;
  background: var(--ch-section);
}
.site-plan.is-top {
  border: 2px solid var(--ch-accent);
}
.site-plan-name {
  font-size: 21px;
  font-weight: 750;
}
.site-plan-price {
  margin-block: 4px 18px;
  color: var(--ch-muted);
  font-size: 17px;
  font-weight: 600;
}
.site-plan-bullets {
  display: grid;
  gap: 10px;
  font-size: 16px;
  line-height: 1.45;
}
.site-plan-bullets li,
.site-plan-notes li {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}
.site-plan-check {
  margin-block-start: 1px;
  color: var(--ch-accent);
}
.site-plans-all {
  max-inline-size: 44em;
  margin-block-start: 28px;
  font-size: 16px;
}
.site-plan-notes {
  display: grid;
  gap: 8px;
  margin-block-start: 16px;
  color: var(--ch-muted);
  font-size: 15px;
}
.site-plan-notes .site-icon {
  inline-size: 18px;
  block-size: 18px;
  margin-block-start: 2px;
}
.site-cancel {
  margin-block-start: 20px;
}
.site-cancel-link {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
  color: var(--ch-accent);
  font-size: 16px;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.site-cancel-ways {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 24px;
  color: var(--ch-muted);
  font-size: 15px;
}
.site-cancel-ways a {
  color: inherit;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.site-founder {
  margin: 32px 0 0;
}
.site-founder blockquote {
  max-inline-size: 36em;
  padding-inline-start: 20px;
  border-inline-start: 3px solid var(--ch-accent);
}
.site-founder blockquote p {
  font-size: 21px;
  font-weight: 500;
  line-height: 1.5;
}
.site-founder figcaption {
  margin-block-start: 16px;
  padding-inline-start: 23px;
  color: var(--ch-muted);
  font-size: 16px;
}
@media (min-width: 720px) {
  .site-founder blockquote p {
    font-size: 24px;
  }
}
.site-more {
  margin-block-start: 20px;
  padding-inline-start: 23px;
}
.site-more a {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
  color: var(--ch-accent);
  font-size: 17px;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
}
`;


const PAGES_CSS = `
.site-page-main {
  padding-block-start: 40px;
}
.site-narrow {
  max-inline-size: 760px;
}
.site-page-title {
  font-size: 36px;
  /* A word longer than a phone's line (Russian's "конфиденциальности" at 320 px) breaks, hyphenated where the browser can */
  overflow-wrap: break-word;
  hyphens: auto;
}
@media (min-width: 720px) {
  .site-page-main {
    padding-block-start: 64px;
  }
  .site-page-title {
    font-size: 44px;
  }
}
.site-back a {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
  margin-block-end: 8px;
  color: var(--ch-accent);
  font-weight: 600;
  text-decoration: none;
}
.site-byline {
  margin-block-start: 12px;
  color: var(--ch-muted);
  font-size: 15px;
}
.site-posts {
  display: grid;
  gap: 16px;
  margin-block-start: 32px;
}
.site-post-card {
  padding: 20px 24px;
  border-radius: 18px;
  background: var(--ch-surface);
}
.site-post-card a {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
  text-decoration: none;
}
.site-post-card p {
  margin-block-start: 8px;
  color: var(--ch-muted);
  font-size: 16px;
}
.site-article {
  margin-block-start: 32px;
  font-size: 18px;
  line-height: 1.7;
}
.site-article h2 {
  margin-block: 40px 12px;
  font-size: 24px;
  font-weight: 700;
  line-height: 1.25;
}
.site-article h3 {
  margin-block: 32px 8px;
  font-size: 20px;
  font-weight: 650;
}
.site-article p,
.site-article ul,
.site-article ol {
  margin-block-end: 18px;
}
.site-article ul,
.site-article ol {
  padding-inline-start: 24px;
}
.site-article ul {
  list-style: disc;
}
.site-article ol {
  list-style: decimal;
}
.site-article li + li {
  margin-block-start: 6px;
}
.site-article a,
.site-legal a {
  color: var(--ch-accent);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.site-article strong {
  font-weight: 650;
}
.site-article blockquote {
  margin-block: 24px;
  padding-inline-start: 20px;
  border-inline-start: 3px solid var(--ch-accent);
  color: var(--ch-muted);
}
.site-article hr {
  margin-block: 40px;
  border: 0;
  border-block-start: 1px solid var(--ch-separator);
}
.site-cta {
  margin-block-start: 48px;
  padding: 28px 24px;
  border-radius: 20px;
  background: var(--ch-card);
}
.site-cta-text {
  margin-block: 8px 20px;
  color: var(--ch-muted);
}
.site-legal-section {
  margin-block-start: 40px;
}
.site-legal-section p,
.site-legal-list {
  margin-block-start: 12px;
}
.site-legal-h3 {
  margin-block-start: 28px;
  font-size: 17px;
  font-weight: 700;
  line-height: 1.35;
}
.site-legal strong {
  font-weight: 650;
}
.site-legal code {
  padding: 1px 6px;
  border-radius: 6px;
  background: var(--ch-surface);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 15px;
}
.site-legal-missing {
  color: var(--ch-muted);
}
.site-legal-list {
  display: grid;
  gap: 8px;
  padding-inline-start: 24px;
}
.site-legal .site-legal-list {
  list-style: disc;
}
.site-legal .site-legal-list .site-legal-list {
  margin-block-start: 8px;
  gap: 6px;
  padding-inline-start: 22px;
  list-style: circle;
}
.site-legal-list li > p {
  margin-block-start: 10px;
}
.site-share-block {
  margin-block-start: 48px;
}
.site-pitches {
  display: grid;
  gap: 16px;
  margin-block-start: 20px;
}
.site-pitch {
  padding: 18px 20px;
  border-radius: 18px;
  background: var(--ch-surface);
}
.site-pitch-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-block-end: 8px;
}
.site-pitch-label,
.site-qr-label {
  color: var(--ch-muted);
  font-size: 15px;
  font-weight: 650;
}
.site-pitch p {
  font-size: 16px;
  line-height: 1.55;
}
.site-copy {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-block-size: 44px;
  min-inline-size: 44px;
  padding-inline: 14px;
  border: 0;
  border-radius: 12px;
  background: var(--ch-accent-soft);
  color: var(--ch-accent);
  font-family: inherit;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  touch-action: manipulation;
}
.site-copy svg {
  inline-size: 18px;
  block-size: 18px;
}
.site-qrs {
  display: grid;
  gap: 24px;
  margin-block-start: 24px;
}
@media (min-width: 640px) {
  .site-qrs {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
.site-qr {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}
.site-qr-code {
  padding: 12px;
  border-radius: 16px;
  background: var(--bg-white);
}
.site-qr-code canvas {
  display: block;
}
.site-share-link h2 {
  margin-block-end: 10px;
}
.site-link-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-block: 8px;
  padding-inline: 16px 8px;
  border-radius: 14px;
  background: var(--ch-surface);
}
.site-link-row code {
  flex: 1;
  min-inline-size: 0;
  overflow: hidden;
  color: var(--ch-accent);
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
`;

/**
 * The zmanim pages (spec 2026-10-30-public-zmanim §4, §6.3): a city's day card (the sun sheet's own rows and nav,
 * ZMANIM_SHEET_CSS, set on the page as a card), the community switch, the Shabbat and Yom Tov ahead, the month's table and
 * list, the note and the sources. Token colours only, logical properties, nothing under 13 px, every link 44 px.
 */
export const ZMANIM_PAGE_CSS = `
.site-zm-card {
  margin-block-start: 24px;
  padding: 8px 20px 20px;
  border-radius: 20px;
  background: var(--ch-card);
}
.site-zm-arrow {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  min-inline-size: 44px;
  border-radius: 12px;
  color: var(--ch-accent);
  text-decoration: none;
}
.site-zm-arrow svg {
  inline-size: 22px;
  block-size: 22px;
}
[dir='rtl'] .site-zm-arrow .ch-flip {
  transform: scaleX(-1);
}
.site-zm-today {
  text-align: center;
}
.site-zm-today a {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
  padding-inline: 12px;
  color: var(--ch-accent);
  font-size: 15px;
  font-weight: 600;
}
.site-zm-switch {
  display: flex;
  gap: 4px;
  margin-block-start: 12px;
  padding: 4px;
  border-radius: 14px;
  background: var(--ch-surface);
}
.site-zm-switch li {
  flex: 1;
  min-inline-size: 0;
}
.site-zm-switch a {
  display: flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  min-inline-size: 0;
  padding-inline: 6px;
  border-radius: 10px;
  color: var(--ch-text);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.2;
  overflow-wrap: anywhere;
  hyphens: auto;
  text-align: center;
  text-decoration: none;
}
.site-zm-switch a[aria-current='true'] {
  background: var(--ch-accent-soft);
  color: var(--ch-accent);
}
@media (max-width: 430px) {
  .site-zm-switch a {
    padding-inline: 3px;
    font-size: 14px;
  }
}
@media (max-width: 395px) {
  .site-zm-switch a {
    font-size: 13px;
  }
}
.site-zm-method {
  margin-block-start: 10px;
  color: var(--ch-muted);
  font-size: 15px;
  line-height: 1.45;
}
.site-zm-dash,
.site-zm-failed {
  margin-block-start: 12px;
  color: var(--ch-muted);
  font-size: 15px;
  line-height: 1.45;
}
.site-zm-section {
  margin-block-start: 48px;
}
.site-zm-window {
  margin-block-start: 16px;
  padding: 4px 20px 16px;
  border-radius: 18px;
  background: var(--ch-surface);
}
.site-zm-window .site-h3 {
  padding-block: 14px 2px;
}
.site-zm-wdate {
  margin-block-start: 10px;
  color: var(--ch-muted);
  font-size: 14px;
  font-weight: 600;
}
.site-zm-wday .ch-zl-rows {
  margin-block-start: 0;
}
.site-zm-month-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.site-zm-month-nav {
  display: flex;
  gap: 4px;
}
.site-zm-hmonths {
  margin-block-start: 4px;
  color: var(--ch-muted);
  font-size: 16px;
}
.site-zm-grid {
  inline-size: 100%;
  margin-block-start: 16px;
  border-collapse: separate;
  border-spacing: 2px;
  table-layout: fixed;
}
.site-zm-grid th {
  padding-block: 6px;
  color: var(--ch-muted);
  font-size: 13px;
  font-weight: 600;
  text-align: center;
}
.site-zm-grid td {
  padding: 0;
  vertical-align: top;
}
.site-zm-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  min-block-size: 56px;
  padding-block: 6px 4px;
  border-radius: 12px;
  color: var(--ch-text);
  text-decoration: none;
}
.site-zm-cell.is-out {
  color: var(--ch-muted);
}
.site-zm-cell.is-shown {
  background: var(--ch-accent-soft);
}
.site-zm-cell.is-today {
  box-shadow: inset 0 0 0 2px var(--ch-accent);
}
.site-zm-gday {
  font-size: 16px;
  font-weight: 600;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}
.site-zm-cell.is-yomtov .site-zm-gday {
  color: var(--ch-accent);
}
.site-zm-hday,
.site-zm-hmonth {
  max-inline-size: 100%;
  overflow: hidden;
  color: var(--ch-muted);
  font-size: 13px;
  line-height: 1.2;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.site-zm-mark {
  inline-size: 6px;
  block-size: 6px;
  margin-block-start: 2px;
  border-radius: 50%;
  background: var(--ch-muted);
}
.site-zm-cell.is-yomtov .site-zm-mark {
  background: var(--ch-accent);
}
.site-zm-sub {
  margin-block-start: 28px;
}
.site-zm-mlist {
  margin-block-start: 8px;
}
.site-zm-entry {
  padding-block: 12px;
  border-block-start: 1px solid var(--ch-separator);
}
.site-zm-entry:first-child {
  border-block-start: 0;
}
.site-zm-entry-date {
  font-size: 16px;
  font-weight: 650;
}
.site-zm-entry-hebrew {
  margin-inline-start: 8px;
  color: var(--ch-muted);
  font-weight: 400;
}
.site-zm-entry-names {
  margin-block-start: 2px;
  font-size: 16px;
}
.site-zm-entry .ch-zl-rows {
  margin-block-start: 4px;
}
.site-zm-note {
  margin-block-start: 40px;
  color: var(--ch-muted);
  font-size: 15px;
  line-height: 1.5;
}
.site-zm-sources {
  margin-block-start: 40px;
  color: var(--ch-muted);
  font-size: 14px;
}
.site-zm-sources ul {
  display: grid;
  gap: 6px;
  margin-block-start: 8px;
}
.site-zm-sources a {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
  color: var(--ch-accent);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.site-zm-near {
  margin-block-start: 32px;
  padding: 20px 24px;
  border-radius: 20px;
  background: var(--ch-card);
}
.site-zm-near-body {
  margin-block-start: 12px;
}
.site-zm-near-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-block-size: 48px;
  padding-inline: 18px;
  border: 0;
  border-radius: 14px;
  background: var(--ch-button);
  color: var(--ch-button-text);
  font-family: inherit;
  font-size: 16px;
  font-weight: 650;
  cursor: pointer;
  touch-action: manipulation;
}
.site-zm-near-button:disabled {
  cursor: progress;
}
.site-zm-near-privacy {
  margin-block-start: 10px;
  color: var(--ch-muted);
  font-size: 15px;
}
.site-zm-near-status p {
  margin-block-start: 12px;
  font-size: 16px;
}
.site-zm-near-status a {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
  color: var(--ch-accent);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.site-zm-near-list {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
}
.site-zm-countries {
  display: grid;
  gap: 16px;
  margin-block-start: 20px;
}
.site-zm-country {
  padding: 6px 20px 12px;
  border-radius: 18px;
  background: var(--ch-surface);
}
.site-zm-country .site-h3 {
  padding-block: 12px 4px;
}
.site-zm-cities {
  columns: 2;
  column-gap: 16px;
}
.site-zm-cities li {
  break-inside: avoid;
}
.site-zm-cities a {
  display: flex;
  align-items: center;
  min-block-size: 44px;
  color: var(--ch-text);
  text-decoration: none;
  overflow-wrap: anywhere;
}
@media (min-width: 720px) {
  .site-zm-countries {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .site-zm-country:first-child {
    grid-column: 1 / -1;
  }
  .site-zm-country:first-child .site-zm-cities {
    columns: 3;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .site-zm-spin {
    animation: site-zm-turn 900ms linear infinite;
  }
}
@keyframes site-zm-turn {
  to {
    transform: rotate(360deg);
  }
}
`;

/**
 * The sign-in pages (spec 2026-11-02-web-sign-in §3) and the sign-up page (spec 2026-11-03-web-sign-up §3.4): one
 * narrow column with a panel (the zmanim index's Near me card), three full-width ways (Telegram in its brand shade,
 * Google in Google's colours with its stroke, email on the page colour with an outline), the fields at 16 px and more
 * (no zoom on iOS) with a 3:1 edge, an error line in the danger colour, and text buttons for the way back. The sign-up
 * adds the proved address (the accent, set apart and wrapping anywhere, so a long one never widens a phone's page), the
 * consent line in the muted colour with its two links underlined, and the waiting line with its spinner. Token colours
 * only, logical properties, every target 44 px or more, no hover.
 */
export const SIGNIN_CSS = `
.site-signin {
  max-inline-size: 560px;
}
.site-signin-panel {
  margin-block-start: 24px;
  padding: 20px;
  border-radius: 20px;
  background: var(--ch-card);
}
.site-signin-panel p {
  font-size: 16px;
  line-height: 1.5;
}
.site-signin-moves-title {
  margin-block-start: 12px;
  font-weight: 600;
}
.site-signin-moves {
  display: grid;
  gap: 6px;
  margin-block: 8px 12px;
  padding-inline-start: 22px;
  list-style: disc;
  font-size: 16px;
  line-height: 1.45;
}
.site-signin-ways {
  display: grid;
  gap: 16px;
}
.site-signin-way {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  inline-size: 100%;
  min-block-size: 52px;
  padding-inline: 18px;
  border: 0;
  border-radius: 14px;
  font-family: inherit;
  font-size: 17px;
  font-weight: 600;
  line-height: 1.2;
  text-align: center;
  text-decoration: none;
  cursor: pointer;
  touch-action: manipulation;
}
.site-signin-way svg {
  flex: none;
  inline-size: 20px;
  block-size: 20px;
}
.site-signin-way[data-way='telegram'] {
  background: var(--site-telegram);
  color: var(--site-on-brand);
}
.site-signin-way[data-way='google'] {
  background: var(--site-google-bg);
  color: var(--site-google-text);
  box-shadow: inset 0 0 0 1px var(--site-google-border);
}
.site-signin-way[data-way='email'] {
  background: var(--ch-bg);
  color: var(--ch-text);
  box-shadow: inset 0 0 0 1px var(--ch-outline);
}
.site-signin-way[data-way='email'] svg {
  color: var(--ch-accent);
}
.site-signin-way[data-way='submit'] {
  margin-block-start: 16px;
  background: var(--ch-button);
  color: var(--ch-button-text);
}
.site-signin-continue {
  margin-block-start: 16px;
}
.site-signin-way:disabled {
  opacity: 0.6;
  cursor: default;
}
.site-signin-note {
  margin-block-start: 8px;
  color: var(--ch-muted);
  font-size: 15px;
  line-height: 1.45;
}
.site-signin-notice {
  margin-block-start: 20px;
  padding: 14px 16px;
  border-radius: 14px;
  background: var(--ch-surface);
  font-size: 16px;
  line-height: 1.5;
}
.site-signin-panel .site-signin-notice {
  margin-block-start: 0;
  background: var(--ch-bg);
}
.site-signin-notice code {
  display: block;
  margin-block-start: 6px;
  color: var(--ch-accent);
  font-size: 15px;
  overflow-wrap: anywhere;
}
.site-signin-sent {
  margin-block-end: 12px;
}
.site-field-label {
  display: block;
  margin-block-end: 6px;
  font-size: 15px;
  font-weight: 600;
}
.site-field {
  display: block;
  inline-size: 100%;
  min-block-size: 52px;
  padding-inline: 14px;
  border: 1px solid var(--ch-hint);
  border-radius: 12px;
  background: var(--ch-bg);
  color: var(--ch-text);
  font-family: inherit;
  font-size: 16px;
}
.site-field:disabled {
  opacity: 0.6;
}
.site-field-code {
  font-size: 22px;
  letter-spacing: 6px;
  font-variant-numeric: tabular-nums;
}
.site-field-error {
  margin-block-start: 8px;
  color: var(--ch-danger);
  font-size: 15px;
}
.site-signin-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0 20px;
  margin-block-start: 12px;
}
.site-signin-link {
  display: inline-flex;
  align-items: center;
  min-block-size: 44px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--ch-accent);
  font-family: inherit;
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
  touch-action: manipulation;
}
.site-signin-link:disabled {
  opacity: 0.6;
  cursor: default;
}
.site-turnstile {
  margin-block-start: 12px;
}
.site-signin-starts {
  margin-block-start: 14px;
}
.site-signin-again {
  margin-block-start: 24px;
}
.site-signin .site-lead a {
  color: var(--ch-accent);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.site-signin-links a.site-signin-link {
  text-decoration: none;
}
.site-signup-address {
  color: var(--ch-accent);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.site-signin-panel .site-signup-consent {
  margin-block-start: 16px;
  color: var(--ch-muted);
  font-size: 15px;
  line-height: 1.45;
}
.site-signup-consent a {
  color: var(--ch-accent);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.site-signup-wait {
  display: flex;
  align-items: center;
  gap: 10px;
}
.site-signup-gender {
  margin: 0;
  margin-block-start: 18px;
  padding: 0;
  border: 0;
  min-inline-size: 0;
}
.site-signup-genders {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.site-signup-gender-option {
  min-block-size: 48px;
  padding-inline: 12px;
  border: 1px solid var(--ch-hint);
  border-radius: 12px;
  background: var(--ch-bg);
  color: var(--ch-text);
  font-family: inherit;
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
  touch-action: manipulation;
}
.site-signup-gender-option[aria-pressed='true'] {
  border-color: var(--ch-button);
  background: var(--ch-button);
  color: var(--ch-button-text);
}
.site-signup-gender-option:focus-visible {
  outline: 2px solid var(--ch-accent);
  outline-offset: 2px;
}
.site-signup-gender:disabled .site-signup-gender-option {
  opacity: 0.6;
  cursor: default;
}
@media (prefers-reduced-motion: no-preference) {
  .site-spin {
    animation: site-zm-turn 900ms linear infinite;
  }
}
`;

/** The whole style sheet: the kit's theme (the sheet, the buttons, the demo's .ch-app scope), then the site's own. */
export const SITE_CSS = APP_THEME_CSS + TOKENS_CSS + BASE_CSS + CHROME_CSS + LANDING_CSS + PAGES_CSS + ZMANIM_SHEET_CSS + ZMANIM_PAGE_CSS + SIGNIN_CSS;

/** The sheet's version: its content's hash, so a new sheet is a new URL. */
export const SITE_CSS_VERSION = createHash('sha256').update(SITE_CSS).digest('hex').slice(0, 12);

/** The sheet's address (app/site.css/route.ts), versioned by its content. */
export const SITE_CSS_HREF = `/site.css?v=${SITE_CSS_VERSION}`;
