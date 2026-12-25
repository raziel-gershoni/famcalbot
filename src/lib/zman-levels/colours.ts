// The drawing's colours, in one place. The page and the words are the app's tokens (components/app-ui/tokens.ts), the sky is the
// app's sky (src/lib/sky/sky.ts); the few of the line, the ring and the sun are here and nowhere else. A colour is three numbers
// while it is mixed, and CSS where it is drawn. Pure.

import { APP_TOKENS } from '../../../components/app-ui/tokens';
import { SKY_INK, skyAt } from '../sky/sky';
import { HALF, oneTurn, skyTimesOf, type RingShape } from './day';
import { clamp, ease, mix } from './maths';

export type Rgb = readonly [number, number, number];
/** The sky's three stops, from the top down to the horizon. */
export type Stops = readonly [Rgb, Rgb, Rgb];

export function rgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export const css = (c: Rgb, a = 1): string => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
export const hex = (c: Rgb): string => `#${c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('')}`;
export const mixRgb = (a: Rgb, b: Rgb, f: number): Rgb => [mix(a[0], b[0], f), mix(a[1], b[1], f), mix(a[2], b[2], f)];
export const mapStops = (stops: Stops, fn: (c: Rgb, i: number) => Rgb): Stops => [fn(stops[0], 0), fn(stops[1], 1), fn(stops[2], 2)];

/** Relative luminance (WCAG). A ground over 0.2 takes dark ink. */
export function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const BRIGHT = 0.2;
export const isBright = (c: Rgb): boolean => luminance(c) > BRIGHT;

// ---- The app's own ----

export const CREAM = rgb(SKY_INK.night.text);
export const INK = rgb(SKY_INK.day.text);
const PAGE = { light: rgb(APP_TOKENS.light.bg), dark: rgb(APP_TOKENS.dark.bg) };
export const pageOf = (dark: boolean): Rgb => (dark ? PAGE.dark : PAGE.light);

// ---- The line's and the ring's ----

/** The sky's colour at each hour, deep enough to be seen on the page. */
const LINE = { noon: rgb('#F9A03F'), low: rgb('#EE6F6A'), dawn: rgb('#A9619F'), night: rgb('#4A3B8A'), nightOnDark: rgb('#7C69C8') };
/** The thick ring: the day one sweep, gold at midday and coral at both horizons, and the night one violet. The edge between them is the horizon. */
const RING = { top: rgb('#FFC02E'), edge: rgb('#F47C5D'), eve: rgb('#6A58A8') };
export const RING_GOLD = RING.top;
/** The hours a chosen zman is counted by, lit. */
export const LIT = rgb('#FFB21E');
/** Over the home the sheet throws the night's own shade. */
export const SHEET_SHADE = css(rgb(SKY_INK.night.plusFg), 0.22);
/** Under the wheel's rim by night: the face turns away in a lighter violet. */
export const NIGHT_RIM = rgb('#7A56BE');
/** The accent on the sky, by day and by night: the tokens' own are made for the page. */
const ACCENT_ON_SKY = { day: rgb('#74113F'), night: rgb('#FFC9DC') };
/** Between a bright and a dark ground the way leads through violet, not through grey. */
const BETWEEN = rgb('#9A6CBE');

/** The logo's sun: gold with a crisp warm edge by day and on any light ground, plain cream on a dark one after sunset (sun.ts). */
export const SUN_COLOURS = {
  disc: ['#FFF4BE', '#FFE07A', '#FFC74A'],
  rays: ['#E2561F', '#D9481C', '#CF401C'],
  edge: '#D2421B',
  paleDay: [rgb('#FFEDA6'), rgb('#FFC74A')],
  paleNight: [rgb('#FFFBF0'), rgb('#FFE9B4')],
} as const;

/** How long after nightfall the line is quite night. */
const LINE_NIGHT_AFTER = 1800;

/** The line's colour at a time of day. `dark`: 0 on a light ground, 1 on a dark one, or between them. */
export function lineAt(off: number, d: RingShape, dark: number): Rgb {
  const o = oneTurn(off);
  const night = mixRgb(LINE.night, LINE.nightOnDark, dark);
  const nightBy = Math.min(d.dusk + LINE_NIGHT_AFTER, HALF);
  if (o < d.dawn || o > nightBy) return night;
  if (o < d.rise) return mixRgb(night, LINE.dawn, ease(o, d.dawn, d.rise));
  if (o > d.set) return mixRgb(LINE.dawn, night, ease(o, d.set, nightBy));
  return mixRgb(LINE.noon, LINE.low, ease(o < 0 ? o / d.rise : o / d.set, 0.35, 1));
}

/** The thick ring's colour at a time of day. */
export function ringAt(o: number, d: RingShape): Rgb {
  if (o >= d.rise && o <= d.set) return mixRgb(RING.top, RING.edge, clamp(Math.abs(o) / d.set, 0, 1) ** 1.3);
  return mixRgb(RING.eve, LINE.night, ease((Math.abs(o) - d.set) / Math.max(1, HALF - d.set), 0, 0.75));
}

/** The raised ground of the chosen word on the switch under the circle, on a light land and on a dark one, and its shade. */
export const THUMB = {
  light: { ground: APP_TOKENS.light.switchThumb, lift: `0 1px 4px ${css(rgb(APP_TOKENS.light.text), 0.22)}` },
  dark: { ground: '#5D4E99', lift: '0 1px 4px rgba(0, 0, 0, 0.35)' },
} as const;

// ---- The sky, and the ground under it ----

/** The app's sky at a moment of this day: its stops, and whether it is a day's sky (dark ink) or a night's. */
export function skyStops(off: number, mid: number, ring: RingShape, timed: boolean, zone: string): { stops: Stops; day: boolean } {
  const sky = skyAt((mid + off) * 1000, skyTimesOf(mid, ring, timed), zone);
  return { stops: [rgb(sky.stops[0]), rgb(sky.stops[1]), rgb(sky.stops[2])], day: sky.ink === 'day' };
}

/** From one ground to another. */
export function via(a: Rgb, b: Rgb, f: number): Rgb {
  const m = mixRgb(a, b, f);
  const la = luminance(a);
  const lb = luminance(b);
  return Math.min(la, lb) < 0.2 && Math.max(la, lb) > 0.3 && f > 0 && f < 1 ? mixRgb(m, BETWEEN, 2.2 * f * (1 - f)) : m;
}

/** The words over a ground: the text, the quieter text and the accent. */
export interface Inks {
  text: Rgb;
  muted: Rgb;
  accent: Rgb;
}
const INKS: Record<'page' | 'sky', Record<'bright' | 'dark', Inks>> = {
  page: {
    bright: { text: rgb(APP_TOKENS.light.text), muted: rgb(APP_TOKENS.light.muted), accent: rgb(APP_TOKENS.light.accent) },
    dark: { text: rgb(APP_TOKENS.dark.text), muted: rgb(APP_TOKENS.dark.muted), accent: rgb(APP_TOKENS.dark.accent) },
  },
  sky: {
    bright: { text: rgb(SKY_INK.day.text), muted: rgb(SKY_INK.day.text2), accent: ACCENT_ON_SKY.day },
    dark: { text: rgb(SKY_INK.night.text), muted: rgb(SKY_INK.night.text2), accent: ACCENT_ON_SKY.night },
  },
};
export const inksOn = (ground: Rgb, page: boolean): Inks => INKS[page ? 'page' : 'sky'][isBright(ground) ? 'bright' : 'dark'];
/** The accent of a zman's mark inside the ring's day or night part. */
export const accentOnRing = (day: boolean): Rgb => (day ? ACCENT_ON_SKY.day : ACCENT_ON_SKY.night);
