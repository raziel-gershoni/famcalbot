// What moves with time and what a press does: the way between the levels, the scroll and its flicks, the days under a swipe, the sun on
// its way back, a chosen zman and its count, "back to now", a picked day, Watch and Study. All of it changes the scene; the frame draws.

import type { DayKey } from '../calendar-view/types';
import { DAY, HALF, oneTurn } from './day';
import { clamp, ease, mix, spring } from './maths';
import type { CircleView, Level, Scene } from './scene';
import { CIRCLE_SECONDS, levelOfWay, WHEEL_SECONDS, wayOfLevel } from './way';

/** What the engine outside the scene does for these. */
export interface Doing {
  wake: () => void;
  /** A day that is not loaded was asked for. */
  want: (day: DayKey | 'now') => void;
  /** One that is loaded is gone to: whatever was asked for before it is not wanted any more. */
  found: () => void;
  /** Watch or Study was chosen, or the first example was shown: to be remembered on the device. */
  remember: () => void;
  hush: () => void;
  teach: () => void;
}

/** From here a glide starts, however far the way is. */
const FAR_ITEMS = 26;
const FAR_DAYS = 5;

/** The days a finger or a glide may reach now: all of them in the list; in the circle those with a sunrise and a sunset, round this one. */
export function reach(s: Scene): [first: number, last: number] {
  const all: [number, number] = [0, s.timeline.days.length - 1];
  if (s.level() === 0 && s.p < 0.5) return all;
  const here = clamp(Math.round(s.p > 1 ? s.day : s.follow && s.today >= 0 ? s.today : s.frame.day), 0, all[1]);
  return s.timeline.days[here]?.sunny ? s.timeline.sunnyRun(here) : all;
}

/** The list goes on as far as the days do. Its two ends give a little. */
export function within(s: Scene, pos: number): number {
  const [first, last] = reach(s);
  const { e } = s.frame;
  const top = s.startOf(first) - (first === 0 && !s.stage.edges.before.root.hidden ? 44 : 0);
  const end = last + 1 < s.timeline.days.length ? s.startOf(last + 1) - 1.5 : s.timeline.posOf(s.timeline.size - 1, e);
  return clamp(pos, top, Math.max(top, end));
}
/** Scrolls by so many pixels; what lies past an end is a pull that gives way (`give`). */
export function scrollBy(s: Scene, by: number, giving: boolean): void {
  if (s.give * by < 0) {
    const back = Math.sign(by) * Math.min(Math.abs(by), Math.abs(s.give));
    s.give += back;
    by -= back;
  }
  const { e } = s.frame;
  const to = s.timeline.posOf(s.u, e) + by;
  const at = within(s, to);
  s.u = s.timeline.uAt(at, e);
  if (giving) s.give += (to - at) * 0.16;
}

/** The circle may open from here: the screen is tall enough, and the day at the title has a sunrise and a sunset. */
export function canOpen(s: Scene): boolean {
  if (s.level() === 2 || !s.metrics.fits) return false;
  const day = (s.follow || s.homing) && s.today >= 0 ? s.today : (s.keep ?? s.frame.day);
  return s.timeline.days[day]?.sunny ?? false;
}

/** One step of time: true while something still moves. */
export function advance(s: Scene, dt: number, doing: Doing): boolean {
  let live = false;
  if (s.goal !== null) { // an even walk, softened by a spring at both ends and never past them, so the arrow turns it back at any point without a jolt
    const by = dt / (s.aim > 1 || (s.aim === 1 && s.goal > 1) ? CIRCLE_SECONDS : WHEEL_SECONDS);
    const side = s.way - s.goal;
    s.aim += clamp(s.goal - s.aim, -by, by);
    [s.way, s.waySpeed] = spring(s.way, s.waySpeed, s.aim, 360, 38, dt);
    if (side * (s.way - s.goal) < 0) {
      s.way = s.aim = s.goal;
      s.waySpeed = 0;
    }
    s.p = clamp(levelOfWay(s.way), 0, 2);
    if (s.aim === s.goal && Math.abs(s.way - s.goal) < 0.0015 && Math.abs(s.waySpeed) < 0.03) arrive(s, s.goal, doing);
    live = true;
  }
  if (s.homing && s.goal !== 2) {
    const to = s.homeU();
    s.u += (to - s.u) * (1 - Math.exp(-dt * 9));
    if (Math.abs(s.u - to) < 0.004) {
      s.follow = true;
      s.homing = false;
      s.u = to;
    }
    live = true;
  } else if (s.uSpeed && !s.drag) {
    const to = s.timeline.posOf(s.u, clamp(s.p, 0, 1)) + s.uSpeed * dt;
    const at = within(s, to);
    s.u = s.timeline.uAt(at, clamp(s.p, 0, 1));
    s.uSpeed *= Math.exp(-dt * 2);
    if (Math.abs(s.uSpeed) < 6 || at !== to) s.uSpeed = 0;
    live = true;
  }
  if (s.give && s.drag?.mode !== 'list') {
    s.give *= Math.exp(-dt * 12);
    if (Math.abs(s.give) < 0.3) s.give = 0;
    live = true;
  }
  if (s.dayGoal !== null && s.drag?.mode !== 'days') {
    [s.day, s.daySpeed] = spring(s.day, s.daySpeed, s.dayGoal, 90, 18, dt);
    if (Math.abs(s.day - s.dayGoal) < 0.003 && Math.abs(s.daySpeed) < 0.02) {
      s.day = s.dayGoal;
      s.dayGoal = null;
      s.daySpeed = 0;
      settleList(s);
    }
    live = true;
  }
  if (s.hold?.home) {
    const { home } = s.hold;
    home.t += dt / 0.6;
    s.hold.off = mix(home.from, home.to, ease(home.t));
    if (home.t >= 1) s.hold = null;
    live = true;
  }
  if (s.chosenShown !== s.chosenTo) {
    const d = s.reduced ? 1 : dt / 0.2;
    s.chosenShown = s.chosenShown < s.chosenTo ? Math.min(s.chosenTo, s.chosenShown + d) : Math.max(s.chosenTo, s.chosenShown - d);
    if (!s.chosenShown && !s.chosenTo) s.chosen = null;
    live = true;
  }
  if (s.chosen && s.run < 1) {
    s.run = Math.min(1, s.run + dt / s.runSeconds);
    live = true;
  }
  return live;
}

function arrive(s: Scene, level: Level, doing: Doing): void {
  s.p = s.way = s.aim = level;
  s.waySpeed = 0;
  s.goal = null;
  if (level < 2) choose(s, null, doing);
  else if (s.homing) { // now was asked for on the way, or just before it
    s.homing = false;
    goNow(s, doing);
  } else doing.teach();
}

/** Leaving the circle lands on the day it shows: its title at the top, its rows under it. */
function settleList(s: Scene): void {
  if (s.day === s.today) {
    s.follow = true;
    s.keep = null;
    return;
  }
  s.follow = false;
  s.uSpeed = 0;
  s.keep = s.day;
  s.u = s.timeline.start[s.day];
}

/** To the circle or back to the list, by the arrow. */
export function goTo(s: Scene, to: Level, doing: Doing): void {
  if (to === s.level() || (to === 2 && !canOpen(s))) return;
  s.uSpeed = 0;
  s.give = 0;
  doing.hush();
  endDrag(s);
  // from here on this day stays: the circle opens on the day the title names
  if (!s.follow && s.keep === null && s.p <= 1) s.keep = Math.round(s.day);
  if (to === 0) {
    s.hold = null;
    choose(s, null, doing);
    if (s.dayGoal !== null) {
      s.day = s.dayGoal;
      s.dayGoal = null;
      settleList(s);
    }
  }
  if (s.reduced) {
    s.snap = true;
    arrive(s, to, doing);
  } else {
    if (s.goal === null) {
      s.way = s.aim = wayOfLevel(s.p);
      s.waySpeed = 0;
    } else if ((to - s.way) * (s.goal - s.way) < 0) s.aim = s.way;
    s.goal = to;
  }
  doing.wake();
}

/** Straight to the list on a day, with no way there: the screen got too low for the circle, or the day it must show has no sunrise. */
export function landOnList(s: Scene, day: number, doing: Doing): void {
  doing.hush();
  endDrag(s);
  Object.assign(s, { p: 0, way: 0, aim: 0, waySpeed: 0, goal: null, uSpeed: 0, give: 0, homing: false, hold: null, dayGoal: null, daySpeed: 0, chosen: null, chosenShown: 0, chosenTo: 0, snap: true });
  s.day = day;
  settleList(s);
  doing.wake();
}

/** Straight to the circle, with no way there: a link opened the screen for it, or the drawing was made again. Where it cannot open the list stays. */
export function landOnCircle(s: Scene, doing: Doing): void {
  if (!canOpen(s)) return;
  s.snap = true;
  arrive(s, 2, doing);
  doing.wake();
}

/** Chooses a zman in the circle, or none. `example`: the drawing shows it by itself. */
export function choose(s: Scene, key: string | null, doing: Doing, example = false): void {
  if (key && key === s.chosen && s.chosenTo) return;
  if (key) {
    if (!example && s.mode === 'study') s.tapped = true;
    s.chosen = key;
    s.chosenTo = 1;
    s.chosenShown = s.chosenShown > 0.5 ? s.chosenShown : 0;
    s.run = 0;
    s.runSeconds = example ? 1.2 : countSeconds(s, key);
  } else s.chosenTo = 0;
  doing.wake();
}
/** How long the count takes to run along the ring. */
export function countSeconds(s: Scene, key: string): number {
  const count = s.countOf(key);
  const first = count?.parts[0];
  if (!count || !first) return 0.1;
  return count.unit === 'night' ? 0.9 : clamp(0.35 + (first.hours || 0.3) * 0.13, 0.4, 1.25);
}

export function setView(s: Scene, view: CircleView, doing: Doing): void {
  if (view === s.mode) return;
  doing.hush();
  s.mode = view;
  if (view === 'study') {
    if (s.chosen && s.chosenTo) {
      s.run = 0;
      s.runSeconds = countSeconds(s, s.chosen);
      s.tapped = true;
    }
    doing.teach();
  }
  doing.remember();
  doing.wake();
}

export function goNow(s: Scene, doing: Doing): void {
  s.uSpeed = 0;
  s.give = 0;
  s.hold = null;
  if (s.goal !== 2) s.keep = null;
  if (s.today < 0) return doing.want('now');
  doing.found();
  if (s.goal === 2) { // the circle closes on the day it is closing on, and goes to now from there (arrive)
    s.homing = true;
    return doing.wake();
  }
  if (!s.frame) { // nothing was drawn yet: it opens there
    s.follow = true;
    return;
  }
  if (s.level() > 0 && !s.timeline.days[s.today].sunny) return landOnList(s, s.today, doing);
  if (s.p > 1.5) {
    choose(s, null, doing);
    s.dayGoal = s.today;
    s.daySpeed = 0;
    if (s.reduced) s.day = s.today;
    else if (Math.abs(s.day - s.today) > FAR_DAYS) s.day = s.today + Math.sign(s.day - s.today) * FAR_DAYS;
  } else {
    const to = s.homeU();
    if (s.reduced) {
      s.u = to;
      s.follow = true;
    } else {
      if (Math.abs(s.u - to) > FAR_ITEMS) s.u = to + Math.sign(s.u - to) * FAR_ITEMS;
      s.homing = true;
    }
  }
  doing.wake();
}

export function goToDay(s: Scene, day: DayKey, doing: Doing): void {
  const i = s.timeline.indexOf(day);
  s.uSpeed = 0;
  s.give = 0;
  if (i < 0) return doing.want(day);
  if (i === s.today) return goNow(s, doing);
  doing.found();
  if (s.level() > 0 && !s.timeline.days[i].sunny) return landOnList(s, i, doing);
  if (s.p > 1.5) {
    s.hold = null;
    if (Math.abs(i - s.day) > FAR_DAYS) s.day = i - Math.sign(i - s.day) * FAR_DAYS;
    s.dayGoal = i;
    s.daySpeed = 0;
    if (s.reduced) s.day = i;
  } else {
    s.homing = false;
    s.follow = false;
    s.keep = s.day = i;
    s.u = s.timeline.start[i];
  }
  doing.wake();
}

/** The sun is let go: it glides back to now, and the day it was taken to with it. */
export function letSunGo(s: Scene, doing: Doing): void {
  const h = s.hold;
  if (!h || h.home) return;
  if (h.n !== h.n0) {
    s.dayGoal = h.n0;
    s.daySpeed = 0;
  }
  if (s.reduced) s.hold = null;
  else {
    const now = oneTurn(s.now - (s.todayDay ?? s.dayAt(s.today)).mid);
    s.hold = { ...h, n: h.n0, grab: 0, home: { from: h.off, to: h.off + turnBetween(now, h.off), t: 0 } };
  }
  doing.wake();
}
/** The short way round from b to a. */
export function turnBetween(a: number, b: number): number {
  let d = a - b;
  while (d > HALF) d -= DAY;
  while (d < -HALF) d += DAY;
  return d;
}

export function endDrag(s: Scene): void {
  if (!s.drag) return;
  s.drag.mode = 'none';
  s.drag.sun = null;
}
