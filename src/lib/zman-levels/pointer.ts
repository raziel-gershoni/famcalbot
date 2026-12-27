// The finger and the keys. Only the arrow leads to the circle and back: a sideways move on the list, a pull on the sheet's head or in
// the circle do nothing. The list scrolls; in the circle a sideways swipe is another day, the sun (in Study its hand) can be dragged
// round the ring, and a tap chooses the nearest zman.

import { DAY, HALF, oneTurn } from './day';
import { clamp, PI, TAU } from './maths';
import { choose, endDrag, goNow, goTo, letSunGo, reach, scrollBy, setView, turnBetween, type Doing } from './motion';
import type { CircleView, Drag, Scene } from './scene';
import { sunPlace } from './sun';

/** How far a finger goes for a day. */
const DAY_PX = 96;
/** A finger that moved this far has a direction; on a button a thumb may slip farther and still press it. */
const SLOP = 7;
const BUTTON_SLOP = 16;
const NEAR_TAP = 20;
/** A second press of the arrow this soon is a double tap: one press, or it would only open and close. */
const DOUBLE_TAP = 350;

export interface PointerWants extends Doing {
  pickDate: () => void;
  /** A tap on the home over the sheet. */
  outside: () => void;
  /** A finger pushed against the last loaded day of this side in the circle. */
  againstEdge: (side: 'before' | 'after') => void;
  /** How far the arrow answers over and under itself. */
  arrowReach: () => { up: number; down: number };
}

/** Listens until the returned function is called. */
export function listen(s: Scene, wants: PointerWants): () => void {
  const { stage } = s;
  const { root } = stage;
  const off = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void, more: AddEventListenerOptions = {}): void =>
    el.addEventListener(type, fn as EventListener, { ...more, signal: off.signal });
  const targetOf = (e: Event): Element | null => (e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement ?? null);

  /** Where a finger is in the drawing. */
  const local = (e: { clientX: number; clientY: number }): [x: number, y: number] => {
    const b = root.getBoundingClientRect();
    return [s.seen(e.clientX - b.left), e.clientY - b.top];
  };
  const offAt = (x: number, y: number): number => {
    const o = ((Math.atan2(y - s.metrics.cy, x - s.metrics.cx) + PI / 2) / TAU) * DAY;
    return o > HALF ? o - DAY : o;
  };
  const beyond = (v: number, a: number, b: number, soft: number): number => (v < a ? a - (a - v) * soft : v > b ? b + (v - b) * soft : v);

  /** The press that was already answered where the finger lifted; where the arrow was pressed last; until when a click is the end of a drag. */
  let pressed: { button: HTMLElement; t: number } | null = null;
  let spot: { x: number; y: number; t: number } | null = null;
  let quiet = 0;
  /** The home over the sheet was tapped: the screen closes at the end of that tap, not before. */
  let leaving = false;

  on(root, 'pointerdown', (e) => {
    const target = targetOf(e);
    if (!target || target.closest('.zl-head-end,.zl-head-note,.zl-place-pick,.zl-edge')) return;
    const one = s.drag;
    if (one && e.pointerId !== one.id && one.zone === 'sky' && (one.mode === 'wait' || one.mode === 'days') && !target.closest('button')) { // two fingers are not a swipe
      if (one.mode === 'days') {
        s.dayGoal = Math.round(one.day0);
        s.daySpeed = 0;
      }
      one.mode = 'none';
      wants.wake();
      return;
    }
    if (e.button || one) return;
    wants.hush();
    const [x, y] = local(e);
    const button = target.closest<HTMLElement>('.zl-arrow,.zl-back,.zl-mode');
    let sun: Drag['sun'] = null;
    if (!button) s.homing = false; // a button does not stop the way back to now
    if (s.p > 1.98 && !button) {
      const at = sunPlace(s);
      const [sx, sy] = s.point(at.a, at.out);
      if (Math.hypot(x - sx, y - sy) < s.metrics.sun / 2 + 3) {
        const from = s.hold ? s.hold.off : oneTurn(s.shownOff());
        sun = { off: from, grab: turnBetween(from, offAt(x, y)) };
      }
    }
    const { top, listY } = s.frame;
    const zone: Drag['zone'] =
      button === stage.arrow || button === stage.mode ? 'button'
      : s.p > 1.9 && s.goal !== 0 ? 'sky'
      : s.level() === 0 && s.p < 1.01 && y > listY - 2 ? 'list'
      : s.p === 0 && s.goal === null && y < top ? 'outside' : 'none';
    leaving = false;
    s.drag = { id: e.pointerId, x0: x, y0: y, y, mode: 'wait', sun, button, t0: e.timeStamp, v0: s.uSpeed, day0: s.day, log: [[e.timeStamp, x, y]], zone };
    s.uSpeed = 0;
    wants.wake();
  });

  /** What a move is, once it has a direction. */
  const meaning = (g: Drag, dx: number, dy: number): Drag['mode'] => {
    if (g.sun) return 'sun';
    if (g.zone === 'list') return Math.abs(dx) > 2 * Math.abs(dy) ? 'none' : 'list';
    return g.zone === 'sky' && s.p > 1.98 && Math.abs(dx) > Math.abs(dy) * 1.15 ? 'days' : 'none';
  };

  on(root, 'pointermove', (e) => {
    const g = s.drag;
    if (!g || e.pointerId !== g.id) return;
    const [x, y] = local(e);
    if (g.mode === 'wait' && g.zone !== 'button' && Math.hypot(x - g.x0, y - g.y0) > (g.button ? BUTTON_SLOP : SLOP)) {
      g.mode = meaning(g, x - g.x0, y - g.y0);
      Object.assign(g, { x0: x, y0: y, y, day0: s.day });
      if (g.mode !== 'none') {
        try {
          root.setPointerCapture(g.id);
        } catch (error) {
          console.debug('[zman-levels] the pointer was gone before it could be held:', error);
        }
      }
      if (g.mode === 'list') {
        s.follow = false;
        s.keep = null;
      } else if (g.mode === 'sun' && g.sun) {
        choose(s, null, wants);
        const n = s.hold ? s.hold.n : Math.round(s.day);
        s.hold = { off: g.sun.off, grab: g.sun.grab, n, n0: s.hold ? s.hold.n0 : n, land: s.hold?.land ?? null, home: null };
      } else if (g.mode === 'days') {
        s.swiped = true;
        s.dayGoal = null;
        s.daySpeed = 0;
        s.hold = null;
      }
    }
    g.log.push([e.timeStamp, x, y]);
    while (g.log.length > 2 && e.timeStamp - g.log[0][0] > 90) g.log.shift();
    if (g.mode === 'list') { // move by move, so a finger that turns back at the end is answered at once
      const by = g.y - y;
      g.y = y;
      scrollBy(s, by, true);
    } else if (g.mode === 'days') {
      const [first, last] = reach(s);
      const to = g.day0 + beyond(-(x - g.x0) / DAY_PX, -1, 1, 0.3);
      s.day = clamp(to, first, last);
    } else if (g.mode === 'sun') {
      if (!s.hold || s.hold.home) endDrag(s); // the sun was let go in the meantime
      else carrySun(s, clamp(turnBetween(offAt(x, y) + s.hold.grab, 0), -HALF + 1, HALF - 1));
    }
    if (g.mode !== 'wait') wants.wake();
  });

  const lift = (e: PointerEvent, cancelled: boolean): void => {
    const g = s.drag;
    if (!g || e.pointerId !== g.id) return;
    s.drag = null;
    const { log } = g;
    if (cancelled) log.splice(0, log.length - 1);
    const end = log[log.length - 1];
    const dt = Math.max(16, end[0] - log[0][0]);
    const [x, y] = local(e);
    const still = e.timeStamp - end[0] > 80;
    const vx = still ? 0 : ((end[1] - log[0][1]) / dt) * 1000;
    const vy = still ? 0 : ((end[2] - log[0][2]) / dt) * 1000;
    if (g.mode === 'list') {
      s.uSpeed = -vy;
      if (g.v0 * s.uSpeed > 0 && e.timeStamp - g.t0 < 300) s.uSpeed += g.v0; // flicks one after another add up
      s.uSpeed = clamp(s.uSpeed, -12_000, 12_000);
    } else if (g.mode === 'days') throwDays(g, x, -vx / DAY_PX);
    else if (g.mode === 'sun') letSunGo(s, wants);
    else if (g.mode === 'wait' && !cancelled) press(e, g, x, y);
    if (g.mode !== 'wait') quiet = e.timeStamp + 60;
    wants.wake();
  };
  on(root, 'pointerup', (e) => lift(e, false));
  on(root, 'pointercancel', (e) => lift(e, true));

  /** A swipe is one day; a hard throw runs through many. */
  const throwDays = (g: Drag, x: number, v: number): void => {
    const [first, last] = reach(s);
    const from = Math.round(g.day0);
    const moved = s.day - g.day0;
    const thrown = Math.abs(v) > 18 ? 1 + (Math.abs(v) - 14) * 0.6 : 0;
    const by = thrown ? Math.round(thrown) * Math.sign(v) : Math.abs(v) > 1 && Math.abs(moved) < 1.5 ? (Math.sign(v) === Math.sign(moved) ? Math.sign(v) : 0) : Math.round(moved);
    s.dayGoal = clamp(from + by, first, last);
    s.daySpeed = clamp(v, -30, 30);
    const pushed = -(x - g.x0) / DAY_PX;
    if (pushed < -0.3 && from === 0) wants.againstEdge('before');
    if (pushed > 0.3 && from === s.timeline.days.length - 1) wants.againstEdge('after');
  };

  const press = (e: PointerEvent, g: Drag, x: number, y: number): void => {
    if (g.button) return pressButton(g.button, e);
    if (g.zone === 'outside') {
      // a finger that still taps where the circle's arrow was a moment ago means the arrow, not the home that is there now
      if (spot && Math.hypot(x - spot.x, y - spot.y) < 22 && e.timeStamp < spot.t + 2500) spot.t = e.timeStamp;
      else leaving = true;
      return;
    }
    if (g.zone === 'sky' && !targetOf(e)?.closest('.zl-date')) tap(x, y);
  };

  /** The nearest zman: its words, or its place on the ring. */
  const tap = (x: number, y: number): void => {
    let best: string | null = null;
    let nearest = NEAR_TAP;
    for (const r of s.frame.rows) {
      if (!r.box) continue;
      const [bx, by, w, h] = r.box;
      const words = Math.hypot(Math.max(bx - x, 0, x - bx - w), Math.max(by - y, 0, y - by - h));
      const p = s.point(r.a, 5);
      const d = Math.min(words, Math.hypot(p[0] - x, p[1] - y) + 4);
      if (d < nearest) {
        nearest = d;
        best = r.row.key;
      }
    }
    choose(s, best && !(best === s.chosen && s.chosenTo) ? best : null, wants);
  };

  /**
   * A button is pressed where the finger lifts, however it slipped on the way; on the switch the word under it is the one. The click
   * that follows is the same press; a click with no finger before it (a keyboard, a screen reader) is a press of its own.
   */
  const pressButton = (button: HTMLElement, e: PointerEvent): void => {
    const box = button.getBoundingClientRect();
    const isArrow = button === stage.arrow;
    const more = isArrow ? wants.arrowReach() : { up: 0, down: 0 };
    const slip = button === stage.mode ? 20 : 8;
    const { clientX: x, clientY: y } = e;
    if (x < box.left - slip || x > box.right + slip || y < box.top - slip - more.up || y > box.bottom + slip + more.down) return;
    pressed = { button, t: e.timeStamp };
    if (isArrow) {
      const [a, c] = local(e);
      const isDouble = spot !== null && e.timeStamp - spot.t < DOUBLE_TAP;
      spot = { x: a, y: c, t: e.timeStamp };
      if (isDouble) return;
    }
    if (button === stage.mode) {
      const from = (b: HTMLElement): number => {
        const q = b.getBoundingClientRect();
        return Math.abs(x - (q.left + q.right) / 2);
      };
      setView(s, from(stage.modes.study) < from(stage.modes.watch) ? 'study' : 'watch', wants);
    } else act(button);
  };
  const act = (button: HTMLElement): void => {
    if (button === stage.back) goNow(s, wants);
    else goTo(s, s.level() === 2 ? 0 : 2, wants);
  };
  const ownClick = (button: HTMLElement, e: MouseEvent): boolean => {
    const answered = pressed?.button === button && e.timeStamp - pressed.t < 700;
    if (answered) pressed = null;
    return !answered;
  };

  // The click a tap ends in lands on what is there by then. So the screen closes on it, and keeps it; and a finger's, which the browser
  // makes up after touchend, is not made at all. Closed when the finger lifts, it would press the home's button that was under the sheet's scrim.
  const leave = (e: Event): boolean => {
    if (!leaving || !e.cancelable) return false;
    leaving = false;
    e.preventDefault();
    e.stopPropagation();
    wants.outside();
    return true;
  };
  on(root, 'touchend', leave, { passive: false });
  on(root, 'click', (e) => {
    if (leave(e) || e.timeStamp >= quiet) return;
    e.stopPropagation(); // a drag that ends on a button does not press it
    e.preventDefault();
  }, { capture: true });
  on(root, 'touchmove', (e) => e.preventDefault(), { passive: false });
  on(root, 'wheel', (e) => {
    e.preventDefault();
    if (s.p >= 1.01 || s.level() === 2) return;
    wants.hush();
    s.follow = false;
    s.homing = false;
    s.keep = null;
    s.uSpeed = 0;
    scrollBy(s, e.deltaY, false);
    wants.wake();
  }, { passive: false });
  on(stage.arrow, 'keydown', (e) => { // a key held down is one press
    if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
  });
  for (const b of [stage.arrow, stage.back]) on(b, 'click', (e) => {
    if (ownClick(b, e)) act(b);
  });
  on(stage.date, 'click', () => wants.pickDate());
  on(stage.mode, 'click', (e) => {
    const view = targetOf(e)?.closest<HTMLElement>('[data-view]')?.dataset.view;
    if (ownClick(stage.mode, e) && view) setView(s, view as CircleView, wants);
  });
  on(stage.rows, 'click', (e) => {
    const key = targetOf(e)?.closest('button')?.dataset.key;
    if (key) choose(s, key === s.chosen && s.chosenTo ? null : key, wants);
  });

  // ---- The keys. Escape is the dialog's: from any level it goes to the calendar ----
  on(stage.mode, 'keydown', (e) => {
    if (!e.key.startsWith('Arrow')) return;
    e.preventDefault();
    e.stopPropagation();
    const to = s.mode === 'study' ? 'watch' : 'study';
    setView(s, to, wants);
    stage.modes[to].focus();
  });
  on(root, 'keydown', (e) => {
    const start = s.mirrored ? -1 : 1; // sideways the way the time runs
    const step = { ArrowRight: start, ArrowDown: 1, ArrowLeft: -start, ArrowUp: -1 }[e.key];
    if (!step || targetOf(e)?.closest('.zl-head-end,.zl-head-note,.zl-place-pick,input')) return;
    wants.hush();
    e.preventDefault();
    if (s.p > 1.98 && e.target === stage.sun) {
      const n = s.hold ? s.hold.n : Math.round(s.day);
      s.hold = { off: clamp(oneTurn(s.shownOff()) + step * 600, -HALF, HALF - 60), grab: 0, n, n0: s.hold ? s.hold.n0 : n, land: s.hold?.land ?? null, home: null };
      wants.wake();
    } else if (s.p > 1.98) {
      const keys = s.dayAt(Math.round(s.day)).rows.filter((r) => r.t !== null).map((r) => r.key);
      const from = s.chosen ? keys.indexOf(s.chosen) : -1;
      const key = keys[(from < 0 ? (step > 0 ? 0 : keys.length - 1) : from + step + keys.length) % keys.length];
      choose(s, key, wants);
      for (const el of s.pool.values()) if (el.row?.key === key && el.button && !el.button.el.hidden) el.button.el.focus({ preventScroll: true });
    } else if (s.level() === 0 && s.p <= 1) {
      s.follow = false;
      s.homing = false;
      s.keep = null;
      const { e: bend } = s.frame;
      const to = s.timeline.posOf(clamp(Math.round(s.u) + step, 0, s.timeline.size - 1), bend);
      scrollBy(s, to - s.timeline.posOf(s.u, bend), false);
      wants.wake();
    }
  });
  on(stage.sun, 'blur', () => letSunGo(s, wants));

  return () => off.abort();
}

/** The sun in the hand. Over the bottom it takes the day with it, as far as there is a day with a sunrise. */
function carrySun(s: Scene, off: number): void {
  const h = s.hold;
  if (!h) return;
  const over = off - h.off < -HALF ? 1 : off - h.off > HALF ? -1 : 0;
  h.off = off;
  if (!over) return;
  const [first, last] = reach(s);
  h.n = clamp(h.n + over, first, last);
  s.dayGoal = h.n;
  s.daySpeed = 0;
}
