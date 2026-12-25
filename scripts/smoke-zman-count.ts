// Smoke test for what the circle's ring lights when a zman is chosen (zmanCount, src/lib/calendar-view/zman-how.ts): from where it
// is counted, how many hours, and whose. Spec: docs/superpowers/specs/2026-12-25-zmanim-levels-design.md §4.
//
//   - R1 the rule is the set's own (src/services/zmanim/sets.ts), for every zman of the three sets: the unit, where the count
//     starts and how much is counted, read from the set's rule by itself, never from the function under test;
//   - R2 the lit stretch ends on the zman's own time: on its exact instant (compute.ts exactZmanimForDay) within a second, and on
//     its row's time to the minute, every fourth day of a year in cities of both hemispheres and far north;
//   - R3 a zman with no time that day, or one the set does not have, lights nothing; the sunrise and the sunset are chosen with
//     nothing lit; the rows named as the start of the count are rows of the day.
//
// Pure: no database, Redis, network or env:
//   npx tsx scripts/smoke-zman-count.ts

import { zmanCount, type ZmanCount } from '../src/lib/calendar-view/zman-how';
import type { ZmanimCountedDay } from '../src/lib/calendar-view/zmanim-list';
import type { Rule, ZmanKey } from '../src/services/zmanim/sets';
import { CITIES, COMMUNITIES, compute, countedDays, sets, type City, type Community } from './lib/zman-world';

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

/** The set's zman a row is: the ends of a rest day and the second night's candles are the set's end of Shabbat. */
const zmanOf = (key: string): ZmanKey => (['YOM_TOV_ENDS', 'SHABBAT_YOM_TOV_ENDS', 'CANDLE_LIGHTING_NOT_BEFORE'].includes(key) ? 'SHABBAT_ENDS' : (key as ZmanKey));

const at = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : Number.NaN);
const rowTime = (day: ZmanimCountedDay, key: string): number => at(day.rows.find((r) => r.key === key)?.at);

/** What the set's rule asks the ring to light: whose hours, and each stretch as [from, to]; `to` null = as far as the row. */
function wanted(rule: Rule, day: ZmanimCountedDay): { unit: ZmanCount['unit']; parts: Array<[number, number | null]>; hours: number } {
  const counts = day.counts!;
  const [start, end, hour] = [at(counts.start), at(counts.end), counts.hourMs!];
  const set = sets.zmanimSet(day.community);
  // The sunset and the sunrise a sentence names are the rows; they are the set's day itself where it runs by the sun's edge.
  const bySun = set.frame.kind === 'horizon';
  const one = (unit: ZmanCount['unit'], from: number, to: number | null, hours = 0) => ({ unit, parts: [[from, to]] as Array<[number, number | null]>, hours });
  switch (rule.op) {
    case 'hoursFromSunrise': // Chabad's mincha gedola, 6.5 from the start, is said and lit as half an hour from midday
      return rule.hours === 6.5 ? one('hour', start + 6 * hour, start + 6.5 * hour, 0.5) : one('hour', start, start + rule.hours * hour, rule.hours);
    case 'hoursFromSunset': // 2.5 before the end is 9.5 after the start, as every set's sentence says it
      return rule.hours === -2.5 ? one('hour', start, start + 9.5 * hour, 9.5) : one('hour', end, end + rule.hours * hour, -rule.hours);
    case 'zmFromSunrise':
      return one('hour', start, start + (rule.zm / 60) * hour, Math.abs(rule.zm) / 60);
    case 'zmFromSunset':
      return one('hour', end, end + (rule.zm / 60) * hour, Math.abs(rule.zm) / 60);
    case 'hoursFromZman': {
      const base = set.zmanim[rule.zman]!.rule;
      assert(base.op === 'zmFromSunset', `${rule.zman} is not counted from the sunset any more`);
      const from = end + (base.zm / 60) * hour;
      return one('hour', from, from + rule.hours * hour, Math.abs(rule.hours));
    }
    case 'midday':
      return { unit: 'hour', parts: [[start, start + 6 * hour], [end, end - 6 * hour]], hours: 6 };
    case 'afterMidday':
      return hour * rule.hours > rule.minutes * 60_000 ? one('hour', start + 6 * hour, start + (6 + rule.hours) * hour, rule.hours) : one('clock', start + 6 * hour, start + 6 * hour + rule.minutes * 60_000);
    case 'mgaHours':
      return one('mga', at(counts.mga!.start), at(counts.mga!.start) + rule.hours * counts.mga!.hourMs!, rule.hours);
    case 'clockFromSunset': {
      const from = rule.from === 'frameSunset' ? end : rowTime(day, 'SHKIA');
      return one('clock', from, from + rule.minutes * 60_000);
    }
    case 'midnight':
      return { unit: 'night', parts: [[end, at(counts.midnight)], [2 * at(counts.midnight) - end, at(counts.midnight)]], hours: 0 };
    case 'angle':
      return one('sun', rule.rising ? (bySun ? start : rowTime(day, 'NETZ')) : bySun ? end : rowTime(day, 'SHKIA'), null);
    case 'seaLevelSunrise':
    case 'seaLevelSunset':
    case 'frameSunset':
      return { unit: 'sun', parts: [], hours: 0 };
    case 'byPlace':
      return wanted(counts.inIsrael ? rule.israel : rule.abroad, day);
  }
}

const PLACES: readonly City[] = ['telAviv', 'jerusalem', 'moscow', 'petersburg', 'kyiv', 'london', 'newYork', 'sydney', 'tromso'];
/** Every fourth day of a year, so every weekday, both clock changes' weeks and all four seasons are in. */
const year = new Map<string, ZmanimCountedDay[]>();
for (const city of PLACES) for (const community of COMMUNITIES) year.set(`${city} ${community}`, countedDays(city, community, '2026-12-01', 396).filter((_, i) => i % 4 === 0));
const each = (fn: (city: City, community: Community, day: ZmanimCountedDay) => void): void => {
  for (const [id, days] of year) {
    const [city, community] = id.split(' ') as [City, Community];
    for (const day of days) fn(city, community, day);
  }
};

check('R1 every row lights what the set\'s rule counts: the unit, where the count starts and how many hours, in three communities and nine cities over a year', () => {
  const seen = new Set<string>();
  const bad: string[] = [];
  each((city, community, day) => {
    for (const row of day.rows) {
      const count = zmanCount(row.key, day);
      if (row.at === null || day.counts?.start === null || day.counts?.end === null) continue;
      const rule = sets.zmanimSet(community).zmanim[zmanOf(row.key)]!.rule;
      const want = wanted(rule, day);
      seen.add(`${community} ${row.key}`);
      // The far north on the edge of its long night: Chabad's day still has hours, and no sunrise to count a depth from
      if (want.parts.some(([from]) => Number.isNaN(from))) {
        if (count !== null) bad.push(`${city} ${community} ${day.day} ${row.key}: lit from a sun that does not rise`);
        continue;
      }
      const off = count === null ? 'nothing' : count.unit !== want.unit ? `the unit ${count.unit}, not ${want.unit}`
        : count.parts.length !== want.parts.length ? `${count.parts.length} stretches`
        : count.parts.some((p, i) => Math.abs(p.from - want.parts[i][0]) > 1 || (want.parts[i][1] !== null && Math.abs(p.to - want.parts[i][1]!) > 1)) ? 'from or to elsewhere'
        : count.parts.some((p) => Math.abs(p.hours - want.hours) > 1e-9) ? `${count.parts[0].hours} hours, not ${want.hours}` : null;
      if (off) bad.push(`${city} ${community} ${day.day} ${row.key}: ${off}`);
    }
  });
  assert(bad.length === 0, `${bad.length}: ${show(bad.slice(0, 5))}`);
  // Each set's every zman was met with a time, and each kind of row a rest day adds
  for (const community of COMMUNITIES) {
    for (const key of sets.zmanimOfSet(community)) assert(seen.has(`${community} ${key}`), `${community} ${key} was never met`);
    for (const key of ['YOM_TOV_ENDS', 'CANDLE_LIGHTING_NOT_BEFORE']) assert(seen.has(`${community} ${key}`), `${community} ${key} was never met`);
  }
});

check('R2 the lit stretch ends on the zman: on its exact instant within a second, and on its row\'s time to the minute', () => {
  const bad: string[] = [];
  let met = 0;
  each((city, community, day) => {
    const exact = compute.exactZmanimForDay(day.day, CITIES[city], community, { quiet: true });
    for (const row of day.rows) {
      const count = zmanCount(row.key, day);
      if (row.at === null || !count) continue;
      const zman = zmanOf(row.key);
      const { round } = sets.zmanimSet(community).zmanim[zman]!;
      for (const part of count.parts) {
        met++;
        const minute = (round === 'earlier' ? Math.floor : Math.ceil)(Math.floor(part.to / 1000) / 60) * 60_000;
        if (minute !== at(row.at)) bad.push(`${city} ${community} ${day.day} ${row.key}: the row ${row.at}, the stretch ${new Date(part.to).toISOString()}`);
        // Counted hours end on the exact zman; a depth of the sun ends on the row, up to a minute from it; Chabad's candles count from the sunset row
        const slack = count.unit === 'sun' || (community === 'chabad' && zman === 'CANDLE_LIGHTING') ? 60_000 : 1000;
        if (Math.abs(part.to - exact[zman]!.getTime()) > slack) bad.push(`${city} ${community} ${day.day} ${row.key}: the exact ${exact[zman]!.toISOString()}, the stretch ${new Date(part.to).toISOString()}`);
      }
    }
  });
  assert(met > 10_000, `only ${met} stretches`);
  assert(bad.length === 0, `${bad.length}: ${show(bad.slice(0, 5))}`);
});

check('R3 no time, no set\'s zman, no light; the sunrise and the sunset light nothing; the rows a count starts at are the day\'s own', () => {
  let none = 0;
  each((city, community, day) => {
    for (const row of day.rows) {
      const count = zmanCount(row.key, day);
      if (row.at === null) {
        none++;
        assert(count === null, `${city} ${community} ${day.day} ${row.key} has no time and lights ${show(count)}`);
      }
      if (row.at !== null && (row.key === 'NETZ' || row.key === 'SHKIA') && day.counts?.hourMs) assert(count?.parts.length === 0 && count.unit === 'sun', `${row.key}: ${show(count)}`);
      // (the circle draws no day without a sunrise and a sunset)
      if (Number.isNaN(rowTime(day, 'NETZ')) || Number.isNaN(rowTime(day, 'SHKIA'))) continue;
      for (const from of count?.rows ?? []) assert(rowTime(day, from) > 0, `${city} ${community} ${day.day} ${row.key} starts at ${from}, which has no time`);
    }
    assert(zmanCount(community === 'chabad' ? 'SOF_SHMA_MGA' : community === 'ashkenazi' ? 'TZEIT_LECHUMRA' : 'PLAG_GRA', day) === null, `${community}: a zman of another set`);
  });
  assert(none > 100, `only ${none} rows without a time: the far north is not in the year`);
});

let failed = 0;
for (const r of results) {
  console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
  if (!r.ok) failed++;
}
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed === 0 ? 0 : 1);
