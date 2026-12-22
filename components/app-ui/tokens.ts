// The app's colour values, light and dark: the one place they are written. Since the sky revamp (spec
// docs/superpowers/specs/2026-12-21-sky-revamp-design.md §5) they are the app's own, the same on every open: the light page
// in sunrise colours, the dark page in sunset colours; Telegram gives only light or dark, never a colour.
// Three style sheets read them, so the public site and the app cannot drift apart:
// - APP_THEME_CSS (./theme.ts) and APP_SCREEN_CSS (./screen.ts): every --ch-* token of the app's screens;
// - the public site's style sheet (src/site/site-css.ts), which follows the device's light or dark setting (decision D1:
//   the site and its share image take this palette too, with no sky).
//
// Both looks have the same keys. The base values are the spec's table:
// - bg (the ground), text, muted (secondary text), hint, surface (the day band and the soft surfaces: the grouped ground in
//   light, the cards on the dark ground), accent (links, "open", the week button), button and buttonText (the filled
//   button), done (the handle and grabber shade: a mark at 3:1, also the switch's off ring and a done item's ring; a done
//   item's title is the hint, struck through, since it is read);
// - section is the cards' ground: the page in light, the soft surface in dark.
// The rest are picked within the palette: the danger, warn and partner shades (fixed hues, kept from before), the
// separators, scrims and shadows, and the shades the theme used to mix in the browser (color-mix) from Telegram's colours,
// now mixed here once from the app's own (`mix`), so every browser paints the same value.
// The brand values (bg, text, accent in light) are also app/globals.css's own tokens (--bg-white, --text-primary,
// --brand-primary-dark), which theme.ts reads on the app's pages; scripts/smoke-app-ui.ts keeps the two equal. The shadows
// and scrims are full values, not colours.
// Client-safe: no import.

/** `share` of colour `a` over colour `b` per sRGB channel, as CSS color-mix(in srgb, a share, b) gives it: '#RRGGBB'. */
function mix(a: string, share: number, b: string): string {
  const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const x = channels(a);
  const y = channels(b);
  return `#${x.map((c, i) => Math.round(c * share + y[i] * (1 - share)).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

const LIGHT = {
  bg: '#FCF9FB',
  text: '#2B1F45',
  muted: '#553456',
  hint: '#665776',
  accent: '#A8326A',
  surface: '#F4ECF3',
  button: '#2B1F45',
  buttonText: '#FFF6EC',
  done: '#8E7F9E',
  danger: '#c62828',
} as const;

const DARK = {
  bg: '#1D1736',
  text: '#E6DEF7',
  muted: '#D6CDEE',
  hint: '#B9AED6',
  accent: '#EE93B5',
  surface: '#2A2250',
  button: '#FFF6EC',
  buttonText: '#2B1F45',
  done: '#8C80AE',
  danger: '#ff8a80',
} as const;

export const APP_TOKENS = {
  light: {
    ...LIGHT,
    section: LIGHT.bg,
    separator: mix(LIGHT.text, 0.06, LIGHT.surface),
    card: mix(LIGHT.accent, 0.08, LIGHT.bg),
    cardSeparator: mix(LIGHT.accent, 0.18, LIGHT.bg),
    chipBg: '#ffebd9',
    chipText: '#8a3d00',
    outline: mix(LIGHT.hint, 0.45, LIGHT.bg),
    scrim: 'rgba(43, 31, 69, 0.45)',
    sheetShadow: '0 -8px 24px rgba(43, 31, 69, 0.18)',
    tabOn: LIGHT.bg,
    tabShadow: '0 1px 2px rgba(43, 31, 69, 0.14)',
    // The Month's floating pill
    pillShadow: '0 2px 8px rgba(43, 31, 69, 0.12)',
    mineSoft: mix(LIGHT.accent, 0.12, LIGHT.bg),
    mineSoftText: mix(LIGHT.accent, 0.55, LIGHT.text),
    partnerSoft: '#ffd9b8',
    partnerSoftText: '#6b2c00',
    partnerLine: '#b05f22',
    partnerLineText: '#7a3500',
    dotPartner: '#b4540b',
    pillLine: mix(LIGHT.accent, 0.25, LIGHT.bg),
    pillText: mix(LIGHT.accent, 0.8, LIGHT.text),
    disabled: mix(LIGHT.hint, 0.35, LIGHT.bg),
    monthTitle: mix(LIGHT.accent, 0.8, LIGHT.text),
    accentSoft: mix(LIGHT.accent, 0.14, LIGHT.bg),
    dangerSoft: mix(LIGHT.danger, 0.1, LIGHT.bg),
    switchThumb: '#ffffff',
    switchThumbShadow: '0 1px 3px rgba(0, 0, 0, 0.25)',
    warn: '#c4580a',
    warnText: '#8a3d00',
    // Today's disc is sun-gold with the page's ink; on the light page a deeper gold ring (4.0:1 on the ground, 3.6:1 on the band)
    today: '#FFD36E',
    todayText: LIGHT.text,
    todayRing: '#A07400',
  },
  dark: {
    ...DARK,
    section: DARK.surface,
    separator: mix(DARK.text, 0.12, DARK.surface),
    card: mix(DARK.accent, 0.08, DARK.bg),
    cardSeparator: mix(DARK.accent, 0.18, DARK.bg),
    chipBg: '#3d2715',
    chipText: '#ffc796',
    outline: mix(DARK.hint, 0.45, DARK.bg),
    scrim: 'rgba(0, 0, 0, 0.6)',
    sheetShadow: '0 -8px 24px rgba(0, 0, 0, 0.5)',
    // The selected tab on the soft surface's track: a step lighter
    tabOn: mix(DARK.text, 0.14, DARK.surface),
    tabShadow: 'none',
    pillShadow: '0 2px 8px rgba(0, 0, 0, 0.4)',
    mineSoft: mix(DARK.accent, 0.22, DARK.bg),
    mineSoftText: mix(DARK.accent, 0.55, DARK.text),
    partnerSoft: '#4a2b12',
    partnerSoftText: '#ffd2a8',
    partnerLine: '#d98b4a',
    partnerLineText: '#ffb877',
    dotPartner: '#f0924a',
    pillLine: mix(DARK.accent, 0.3, DARK.bg),
    pillText: mix(DARK.accent, 0.8, DARK.text),
    disabled: mix(DARK.hint, 0.35, DARK.bg),
    monthTitle: mix(DARK.accent, 0.8, DARK.text),
    accentSoft: mix(DARK.accent, 0.14, DARK.bg),
    dangerSoft: mix(DARK.danger, 0.1, DARK.bg),
    // The dark page's on track is the cream button: a white thumb would vanish on it, so the thumb is the button's ink
    switchThumb: DARK.buttonText,
    switchThumbShadow: '0 1px 3px rgba(0, 0, 0, 0.25)',
    warn: '#ffb27a',
    warnText: '#ffc796',
    // The gold disc alone passes on the dark page, so its ring is the disc's own colour
    today: '#FFD36E',
    todayText: LIGHT.text,
    todayRing: '#FFD36E',
  },
} as const;
