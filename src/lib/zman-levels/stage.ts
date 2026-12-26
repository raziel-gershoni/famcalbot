// The drawing's elements, made once and put into the host: the canvas, the title, the rows, the middle, the sun, the words under the
// circle, the switch, the date's button, the two arrows and "back to now". Their looks are css.ts; where they are is said by the frame.

import { Part } from './part';
import { sunSvg } from './sun';
import type { DrawingWords } from './words';

export interface Stage {
  doc: Document;
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  dpr: number;
  head: HTMLElement;
  title: HTMLElement;
  place: HTMLElement;
  /** The place as a button, where the screen lets it be changed: its words with a small arrow, in the same line. */
  pickPlace: HTMLButtonElement | null;
  /** An empty box at the far end of the title's line, at every level: the screen's own Close goes here. */
  headEnd: HTMLElement;
  /** An empty box between the place and the date, in the list only: the screen's own note goes here. */
  headNote: HTMLElement;
  rows: HTMLUListElement;
  middle: Part;
  middleIn: HTMLElement;
  /** The middle's words for a screen reader, hidden from the eye. */
  status: HTMLElement;
  sun: HTMLElement;
  foot: HTMLElement;
  sentence: HTMLElement;
  hint: HTMLElement;
  mode: HTMLElement;
  modeThumb: HTMLElement;
  modes: Record<'watch' | 'study', HTMLButtonElement>;
  date: HTMLButtonElement;
  arrows: HTMLElement;
  /** The outer arrow goes back, the inner one opens. */
  less: HTMLButtonElement;
  more: HTMLButtonElement;
  back: HTMLButtonElement;
  /** An edge of the list: more days are on their way, or did not load. */
  edges: Record<'before' | 'after', { root: HTMLElement; wait: HTMLElement; text: HTMLElement; retry: HTMLButtonElement }>;
  /** Boxes as tall as what the page keeps clear at the top and the bottom. */
  insets: { top: HTMLElement; bottom: HTMLElement };
}

const SVG = 'http://www.w3.org/2000/svg';
/** Lucide's ChevronLeft, ChevronRight and ChevronDown. */
const CHEVRON = { left: 'm15 18-6-6 6-6', right: 'm9 18 6-6-6-6', down: 'm6 9 6 6 6-6' } as const;
/** Its LoaderCircle. */
const LOADER = 'M21 12a9 9 0 1 1-6.219-8.56';

let made = 0;

export function makeStage(host: HTMLElement, words: DrawingWords, rtl: boolean, picksPlace = false): Stage {
  const doc = host.ownerDocument;
  const add = <K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, cls: string, text = ''): HTMLElementTagNameMap[K] => {
    const el = doc.createElement(tag);
    el.className = cls;
    if (text) el.textContent = text;
    if (el instanceof (doc.defaultView as Window & typeof globalThis).HTMLButtonElement) el.type = 'button';
    parent.append(el);
    return el;
  };
  const icon = (d: string): SVGElement => {
    const svg = doc.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = doc.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.append(path);
    return svg;
  };
  const root = add(host, 'div', 'zl');
  root.dir = rtl ? 'rtl' : 'ltr';
  const insets = { top: add(root, 'div', 'zl-inset-top'), bottom: add(root, 'div', 'zl-inset-bottom') };
  const canvas = add(root, 'canvas', 'zl-layer');
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    root.remove();
    throw new Error('zman-levels: this browser gives no 2d canvas');
  }

  const head = add(root, 'div', 'zl-head');
  const titles = add(head, 'div', 'zl-titles');
  const title = add(titles, 'h2', 'zl-title', words.title(true));
  const place = add(titles, 'p', picksPlace ? 'zl-place zl-picks' : 'zl-place', picksPlace ? '' : words.place);
  const pickPlace = picksPlace ? add(place, 'button', 'zl-place-pick') : null;
  if (pickPlace) {
    const end = words.placeEnd ?? '';
    add(pickPlace, 'span', '', words.place.slice(0, words.place.length - end.length));
    if (end) add(pickPlace, 'span', '', end);
    pickPlace.append(icon(CHEVRON.down));
    pickPlace.setAttribute('aria-label', words.changePlace ? `${words.changePlace}: ${words.place}` : words.place);
  }
  const headEnd = add(head, 'div', 'zl-head-end');
  const headNote = add(head, 'div', 'zl-head-note');

  const rows = add(root, 'ul', 'zl-rows');
  rows.setAttribute('role', 'list');
  rows.setAttribute('aria-label', words.title(false));
  rows.tabIndex = 0;

  const middle = add(root, 'div', 'zl-middle');
  const middleIn = add(middle, 'div', 'zl-middle-in');
  // what stands there changes each minute: a screen reader is told only when it is of another zman (middle.ts)
  const status = add(root, 'div', 'zl-status');
  status.setAttribute('role', 'status');

  // two suns on one page: each has its own gradients
  const id = `zl${++made}`;
  const sun = add(root, 'div', 'zl-sun');
  sun.setAttribute('role', 'slider');
  sun.setAttribute('aria-label', words.sun);
  sun.setAttribute('aria-valuemin', '0');
  sun.setAttribute('aria-valuemax', '1439');
  sun.innerHTML = sunSvg(id);

  const foot = add(root, 'div', 'zl-foot');
  const sentence = add(foot, 'p', 'zl-sentence');
  const hint = add(foot, 'p', 'zl-hint');

  const mode = add(root, 'div', 'zl-mode');
  mode.setAttribute('role', 'radiogroup');
  mode.setAttribute('aria-label', words.views.label);
  const modeThumb = add(mode, 'i', 'zl-thumb');
  const modeButton = (view: 'watch' | 'study'): HTMLButtonElement => {
    const b = add(mode, 'button', 'zl-view', words.views[view]);
    b.setAttribute('role', 'radio');
    b.dataset.view = view;
    return b;
  };
  const modes = { watch: modeButton('watch'), study: modeButton('study') };

  const edge = (): Stage['edges']['before'] => {
    const box = add(root, 'div', 'zl-edge');
    const wait = add(box, 'i', '');
    wait.append(icon(LOADER));
    const text = add(box, 'span', '');
    text.setAttribute('role', 'status');
    const retry = add(box, 'button', 'zl-retry', words.retry);
    box.hidden = true;
    return { root: box, wait, text, retry };
  };
  const edges = { before: edge(), after: edge() };

  const date = add(root, 'button', 'zl-date');

  const arrows = add(root, 'div', 'zl-arrows');
  const arrow = (d: string): HTMLButtonElement => {
    const b = add(arrows, 'button', 'zl-arrow');
    b.append(icon(d));
    return b;
  };
  // each points the way the screen moves: the line opens away from its own side
  const less = arrow(rtl ? CHEVRON.right : CHEVRON.left);
  const more = arrow(rtl ? CHEVRON.left : CHEVRON.right);

  const back = add(root, 'button', 'zl-back');
  const backSun = add(back, 'i', '');
  backSun.innerHTML = sunSvg(`${id}b`);
  add(back, 'span', '', words.backToNow);
  back.hidden = true;

  return { doc, root, canvas, ctx, dpr: 1, head, title, place, pickPlace, headEnd, headNote, rows, middle: new Part(middle), middleIn, status, sun, foot, sentence, hint, mode, modeThumb, modes, date, arrows, less, more, back, edges, insets };
}
