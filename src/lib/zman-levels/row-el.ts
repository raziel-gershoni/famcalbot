// The elements of one row of the list: a day's header, or a zman with its time and every word of its name on its own, so that they can
// travel from the list to the circle. What the person sees is hidden from a screen reader, which hears one line a row instead: a plain
// line in the list and on the wheel, a button in the circle, where a zman can be chosen.

import { capitalise } from '../calendar-view/format';
import type { LevelDay, LevelRow } from './day';
import { Part, type SoftPlace } from './part';
import type { Flips } from './scene';
import type { DrawingWords } from './words';

export class RowEl {
  readonly root: Part;
  readonly key: string;
  /** Its number in the list now: the days on either side of it come and go. */
  i = 0;

  // a zman's
  readonly time: Part | null = null;
  readonly name: Part[] = [];
  /** The circle's short name, where it is another one. */
  readonly short: Part[] | null = null;
  /** The line under the name: the fast that begins or ends here, or that the sun does not make this zman today. */
  readonly under: Part[] | null = null;
  /** After a fast, that the sun does not make its zman today: where how long until it stands (`wait`), in the list alone. */
  readonly note: string = '';
  readonly wait: Part | null = null;
  readonly button: Part<HTMLButtonElement> | null = null;
  private readonly said: HTMLElement | null = null;

  // a day's
  readonly dayName: Part | null = null;
  readonly hebrew: Part | null = null;
  /** The day's name again, small on the wheel's rim where the day starts. */
  readonly mark: Part | null = null;

  /** The words as they are, for their widths. */
  readonly text: { name: string; short: string; under: string; time: string; hebrew: string; fast: string | null; noTime: string | null };

  // on its way (motion.ts)
  readonly flips: Flips = new Map();
  strong = false;
  chosen: boolean | null = null;
  waitText = '';
  /** On the wheel: whether the whole name has room on one line. */
  oneLine: boolean | null = null;
  seat: number[] | null = null;
  seatSpeed: number[] = [0, 0, 0, 0, 0];
  out: SoftPlace | null = null;
  /** How clearly the time is seen, and the name, where two labels meet. */
  shy = 1;
  mute = 1;
  /** It has left the circle, and its words are still gliding home. */
  late = false;

  constructor(doc: Document, readonly day: LevelDay, readonly row: LevelRow | null, words: DrawingWords) {
    this.key = rowKey(day, row);
    const li = doc.createElement('li');
    this.root = new Part(li);
    const part = (cls: string, text: string): Part => {
      const span = doc.createElement('span');
      span.className = cls;
      span.textContent = text;
      span.setAttribute('aria-hidden', 'true');
      li.append(span);
      return new Part(span);
    };
    const say = (text: string): HTMLElement => {
      const span = doc.createElement('span');
      span.className = 'zl-said';
      span.textContent = text;
      li.append(span);
      return span;
    };
    if (!row) {
      const long = words.dayName(day.day);
      const name = capitalise(long);
      const hebrew = words.hebrewDate(day.day);
      li.className = 'zl-day';
      this.dayName = part('zl-d', name);
      this.hebrew = part('zl-b', hebrew);
      this.mark = part('zl-d', name);
      this.text = { name, short: name, under: '', time: '', hebrew, fast: null, noTime: null };
      this.said = say(`${long}, ${hebrew}`);
      return;
    }
    const name = words.name(row.source);
    const short = words.shortName(row.source);
    const fast = row.fast ? words.fast(row.fast) : null;
    const noTime = row.t === null ? words.noTime : null;
    const under = fast ?? noTime ?? '';
    if (fast && noTime) this.note = noTime;
    const time = row.t === null ? '–' : words.clock(row.t * 1000);
    const each = (text: string, cls: string): Part[] => text.split(' ').map((w) => part(cls, w));
    this.text = { name, short, under, time, hebrew: '', fast, noTime };
    if (row.accent) li.className = 'zl-w';
    this.time = part('zl-t', time);
    this.name = each(name, 'zl-n');
    if (short !== name) this.short = each(short, 'zl-n');
    if (under) this.under = each(under, row.fast ? 'zl-f' : 'zl-l');
    this.wait = part('zl-l', '');
    const line = [name, fast, noTime ?? time].filter(Boolean).join(', ');
    this.said = say(line);
    if (row.t !== null) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.dataset.key = row.key;
      button.setAttribute('aria-label', line);
      button.hidden = true;
      li.append(button);
      this.button = new Part(button);
    }
  }

  setStrong(strong: boolean): void {
    if (this.strong === strong) return;
    this.strong = strong;
    this.root.el.classList.toggle('zl-w', strong);
  }
  setWait(text: string): void {
    if (this.waitText === text || !this.wait) return;
    this.waitText = text;
    this.wait.el.textContent = text;
  }
  /** In the circle a zman is a button; elsewhere it is only read. */
  setPressable(on: boolean): void {
    if (this.button && this.said && this.button.el.hidden === on) {
      this.button.el.hidden = !on;
      this.said.hidden = on;
    }
  }
  setChosen(on: boolean): void {
    if (this.chosen === on) return;
    this.chosen = on;
    this.button?.el.setAttribute('aria-pressed', String(on));
  }
  /** The words that are drawn. */
  get parts(): Part[] {
    return [this.time, ...this.name, ...(this.short ?? []), ...(this.under ?? []), this.wait].filter((p): p is Part => p !== null);
  }
}

export const rowKey = (day: LevelDay, row: LevelRow | null): string => `${day.day} ${row?.key ?? ''}`;
