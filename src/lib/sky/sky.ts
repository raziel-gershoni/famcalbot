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
 * Where the sun is. `x` runs 0 (the start side) to 1 (the end side). `arc` from sunrise to sunset: `y` is its height
 * above the horizon as a share of the arc's height. By night it is the logo's whole sun, scaled to the room under the
 * header's text on its side (components/app-ui/SunLayer.tsx), and `y` is its centre's height above the horizon as a
 * share of its own drawn reach, negative under it: `setting` from sunset to nightfall (at the end side, its centre on
 * the horizon at sunset, sinking by SUN_LOOK.night.sink by nightfall), `resting` from nightfall to sunrise (0: its
 * centre on the horizon on the start side, half under).
 */
export type SunPlace = { phase: 'arc' | 'setting' | 'resting'; x: number; y: number };

export type SkyState = { stops: [string, string, string]; top: string; ink: SkyInk; sun: SunPlace };

/**
 * The band's top (spec §6.3), as CSS: Telegram's safe area and its content safe area (its fullscreen buttons), 0 without
 * them. The band's sheet (components/app-ui/sky-css.ts) and the height a screen's header publishes (use-sky.ts) share it.
 */
export const SKY_TOP_INSETS = 'var(--tg-safe-area-inset-top, 0px) + var(--tg-content-safe-area-inset-top, 0px)';

/**
 * How far a screen's band reaches under its header (spec §6.3): a sheet's top radius. The content rises over the sky
 * there as the home's sheet does, and the band's last stretch is the screen's ground with the sheet's two top corners
 * (sky-css.ts), so the sky shows in the corners. The height a header publishes (use-sky.ts) adds it.
 */
export const SKY_UNDER_HORIZON = 'var(--ch-r-sheet)';

/** What the ink is drawn in, over the band. The round and plus values are the header buttons' (spec §5). */
export const SKY_INK: Record<SkyInk, { text: string; text2: string; round: string; plusBg: string; plusFg: string }> = {
  day: {
    text: '#2B1F45',
    text2: '#553456',
    round: 'rgba(255,246,236,.6)',
    plusBg: '#2B1F45',
    plusFg: '#FFF6EC',
  },
  night: {
    text: '#FFF6EC',
    // text2 is nearly text: it was set when a dimmed night sun was measured under every line. Over the plain band
    // (the night sun never reaches text now) it holds 6.1:1 at worst, on the dawn's bottom stop (smoke-sky).
    text2: '#F8F3FD',
    round: 'rgba(255,255,255,.14)',
    plusBg: '#FFF6EC',
    plusFg: '#141030',
  },
};

/**
 * The sun's look: the colour of its glow and rays, their strength, and how far the setting sun's centre sinks under the
 * horizon by nightfall (a share of its drawn reach; the mockup's 8 of 33 px). Day and night it is the logo's bright sun,
 * so it is never taken for the moon (spec §7; the night values are the approved mockup's). By night it never sits under
 * text: components/app-ui/SunLayer.tsx draws it only in the room under the header's text on its side (smoke-sun-layer's
 * geometry check), so the night text's contrast is the plain band's (smoke-sky). By day it is lighter than every day
 * sky, under dark text.
 */
export const SUN_LOOK: Record<SkyInk, { glow: string; glowAlpha: number; rayAlpha: number; sink: number }> = {
  day: { glow: '#FFF6EC', glowAlpha: 0.5, rayAlpha: 0.6, sink: 0 },
  night: { glow: '#FFEFD2', glowAlpha: 0.42, rayAlpha: 0.95, sink: 0.25 },
};

/** The sun's disc: the mockup's cream by day, the same bright sun by night. */
export const SUN_DISC: Record<SkyInk, string> = { day: '#FFF8EE', night: '#FFF6EC' };

type Stops = readonly [string, string, string];

const NIGHT: Stops = ['#141030', '#231C48', '#3B2C70'];
const DAWN: Stops = ['#2B2160', '#4E3F92', '#7A4A86'];
const SUNRISE: Stops = ['#E9C3D9', '#FFC6A6', '#FFD36E'];
const MORNING: Stops = ['#FFD36E', '#FFBE98', '#EE93B5'];
const MIDDAY: Stops = ['#FFE4A3', '#FFD2B8', '#F5BACF'];
const LAST_LIGHT: Stops = ['#C9A6E0', '#F4A3B8', '#FFB48C'];
const DUSK: Stops = ['#3A2D7A', '#5E4696', '#7E4782'];
const NIGHTFALL: Stops = ['#231C48', '#3B2C70', '#5E3E7E'];

/**
 * The story image's sky (src/services/summary-card.tsx, spec §8): the morning's stops under the day ink, which reads at
 * 6.8:1 or more on every stop, its card a glass of the cream the day's round buttons use.
 */
export const STORY_SKY = { stops: MORNING, ink: SKY_INK.day.text, glass: 'rgba(255, 246, 236, 0.35)' } as const;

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

let warnedZone = false;

/**
 * The fallback day (spec §6.2): 05:00, 06:00, 12:00, 18:00, 18:40 on the zone's clock, on `now`'s date there. A zone the
 * device's Intl does not know (a new IANA name on an older WebView) takes the device's own zone, then UTC, said once.
 */
function fallbackDay(now: number, zone: string): Day {
  // A non-finite `now` has no date (instantToWallTime throws on it): the date is today's.
  const instant = new Date(Number.isFinite(now) ? now : Date.now());
  let date = '';
  for (const z of [zone, deviceZone(), 'UTC']) {
    try {
      date = instantToWallTime(instant, z).slice(0, 10);
    } catch (err) {
      if (!warnedZone) {
        warnedZone = true;
        console.warn("[sky] the zone is not known to this device; the fallback day takes the device's own zone:", err);
      }
      continue;
    }
    zone = z;
    break;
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

  let sun: SunPlace;
  if (now >= d.sunrise && now < d.sunset) {
    const t = part(d.sunrise, d.sunset);
    sun = { phase: 'arc', x: t, y: Math.sin(Math.PI * t) };
  } else if (now >= d.sunset && now < d.nightfall) {
    sun = { phase: 'setting', x: 1, y: -SUN_LOOK.night.sink * part(d.sunset, d.nightfall) };
  } else {
    sun = { phase: 'resting', x: 0, y: 0 };
  }

  return { stops: [stops[0], stops[1], stops[2]], top: stops[0], ink, sun };
}
