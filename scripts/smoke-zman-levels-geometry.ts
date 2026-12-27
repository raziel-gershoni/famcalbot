// Smoke test for where the zmanim drawing puts things (src/lib/zman-levels: day, timeline, metrics, curve, way, scene), with no
// browser. Spec: docs/superpowers/specs/2026-12-25-zmanim-levels-design.md. In Tel Aviv, Moscow, New York and Sydney, and Tromsø
// where the sun does not rise, for the three communities:
//
//   - G1 the list is a straight line with its rows 44 px apart, the wheel (the shape half way) an arc with them 36 px apart, and the circle holds every
//     zman at its true time: midday on top, the sunrise on the left, the sunset on the right, clockwise;
//   - G2 more days before or after, or far ones dropped, move nothing, by a pixel or by a part of one, at any level;
//   - G3 Hebrew is the exact mirror: the line on the right, counterclockwise, and a finger is read back the same way;
//   - G4 the list never runs backwards in time: the sun walks down it; the next zman is the earliest ahead, a zman after midnight
//     belongs to its own day, two at one time keep the list's order;
//   - G5 a day with no dawn, no nightfall or no Magen Avraham has a whole ring; a day with no sunrise has the list only, and the
//     circle goes as far as the days with one; a day with one of the two alone is light up to it, or from it;
//   - G6 the ring's 12 hours are the set's own (counts), the sky turns at the sunrise and the sunset shown;
//   - G7 the clock change days: 23 or 25 hours are one turn, midnight is the zone's own;
//   - G8 the sizes: under the insets, over the home indicator, the circle closed to a screen too low, Study's hand off the ring; the pace of the way;
//   - G10 Study's hand on the canvas; G11 the words in the middle step aside from it;
//   - G9 fences: no server code, no clock, storage, request or Telegram call, no word and no colour outside their one file, no `any`.
//
// Pure: no database, network or env:
//   npx tsx scripts/smoke-zman-levels-geometry.ts

import fs from 'node:fs';
import path from 'node:path';
import { skyAt } from '../src/lib/sky/sky';
import { hex, skyStops } from '../src/lib/zman-levels/colours';
import { curveAt, dayStart, placeList, pointOn } from '../src/lib/zman-levels/curve';
import { DAY, HALF, levelDay, oneTurn, skyTimesOf, theta, type LevelDay } from '../src/lib/zman-levels/day';
import { hand } from '../src/lib/zman-levels/hand';
import { HAND_LENGTH, measureLevels, type Metrics } from '../src/lib/zman-levels/metrics';
import { stepAside } from '../src/lib/zman-levels/middle';
import { Scene } from '../src/lib/zman-levels/scene';
import { Timeline } from '../src/lib/zman-levels/timeline';
import { levelOfWay, wayOfLevel } from '../src/lib/zman-levels/way';
import { wallTimeToInstant } from '../src/utils/wall-time';
import { COMMUNITIES, ROOT, countedDays, type City, type Community } from './lib/zman-world';

const results: Array<{ name: string; ok: boolean; reason?: string }> = [];
function check(name: string, fn: () => void): void {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, reason: err instanceof Error ? err.message : String(err) });
  }
}
function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}
const show = (value: unknown): string => JSON.stringify(value);
const near = (a: number, b: number, by = 1e-6): boolean => Math.abs(a - b) <= by;

const CITIES: readonly City[] = ['telAviv', 'moscow', 'newYork', 'sydney'];
const screen = (width = 390, height = 844, top = 100): Metrics => measureLevels({ width, height, top, bottom: 0, endRoom: 0 });
const kept = new Map<string, LevelDay[]>();
/** 28 days from this one, whole weeks with their Shabbat rows. */
function days(city: City, community: Community, from: string, n = 28): LevelDay[] {
  const id = `${city} ${community} ${from} ${n}`;
  let found = kept.get(id);
  if (!found) kept.set(id, (found = countedDays(city, community, from, n).map(levelDay)));
  return found;
}
const each = (fn: (city: City, community: Community, from: string) => void): void => {
  for (const city of CITIES) for (const community of COMMUNITIES) for (const from of ['2026-12-15', '2027-03-10', '2027-06-08', '2027-09-28']) fn(city, community, from);
};

check('G1 the list is straight with rows 44 px apart, the wheel an arc with rows 36 px apart round one centre, and the circle holds every zman at its true time, clockwise from the sunrise on the left over midday to the sunset on the right', () => {
  const m = screen();
  each((city, community, from) => {
    const tl = new Timeline(days(city, community, from));
    for (let i = 1; i < tl.size; i++) {
      const [a, b] = [tl.row(i - 1), tl.row(i)];
      const [list, wheel] = [tl.posOf(i, 0) - tl.posOf(i - 1, 0), tl.posOf(i, 1) - tl.posOf(i - 1, 1)];
      assert(a && b ? list === 44 && wheel === 36 : list === 48 && wheel === 34, `${city} ${i}: ${list} and ${wheel}`);
      assert(near(tl.uAt(tl.posOf(i, 0.4), 0.4), i), 'a place and its pixels are not each other’s way back');
    }
    const flat = curveAt(m, 0);
    assert([-3e-4, 0, 3e-4].every((a) => pointOn(flat, a)[0] === m.anchor[0][0]), 'the list bends');
    const wheel = curveAt(m, 1);
    for (const a of [-0.9, 0, 0.9]) {
      const [x, y] = pointOn(wheel, a);
      assert(near(Math.hypot(x - wheel.cx, y - wheel.anchor[1]), wheel.radius, 1e-6) && x <= m.anchor[1][0] + 1e-9, 'the wheel is not an arc that bulges from the side');
    }
    const circle = curveAt(m, 2);
    assert(near(circle.cx, m.cx) && near(circle.anchor[1], m.cy) && near(circle.radius, m.radius), 'the circle is not where it stands');
    for (const day of tl.days) {
      const at = (key: string) => pointOn(circle, theta(day.rows.find((r) => r.key === key)!.off!));
      const [rise, midday, set] = [at('NETZ'), at('CHATZOT'), at('SHKIA')];
      assert(Math.abs(midday[0] - m.cx) < 0.6 && midday[1] < m.cy - m.radius + 1, `${city} ${day.day}: midday at ${show(midday)}`);
      assert(rise[0] < m.cx && set[0] > m.cx && rise[1] > midday[1] && set[1] > midday[1], `${city} ${day.day}: the sunrise ${show(rise)}, the sunset ${show(set)}`);
      const offs = day.rows.filter((r) => r.off !== null && r.t! < day.mid + HALF).map((r) => theta(r.off!));
      assert(offs.every((v, i) => !i || v >= offs[i - 1] - 1e-9), `${city} ${day.day}: not clockwise`);
    }
  });
});

check('G2 days added before or after, or dropped far away, move nothing on the screen: every item in sight stays to a millionth of a pixel, in the list, on the wheel and on the way to it, with now followed, with a day that holds the title, and in the middle of a scroll', () => {
  const m = screen();
  each((city, community, from) => {
    const all = days(city, community, from);
    const [middle, wider, moved] = [new Timeline(all.slice(10, 20)), new Timeline(all), new Timeline(all.slice(12, 28))];
    const now = middle.days[4].mid + 1234;
    for (const e of [0, 0.37, 1]) for (const [follow, keep, u] of [[4, null, 0], [null, 5, middle.start[5]], [null, null, middle.start[4] + 7.31]] as const) {
      const place = (tl: Timeline, shift: number, at: number) => placeList(tl, m, e, { u: at, sunU: tl.uOf(now), follow: follow === null ? null : follow + shift, keep: keep === null ? null : keep + shift, give: 0 });
      const before = place(middle, 0, u);
      for (const [tl, shift] of [[wider, 10], [moved, -2]] as const) {
        const u2 = tl.moved(middle, before.u);
        assert(u2 !== null, 'the place is lost');
        const after = place(tl, shift, u2);
        assert(tl.days[after.day].day === middle.days[before.day].day, `${city} ${from}: the title was ${middle.days[before.day].day}, is ${tl.days[after.day].day}`);
        for (let i = middle.start[3]; i < middle.start[7]; i++) {
          const j = tl.moved(middle, i)!;
          const [a, b] = [middle.posOf(i, e) - before.focus, tl.posOf(j, e) - after.focus];
          assert(near(a, b), `${city} ${from} e ${e}: an item went from ${a} to ${b}`);
          assert(tl.row(j)?.key === middle.row(i)?.key, 'another row');
        }
        assert(near(tl.uOf(now) - tl.moved(middle, middle.uOf(now))!, 0), 'the sun moved');
      }
    }
    assert(new Timeline(all.slice(20)).moved(middle, 3) === null, 'a day that is not there was found');
  });
});

check('G3 Hebrew is the mirror of the same drawing: a thing w wide at x stands at width - x - w, a part of a row the same from its dot, a finger is read back by the same turn; the sunrise is on the right and the circle runs counterclockwise', () => {
  const stage = {} as Scene['stage'];
  const tl = new Timeline(days('telAviv', 'sephardi', '2026-12-15'));
  const scene = (mirrored: boolean): Scene => {
    const s = new Scene(stage, {} as Scene['words'], mirrored, {} as Scene['measure'], tl, 0, false, false);
    s.metrics = screen();
    return s;
  };
  const [en, he] = [scene(false), scene(true)];
  for (const [x, w] of [[0, 0], [32, 0], [108, 61.5], [371, 12]]) {
    assert(en.seen(x, w) === x && he.seen(x, w) === 390 - x - w, `at ${x}: ${he.seen(x, w)}`);
    assert(he.seen(he.seen(x)) === x, 'a finger is not read back');
    assert(near(he.seen(100) + he.inside(x, w), he.seen(100 + x, w)), 'a part of a row stands elsewhere than its place');
  }
  const circle = curveAt(he.metrics, 2);
  const ring = tl.days[3].ring;
  const seen = [ring.netz, 0, ring.shkia].map((off) => he.seen(pointOn(circle, theta(off))[0]));
  assert(seen[0] > 195 && near(seen[1], 195) && seen[2] < 195, `in Hebrew the sunrise is at ${seen[0]}, the sunset at ${seen[2]}`);
});

check('G4 time runs down the list and never back, a zman with no time between its neighbours; the next zman is the earliest ahead over a year, the first of two at one time; a zman after midnight is its own day’s, and the day changes after it', () => {
  each((city, community, from) => {
    const tl = new Timeline(days(city, community, from));
    for (let i = 1; i < tl.size; i++) assert(tl.time[i] >= tl.time[i - 1], `${city} ${from}: item ${i} is earlier than the one before`);
    for (let i = 0; i < tl.size; i++) {
      const t = tl.row(i)?.t;
      if (t != null) assert(tl.time[i] >= t && tl.time[i] - t < 1800, `${city}: a row stands ${tl.time[i] - t} s from its time`);
    }
    const all = tl.days.flatMap((d) => d.rows).filter((r) => r.t !== null);
    for (let t = tl.days[2].mid; t < tl.days[9].mid; t += 1741) {
      const want = Math.min(...all.map((r) => r.t!).filter((v) => v > t));
      const got = tl.row(tl.nextItem(t));
      assert(got?.t === want, `${city} ${community}: after ${new Date(t * 1000).toISOString()} the next is ${new Date(want * 1000).toISOString()}, not ${got?.key}`);
      assert(near(tl.timeAt(tl.uOf(t)), t, 1e-3), 'a moment and its place are not each other’s way back');
    }
  });
  const london = new Timeline(days('london', 'sephardi', '2027-06-18', 6));
  const night = london.days[2].rows.find((r) => r.key === 'CHATZOT_HALAYLA')!.t!;
  assert(new Date(night * 1000).toISOString() > '2027-06-21T00:00', 'London’s midnight in June is not after 01:00');
  assert(london.dayOfTime(night - 60) === 2 && london.row(london.nextItem(night - 60))?.key === 'CHATZOT_HALAYLA' && london.dayOfTime(night + 30) === 2 && london.dayOfTime(night + 120) === 3, 'the day does not end with its own midnight');
  const source = days('telAviv', 'sephardi', '2026-12-15', 3).map((d) => d.source);
  const at = source[1].rows.find((r) => r.key === 'TZEIT')!.at;
  const tie = new Timeline(source.map((d, i) => levelDay(i === 1 ? { ...d, rows: d.rows.map((r) => (r.key === 'TZEIT_LECHUMRA' ? { ...r, at } : r)) } : d)));
  assert(tie.row(tie.nextItem(Date.parse(at!) / 1000 - 60))?.key === 'TZEIT', 'of two at one time the second was the next');
});

check('G5 with no dawn, no nightfall and no Magen Avraham (Moscow in June) the ring is whole and its night runs from the sunset to the sunrise; with no sunrise there is no circle, and the days round it with one are one run', () => {
  const june = days('moscow', 'ashkenazi', '2027-06-08');
  let without = 0;
  for (const d of june) {
    const { dawn, rise, set, dusk, mga } = d.ring;
    assert(d.sunny && -HALF <= dawn && dawn < rise && rise < 0 && set > 0 && set < dusk && dusk <= HALF, `${d.day}: ${show(d.ring)}`);
    if (d.rows.find((r) => r.key === 'ALOT')!.t === null) {
      without++;
      assert(mga === null && d.rows.find((r) => r.key === 'SOF_SHMA_MGA')!.off === null, `${d.day}: a Magen Avraham's day with no dawn`);
    }
  }
  assert(without > 10, `only ${without} days without a dawn`);
  // at the edge of the midnight sun, minutes of night are a whole night too
  let brief = 0;
  for (const d of [...days('tromso', 'sephardi', '2027-04-28'), ...days('petersburg', 'chabad', '2027-06-08')]) {
    if (!d.sunny) continue;
    const { dawn, rise, set, dusk } = d.ring;
    if (HALF - set < 2400) brief++;
    assert(-HALF <= dawn && dawn < rise && set < dusk && dusk <= HALF, `${d.day}: ${show(d.ring)}`);
  }
  assert(brief > 0, `only ${brief} days with a brief night`);
  const north = days('tromso', 'ashkenazi', '2027-01-01');
  const first = north.findIndex((d) => d.sunny);
  assert(first > 5 && north.slice(0, first).every((d) => !d.sunny) && north.slice(first).every((d) => d.sunny), `the sun comes back on day ${first}`);
  const tl = new Timeline(north);
  assert(show(tl.sunnyRun(first + 3)) === show([first, north.length - 1]), show(tl.sunnyRun(first + 3)));
  assert(north[0].rows.length > 10 && north[0].ring.mga === null && skyTimesOf(north[0].mid, north[0].ring, north[0].sunny) === null, 'a day without a sunrise lost its rows, or has a sky of its own');
  assert(north[0].mid === wallTimeToInstant(`${north[0].day}T12:00`, 'Europe/Oslo').getTime() / 1000, 'its middle is not noon');
});

check('G5b a day with a sunset and no sunrise, or a sunrise and no sunset (Tromsø, where the midnight sun ends and begins), is the list’s alone, and in it the sun is up till that sunset, or from that sunrise: the line and the sky; where the polar night begins, at midday alone', () => {
  const seen = { sunset: 0, sunrise: 0, winter: 0 };
  for (const community of COMMUNITIES) for (const [from, n] of [['2027-07-20', 10], ['2028-05-10', 12], ['2028-11-20', 10]] as const) for (const d of days('tromso', community, from, n)) {
    const at = (key: string): number | null => d.rows.find((r) => r.key === key)!.t;
    const [netz, shkia, midday] = [at('NETZ'), at('SHKIA'), at('CHATZOT')];
    if ((netz === null) === (shkia === null)) continue;
    assert(!d.sunny, `${d.day} opens a circle`);
    const edge = (netz ?? shkia)!;
    const light = netz === null ? -1 : 1; // on this side of it the sun is up
    seen[midday !== null ? 'winter' : netz === null ? 'sunset' : 'sunrise']++;
    const moments: Array<[t: number, up: boolean]> = midday !== null ? [[midday, true], [midday - 1800, false], [midday + 1800, false]]
      : [[edge + light * 720, true], [edge + light * 3 * 3600, true], [edge + light * 8 * 3600, true], [edge - light * 720, false]];
    for (const [t, up] of moments) {
      const off = oneTurn(t - d.mid);
      assert((off >= d.ring.rise && off <= d.ring.set) === up, `${community} ${d.day} at ${new Date(t * 1000).toISOString()}: the line is ${up ? 'night' : 'day'}: ${off} in ${d.ring.rise} to ${d.ring.set}`);
      assert(skyStops(off, d.mid, d.ring, d.timed, d.source.tz).day === up, `${community} ${d.day} at ${new Date(t * 1000).toISOString()}: the sky`);
    }
  }
  assert(seen.sunset > 0 && seen.sunrise > 0 && seen.winter > 0, show(seen));
});

check('G6 the ring’s 12 hours start and end where the set’s do, midday in their middle; Chabad’s day starts before the sunrise shown and ends after the sunset; the sky is the app’s own at every hour, and turns at the sunrise and the sunset shown', () => {
  each((city, community, from) => {
    for (const d of days(city, community, from)) {
      const { counts } = d.source;
      assert(near((d.mid + d.ring.rise) * 1000, Date.parse(counts!.start!), 1) && near((d.mid + d.ring.set) * 1000, Date.parse(counts!.end!), 1) && near(d.ring.hour * 1000, counts!.hourMs!, 1), `${city} ${d.day}: the ring is not the set's day`);
      if (community === 'chabad') assert(d.ring.netz - d.ring.rise > 200 && d.ring.set - d.ring.shkia > 200 && d.ring.mga === null, `${city} ${d.day}: ${show(d.ring)}`);
      const tz = d.source.tz;
      for (const off of [-HALF + 10, d.ring.netz - 60, d.ring.netz + 60, 0, d.ring.shkia - 60, d.ring.shkia + 60, d.ring.dusk + 5]) {
        const mine = skyStops(off, d.mid, d.ring, true, tz);
        const at = (key: string): number | null => (d.rows.find((r) => r.key === key)?.t ?? null) && d.rows.find((r) => r.key === key)!.t! * 1000;
        const app = skyAt((d.mid + off) * 1000, { dawn: at('ALOT'), sunrise: at('NETZ'), midday: d.mid * 1000, sunset: at('SHKIA'), nightfall: at('TZEIT') }, tz);
        assert(mine.stops.map((c) => hex(c).toUpperCase()).join() === app.stops.join() && mine.day === (app.ink === 'day'), `${city} ${d.day} at ${off}: ${mine.stops.map(hex).join()} and ${app.stops.join()}`);
        assert(mine.day === (off >= d.ring.netz && off < d.ring.shkia), `${city} ${d.day}: the sky turns elsewhere`);
      }
    }
  });
});

check('G7 the days the clocks change: every zman keeps its place by the sun, midday on top, and the day starts at the zone’s own midnight', () => {
  for (const [city, tz, day, hours] of [['telAviv', 'Asia/Jerusalem', '2027-03-26', 23], ['telAviv', 'Asia/Jerusalem', '2027-10-31', 25], ['newYork', 'America/New_York', '2027-03-14', 23], ['newYork', 'America/New_York', '2027-11-07', 25], ['sydney', 'Australia/Sydney', '2027-04-04', 25], ['sydney', 'Australia/Sydney', '2027-10-03', 23]] as const) {
    const from = new Date(Date.parse(`${day}T00:00:00Z`) - 2 * DAY * 1000).toISOString().slice(0, 10);
    const tl = new Timeline(days(city, 'sephardi', from, 5));
    const midnight = (d: LevelDay): number => wallTimeToInstant(`${d.day}T00:00`, tz).getTime() / 1000;
    const change = tl.days[2];
    assert(change.day === day && midnight(tl.days[3]) - midnight(change) === hours * 3600, `${city} ${day} has not ${hours} hours`);
    for (const d of tl.days) {
      const head = tl.time[tl.start[tl.indexOf(d.day)]];
      assert(head >= midnight(d) && head - midnight(d) < 4200, `${city} ${d.day} starts ${head - midnight(d)} s after its midnight`);
      const midday = d.rows.find((r) => r.key === 'CHATZOT')!;
      assert(Math.abs(midday.off!) < 60 && Math.abs(oneTurn(d.rows.find((r) => r.key === 'CHATZOT_HALAYLA')!.off! - HALF)) < 120, `${city} ${d.day}: midday ${midday.off}`);
    }
    assert(Math.abs(change.ring.set - tl.days[1].ring.set) < 180, `${city}: the ring jumped by ${change.ring.set - tl.days[1].ring.set} s`);
  }
});

check('G8 the sizes: everything under Telegram’s buttons and over the home indicator at each phone; a screen too low has the list only; the way between the levels goes evenly there and back', () => {
  for (const [w, h, top, bottom] of [[360, 640, 92, 0], [390, 844, 100, 34], [430, 932, 105, 34], [390, 844, 0, 0], [375, 667, 66, 0], [480, 860, 0, 0], [320, 568, 0, 0]]) {
    const m = measureLevels({ width: w, height: h, top, bottom, endRoom: 0 });
    const what = `${w}x${h} under ${top}: ${show(m)}`;
    assert(m.fits && m.sheetTop[1] >= top && m.sheetTop[0] > m.sheetTop[1] && m.titleY === m.sheetTop[1] + 10, what);
    // Study's hand covers nothing of the ring, not with the round end of its stem either, and leaves the words their room
    assert(m.handRadius + HAND_LENGTH + 1.25 <= m.radius - m.band && m.handRadius - 6 > m.radius * 0.5, what);
    assert(m.roof > m.dateY && m.cy - m.radius - m.roof > 90 && m.cy + m.radius < m.floor, what);
    assert(m.footY > m.cy + m.radius + 50 && m.switchY >= m.footY + 40 && m.switchY + 44 <= h - bottom, what);
    const start = dayStart(new Timeline(days('telAviv', 'sephardi', '2026-12-15')), 0, 0, 0);
    assert(start === 26, `the first header's middle is at ${start}`);
  }
  for (const [w, h, top] of [[844, 390, 0], [480, 390, 0], [667, 375, 0], [480, 358, 0], [844, 390, 46]]) {
    const m = measureLevels({ width: w, height: h, top, bottom: 0, endRoom: 0 });
    // the list has nearly the whole of a low screen, still under Telegram's buttons
    assert(!m.fits && m.sheetTop[0] === Math.max(top, 16), `${w}x${h} opens the circle, or gives the home ${m.sheetTop[0]} px`);
  }
  // The screen's own note moves the list down by its height, and nothing in the circle
  const [bare, noted] = [0, 90].map((note) => measureLevels({ width: 390, height: 844, top: 100, bottom: 0, endRoom: 0, note }));
  assert(near(noted.anchor[0][1] - bare.anchor[0][1], 90 * 0.66) && show(noted.anchor.slice(1)) === show(bare.anchor.slice(1)) && noted.cy === bare.cy, 'the note');
  const tl = new Timeline(days('telAviv', 'sephardi', '2026-12-15'));
  const leadOf = (m: Metrics, e: number): number => placeList(tl, m, e, { u: 5, sunU: 5, follow: null, keep: null, give: 0 }).lead;
  assert(near(leadOf(bare, 0) - leadOf(noted, 0), 90 * 0.34) && near(leadOf(bare, 1), leadOf(noted, 1)), 'the date over the rows keeps clear of the note in the list alone');
  const endOf = (endHeight?: number): number => measureLevels({ width: 360, height: 640, top: 0, bottom: 0, endRoom: 44, endHeight }).titleEnd;
  assert(endOf() === 306 && endOf(44) === 306, 'the date in the title’s lines does not keep clear of a Close');
  // it begins 10 px under the head's top, and the date's words 36 px under it
  const { dateY, titleY } = measureLevels({ width: 360, height: 640, top: 0, bottom: 0, endRoom: 44 });
  assert(dateY - titleY + 10 - 8.5 === 36 && endOf(26) === 350, `a small button that ends over the date: ${endOf(26)}`);
  // one up to 14 px taller goes up by as much in the circle, over the date again; a taller one, or on a phone with a line for the date, stays
  const upOf = (endHeight: number, height = 640): number => measureLevels({ width: 360, height, top: 0, bottom: 0, endRoom: 44, endHeight }).endUp;
  assert(show([26, 27, 40, 41, 44].map((h) => [upOf(h), endOf(h)])) === '[[0,350],[1,350],[14,350],[0,306],[0,306]]' && upOf(40, 844) === 0, `a taller one: ${show([26, 27, 40, 41, 44].map((h) => [upOf(h), endOf(h)]))}`);
  let last = -1;
  for (let x = 0; x <= 2.0001; x += 0.01) {
    const level = Math.min(2, x);
    const way = wayOfLevel(level);
    assert(way > last - 1e-9 && near(levelOfWay(way), level, 1e-9), `the way at ${level}`);
    last = way;
  }
});

check('G10 Study’s hand: a bead inside the ring at this minute with its stem to the ring’s edge, over nothing on it, by day and by night; nothing of it in the list, in Watch, or before the ring has closed; the canvas is given back as it was; and it is drawn with the rest', () => {
  const m = measureLevels({ width: 390, height: 844, top: 100, bottom: 0, endRoom: 0 });
  /** What is drawn, on the canvas as it is turned and moved by then. */
  const paint = (o: { q: number; study: number; off: number; light: boolean }) => {
    let at = { x: 0, y: 0, turn: 0, alpha: 1 };
    const kept: Array<typeof at> = [];
    const points: Array<[what: string, x: number, y: number, alpha: number]> = [];
    const put = (what: string, x: number, y: number): number => points.push([what, at.x + x * Math.cos(at.turn) - y * Math.sin(at.turn), at.y + x * Math.sin(at.turn) + y * Math.cos(at.turn), at.alpha]);
    const ctx = {
      set globalAlpha(v: number) { at.alpha = v; },
      save: () => kept.push({ ...at }),
      restore: () => { at = kept.pop() ?? { x: NaN, y: NaN, turn: NaN, alpha: NaN }; },
      translate: (x: number, y: number) => { at = { ...at, x: at.x + x * Math.cos(at.turn) - y * Math.sin(at.turn), y: at.y + x * Math.sin(at.turn) + y * Math.cos(at.turn) }; },
      rotate: (a: number) => { at.turn += a; },
      moveTo: (x: number, y: number) => put('from', x, y),
      lineTo: (x: number, y: number) => put('to', x, y),
      arc: (x: number, y: number) => put('bead', x, y),
      beginPath: () => undefined, stroke: () => undefined, fill: () => undefined,
      createRadialGradient: () => ({ addColorStop: () => undefined }),
    };
    const face = o.light ? [255, 246, 236] : [36, 26, 80];
    hand({ frame: { q: o.q, study: o.study, grip: 0, cx: m.cx, anchor: [0, m.cy] }, metrics: m, stage: { ctx }, face: () => face, shownOff: () => o.off } as unknown as Scene);
    assert(kept.length === 0 && show(at) === show({ x: 0, y: 0, turn: 0, alpha: 1 }), `the canvas is left ${show(at)}`);
    return points;
  };
  for (const light of [true, false]) for (const off of [-39000, -21000, 0, 7200, 30000]) {
    const drawn = paint({ q: 1, study: 1, off, light });
    const angle = theta(off);
    const [bead] = drawn.filter((p) => p[0] === 'bead');
    const [end] = drawn.filter((p) => p[0] === 'to');
    assert(near(bead[1], m.cx + m.handRadius * Math.cos(angle), 1e-6) && near(bead[2], m.cy + m.handRadius * Math.sin(angle), 1e-6), `the bead at ${off}: ${show(bead)}`);
    const reach = Math.hypot(end[1] - m.cx, end[2] - m.cy);
    assert(near(Math.atan2(end[2] - m.cy, end[1] - m.cx), Math.atan2(Math.sin(angle), Math.cos(angle)), 1e-6) && reach < m.radius - m.band && reach > m.radius - m.band - 4, `the stem ends ${reach} from the middle, the ring begins at ${m.radius - m.band}`);
  }
  for (const [what, o] of [['Watch', { q: 1, study: 0 }], ['the list', { q: 0, study: 1 }], ['the ring still open', { q: 0.75, study: 1 }]] as const) assert(paint({ ...o, off: 0, light: true }).length === 0, `drawn in ${what}`);
  assert(/^ {2}hand\(s\);$/m.test(fs.readFileSync(path.join(ROOT, 'src/lib/zman-levels/canvas.ts'), 'utf8')), 'draw() does not draw it');
});

check('G11 the words in the middle step aside from Study’s hand before they are drawn smaller, no farther than they must, and never onto the ring; without the hand they stay in the middle', () => {
  const line = (half: number, y: number) => ({ x0: -half, x1: half, y0: y - 8, y1: y + 8 });
  const room = 80;
  assert(show(stepAside([line(40, 0)], { room, hand: null })) === show({ by: 0, score: 0 }), 'no hand');
  assert(stepAside([line(30, 0)], { room, hand: [0, -70] }).by === 0, 'far from the hand');
  const beside = stepAside([line(55, 0)], { room, hand: [64, 0] });
  assert(beside.by > 0 && beside.by <= 4 && beside.score <= 1, `beside it: ${show(beside)}`);
  const long = stepAside([line(74, 0)], { room, hand: [72, 0] });
  assert(long.score > 1 && 74 + long.by <= room + 6, `a line with no place at all is on the ring: ${show(long)}`);
});

check('G9 fences: the drawing imports no server code, reads no clock, keeps nothing on the device, asks the network nothing, calls no Telegram method; it holds no word of a language and no colour but in colours.ts; no `any`, no hover', () => {
  const dir = path.join(ROOT, 'src/lib/zman-levels');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts'));
  assert(files.includes('engine.ts') && files.length > 15, files.join());
  for (const file of files) {
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, '');
    for (const [, from] of source.matchAll(/from '([^']+)'/g)) assert(from.startsWith('.') && !/services|prisma|next|react/.test(from), `${file} imports ${from}`);
    assert(!/Date\.now|new Date\(\)|\.get(Hours|Minutes|Date|Day)\(|localStorage|sessionStorage|fetch\(|Telegram|setInterval/.test(code), `${file} reads a clock, keeps or asks something`);
    assert(!/[א-תА-Яа-я]/.test(code.replace(/const FONT_SAMPLE = .*/, '')), `${file} holds words`);
    assert(!/\bany\b/.test(code.replace(/'[^']*'|`[^`]*`/g, '')), `${file}: any`);
    if (file !== 'colours.ts') assert(!/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b|(?<![a-z])rgba?\(/i.test(code), `${file} holds a colour: ${/.*(#[0-9a-f]{3,6}\b|(?<![a-z])rgba?\().*/i.exec(code)?.[0]}`);
    assert(!/:hover/.test(source), `${file}: hover`);
  }
});

let failed = 0;
for (const r of results) {
  console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
  if (!r.ok) failed++;
}
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed === 0 ? 0 : 1);
