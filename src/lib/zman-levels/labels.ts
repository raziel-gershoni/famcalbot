// The circle's labels: who sits where round the ring, so that no two touch, none leaves the screen or covers the ring, and no ray
// runs through another's words. Midday stands over its dot and the night's middle under its own; the others are four groups, over
// and under the horizon on each side, each a column in the order of the day. Pure: the same day on the same screen is the same answer.

import { theta, type LevelDay, type LevelRow } from './day';
import { clamp, crosses, distance, meet, type Box, type Point } from './maths';
import type { Metrics } from './metrics';
import { BASE, type Measure } from './text';

export interface Label {
  key: string;
  row: LevelRow;
  /** The dot's angle on the ring. */
  th: number;
  /** The name on the circle, and the fast that begins or ends at the zman. */
  text: string;
  fast: string | null;
  /** 1: the words start at `x`, on the right of the ring; -1: they end at it, on the left; 0: centred on it. */
  side: -1 | 0 | 1;
  x: number;
  /** The top of the time, over the name. */
  y: number;
  w: number;
  h: number;
  timeLine: number;
  nameLine: number;
  /** The name's words in lines, and the fast's. */
  lines: number[][];
  fastLines: number[][];
  /** Where the ray from the dot ends; null: no ray, it would run across the circle. */
  end: Point | null;
  box: Box;
}

/** What a label says: the circle's name of a row, and its fast's. */
export interface LabelWords {
  name: (row: LevelRow) => string;
  fast: (row: LevelRow) => string | null;
}

/** A label while its place is looked for. */
interface Draft extends Label {
  want: number;
  lift: number;
  wide: boolean;
}

/** No words are nearer than this to the side of the screen. */
const LEAST_SIDE = 5;
/** A ray may touch the ring beside its dot; one that would go deeper runs across the circle, and is left out. */
const DEEP = 12;
/** The plag's long names stand under the rays of the zmanim before them; on the left only the longest names are in a ray's way. */
const BRACKET_RIGHT = 0.27;
const BRACKET_LEFT = 0.36;

/** A minute over or under the horizon still counts as on it: the sunrise and the sunset shown are rounded to theirs. */
const ON_HORIZON = 60;
export const isUp = (off: number, ring: { rise: number; set: number }): boolean => off >= ring.rise - ON_HORIZON && off <= ring.set + ON_HORIZON;

export function layoutLabels(day: LevelDay, m: Metrics, measure: Measure, words: LabelWords): Map<string, Label> {
  const { radius, cx, cy, timeSize, nameSize, timeLine, nameLine, roof } = m;
  const scale = nameSize / BASE;
  const horizon = cy + radius * Math.sin(theta(day.ring.rise));
  const edge = m.width / 2 - 8;
  const clear = radius + 19;
  // How far a word too long for the room beside the ring may come nearer to it: less as far down as the Magen Avraham's ring comes round it (canvas.ts countedHours)
  const { mga } = day.ring;
  const hisEnd = mga ? cy + 8 + radius * Math.max(Math.sin(theta(mga.start)), Math.sin(theta(mga.end))) : -Infinity;
  const give = (l: Draft): number => (l.y < hisEnd ? 2 : 6);
  const gap = m.small ? 4 : 6;
  const floor = m.floor + (m.small ? -8 : -14);

  const all = day.rows
    .filter((row): row is LevelRow & { off: number } => row.off !== null)
    .map((row): Draft => {
      const text = words.name(row);
      const fast = words.fast(row);
      return {
        key: row.key, row, th: theta(row.off), text, fast, side: 0, x: cx, y: 0, w: 0, h: 0, timeLine, nameLine,
        lines: measure.oneLine(text), fastLines: fast ? measure.oneLine(fast) : [], end: [cx, cy], box: [0, 0, 0, 0], want: 0, lift: 0, wide: false,
      };
    });
  const top = all.find((l) => l.key === 'CHATZOT') ?? null;
  const low = all.find((l) => l.key === 'CHATZOT_HALAYLA') ?? null;
  const rest = all.filter((l) => l !== top && l !== low);
  // By the half of the day it is of, not by its dot: near the midnight sun the dawn comes before the middle of the night, on the evening's side
  const isRight = (l: Draft): boolean => (l.row.off as number) > 0;
  const over = (l: Draft): boolean => isUp(l.row.off as number, day.ring);
  const nameWidth = (l: Draft, side: number): number => measure.flow(l.text, l.lines, 600, scale, side, 0, 0, l.nameLine).width;
  /** Half the ring's width (and the room round it) at the nearest height between a and b. */
  const ringAt = (a: number, b: number): number => {
    const off = a > cy ? a - cy : b < cy ? cy - b : 0;
    return off >= clear ? 0 : Math.sqrt(clear * clear - off * off);
  };

  for (const l of [top, low]) if (l) l.lines = measure.wrap(l.text, 110 / scale);
  const topHalf = top ? Math.max(22, nameWidth(top, 0) / 2) : 0;
  const lowHalf = low ? Math.max(22, nameWidth(low, 0) / 2) + 6 : 0;
  if (low) {
    low.h = timeLine + nameLine * (low.lines.length + low.fastLines.length);
    low.y = cy + radius + 20;
  }
  /** The nearest a label from a to b may come to the middle: outside the ring, beside midday's words, and beside the night's middle. */
  const nearest = (a: number, b: number, above: boolean): number => Math.max(ringAt(a, b), above ? topHalf + 9 : low && b > low.y - 3 ? lowHalf : 0);

  /** The share of the screen's width a name with a bracket over the horizon may take on one line. */
  let bracketed = BRACKET_RIGHT;
  for (const right of [true, false]) {
    // each side's two columns, from the top down
    const column = rest.filter((l) => isRight(l) === right);
    if (!right) column.reverse();
    let split = column.filter(over).length;
    bracketed = right ? BRACKET_RIGHT : BRACKET_LEFT;
    /** Stacks the side with its first `n` labels over the horizon; gives how many pixels do not fit over it, and under it. */
    const place = (n: number): [over: number, under: number] => {
      const beyond = (g: Draft[], to: number): number => (g.length ? Math.max(0, g[g.length - 1].y + g[g.length - 1].h - to - 0.5) : 0);
      stack(column.slice(0, n), roof, horizon - 5, true);
      stack(column.slice(n), horizon + 7, floor, false);
      return [beyond(column.slice(0, n), horizon - 5), beyond(column.slice(n), floor)];
    };
    // A short winter day has little sky for a Friday's zmanim, and a northern summer little land for the night's: where they do not
    // fit, the one nearest the horizon stands on its other side
    let [high, deep] = place(split);
    const step = high > deep ? -1 : 1;
    while (high + deep > 0 && split + step >= 0 && split + step <= column.length) {
      const [h, d] = place(split + step);
      if (h + d >= high + deep) break;
      split += step;
      [high, deep] = [h, d];
    }
    // where a ray finds no way past a long name, the names with a bracket break at it on this side too
    for (const atBracket of right ? [BRACKET_RIGHT] : [BRACKET_LEFT, BRACKET_RIGHT]) {
      bracketed = atBracket;
      place(split);
      const clean = reachOut(column.slice(0, split), true);
      reachOut(column.slice(split), false);
      if (clean) break;
    }
  }

  /** How high each label of a group stands: near its dot, in order, with room between them, inside the group's own part of the screen. */
  function stack(g: Draft[], from: number, to: number, above: boolean): void {
    if (g.length === 0) return;
    const reach = clamp((cy - radius - roof) * 0.45, 50, 110);
    const air = clamp((to - from - g.reduce((s) => s + timeLine + 1.5 * nameLine, 0)) / g.length / 2, gap, above ? 13 : 9);
    let full = false;
    for (const l of g) {
      Object.assign(l, { side: isRight(l) ? 1 : -1, lift: 0, wide: false, timeLine, nameLine, lines: measure.oneLine(l.text), fastLines: l.fast ? measure.oneLine(l.fast) : [] });
    }
    for (let pass = 0; pass < 14; pass++) {
      g.forEach((l, i) => {
        l.h = l.timeLine + l.nameLine * (l.lines.length + l.fastLines.length);
        l.want = l.lift + (above ? cy + (radius + reach) * Math.sin(l.th) - l.h / 2 : cy + (radius + 34) * Math.sin(l.th) - l.h / 2 + i * 16);
      });
      if (!full && to - from - g.reduce((s, l) => s + l.h + 1, 0) < 0) { // a full Friday on a small screen stands closer, its lines too
        full = true;
        for (const l of g) {
          l.h -= 1 + l.lines.length + l.fastLines.length;
          l.timeLine = timeLine - 1;
          l.nameLine = nameLine - 1;
        }
      }
      const spare = (to - from - g.reduce((s, l) => s + l.h, 0)) / Math.max(1, g.length - 1);
      const between = Math.min(air, Math.max(1, spare));
      const before: number[] = [];
      let sum = 0;
      for (const l of g) {
        before.push(sum);
        sum += l.h + between;
      }
      // the nearest places in order, with room between them (pool adjacent violators), then pushed inside the region
      const pools: Array<{ at: number; weight: number; n: number }> = [];
      g.forEach((l, i) => {
        pools.push({ at: l.want - before[i], weight: l.lift ? 8 : 1, n: 1 });
        while (pools.length > 1 && pools[pools.length - 2].at > pools[pools.length - 1].at) {
          const b = pools.pop() as (typeof pools)[number];
          const a = pools.pop() as (typeof pools)[number];
          pools.push({ at: (a.at * a.weight + b.at * b.weight) / (a.weight + b.weight), weight: a.weight + b.weight, n: a.n + b.n });
        }
      });
      let i = 0;
      for (const pool of pools) for (let c = 0; c < pool.n; c++, i++) g[i].y = clamp(pool.at, from, Math.max(from, to - sum + between)) + before[i];
      if (!above) { // a ray under the horizon stays short
        g.forEach((l, n) => {
          const prev = g[n - 1];
          if (!l.wide) l.y = Math.min(l.y, Math.max(cy + m.pin * Math.sin(l.th) + (n ? 36 : 26), prev ? prev.y + prev.h + 6 : from));
        });
      }
      for (const l of g) {
        const near = nearest(l.y, l.y + l.h, above);
        // the plag's long names (and the Baal HaTanya's Shema) break at the bracket, so the rays before them pass
        const bracket = above && l.text.includes('(') ? m.width * bracketed : 999;
        const lines = measure.wrap(l.text, Math.min(edge - near, bracket) / scale);
        if (pass % 4 < 3 || lines.length > l.lines.length) l.lines = lines;
        if (l.fast) l.fastLines = measure.wrap(l.fast, (edge - near) / scale);
        // a word too long for the room beside the ring: the label goes down to where the ring leaves more
        l.wide ||= !above && nameWidth(l, 1) > m.width / 2 - LEAST_SIDE - near + give(l);
        if ((l.lines.length > 2 || l.wide) && pass < 11) l.lift += above ? -12 : 10; // three lines: rather a longer ray, where there is room
      }
    }
  }

  /**
   * How far out each label stands: on a wide arch over the ring, pulled in when the words need the room, and at the first place where
   * no ray (its own included) runs through the words of a label nearer the horizon. False when one found no such place.
   */
  function reachOut(g: Draft[], above: boolean): boolean {
    let clean = true;
    const placed: Array<{ box: Box; dot: Point; end: Point | null }> = [];
    for (const l of above ? [...g].reverse() : g) {
      const w = Math.max((41 * timeSize) / BASE, nameWidth(l, 1), l.fast ? measure.flow(l.fast, l.fastLines, 600, scale, 1, 0, 0, l.nameLine).width : 0);
      const height = Math.abs(l.y + l.timeLine / 2 - cy);
      const arch = (radius + 24) * Math.sqrt(Math.max(0, 1 - (height / (above ? radius + 150 : radius + 120)) ** 2));
      const near = nearest(l.y, l.y + l.h, above);
      const dot: Point = [m.pin * Math.abs(Math.cos(l.th)), cy + m.pin * Math.sin(l.th)];
      const far = Math.max(near, Math.min(arch, edge - w));
      const across = Math.cos(l.th) * l.side < 0; // its dot is past the bottom: a ray would run under or through the circle
      const tries: number[] = [];
      for (let o = far; o >= near - 0.01; o -= 2) tries.push(o);
      for (let o = far + 2; o <= edge - w; o += 2) tries.push(o);
      let pick: { off: number; end: Point } | null = null;
      let tangled: { off: number; end: Point } | null = null;
      for (const off of tries) {
        const beside = above ? l.y + l.h + 2 : l.y - 1;
        const ends: Point[] = [[off - 5, l.y + l.timeLine / 2], [clamp(dot[0], off + 4, off + 24), beside], [off + 2, beside]];
        for (const end of ends) {
          const box: Box = [off, l.y, w, l.h];
          if (placed.some((o) => o.end && crosses(o.dot, o.end, box))) continue;
          if (!across && (crosses(dot, end, box) || placed.some((o) => crosses(dot, end, o.box)))) continue;
          if (!across && placed.some((o) => o.end && meet(dot, end, o.dot, o.end))) {
            tangled ??= { off, end };
            continue;
          }
          pick = { off, end };
          break;
        }
        if (pick) break;
      }
      clean &&= pick !== null || tangled !== null;
      const found = pick ?? tangled ?? { off: near, end: [near - 5, l.y + l.timeLine / 2] as Point };
      const over = Math.max(0, found.off + w - (m.width / 2 - LEAST_SIDE)); // words too wide for the room beside the ring come a little nearer to it
      const off = found.off - over;
      const to: Point = [found.end[0] - over, found.end[1]];
      const end = across || distance([0, cy], dot, to) < radius - DEEP ? null : to;
      placed.push({ box: [off, l.y, w, l.h], dot, end });
      l.x = cx + l.side * off;
      l.w = w;
      l.end = end && [cx + l.side * end[0], end[1]];
    }
    return clean;
  }

  if (top) { // midday stands over its own dot, above every label that would touch it
    top.h = timeLine + nameLine * top.lines.length;
    let y = cy - radius - (m.small ? 78 : 104) - top.h / 2;
    for (const l of rest) if (over(l) && Math.abs(l.x - cx) < topHalf + 6) y = Math.min(y, l.y - top.h - 3);
    const after = all.find((l) => l.key === 'MINCHA_GEDOLA');
    if (after) y = Math.min(y, after.y + timeLine / 2 - top.h - 5); // the ray beside it passes under its words
    top.y = Math.max(roof - (m.small ? 5 : 3), y);
    const half = Math.max(41, nameWidth(top, 0)) / 2 - 1;
    // where there is no height left for that (the first days the sun comes back to the far north), its ray is left out
    for (const l of rest) if (l.end && crosses([cx + m.pin * Math.cos(l.th), cy + m.pin * Math.sin(l.th)], l.end, [cx - half, top.y + 1, 2 * half, top.h - 2])) l.end = null;
  }
  if (low) { // the night's midpoint gives way downwards if a label under the horizon comes that low
    for (const l of rest) if (!over(l) && Math.abs(l.x - cx) < lowHalf && l.y + l.h > low.y) low.y = Math.max(low.y, l.y + l.h + 3);
  }

  const out = new Map<string, Label>();
  for (const l of all) {
    if (l === top || l === low) {
      l.w = Math.max(41, nameWidth(l, 0));
      l.end = l === top ? [cx, l.y + l.h + 3] : [cx, l.y - 3];
    }
    l.box = [l.side === 1 ? l.x : l.side === -1 ? l.x - l.w : l.x - l.w / 2, l.y, l.w, l.h];
    out.set(l.key, l);
  }
  return out;
}
