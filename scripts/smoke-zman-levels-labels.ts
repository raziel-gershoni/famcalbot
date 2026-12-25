// Smoke test for the zmanim circle's labels (src/lib/zman-levels/labels.ts): on every day of a year, at the three phone sizes, in
// Hebrew, English and Russian, for the three communities, in Tel Aviv, Moscow, New York and Sydney:
//
//   - L1 no label leaves the screen, goes over the date or under the sentence, covers the ring, or lies across the horizon;
//   - L2 no two labels touch, no ray runs through its own words, none through another's, and none across the circle; none lies on the
//     Magen Avraham's ring, which stands round the other while his Shema is chosen;
//   - L3 the far north: Saint Petersburg, Kyiv, London and Tromsø on the days the sun rises and sets, with no dawn, no nightfall
//     and no midnight, hold the same;
//   - L4 a zman with no time has no label; every other one has; two at the same minute have two labels;
//   - L5 near the midnight sun, where the dawn comes before the middle of the night, the morning's labels stay on the morning's side;
//   - L6 the line under a name (a fast, that there is no time, how long until the zman) ends inside the screen, in the list and on
//     the wheel, on phones 360, 390 and 430 px wide.
//
// The names are the real messages, their widths Rubik's own (scripts/lib/rubik.ts). Pure: no database, network or env:
//   npx tsx scripts/smoke-zman-levels-labels.ts
// `REPORT=1` lists every finding.

import { DAY, levelDay, theta, type LevelDay } from '../src/lib/zman-levels/day';
import { layoutLabels, type Label } from '../src/lib/zman-levels/labels';
import { crosses, type Box, type Point } from '../src/lib/zman-levels/maths';
import { measureLevels, NAME_X, type Metrics } from '../src/lib/zman-levels/metrics';
import { underFits, underWidth, type UnderWords } from '../src/lib/zman-levels/rows';
import { untilWords } from '../src/lib/calendar-view/zman-levels-words';
import { fastName } from '../src/lib/calendar-view/zman-words';
import { homeWords, labelWords, rubikMeasure } from './lib/zman-words-node';
import { COMMUNITIES, LOCALES, countedDays, type City, type Community } from './lib/zman-world';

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

/** The phones, with what Telegram's buttons take at their top and the home indicator at the bottom; and the card of a wide window. */
const SCREENS: ReadonlyArray<[width: number, height: number, top: number, bottom: number]> = [[360, 640, 92, 0], [390, 844, 100, 0], [390, 844, 93, 34], [430, 932, 100, 34], [480, 768, 0, 0]];
const measure = rubikMeasure();

const touch = (a: Box, b: Box, gap: number): boolean => a[0] < b[0] + b[2] + gap && b[0] < a[0] + a[2] + gap && a[1] < b[1] + b[3] + gap && b[1] < a[1] + a[3] + gap;

/** The outer edge of the Magen Avraham's ring, its line with it (canvas.ts countedHours). */
const HIS_RING = 17;
/** Does the box lie on his ring, between his day's start and its end? */
function onHisRing([x, y, w, h]: Box, day: LevelDay, m: Metrics): boolean {
  const { mga } = day.ring;
  if (!mga) return false;
  for (let px = x; px <= x + w; px += 1) for (let py = y; py <= y + h; py += 1) {
    if (Math.hypot(px - m.cx, py - m.cy) >= m.radius + HIS_RING) continue;
    const off = ((Math.atan2(py - m.cy, px - m.cx) + Math.PI / 2) / (2 * Math.PI)) * DAY;
    if ([off, off - DAY].some((o) => o >= mga.start && o <= mga.end)) return true;
  }
  return false;
}

/** What is wrong with a day's labels on a screen: [kind, which]. */
function faults(day: LevelDay, m: Metrics, labels: Label[]): Array<[kind: string, what: string]> {
  const bad: Array<[string, string]> = [];
  const horizon = m.cy + m.radius * Math.sin(theta(day.ring.rise));
  const dot = (l: Label): Point => [m.cx + m.pin * Math.cos(l.th), m.cy + m.pin * Math.sin(l.th)];
  for (const a of labels) {
    const [x, y, w, h] = a.box;
    if (x < 4 || x + w > m.width - 4) bad.push(['off the screen', `${a.key} ${x.toFixed(0)} to ${(x + w).toFixed(0)}`]);
    if (y < m.roof - 5.5) bad.push(['over the date', `${a.key} ${(m.roof - y).toFixed(0)}`]);
    if (y + h > m.footY - (m.tight ? -2 : 3)) bad.push(['under the foot', `${a.key} ${(y + h - m.footY).toFixed(0)}`]);
    const near = Math.hypot(Math.max(x - m.cx, 0, m.cx - x - w), Math.max(y - m.cy, 0, m.cy - y - h));
    if (near < m.radius + 11) bad.push(['on the ring', `${a.key} ${(near - m.radius).toFixed(0)}`]);
    if (y < horizon - 1 && y + h > horizon + 1 && a.key !== 'CHATZOT_HALAYLA') bad.push(['across the horizon', `${a.key} ${(horizon - y).toFixed(0)}`]);
    if (near < m.radius + HIS_RING && onHisRing(a.box, day, m)) bad.push(['on the Magen Avraham’s ring', a.key]);
    if (a.end && crosses(dot(a), a.end, a.box)) bad.push(['its own ray', a.key]);
    if (a.end) for (let t = 0.05; t < 1; t += 0.05) {
      const [p, q] = [dot(a), a.end];
      if (Math.hypot(p[0] + t * (q[0] - p[0]) - m.cx, p[1] + t * (q[1] - p[1]) - m.cy) < m.radius - 12) { bad.push(['a ray across the circle', a.key]); break; }
    }
    for (const b of labels) {
      if (b === a) continue;
      if (b.key > a.key && touch(a.box, b.box, 0.5)) bad.push(['two touch', `${a.key} and ${b.key}`]);
      if (!a.end) continue;
      if (crosses(dot(a), a.end, [b.box[0] + 1, b.box[1] + 1, b.box[2] - 2, b.box[3] - 2])) bad.push(['a ray through words', `${a.key} over ${b.key}`]);
    }
  }
  return bad;
}

function sweep(cities: readonly City[], step: number): { days: number; bad: string[] } {
  const found = new Map<string, { n: number; first: string }>();
  let days = 0;
  for (const city of cities) for (const community of COMMUNITIES as readonly Community[]) {
    const year = countedDays(city, community, '2026-12-20', 380).map(levelDay).filter((d, i) => d.sunny && i % step === 0);
    for (const [width, height, top, bottom] of SCREENS) for (const locale of LOCALES) {
      const m = measureLevels({ width, height, top, bottom, endRoom: 0 });
      for (const day of year) {
        days++;
        const labels = [...layoutLabels(day, m, measure, labelWords(locale)).values()];
        const bare = city === 'tromso' ? [] : labels.filter((l) => l.end === null).map((l): [string, string] => ['no ray', l.key]); // only near the midnight sun is one left out
        for (const [kind, what] of [...faults(day, m, labels), ...bare]) {
          const id = `${kind}: ${city} ${community} ${width}x${height - bottom} ${locale} ${what.replace(/-?\d+/g, '#')}`;
          const seen = found.get(id);
          if (seen) seen.n++;
          else found.set(id, { n: 1, first: `${day.day} ${what}` });
        }
      }
    }
  }
  const bad = [...found].map(([id, { n, first }]) => `${id} (${n} days, ${first})`);
  if (process.env.REPORT) for (const line of bad) console.log('  ', line);
  return { days, bad };
}

check('L1 L2 a year in Tel Aviv, Moscow, New York and Sydney, three communities, three languages, four phones and a wide window’s card: every label on the screen, clear of the ring, the date and the others, and no ray through any words', () => {
  const { days, bad } = sweep(['telAviv', 'moscow', 'newYork', 'sydney'], 1);
  assert(days > 30_000, `only ${days} layouts`);
  assert(bad.length === 0, `${bad.length} kinds of fault: ${bad.slice(0, 6).join('; ')}`);
});

check('L3 the far north, on the days the sun rises and sets there', () => {
  const { days, bad } = sweep(['petersburg', 'kyiv', 'london', 'tromso'], 3);
  assert(days > 5000, `only ${days} layouts`);
  assert(bad.length === 0, `${bad.length} kinds of fault: ${bad.slice(0, 6).join('; ')}`);
});

check('L4 a zman without a time has no label, every other has one, and two at the same minute have two', () => {
  const m = measureLevels({ width: 390, height: 844, top: 100, bottom: 0, endRoom: 0 });
  const june = levelDay(countedDays('moscow', 'ashkenazi', '2027-06-21', 1)[0]);
  const labels = layoutLabels(june, m, measure, labelWords('en'));
  const without = june.rows.filter((r) => r.t === null).map((r) => r.key);
  assert(without.includes('ALOT') && without.includes('SOF_SHMA_MGA'), `Moscow in June has them all: ${without.join()}`);
  assert(labels.size === june.rows.length - without.length && without.every((k) => !labels.has(k)), `labels: ${[...labels.keys()].join()}`);
  const source = countedDays('telAviv', 'sephardi', '2026-12-24', 1)[0];
  const same = levelDay({ ...source, rows: source.rows.map((r) => (r.key === 'TZEIT_LECHUMRA' ? { ...r, at: source.rows.find((o) => o.key === 'TZEIT')!.at } : r)) });
  const both = layoutLabels(same, m, measure, labelWords('en'));
  assert(faults(same, m, [...both.values()]).length === 0 && both.get('TZEIT')!.th === both.get('TZEIT_LECHUMRA')!.th, 'two at one minute');
});

check('L5 Tromsø near the midnight sun, where the dawn comes before the middle of the night: the dawn and the tallit stand on the morning’s side, under the horizon as on every day, with no line across the circle; so does every zman, on the side of the day it is of', () => {
  const m = measureLevels({ width: 390, height: 844, top: 100, bottom: 0, endRoom: 0 });
  let early = 0;
  for (const day of countedDays('tromso', 'sephardi', '2027-05-01', 100).map(levelDay).filter((d) => d.sunny)) {
    const labels = layoutLabels(day, m, measure, labelWords('ru'));
    for (const l of labels.values()) {
      const off = l.row.off as number;
      if (off < -DAY / 2) {
        early++;
        assert(l.end === null, `${day.day} ${l.key}: a line to the other side`);
      }
      if (l.side) assert(l.side === Math.sign(off), `${day.day} ${l.key} is on the ${l.side > 0 ? 'evening' : 'morning'}'s side`);
    }
    assert(labels.get('ALOT')!.y > labels.get('MISHEYAKIR')!.y && labels.get('MISHEYAKIR')!.y > labels.get('NETZ')!.y, `${day.day}: the morning is out of order`);
  }
  assert(early > 20, `only ${early} dawns before the middle of the night`);
});

check('L6 the line under a name ends inside the screen: a fast, that there is no time, both, and how long until it, in the list; on the wheel what fits, and then all of it, and that there is no time fits there in each language', () => {
  const day = (city: City, community: Community, from: string): LevelDay => levelDay(countedDays(city, community, from, 1)[0]);
  const days = [
    day('moscow', 'chabad', '2027-06-21'), day('moscow', 'ashkenazi', '2027-06-21'), day('petersburg', 'ashkenazi', '2027-06-21'), day('petersburg', 'chabad', '2027-06-21'),
    day('moscow', 'ashkenazi', '2027-07-22'), day('petersburg', 'chabad', '2027-07-22'), day('telAviv', 'sephardi', '2027-07-22'),
  ];
  const kinds = new Set<string>();
  for (const locale of LOCALES) {
    const t = homeWords[locale];
    const noTime = t('zmanimList.noTime');
    const wait = untilWords(t, 11 * 3_600_000 + 58 * 60_000, 0);
    for (const [width, height, top] of [[360, 640, 92], [390, 844, 100], [430, 932, 100]]) {
      const m = measureLevels({ width, height, top, bottom: 0, endRoom: 0 });
      for (const row of days.flatMap((d) => d.rows)) {
        const said: UnderWords = { fast: row.fast ? fastName(t, row.fast) : null, noTime: row.t === null ? noTime : null };
        if (row.t !== null && !row.fast) continue;
        kinds.add(`${row.fast ? 'fast' : ''} ${row.t === null ? 'none' : ''}`);
        const inList = m.anchor[0][0] + NAME_X + underWidth(measure, said, row.t === null ? '' : wait);
        assert(inList <= width - 5, `${locale} ${width} ${row.key}: ${(inList - width).toFixed(0)} px past the edge in the list`);
        if (row.t === null && !row.fast) assert(underFits(measure, m, said), `${locale} ${width} ${row.key}: the wheel has no room to say there is no time`);
        if (underFits(measure, m, said)) {
          const onWheel = m.anchor[1][0] + NAME_X + underWidth(measure, { ...said, noTime: row.fast ? null : said.noTime }, '');
          assert(onWheel <= width - 5, `${locale} ${width} ${row.key}: ${(onWheel - width).toFixed(0)} px past the edge on the wheel`);
        } else assert(!row.fast, `${locale} ${width}: the wheel has no room for a fast`);
      }
    }
  }
  assert(kinds.size === 3, `the days have ${[...kinds].join()}`);
  const m = measureLevels({ width: 360, height: 640, top: 92, bottom: 0, endRoom: 0 });
  assert(!underFits(measure, m, { fast: null, noTime: 'В этот день такого времени нет' }), 'a line too long for the wheel is drawn past its edge');
});

let failed = 0;
for (const r of results) {
  console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
  if (!r.ok) failed++;
}
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed === 0 ? 0 : 1);
