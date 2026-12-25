// Words and their widths: how a name is broken into lines and where each word of them stands. Every word is an element of its own on
// the screen, so it can travel from one line to another; here a line is a list of word numbers. The measuring itself is given from
// outside (the canvas in the browser, the font's own advances in a smoke). Pure beside its memory of what was measured.

import type { Point } from './maths';

export type Weight = 400 | 500 | 600;
/** The width of a text at 15 px. */
export type WidthAt15 = (text: string, weight: Weight) => number;
/** The size widths are measured at; a word drawn at another is scaled. */
export const BASE = 15;

export interface Flow {
  /** Where each word starts, and the middle of its line. */
  at: Point[];
  width: number;
}

export class Measure {
  private readonly widths = new Map<string, number>();
  private readonly split = new Map<string, string[]>();
  constructor(private readonly widthAt15: WidthAt15) {}

  /** The font is another one now (it finished loading): every width is asked again. */
  forget(): void {
    this.widths.clear();
  }

  width(text: string, weight: Weight): number {
    const key = `${weight}${text}`;
    let w = this.widths.get(key);
    if (w === undefined) this.widths.set(key, (w = this.widthAt15(text, weight)));
    return w;
  }

  words(text: string): string[] {
    let w = this.split.get(text);
    if (!w) this.split.set(text, (w = text.split(' ')));
    return w;
  }

  /** Every word on one line. */
  oneLine(text: string): number[][] {
    return [this.words(text).map((_, i) => i)];
  }

  /** Breaks a text into lines no wider than `max` (at 15 px): the fewest lines, then the most even two. A bracket is not broken inside. */
  wrap(text: string, max: number, weight: Weight = 600): number[][] {
    const words = this.words(text);
    const all = words.map((_, i) => i);
    const each = words.map((w) => this.width(w, weight));
    const space = this.width(' ', weight);
    const length = (a: number, b: number): number => each.slice(a, b).reduce((sum, w) => sum + w + space, -space);
    if (words.length === 1 || length(0, words.length) <= max) return [all];
    const bracket = words.findIndex((w) => w.startsWith('('));
    if (bracket > 0 && Math.max(length(0, bracket), length(bracket, words.length)) <= max) return [all.slice(0, bracket), all.slice(bracket)];
    let best = { width: Infinity, cut: 1 };
    for (let cut = 1; cut < words.length; cut++) {
      const width = Math.max(length(0, cut), length(cut, words.length));
      if (width < best.width) best = { width, cut };
    }
    if (best.width <= max || words.length === 2) return [all.slice(0, best.cut), all.slice(best.cut)];
    const out: number[][] = [[]];
    for (const i of all) {
      const line = out[out.length - 1];
      if (line.length && length(line[0], i + 1) > max) out.push([i]);
      else line.push(i);
    }
    return out;
  }

  /** Places the words of the lines. `side` 1: a line starts at x, -1: it ends at x, 0: it is centred on x, and anything between. */
  flow(text: string, lines: number[][], weight: Weight, scale: number, side: number, x: number, y: number, lineHeight: number): Flow {
    const words = this.words(text);
    const at: Point[] = [];
    const space = this.width(' ', weight) * scale;
    const wide = lines.map((line) => line.reduce((sum, i) => sum + this.width(words[i], weight) * scale + space, -space));
    lines.forEach((line, n) => {
      let c = x - (wide[n] * (1 - side)) / 2;
      for (const i of line) {
        at[i] = [c, y + n * lineHeight];
        c += this.width(words[i], weight) * scale + space;
      }
    });
    return { at, width: Math.max(...wide) };
  }
}
