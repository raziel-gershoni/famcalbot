// The middle of the wheel and of the circle: the next zman and how long until it; a chosen zman with how it is counted (Study) or how
// far it is (Watch); the time under the sun in the hand; or, on another day, how long the day and its hour are.

import { css, inksOn } from './colours';
import { dayMinutes, oneTurn, theta } from './day';
import { clamp, ease, mix } from './maths';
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
  const other = !s.hold && (view.n !== s.today || !next) && (big || s.nowOffWheel());
  if ((other || !next) && day.sunny) {
    const minutes = dayMinutes(day);
    if (big && !study) return { name: words.dayLength, time: `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`, unit: words.hoursUnit, under: words.inDays(daysFromToday(s, day.day)), long: true };
    const under = big ? words.dayLengthLine(minutes) : ltr(`${clock(day.mid + day.ring.netz)} – ${clock(day.mid + day.ring.shkia)}`);
    return { name: words.hourLabel, time: words.hourMinutes(day.ring.hour * 1000), unit: words.minutesUnit, under, long: big };
  }
  if (!next) return { name: '', time: '', unit: '', under: '', long: false };
  return { name: nextName(s, next), time: clock(next.t as number), unit: '', under: words.until((next.t as number) * 1000, s.shownTime * 1000), long: false };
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
    if (this.under) { // small on a small wheel, and never under 11 px
      const least = mix(11.45, 11.02, q) / (q ? mix(onWheel, 1, q) : onWheel);
      this.under.style.fontSize = `${Math.max(this.underPx, least).toFixed(1)}px`;
    }
    stage.middle.set('color', css(inksOn(s.face(), false).text));
    stage.middle.put(s.seen(x), anchor[1], grow, ease(p, 0.4, 0.85));
  }

  private write(s: Scene, th: number): void {
    const { stage, metrics: m, frame: g } = s;
    const said = whatToSay(s);
    const key = [said.long, said.name, said.time, said.under, m.width, m.height, g.q > 0.5, Math.round(th * 20)].join('|');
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
   * The words never leave the disc nor run under the sun: the biggest size at which every line stays clear. Where the longest sentence
   * and the sun meet, the words step a few pixels away from the sun.
   */
  private fit(s: Scene, [name, time, under]: readonly [HTMLElement, HTMLElement, HTMLElement], long: boolean, th: number): void {
    const { metrics: m, stage } = s;
    const inner = stage.middleIn;
    const sunX = Math.cos(th) * (s.mirrored ? -1 : 1); // where the sun is, as seen
    const sunY = Math.sin(th);
    const room = m.radius - m.band - 7;
    const host = stage.middle.el;
    const was = host.style.transform;
    host.style.transform = 'none';
    type Size = [name: number, time: number, under: number, lineHeight?: number];
    const sizes: Size[] = long
      ? [[14, 32, 13], [14, 30, 12.5], [13, 28, 12.5], [13, 26, 12], [12.5, 24, 11.5], [12, 22, 11.5], [11.5, 20, 11.2], [11, 18, 11], [11, 16, 11], [11, 16, 11, 1.14]]
      : [[15, 42, 14], [14, 40, 13], [13, 38, 12.5], [12.5, 34, 12], [12, 30, 11.5]];
    const ways: Array<{ size: Size; by: number }> = [...sizes.map((size) => ({ size, by: 0 })), ...(long ? [5, 7, 9, 11, 13].flatMap((by) => sizes.slice(-3).map((size) => ({ size, by }))) : [])];
    const lay = ({ size, by }: { size: Size; by: number }, width: number): void => {
      name.style.lineHeight = under.style.lineHeight = size[3] ? String(size[3]) : '';
      inner.style.left = `${-by * sunX}px`;
      inner.style.top = `${-by * sunY}px`;
      inner.style.width = `${width}px`;
      name.style.fontSize = `${size[0]}px`;
      time.style.fontSize = `${size[1]}px`;
      under.style.fontSize = `${size[2]}px`;
    };
    let best: { worst: number; wide: number; way: (typeof ways)[number]; width: number } | null = null;
    const range = stage.doc.createRange();
    search: for (const way of ways) for (const less of [34, 20, 50]) {
      const width = 2 * room - less;
      lay(way, width);
      const box = inner.getBoundingClientRect();
      const x = box.left + box.width / 2 + way.by * sunX;
      const y = box.top + box.height / 2 + way.by * sunY;
      const sx = x + m.sunRadius * sunX;
      const sy = y + m.sunRadius * sunY;
      let worst = 0;
      let wide = 0;
      for (const el of [name, time, under]) {
        range.selectNodeContents(el);
        if (el === time) wide = Math.max(wide, range.getBoundingClientRect().width);
        for (const r of range.getClientRects()) {
          wide = Math.max(wide, r.width);
          const out = Math.hypot(Math.max(x - r.left, r.right - x), Math.max(y - r.top, r.bottom - y) - 2.5) / room;
          const off = Math.hypot(Math.max(r.left - sx, 0, sx - r.right), Math.max(r.top + 3 - sy, 0, sy - r.bottom + 3));
          worst = Math.max(worst, out, (m.sun / 2 + 2) / Math.max(1, off));
        }
      }
      if (!best || worst < best.worst) best = { worst, wide, way, width };
      if (worst <= 1) break search;
    }
    if (best) {
      lay(best.way, best.width);
      this.wide = Math.max(1, best.wide);
    }
    host.style.transform = was;
  }
}
