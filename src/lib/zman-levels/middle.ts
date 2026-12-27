// The middle of the circle: the next zman and how long until it; a chosen zman with how it is counted (Study) or how
// far it is (Watch); the time under the sun in the hand; or, on another day, how long the day and its hour are.

import { css, inksOn } from './colours';
import { dayMinutes, oneTurn, theta } from './day';
import { BEAD } from './hand';
import { clamp, ease, mix, type Point } from './maths';
import type { Scene } from './scene';
import type { LevelRow } from './day';
import { instantToWallTime } from '../../utils/wall-time';
import { daysBetween } from '../calendar-view/format';

/**
 * 13½ reads the same way inside Hebrew; a number stays with its word, or with the word before it where the messages bind the two (so a
 * short preposition is not alone on its line); and a hyphenated word is not broken.
 */
export const upright = (text: string): string =>
  text
    .replace(/(^|[^\d.,])([\d.,]*\d[½¼]?|[½¼]) (?=[^\d ])/g, (all: string, before: string, number: string) => (before === '\u00A0' ? all : `${before}${number}\u00A0`))
    .replace(/\d*[½¼]/g, '\u2066$&\u2069')
    .replace(/(\p{L})-(?=\p{L})/gu, '$1\u2060-\u2060');
const ltr = (text: string): string => `\u2066${text}\u2069`;

export const dateOf = (s: Scene, t: number): string => instantToWallTime(new Date(t * 1000), s.dayAt(0).source.tz).slice(0, 10);

/** The smallest a word in the middle is ever drawn. */
const LEAST_PX = 11;
/** How near a word may come to the middle of the hand's bead, and how far the words step aside from it, in px. */
const HAND_CLEAR = BEAD + 5;
const MOST_ASIDE = 14;
/** What the words may take of the room before the ring, where there is no other. */
const SPARE = 6;

interface Said {
  name: string;
  time: string;
  /** A unit after the time, for a length ("10:04 h"). */
  unit: string;
  under: string;
  /** Sentences: the time steps back and the words take the room. */
  long: boolean;
}

/** A zman by the thing a person looks for at that minute: the fast that begins or ends, else its short name. */
const nameOf = (s: Scene, row: LevelRow): string => (row.fast ? s.words.fast(row.fast) : s.words.shortName(row.source));

/** After the day's last zman the next one is tomorrow's: it is said, because the ring still shows today's. */
function nextName(s: Scene, row: LevelRow): string {
  const name = nameOf(s, row);
  const here = s.hold ? s.hold.n : s.today;
  const tomorrow = s.timeline.dayIx[s.next] !== here && dateOf(s, row.t as number) !== dateOf(s, s.shownTime);
  return tomorrow ? s.words.tomorrow(name) : name;
}

/** How many days the circle's day is from today, whether today is loaded or not. */
export function daysFromToday(s: Scene, day: string): number {
  const today = s.today >= 0 ? s.timeline.days[s.today].day : dateOf(s, s.now);
  return daysBetween(today, day);
}

function whatToSay(s: Scene): Said {
  const { words, timeline: tl, view, frame: g } = s;
  const big = g.q > 0.5;
  const study = s.mode === 'study';
  const day = tl.days[view.n];
  const clock = (t: number): string => words.clock(t * 1000);
  const next = s.next >= 0 ? tl.row(s.next) : null;
  if (big && s.hold) {
    const under = next ? `${nextName(s, next)} ${ltr(clock(next.t as number))}, ${words.until((next.t as number) * 1000, s.shownTime * 1000)}` : '';
    return { name: words.sunAt, time: clock(day.mid + s.hold.off), unit: '', under, long: true };
  }
  const chosen = big && s.chosen ? (day.rows.find((r) => r.key === s.chosen) ?? null) : null;
  if (chosen && chosen.t !== null) {
    const name = words.name(chosen.source);
    const said = { name: chosen.fast ? `${name}. ${words.fast(chosen.fast)}` : name, time: clock(chosen.t), unit: '' };
    if (study) return { ...said, under: words.sentence(chosen.key, day.source) ?? '', long: true };
    return { ...said, under: words.distance(chosen.t * 1000, s.now * 1000), long: chosen.fast !== null || name.length > 24 };
  }
  const other = !s.hold && (view.n !== s.today || !next);
  if ((other || !next) && day.sunny) {
    const minutes = dayMinutes(day);
    if (!study) return { name: words.dayLength, time: `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`, unit: words.hoursUnit, under: words.inDays(daysFromToday(s, day.day)), long: true };
    return { name: words.hourLabel, time: words.hourMinutes(day.ring.hour * 1000), unit: words.minutesUnit, under: words.dayLengthLine(minutes), long: true };
  }
  if (!next) return { name: '', time: '', unit: '', under: '', long: false };
  return { name: nextName(s, next), time: clock(next.t as number), unit: '', under: words.until((next.t as number) * 1000, s.shownTime * 1000), long: false };
}

/** A line of words from the middle of the disc, and what it must keep clear of: the disc's edge, and Study's hand (its bead's middle). */
export interface LineBox { x0: number; x1: number; y0: number; y1: number }
interface Clear { room: number; hand: Point | null }

/**
 * How far these lines step aside from the hand, the least that is enough, and how well they stand there: up to 1 they are clear of
 * everything. Where no place is, they give a little on both sides, a few of the 7 px before the ring and a few of the hand's; on the
 * ring itself is worse than anything.
 */
export function stepAside(boxes: readonly LineBox[], { room, hand }: Clear): { by: number; score: number } {
  const far = hand ? Math.hypot(...hand) : 1;
  const away: Point = hand ? [-hand[0] / far, -hand[1] / far] : [0, 0];
  let best = { by: 0, score: Infinity };
  for (let by = 0; by <= (hand ? MOST_ASIDE : 0); by++) {
    const [dx, dy] = [by * away[0], by * away[1]];
    let out = -room;
    let near = Infinity;
    for (const { x0, x1, y0, y1 } of boxes) {
      out = Math.max(out, Math.hypot(Math.max(-x0 - dx, x1 + dx), Math.max(-y0 - dy, y1 + dy) - 2.5) - room);
      if (!hand) continue;
      const [hx, hy] = [hand[0] - dx, hand[1] - dy];
      near = Math.min(near, Math.hypot(Math.max(x0 - hx, 0, hx - x1), Math.max(y0 + 3 - hy, 0, hy - y1 + 3)));
    }
    const score = Math.max(HAND_CLEAR / Math.max(1, near), out <= 0 ? 0 : out <= SPARE ? 1 + out / 6 : 10 + out);
    if (score < best.score) best = { by, score };
    if (score <= 1) break;
  }
  return best;
}

/** What the middle holds now, so it is written and fitted only when it changes. One a drawing. */
export class Middle {
  private written = '';
  private kind: string | null = null;
  /** The widest line as it was fitted for the circle. */
  private wide = 1;
  private underPx = LEAST_PX;
  private under: HTMLElement | null = null;

  /** The words are to be written again, whatever they are (another size, another font). */
  forget(): void {
    this.written = '';
  }

  place(s: Scene): void {
    const { frame: g, metrics: m, stage } = s;
    const { p, q, anchor } = g;
    const th = theta(oneTurn(s.shownOff()));
    if (p > 0) this.write(s, th);
    const x = Math.max((anchor[0] + mix(-26, g.inner, q)) / 2, g.cx);
    const onWheel = Math.min(1, (m.anchor[1][0] - 50) / this.wide);
    const grow = q ? mix(onWheel, 1, q) : onWheel * clamp((anchor[0] - 16) / (m.anchor[1][0] - 16), 0.3, 1);
    if (this.under) { // small while the ring is still closing, and never under 11 px
      const least = mix(11.45, 11.02, q) / (q ? mix(onWheel, 1, q) : onWheel);
      this.under.style.fontSize = `${Math.max(this.underPx, least).toFixed(1)}px`;
    }
    stage.middle.set('color', css(inksOn(s.face(), false).text));
    stage.middle.put(s.seen(x), anchor[1], grow, ease(p, 0.4, 0.85));
  }

  private write(s: Scene, th: number): void {
    const { stage, metrics: m } = s;
    const said = whatToSay(s);
    const key = [said.long, said.name, said.time, said.under, m.width, m.height, s.mode, Math.round(th * 20)].join('|');
    if (key === this.written) return;
    const kind = said.name + (s.chosen ? s.mode : '');
    const fresh = this.kind !== null && this.kind !== kind;
    this.written = key;
    // told once a zman, with how long until it then; the sun in the hand says its own time (its slider's)
    if (this.kind !== kind && !s.hold) stage.status.textContent = [said.name, `${said.time} ${said.unit}`.trim(), said.under].filter(Boolean).join(', ');
    this.kind = kind;
    const inner = stage.middleIn;
    const line = (cls: string, text: string): HTMLElement => {
      const el = stage.doc.createElement('div');
      el.className = cls;
      el.textContent = text;
      return el;
    };
    const lines = [line('zl-name', upright(said.name)), line('zl-time', said.time), line('zl-under', upright(said.under))] as const;
    inner.replaceChildren(...lines);
    if (said.unit) {
      const unit = stage.doc.createElement('small');
      unit.textContent = said.unit;
      lines[1].append(unit);
      if (s.mirrored) lines[1].dir = 'rtl';
    }
    this.fit(s, lines, said.long, th);
    this.under = lines[2];
    this.underPx = parseFloat(lines[2].style.fontSize);
    if (fresh && !s.still && !s.hold && !s.view.w && s.dayGoal === null && typeof inner.animate === 'function') inner.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
  }

  /**
   * The words never leave the disc nor come near Study's hand (Watch's sun rides the line, outside the disc): the biggest size at which
   * every line stays clear. They step aside from the hand before they give up any size; and where nothing is clear of both, the disc's
   * edge is kept, and the hand is let nearer.
   */
  private fit(s: Scene, [name, time, under]: readonly [HTMLElement, HTMLElement, HTMLElement], long: boolean, th: number): void {
    const { metrics: m, stage } = s;
    const inner = stage.middleIn;
    const at: Point = [Math.cos(th) * (s.mirrored ? -1 : 1), Math.sin(th)]; // where the hand is, as seen
    const room = m.radius - m.band - 7;
    const clear: Clear = { room, hand: s.mode === 'study' ? [m.handRadius * at[0], m.handRadius * at[1]] : null };
    const host = stage.middle.el;
    const was = host.style.transform;
    host.style.transform = 'none';
    type Size = [name: number, time: number, under: number, lineHeight?: number];
    const sizes: Size[] = long
      ? [[14, 32, 13], [14, 30, 12.5], [13, 28, 12.5], [13, 26, 12], [12.5, 24, 11.5], [12, 22, 11.5], [11.5, 20, 11.2], [11, 18, 11], [11, 16, 11], [11, 16, 11, 1.14], [11, 14, 11, 1.08]]
      : [[15, 42, 14], [14, 40, 13], [13, 38, 12.5], [12.5, 34, 12], [12, 30, 11.5]];
    const lay = (size: Size, width: number): void => {
      name.style.lineHeight = under.style.lineHeight = size[3] ? String(size[3]) : '';
      inner.style.width = `${width}px`;
      name.style.fontSize = `${size[0]}px`;
      time.style.fontSize = `${size[1]}px`;
      under.style.fontSize = `${size[2]}px`;
    };
    const step = (by: number): void => {
      inner.style.left = `${-by * at[0]}px`;
      inner.style.top = `${-by * at[1]}px`;
    };
    /** The lines as they lie now, from the disc's middle; and the widest. */
    const range = stage.doc.createRange();
    const lines = (): { boxes: LineBox[]; wide: number } => {
      const box = inner.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      const boxes: LineBox[] = [];
      let wide = 0;
      for (const el of [name, time, under]) {
        range.selectNodeContents(el);
        if (el === time) wide = Math.max(wide, range.getBoundingClientRect().width);
        for (const r of range.getClientRects()) {
          wide = Math.max(wide, r.width);
          boxes.push({ x0: r.left - x, x1: r.right - x, y0: r.top - y, y1: r.bottom - y });
        }
      }
      return { boxes, wide };
    };
    let best: { score: number; wide: number; size: Size; width: number; by: number } | null = null;
    step(0);
    for (const size of sizes) {
      const tried = [34, 20, 50, 8].map((less) => {
        const width = 2 * room - less;
        lay(size, width);
        const { boxes, wide } = lines();
        return { size, width, wide, ...stepAside(boxes, clear) };
      });
      const [first] = tried.sort((a, b) => Math.max(1, a.score) - Math.max(1, b.score) || a.by - b.by); // clear, and the least aside
      if (!best || first.score <= 1 || first.score < best.score) best = first;
      if (first.score <= 1) break;
    }
    if (best) {
      lay(best.size, best.width);
      step(best.by);
      this.wide = Math.max(1, best.wide);
    }
    host.style.transform = was;
  }
}
