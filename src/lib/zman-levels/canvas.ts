// The drawing itself: the sheet, the sky and the land, the face inside the line, the line that bends, the thick ring with its 12 hours, the
// dots, the rays and the lit hours. Everything is worked out left to right; Hebrew is the canvas's own transform turned over, and only
// the numbers on the ring are turned back.

import { accentOnRing, css, CREAM, INK, isBright, LIT, lineAt, luminance, mixRgb, NIGHT_RIM, ringAt, RING_GOLD, SHEET_SHADE, type Rgb } from './colours';
import { FLAT } from './curve';
import { HALF, theta } from './day';
import { hand } from './hand';
import { clamp, ease, mix, TAU, type Point } from './maths';
import type { Counted, RowFrame, Scene } from './scene';

const SHEET_RADIUS = 28;

export function draw(s: Scene): void {
  const { frame: g, metrics: m } = s;
  const { ctx } = s.stage;
  const { q, e, radius, cx, page, anchor } = g;
  const { width: ww, height: hh } = m;
  const cy = anchor[1];
  const { dpr } = s.stage;
  const day = s.sky?.day ?? true;
  const skyNow = s.sky?.stops ?? g.stops;
  const dayF = s.flip(s.flips, 'day', day, 0.26);
  const corner = SHEET_RADIUS * (1 - ease(q, 0.6, 1));
  const sheet = (): void => {
    ctx.beginPath();
    ctx.moveTo(0, hh + 60);
    ctx.lineTo(0, g.top + corner);
    ctx.arcTo(0, g.top, corner, g.top, corner);
    ctx.lineTo(ww - corner, g.top);
    ctx.arcTo(ww, g.top, ww, g.top + corner, corner);
    ctx.lineTo(ww, hh + 60);
    ctx.closePath();
  };
  ctx.setTransform(s.mirrored ? -dpr : dpr, 0, 0, dpr, s.mirrored ? ww * dpr : 0, 0);
  ctx.clearRect(0, 0, ww, hh);
  ctx.save();
  sheet();
  if (s.shade) {
    ctx.shadowColor = SHEET_SHADE;
    ctx.shadowBlur = 24 * dpr * (1 - q);
    ctx.shadowOffsetY = -6 * dpr;
  }
  ctx.fillStyle = css(page);
  ctx.fill();
  ctx.restore();
  ctx.save();
  sheet();
  ctx.clip();

  // the sky of the hour, down to the horizon, and the land under it
  if (g.sky > 0) {
    ctx.fillStyle = css(g.ground);
    ctx.fillRect(0, 0, ww, hh);
    if (g.horizon > 0) {
      const sky = ctx.createLinearGradient(0, 0, 0, g.horizon);
      g.stops.forEach((c, i) => sky.addColorStop(i / 2, css(c)));
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, ww, g.horizon);
    }
  }

  // the face inside the line is that sky
  const inner = radius + g.inner;
  g.cream = dayF * ease(q, 0.3, 0.85);
  if (e > 0.01) {
    const reach = mix(hh * 0.36, m.radius, ease(q, 0, 0.8));
    const face = ctx.createLinearGradient(0, cy - reach, 0, cy + reach);
    skyNow.forEach((c, i) => face.addColorStop(i / 2, css(mixRgb(c, CREAM, g.cream))));
    const round = radius < 9000;
    ctx.save();
    ctx.globalAlpha = ease(e, 0, 0.75);
    ctx.beginPath();
    if (round) ctx.arc(cx, cy, inner + 0.5, 0, TAU);
    else ctx.rect(0, 0, anchor[0] - 4, hh);
    ctx.fillStyle = face;
    ctx.fill();
    if (round && g.cream < 1) { // depth: the face turns away at its rim
      const depth = ctx.createRadialGradient(cx, cy, Math.max(0, inner - mix(90, 34, q)), cx, cy, inner);
      const c = day ? CREAM : NIGHT_RIM;
      const a = mix(0.5, 0.3, q) * (1 - g.cream);
      depth.addColorStop(0, css(c, 0));
      depth.addColorStop(0.7, css(c, a * 0.24));
      depth.addColorStop(1, css(c, a));
      ctx.fillStyle = depth;
      ctx.fill();
    }
    ctx.restore();
  }

  const veil = 1 - ease(q, 0, 0.25); // under the sheet's own header the bent line dips out of sight
  if (veil > 0 && e > 0.01) {
    const y = Math.round(g.listY) - 11;
    ctx.fillStyle = css(page, veil);
    ctx.fillRect(0, g.top, ww, y - g.top);
    fadeRect(ctx, 0, y, ww, 30, page, veil, 0);
  }
  ribbon(s);
  if (q < 0.1) notches(s);
  if (e < 0.5) { // the line begins in one soft stroke
    const a = 1 - ease(e, 0, 0.4);
    fadeRect(ctx, 0, g.listY - 12, 60, 20, page, a, 0);
    ctx.fillStyle = css(page, a);
    ctx.fillRect(0, g.listY - 32, 60, 20);
  }
  if (q > 0.4 && g.told) cuts(s);
  if (q === 1) todaysEdges(s);
  if (q > 0) rays(s);
  if (g.counted && g.told) countedHours(s, g.counted);
  dots(s);
  hand(s);
  if (q < 0.2) {
    const lift = 50 * g.away;
    const y = hh - 64 - lift;
    const a = Math.max(1 - ease(e, 0, 0.7), g.away) * (1 - ease(q, 0, 0.2));
    const foot = ctx.createLinearGradient(0, y, 0, hh - 14 - lift);
    foot.addColorStop(0, css(page, 0));
    foot.addColorStop(1, css(page, a));
    ctx.fillStyle = foot;
    ctx.fillRect(0, y, ww, 64 + lift);
  }
  ctx.restore();
}

/** A strip that goes from one strength of a colour to another, downwards. */
function fadeRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, c: Rgb, from: number, to: number): void {
  const f = ctx.createLinearGradient(0, y, 0, y + h);
  f.addColorStop(0, css(c, from));
  f.addColorStop(1, css(c, to));
  ctx.fillStyle = f;
  ctx.fillRect(x, y, w, h);
}

function stroke(ctx: CanvasRenderingContext2D, from: Point, to: Point): void {
  ctx.beginPath();
  ctx.moveTo(from[0], from[1]);
  ctx.lineTo(to[0], to[1]);
  ctx.stroke();
}

/** The line itself, coloured as the sky is at each moment. */
function ribbon(s: Scene): void {
  const { frame: g, view: v, timeline: tl } = s;
  const { ctx } = s.stage;
  const { q, outer, inner, counted, dim } = g;
  const dark = s.dark ? 1 : 1 - ease(luminance(g.ground), 0.02, 0.3); // light theme after sunset: the ground under the circle is dark too
  const quad = (a: number, b: number): void => {
    const [p, r, t, u] = [s.point(a, inner), s.point(b, inner), s.point(b, outer), s.point(a, outer)];
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    ctx.lineTo(r[0], r[1]);
    ctx.lineTo(t[0], t[1]);
    ctx.lineTo(u[0], u[1]);
    ctx.closePath();
    ctx.fill();
  };
  if (q < 1) { // the list's own steps: the days in sight; those that are not this circle's day let go as it closes
    const from = Math.max(0, Math.floor(g.u0 * 6));
    const to = Math.min((tl.size - 1) * 6, Math.ceil(g.u1 * 6));
    const gone = 1 - q * 16;
    let prev: number | null = null;
    for (let n = from; n <= to; n++) {
      const u = n / 6;
      const off = tl.timeAt(u) - v.mid;
      const own = Math.abs(off) <= HALF;
      const a = s.angle(u, theta(off));
      if (prev !== null && (!q || !own)) {
        const y = s.point(a)[1];
        const f = q ? Math.max(0, gone) : mix(y > g.listY - 14 ? 1 : 0, ease(y, g.listY - 10, g.listY + 16), ease(g.e, 0.1, 0.45));
        if (f > 0) {
          ctx.globalAlpha = f;
          ctx.fillStyle = css(s.lineColour(n));
          quad(prev, a + (q ? 0 : (a - prev) * 0.06));
        }
      }
      prev = a;
    }
    ctx.globalAlpha = 1;
    if (!q) return;
  }

  const { ring } = v;
  const alpha = 1 - (counted?.unit === 'mga' ? 0.4 : 0.62) * dim;
  if (q === 1 && typeof ctx.createConicGradient === 'function') { // the whole ring in one stroke: the line's own colours, or the thick ring's
    const f = g.thick;
    const n = f < 1 ? 40 : 8;
    const tint = (o: number): Rgb => (f === 1 ? ringAt(o, ring) : mixRgb(lineAt(o, ring, dark), ringAt(o, ring), f));
    const turn = ctx.createConicGradient(Math.PI / 2, g.cx, g.anchor[1]);
    const stop = (o: number, colourAt = o): void => turn.addColorStop(clamp((o + HALF) / (2 * HALF), 0, 1), css(tint(colourAt)));
    for (let k = 0; k <= n; k++) {
      const o = mix(-HALF, ring.rise, k / n);
      stop(o, Math.min(o, ring.rise - 1));
    }
    for (let k = 0; k <= 12; k++) stop(mix(ring.rise, ring.set, k / 12));
    for (let k = 0; k <= n; k++) {
      const o = mix(ring.set, HALF, k / n);
      stop(o, Math.max(o, ring.set + 1));
    }
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = turn;
    ctx.lineWidth = outer - inner;
    ctx.beginPath();
    ctx.arc(g.cx, g.anchor[1], g.radius + (inner + outer) / 2, 0, TAU);
    ctx.stroke();
  } else {
    const marks = [-HALF, ring.dawn, ring.rise, ring.set, ring.dusk, HALF];
    const turn = ease(q, 0.1, 0.75) * g.thick;
    for (let o = -HALF; o < HALF; o += 720) marks.push(o);
    if (q < 1) {
      for (let i = tl.start[v.n]; i < tl.endOf(v.n) - 1; i++) for (let j = 0; j < 4; j++) {
        const o = tl.timeAt(i + j / 4) - v.mid;
        if (Math.abs(o) < HALF) marks.push(o);
      }
    }
    marks.sort((a, b) => a - b);
    ctx.globalAlpha = alpha;
    for (let i = 1, a = s.angleOf(marks[0]); i < marks.length; i++) {
      if (marks[i] - marks[i - 1] < 1) continue;
      const b = s.angleOf(marks[i]);
      const o = (marks[i] + marks[i - 1]) / 2;
      ctx.fillStyle = css(mixRgb(lineAt(o, ring, dark), ringAt(o, ring), turn));
      quad(a, b + (dim ? 0 : Math.min(0.006, (b - a) * 0.3)));
      a = b;
    }
  }
  const edge = ease(q, 0.6, 1) * g.thick; // a thin outline, so the thick ring stands clear of the sky
  if (edge > 0) {
    const parts: Array<[from: number, to: number, y: number]> = [[ring.rise, ring.set, g.horizon - 20], [ring.set, ring.rise + 2 * HALF, s.metrics.height]];
    for (const [from, to, y] of parts) {
      const bright = isBright(s.groundAt(y));
      ctx.globalAlpha = edge * (1 - 0.4 * dim);
      ctx.strokeStyle = css(bright ? INK : CREAM, bright ? 0.55 : 0.2);
      ctx.lineWidth = 1.5;
      for (const r of [g.radius + outer, g.radius + inner]) {
        ctx.beginPath();
        ctx.arc(g.cx, g.anchor[1], r, theta(from), theta(to));
        ctx.stroke();
      }
    }
  }
  ctx.globalAlpha = 1;
}

/** A small cut in the line where each day starts. */
function notches(s: Scene): void {
  const { frame: g, timeline: tl, view } = s;
  const { ctx } = s.stage;
  for (const i of g.ids) {
    if (tl.row(i)) continue;
    const a = s.angle(i, theta(tl.time[i] - view.mid));
    if (g.bend > FLAT && Math.abs(a) > 1.45) continue;
    ctx.globalAlpha = clamp(1 - g.q * 16, 0, 1);
    ctx.strokeStyle = css(g.page);
    ctx.lineWidth = 3.5;
    stroke(ctx, s.point(a, g.inner - 1), s.point(a, g.outer + 1));
  }
  ctx.globalAlpha = 1;
}

/** A number on the ring: its place may be mirrored, the number never is. */
function write(s: Scene, text: string, x: number, y: number): void {
  const { ctx } = s.stage;
  ctx.save();
  ctx.translate(x, y);
  if (s.mirrored) ctx.scale(-1, 1);
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

/** The day is cut in 12: a cut and a number for each hour, one after the other as the ring closes. The numbers are quiet; a counted zman has its own. */
function cuts(s: Scene): void {
  const { frame: g, view } = s;
  const { ctx } = s.stage;
  const { q, dim } = g;
  const { rise, set } = view.ring;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `500 11px ${s.font}`;
  for (let i = 0; i <= 12; i++) {
    const shown = ease(q, 0.46 + i * 0.03, 0.56 + i * 0.03) * ease(g.study, 0.42 + i * 0.025, 0.7 + i * 0.025);
    if (!shown) continue;
    const a = s.angleOf(mix(rise, set, i / 12));
    const end = i % 12 === 0;
    ctx.strokeStyle = css(INK, end ? 0.9 : 0.7 - 0.3 * dim);
    ctx.lineWidth = end ? 2.5 : 1.5;
    stroke(ctx, s.point(a, g.inner), s.point(a, mix(g.inner, g.outer, shown)));
    if (i === 12) continue;
    const alpha = shown * (1 - dim);
    if (alpha <= 0.02) continue;
    const at = s.point(s.angleOf(mix(rise, set, (i + 0.5) / 12)), g.inner + g.band * 0.37);
    ctx.fillStyle = css(INK, 0.8 * alpha);
    write(s, String(i + 1), at[0], at[1] + 0.5);
  }
}

/** While the days pass: where the sun rises and sets today, so the growing day has something to be measured by. */
function todaysEdges(s: Scene): void {
  const { frame: g, todayDay } = s;
  const { ctx } = s.stage;
  const moving = s.view.w > 0 || s.drag?.mode === 'days' || s.dayGoal !== null;
  const f = s.flip(s.flips, 'trace', moving, 0.35);
  if (!f || !todayDay?.sunny) return;
  ctx.lineWidth = 2;
  ctx.setLineDash([4, 3]);
  for (const o of [todayDay.ring.rise, todayDay.ring.set]) {
    const a = theta(o);
    ctx.strokeStyle = css(isBright(s.groundAt(s.point(a)[1])) ? INK : CREAM, 0.75 * f);
    stroke(ctx, s.point(a, g.inner), s.point(a, 14));
  }
  ctx.setLineDash([]);
}

/** From each zman's mark a thin even line: out of the ring first, then straight to its label. */
function rays(s: Scene): void {
  const { frame: g } = s;
  const { ctx } = s.stage;
  const grow = ease(g.q, 0.1, 0.36);
  ctx.lineJoin = 'round';
  for (const r of g.rows) {
    const { seat } = r;
    if (!seat || r.label?.a.end === null) continue;
    const from = s.point(r.a, 0);
    const knee = s.point(r.a, 8 * g.q);
    const to: Point = [mix(knee[0], seat.end[0], grow), mix(knee[1], seat.end[1], grow)];
    if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 3) continue;
    const strong = g.counted ? r.row.key === g.counted.key : r.next;
    const base = r.past ? 0.55 : 0.8;
    ctx.globalAlpha = r.seen * seat.shy * grow * r.ray * (g.counted ? mix(base, strong ? 1 : 0.4, strong ? s.chosenShown : g.dim) : strong ? 1 : base);
    ctx.strokeStyle = css(r.ink);
    ctx.lineWidth = strong ? 2.5 : 1.25;
    ctx.beginPath();
    ctx.moveTo(...from);
    ctx.lineTo(...knee);
    ctx.lineTo(...to);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/**
 * A dot for each zman, on the line, in the list and the circle; none for one the sun does not make that day. On the thick ring it narrows to a mark
 * across the ring's outer edge, at its true minute; only the next one, or the chosen one, stays a dot.
 */
function dots(s: Scene): void {
  const { frame: g, view } = s;
  const { ctx } = s.stage;
  const { q, e, dim, counted } = g;
  const { ring } = view;
  const line = (p0: Point, p1: Point, w: number, c: Rgb): void => {
    ctx.strokeStyle = css(c);
    ctx.lineWidth = w;
    stroke(ctx, p0, p1);
  };
  const thin = ease(q, 0.25, 0.9) * g.thick;
  ctx.lineCap = 'round';
  const shown = g.rows.filter((r) => r.row.t !== null);
  const own = q ? shown.filter((r) => r.label) : [];
  const crowded = (r: RowFrame): boolean => own.some((o) => o !== r && Math.hypot(o.at[0] - r.at[0], o.at[1] - r.at[1]) < 9);
  // in the circle two may stand three pixels apart: first the clear ground of all of them, then each dot with a hair of its own
  const passes: ReadonlyArray<[big: boolean, halo: boolean | null]> = q && !g.thick ? [[false, true], [false, false], [true, true], [true, false]] : [[false, null], [true, null]];
  for (const [big, halo] of passes) for (const r of shown) {
    if (r.big !== big || r.alpha <= 0.01) continue;
    const t = big ? 0 : thin; // how far it has narrowed to a mark
    const slim = !big && q ? ease(q, 0.6, 1) * (1 - thin) * (crowded(r) ? 1 : 0) : 0;
    const off = r.row.off as number;
    const onDay = off >= ring.rise - 90 && off <= ring.set + 90;
    const ink = mixRgb(r.dot, r.row.accent ? accentOnRing(onDay) : onDay ? INK : CREAM, t);
    const centre = g.middle * (big ? 1 - thin : 1);
    const p0 = s.point(r.a, mix(centre, -7, t));
    const p1 = s.point(r.a, mix(centre, 0, t) + 0.01);
    const behind = q ? s.groundAt(p1[1]) : g.page;
    const base = mixRgb(behind, s.sky?.day && (big || !isBright(r.dot)) ? CREAM : behind, q * (big ? 1 : 1 - thin));
    const size = 2 * mix(big ? 5.2 : 4, big ? 5 : mix(3.8, 3.5, q), e);
    const w = mix(mix(size, big ? 9 : 2, thin), 5.4, slim);
    const rim = mix(mix(big ? 2.6 : 2, big ? 2.4 : 0, thin), 1.6, slim);
    const clear = mix(mix(mix(6, 4.5, q), big ? 4.5 : 0, thin), 3, slim);
    const hair = Math.min(clear, mix(mix(6, 3.4, ease(q, 0, 0.3)), 2, slim));
    ctx.globalAlpha = r.alpha * (counted ? mix(1, big ? 1 : 0.3, dim) : 1) * mix(1, r.past ? 0.7 : 1, t);
    line(p0, p1, w + (halo === false ? hair : clear), t > 0.95 ? ink : base);
    if (halo) continue;
    if (r.past && !(big && q === 1)) line(p0, p1, w + 0.6 * (1 - t), mixRgb(mixRgb(r.dot, base, 0.3 * (1 - t)), ink, t));
    else {
      line(p0, p1, w + rim, ink);
      if (w - rim > 2.2) line(p0, p1, w - rim, base);
    }
  }
  ctx.globalAlpha = 1;
  ctx.lineCap = 'butt';
}

/**
 * The stretch a zman is counted by, lit hour by hour along the ring from where the count starts. The Magen Avraham's longer day is a
 * second, thin ring round the first, from dawn, with its own 12 hours; both light up in the same gold.
 */
function countedHours(s: Scene, counted: Counted): void {
  const { frame: g, metrics: m, view } = s;
  const { ctx } = s.stage;
  const run = s.reduced ? 1 : s.run;
  const f = g.dim;
  const { cx, radius } = g;
  const cy = g.anchor[1];
  const mga = counted.unit === 'mga';
  const r0 = mga ? radius + 4 : radius + g.inner;
  const r1 = mga ? radius + 16 : radius + g.outer;
  const rm = (r0 + r1) / 2;
  const th = (o: number): number => s.angleOf(o);
  const on = (o: number, r: number): Point => [cx + r * Math.cos(th(o)), cy + r * Math.sin(th(o))];

  const arc = (a: number, b: number, c: Rgb, alpha: number): void => {
    ctx.globalAlpha = alpha * f;
    ctx.strokeStyle = css(c);
    ctx.lineWidth = r1 - r0;
    ctx.beginPath();
    ctx.arc(cx, cy, rm, th(Math.min(a, b)), th(Math.max(a, b)));
    ctx.stroke();
  };
  const cut = (o: number, w = 1.5): void => {
    ctx.globalAlpha = 0.7 * f;
    ctx.strokeStyle = css(INK);
    ctx.lineWidth = w;
    stroke(ctx, on(o, r0), on(o, r1));
  };
  const outline = (a: number, b: number, w: number): void => {
    const x = th(Math.min(a, b));
    const y = th(Math.max(a, b));
    const bright = isBright(s.groundAt(cy + rm * Math.sin((x + y) / 2)));
    ctx.globalAlpha = f;
    ctx.strokeStyle = css(bright || w < 2 ? INK : CREAM);
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.arc(cx, cy, r1, x, y);
    ctx.arc(cx, cy, r0, y, x, true);
    ctx.closePath();
    ctx.stroke();
  };
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineCap = 'butt';
  const his = view.ring.mga;
  if (mga && his) {
    arc(his.start, his.end, CREAM, 1);
    arc(his.start, his.end, RING_GOLD, 0.3);
    outline(his.start, his.end, 1);
    for (let i = 1; i < 12; i++) cut(his.start + i * his.hour, 1.25);
  }
  for (const { from, to, hour, hours } of counted.parts) {
    const way = Math.sign(to - from);
    const reached = from + (to - from) * run;
    if (Math.abs(reached - from) < 30) continue;
    arc(from, reached, LIT, 1);
    for (let i = 1; i < hours; i++) if ((reached - from) * way > hour * i) cut(from + way * hour * i);
    outline(from, reached, 2);
    for (let i = 0; i < Math.ceil(hours - 0.001); i++) {
      const part = Math.min(1, hours - i);
      const o = from + way * hour * (i + part / 2);
      if ((reached - o) * way < 0) break;
      if (part < 0.45) continue;
      const at = on(o, rm - (mga ? 0 : 1));
      ctx.globalAlpha = f;
      ctx.font = `600 ${mga || part < 1 ? 11 : m.small ? 13 : 14}px ${s.font}`;
      ctx.fillStyle = css(INK);
      write(s, part < 1 ? '½' : String(i + 1), at[0], at[1] + 0.7);
    }
  }
  ctx.globalAlpha = 1;
}
