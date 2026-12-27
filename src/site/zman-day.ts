// The day the site draws its pictures of the zmanim circle with: the landing's (components/site/ZmanCircle.tsx) and the link preview's
// (og-zman.tsx). A day like any other, with no city and no times, so neither is ever wrong. Pure.

import type { RingShape } from '@/src/lib/zman-levels/day';

export const HOUR = 3600;
/** An autumn day, in seconds from midday: the sun up for eleven hours and a half. */
export const ZMAN_DAY: RingShape = { rise: -5.75 * HOUR, set: 5.75 * HOUR, dawn: -7.05 * HOUR, dusk: 6.35 * HOUR, netz: -5.75 * HOUR, shkia: 5.75 * HOUR, hour: 0.958 * HOUR, mga: null };
/** Its zmanim, in hours from midday. */
export const ZMAN_DOTS = [-7.05, -6.85, -5.75, -3.5, -2.87, -1.92, 0, 0.48, 3.35, 4.55, 5.75, 6.05, 12] as const;
/** Where the sun stands, in hours from midday. */
export const ZMAN_NOW = 1.9;

/** An hour's place on the circle, in degrees from the top: clockwise, and in Hebrew the exact mirror, as on the screen. */
export const zmanDegrees = (hours: number, mirrored: boolean): number => hours * 15 * (mirrored ? -1 : 1);
