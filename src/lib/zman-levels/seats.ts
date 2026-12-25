// From the wheel to the circle and back: how the labels travel. Every label goes with its dot: beside it, then, while the dot passes
// the top, over it, then on its other side; two that are close change places side by side and never through each other; and on the way
// they are bodies that push each other aside. Where words would still meet, a name steps back and its time stays to be read.

import { clamp, crosses, ease, mix, mixPoint, spring, type Box, type Point } from './maths';
import type { SoftPlace } from './part';
import type { RowEl } from './row-el';
import type { RowForm, RowFrame, Scene, Seat } from './scene';
import { isUp, type Label } from './labels';
import { sunPlace, sunSize } from './sun';

/** A zman of the circle's day on its way: it has a label, a form on the wheel and a seat. */
export interface Rider extends RowFrame {
  label: NonNullable<RowFrame['label']>;
  seat: Seat;
}

/** Seats every label for this frame, softly. */
export function takeSeats(s: Scene, own: Rider[]): void {
  const { q } = s.frame;
  if (q < 1) carry(s, own);
  else for (const o of own) o.seat = settled(s, o);
  for (const o of own) glide(s, o);
  if (q < 1) push(s, own, false);
  draw(s, own);
  if (q < 1) {
    push(s, own, true);
    untangle(s, own);
  }
}

/** Where a label's ray ends; one without a ray has its dot's own side of the words, where nothing is drawn (canvas.ts rays). */
const endOf = (l: Label): Point => l.end ?? [l.x, l.y];

/** In the circle a label is where labels.ts put it, or between two days' places. */
function settled(s: Scene, { label: { a, b } }: Rider): Seat {
  const w = b ? s.view.w : 0;
  const y = b ?? a;
  const width = s.metrics.width;
  const x0 = mix(a.x, y.x, w);
  const x = a.side === 1 ? Math.min(x0, width - 5 - a.w) : a.side === -1 ? Math.max(x0, 5 + a.w) : x0;
  return { x, side: a.side, top: mix(a.y, y.y, w), w: a.w, h: a.h, left: x - (a.w * (1 - a.side)) / 2, end: mixPoint(endOf(a), endOf(y), w), lid: 0, to: [0, 0], shy: 1 };
}

/** A label's place while it is looked for. */
interface Body {
  o: Rider;
  /** How many labels it is from the one at the top. */
  far: number;
  right: boolean;
  side: number;
  w: number;
  h: number;
  x: number;
  top: number;
  up: boolean;
  /** It was in sight on the wheel, so it stays under the date from the first frame on. */
  inSight: boolean;
}

/** The label at the top stands highest and its neighbours step down on both sides. */
function carry(s: Scene, own: Rider[]): void {
  const { frame: g, metrics: m, view } = s;
  const { q, tuck, radius, cx } = g;
  const cy = g.anchor[1];
  const n = own.length;
  if (n === 0) return;
  const on = ease(q, 0, 0.12); // every rule comes in softly, so each name leaves the wheel from where it stood
  const topAngle = -Math.PI / 2;
  const angles = own.map((o) => o.a);
  const rim = cy - radius - mix(34, 96, q);
  const near1 = ease(q, 0.55, 1);
  const roof = Math.max(mix(0, m.roof, ease(q, 0, 0.25)), g.under + 4);
  let k: number; // which label is at the top, as a fraction
  if (angles[0] >= topAngle) k = n > 1 ? (topAngle - angles[0]) / Math.max(0.05, angles[1] - angles[0]) : 0;
  else if (angles[n - 1] <= topAngle) k = n;
  else {
    k = 0;
    while (angles[k + 1] < topAngle) k++;
    k += (topAngle - angles[k]) / Math.max(1e-6, angles[k + 1] - angles[k]);
  }
  const bodies = own.map((o, j): Body => {
    const l = o.label.a;
    const far = j - k;
    const form = o.wheel as RowForm;
    const at3: Point = [m.cx + m.radius * Math.cos(l.th), m.cy + m.radius * Math.sin(l.th)];
    let side = clamp(far / 0.9, -1, 1);
    if (j === n - 1) side *= ease((Math.PI / 2 - o.a) / 0.7);
    side = mix(mix(1, side, on), l.side, ease(q, 0.85, 1));
    const w = mix(52 + form.w, l.w, tuck);
    const h = mix(form.h, l.h, ease(tuck, 0, 0.6));
    const beside = o.at[1] - h / 2;
    const flat = clamp(s.flat(o.i), -1.5, 1.5);
    return {
      o, far: Math.abs(far), right: far >= 0, side, w, h,
      x: o.at[0] + side * mix(24, l.side ? (l.x - at3[0]) * l.side : 14, q),
      top: mix(mix(beside, Math.min(beside, Math.max(rim - h, roof) + Math.abs(far) * 34), on), o.at[1] + l.y - at3[1], near1),
      up: isUp(o.row.off as number, view.ring),
      inSight: m.anchor[1][1] + Math.sin(flat) / m.wheelBend - form.h / 2 > m.sheetTop[1] + m.head - 8,
    };
  });

  const slack = (hold: number, px: number): number => (hold > 0.001 ? (1 / hold - 1) * px : 1e9); // a rule that only starts to hold leaves room at first, so nothing jumps when it does
  const sun = sunPlace(s);
  const disc = s.point(sun.a, sun.out);
  const sunR = (sunSize(s) / 2) * sun.shown * (1 - ease(q, 0.7, 0.95));
  const left = (b: Body): number => b.x - (b.w * (1 - b.side)) / 2;
  const clear = radius + mix(9, 11, q) - 18 * (1 - on);
  const halves = ease(q, 0.36, 0.56);
  const loose = 1 - ease(q, 0.75, 1);
  const late = mix(-200, roof, ease(q, 0, 0.25)); // one that was scrolled away over the date comes later
  for (let pass = 0; pass < 140; pass++) {
    let calm = true;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { // the one nearer the top stands above the other; the two at the top change over side by side
      const [hi, lo] = bodies[i].far < bodies[j].far ? [bodies[i], bodies[j]] : [bodies[j], bodies[i]];
      const a1 = left(hi);
      const a2 = left(lo);
      const gap = Math.max(a2 - a1 - hi.w, a1 - a2 - lo.w);
      const step = hi.right === lo.right ? 1 : clamp((lo.far - hi.far) / 0.6, 0, 1) * clamp((1 - hi.far) / 0.4, 0, 1);
      const both = ease(a1, -14, 6) * ease(a2, -14, 6);
      const must = Math.max(step * loose, 1 - ease(gap, 3, 16)) * both * on;
      const over = hi.top + hi.h + 2 - lo.top - slack(must, 50);
      if (over > 0.1) {
        hi.top -= over * 0.7;
        lo.top += over * 0.7;
        calm = false;
      }
    }
    for (const b of bodies) { // outside the ring; on its own side of the horizon; under the date; on the screen
      const x = left(b);
      const near = Math.hypot(clamp(cx, x, x + b.w) - cx, clamp(cy, b.top, b.top + b.h) - cy);
      if (near < clear - 0.1) {
        calm = false;
        b.x += (clear - near) * Math.cos(b.o.a);
        b.top += (clear - near) * Math.sin(b.o.a);
      }
      const dx = left(b) - disc[0];
      const dy = Math.max(b.top + 1 - disc[1], 0, disc[1] - b.top - b.h + 1);
      if (b.side > 0.9 && dx > -b.w / 2 && dy < sunR) { // beside the sun, not under it
        const need = Math.sqrt(sunR * sunR - dy * dy) - dx;
        if (need > 0.1) b.x += need;
      }
      const cross = (b.up ? b.top + b.h + 4 - g.horizon : g.horizon + 5 - b.top) - slack(b.up ? halves : halves * ease(b.o.at[1] - g.horizon, -40, 6), 90);
      if (cross > 0.1) {
        b.top += b.up ? -cross : cross;
        calm = false;
      }
      const least = b.inSight ? roof : late;
      if (b.top < least - 0.1) {
        b.top = least;
        calm = false;
      }
      const out = left(b) + b.w - (m.width - 6);
      if (out > 0) b.x -= out;
      const lost = 6 - left(b);
      if (lost > 0 && b.far < 3.5) b.x += lost * ease(3.5 - b.far) * ease(q, 0.5, 0.7) * (1 - ease(q, 0.8, 0.9));
    }
    if (calm) break;
  }

  bodies.forEach((b, j) => {
    const { o } = b;
    const l = o.label.a;
    const x = left(b);
    const box: Box = [x, b.top, b.w, b.h];
    const turned = b.side < 0 ? -1 : 1;
    const side = Math.abs(b.side);
    const rayEnd = endOf(l);
    const rel = [(rayEnd[0] - l.x) * (l.side || 1), rayEnd[1] - l.y];
    const near: Point = [clamp(o.at[0], x - 4, x + b.w + 4), clamp(o.at[1], b.top - 3, b.top + b.h + 3)];
    const under: Point = [x + b.w / 2, b.top + b.h + 3];
    let end = l.side ? mixPoint(under, [b.x + turned * rel[0], b.top + rel[1]], side) : j === n - 1 ? near : mixPoint(under, near, side);
    if (crosses(o.at, end, box)) end = near; // a ray never runs through its own words
    o.seat = { x: b.x, side: b.side, top: b.top, w: b.w, h: b.h, left: x, end, lid: b.inSight ? g.under : late - 4, to: [0, 0], shy: 1 };
  });
}

/** Where two dots are close, their labels change places within a hair of the way: each follows its seat like a weight on a spring, so it starts and stops softly. */
function glide(s: Scene, o: Rider): void {
  const { el, seat, at } = o;
  seat.to = [seat.left + seat.w / 2, seat.top + seat.h / 2];
  const to = [seat.x - at[0], seat.top - at[1], seat.side, seat.end[0] - at[0], seat.end[1] - at[1]];
  const rest = (): void => {
    el.seat = to;
    el.seatSpeed = [0, 0, 0, 0, 0];
  };
  if (!el.seat || s.still || s.view.w) return rest();
  const from = el.seat;
  const k = mix(1500, 420, ease(s.frame.q, 0, 0.15));
  let still = true;
  const v = to.map((x, i) => {
    const [a, speed] = spring(from[i], el.seatSpeed[i], x, k, 2 * Math.sqrt(k), s.step);
    el.seatSpeed[i] = speed;
    if (Math.abs(x - a) > 0.15 || Math.abs(speed) > 2) still = false;
    return a;
  });
  if (still) return rest();
  el.seat = v;
  s.dirty = true;
  const x = at[0] + v[0];
  Object.assign(seat, { x, top: at[1] + v[1], side: v[2], left: x - (seat.w * (1 - v[2])) / 2, end: [at[0] + v[3], at[1] + v[4]] });
}

/** Two that meet push each other aside, a little in every frame, and none goes into the ring. `drawn`: once more where they are drawn, which is a little behind. */
function push(s: Scene, own: Rider[], drawn: boolean): void {
  const { q, cx, radius, anchor } = s.frame;
  const cy = anchor[1];
  const on = ease(q, 0, 0.12);
  const riders = own.filter((o) => o.seat.left > -o.seat.w);
  const from = new Map(riders.map((o) => [o, [o.seat.x, o.seat.top]]));
  const rim = radius + 7 - 18 * (1 - on);
  for (let pass = 0; pass < (drawn ? 1 : 6); pass++) {
    let calm = true;
    for (let i = 0; i < riders.length; i++) for (let j = i + 1; j < riders.length; j++) {
      const a = riders[i].seat;
      const b = riders[j].seat;
      const x = Math.min(a.left + a.w - b.left, b.left + b.w - a.left) + 4;
      const y = Math.min(a.top + a.h - b.top, b.top + b.h - a.top) + 1;
      if (x <= 0.1 || y <= 0.1) continue;
      // apart the way they are going to stand
      const tx = a.to[0] - b.to[0];
      const ty = a.to[1] - b.to[1];
      const upright = Math.abs(ty) - (a.h + b.h) / 2 > Math.abs(tx) - (a.w + b.w) / 2 || y < x * 0.5;
      const way = Math.sign(upright ? ty : tx) || 1;
      const need = upright ? (a.h + b.h) / 2 + 1 - way * (a.top + a.h / 2 - b.top - b.h / 2) : (a.w + b.w) / 2 + 4 - way * (a.left + a.w / 2 - b.left - b.w / 2);
      const wrong = need > (upright ? y : x) + 1;
      const most = drawn ? 3 : pass ? (wrong ? 0 : 3) : wrong ? 5 : 6;
      const d = on * way * Math.min(need / 2, most);
      if (Math.abs(d) < 0.05) continue;
      calm = false;
      if (upright) {
        a.top += d;
        b.top -= d;
      } else {
        a.x += d;
        a.left += d;
        b.x -= d;
        b.left -= d;
      }
    }
    for (const { seat: b } of riders) {
      const dx = clamp(cx, b.left, b.left + b.w) - cx;
      const dy = clamp(cy, b.top, b.top + b.h) - cy;
      const d = Math.hypot(dx, dy);
      const by = rim - d;
      if (by > 0.1 && d > 1) {
        b.x += (dx / d) * by;
        b.left += (dx / d) * by;
        b.top += (dy / d) * by;
      }
    }
    for (const { seat: b } of riders) {
      if (b.top >= b.lid) continue;
      // never over the date: rather a little to the side of the ring
      b.top = b.lid;
      calm = false;
      const dy = clamp(cy, b.top, b.top + b.h) - cy;
      const out = Math.sqrt(Math.max(0, rim * rim - dy * dy));
      const by = b.left + b.w / 2 > cx ? Math.max(0, cx + out - b.left) : Math.min(0, cx - out - b.left - b.w);
      const go = clamp(by, -1, 1);
      b.x += go;
      b.left += go;
    }
    if (calm) break;
  }
  for (const [o, [x, top]] of from) {
    const far = o.seat.x - x;
    const dx = clamp(far, -12, 12);
    o.seat.x += dx - far;
    o.seat.left += dx - far;
    const dy = o.seat.top - top;
    if (!dx && !dy) continue;
    o.seat.end = [o.seat.end[0] + dx, o.seat.end[1] + dy];
    if (drawn && o.el.out) {
      o.el.out.x += dx;
      o.el.out.y += dy;
    } else if (o.el.seat) {
      const v = [...o.el.seat];
      v[0] += dx;
      v[1] += dy;
      v[3] += dx;
      v[4] += dy;
      o.el.seat = v;
    }
  }
}

/**
 * Nothing hops: a place that leaps in one frame (a name that breaks at another word, two labels that change sides) is followed, a
 * little faster in each frame, and reached softly; a place that moves evenly is not held back at all. Gives where to draw.
 */
export function soft(s: Scene, was: SoftPlace | null, x: number, y: number): SoftPlace {
  if (!was || s.still || s.view.w) return { x, y, targetX: x, targetY: y, speed: 0, pull: 0 };
  const n = clamp(s.step * 60, 0.5, 2.1);
  let vx = x - was.targetX;
  let vy = y - was.targetY;
  const moved = Math.hypot(vx, vy);
  const most = (was.speed + 3) * n;
  if (moved > most) {
    vx *= most / moved;
    vy *= most / moved;
  }
  const gx = x - was.x - vx;
  const gy = y - was.y - vy;
  const gap = Math.hypot(gx, gy);
  let pull = Math.min(gap * (1 - 0.78 ** n), (was.pull + 2.5) * n);
  if (gap < 0.3) pull = gap;
  else s.dirty = true;
  const f = gap ? pull / gap : 0;
  return { x: was.x + vx + gx * f, y: was.y + vy + gy * f, targetX: x, targetY: y, speed: Math.min(moved, most) / n, pull: pull / n };
}

/** The labels as they are drawn. */
function draw(s: Scene, own: Rider[]): void {
  for (const { el, seat: b } of own) {
    const at = (el.out = soft(s, el.out, b.left + b.w / 2, b.top));
    const over = s.frame.q < 1 ? Math.max(0, at.x + b.w / 2 - s.metrics.width + 5) : 0;
    at.x -= over;
    const dx = at.x - b.left - b.w / 2;
    const dy = at.y - b.top;
    if (!dx && !dy) continue;
    b.x += dx;
    b.left += dx;
    b.top += dy;
    b.end = [b.end[0] + dx, b.end[1] + dy];
  }
}

/** On the way a ray may meet the words of another label: it steps aside until they have parted. */
function untangle(s: Scene, own: Rider[]): void {
  for (const o of own) {
    const met = own.some(({ seat: x }, j) => own[j] !== o && o.label.a.end !== null && x.left > -40 && crosses(o.at, o.seat.end, [x.left, x.top + 2, x.w, x.h - 4]));
    o.ray = s.flip(o.el.flips, 'ray', !met, 0.12);
  }
}

/** Seconds for a name to step back, and to come again. */
const AWAY = 0.034;
const HOME = 0.09;

/**
 * Two that still meet on the way never lie over each other. A time stays to be read: it is the name that steps back, softly, when it
 * would run into another zman's time, or into the name of one nearer the next zman, and it comes back as softly. Where two times meet
 * for a moment one of them goes to half. None passes over the date, nor over the line.
 */
export function giveWay(s: Scene, own: Rider[]): void {
  const { frame: g, step, still } = s;
  const t = g.title;
  const rank = (o: Rider): number => (o.next ? 99 : o.row.accent ? 5 : 0) - Math.abs(o.i - s.next);
  const order = [...own].sort((a, b) => rank(b) - rank(a));
  const times: Array<{ o: Rider; box: Box }> = [];
  const names: Array<{ o: Rider; box: Box }> = [];
  // who will meet is seen a moment before: the way each has gone in this frame, carried on
  const ahead = Math.min(3, 0.034 / step);
  const soon = new Map<Box, Box>();
  for (const o of own) for (const x of o.say) {
    const [a, b] = x.part.seenIn < 0 ? x.at : x.part.at;
    const [X, Y, w, h] = x.box;
    const go = x.part.seenIn === s.frames - 1 ? ahead : 0;
    soon.set(x.box, [X + clamp(x.at[0] - a, -25, 25) * go, Y + clamp(x.at[1] - b, -25, 25) * go, w, h]);
    x.part.at = x.at;
    x.part.seenIn = s.frames;
  }
  const near = ([x, y, w, h]: Box, [X, Y, W, H]: Box): number => ease(Math.min(x + w - X, X + W - x) + 4, 0, 5) * ease(Math.min(y + h - Y, Y + H - y) + 2.5, 0, 3);
  const meets = (a: Box, b: Box): number => Math.max(near(a, b), near(soon.get(a) ?? a, soon.get(b) ?? b));
  const offDate = (b: Box): number => (t ? ease(Math.max(t.x - b[0] - b[2], b[0] - t.x - t.w, b[1] - t.low), 0, 5) : 1);
  const offLine = ([x, y, w, h]: Box): number => ease(Math.hypot(clamp(g.cx, x, x + w) - g.cx, clamp(g.anchor[1], y, y + h) - g.anchor[1]), g.radius - 1, g.radius + 4);
  const turn = (el: RowEl, k: 'shy' | 'mute', to: number): number => {
    const was = el[k];
    el[k] = still ? to : clamp(to, was - step / AWAY, was + step / HOME);
    if (el[k] !== to) s.dirty = true;
    return el[k];
  };
  for (const o of order) {
    const { box } = o.say[0];
    let to = 1;
    for (const f of times) to = Math.min(to, 1 - near(box, f.box) / 2);
    o.el.shy = Math.min(turn(o.el, 'shy', to), offDate(box));
    if (o.el.shy > 0.15) times.push({ o, box });
  }
  for (const o of order) {
    const mine = o.say.slice(1).filter((x) => x.shown > 0.02).map((x) => x.box);
    let to = 1;
    let clear = o.el.shy;
    for (const box of mine) {
      clear = Math.min(clear, offDate(box), offLine(box));
      for (const f of [...times, ...names]) if (f.o !== o) to = Math.min(to, 1 - meets(box, f.box));
    }
    o.el.mute = Math.min(turn(o.el, 'mute', to), clear);
    if (o.el.mute > 0.15) for (const box of mine) names.push({ o, box });
  }
}

/** At rest, on either end of the way, one that gave way finishes coming back. */
export function comeBack(s: Scene, el: RowEl): void {
  for (const k of ['shy', 'mute'] as const) {
    if (el[k] >= 1) {
      el[k] = 1;
      continue;
    }
    s.dirty = true;
    el[k] = Math.min(1, s.still ? 1 : el[k] + s.step / HOME);
  }
}
