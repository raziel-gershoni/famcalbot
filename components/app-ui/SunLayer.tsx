'use client';

// The logo's sun on the home's sky (spec 2026-12-21-sky-revamp-design.md §7): a light disc with 16 rays, long and short,
// fading outward, with a soft glow, where the day is. SkyBand (./SkyBand.tsx) draws it inside the home's band (AppScreen's
// `sun`) once the client knows the sky; the place is skyAt's (src/lib/sky/sky.ts, SunPlace), the look SUN_LOOK's.
//
// - The layer (.ch-sun-sky) is the band down to the horizon (--ch-sky-horizon, the home's: the top insets and the header's
//   height), and clips: the sun sinks under the horizon, and never shows in the sheet's corners under it.
// - The arc (.ch-sun-arc) spans the band between its side insets (TG_SIDE_INSET, and 32 px in), from just under Telegram's
//   buttons (the band's top inset and 16 px) to the horizon. The sun (.ch-sun, the arc's own size) is drawn on its start
//   and bottom corner and moved by a transform: x of its width toward the end side (signed by the root's dir, so it rises
//   on the right in Hebrew), y of its height up (down under the horizon). Sunrise is the start side's horizon, halfway
//   the top of the arc, sunset the end side's horizon.
// - Where the sun is drawn is the home's call (HOME_TOP_CSS): in every layout whose header keeps SUN_ROOM under its last
//   line, and nowhere else. The one-line headers (the short Month upright, a phone held sideways) keep none and have no
//   sun, and neither has the band before the header's height is published; the sky stays. Nothing here reads the
//   header's height to hide the sun.
// - By day (sunrise to sunset) it is the cream sun, lighter than every day sky, under dark text.
// - By night (sunset to sunrise) light text sits on the sky, so the sun never reaches it: the same whole drawing, as
//   bright as the logo (never taken for the moon), at its phase's place (setting: on the end side, sinking from the
//   horizon until nightfall; resting: half under the horizon on the start side), scaled down only as far as the room on
//   its side needs (fitNightSun: the band between the horizon and the lowest text or icon box of the header it meets, less
//   SUN_GEOMETRY.margin), its glow inside that room. With room for less than SUN_GEOMETRY.floor of it there is no sun: a
//   sliver reads as the moon. The home draws the sun only where its header keeps SUN_ROOM of sky under its last line
//   (HOME_TOP_CSS; owner 2026-12-22), so the fit gives the whole sun there; it stays the guard should that room ever be
//   less. The room is read from the layout (readSunFrame: the header marked data-sun-clear, rects relative to the band)
//   on mount, on the header's resize, on a change inside it that keeps its size (a line, a text, a class), after the
//   fonts load and on a change of side; never while the page is hidden, never on a timer of its own. By day nothing is
//   read and the last night's fit is dropped.
// - It moves once a minute, with the sky; the move is a one-second transform transition (at nightfall it glides along the
//   horizon to the start side: the element is kept, hidden, until the start side's room is read), none under
//   prefers-reduced-motion. Nothing loops. The glide is fitted at its ends only: for that second the sun crosses the
//   band at the start side's scale and may pass under the header's text (spec §7 exempts it).
// - Decorative: aria-hidden, and it takes no taps.

import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { SKY_TOP_INSETS, SUN_DISC, SUN_LOOK, type SkyInk, type SkyState } from '@/src/lib/sky/sky';
import { DOM_SKY_CLOCK } from '@/src/lib/sky/use-sky';
import { TG_SIDE_INSET } from './screen';

/** The sun's sizes in px (the logo's drawing, from the mockup) and the arc's. */
export const SUN_GEOMETRY = {
  /** The arc's top under the band's top inset (Telegram's buttons). */
  arcTop: 16,
  /** The arc's ends in from the band's side insets. */
  arcSide: 32,
  /** By night: the room kept between the sun and the header's text or icons over it. */
  margin: 2,
  /**
   * By night: the smallest scale drawn. At half size the disc is 14 px across and the short rays 3.5 px long and 1.2 px
   * wide, still rays; smaller, they blur into a halo and the sun reads as the moon, so there is none.
   */
  floor: 0.5,
  /** The glide's length. */
  glideMs: 1000,
  /**
   * The disc's radius, and the rays: from, the long ones' end, the short ones' end, their width, and where they fade out,
   * which is the drawing's reach (its radius; by night its glow's too).
   */
  disc: 14,
  rayFrom: 20,
  rayLong: 33,
  rayShort: 27,
  rayWidth: 2.4,
  rayFade: 34,
  /** The day glow's diameter (by night the glow is the drawing's own size, inside the room). */
  glow: { day: 300 },
} as const;

/**
 * The drawing's reach at full size: nothing it draws is farther from its centre (the rays fade out at rayFade, the disc
 * is inside it, and by night the glow is the drawing's own size, SUN_CSS).
 */
const REACH = Math.max(SUN_GEOMETRY.rayFade, SUN_GEOMETRY.disc);

/**
 * The sky the whole night sun needs between the header's lowest text or icon and the horizon: its reach over its
 * centre, which rests on the horizon by night (and sinks from it after sunset), and the margin it keeps under the text.
 * The home's header has this much room under its last line in every layout with a sun, and the sun only where it has it
 * (HOME_TOP_CSS; owner 2026-12-22, spec §11 D2), so by night the fit draws the day sun's size there; the fit stays the
 * guard should that room ever be less.
 */
export const SUN_ROOM = REACH + SUN_GEOMETRY.margin;

/** The home's header carries it: by night the sun keeps clear of the text and icons inside it. */
export const SUN_CLEAR = 'data-sun-clear';

/** The attributes inside that header that can show, hide or move a line without its box changing size. */
const SUN_CLEAR_ATTRIBUTES = ['class', 'hidden', 'style'];

/** The 16 rays, one every 22.5°, long and short in turn. */
const RAYS = Array.from({ length: 16 }, (_, k) => {
  const a = (k * Math.PI) / 8;
  const to = k % 2 === 0 ? SUN_GEOMETRY.rayLong : SUN_GEOMETRY.rayShort;
  const r1 = (n: number) => Math.round(n * 10) / 10;
  return { x1: r1(SUN_GEOMETRY.rayFrom * Math.cos(a)), y1: r1(SUN_GEOMETRY.rayFrom * Math.sin(a)), x2: r1(to * Math.cos(a)), y2: r1(to * Math.sin(a)) };
});

/** The glow: the look's colour from its strength at the centre to nothing at the edge, as the mockup's soft bloom. */
function glowOf(ink: SkyInk): string {
  const { glow, glowAlpha } = SUN_LOOK[ink];
  const n = parseInt(glow.slice(1), 16);
  const rgb = `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
  const at = (share: number) => `rgba(${rgb}, ${Number((glowAlpha * share).toFixed(3))})`;
  return `radial-gradient(circle closest-side, ${at(1)} 0%, ${at(0.85)} 18%, ${at(0.45)} 46%, rgba(${rgb}, 0) 100%)`;
}

/** A box in px from the band's top-left corner. */
export type SunBox = { left: number; top: number; right: number; bottom: number };

/**
 * What the night sun is fitted to, in px from the band's top-left corner: the horizon (the header's bottom), the arc's
 * top (nothing is drawn above it), the x of the arc's start and end sides (the right and the left in RTL), and the text
 * and icon boxes of the header and the tab bar.
 */
export type SunFrame = { horizon: number; ceiling: number; start: number; end: number; boxes: readonly SunBox[] };

/** The night sun as drawn: its scale (1, the day sun's size) and the box it draws in (rays, disc and glow). */
export type NightSunFit = { scale: number; box: SunBox };

/**
 * The night sun at `sun` (`x` from the start side to the end side, `y` its centre's height over the horizon in its own
 * reach, SunPlace's) fitted to `frame`: the largest scale up to 1 at which its box, with its centre on the horizon (the
 * highest it is in its phase, so its size holds while it sinks), stays SUN_GEOMETRY.margin under the arc's top and under
 * every text or icon box it meets. A narrower sun meets fewer boxes, so it grows to the widest that fits. Null under
 * the floor, and for a frame that is not a number. Pure: smoke-sun-layer sweeps it.
 */
export function fitNightSun(frame: SunFrame, sun: { x: number; y: number }): NightSunFit | null {
  const { horizon, ceiling, start, end, boxes } = frame;
  if (![horizon, ceiling, start, end, sun.x, sun.y].every(Number.isFinite)) return null;
  const cx = start + sun.x * (end - start);
  const drawn = boxes.filter((b) => b.right > b.left && b.bottom > b.top);
  // How far a box is from the centre sideways: a sun reaching farther than that meets it
  const away = (b: SunBox) => Math.max(0, b.left - cx, cx - b.right);
  // The room over the horizon for a sun reaching `w` px: down to the arc's top or the lowest box it meets, less the margin
  const room = (w: number) => horizon - Math.max(ceiling, ...drawn.filter((b) => away(b) < w).map((b) => b.bottom)) - SUN_GEOMETRY.margin;
  // The reaches at which it starts to meet a box; between two of them the room is the same
  const steps = [0, ...[...new Set(drawn.map(away))].filter((d) => d > 0 && d < REACH).sort((p, q) => p - q), REACH];
  let reach = 0;
  for (let i = 1; i < steps.length; i++) {
    const r = room(steps[i]);
    if (r >= steps[i]) {
      reach = steps[i];
      continue;
    }
    reach = Math.max(steps[i - 1], r);
    break;
  }
  const scale = reach / REACH;
  if (!(scale >= SUN_GEOMETRY.floor)) return null;
  const cy = horizon - sun.y * reach;
  return { scale, box: { left: cx - reach, top: cy - reach, right: cx + reach, bottom: cy + reach } };
}

/** A box in the page's coordinates. */
type PageBox = { left: number; top: number; right: number; bottom: number };
/** What is shown of the page: everything, or what the clipping boxes around a node leave. */
const NO_CLIP: PageBox = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };

/**
 * The text and icon boxes inside `zone`: its text's line boxes and its svg icons, from (ox, oy), each cut to what the boxes
 * around it that clip their overflow leave shown, and none that they hide whole (the weather strip's days that wrapped onto
 * its hidden second line: a line box and an icon's box ignore an ancestor's overflow). Off a browser (no
 * getComputedStyle) nothing is cut.
 */
function inkBoxes(zone: Element, ox: number, oy: number): SunBox[] {
  const boxes: SunBox[] = [];
  // A box cut to nothing comes out empty, and the fit counts only drawn boxes (fitNightSun's `drawn`)
  const add = (r: PageBox, clip: PageBox) =>
    boxes.push({ left: Math.max(r.left, clip.left) - ox, top: Math.max(r.top, clip.top) - oy, right: Math.min(r.right, clip.right) - ox, bottom: Math.min(r.bottom, clip.bottom) - oy });
  const styleOf = typeof window.getComputedStyle === 'function' ? (el: Element) => window.getComputedStyle(el) : null;
  // An element whose overflow is not visible on an axis hides, on that axis, what lies outside its box
  const clipOf = (el: Element, clip: PageBox): PageBox => {
    if (!styleOf) return clip;
    const style = styleOf(el);
    const x = style.overflowX !== 'visible';
    const y = style.overflowY !== 'visible';
    if (!x && !y) return clip;
    const r = el.getBoundingClientRect();
    return {
      left: x ? Math.max(clip.left, r.left) : clip.left,
      right: x ? Math.min(clip.right, r.right) : clip.right,
      top: y ? Math.max(clip.top, r.top) : clip.top,
      bottom: y ? Math.min(clip.bottom, r.bottom) : clip.bottom,
    };
  };
  const range = document.createRange();
  const walk = (node: Node, clip: PageBox) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        if (!/\S/.test(child.textContent ?? '')) continue;
        range.selectNodeContents(child);
        for (const r of Array.from(range.getClientRects())) add(r, clip);
      } else if (child.nodeType === 1) {
        const el = child as Element;
        if (el.localName === 'svg') add(el.getBoundingClientRect(), clip);
        else walk(el, clipOf(el, clip));
      }
    }
  };
  walk(zone, clipOf(zone, NO_CLIP));
  return boxes;
}

/**
 * The frame the night sun is fitted to, read from the layout: the layer's (the band's) top-left corner is the origin,
 * the horizon is the header's bottom (the layer's own end is it rounded up, so the sun sits up to a pixel lower than
 * fitted), the arc's top and sides are the arc box's, its start side the right in RTL (the screen's dir, as SUN_CSS signs
 * the move), and the boxes are the header's text and icons.
 */
export function readSunFrame(layer: Element, arc: Element, zone: Element): SunFrame {
  const o = layer.getBoundingClientRect();
  const a = arc.getBoundingClientRect();
  const rtl = layer.closest('.ch-screen')?.getAttribute('dir') === 'rtl';
  return {
    horizon: zone.getBoundingClientRect().bottom - o.top,
    ceiling: a.top - o.top,
    start: (rtl ? a.right : a.left) - o.left,
    end: (rtl ? a.left : a.right) - o.left,
    boxes: inkBoxes(zone, o.left, o.top),
  };
}

/** The side the night sun's room was read for (0 the start, 1 the end), and what fits there (null: no sun). */
type Fitted = { side: number; fit: NightSunFit | null };

/**
 * By night, the room on the sun's side, read (readSunFrame, fitNightSun) on mount and on a change of side, on the
 * header's resize, on a change inside the header (MutationObserver: one read per commit) and after the fonts load; never
 * while the page is hidden (a read asked for then is made when it shows again), never on a timer. A layout effect, so a
 * new side is fitted before the sun is drawn there. It gives the last side read, which the caller holds (hidden) until
 * the new one is; by day it gives none.
 */
function useNightFit(layerRef: RefObject<HTMLDivElement | null>, arcRef: RefObject<HTMLDivElement | null>, side: number | null): Fitted | null {
  const [fitted, setFitted] = useState<Fitted | null>(null);
  // By day the last night's fit is dropped: the next night starts with none, so a night that begins on a hidden page
  // draws no sun until its room is read (the header may have changed since: a rotation, another language).
  if (side === null && fitted !== null) setFitted(null);
  useLayoutEffect(() => {
    const layer = layerRef.current;
    const arc = arcRef.current;
    // By day nothing is read. Off a browser's layout (a smoke's fake DOM, with no closest or createRange) nothing can be,
    // and no night sun is drawn.
    if (side === null || !layer || !arc || typeof layer.closest !== 'function' || typeof document.createRange !== 'function') return;
    const zone = layer.closest('.ch-screen')?.querySelector(`[${SUN_CLEAR}]`) ?? null;
    if (!zone) {
      console.warn(`[sun] No header marked ${SUN_CLEAR} on the screen; no sun by night`);
      return;
    }
    let live = true;
    let waiting = false;
    const read = () => {
      if (!live) return;
      if (DOM_SKY_CLOCK.isHidden()) {
        waiting = true;
        return;
      }
      waiting = false;
      let fit: NightSunFit | null = null;
      try {
        fit = fitNightSun(readSunFrame(layer, arc, zone), { x: side, y: 0 });
      } catch (err) {
        console.warn('[sun] The room under the header could not be read; no sun by night:', err);
      }
      setFitted((prev) => (prev && prev.side === side && (prev.fit === fit || (prev.fit !== null && fit !== null && Math.abs(prev.fit.scale - fit.scale) < 1e-4)) ? prev : { side, fit }));
    };
    read();
    let observer: ResizeObserver | null = null;
    if (typeof window.ResizeObserver === 'function') {
      try {
        observer = new window.ResizeObserver(read);
        observer.observe(zone);
      } catch (err) {
        console.warn('[sun] ResizeObserver failed; the night sun is fitted on mount, the fonts and a change of side only:', err);
      }
    }
    // What changes inside the header while its box keeps its size (a line arriving into reserved room, a label that
    // changes or wraps, a class that shows or hides a line): the observer gets every record of a commit in one callback,
    // at the microtask checkpoint after it, so a commit is one read however many nodes it touches.
    let mutations: MutationObserver | null = null;
    if (typeof window.MutationObserver === 'function') {
      try {
        mutations = new window.MutationObserver(read);
        mutations.observe(zone, { childList: true, characterData: true, subtree: true, attributeFilter: SUN_CLEAR_ATTRIBUTES });
      } catch (err) {
        console.warn('[sun] MutationObserver failed; the night sun is not fitted again when the header\'s text changes in place:', err);
      }
    }
    document.fonts?.ready.then(read, (err: unknown) => console.warn('[sun] The fonts did not load; the night sun keeps its first fit:', err));
    const offVisibility = DOM_SKY_CLOCK.onVisibilityChange(() => {
      if (waiting && !DOM_SKY_CLOCK.isHidden()) read();
    });
    return () => {
      live = false;
      observer?.disconnect();
      mutations?.disconnect();
      offVisibility();
    };
  }, [layerRef, arcRef, side]);
  return fitted;
}

export const SUN_CSS = `
.ch-sun-sky {
  position: absolute;
  inset-block-start: 0;
  inset-inline: 0;
  block-size: var(--ch-sky-horizon, 100%);
  overflow: hidden;
  pointer-events: none;
}
.ch-sun-sky[data-ink='day'] {
  --ch-sun-glow: ${SUN_GEOMETRY.glow.day}px;
}
.ch-sun-sky[data-ink='night'] {
  --ch-sun-glow: ${2 * REACH}px;
}
.ch-sun-arc {
  position: absolute;
  inset-block: calc(${SKY_TOP_INSETS} + ${SUN_GEOMETRY.arcTop}px) 0;
  inset-inline: calc(${TG_SIDE_INSET} + ${SUN_GEOMETRY.arcSide}px);
}
.ch-sun {
  --ch-sun-sign: 1;
  position: absolute;
  inset: 0;
  transform: translate(calc(var(--ch-sun-x, 0) * var(--ch-sun-sign) * 100%), calc(var(--ch-sun-y, 0) * -100% + var(--ch-sun-drop, 0px)));
  transition: transform ${SUN_GEOMETRY.glideMs}ms ease-in-out;
}
.ch-screen[dir='rtl'] .ch-sun {
  --ch-sun-sign: -1;
}
.ch-sun-glow {
  position: absolute;
  inset-inline-start: calc(var(--ch-sun-glow) / -2);
  inset-block-end: calc(var(--ch-sun-glow) / -2);
  inline-size: var(--ch-sun-glow);
  block-size: var(--ch-sun-glow);
  border-radius: 50%;
  transform: scale(var(--ch-sun-scale, 1));
  transform-origin: center;
}
.ch-sun-body {
  position: absolute;
  inset-inline-start: -${SUN_GEOMETRY.rayFade + 6}px;
  inset-block-end: -${SUN_GEOMETRY.rayFade + 6}px;
  inline-size: ${2 * (SUN_GEOMETRY.rayFade + 6)}px;
  block-size: ${2 * (SUN_GEOMETRY.rayFade + 6)}px;
  overflow: visible;
  transform: scale(var(--ch-sun-scale, 1));
  transform-origin: center;
}
@media (prefers-reduced-motion: reduce) {
  .ch-sun {
    transition: none;
  }
}
`;

/**
 * The home's sun at the sky's place, in the look of its ink. By night it is drawn only once the room on its side is
 * read and holds it (useNightFit), at the scale that fits, its centre `-y` of its drawn reach under the horizon.
 */
export function SunLayer({ sky }: { sky: SkyState }) {
  const rays = `ch-sun-rays-${useId().replace(/[^\w-]/g, '')}`;
  const look = SUN_LOOK[sky.ink];
  const half = SUN_GEOMETRY.rayFade + 6;
  const layerRef = useRef<HTMLDivElement | null>(null);
  const arcRef = useRef<HTMLDivElement | null>(null);
  const night = sky.sun.phase !== 'arc';
  const fitted = useNightFit(layerRef, arcRef, night ? sky.sun.x : null);
  // The fit for this side; until it is read (the commit's own layout effect, or the return of a hidden page), the last
  // side's keeps the element, hidden, so a change of side moves it: the glide along the horizon at nightfall.
  const fit = fitted && fitted.side === sky.sun.x ? fitted.fit : null;
  const held = fitted && fitted.side !== sky.sun.x ? fitted.fit : null;
  const scale = Number((fit ?? held)?.scale.toFixed(4) ?? 1);
  const vars: Record<string, string> = night
    ? { '--ch-sun-x': String(sky.sun.x), '--ch-sun-y': '0', '--ch-sun-drop': `${Number((-sky.sun.y * REACH * scale).toFixed(2))}px`, '--ch-sun-scale': String(scale) }
    : { '--ch-sun-x': String(sky.sun.x), '--ch-sun-y': String(sky.sun.y) };
  if (night && !fit) vars.visibility = 'hidden';
  const place = vars as CSSProperties;
  return (
    <div ref={layerRef} className="ch-sun-sky" aria-hidden="true" data-ink={sky.ink} data-phase={sky.sun.phase}>
      <style>{SUN_CSS}</style>
      <div ref={arcRef} className="ch-sun-arc">
        {night && !fit && !held ? null : (
          <div className="ch-sun" style={place}>
            <span className="ch-sun-glow" style={{ backgroundImage: glowOf(sky.ink) }} />
            <svg className="ch-sun-body" viewBox={`${-half} ${-half} ${2 * half} ${2 * half}`} aria-hidden="true" focusable="false">
              <defs>
                <radialGradient id={rays} gradientUnits="userSpaceOnUse" cx="0" cy="0" r={SUN_GEOMETRY.rayFade}>
                  <stop offset="0.55" stopColor={look.glow} stopOpacity={look.rayAlpha} />
                  <stop offset="1" stopColor={look.glow} stopOpacity={0} />
                </radialGradient>
              </defs>
              <g stroke={`url(#${rays})`} strokeWidth={SUN_GEOMETRY.rayWidth} strokeLinecap="round">
                {RAYS.map((r, k) => (
                  <line key={k} x1={r.x1} y1={r.y1} x2={r.x2} y2={r.y2} />
                ))}
              </g>
              <circle r={SUN_GEOMETRY.disc} fill={SUN_DISC[sky.ink]} />
            </svg>
          </div>
        )}
      </div>
    </div>
  );
}
