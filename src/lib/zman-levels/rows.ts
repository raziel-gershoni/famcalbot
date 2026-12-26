// The rows: the list's items near the screen, whose times and words are carried from level to level. In the list and on the wheel a
// row stands beside its dot; in the circle its label has a seat (seats.ts). Each frame says of every part where it is, how big and how
// clear; nothing is laid out by the page.

import { css, type Rgb } from './colours';
import { FLAT } from './curve';
import { theta } from './day';
import { clamp, ease, mix, mixPoint, type Point } from './maths';
import { NAME_X, type Metrics } from './metrics';
import type { Part } from './part';
import { RowEl, rowKey } from './row-el';
import type { RowForm, RowFrame, Scene } from './scene';
import { comeBack, giveWay, soft, takeSeats, type Rider } from './seats';
import type { Measure } from './text';

/** The sizes the parts are drawn at, as in css.ts: a word's scale is its size over these. */
const NAME_PX = 15;
const TIME_PX = 16;
const UNDER_PX = 13;
/** Between two things said under a name. */
const UNDER_GAP = 10;
/** No line under a name ends nearer than this to the side of the screen. */
const LEAST_SIDE = 5;
/** Half the height of a letter's body, for the boxes two words must not share. */
const HALF_LETTER = 6;

/** Which items are near the screen: only these are in the page. */
export function collect(s: Scene): void {
  const { frame: g, timeline: tl, metrics: m, view } = s;
  const { e, q } = g;
  const y = g.anchor[1];
  const ids = new Set<number>();
  g.u0 = tl.uAt(g.focus - (y - g.listY) * mix(1, 1.25, e) - 60, e);
  g.u1 = tl.uAt(g.focus + (m.height - y) * mix(1, 1.25, e) + 60, e);
  if (q < 0.5) {
    for (let i = Math.max(0, Math.ceil(g.u0)); i <= Math.min(tl.size - 1, g.u1); i++) ids.add(i);
    ids.add(tl.start[tl.dayOfU(Math.min(g.u0, s.u))]);
    ids.add(tl.start[tl.dayOfU(s.u)]);
  }
  if (q > 0) for (let i = tl.start[view.n]; i < tl.endOf(view.n); i++) ids.add(i);
  g.ids = [...ids].sort((a, b) => a - b);

  const wanted = new Set(g.ids.map((i) => keyOf(s, i)));
  for (const [key, el] of s.pool) {
    if (wanted.has(key)) continue;
    el.root.el.remove();
    s.pool.delete(key);
  }
  for (const i of g.ids) rowEl(s, i);
}

const keyOf = (s: Scene, i: number): string => rowKey(s.timeline.days[s.timeline.dayIx[i]], s.timeline.row(i));

function rowEl(s: Scene, i: number): RowEl {
  const key = keyOf(s, i);
  let el = s.pool.get(key);
  if (!el) {
    el = new RowEl(s.stage.doc, s.timeline.days[s.timeline.dayIx[i]], s.timeline.row(i), s.words);
    let after: RowEl | null = null;
    for (const other of s.pool.values()) if (other.i > i && (!after || other.i < after.i)) after = other;
    s.stage.rows.insertBefore(el.root.el, after ? after.root.el : null);
    s.pool.set(key, el);
  }
  el.i = i;
  return el;
}

/** The days are others: a row that is not the same any more is made again. */
export function renumber(s: Scene): void {
  const tl = s.timeline;
  for (const [key, el] of s.pool) {
    const day = tl.indexOf(el.day.day);
    const j = day < 0 || !el.row ? -1 : tl.days[day].rows.findIndex((r) => r.key === el.row?.key);
    const row = j < 0 ? null : tl.days[day].rows[j];
    if (day < 0 || (el.row && (!row || row.t !== el.row.t || row.fast !== el.row.fast))) {
      el.root.el.remove();
      s.pool.delete(key);
    } else el.i = tl.start[day] + j + 1;
  }
}

/** The list: the time by the line, the name after it, and under the name a fast, then that there is no time, or how long until it. */
function listForm(s: Scene, el: RowEl, waits: boolean): { form: RowForm; as: NonNullable<RowFrame['listAs']> } {
  const { measure, metrics: m, frame: g } = s;
  const text = el.text.name;
  const weight = el.strong ? 600 : 400;
  const lines = measure.wrap(text, m.width - 16 - m.anchor[0][0] - NAME_X, weight);
  const under = el.under ? 1 : waits ? 1 - ease(g.e, 0, 0.2) : 0;
  const n = lines.length + under;
  const lh = mix(18, 14.5, clamp(n - 2, 0, 1));
  const y = (-(n - 1) * lh) / 2;
  const as = (ls: number[][], y0: number, step = 17): Point[] => measure.flow(text, ls, weight, 1, 1, NAME_X, y0, step).at;
  return { form: { time: [20, 0], name: as(lines, y, lh), under: [NAME_X, y + lines.length * lh], w: 0, h: 0, lines, free: 1, moved: new Set(), one: null }, as };
}

/** What may stand under a name: the fast that begins or ends at the zman, and that the sun does not make it that day. */
export interface UnderWords {
  fast: string | null;
  noTime: string | null;
}
/** How wide it is in the list: the fast first, then that there is no time, or how long until it (`wait`). */
export function underWidth(measure: Measure, { fast, noTime }: UnderWords, wait: string): number {
  const own = [fast && measure.width(fast, 600), noTime && measure.width(noTime, 400), wait && measure.width(wait, 400)].filter((w): w is number => typeof w === 'number');
  return own.reduce((sum, w) => sum + (w * UNDER_PX) / NAME_PX + UNDER_GAP, -UNDER_GAP);
}
/** Has the wheel room for its first words, where its rim leaves the least? A fast alone is said there: its dash says the rest. */
export function underFits(measure: Measure, m: Metrics, { fast, noTime }: UnderWords): boolean {
  return m.anchor[1][0] + NAME_X + underWidth(measure, { fast, noTime: fast ? null : noTime }, '') <= m.width - LEAST_SIDE;
}

/** On the wheel the rows are closer: that a zman has no time is said by its dash alone where the name takes two lines, or where there is no room. */
const underOnWheel = (s: Scene, el: RowEl, lines: number[][]): boolean => el.under !== null && (el.row?.fast != null || (lines.length < 2 && underFits(s.measure, s.metrics, el.text)));

/** The wheel: the same row, closer. A long name takes two lines where the rim leaves it little room, and unfolds into one where there is more. */
function wheelForm(s: Scene, el: RowEl, x: number, oneInList: boolean, i: number): RowForm {
  const { measure, metrics: m, frame: g } = s;
  const scale = 0.9;
  const text = el.text.name;
  const weight = el.strong ? 600 : 400;
  const room = m.width - 8 - NAME_X;
  const lines = measure.wrap(text, (room + 3 - m.anchor[1][0]) / scale, weight);
  const under = underOnWheel(s, el, lines) ? 1 : 0;
  const n = lines.length + under;
  const lh = n > 2 ? 12.5 : 15;
  const y = (-(n - 1) * lh) / 2;
  const f = measure.flow(text, lines, weight, scale, 1, NAME_X, y, lh);
  const wide = under ? (measure.width(el.text.under, el.row?.fast ? 600 : 400) * UNDER_PX) / NAME_PX : 0;
  const form: RowForm = { time: [24, 0], name: f.at, under: [NAME_X, y + lines.length * lh], w: Math.max(f.width, wide), h: Math.max(18, n * lh + 3), lines, free: 1, moved: new Set(), one: null };
  if (lines.length < 2) return form;

  const one = measure.flow(text, measure.oneLine(text), weight, scale, 1, NAME_X, 0, 0);
  const rest = g.p === 1;
  const spare = room - (rest ? x : s.wheelX(i)) - one.width;
  const up = under ? -7.5 : 0;
  if (rest || g.q === 0 || el.oneLine === null) el.oneLine = spare > (el.oneLine === null && !rest ? 5 : el.oneLine ? 6 : 14) && (rest || oneInList);
  if (!rest && g.q === 0 && oneInList) { // to and from the list the line breaks early on the way, where the name still has room: what goes to the second line fades there
    el.flips.set('one', el.oneLine ? 1 : 0);
    const free = el.oneLine ? 1 : 1 - ease(g.e, 0.03, 0.5);
    return {
      ...form, free, moved: new Set(free < 1 ? lines.slice(1).flat() : []), one: one.at.map((v): Point => [v[0], up]),
      w: mix(form.w, Math.max(wide, one.width), free), under: [NAME_X, mix(form.under[1], 8, free)],
    };
  }
  const free = s.flip(el.flips, 'one', el.oneLine, 0.3);
  if (!free) return { ...form, free: 0 };
  const fx = ease(free, 0, 0.6);
  const fy = ease(free, 0.45, 1);
  return {
    ...form, free, name: form.name.map((v, k): Point => [mix(v[0], one.at[k][0], fx), mix(v[1], up, fy)]),
    w: Math.max(wide, mix(f.width, one.width, fx)), under: [NAME_X, mix(form.under[1], 8, fy)],
  };
}

/** Places every row of this frame. */
export function placeRows(s: Scene): void {
  s.frames++;
  const { frame: g, timeline: tl, view } = s;
  const { q, e, counted } = g;
  const other = q === 1 && view.n !== s.today && !s.hold;
  const held = tl.start[view.n];
  const own: Rider[] = [];
  g.rows = [];
  for (const i of g.ids) {
    const el = s.pool.get(keyOf(s, i)) as RowEl;
    const row = tl.row(i);
    if (!row) {
      dayName(s, el, i, i === held);
      continue;
    }
    const mine = tl.dayIx[i] === view.n;
    const label = q > 0 && mine ? s.labelOf(row.key) : null;
    const a = s.angle(i, label ? label.th : theta(tl.time[i] - view.mid));
    const at = s.point(a);
    const next = i === s.next && !other;
    const past = (row.t ?? tl.time[i]) <= s.shownTime && !other;
    const chosen = !!counted && row.key === s.chosen;
    const wheelEdge = mix(1, Math.abs(a) > 1.45 && !label ? 0 : ease(at[0], 2, 34), e * (1 - ease(q, 0, 0.3)));
    const alpha = (q && !label ? clamp(1 - q * 16, 0, 1) : 1) * s.topFade(at[1]) * s.lowFade(at[1]) * wheelEdge * (label ? label.fade : 1);
    el.setStrong(row.accent || (counted ? chosen : next));
    el.setChosen(mine && row.key === s.chosen);
    el.setWait(next && row.t !== null ? s.words.until(row.t * 1000, s.shownTime * 1000) : el.note);
    const ink = s.inkAt(at[1]);
    const list = q === 0 && e < 1 ? listForm(s, el, next) : null;
    const frame: RowFrame = {
      i, row, el, a, at, label, next, past, alpha, big: counted ? chosen : next, dot: row.accent ? ink.accent : ink.text,
      list: list?.form ?? null, listAs: list?.as ?? null, wheel: q < 1 && e > 0 ? wheelForm(s, el, at[0], !list || list.form.lines.length === 1, i) : null,
      seat: null, box: null, ink: ink.text, seen: 0, ray: 1, say: [], dimmed: 1,
    };
    g.rows.push(frame);
    if (label) own.push(frame as Rider);
  }
  if (q > 0) takeSeats(s, own);

  for (const row of g.rows) {
    const quiet = row.row.t === null ? 0.8 : row.past ? (row.row.accent || row.row.fast ? mix(0.9, 1, q) : mix(0.7, 0.93, ease(q, 0.05, 0.3))) : 1;
    const clear = !counted || row.row.key === s.chosen || counted.rows.includes(row.row.key) || row.row.accent;
    row.dimmed = counted ? mix(quiet, clear ? 1 : 0.88, g.dim) : quiet;
    if (row.seat && row.label) layLabel(s, row as Rider);
    else layRow(s, row);
    row.el.setPressable(q === 1 && row.seat !== null);
  }
  if (q > 0 && q < 1) giveWay(s, own);
  else for (const o of own) comeBack(s, o.el);
  for (const { el, say, seat, at, seen, dimmed } of own) {
    seat.shy = el.shy;
    el.root.put(s.seen(at[0]), at[1], 1, seen * dimmed * el.shy);
    say.forEach((x, n) => lay(s, x.part, x.at[0] - at[0], x.at[1] - at[1], x.width, x.scale, x.shown * (n && el.shy > 0.01 ? el.mute / Math.max(el.shy, el.mute) : 1)));
  }
}

/** A row's part `w` wide, x from the row's own place. */
const lay = (s: Scene, part: Part, x: number, y: number, w: number, scale: number, shown: number): void => part.put(s.inside(x, w), y, scale, shown);

const timeWidth = (s: Scene): number => s.measure.width('00:00', 600) / NAME_PX;

/** A zman's words on the way to the circle and in it: under each other, by its seat. What they are is said here; how clearly they are seen is known last. */
function layLabel(s: Scene, o: Rider): void {
  const { frame: g, metrics: m, measure } = s;
  const { q, tuck } = g;
  const { el, row, seat, wheel, at } = o;
  const l = o.label.a;
  const weight = el.strong ? 600 : 400;
  const scale = m.nameSize / NAME_PX;
  const digits = timeWidth(s);
  const tone = (part: Part, y: number, accent = row.accent): void => {
    const ink = s.inkAt(y);
    part.set('color', css(accent ? ink.accent : ink.text));
  };
  o.box = l.box;
  o.ink = row.accent ? s.inkAt(seat.top + 8).accent : s.inkAt(seat.top + 8).text;
  o.say = [];

  const beside: Point = [seat.x, seat.top + seat.h / 2];
  const below: Point = [seat.x - (digits * m.timeSize * (1 - seat.side)) / 2, seat.top + l.timeLine / 2];
  const time = mixPoint(beside, below, tuck);
  // a name that would be cut at the screen's edge is not seen; its time, which stands nearer the ring, is, as long as it has room itself
  const lidded = q < 1 ? ease(seat.top, g.under - 6, g.under - 1) : 1;
  const edge = s.slew(el.flips, 'edge', ease(seat.left, -4, q === 1 ? 5 : 8), 0.07); // (at rest a label may stand 5 px from the edge)
  o.seen = o.alpha * s.slew(el.flips, 'edgeT', ease(time[0], -4, 8) * lidded, 0.07);
  const say = (part: Part, p: Point, width: number, k: number, shown: number): void => {
    o.say.push({ part, at: p, width, scale: k, shown: part === el.time ? shown : shown * edge, box: [p[0], p[1] - HALF_LETTER * k, width, 2 * HALF_LETTER * k] });
  };
  const clock = el.time as Part;
  clock.drawn = time;
  say(clock, time, digits * mix(TIME_PX, m.timeSize, tuck), mix(1, m.timeSize / TIME_PX, tuck), 1);
  tone(clock, time[1]);

  const nextTo = (v: Point): Point => [seat.x + v[0] - 24, beside[1] + v[1]];
  const under = measure.flow(l.text, l.lines, weight, scale, seat.side, seat.x, seat.top + l.timeLine + l.nameLine / 2, l.nameLine).at;
  const lineOf = (lines: number[][], n: number): number => lines.findIndex((line) => line.includes(n));
  const full = measure.words(el.text.name);
  el.name.forEach((part, n) => {
    const b = wheel ? nextTo(wheel.name[n]) : (under[n] ?? time);
    // a word that goes to another line fades there, across no other word
    const jumps = !el.short && !!wheel && lineOf(wheel.lines, n) !== lineOf(l.lines, n);
    let z: Point;
    if (el.short) z = b;
    else if (jumps) {
      z = tuck < 0.5 ? b : (under[n] ?? time);
      part.soft = null;
    } else {
      const v: Point = [mix(b[0], under[n][0], ease(tuck, 0.3, 1)), mix(b[1], under[n][1], ease(tuck, 0, 0.6))]; // down first, then in, so it never crosses its own time
      part.soft = soft(s, part.soft, v[0] - seat.x, v[1] - seat.top);
      z = [part.soft.x + seat.x, part.soft.y + seat.top];
    }
    part.drawn = z;
    const k = el.short ? 0.9 : mix(0.9, scale, tuck);
    const wide = measure.width(full[n], weight) * k;
    const whole = q < 1 ? 1 - ease(z[0] + wide - m.width, 0, 5) : 1; // a word that would be cut at the screen's edge is not seen
    say(part, z, wide, k, whole * (el.short ? (wheel ? 1 - ease(tuck, 0, 0.6) : 0) : jumps ? ease(Math.abs(2 * tuck - 1), 0.1, 0.9) : 1));
    tone(part, z[1]);
  });
  if (el.short) {
    const words = measure.words(l.text);
    el.short.forEach((part, n) => {
      say(part, under[n], measure.width(words[n], weight) * scale, scale, ease(tuck, 0.4, 1));
      tone(part, under[n][1]);
    });
  }
  if (el.under) {
    const words = measure.words(el.text.under);
    const lines = l.fastLines.length ? l.fastLines : measure.oneLine(el.text.under);
    const low = measure.flow(el.text.under, lines, 600, scale, seat.side, seat.x, seat.top + l.timeLine + l.nameLine * (l.lines.length + 0.5), l.nameLine).at;
    const side = wheel ? measure.flow(el.text.under, measure.oneLine(el.text.under), 600, UNDER_PX / NAME_PX, 1, wheel.under[0], wheel.under[1], 0).at : null;
    el.under.forEach((part, n) => {
      const v = side ? mixPoint(nextTo(side[n]), low[n], tuck) : low[n];
      const size = mix(UNDER_PX, m.nameSize, tuck);
      say(part, v, (measure.width(words[n], 600) * size) / NAME_PX, size / UNDER_PX, 1);
      tone(part, v[1], true);
    });
  }
  el.wait?.hide();
  if (q === 1 && !s.view.w && el.button) {
    const [x, y, w, h] = l.box;
    el.button.set('left', `${s.inside(x - at[0] - 4, w + 8)}px`);
    el.button.set('top', `${y - at[1] - 3}px`);
    el.button.set('width', `${w + 8}px`);
    el.button.set('height', `${h + 6}px`);
  }
}

/** A row in the list, on the wheel, or between them. */
function layRow(s: Scene, o: RowFrame): void {
  const { frame: g, metrics: m, measure } = s;
  const { q, e } = g;
  const { el, row, at, list, wheel, next, alpha, dimmed } = o;
  const form = list ?? wheel;
  el.seat = null;
  el.flips.delete('edge');
  el.flips.delete('edgeT');
  comeBack(s, el);
  if (el.out) {
    el.out = null;
    el.late = !s.still;
    for (const part of el.parts) part.soft = null;
  }
  if (!form) { // it is of another day, and the circle has closed
    el.root.put(s.seen(at[0]), at[1], 1, 0);
    return;
  }
  const weight = el.strong ? 600 : 400;
  const ink = s.inkAt(at[1]);
  const plain = (part: Part): void => part.set('color', q ? css(row.accent ? ink.accent : ink.text) : '');
  /** What was still on its way from the circle arrives softly. */
  const arrive = (part: Part, x: number, y: number): Point => {
    if (!el.late || !part.drawn) return [x, y];
    const f: Point = part.late ? [part.late[0] * 0.8 ** (s.step * 60), part.late[1] * 0.8 ** (s.step * 60)] : [part.drawn[0] - at[0] - x, part.drawn[1] - at[1] - y];
    part.late = f;
    if (Math.hypot(...f) < 0.3) part.drawn = part.late = null;
    else s.dirty = true;
    return [x + f[0], y + f[1]];
  };
  const between = (k: 'time' | 'under'): Point => (list && wheel ? mixPoint(list[k], wheel[k], e) : form[k]);

  const clock = el.time as Part;
  const time = arrive(clock, ...between('time'));
  el.root.put(s.seen(at[0]), at[1], 1, alpha * dimmed * el.shy * (el.late ? s.topFade(at[1] + time[1]) : 1));
  el.root.set('color', css(row.accent ? ink.accent : ink.text));
  plain(clock);
  const slot = timeWidth(s) * TIME_PX;
  const wide = row.t === null ? (measure.width(el.text.time, 600) * TIME_PX) / NAME_PX : slot;
  lay(s, clock, time[0] + (slot - wide) / 2, time[1], wide, 1, 1);

  const size = list ? mix(1, 0.9, e) : 0.9;
  const lean = ease(e, 0, 0.4);
  const folded = list && o.listAs && wheel?.one && wheel.free < 1 ? o.listAs(wheel.lines, list.name[0][1] - 8.5) : null; // both forms break the name at the same word
  const words = measure.words(el.text.name);
  let over = 0; // on the way, and while the wheel turns under it, a long name keeps to the screen
  const places = el.name.map((_, n): Point => {
    const free = !wheel ? 1 : folded && wheel.moved.has(n) ? (wheel.free > 0.5 ? 1 : 0) : folded ? wheel.free : 1;
    const a = list && (folded ? mixPoint(folded[n], list.name[n], free) : list.name[n]);
    const b = wheel && (wheel.one ? mixPoint(wheel.name[n], wheel.one[n], free) : wheel.name[n]);
    const v: Point = a && b ? [mix(a[0], b[0], e), mix(a[1], b[1], wheel.lines.length > 1 ? e : lean)] : ((a ?? b) as Point);
    if (wheel) over = Math.max(over, at[0] + v[0] + measure.width(words[n], weight) * size - m.width + 6);
    return v;
  });
  el.name.forEach((part, n) => {
    plain(part);
    const w = measure.width(words[n], weight) * size;
    const late = el.late && part.drawn !== null;
    const z = arrive(part, places[n][0] - Math.min(over, 5), places[n][1]);
    const cut = late ? 1 - ease(at[0] + z[0] + w - m.width, 0, 5) : 1;
    lay(s, part, z[0], z[1], w, size, cut * el.mute * (folded && wheel?.moved.has(n) ? ease(Math.abs(2 * wheel.free - 1), 0.1, 0.9) : 1));
  });
  el.short?.forEach((part) => part.hide());

  const under = between('under');
  let used = 0;
  if (el.under) {
    const heavy = row.fast ? 600 : 400;
    const each = measure.words(el.text.under);
    const f = measure.flow(el.text.under, measure.oneLine(el.text.under), heavy, UNDER_PX / NAME_PX, 1, under[0], under[1], 0);
    used = f.width + UNDER_GAP;
    el.under.forEach((part, n) => {
      lay(s, part, ...f.at[n], (measure.width(each[n], heavy) * UNDER_PX) / NAME_PX, 1, wheel && !underOnWheel(s, el, wheel.lines) ? 1 - ease(e, 0, 0.5) : 1);
      part.set('color', css(row.fast ? ink.accent : ink.muted));
    });
  }
  if (el.wait) {
    lay(s, el.wait, under[0] + used, under[1], (measure.width(el.waitText, 400) * UNDER_PX) / NAME_PX, 1, next || el.note ? 1 - ease(g.p, 0, 0.18) : 0);
    el.wait.set('color', el.note ? css(ink.muted) : '');
  }
}

/**
 * A day's name, over the times (a little nearer the line where a long date needs the room): a line of the list, held at its top while its
 * day is there. On the wheel the held one is the day at the middle, and each day's start is a small mark on the rim. In the circle it
 * stands under the arrows, and the title beside them stays.
 */
function dayName(s: Scene, el: RowEl, i: number, held: boolean): void {
  const { frame: g, timeline: tl, metrics: m, measure } = s;
  const { q, e } = g;
  const name = el.dayName as Part;
  const hebrew = el.hebrew as Part;
  const mark = el.mark as Part;
  const nameW = measure.width(el.text.name, 600);
  const hebrewW = (measure.width(el.text.hebrew, 400) * UNDER_PX) / NAME_PX;
  const most = m.width - 20 - nameW - hebrewW;
  const edge = Math.min(m.anchor[0][0] + 20, most);
  const headY = g.listY - 21;
  const flatY = (j: number): number => g.anchor[1] + s.along(j);
  const y0 = flatY(i);
  const a = s.angle(i, theta(tl.time[i] - s.view.mid));
  const on: Point = Math.abs(a) < 1.45 || g.bend < FLAT ? s.point(a) : [-99, y0];
  const small = mix(1, 0.87, e);
  const listy = e <= 0.25;
  const ink = s.inkAt(q ? g.dateY : 220);
  el.root.set('color', css(ink.text));
  hebrew.set('color', css(ink.muted as Rgb));
  el.root.put(s.seen(0), 0, 1, 1);

  // its place in the list or on the rim
  const near = listy ? (1 - ease(y0, headY, headY + 44)) * (1 - ease(e, 0, 0.25)) : 0;
  const byLine = on[0] + mix(20, 24, e);
  const x = mix(mix(Math.min(byLine, most), byLine, ease(e, 0, 0.25)), edge, near);
  const y = Math.max(on[1] + mix(6, 0, e), listy ? headY : -99);
  const inList = mix(1, ease(on[1], g.listY - 4, g.listY + 12), Math.min(1, e * 4)) * mix(1, ease(on[1], g.listY + 8, g.listY + 26), ease(e, 0.25, 0.6));
  const shown = mix(1, ease(on[0], 2, 34), e) * s.lowFade(on[1]) * (q ? clamp(1 - q * 30, 0, 1) : inList);
  if (!held && listy) { // it is still a line of the list
    const o = shown * (y0 < headY ? 0 : 1);
    lay(s, name, x, y, nameW * small, small, o);
    lay(s, hebrew, x + nameW * small + 10, y + 1, hebrewW, UNDER_PX / NAME_PX, o * (1 - ease(e, 0, 0.22)));
    mark.hide();
    return;
  }
  lay(s, mark, x, y, nameW * small, small, listy || held ? 0 : Math.min(shown, ease(s.slew(el.flips, 'mark', shown, 0.34)))); // it comes when the day's last name has reached its place

  // held: pushed away by the next day in the list; on the wheel it changes in a moment
  const next = tl.start[tl.dayIx[i] + 1];
  const room = next === undefined ? 1e9 : flatY(next) - headY;
  const turn = s.flip(el.flips, 'held', held, 0.24);
  const z = Math.min(1, e * 4);
  const o = q ? (held ? 1 : 0) : mix(held ? ease(room, 22, 36) : 0, ease(turn, 0.5, 1), z);
  const y1 = Math.min(headY, headY + (room - 36) * (1 - z));
  // to the circle it keeps its line and goes up a little; on a small screen it takes the place's line under the title, aside first, clear of the arrows, then up
  const fit = m.small ? Math.min(1, (m.titleEnd - m.nameX) / ((nameW * UNDER_PX) / NAME_PX + 8 + (hebrewW * 12.5) / UNDER_PX)) : 1;
  const f = m.small ? ease(g.home, 0, 0.45) : 0;
  const k = mix(1, (UNDER_PX / NAME_PX) * fit, f);
  const kb = mix(1, (12.5 / UNDER_PX) * fit, f);
  const d: Point = [mix(edge, m.nameX, f), q ? g.dateY : y1];
  const b: Point = [d[0] + nameW * k + mix(10, 8, f), d[1] + 1 - 0.5 * f];
  lay(s, name, ...d, nameW * k, k, o);
  lay(s, hebrew, ...b, hebrewW * kb, (UNDER_PX / NAME_PX) * kb, o);
  if (held) g.title = { x: d[0], y: d[1] - mix(22, 29, g.home), w: b[0] + hebrewW * kb - d[0], h: 44, low: d[1] + 7, day: tl.dayIx[i] };
}
