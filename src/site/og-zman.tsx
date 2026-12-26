// The share image of the zmanim link (/zman; spec docs/superpowers/specs/2026-12-27-zman-link-design.md), one per language: the screen's
// own circle as it opens (Watch), in the drawing's colours (src/lib/zman-levels/colours.ts): the thin ring over a day's sky and the land
// under it, a dot for each zman and the sun on its way, with the zmanim's name and the short address in the middle, where a chat that
// crops the picture to a square keeps them. It is a day like any other: no city and no times, so it is never wrong. Drawn by satori
// (app/og/[file]/route.tsx), which knows no canvas and no CSS variables, so the ring is an SVG of its own. Pure.

import type { ReactElement } from 'react';
import { APP_HOST } from '@/src/config/brand';
import { wrapAndBidi } from '@/src/lib/bidi-lines';
import { SKY_INK } from '@/src/lib/sky/sky';
import { css, CREAM, INK, lineAt, pageOf, skyStops, SUN_COLOURS } from '@/src/lib/zman-levels/colours';
import type { RingShape } from '@/src/lib/zman-levels/day';
import { ZMAN_LINK_PATH } from './zman-link';

const HOUR = 3600;
/** An autumn day: the sun up for eleven hours and a half. */
const DAY: RingShape = { rise: -5.75 * HOUR, set: 5.75 * HOUR, dawn: -7.05 * HOUR, dusk: 6.35 * HOUR, netz: -5.75 * HOUR, shkia: 5.75 * HOUR, hour: 0.958 * HOUR, mga: null };
/** The zmanim in hours from midday, those that passed by now filled. */
const ZMANIM = [-7.05, -6.85, -5.75, -3.5, -2.87, -1.92, 0, 0.48, 3.35, 4.55, 5.75, 6.05, 12];
const NOW = 1.9;
/** The next one, in a bigger ring as on the screen. */
const NEXT = 3.35;

const RADIUS = 236;
const LINE = 13;
/** The picture's half width: the ring, and the sun's rays over it. */
const HALF = RADIUS + 44;

/** A place on the ring at a time of day: midday on top, clockwise in every language but Hebrew, as on the screen. */
function at(hours: number, mirrored: boolean, r = RADIUS): [number, number] {
  const a = (hours / 24) * 2 * Math.PI * (mirrored ? -1 : 1);
  return [r * Math.sin(a), -r * Math.cos(a)];
}

export function zmanRingSvg(mirrored: boolean): string {
  const n = 288;
  let ring = '';
  for (let i = 0; i < n; i++) {
    const [from, to] = [i, i + 1.35].map((k) => (k / n) * 24 - 12); // each a little over the next, or a hair of the ground shows between them
    const [[x0, y0], [x1, y1]] = [at(from, mirrored), at(to, mirrored)];
    ring += `<path d="M${x0.toFixed(2)} ${y0.toFixed(2)}A${RADIUS} ${RADIUS} 0 0 ${mirrored ? 0 : 1} ${x1.toFixed(2)} ${y1.toFixed(2)}" stroke="${css(lineAt((from + 12 / n) * HOUR, DAY, 0))}"/>`;
  }
  const dots = ZMANIM.map((h) => {
    const [x, y] = at(h, mirrored);
    const isPast = h < NOW;
    const r = h === NEXT ? 12 : 8;
    return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${r}" fill="${isPast ? '#6C5C78' : css(CREAM)}" stroke="${isPast ? css(CREAM) : css(INK)}" stroke-width="${h === NEXT ? 5 : 3.5}"/>`;
  }).join('');
  const [sx, sy] = at(NOW, mirrored);
  let rays = '';
  for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI) / 8;
    const ray = (d: number): string => `${(d * Math.cos(a)).toFixed(2)} ${(d * Math.sin(a)).toFixed(2)}`;
    rays += `<path d="M${ray(20)}L${ray(i % 2 ? 27 : 33)}"/>`;
  }
  const sun = `<g transform="translate(${sx.toFixed(2)} ${sy.toFixed(2)}) scale(1.3)"><g stroke="${SUN_COLOURS.rays[1]}" stroke-width="2.8" stroke-linecap="round">${rays}</g><circle r="14" fill="url(#disc)"/><circle r="12.9" fill="none" stroke="${SUN_COLOURS.edge}" stroke-width="2.2"/></g>`;
  const disc = `<linearGradient id="disc" x1="0" y1="0" x2="0" y2="1">${SUN_COLOURS.disc.map((c, i) => `<stop offset="${i / 2}" stop-color="${c}"/>`).join('')}</linearGradient>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${2 * HALF}" height="${2 * HALF}" viewBox="${-HALF} ${-HALF} ${2 * HALF} ${2 * HALF}"><defs>${disc}</defs><circle r="${RADIUS}" fill="${css(CREAM)}"/><g fill="none" stroke-width="${LINE}">${ring}</g>${dots}${sun}</svg>`;
}

/** The picture. `title` is the zmanim's name in the language ("Zmanim"). */
export function zmanImage({ locale, title, width, height }: { locale: string; title: string; width: number; height: number }): ReactElement {
  const rtl = locale === 'he';
  // Midday at noon of any day: the sky is asked by the day's own times
  const { stops } = skyStops(NOW * HOUR, 12 * HOUR, DAY, true, 'UTC');
  const cy = height / 2 + 6;
  const horizon = Math.round(cy + at(DAY.set / HOUR, false)[1]);
  const ring = `data:image/svg+xml;base64,${Buffer.from(zmanRingSvg(rtl)).toString('base64')}`;
  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', position: 'relative', background: css(pageOf(false)), color: SKY_INK.day.text, fontFamily: 'Rubik', fontWeight: 700 }}>
      <div style={{ display: 'flex', position: 'absolute', left: 0, top: 0, width, height: horizon, backgroundImage: `linear-gradient(180deg, ${stops.map((c) => css(c)).join(', ')})` }} />
      {/* eslint-disable-next-line @next/next/no-img-element -- satori draws a plain img */}
      <img src={ring} width={2 * HALF} height={2 * HALF} alt="" style={{ position: 'absolute', left: width / 2 - HALF, top: cy - HALF }} />
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', position: 'absolute', left: 0, top: cy - 150, width, height: 300 }}>
        <div style={{ display: 'flex', fontSize: 84, lineHeight: 1.1, letterSpacing: rtl ? 0 : -1 }}>{wrapAndBidi(title, locale, 40)}</div>
        <div style={{ display: 'flex', fontSize: 34, lineHeight: 1.3, color: SKY_INK.day.text2 }}>{`${APP_HOST}${ZMAN_LINK_PATH}`}</div>
      </div>
    </div>
  );
}
