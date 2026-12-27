// In Study now is shown by a hand and not by the sun, which would cover the hours it stands on: a small golden bead inside the ring, all
// that is left of the sun, on a stem whose end touches the ring's edge at this minute. It covers nothing, and is moved by hand as the
// sun is.

import { css, isBright, SUN_COLOURS } from './colours';
import { oneTurn, theta } from './day';
import { ease, TAU } from './maths';
import { HAND_LENGTH } from './metrics';
import type { Scene } from './scene';

/** The bead's radius, its edge on a light face, and the stem's width. */
export const BEAD = 6;
const EDGE = 2;
const STEM = 2.5;

export function hand(s: Scene): void {
  const { frame: g, metrics: m } = s;
  const { ctx } = s.stage;
  const shown = ease(g.q, 0.8, 1) * ease(g.study, 0.45, 0.85); // it comes when the ring is thick, where the sun drew in
  if (!shown) return;
  const isLight = isBright(s.face());
  const [centre, rim] = isLight ? SUN_COLOURS.paleDay : SUN_COLOURS.paleNight;
  const r = BEAD * shown * (1 + g.grip / 32); // a little bigger while it is held
  ctx.save();
  ctx.globalAlpha = shown;
  ctx.translate(g.cx, g.anchor[1]);
  ctx.rotate(theta(oneTurn(s.shownOff())));
  ctx.translate(m.handRadius, 0);
  ctx.lineCap = 'round';
  ctx.lineWidth = STEM;
  ctx.strokeStyle = isLight ? SUN_COLOURS.edge : css(rim);
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.lineTo(r + (HAND_LENGTH - r) * shown, 0);
  ctx.stroke();
  const gold = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
  gold.addColorStop(0, css(centre));
  gold.addColorStop(1, css(rim));
  ctx.fillStyle = gold;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.fill();
  if (isLight) {
    ctx.lineWidth = EDGE;
    ctx.stroke();
  }
  ctx.restore();
}
