// The small numbers of the zmanim drawing: ranges, eases, springs and the two questions about lines and boxes. Pure.

export type Point = [x: number, y: number];
/** Left, top, width, height. */
export type Box = [x: number, y: number, w: number, h: number];

export const PI = Math.PI;
export const TAU = 2 * Math.PI;

export const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));
export const mix = (a: number, b: number, f: number): number => a + (b - a) * f;
export const mixPoint = (a: Point, b: Point, f: number): Point => [mix(a[0], b[0], f), mix(a[1], b[1], f)];

/** 0 up to `a`, 1 from `b` on, and a soft step between them. */
export function ease(v: number, a = 0, b = 1): number {
  const x = clamp((v - a) / (b - a), 0, 1);
  return x * x * (3 - 2 * x);
}

/** A weight on a spring, `dt` seconds on: its new place and speed. `k` how stiff, `c` how damped. */
export function spring(x: number, v: number, to: number, k: number, c: number, dt: number): [x: number, v: number] {
  for (let i = 0; i < 4; i++) {
    const h = dt / 4;
    v += (-k * (x - to) - c * v) * h;
    x += v * h;
  }
  return [x, v];
}

/** How far the point r is from the line p-q. */
export function distance(r: Point, p: Point, q: Point): number {
  const l = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
  const t = l === 0 ? 0 : clamp(((r[0] - p[0]) * (q[0] - p[0]) + (r[1] - p[1]) * (q[1] - p[1])) / l, 0, 1);
  return Math.hypot(p[0] + t * (q[0] - p[0]) - r[0], p[1] + t * (q[1] - p[1]) - r[1]);
}

/** Do the lines a-b and c-d cross, or run closer than a hair at the outer end of either? */
export function meet(a: Point, b: Point, c: Point, d: Point): boolean {
  const side = (p: Point, q: Point, r: Point): number => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) || distance(d, a, b) < 3 || distance(b, c, d) < 3;
}

/** Does the straight line from p to q touch the words in the box? (Two pixels round their sides, one inside their top and bottom.) */
export function crosses(p: Point, q: Point, [x, y, w, h]: Box): boolean {
  let t0 = 0;
  let t1 = 1;
  const d = [q[0] - p[0], q[1] - p[1]];
  const edges = [
    [-d[0], p[0] - (x - 2)],
    [d[0], x + w + 2 - p[0]],
    [-d[1], p[1] - (y + 1)],
    [d[1], y + h - 1 - p[1]],
  ];
  for (const [a, b] of edges) {
    if (Math.abs(a) < 1e-9) {
      if (b < 0) return false;
    } else if (a < 0) t0 = Math.max(t0, b / a);
    else t1 = Math.min(t1, b / a);
  }
  return t0 < t1;
}
