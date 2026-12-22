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
// - The arc is a size container: under 150 px of header (the one-line headers: the short Month, a phone held sideways)
//   there is no sun, and the sky stays.
// - By night (sunset to sunrise) light text sits on the sky, so the sun shows only in the strip above the horizon that no
//   text reaches (SUN_GEOMETRY.nightWindow, under the header's bottom padding and the tab bar's room under its labels:
//   a clip, and a mask that fades its top 5 px so the glow has no hard edge), its glow and rays at the night's dimmed
//   strength: the top of its disc and its rays over the horizon. By day it is the
//   cream sun, lighter than every day sky, under dark text.
// - It moves once a minute, with the sky; the move is a one-second transform transition (at nightfall it glides along the
//   horizon to the start side), none under prefers-reduced-motion. Nothing loops.
// - Decorative: aria-hidden, and it takes no taps.

import { useId, type CSSProperties } from 'react';
import { SKY_TOP_INSETS, SUN_LOOK, type SkyInk, type SkyState } from '@/src/lib/sky/sky';
import { TG_SIDE_INSET } from './screen';

/** The sun's sizes in px (the logo's drawing, from the mockup) and the arc's. */
export const SUN_GEOMETRY = {
  /** The arc's top under the band's top inset (Telegram's buttons). */
  arcTop: 16,
  /** The arc's ends in from the band's side insets. */
  arcSide: 32,
  /** The smallest header (--ch-top-h) with a sun. */
  minBand: 150,
  /** By night the sun shows only this far over the horizon (text never reaches it: smoke-sun-layer). */
  nightWindow: 12,
  /** The glide's length. */
  glideMs: 1000,
  /** The disc's radius, and the rays: from, the long ones' end, the short ones' end, their width, where they fade out. */
  disc: 14,
  rayFrom: 20,
  rayLong: 33,
  rayShort: 27,
  rayWidth: 2.4,
  rayFade: 34,
  /** The glow's diameter. */
  glow: { day: 300, night: 240 },
} as const;

/** The disc: the mockup's cream by day, the same bright sun by night. */
export const SUN_DISC: Record<SkyInk, string> = { day: '#FFF8EE', night: '#FFF6EC' };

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

/**
 * By night the strip fades out toward its top, so the dimmed glow has no hard edge (the clip stays the ceiling where a
 * mask is not drawn).
 */
const NIGHT_FADE = `linear-gradient(to top, black 0, black ${SUN_GEOMETRY.nightWindow - 5}px, transparent ${SUN_GEOMETRY.nightWindow}px)`;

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
  --ch-sun-glow: ${SUN_GEOMETRY.glow.night}px;
  clip-path: inset(calc(100% - ${SUN_GEOMETRY.nightWindow}px) 0 0 0);
  -webkit-mask-image: ${NIGHT_FADE};
  mask-image: ${NIGHT_FADE};
}
.ch-sun-arc {
  position: absolute;
  inset-block: calc(${SKY_TOP_INSETS} + ${SUN_GEOMETRY.arcTop}px) 0;
  inset-inline: calc(${TG_SIDE_INSET} + ${SUN_GEOMETRY.arcSide}px);
  container-type: size;
}
.ch-sun {
  --ch-sun-sign: 1;
  position: absolute;
  inset: 0;
  transform: translate(calc(var(--ch-sun-x, 0) * var(--ch-sun-sign) * 100%), calc(var(--ch-sun-y, 0) * -100%));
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
}
.ch-sun-body {
  position: absolute;
  inset-inline-start: -${SUN_GEOMETRY.rayFade + 6}px;
  inset-block-end: -${SUN_GEOMETRY.rayFade + 6}px;
  inline-size: ${2 * (SUN_GEOMETRY.rayFade + 6)}px;
  block-size: ${2 * (SUN_GEOMETRY.rayFade + 6)}px;
  overflow: visible;
}
@container (block-size < ${SUN_GEOMETRY.minBand - SUN_GEOMETRY.arcTop}px) {
  .ch-sun {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ch-sun {
    transition: none;
  }
}
`;

/** The home's sun at the sky's place, in the look of its ink. */
export function SunLayer({ sky }: { sky: SkyState }) {
  const rays = `ch-sun-rays-${useId().replace(/[^\w-]/g, '')}`;
  const look = SUN_LOOK[sky.ink];
  const half = SUN_GEOMETRY.rayFade + 6;
  const place = { '--ch-sun-x': String(sky.sun.x), '--ch-sun-y': String(sky.sun.y) } as CSSProperties;
  return (
    <div className="ch-sun-sky" aria-hidden="true" data-ink={sky.ink} data-phase={sky.sun.phase}>
      <style>{SUN_CSS}</style>
      <div className="ch-sun-arc">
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
      </div>
    </div>
  );
}
