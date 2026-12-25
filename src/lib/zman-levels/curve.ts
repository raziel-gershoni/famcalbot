// One line in three states. A single number p (0 the list, 1 the wheel, 2 the circle) sets how much ONE curve bends, and every dot,
// name, time and the sun is placed on that curve: a point at the distance s down the line is at the angle s times the bend. In the
// circle a place is the true time of day instead. Pure: values in, values out.

import { clamp, ease, mix, type Point } from './maths';
import type { Metrics } from './metrics';
import type { Timeline } from './timeline';

export interface Curve {
  p: number;
  /** How far from the list to the wheel (0 to 1), and from the wheel to the circle. */
  e: number;
  q: number;
  /** 1 / the radius; the radius; its centre's x; and the anchor, where the line runs straight down. */
  bend: number;
  radius: number;
  cx: number;
  anchor: Point;
}

/** The closing ring moves in from the side first, so its far side has room for its words. */
export const early = (q: number): number => 1 - (1 - q) ** 2.4;

export function curveAt(m: Metrics, level: number): Curve {
  const p = clamp(level, 0, 2);
  const e = Math.min(p, 1);
  const q = Math.max(0, p - 1);
  const [list, wheel, circle] = m.anchor;
  const bend = q ? mix(m.wheelBend, 1 / m.radius, 1 - (1 - q) ** 1.35) : m.wheelBend * p;
  const anchor: Point = q ? [mix(wheel[0], circle[0], early(q)), mix(wheel[1], circle[1], early(q))] : [mix(list[0], wheel[0], p), mix(list[1], wheel[1], p)];
  const radius = 1 / Math.max(bend, 1e-9);
  return { p, e, q, bend, radius, cx: anchor[0] - radius, anchor };
}

/** The angle of a distance down the line. On the flat line it is only a small number that `pointOn` reads back. */
export const FLAT = 1e-6;

/** The point at an angle of the curve, `out` pixels outside it. */
export function pointOn({ bend, anchor }: Curve, a: number, out = 0): Point {
  if (bend < FLAT) return [anchor[0] + out, anchor[1] + a / FLAT];
  return [anchor[0] - (1 - Math.cos(a)) / bend + out * Math.cos(a), anchor[1] + Math.sin(a) / bend + out * Math.sin(a)];
}

/**
 * On the wheel the rows are closer than in the list. Round the sun they make way for it, as wide as there, so that its rays end before
 * the dots: the row before now and the row after it move 4 px apart, the ones behind them with them, a little less from row to row.
 */
export function spread(u: number, sunU: number, e: number): number {
  const x = u - sunU;
  const n = Math.abs(x);
  return n > 40 ? 0 : 4 * e * Math.sign(x) * ease(n, 0, 0.5) * (1 - ease(n, 1, 40));
}

/** Where the list stands: what is at the anchor, and the day whose name is over the rows. */
export interface ListPlace {
  /** The place among the items that is at the anchor. */
  u: number;
  /** The same in pixels down the line, with what a finger pulled past an end. */
  focus: number;
  /** How far up the line the title's line is from the anchor. */
  lead: number;
  day: number;
}

export interface ListWants {
  u: number;
  sunU: number;
  /** Now is followed: it sits at the anchor, or higher up early in the day, so that today holds the title. */
  follow: number | null;
  /** A day that holds the title whatever else changes. */
  keep: number | null;
  give: number;
}

/**
 * The date over the rows is the day of the first row in sight: a day takes the title when its start reaches the title's line. `follow`
 * is today's number while now is followed.
 */
export function placeList(tl: Timeline, m: Metrics, e: number, wants: ListWants): ListPlace {
  const bend = m.wheelBend * e;
  const anchorY = mix(m.anchor[0][1], m.anchor[1][1], e);
  const listY = mix(m.sheetTop[0], m.sheetTop[1], e) + m.head + m.note * (1 - e);
  const up = anchorY - mix(listY - 21, listY + 8, e);
  const lead = bend < FLAT ? up : Math.asin(Math.min(1, up * bend)) / bend;
  const startOf = (day: number): number => tl.posOf(tl.start[day], e) + lead;
  let { u } = wants;
  if (wants.follow !== null) u = tl.uAt(Math.max(tl.posOf(wants.sunU, e), startOf(wants.follow)), e);
  else if (wants.keep !== null) u = tl.uAt(clamp(tl.posOf(u, e), startOf(wants.keep), wants.keep + 1 < tl.days.length ? startOf(wants.keep + 1) - 1.5 : 1e9), e);
  const at = tl.posOf(u, e);
  // a pull past an end moves the rows, not the title: no day comes in there
  return { u, focus: at + wants.give, lead, day: tl.dayOfU(tl.uAt(at - lead + 0.5, e)) };
}
/** What is at the anchor when this day's start is on the title's line. */
export const dayStart = (tl: Timeline, day: number, lead: number, e: number): number => tl.posOf(tl.start[day], e) + lead;
