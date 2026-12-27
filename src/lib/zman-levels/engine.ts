// The zmanim screen's drawing: a list along a line, and the line closed into the day's circle, one tap apart. Spec:
// docs/superpowers/specs/2026-12-25-zmanim-levels-design.md. This file joins the parts: it makes the elements, runs the frames while
// something moves, listens, and is told from outside about the days, the clock, the theme and the size. It fetches nothing, reads no
// clock, keeps nothing on the device and opens no picker: it says what it wants (ZmanLevelsWants) and the screen does it.
//
//   words.ts      every word, as functions it is given
//   day.ts, timeline.ts            the days as the drawing needs them, and the endless list
//   metrics.ts, curve.ts, way.ts   the sizes of the two levels, the line that bends, the pace between them
//   colours.ts, text.ts, labels.ts the colours, the words' widths, who sits where round the ring
//   scene.ts      where the person is and this frame's geometry
//   motion.ts, pointer.ts          what time, a finger and a key change
//   rows.ts, seats.ts, canvas.ts, middle.ts, sun.ts, hand.ts   what is drawn
//   stage.ts, css.ts, row-el.ts, part.ts              the elements and their looks

import type { DayKey } from '../calendar-view/types';
import type { ZmanimCountedDay } from '../calendar-view/zmanim-list';
import { saysHalachicMinutes, zmanCount } from '../calendar-view/zman-how';
import { draw } from './canvas';
import { css, hex, isBright } from './colours';
import { HALF, levelDay, oneTurn, type LevelDay } from './day';
import { clamp, ease, mix } from './maths';
import { LINE_X, measureLevels } from './metrics';
import { dateOf, Middle, upright } from './middle';
import { advance, canOpen, choose, goNow, goToDay, landOnCircle, landOnList, type Doing } from './motion';
import { listen } from './pointer';
import { collect, placeRows, renumber } from './rows';
import { Scene, type CircleView } from './scene';
import { makeStage } from './stage';
import { dressSun, SUN_BOX, sunOnLight, sunPlace, sunSize, sunU } from './sun';
import { BASE, Measure } from './text';
import { Timeline } from './timeline';
import type { DrawingWords } from './words';

export { ZMAN_LEVELS_CSS } from './css';

/** What the person keeps on this device: the circle's view used last, and that the first example in Study was shown. */
export interface ZmanLevelsMemory {
  view: CircleView;
  taught: boolean;
}

/** An edge of the list: nothing to say, more days on their way, or a load that failed. */
export type EdgeState = 'idle' | 'loading' | 'failed';

/** What the drawing asks of the screen. */
export interface ZmanLevelsWants {
  /** The first and the last day in sight, whenever they change and after other days were given: more may be needed beside them. */
  onView: (view: { first: DayKey; last: DayKey }) => void;
  /**
   * A day that is not loaded is to be shown, or now: give days round it with setDays, and the drawing goes there. Null: that day is
   * not wanted any more, because the person went to one that is loaded since; other days that come for it are not to be given.
   */
  onWantDay: (day: DayKey | 'now' | null) => void;
  /** Ask again for the days of an edge that failed. */
  onRetry: (side: 'before' | 'after') => void;
  /**
   * In the circle a swipe was held at the last loaded day of a side whose days are on their way or did not load: say so (the list has a
   * line of its own there). Null when it is over: the days came, another day is shown, the circle was left, or giveUp put it away.
   */
  onHeld: (side: 'before' | 'after' | null) => void;
  /** The date was pressed: open the picker on this day, then goToDay. */
  onPickDate: (day: DayKey) => void;
  /** The place was pressed. Given: its line is a button (words.changePlace says what for), and stays in sight in the circle of a short phone too. */
  onPickPlace?: () => void;
  /** The home over the sheet was tapped. */
  onOutside: () => void;
  onRemember: (memory: ZmanLevelsMemory) => void;
  /** The colour at the very top of the screen while the circle covers it; null while the home still shows there. */
  onTopColour: (colour: string | null) => void;
}

export interface ZmanLevelsOptions extends ZmanLevelsWants {
  /** Contiguous, in order, each with its counts; never empty. */
  days: readonly ZmanimCountedDay[];
  words: DrawingWords;
  /** Hebrew: the whole drawing in a mirror. */
  rtl: boolean;
  /** Now, in epoch ms; setNow moves it. */
  now: number;
  dark: boolean;
  memory: ZmanLevelsMemory;
  /** Open on this day; now is followed when it is today's, and when it is not among the days (or there is none). */
  at?: DayKey | null;
  /** Open on the whole day's circle, with no way there; as soon as the screen is tall enough, unless the person did something first. */
  circle?: boolean;
}

export interface ZmanLevels {
  readonly root: HTMLElement;
  /** An empty box at the far end of the title's line, at every level, for the screen's own Close; the title and the date keep clear of what is in it. */
  readonly headEnd: HTMLElement;
  /** An empty box between the place and the date, seen in the list only, for a note of the screen's: the rows begin under it. */
  readonly headNote: HTMLElement;
  /** The screen is on the whole day's circle, or on its way there; else on the list. */
  readonly circle: boolean;
  /** The day at the title, or the one that is on its way there; null while now is followed. */
  readonly at: DayKey | null;
  /** Other days: more on either side, fewer, or a window elsewhere. What is on the screen stays where it is. */
  setDays: (days: readonly ZmanimCountedDay[]) => void;
  /** What stands at the two edges of the list: more days are on their way, or did not load (a line with Retry). */
  setEdges: (edges: { before: EdgeState; after: EdgeState }) => void;
  /** The day (or now) that was asked for with onWantDay will not come, and what onHeld said is put away: other days that are given later go nowhere. */
  giveUp: () => void;
  setNow: (ms: number) => void;
  setDark: (dark: boolean) => void;
  /** Whether the sheet throws a shade on what is over it (it does until told otherwise). */
  setShade: (shade: boolean) => void;
  goToDay: (day: DayKey) => void;
  goToNow: () => void;
  focus: () => void;
  destroy: () => void;
  /** For the harness and the checks. */
  readonly scene: Scene;
}

/** Between the screen's note and the date under it. */
const NOTE_GAP = 6;
/** Where a place that is a button ends to answer, from the head's top (css.ts): the date's button begins there. In a short phone's circle it is this much higher, in the title's line. */
const PLACE_FOOT = 58;
const PLACE_UP = 24;
/** The title's size (css.ts), and the smallest it is drawn at beside what the screen put at the end of its line. */
const TITLE_PX = 18;
const TITLE_LEAST = 14;
/** The same for a place that is a button, with the arrow after its words. */
const PLACE_PX = 14;
const PLACE_LEAST = 11;
const PLACE_ARROW = 18;
/** In a short phone's circle the place takes the upper part of the date's target: the date answers this much lower instead, where nothing else is pressed. */
const DATE_FOOT = 5;
/** The arrow's place across: its middle is the line's. */
const ARROW_PX = 44;
const ARROW_X = LINE_X - ARROW_PX / 2;
const FONT_SAMPLE = 'אבAbЖж12';
const WEIGHTS = [400, 500, 600] as const;
const REDUCED = '(prefers-reduced-motion: reduce)';

export function createZmanLevels(host: HTMLElement, options: ZmanLevelsOptions): ZmanLevels {
  const { words } = options;
  const stage = makeStage(host, words, options.rtl, options.onPickPlace !== undefined);
  const { doc, root } = stage;
  const win = doc.defaultView as Window & typeof globalThis;
  const reducedMotion = win.matchMedia(REDUCED);
  const measure = new Measure((text, weight) => {
    stage.ctx.font = `${weight} ${BASE}px ${s.font}`;
    return stage.ctx.measureText(text).width;
  });
  /** Days that come again with others beside them are not worked out again. */
  const known = new WeakMap<ZmanimCountedDay, LevelDay>();
  const timelineOf = (days: readonly ZmanimCountedDay[]): Timeline =>
    new Timeline(days.map((source) => {
      const day = known.get(source) ?? levelDay(source);
      known.set(source, day);
      return day;
    }));
  const s: Scene = new Scene(stage, words, options.rtl, measure, timelineOf(options.days), options.now / 1000, options.dark, reducedMotion.matches);
  const middle = new Middle();
  let gone = false;
  /** The circle is still to be opened by itself. */
  let straight = options.circle ?? false;

  // ---- The first example in Study, once on a device: that a zman is a count ----
  let { taught } = options.memory;
  s.mode = options.memory.view;
  /** 1: it is about to be shown; 2: it is on. */
  let example: 0 | 1 | 2 = 0;
  let timer = 0;
  const remember = (): void => options.onRemember({ view: s.mode, taught });
  const teach = (): void => {
    if (s.mode !== 'study' || taught) return;
    if (s.tapped) {
      taught = true;
      remember();
      return;
    }
    if (example) return;
    example = 1;
    timer = win.setTimeout(() => {
      if (s.p !== 2 || s.mode !== 'study' || s.chosenTo || s.hold || s.drag) {
        example = 0;
        return;
      }
      taught = true;
      remember();
      // the next zman's own hours light up one by one, where it is counted by hours; the Shema's where it is not
      const next = s.next >= 0 && s.view.n === s.today && s.timeline.dayIx[s.next] === s.view.n ? s.timeline.row(s.next) : null;
      const count = next && zmanCount(next.key, s.timeline.days[s.today].source);
      example = 2;
      choose(s, next && count && (count.parts[0]?.hours ?? 0) >= 3 ? next.key : 'SOF_SHMA_GRA', doing, true);
      timer = win.setTimeout(hush, s.reduced ? 3000 : 3700);
    }, 700);
  };
  const hush = (): void => {
    win.clearTimeout(timer);
    if (example === 1 && !taught) example = 0;
    if (example === 2) {
      example = 1;
      choose(s, null, doing);
    }
  };

  /** The day (or now) that days were asked for. */
  let wanted: DayKey | 'now' | null = null;
  const doing: Doing = {
    wake,
    want: (day) => {
      wanted = day;
      options.onWantDay(day);
    },
    found: () => {
      if (wanted === null) return;
      wanted = null;
      options.onWantDay(null);
    },
    remember,
    hush,
    teach,
  };

  // ---- Frames, only while something moves ----
  let raf = 0;
  let last = 0;
  function wake(): void {
    s.dirty = true;
    if (raf || gone) return;
    last = 0;
    raf = win.requestAnimationFrame(tick);
  }
  function tick(ts: number): void {
    raf = 0;
    const dt = last ? Math.min(0.034, (ts - last) / 1000) : 1 / 60;
    last = ts;
    s.step = dt;
    s.dirty = false;
    const live = advance(s, dt, doing);
    frame();
    if (live || s.dirty) raf ||= win.requestAnimationFrame(tick);
    else last = 0;
  }

  let edgeStates: { before: EdgeState; after: EdgeState } = { before: 'idle', after: 'idle' };
  /** The side a swipe in the circle was held at, and what the screen was told of it. */
  let pushed: 'before' | 'after' | null = null;
  let held: 'before' | 'after' | null = null;
  let topColour: string | null = null;
  let inSight = '';
  let coat = -1;
  let footKey = '';
  let footY = 0;
  let footBack: number | null = null;
  let arrowReach = { up: 0, down: 0 };
  /** The width of what the screen put at the end of the title's line. */
  let endRoom = 0;

  function frame(): void {
    s.findToday();
    const { timeline: tl } = s;
    const todayKey = s.today >= 0 ? tl.days[s.today].day : null;
    if (todayKey && s.wasToday !== null && s.wasToday !== todayKey && !s.snap) {
      const was = tl.indexOf(s.wasToday);
      if (s.follow || (s.p === 2 && s.day === was && !s.hold)) { // midnight: the new day takes the screen with a glide
        if (s.p > 0 && !tl.days[s.today].sunny) landOnList(s, s.today, doing);
        else if (s.p === 2) s.dayGoal = s.today;
        else {
          s.follow = false;
          s.homing = true;
        }
      }
    }
    if (todayKey) s.wasToday = todayKey;

    const shown = s.hold ? s.dayAt(s.hold.n).mid + s.hold.off : s.now;
    const target = s.hold || s.today >= 0 ? sunU(s, shown) : s.now < tl.time[0] ? -1e5 : 1e5;
    if (s.sunU === null || s.snap || s.hold || Math.abs(target - s.sunU) > 3) s.sunU = target;
    else {
      s.sunU += (target - s.sunU) * (1 - Math.exp(-s.step / 0.12));
      if (Math.abs(target - s.sunU) > 0.002) s.dirty = true;
      else s.sunU = target;
    }
    s.awayNow = s.isAway();
    s.geometry();
    if (s.frame.q < 1 && s.dayGoal === null) s.day = s.follow ? s.today : (s.keep ?? s.frame.day);
    s.view = s.dayView();
    const { view, frame: g } = s;
    s.shownTime = s.hold ? shown : g.q === 1 && view.n !== s.today ? view.mid + s.shownOff() : s.now;
    s.next = tl.covers(s.shownTime) ? tl.nextItem(s.shownTime) : -1;
    g.counted = g.q > 0.7 && s.chosen ? s.countOf(s.chosen) : null;
    g.dim = s.slew(s.flips, 'dim', g.counted ? g.dim : 0, 0.2); // a swipe to a day that lacks the chosen zman lets the ring come back
    s.turnSky();
    collect(s);
    s.primeGround();
    placeRows(s);
    draw(s);
    middle.place(s);
    dress();
    if (s.isAway() !== s.awayNow) s.dirty = true; // it was asked before this frame's geometry: a day just picked needs one more frame to know that now is out of sight
    s.snap = false;
    tell();
  }

  /** The title, the sun, the arrow, and what stands under the circle. */
  function dress(): void {
    const { frame: g, metrics: m, view } = s;
    const { q, top } = g;
    const inkTop = s.inkAt(130);
    const day = s.timeline.days[view.n];
    // from midnight to the night's midpoint the day that ends is not "today" any more
    const isToday = view.n === s.today && dateOf(s, s.now) === day.day;
    const headY = q ? m.titleY - 10 : top;
    stage.head.style.transform = `translateY(${headY}px)`;
    stage.head.style.color = q ? css(inkTop.text) : '';
    const noted = m.note ? 1 - ease(g.p, 0, 0.4) : 0; // the note is the list's: the circle has no room for it
    stage.headNote.style.opacity = String(noted);
    stage.headNote.style.visibility = noted ? '' : 'hidden';
    stage.place.style.color = q ? css(inkTop.muted) : '';
    // on a short phone the date takes the place's line in the circle: the place goes out before it comes; one that is a button moves up
    // into the title's line instead, once the title is out of sight (it is still read out)
    const picks = stage.pickPlace !== null;
    const up = m.small && picks ? PLACE_UP * ease(q, 0.06, 0.3) : 0;
    stage.place.style.opacity = String(m.small && !picks ? 1 - ease(q, 0.02, 0.15) : 1);
    if (picks) {
      stage.place.style.transform = up ? `translateY(${-up}px)` : '';
      stage.title.style.opacity = String(m.small ? 1 - ease(q, 0, 0.14) : 1);
      // both are drawn smaller where the corner's button leaves them too little
      const room = m.width - m.nameX - 16 - endRoom;
      const fitted = (text: string, weight: 400 | 600, px: number, least: number, more = 0): string =>
        `${Math.floor(clamp(((room - more) * BASE) / s.measure.width(text, weight), least, px) * 10) / 10}px`;
      stage.title.style.fontSize = fitted(words.title(isToday), 600, TITLE_PX, TITLE_LEAST);
      stage.place.style.fontSize = fitted(words.place, 400, PLACE_PX, PLACE_LEAST, PLACE_ARROW);
    }
    write(stage.title, words.title(isToday));
    if (m.endUp) stage.headEnd.style.transform = `translateY(${-m.endUp * ease(q, 0.06, 0.3)}px)`;

    const at = sunPlace(s);
    const [x, y] = s.point(at.a, at.out);
    stage.sun.style.transform = `translate(${s.seen(x)}px,${y}px) scale(${sunSize(s) / SUN_BOX})`;
    stage.sun.style.opacity = String(at.shown);
    stage.sun.style.setProperty('--zl-lit', String(1 - ease(g.study, 0.1, 0.6) * ease(q, 0.5, 0.85))); // in Study's circle the hand takes its place (hand.ts)
    coat = dressSun(s, stage.sun, coat);
    stage.sun.style.setProperty('--zl-pale', s.flip(s.flips, 'pale', !(s.sky?.day ?? true) && !sunOnLight(s, y), 0.2).toFixed(2));
    const clock = words.clock(s.shownTime * 1000);
    stage.sun.tabIndex = q === 1 ? 0 : -1;
    attr(stage.sun, 'aria-hidden', String(q !== 1));
    attr(stage.sun, 'aria-valuetext', clock);
    attr(stage.sun, 'aria-valuenow', String(Math.round(clamp(oneTurn(s.shownOff()) + HALF, 0, 86_340) / 60)));

    // The arrow stands right over the line and turns round with the level: it opens the circle, and leads back from there. With nowhere
    // to go it stays, dimmed. The list's sheet is lower than the circle's title, so the arrow is too: it answers from the one place to
    // the other, and a second tap in one spot finds it again; not over the list's own sheet, where the home is, nor on a date or a
    // label that begins under it.
    const arrowY = q ? m.titleY : top + 10;
    const inCircle = s.level() === 2;
    stage.arrow.style.transform = `translate(${s.seen(ARROW_X, ARROW_PX)}px,${arrowY}px)`;
    stage.arrow.style.color = css(inkTop.text);
    const overDate = q > 0 && g.title !== null && g.title.x < ARROW_X + ARROW_PX - 4; // (it begins 2 px under it as a rule)
    const down = m.sheetTop[0] + 10 - arrowY;
    arrowReach = { up: g.p ? arrowY - m.titleY : 0, down: overDate ? 0 : q ? clamp(m.roof - arrowY - ARROW_PX, 0, down) : down };
    stage.arrow.style.setProperty('--zl-up', `${-arrowReach.up}px`);
    stage.arrow.style.setProperty('--zl-down', `${-arrowReach.down}px`);
    stage.arrow.classList.toggle('zl-still', s.still); // opened on the circle, it is turned already
    stage.arrow.classList.toggle('zl-turned', inCircle);
    attr(stage.arrow, 'aria-label', inCircle ? words.arrow.backToList : words.arrow.openCircle);
    attr(stage.arrow, 'aria-disabled', String(!inCircle && !canOpen(s)));

    // under the circle: what the 12 cuts are, and the switch
    const f = ease(q, 0.86, 1);
    const away = q === 1 ? view.n !== s.today && !s.hold : s.isAway();
    const land = s.inkAt(m.switchY + 22);
    stage.foot.style.color = css(s.inkAt(m.footY + 20).text);
    stage.foot.style.opacity = String(away && m.tight ? 0 : f * g.told);
    stage.foot.style.visibility = f && g.told ? '' : 'hidden';
    if (f) {
      foot(away, isToday);
      stage.foot.style.top = `${footY}px`;
    }
    stage.mode.style.top = `${m.switchY}px`;
    stage.mode.style.opacity = String(f);
    stage.mode.style.visibility = f ? '' : 'hidden';
    stage.mode.style.color = css(land.text);
    stage.mode.classList.toggle('zl-on-dark', isBright(land.text));
    stage.modeThumb.style.transform = `translateX(${(s.mirrored ? -100 : 100) * ease(g.study)}%)`;
    for (const view_ of ['watch', 'study'] as const) {
      attr(stage.modes[view_], 'aria-checked', String(s.mode === view_));
      stage.modes[view_].tabIndex = s.mode === view_ ? 0 : -1;
    }

    // "back to now": in Study it stands where the hint was, in Watch in the free place; it is there before the switch comes
    const footInk = s.inkAt(m.footY + 40);
    const onSky = q > 0.5;
    stage.back.hidden = !away;
    stage.back.style.top = `${mix(m.low - 58, m.tight ? m.footY + 2 : mix(m.footY + 30, footBack ?? m.footY + 60, ease(g.study)), ease(q, 0.45, 0.85))}px`;
    stage.back.classList.toggle('zl-on-sky', onSky);
    stage.back.style.color = onSky ? css(footInk.text) : '';
    stage.back.style.setProperty('--zl-pale', (onSky ? isBright(footInk.text) : s.dark) ? '1' : '0');

    if (g.title) {
      const t = g.title;
      const key = s.timeline.days[t.day].day;
      stage.date.style.left = `${s.seen(t.x, t.w)}px`;
      const over = picks ? Math.max(0, headY + PLACE_FOOT - up - t.y) : 0; // what is the place's to answer
      stage.date.style.top = `${t.y + over}px`;
      stage.date.style.width = `${t.w}px`;
      stage.date.style.height = `${t.h - over + (picks && m.small ? DATE_FOOT * ease(q, 0.9, 1) : 0)}px`;
      attr(stage.date, 'aria-label', words.pickDate(words.dayName(key)));
    }
    edges();
  }

  /** The line under the circle. A zman counted in halachic minutes says what they are, in the hint's place; where there is no room for a hint, in the first sentence's. */
  function foot(away: boolean, isToday: boolean): void {
    const { metrics: m, view } = s;
    const day = s.timeline.days[view.n];
    const told = s.chosenTo && s.mode === 'study' ? s.chosen : null;
    const hour = words.hourLength(day.source, isToday);
    const inMinutes = told !== null && saysHalachicMinutes(told, day.source.community);
    const his = told === 'SOF_SHMA_MGA' && day.ring.mga !== null;
    const full = !m.tight && !away;
    const text = his ? words.dayLine(told, day.source) : inMinutes && !full ? `${words.halachicMinute} ${hour}` : `${words.dayLine(null, day.source)} ${hour}`;
    const hint = !full || his ? '' : inMinutes ? words.halachicMinute : !s.tapped ? words.hints.tap : !s.swiped ? words.hints.swipe : '';
    const key = `${text}|${hint}|${away}`;
    if (key === footKey) return;
    footKey = key;
    stage.sentence.textContent = upright(text);
    stage.hint.textContent = upright(hint);
    // the biggest size at which the words end above the switch, or above "back to now"
    const end = m.switchY - (away && !m.tight ? 44 : 10);
    for (const [size, line] of m.tight ? [[12, 15], [11.5, 14], [11, 13.5]] : [[14, 20], [13.5, 18.5], [13, 17.5], [12, 16]]) {
      stage.foot.style.fontSize = `${size}px`;
      stage.foot.style.lineHeight = `${line}px`;
      if (m.footY + stage.foot.offsetHeight <= end) break;
    }
    footY = m.tight ? (m.footY + m.switchY - stage.foot.offsetHeight) / 2 : m.footY; // on a small screen in the middle of what is left
    footBack = m.footY + stage.sentence.offsetHeight + 1;
  }

  /** Where more days are on their way or did not load, a line after the last row, or under the date while the first day is pulled down. */
  function edges(): void {
    const { frame: g, timeline: tl } = s;
    const show = g.p === 0 && s.goal === null;
    const y = (u: number): number => g.anchor[1] + s.along(u);
    const place = (side: 'before' | 'after', top: number, shown: number): void => {
      const { root: el, wait, text, retry } = stage.edges[side];
      const state = edgeStates[side];
      el.hidden = state === 'idle';
      if (state === 'idle') return;
      write(text, state === 'loading' ? words.edgeLoading : words.edgeFailed);
      wait.hidden = state !== 'loading';
      retry.hidden = state !== 'failed';
      el.style.transform = `translateY(${top}px)`;
      el.style.opacity = String(show ? shown : 0);
      el.style.visibility = show && shown > 0.3 ? '' : 'hidden';
    };
    const pulled = y(0) - (g.listY - 21);
    place('before', g.listY + 2, ease(pulled, 14, 40));
    const lastY = y(tl.size - 1) + 24;
    place('after', lastY, s.lowFade(lastY + 22));
  }

  /** What the screen may want to know after a frame. */
  function tell(): void {
    const { frame: g, timeline: tl, view } = s;
    const colour = g.q === 1 ? hex(g.stops[0]) : null;
    if (colour !== topColour) {
      topColour = colour;
      options.onTopColour(colour);
    }
    if (pushed && (g.q < 1 || edgeStates[pushed] === 'idle' || view.n !== (pushed === 'before' ? 0 : tl.days.length - 1))) pushed = null;
    if (pushed !== held) {
      held = pushed;
      options.onHeld(held);
    }
    const [a, b] = g.q > 0 ? [Math.min(view.n, view.o, s.dayGoal ?? view.n), Math.max(view.n, view.o, s.dayGoal ?? view.n)] : [tl.dayOfU(g.u0), tl.dayOfU(g.u1)];
    const sight = `${tl.days[a].day} ${tl.days[b].day}`;
    if (sight !== inSight) {
      inSight = sight;
      options.onView({ first: tl.days[a].day, last: tl.days[b].day });
    }
  }

  // ---- The size and the font ----
  function resize(): void {
    if (gone) return;
    const width = root.clientWidth;
    const height = root.clientHeight;
    if (!width || !height) return;
    const dpr = Math.min(3, win.devicePixelRatio || 1);
    const end = stage.headEnd.offsetWidth;
    stage.dpr = dpr;
    if (stage.canvas.width !== Math.round(width * dpr) || stage.canvas.height !== Math.round(height * dpr)) {
      stage.canvas.width = Math.round(width * dpr);
      stage.canvas.height = Math.round(height * dpr);
    }
    endRoom = end;
    root.style.setProperty('--zl-end', `${end}px`);
    s.metrics = measureLevels({ width, height, top: stage.insets.top.offsetHeight, bottom: stage.insets.bottom.offsetHeight, endRoom: end, endHeight: stage.headEnd.offsetHeight, note: stage.headNote.offsetHeight ? stage.headNote.offsetHeight + NOTE_GAP : 0 });
    const font = win.getComputedStyle(root).fontFamily;
    if (font !== s.font) {
      s.font = font;
      measure.forget();
    }
    if (straight && s.metrics.fits) {
      straight = false;
      landOnCircle(s, doing);
    }
    refresh();
    if (!s.frame) frame(); // the first one at once, so the sheet does not come in empty
    if (!s.metrics.fits && (s.p > 0 || s.goal !== null)) landOnList(s, Math.round(s.day), doing);
  }
  /** What was fitted and laid out is asked again. */
  function refresh(): void {
    s.forget();
    middle.forget();
    footKey = '';
    wake();
  }
  const fontsCame = (): void => {
    if (gone) return;
    measure.forget();
    refresh();
  };

  // ---- From outside ----
  /** The day on the screen; null while now is followed, and on the way back to it. */
  const here = (): DayKey | null => (s.follow || s.homing || !s.frame ? null : s.timeline.days[s.p > 1 ? Math.round(s.dayGoal ?? s.day) : s.frame.day].day);
  let given = options.days;
  function setDays(days: readonly ZmanimCountedDay[]): void {
    if (gone || days.length === 0 || days === given) return;
    given = days;
    // The day on the screen, for a window that does not hold it: nobody asked to leave it
    const seen = wanted === null && here() !== null ? here() : null;
    const kept = s.setTimeline(timelineOf(days));
    s.forget();
    renumber(s);
    footKey = '';
    inSight = '';
    if (!kept) { // a window elsewhere: it was asked for, or the screen gave it; there is nothing to glide from
      Object.assign(s, { hold: null, dayGoal: null, daySpeed: 0, keep: null, homing: false, uSpeed: 0, give: 0, sunU: null, snap: true });
      endPointer();
      s.findToday();
      const goal = wanted ?? seen;
      const day = goal && goal !== 'now' ? s.timeline.indexOf(goal) : s.today;
      const to = clamp(day, 0, s.timeline.days.length - 1);
      wanted = null;
      s.day = to;
      s.follow = to === s.today;
      if (!s.follow) {
        s.keep = to;
        s.u = s.timeline.start[to];
      }
      if (s.level() > 0 && !s.timeline.days[to].sunny) landOnList(s, to, doing);
      if (seen && day < 0) doing.want(seen);
    } else if (wanted) {
      const day = wanted;
      const isThere = day === 'now' ? s.today >= 0 : s.timeline.indexOf(day) >= 0;
      if (isThere) {
        wanted = null;
        if (day === 'now') goNow(s, doing);
        else goToDay(s, day, doing);
      }
    }
    wake();
  }
  const endPointer = (): void => {
    if (s.drag) Object.assign(s.drag, { mode: 'none', sun: null });
  };

  const deaf = listen(s, {
    ...doing,
    hush: () => { // the first thing a finger or a key does
      straight = false;
      hush();
    },
    pickDate: () => {
      if (s.frame.title) options.onPickDate(s.timeline.days[s.frame.title.day].day);
    },
    outside: options.onOutside,
    againstEdge: (side) => {
      pushed = side;
      if (edgeStates[side] === 'failed') options.onRetry(side);
    },
    arrowReach: () => arrowReach,
  });
  const off = new AbortController();
  stage.pickPlace?.addEventListener('click', () => options.onPickPlace?.(), { signal: off.signal });
  for (const side of ['before', 'after'] as const) stage.edges[side].retry.addEventListener('click', () => options.onRetry(side), { signal: off.signal });
  reducedMotion.addEventListener('change', () => {
    s.reduced = reducedMotion.matches;
    wake();
  }, { signal: off.signal });
  doc.addEventListener('visibilitychange', wake, { signal: off.signal });
  const sizes = new win.ResizeObserver(resize);
  for (const el of [root, stage.headEnd, stage.headNote, stage.insets.top, stage.insets.bottom]) sizes.observe(el);

  // where the person starts: on the day asked for, on now, or on the first day given when now is not among them
  s.findToday();
  const asked = options.at ? s.timeline.indexOf(options.at) : -1;
  s.day = asked >= 0 ? asked : Math.max(0, s.today);
  s.follow = s.day === s.today;
  s.u = s.follow ? s.timeline.uOf(s.now) : s.timeline.start[s.day];
  if (!s.follow) s.keep = s.day;
  resize();
  if (doc.fonts) {
    doc.fonts.addEventListener('loadingdone', fontsCame, { signal: off.signal });
    Promise.all(WEIGHTS.map((w) => doc.fonts.load(`${w} ${BASE}px ${s.font}`, FONT_SAMPLE)))
      .then(fontsCame)
      .catch((error: unknown) => console.warn('[zman-levels] the font did not load; the drawing keeps the one it has:', error));
  }

  return {
    root,
    headEnd: stage.headEnd,
    headNote: stage.headNote,
    scene: s,
    get circle() {
      return s.level() === 2;
    },
    get at() {
      if (wanted) return wanted === 'now' ? null : wanted;
      return here();
    },
    setDays,
    setEdges: (next) => {
      edgeStates = next;
      wake();
    },
    giveUp: () => {
      wanted = null;
      pushed = null;
      wake();
    },
    setNow: (ms) => {
      const followed = s.follow && s.today >= 0;
      s.now = ms / 1000;
      if (followed && !s.timeline.covers(s.now)) doing.want('now'); // the phone slept for days: now is past the last loaded day
      wake();
    },
    setDark: (dark) => {
      if (s.dark === dark) return;
      s.dark = dark;
      s.sky = null;
      s.snap = true;
      refresh();
    },
    setShade: (shade) => {
      if (s.shade === shade) return;
      s.shade = shade;
      wake();
    },
    goToDay: (day) => goToDay(s, day, doing),
    goToNow: () => goNow(s, doing),
    focus: () => stage.rows.focus({ preventScroll: true }),
    destroy: () => {
      gone = true;
      win.cancelAnimationFrame(raf);
      win.clearTimeout(timer);
      deaf();
      off.abort();
      sizes.disconnect();
      root.remove();
    },
  };
}

function write(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}
function attr(el: HTMLElement, name: string, value: string): void {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}
