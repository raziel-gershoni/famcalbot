// The way between the levels. Every zman travels on one line that bends (curve.ts); here is how fast: between the wheel and the circle
// the names have a long way to go, most of it early on, so the way is measured by how far they move, and they move evenly. Pure.

import { clamp, mix } from './maths';

/** How far the names go for each 1/20 of the way from the wheel to the circle. */
const PACE = [5, 9, 9, 9, 10, 9, 8, 8, 7.5, 7.5, 6.5, 5.5, 4.8, 4.3, 3.8, 3.2, 2.7, 2.6, 2.4, 2];
const TOTAL = PACE.reduce((a, b) => a + b, 0);
const WAY: number[] = [0];
for (const step of PACE) WAY.push(WAY[WAY.length - 1] + step / TOTAL);

/** The level (0 the list, 1 the wheel, 2 the circle, or between them) at a point of the way, and the point of a level. */
export function levelOfWay(way: number): number {
  if (way <= 1) return way;
  const x = Math.min(way - 1, 1);
  let i = 0;
  while (i < PACE.length - 1 && WAY[i + 1] < x) i++;
  return 1 + (i + (x - WAY[i]) / (WAY[i + 1] - WAY[i])) / PACE.length;
}
export function wayOfLevel(level: number): number {
  if (level <= 1) return level;
  const x = (level - 1) * PACE.length;
  const i = clamp(Math.floor(x), 0, PACE.length - 1);
  return 1 + mix(WAY[i], WAY[i + 1], x - i);
}
/** How long a level takes, in seconds. */
export const WHEEL_SECONDS = 0.3;
export const CIRCLE_SECONDS = 0.7;
