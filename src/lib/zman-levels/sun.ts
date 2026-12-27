// The logo's sun: at now, on the line, in the list and in Watch, day and night (in Study it would cover the hours: there it makes way
// for a hand inside the ring, hand.ts). A disc and 16 rays, long and short in turn, as the app's home
// header draws it (components/app-ui/SunLayer.tsx), with nothing behind it, and laid over a line that goes on under it. Its colour
// alone tells it from whatever that is, so it has two coats: where any of the ground is light a pale gold disc with a crisp warm edge,
// the colour of its rays (the same sun all day long, on the dark page too); after sunset, where all of the ground is dark, the logo's
// own light sun, plain cream. `--pale` goes from the first to the second.

import { SUN_COLOURS, css, isBright, mixRgb } from './colours';
import { FLAT } from './curve';
import { DAY, oneTurn, theta } from './day';
import { clamp, ease, mix } from './maths';
import type { Counted, Scene } from './scene';

/** As wide as this it takes the focus's ring in Study. */
const HAND_AREA = 34;

/** Between the last zman and the next, a little earlier or later in the middle of them: never over a dot. */
export function sunU(s: Scene, t: number): number {
  const u = s.timeline.uOf(t);
  const i = Math.floor(u);
  return i + mix(0.47, 0.53, u - i);
}

/** Its angle, how far from the curve it rides, and how clearly it is seen. */
export function sunPlace(s: Scene): { a: number; out: number; shown: number } {
  const { frame: g, metrics: m } = s;
  const th = theta(oneTurn(s.shownOff()));
  const u = s.sunU ?? 0;
  const out = g.q * mix(-3.5, m.handRadius - m.radius, ease(g.study)); // on the line's own middle; in Study where the hand is
  let a = s.flat(u);
  if (g.q < 1) { // a hair higher than half way, because the next zman's ring is bigger than the last one's dot, and never close to either
    const f = u - Math.floor(u) - 0.5;
    a -= (1.25 + 28 * f * ease(0.5 - Math.abs(f), 0, 0.4)) * Math.max(g.bend, FLAT);
  }
  if (g.q === 0) {
    const y = s.point(a)[1];
    return { a, out, shown: s.today < 0 || (Math.abs(a) > 1.5 && g.bend > FLAT) ? 0 : ease(y, g.listY - 24, g.listY + 4) * s.lowFade(y - 10) };
  }
  const far = Math.abs(a) > 2;
  if (far) a = clamp(a, -2, 2);
  return { a: mix(a, th, g.q), out, shown: far ? ease(g.q, 0.35, 0.8) : 1 };
}

/** How wide it is drawn, its longest rays included. On its way to the hand's place it draws in. */
export const sunSize = (s: Scene): number => mix(mix(32, 30, s.frame.e), mix(s.metrics.sun, HAND_AREA, ease(s.frame.study)), s.frame.q) + s.frame.grip;

/** Is it now inside the stretch that a chosen zman is counted by? */
function onStretch(s: Scene, counted: Counted): boolean {
  const o = oneTurn(s.shownOff());
  return counted.parts.some(({ from, to }) => [o, o + DAY].some((v) => v >= Math.min(from, to) && v <= Math.max(from, to)));
}

/** Is any of the ground round it light? In the list that is the page, on the way the page and the face inside the line, in the circle the face, what is outside the ring, and a lit stretch under it. */
export function sunOnLight(s: Scene, y: number): boolean {
  const { frame: g } = s;
  const grounds = g.e < 0.05 ? [g.page] : g.q < 0.3 ? [g.page, s.face()] : [s.face(), s.groundAt(y)];
  return grounds.some(isBright) || (!!g.counted && g.counted.unit !== 'mga' && s.chosenTo > 0 && g.told > 0.5 && onStretch(s, g.counted));
}

/** The light coat's colours: a little gold before sunset, plain cream half an hour after it. */
export function dressSun(s: Scene, el: HTMLElement, was: number): number {
  const ring = (s.frame.q > 0.5 ? s.view : (s.todayDay ?? s.dayAt(s.today))).ring;
  const night = ease(Math.abs(oneTurn(s.shownOff())) - ring.set, 0, 1800);
  const key = Math.round(night * 20);
  if (key === was) return key;
  SUN_COLOURS.paleDay.forEach((c, i) => el.style.setProperty(`--zl-c${i}`, css(mixRgb(c, SUN_COLOURS.paleNight[i], night))));
  el.style.setProperty('--zl-edge', (1 - night).toFixed(2));
  return key;
}

/** The drawing's sizes, in its own units: the disc and its edge, where the rays start and end, their width, and the drawing's half width. */
const SUN = { disc: 14, edge: 2.2, from: 20, long: 33, short: 27, ray: 2.8, half: 34 };
export const SUN_BOX = 60;

/** The sun as markup. `id` tells its gradients from another's on the same page. */
export function sunSvg(id: string): string {
  let rays = '';
  for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI) / 8;
    const at = (d: number): string => `${(d * Math.cos(a)).toFixed(2)} ${(d * Math.sin(a)).toFixed(2)}`;
    rays += `<path d="M${at(SUN.from)}L${at(i % 2 ? SUN.short : SUN.long)}"/>`;
  }
  const fill = (name: string, stops: readonly string[]): string =>
    `<linearGradient id="${id}-${name}" gradientUnits="userSpaceOnUse" x1="0" y1="-15" x2="0" y2="17">${stops.map((c, i) => `<stop offset="${i / (stops.length - 1)}" style="stop-color:${c}"/>`).join('')}</linearGradient>`;
  const coat = (kind: string, shown: string, edge: string): string =>
    `<g style="opacity:${shown}"><g stroke="url(#${id}-${kind}r)" stroke-width="${SUN.ray}" stroke-linecap="round">${rays}</g><circle r="${SUN.disc}" fill="url(#${id}-${kind}d)"/><circle r="${SUN.disc - SUN.edge / 2}" fill="none" stroke="${SUN_COLOURS.edge}" stroke-width="${SUN.edge}" style="opacity:${edge}"/></g>`;
  const [c0, c1] = SUN_COLOURS.paleNight.map((c, i) => `var(--zl-c${i},${css(c)})`);
  const box = `${-SUN.half} ${-SUN.half} ${2 * SUN.half} ${2 * SUN.half}`;
  return `<svg viewBox="${box}" aria-hidden="true"><defs>${fill('wd', SUN_COLOURS.disc)}${fill('wr', SUN_COLOURS.rays)}${fill('pd', [c0, c1])}${fill('pr', [c1, c1])}</defs>${coat('w', 'calc(2 - 2 * var(--zl-pale, 0))', '1')}${coat('p', 'var(--zl-pale, 0)', 'var(--zl-edge, 0)')}</svg>`;
}
