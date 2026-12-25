// An element the drawing moves: its place, size and strength are written only when they change, and what is still on its way (a word
// that glides, a label on a spring) is kept beside it. Transforms and opacity only, so nothing is laid out again in a frame.

import type { Point } from './maths';

/** A place that is followed softly (motion.ts soft). */
export interface SoftPlace {
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  speed: number;
  pull: number;
}

type Written = 'opacity' | 'transform' | 'color' | 'fontSize' | 'left' | 'top' | 'width' | 'height';

export class Part<E extends HTMLElement = HTMLElement> {
  private readonly written: Partial<Record<Written, string>> = {};
  /** Where the word was drawn in the circle, in the drawing's own places; and how far it still is from its place in the list. */
  drawn: Point | null = null;
  late: Point | null = null;
  /** Its soft place inside its label. */
  soft: SoftPlace | null = null;
  /** Its place in the frame `seenIn`: how fast it goes is read from the two. */
  at: Point = [0, 0];
  seenIn = -1;

  constructor(readonly el: E) {}

  set(key: Written, value: string): void {
    if (this.written[key] === value) return;
    this.written[key] = value;
    this.el.style[key] = value;
  }

  /** At (x, y), `scale` its size, `shown` how clearly. */
  put(x: number, y: number, scale: number, shown: number): void {
    this.set('opacity', shown < 0.01 ? '0' : shown > 0.99 ? '1' : shown.toFixed(2));
    if (shown >= 0.01) this.set('transform', `translate(${x.toFixed(2)}px,${y.toFixed(2)}px) scale(${scale.toFixed(4)})`);
  }

  hide(): void {
    this.put(0, 0, 1, 0);
  }
}
