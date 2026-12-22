// The sky model (spec 2026-12-21-sky-revamp-design.md §6.2 and §7): one pure function that turns now and the
// day's five instants into the band's three colours, its ink and the sun's place. Client-safe: it counts no zman
// (the instants come from GET /api/zmanim's rows through the device store) and imports no zmanim code.

import { instantToWallTime, wallTimeToInstant } from '../../utils/wall-time';

/** The day's instants in epoch ms: the person's own set's ALOT, NETZ, CHATZOT, SHKIA and TZEIT, any of them null. */
export type SkyTimes = {
  dawn: number | null;
  sunrise: number | null;
  midday: number | null;
  sunset: number | null;
  nightfall: number | null;
};

/** `day`: dark text on a light sky. `night`: light text on a dark sky. Changes in one step at sunrise and at sunset. */
export type SkyInk = 'day' | 'night';

/**
 * Where the sun is. `x` runs 0 (the start side) to 1 (the end side); `y` is its height above the horizon as a share
 * of the arc's height, negative under it. `arc` from sunrise to sunset, `setting` from sunset to nightfall (at the
 * end side, sinking), `resting` from nightfall to sunrise (half under the horizon on the start side).
 */
export type SunPlace = { phase: 'arc' | 'setting' | 'resting'; x: number; y: number };

export type SkyState = { stops: [string, string, string]; top: string; ink: SkyInk; sun: SunPlace };

/**
 * The band's top (spec §6.3), as CSS: Telegram's safe area and its content safe area (its fullscreen buttons), 0 without
 * them. The band's sheet (components/app-ui/sky-css.ts) and the height a screen's header publishes (use-sky.ts) share it.
 */
export const SKY_TOP_INSETS = 'var(--tg-safe-area-inset-top, 0px) + var(--tg-content-safe-area-inset-top, 0px)';

/** What the ink is drawn in, over the band. The round and plus values are the header buttons' (spec §5). */
export const SKY_INK: Record<SkyInk, { text: string; text2: string; round: string; plusBg: string; plusFg: string; pill: string }> = {
  day: {
    text: '#2B1F45',
    text2: '#553456',
    round: 'rgba(255,246,236,.6)',
    plusBg: '#2B1F45',
    plusFg: '#FFF6EC',
    pill: 'rgba(255,246,236,.6)',
  },
  night: {
    text: '#FFF6EC',
    // text2 is nearly text: the dawn bottom stop plus the glow cap how dim it can go and still reach 4.5:1.
    text2: '#F8F3FD',
    round: 'rgba(255,255,255,.14)',
    plusBg: '#FFF6EC',
    plusFg: '#141030',
    pill: 'rgba(255,255,255,.14)',
  },
};

/**
 * The sun's glow and rays over the band, and how far the disc sinks (a share of the arc's height). By night the
 * glow is dimmed and the disc sits low so light text over it keeps 4.5:1 (spec §7): smoke-sky measures the band
 * with `glow` drawn at both alphas over it. The night's sink leaves the top of the disc showing over the horizon
 * (2.7 to 8.4 px under it for an arc of 134 to 420 px; components/app-ui/SunLayer.tsx draws the night sun only in
 * the strip above the horizon that no text reaches, and smoke-sun-layer holds the disc's top inside it).
 */
export const SUN_LOOK: Record<SkyInk, { glow: string; glowAlpha: number; rayAlpha: number; discBelow: number }> = {
  day: { glow: '#FFF6EC', glowAlpha: 0.5, rayAlpha: 0.6, discBelow: 0 },
  night: { glow: '#FFE9B8', glowAlpha: 0.06, rayAlpha: 0.08, discBelow: 0.02 },
};

type Stops = readonly [string, string, string];

const NIGHT: Stops = ['#141030', '#231C48', '#3B2C70'];
const DAWN: Stops = ['#2B2160', '#4E3F92', '#7A4A86'];
const SUNRISE: Stops = ['#E9C3D9', '#FFC6A6', '#FFD36E'];
const MORNING: Stops = ['#FFD36E', '#FFBE98', '#EE93B5'];
const MIDDAY: Stops = ['#FFE4A3', '#FFD2B8', '#F5BACF'];
const LAST_LIGHT: Stops = ['#C9A6E0', '#F4A3B8', '#FFB48C'];
const DUSK: Stops = ['#3A2D7A', '#5E4696', '#7E4782'];
const NIGHTFALL: Stops = ['#231C48', '#3B2C70', '#5E3E7E'];

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const SUNRISE_BLEND = 40 * MIN;
const EVENING_BLEND = 50 * MIN;
const NIGHT_BLEND = 40 * MIN;
const DAWN_BEFORE_SUNRISE = 60 * MIN;
const DUSK_AFTER_SUNSET = 40 * MIN;

function channels(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function hexOf(c: number[]): string {
  return `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}
function blend(a: Stops, b: Stops, t: number): [string, string, string] {
  const out = a.map((from, i) => {
    const x = channels(from);
    const y = channels(b[i]);
    return hexOf(x.map((v, k) => v + (y[k] - v) * t));
  });
  return [out[0], out[1], out[2]];
}

type Day = { dawn: number; sunrise: number; midday: number; sunset: number; nightfall: number };

/** The device's zone, for a person with none stored. */
function deviceZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** The fallback day (spec §6.2): 05:00, 06:00, 12:00, 18:00, 18:40 on the zone's clock, on `now`'s date there. */
function fallbackDay(now: number, zone: string): Day {
  // A non-finite `now` has no date (instantToWallTime throws on it): the date is today's.
  const instant = new Date(Number.isFinite(now) ? now : Date.now());
  let date: string;
  try {
    date = instantToWallTime(instant, zone).slice(0, 10);
  } catch {
    zone = 'UTC';
    date = instantToWallTime(instant, zone).slice(0, 10);
  }
  const at = (hhmm: string) => wallTimeToInstant(`${date}T${hhmm}`, zone).getTime();
  return { dawn: at('05:00'), sunrise: at('06:00'), midday: at('12:00'), sunset: at('18:00'), nightfall: at('18:40') };
}

/**
 * The five instants made whole: with no sunrise or sunset (a polar day or night, no rows, nothing stored) the
 * fallback day; otherwise a missing dawn, midday or nightfall is filled from the two that remain.
 */
function wholeDay(now: number, times: SkyTimes | null, zone: string): Day {
  const rise = times?.sunrise;
  const set = times?.sunset;
  if (times === null || rise == null || set == null || !(rise < set)) return fallbackDay(now, zone);
  const dawn = times.dawn != null && times.dawn < rise ? times.dawn : rise - DAWN_BEFORE_SUNRISE;
  const midday = times.midday != null && times.midday > rise && times.midday < set ? times.midday : (rise + set) / 2;
  const nightfall = times.nightfall != null && times.nightfall > set ? times.nightfall : set + DUSK_AFTER_SUNSET;
  return { dawn, sunrise: rise, midday, sunset: set, nightfall };
}

/** The sky at `now`: the band's colours, the ink and the sun's place. See the spec's §6.2 table. */
export function skyAt(now: number, times: SkyTimes | null, zone: string | null): SkyState {
  const z = zone || deviceZone();
  const day = wholeDay(now, times, z);
  // A page left open on another day: the instants move by whole days to the day nearest to now (spec §6.2).
  const k = Math.round((now - day.midday) / DAY);
  const d: Day = {
    dawn: day.dawn + k * DAY,
    sunrise: day.sunrise + k * DAY,
    midday: day.midday + k * DAY,
    sunset: day.sunset + k * DAY,
    nightfall: day.nightfall + k * DAY,
  };

  const morningBy = Math.min(d.sunrise + SUNRISE_BLEND, d.midday);
  const eveningFrom = Math.max(d.sunset - EVENING_BLEND, d.midday);
  const nightBy = d.nightfall + NIGHT_BLEND;
  const part = (from: number, to: number) => (now - from) / (to - from);

  let stops: Stops;
  let ink: SkyInk;
  if (now < d.dawn) {
    stops = NIGHT;
    ink = 'night';
  } else if (now < d.sunrise) {
    stops = blend(NIGHT, DAWN, part(d.dawn, d.sunrise));
    ink = 'night';
  } else if (now < morningBy) {
    stops = blend(SUNRISE, MORNING, part(d.sunrise, morningBy));
    ink = 'day';
  } else if (now < d.midday) {
    stops = blend(MORNING, MIDDAY, part(morningBy, d.midday));
    ink = 'day';
  } else if (now < eveningFrom) {
    stops = blend(MIDDAY, MORNING, part(d.midday, eveningFrom));
    ink = 'day';
  } else if (now < d.sunset) {
    stops = blend(MORNING, LAST_LIGHT, part(eveningFrom, d.sunset));
    ink = 'day';
  } else if (now < d.nightfall) {
    stops = blend(DUSK, NIGHTFALL, part(d.sunset, d.nightfall));
    ink = 'night';
  } else if (now < nightBy) {
    stops = blend(NIGHTFALL, NIGHT, part(d.nightfall, nightBy));
    ink = 'night';
  } else {
    stops = NIGHT;
    ink = 'night';
  }

  const below = SUN_LOOK.night.discBelow;
  let sun: SunPlace;
  if (now >= d.sunrise && now < d.sunset) {
    const t = part(d.sunrise, d.sunset);
    sun = { phase: 'arc', x: t, y: Math.sin(Math.PI * t) };
  } else if (now >= d.sunset && now < d.nightfall) {
    sun = { phase: 'setting', x: 1, y: -below * part(d.sunset, d.nightfall) };
  } else {
    sun = { phase: 'resting', x: 0, y: -below };
  }

  return { stops: [stops[0], stops[1], stops[2]], top: stops[0], ink, sun };
}
