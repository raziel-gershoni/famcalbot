// What one drawing knows while it runs: the days, the sizes, the words, where the person is (the level, the place in the list, the day
// in the circle, the chosen zman, the sun in the hand) and this frame's geometry. Every other file takes the scene it draws or moves;
// nothing is kept outside it, so two drawings on one page never meet.
//
// Everything is worked out as it is read from left to right: the line at the left, each name after its time, the circle clockwise.
// Hebrew is that same drawing in a mirror, at every level and on every frame between them: only places turn, and only where a thing is
// put on the screen (seen, inside, the canvas's own transform) or a finger is read (pointer.ts). Letters, digits and the sun never do.

import { zmanCount, type ZmanCountUnit } from '../calendar-view/zman-how';
import { CREAM, inksOn, lineAt, mapStops, mixRgb, pageOf, skyStops, via, type Inks, type Rgb, type Stops } from './colours';
import { curveAt, dayStart, early, FLAT, placeList, pointOn, spread, type Curve } from './curve';
import { mixRing, oneTurn, theta, type LevelDay, type LevelRow, type RingShape } from './day';
import { layoutLabels, type Label } from './labels';
import { clamp, ease, mix, type Box, type Point } from './maths';
import type { Metrics } from './metrics';
import type { Part } from './part';
import type { RowEl } from './row-el';
import type { Stage } from './stage';
import type { Measure } from './text';
import type { Timeline } from './timeline';
import type { DrawingWords } from './words';

export type CircleView = 'watch' | 'study';
export type Flips = Map<string, number>;

/** The sun in the hand, or on its way back from it. `n` is the day it has been taken to, `n0` the one it started on. */
export interface Hold {
  off: number;
  grab: number;
  n: number;
  n0: number;
  /** The land under the circle keeps its colour while the sky changes. */
  land: Rgb | null;
  home: { from: number; to: number; t: number } | null;
}

export type DragMode = 'wait' | 'list' | 'days' | 'sun' | 'none';
export interface Drag {
  id: number;
  x0: number;
  y0: number;
  y: number;
  mode: DragMode;
  sun: { off: number; grab: number } | null;
  button: HTMLElement | null;
  t0: number;
  v0: number;
  day0: number;
  log: Array<[t: number, x: number, y: number]>;
  zone: 'button' | 'sky' | 'list' | 'outside' | 'none';
}

/** The circle's day, or a blend of two while a swipe is between them. */
export interface DayView {
  n: number;
  /** The other day, and how much of it. */
  o: number;
  w: number;
  mid: number;
  ring: RingShape;
  /** The horizon's height on the screen. */
  horizon: number;
}

/** The stretches a chosen zman is counted by, in seconds from the day's midday. */
export interface Counted {
  key: string;
  unit: ZmanCountUnit;
  /** The rows the count starts at. */
  rows: string[];
  parts: Array<{ from: number; to: number; hour: number; hours: number }>;
}

/** A word of a label as it will be laid: where, how wide, its scale and how clearly. */
export interface Said {
  part: Part;
  at: Point;
  width: number;
  scale: number;
  shown: number;
  box: Box;
}

/** Where a label is on its way: `x` and `side` as in Measure.flow, its top, its size, and the end of its ray. */
export interface Seat {
  x: number;
  side: number;
  top: number;
  w: number;
  h: number;
  left: number;
  end: Point;
  /** The highest it may stand: under the date. */
  lid: number;
  /** Where its middle is going to stand. */
  to: Point;
  shy: number;
}

/** A row's words in the list or on the wheel, from its dot: the time, each word of the name, and the line under them. */
export interface RowForm {
  time: Point;
  name: Point[];
  under: Point;
  w: number;
  h: number;
  lines: number[][];
  /** On the wheel: 1 when the name is unfolded into one line, and between while it unfolds. */
  free: number;
  /** Going to or from the list: the words that are on the second line, and the name on one line. */
  moved: Set<number>;
  one: Point[] | null;
}

/** One zman in one frame. */
export interface RowFrame {
  i: number;
  row: LevelRow;
  el: RowEl;
  /** Its angle on the curve and the point there. */
  a: number;
  at: Point;
  /** Its label in the circle, when it is of the circle's day and has a time. */
  label: LabelView | null;
  next: boolean;
  past: boolean;
  alpha: number;
  /** The next one, or the chosen one: a bigger dot. */
  big: boolean;
  dot: Rgb;
  list: RowForm | null;
  /** The list's name broken as the wheel breaks it. */
  listAs: ((lines: number[][], y: number) => Point[]) | null;
  wheel: RowForm | null;
  seat: Seat | null;
  box: Box | null;
  ink: Rgb;
  seen: number;
  ray: number;
  say: Said[];
  dimmed: number;
}

/** A label in the circle, on its way to another day's place. */
export interface LabelView {
  a: Label;
  b: Label | null;
  th: number;
  fade: number;
}

/** This frame's geometry and colours. */
export interface Frame extends Curve {
  /** How far "back to now" has come: the rows end over it. */
  away: number;
  /** The line's thickness, or the thick ring's; how much of the thick ring, of what it tells, and how far the zmanim that are not chosen step back. */
  band: number;
  thick: number;
  told: number;
  study: number;
  dim: number;
  /** The line's outer edge, inner edge and middle, from the curve. */
  outer: number;
  inner: number;
  middle: number;
  /** The sheet's top, and the title's line over the rows. */
  top: number;
  listY: number;
  /** The sun in the hand is a little bigger. */
  grip: number;
  home: number;
  dateY: number;
  /** Each name goes under its time on the way to the circle. */
  tuck: number;
  /** The sky opens over the horizon. */
  sky: number;
  /** Where the date ends. */
  under: number;
  focus: number;
  lead: number;
  day: number;
  /** The items in sight, first and last. */
  u0: number;
  u1: number;
  ids: number[];
  rows: RowFrame[];
  title: { x: number; y: number; w: number; h: number; low: number; day: number } | null;
  /** What is at the anchor once the wheel is at rest: what the names' lines are broken for all along the way. */
  wheelFocus: number | null;
  page: Rgb;
  stops: Stops;
  ground: Rgb;
  horizon: number;
  /** How much of the face inside the ring is cream. */
  cream: number;
  counted: Counted | null;
}

interface SkyNow {
  stops: Stops;
  ground: Rgb;
  day: boolean;
  from: { stops: Stops; ground: Rgb; t: number } | null;
}

export class Scene {
  metrics!: Metrics;
  /** The canvas's font family: the one the page really has. */
  font = 'sans-serif';
  frame!: Frame;
  view!: DayView;

  // ---- Where the person is ----
  /** The level: 0 the list, 1 the wheel, 2 the circle; where it is going; and the way there (way.ts). */
  p = 0;
  goal: number | null = null;
  way = 0;
  aim = 0;
  waySpeed = 0;
  /** The place in the list at the anchor; its speed; whether now is followed, or is being gone back to; a pull past an end. */
  u = 0;
  uSpeed = 0;
  follow = true;
  homing = false;
  give = 0;
  /** The day that holds the title while the levels change. */
  keep: number | null = null;
  /** The sun's place in the list. */
  sunU: number | null = null;
  /** The circle's day, a fraction under a swipe; its speed; where it is going. */
  day = 0;
  daySpeed = 0;
  dayGoal: number | null = null;
  /** The chosen zman; how far the others have stepped back; how much of its count has run. */
  chosen: string | null = null;
  chosenShown = 0;
  chosenTo = 0;
  run = 1;
  runSeconds = 1;
  hold: Hold | null = null;
  drag: Drag | null = null;
  mode: CircleView = 'watch';
  /** What the hints under the circle teach was done: a zman was chosen, another day was swiped to. */
  tapped = false;
  swiped = false;

  // ---- Time ----
  /** Now, in epoch seconds; the number of its day (-1 while it is not loaded) and that day as it was last known. */
  today = -1;
  wasToday: string | null = null;
  todayDay: LevelDay | null = null;
  /** The moment shown (the sun in the hand moves it), and the next zman after it (-1 when none is loaded). */
  shownTime = 0;
  next = -1;

  // ---- The frame's own ----
  /** Seconds since the last frame; no transitions in this one; another one is needed; how many there were. */
  step = 1 / 60;
  snap = true;
  dirty = true;
  frames = 0;
  readonly flips: Flips = new Map();
  sky: SkyNow | null = null;
  readonly pool = new Map<string, RowEl>();
  private readonly layouts = new Map<string, Map<string, Label>>();
  private readonly lineMemo = new Map<number, Rgb>();

  constructor(
    readonly stage: Stage,
    readonly words: DrawingWords,
    readonly mirrored: boolean,
    readonly measure: Measure,
    public timeline: Timeline,
    public now: number,
    public dark: boolean,
    /** Every change of level at once, and nothing glides (prefers-reduced-motion). */
    public reduced: boolean,
  ) {}

  /** The sheet throws a shade on what is over it; not where the screen's own edge would cut it off square (setShade). */
  shade = true;

  // ---- Placing ----

  /** The left edge on the screen of a thing `w` wide that stands at x in the drawing; and the same for a part, from its row's own place. */
  seen(x: number, w = 0): number {
    return this.mirrored ? this.metrics.width - x - w : x;
  }
  inside(x: number, w: number): number {
    return this.mirrored ? -x - w : x;
  }

  point(a: number, out = 0): Point {
    return pointOn(this.frame, a, out);
  }
  /** How far down the line from the anchor, and its angle on the line or the wheel. */
  along(u: number): number {
    const { e, focus } = this.frame;
    return this.timeline.posOf(u, e) - focus + spread(u, this.sunU ?? 0, e);
  }
  flat(u: number): number {
    return this.along(u) * Math.max(this.frame.q ? this.metrics.wheelBend : this.frame.bend, FLAT);
  }
  /** An item's angle: its place in the list, its time in the circle, and between them on the way. */
  angle(u: number, th: number): number {
    const { q } = this.frame;
    return q === 0 ? this.flat(u) : q === 1 ? th : mix(this.flat(u), th, q);
  }
  /** The angle of a time of the circle's day. */
  angleOf(off: number): number {
    return this.angle(this.frame.q < 1 ? this.timeline.uOf(off + this.view.mid) : 0, theta(off));
  }
  startOf(day: number): number {
    return dayStart(this.timeline, day, this.frame.lead, this.frame.e);
  }
  /** The place at the anchor while now is followed. */
  homeU(): number {
    const { e } = this.frame;
    return this.timeline.uAt(Math.max(this.timeline.posOf(this.sunU ?? 0, e), this.startOf(this.today)), e);
  }
  /** Where an item's dot stands across the screen once the wheel is at rest. */
  wheelX(i: number): number {
    const { metrics: m, timeline: tl, frame } = this;
    if (frame.wheelFocus === null) {
      const place = placeList(tl, m, 1, { u: this.u, sunU: this.sunU ?? 0, follow: this.follow && this.today >= 0 ? this.today : null, keep: this.keep, give: 0 });
      frame.wheelFocus = tl.posOf(place.u, 1);
    }
    const a = (tl.posOf(i, 1) + spread(i, this.sunU ?? 0, 1) - frame.wheelFocus) * m.wheelBend;
    return Math.abs(a) > Math.PI / 2 ? -99 : m.anchor[1][0] - (1 - Math.cos(a)) / m.wheelBend;
  }

  /** Rows never end in half a row at the bottom edge, and slip away under the date at the top. */
  lowFade(y: number): number {
    const { away, q } = this.frame;
    const h = this.metrics.height;
    return 1 - ease(y, h - 56 - 62 * away, h - 20 - 50 * away) * (1 - ease(q, 0, 0.2));
  }
  topFade(y: number): number {
    const { listY, q } = this.frame;
    return mix(ease(y, listY - 6, listY + 14), 1, ease(q, 0, 0.2));
  }

  // ---- Changes that take a moment ----

  /** A switch that takes `sec` to turn, in `store` under `name`: how far it has. */
  flip(store: Flips, name: string, on: boolean, sec: number): number {
    const to = on ? 1 : 0;
    const was = store.get(name);
    if (was === undefined || this.snap || this.reduced) store.set(name, to);
    else if (was !== to) {
      store.set(name, clamp(was + (Math.sign(to - was) * this.step) / sec, 0, 1));
      this.dirty = true;
    }
    return ease(store.get(name) as number);
  }
  /** The same for a value that may change at once: it takes at least `sec` from 0 to 1. */
  slew(store: Flips, name: string, to: number, sec: number): number {
    const was = store.get(name);
    const v = was === undefined || this.snap || this.reduced ? to : was + clamp(to - was, -this.step / sec, this.step / sec);
    store.set(name, v);
    if (v !== to) this.dirty = true;
    return v;
  }
  /** No glides in this frame. */
  get still(): boolean {
    return this.snap || this.reduced;
  }

  // ---- Levels, days ----

  /** The level the arrows speak of: where the screen is going, or is. */
  level(): number {
    return Math.round(this.goal ?? this.p);
  }
  dayAt(i: number): LevelDay {
    return this.timeline.days[clamp(i, 0, this.timeline.days.length - 1)];
  }
  /** The time of day shown, in seconds from today's midday; while the sun is held, from its day's. */
  shownOff(): number {
    if (this.hold) return this.hold.off;
    return this.now - (this.todayDay ?? this.dayAt(this.today)).mid;
  }

  /** What the circle shows: one day, or a blend of two while a swipe is between them. */
  dayView(): DayView {
    const last = this.timeline.days.length - 1;
    const n = clamp(Math.round(this.day), 0, last);
    const f = this.day - n;
    const o = clamp(n + Math.sign(f), 0, last);
    const w = Math.abs(f);
    const a = this.timeline.days[n];
    const ring = mixRing(a.ring, this.timeline.days[o].ring, w);
    const { cy, radius } = this.metrics;
    return { n, o, w, mid: a.mid, ring, horizon: cy + radius * Math.sin(theta(ring.rise)) };
  }

  labels(day: number): Map<string, Label> {
    const d = this.timeline.days[day];
    let found = this.layouts.get(d.day);
    if (!found) {
      const { words } = this;
      found = layoutLabels(d, this.metrics, this.measure, { name: (row) => words.shortName(row.source), fast: (row) => (row.fast ? words.fast(row.fast) : null) });
      this.layouts.set(d.day, found);
    }
    return found;
  }
  labelOf(key: string): LabelView | null {
    const { n, o, w } = this.view;
    const a = this.labels(n).get(key);
    if (!a) return null;
    const b = w > 0.001 ? (this.labels(o).get(key) ?? null) : null;
    return { a, b, th: b ? mix(a.th, b.th, w) : a.th, fade: b || w < 0.001 ? 1 : ease(1 - 2 * w) };
  }

  /** The stretch the chosen zman is counted by (zman-how.ts zmanCount), between two days under a swipe. */
  countOf(key: string): Counted | null {
    const { n, o, w } = this.view;
    const of = (i: number): Counted | null => {
      const day = this.timeline.days[i];
      const count = zmanCount(key, day.source);
      return count && { key, unit: count.unit, rows: count.rows, parts: count.parts.map((p) => ({ from: p.from / 1000 - day.mid, to: p.to / 1000 - day.mid, hour: p.hourMs / 1000, hours: p.hours })) };
    };
    const a = of(n);
    const b = w > 0 ? of(o) : null;
    if (!a || !b || a.parts.length !== b.parts.length) return a;
    return { ...a, parts: a.parts.map((p, i) => ({ from: mix(p.from, b.parts[i].from, w), to: mix(p.to, b.parts[i].to, w), hour: mix(p.hour, b.parts[i].hour, w), hours: p.hours })) };
  }

  // ---- Colours ----

  /** The line's colour at a sixth of a step of the list. */
  lineColour(n: number): Rgb {
    let c = this.lineMemo.get(n);
    if (!c) {
      const tl = this.timeline;
      const u = n / 6;
      const day = tl.days[tl.dayIx[Math.round(clamp(u, 0, tl.size - 1))]];
      this.lineMemo.set(n, (c = lineAt(tl.timeAt(u) - day.mid, day.ring, this.dark ? 1 : 0)));
    }
    return c;
  }

  /** What is behind a point at this height: the page, the sky or the land. */
  groundAt(y: number): Rgb {
    const { sky, page, ground, stops, horizon } = this.frame;
    if (!sky) return page;
    if (y >= horizon) return ground;
    const half = horizon / 2;
    return y < half ? mixRgb(stops[0], stops[1], Math.max(0, y) / half) : mixRgb(stops[1], stops[2], (y - half) / half);
  }
  inkAt(y: number): Inks {
    return inksOn(this.groundAt(y), this.frame.sky < 0.5);
  }
  /** What the words in the middle stand on. */
  face(): Rgb {
    return mixRgb((this.sky as SkyNow).stops[1], CREAM, this.frame.cream);
  }

  /** The sky of the moment shown. It follows the clock; at sunrise and sunset it turns in a quarter of a second. */
  turnSky(): void {
    const own = this.frame.q > 0.5 ? this.view : null;
    const today = this.todayDay ?? this.dayAt(this.today);
    const ring = own ? own.ring : today.ring;
    const target = skyStops(oneTurn(this.shownOff()), own ? own.mid : today.mid, ring, own ? this.timeline.days[own.n].timed : today.timed, today.source.tz);
    const { day } = target;
    const was = this.sky;
    const page = pageOf(this.dark || !day);
    if (this.hold && !this.hold.land) this.hold.land = was ? was.ground : page;
    const ground = this.hold?.land ?? page; // while the sun is moved by hand only the sky changes, not the land
    if (was && !this.still) {
      const from = was.day !== day ? { stops: was.stops, ground: was.ground, t: 0 } : was.from;
      if (from && from.t < 1) {
        from.t = Math.min(1, from.t + this.step / 0.26);
        this.dirty = true;
        const t = ease(from.t);
        this.sky = { day, from, stops: mapStops(target.stops, (c, i) => via(from.stops[i], c, t)), ground: via(from.ground, ground, t) };
        return;
      }
    }
    this.sky = { day, stops: target.stops, ground, from: null };
  }

  /** The page, the sky and the land of this frame. */
  primeGround(): void {
    const g = this.frame;
    const { stops, ground } = this.sky as SkyNow;
    g.page = pageOf(this.dark);
    g.horizon = g.q === 1 ? this.view.horizon : this.point(this.angleOf(this.view.ring.set))[1];
    g.stops = g.sky ? mapStops(stops, (c) => via(g.page, c, g.sky)) : [g.page, g.page, g.page];
    g.ground = g.sky ? via(g.page, ground, g.sky) : g.page;
  }

  // ---- The frame's geometry ----

  geometry(): void {
    const { metrics: m } = this;
    const c = curveAt(m, this.p);
    const { p, e, q } = c;
    // watch or study: first the band grows inwards from the line, then its cuts and numbers come, and the words below
    this.flip(this.flips, 'mode', this.mode === 'study', 0.34);
    const study = this.flips.get('mode') as number;
    const thick = ease(study, 0, 0.6);
    const told = ease(study, 0.45, 1);
    const line = mix(4, 7, e);
    const band = mix(line, m.band, ease(q) * thick);
    const top = q ? mix(m.sheetTop[1], 0, ease(q)) : mix(m.sheetTop[0], m.sheetTop[1], p);
    const outer = (mix(line, band, thick) / 2) * (1 - q);
    const listY = top + m.head + m.note * (1 - e);
    const home = ease(early(q));
    const dateY = mix(listY - 21, m.dateY, home); // the date goes up a little, nearer the arrows
    const page = pageOf(this.dark);
    if (this.follow && this.today < 0) {
      this.follow = false;
      this.keep = Math.round(this.day);
    }
    const place = placeList(this.timeline, m, e, { u: this.u, sunU: this.sunU ?? 0, follow: this.follow ? this.today : null, keep: this.keep, give: this.give });
    this.u = place.u;
    this.frame = {
      ...c, band, thick, told, study, top, listY, outer, inner: outer - band, middle: outer - line / 2, home, dateY,
      away: this.flip(this.flips, 'away', this.awayNow, 0.18),
      dim: this.chosenShown * told * ease(q, 0.7, 1),
      grip: 8 * this.flip(this.flips, 'held', this.drag?.mode === 'sun' || this.drag?.sun != null, 0.14),
      tuck: ease(q, 0.01, 0.25),
      sky: this.flip(this.flips, 'sky', q > (this.goal === 2 ? 0.42 : this.goal !== null ? 0.62 : 0.5), 0.24),
      under: dateY + 10,
      focus: place.focus, lead: place.lead, day: place.day,
      u0: 0, u1: 0, ids: [], rows: [], title: null, wheelFocus: null, page, stops: [page, page, page], ground: page, horizon: 0, cream: 0, counted: null,
    };
  }

  /** Is now out of sight, so that "back to now" stands at the foot of the list or the wheel? Asked before a frame, of the one before it. */
  awayNow = false;
  isAway(): boolean {
    if (this.follow || !this.frame || this.frame.q === 1) return false;
    const { q, e, anchor, focus, listY } = this.frame;
    if (q) return this.view.n !== this.today;
    if (this.today < 0) return true;
    const y = anchor[1] + this.timeline.posOf(this.sunU ?? 0, e) - focus;
    return e > 0.5 ? this.nowOffWheel() : y < listY - 6 || y > this.metrics.height - 24;
  }
  nowOffWheel(): boolean {
    if (this.today < 0) return true;
    const { metrics: m } = this;
    const a = (this.timeline.posOf(this.sunU ?? 0, 1) - this.frame.focus) * m.wheelBend;
    const y = m.anchor[1][1] + Math.sin(a) / m.wheelBend;
    return Math.abs(a) > 1.4 || y < m.sheetTop[1] + m.head - 14 || y > m.height - 16;
  }

  // ---- Changes from outside ----

  /** The sizes, the font or the theme are others: what was worked out for the old ones is asked again. */
  forget(): void {
    this.layouts.clear();
    this.lineMemo.clear();
  }

  /** Other days: whatever points into the list points at the same day and zman in the new one. False when the day in view is not there. */
  setTimeline(next: Timeline): boolean {
    const old = this.timeline;
    const dayTo = (i: number): number => next.indexOf(old.days[clamp(Math.round(i), 0, old.days.length - 1)].day);
    const here = this.p > 1 ? dayTo(this.day) : dayTo(this.follow && this.today >= 0 ? this.today : (this.frame?.day ?? this.day));
    this.timeline = next;
    this.lineMemo.clear();
    if (here < 0) return false;
    const u = next.moved(old, this.u);
    this.u = u ?? next.start[here];
    const move = (i: number | null): number | null => {
      if (i === null) return null;
      const to = dayTo(i);
      return to < 0 ? null : to + (i - clamp(Math.round(i), 0, old.days.length - 1));
    };
    this.day = move(this.day) ?? here;
    this.dayGoal = move(this.dayGoal);
    this.keep = move(this.keep);
    if (this.drag) this.drag.day0 = move(this.drag.day0) ?? this.day;
    if (this.hold) {
      const n = move(this.hold.n);
      const n0 = move(this.hold.n0);
      if (n === null || n0 === null) this.hold = null;
      else Object.assign(this.hold, { n, n0 });
    }
    if (this.sunU !== null) this.sunU = next.moved(old, this.sunU);
    this.findToday();
    return true;
  }

  /** Which day now is in. A day starts at midnight, or after the zman of the night before it where that is later. */
  findToday(): void {
    this.today = this.timeline.covers(this.now) ? this.timeline.dayOfTime(this.now) : -1;
    if (this.today >= 0) this.todayDay = this.timeline.days[this.today];
  }
}
