// Smoke test for the sky model (src/lib/sky/sky.ts, spec 2026-12-21-sky-revamp-design.md §6.2 and §7).
//
// - keyframes: Tel Aviv 2026-12-21, 03:00 is the night's three stops, midday the midday's (within 2 per channel), 12:00 within 6.
// - steps: the ink and the top colour change in one step at sunrise and at sunset.
// - contrast: every minute of sample days, 11 points down the band, text and text2 reach 4.5:1 (over the band
//   with the night sun's glow and rays drawn, from sunset to sunrise).
// - sun: its place by time and phase.
// - The night sun's disc is out of scope here: it is measured in Task 6's sun test, with its top over the start and end side points at discBelow.
// - shift: a page left open on another day gets the same sky as the day the times are for.
// - fallback: no times, a null sunrise or sunset, a null zone.
//
// Run with the fake env (no dotenv):
//   npx tsx scripts/smoke-sky.ts

import { wallTimeToInstant } from '../src/utils/wall-time';
import { skyAt, SKY_INK, SUN_LOOK, type SkyTimes } from '../src/lib/sky/sky';

type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];
async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, reason: err instanceof Error ? err.message : String(err) });
  }
}
function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

const MIN = 60_000;
const TLV = 'Asia/Jerusalem';
const at = (wall: string, zone = TLV) => wallTimeToInstant(wall, zone).getTime();

function times(date: string, hhmm: [string | null, string | null, string | null, string | null, string | null], zone = TLV): SkyTimes {
  const t = hhmm.map((h) => (h === null ? null : at(`${date}T${h}`, zone)));
  return { dawn: t[0], sunrise: t[1], midday: t[2], sunset: t[3], nightfall: t[4] };
}

const DEC = times('2026-12-21', ['05:19', '06:37', '11:38', '16:40', '17:20']);
const JUN = times('2026-06-21', ['04:20', '05:37', '12:44', '19:50', '20:30']);
const OSLO = times('2026-06-21', ['02:30', '03:55', '13:20', '22:40', null], 'Europe/Oslo');

function rgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`not a hex colour: ${hex}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function lum([r, g, b]: number[]): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function ratio(a: number[], b: number[]): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
function mix(a: number[], b: number[], t: number): number[] {
  return a.map((v, i) => v + (b[i] - v) * t);
}
/** The band's colour `p` of the way down (0 top, 1 bottom): the three stops at 0, .5, 1, blended between. */
function bandAt(stops: string[], p: number): number[] {
  const [a, b, c] = stops.map(rgb);
  return p <= 0.5 ? mix(a, b, p / 0.5) : mix(b, c, (p - 0.5) / 0.5);
}

async function main() {
  await check('keyframes: Tel Aviv night and midday', () => {
    const night = skyAt(at('2026-12-21T03:00'), DEC, TLV);
    assert(night.stops.join(' ') === '#141030 #231C48 #3B2C70', `03:00 stops ${night.stops.join(' ')}`);
    assert(night.top === '#141030', `03:00 top ${night.top}`);
    const mid = skyAt(DEC.midday!, DEC, TLV);
    const want = ['#FFE4A3', '#FFD2B8', '#F5BACF'];
    mid.stops.forEach((s, i) => {
      const a = rgb(s);
      const b = rgb(want[i]);
      assert(a.every((v, k) => Math.abs(v - b[k]) <= 2), `midday stop ${i}: ${s} vs ${want[i]}`);
    });
    // 12:00 is 22 minutes past Tel Aviv's midday, so the even blend back towards the morning has begun: within 6.
    const noon = skyAt(at('2026-12-21T12:00'), DEC, TLV);
    noon.stops.forEach((s, i) => {
      const a = rgb(s);
      const b = rgb(want[i]);
      assert(a.every((v, k) => Math.abs(v - b[k]) <= 6), `12:00 stop ${i}: ${s} vs ${want[i]}`);
    });
  });

  await check('keyframes: the dawn, morning, last light, dusk, nightfall stops and the blends back to night', () => {
    const near = (got: string[], want: string[], tol: number, label: string) =>
      want.forEach((w, i) => {
        const a = rgb(got[i]);
        const b = rgb(w);
        assert(a.every((v, k) => Math.abs(v - b[k]) <= tol), `${label} stop ${i}: ${got[i]} vs ${w}`);
      });
    near(skyAt(DEC.sunrise! - 1, DEC, TLV).stops, ['#2B2160', '#4E3F92', '#7A4A86'], 2, 'just before sunrise (dawn)');
    near(skyAt(DEC.sunrise! + 40 * MIN, DEC, TLV).stops, ['#FFD36E', '#FFBE98', '#EE93B5'], 2, 'sunrise + 40 min (morning)');
    near(skyAt(DEC.sunset! - 1, DEC, TLV).stops, ['#C9A6E0', '#F4A3B8', '#FFB48C'], 2, 'just before sunset (last light)');
    near(skyAt(DEC.sunset!, DEC, TLV).stops, ['#3A2D7A', '#5E4696', '#7E4782'], 0, 'sunset (dusk)');
    near(skyAt(DEC.nightfall!, DEC, TLV).stops, ['#231C48', '#3B2C70', '#5E3E7E'], 0, 'nightfall');
    near(skyAt(DEC.nightfall! + 40 * MIN, DEC, TLV).stops, ['#141030', '#231C48', '#3B2C70'], 0, 'nightfall + 40 min (night)');
  });

  await check('steps: the ink and the top colour jump at sunrise and at sunset', () => {
    const before = skyAt(DEC.sunrise! - 1, DEC, TLV);
    const rise = skyAt(DEC.sunrise!, DEC, TLV);
    assert(before.ink === 'night', `1 ms before sunrise: ${before.ink}`);
    assert(rise.ink === 'day', `at sunrise: ${rise.ink}`);
    assert(rise.top === '#E9C3D9', `top at sunrise ${rise.top}`);
    assert(before.top !== rise.top, 'the top colour did not jump at sunrise');
    const dayEnd = skyAt(DEC.sunset! - 1, DEC, TLV);
    const set = skyAt(DEC.sunset!, DEC, TLV);
    assert(dayEnd.ink === 'day', `1 ms before sunset: ${dayEnd.ink}`);
    assert(set.ink === 'night', `at sunset: ${set.ink}`);
    assert(set.top === '#3A2D7A', `top at sunset ${set.top}`);
    assert(dayEnd.top !== set.top, 'the top colour did not jump at sunset');
  });

  await check('contrast: every minute, 11 points down the band, text and text2 at 4.5:1', () => {
    const cases: [string, SkyTimes | null, string | null, string][] = [
      ['tel aviv december', DEC, TLV, '2026-12-21'],
      ['tel aviv june', JUN, TLV, '2026-06-21'],
      ['oslo june, no nightfall', OSLO, 'Europe/Oslo', '2026-06-21'],
      ['shifted two days on', DEC, TLV, '2026-12-23'],
      ['shifted two days back', DEC, TLV, '2026-12-19'],
      ['fallback day', null, TLV, '2026-12-21'],
      ['times null, zone null', null, null, '2026-12-21'],
    ];
    let worst = 99;
    for (const [label, t, zone, date] of cases) {
      const base = t === null && zone === null ? Date.UTC(2026, 11, 21) : at(`${date}T00:00`, zone ?? TLV);
      for (let m = 0; m < 24 * 60; m++) {
        const now = base + m * MIN;
        const s = skyAt(now, t, zone);
        const ink = SKY_INK[s.ink];
        for (let k = 0; k <= 10; k++) {
          let c = bandAt(s.stops, k / 10);
          if (s.ink === 'night') {
            const look = SUN_LOOK.night;
            c = mix(c, rgb(look.glow), 1 - (1 - look.glowAlpha) * (1 - look.rayAlpha));
          }
          for (const key of ['text', 'text2'] as const) {
            const r = ratio(rgb(ink[key]), c);
            worst = Math.min(worst, r);
            assert(r >= 4.5, `${label} minute ${m} point ${k} ${key} ${r.toFixed(2)}:1 (${s.ink}, ${s.stops.join(' ')})`);
          }
        }
      }
    }
    assert(worst >= 4.5, `worst ${worst}`);
  });

  await check('sun: arc, setting, resting', () => {
    const rise = skyAt(DEC.sunrise!, DEC, TLV).sun;
    assert(rise.phase === 'arc' && Math.abs(rise.x) < 1e-9 && Math.abs(rise.y) < 1e-9, `sunrise ${JSON.stringify(rise)}`);
    const half = skyAt((DEC.sunrise! + DEC.sunset!) / 2, DEC, TLV).sun;
    assert(half.phase === 'arc' && Math.abs(half.x - 0.5) < 0.01 && Math.abs(half.y - 1) < 0.01, `halfway ${JSON.stringify(half)}`);
    const below = SUN_LOOK.night.discBelow;
    const s0 = skyAt(DEC.sunset!, DEC, TLV).sun;
    assert(s0.phase === 'setting' && s0.x === 1 && Math.abs(s0.y) < 1e-9, `sunset ${JSON.stringify(s0)}`);
    const sm = skyAt((DEC.sunset! + DEC.nightfall!) / 2, DEC, TLV).sun;
    assert(sm.phase === 'setting' && sm.x === 1 && Math.abs(sm.y + below / 2) < 1e-6, `setting midway ${JSON.stringify(sm)}`);
    const nf = skyAt(DEC.nightfall!, DEC, TLV).sun;
    assert(nf.phase === 'resting' && nf.x === 0 && Math.abs(nf.y + below) < 1e-9, `nightfall ${JSON.stringify(nf)}`);
    const dead = skyAt(at('2026-12-21T03:00'), DEC, TLV).sun;
    assert(dead.phase === 'resting' && dead.x === 0 && Math.abs(dead.y + below) < 1e-9, `03:00 ${JSON.stringify(dead)}`);
    const late = skyAt(at('2026-12-21T23:00'), DEC, TLV).sun;
    assert(late.phase === 'resting' && late.x === 0, `23:00 ${JSON.stringify(late)}`);
    assert(below > 0, 'discBelow must be positive');
  });

  await check('shift: other days take the sky of the day the times are for', () => {
    const want = skyAt(at('2026-12-21T08:00'), DEC, TLV);
    for (const d of ['2026-12-23', '2026-12-19', '2027-01-30']) {
      const got = skyAt(at(`${d}T08:00`), DEC, TLV);
      assert(JSON.stringify(got) === JSON.stringify(want), `${d} differs: ${JSON.stringify(got)}`);
    }
    // After midnight the shift follows the night that began the evening before.
    const lateNight = skyAt(at('2026-12-22T01:00'), DEC, TLV);
    assert(lateNight.ink === 'night' && lateNight.sun.phase === 'resting', `01:00 the next day: ${JSON.stringify(lateNight)}`);
    assert(JSON.stringify(skyAt(at('2026-12-23T01:00'), DEC, TLV)) === JSON.stringify(lateNight), '01:00 two days on differs');
  });

  await check('fallback: 05:00/06:00/12:00/18:00/18:40 in the zone', () => {
    const rise = skyAt(at('2026-12-21T06:00:00'), null, TLV);
    assert(rise.ink === 'day' && rise.top === '#E9C3D9', `06:00 ${rise.ink} ${rise.top}`);
    const before = skyAt(at('2026-12-21T06:00:00') - 1, null, TLV);
    assert(before.ink === 'night', '1 ms before 06:00 is not night');
    const noSun = skyAt(at('2026-12-21T06:00:00'), { ...DEC, sunrise: null }, TLV);
    assert(noSun.ink === 'day' && noSun.top === '#E9C3D9', 'a null sunrise did not fall back');
    const noSet = skyAt(at('2026-12-21T18:00:00'), { ...DEC, sunset: null }, TLV);
    assert(noSet.ink === 'night' && noSet.top === '#3A2D7A', 'a null sunset did not fall back');
    const set = skyAt(at('2026-12-21T18:00:00'), null, TLV);
    assert(set.sun.phase === 'setting', `18:00 sun ${set.sun.phase}`);
    const dark = skyAt(at('2026-12-21T18:40:00'), null, TLV);
    assert(dark.sun.phase === 'resting', `18:40 sun ${dark.sun.phase}`);
    const dev = skyAt(Date.UTC(2026, 11, 21, 12), null, null);
    assert(dev.stops.length === 3 && (dev.ink === 'day' || dev.ink === 'night'), 'a null zone gave no sky');
  });

  await check('a non-finite now never throws', () => {
    for (const t of [null, DEC]) {
      const s = skyAt(NaN, t, TLV);
      assert(s.stops.length === 3, 'no sky for NaN');
    }
  });

  await check('a missing midday or dawn or nightfall is filled, never a crash', () => {
    for (const t of [
      { ...DEC, midday: null },
      { ...DEC, dawn: null },
      { ...DEC, nightfall: null },
      { dawn: null, sunrise: DEC.sunrise, midday: null, sunset: DEC.sunset, nightfall: null },
    ] as SkyTimes[]) {
      for (let m = 0; m < 24 * 60; m += 7) {
        const s = skyAt(at('2026-12-21T00:00') + m * MIN, t, TLV);
        assert(s.stops.every((c) => /^#[0-9A-F]{6}$/i.test(c)), `bad colour ${s.stops.join(' ')}`);
        assert(Number.isFinite(s.sun.x) && Number.isFinite(s.sun.y), 'sun not finite');
      }
    }
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})`);
  process.exit(failed ? 1 : 0);
}

void main();
