// Smoke test for fast times (spec docs/superpowers/specs/2026-12-20-fast-times-design.md, plan
// docs/superpowers/plans/2026-12-20-fast-times.md): a fast's begin and end are zmanim of the person's set (the set's `fast`
// pointer in src/services/zmanim/sets.ts), marked on their own row of the day's list (one row, one time: owner 2026-12-20),
// on the days hebcal calls fasts (compute.ts fastKindOn), and named by the fast wherever a row is drawn.
//
// What it pins:
//   - which days are fasts, and of which kind: the four daytime fasts (not the Fast of the Firstborn), Tisha B'Av's eve and
//     day (also postponed off Shabbat), never Yom Kippur;
//   - which row each community's fast begins and ends on, and that no other row or day changes;
//   - Harish on 2026-12-20 against the owner's Zmanei Yosef screenshot ("צאת תענית 16:57" at the home's own height);
//   - a Friday fast, a Saturday Erev Tisha B'Av, the far north in summer, a place abroad.
//
// Pure: no database, Redis or network. Process zone: this file re-runs itself once per server zone (UTC, Asia/Jerusalem,
// Pacific/Kiritimati) as child processes; nothing here may depend on the one the process has.
//   npx tsx scripts/smoke-fast-times.ts
import { spawn } from 'node:child_process';
import Module from 'node:module';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const ZONES = ['UTC', 'Asia/Jerusalem', 'Pacific/Kiritimati'] as const;
const CHILD = 'FAST_TIMES_SMOKE_CHILD';

async function runChildren(): Promise<void> {
  const outputs = await Promise.all(
    ZONES.map(
      zone =>
        new Promise<{ zone: string; code: number; text: string }>(resolve => {
          const child = spawn(process.execPath, [...process.execArgv, process.argv[1]], {
            env: { ...process.env, TZ: zone, [CHILD]: '1' },
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let text = '';
          child.stdout.on('data', chunk => (text += chunk));
          child.stderr.on('data', chunk => (text += chunk));
          child.on('close', code => resolve({ zone, code: code ?? 1, text }));
        })
    )
  );
  let failed = 0;
  for (const { zone, code, text } of outputs) {
    console.log(`\n===== process TZ=${zone} =====\n${text.trimEnd()}`);
    if (code !== 0) failed++;
  }
  console.log(`\n${ZONES.length - failed}/${ZONES.length} process zones passed (${ZONES.join(', ')})`);
  process.exit(failed === 0 ? 0 : 1);
}

// ---- Checks ----
type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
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
const show = (value: unknown): string => JSON.stringify(value);
function assertSame(got: unknown, want: unknown, label: string): void {
  assert(show(got) === show(want), `${label}\n     got  ${show(got)}\n     want ${show(want)}`);
}

// ---- @hebcal/core is ESM-only and tsx loads src/ as CommonJS: point it at its ESM build before the modules under test load ----
const internals = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
const resolveFilename = internals._resolveFilename;
internals._resolveFilename = function (request: string, ...rest: unknown[]) {
  if (request === '@hebcal/core') return path.resolve(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, ...rest);
};

type Place = { latitude: number; longitude: number; elevationM: number | null; timeZone: string };
type Community = 'sephardi' | 'ashkenazi' | 'chabad';
type Row = { key: string; opinion: string | null; at: string | null; fast?: 'begins' | 'ends' };
type DayList = { rows: Row[] };
type FastKind = 'daytime' | 'tishaBavEve' | 'tishaBav';
type FastTimes = { kind: FastKind; begins: Date | null; ends: Date | null };

/* eslint-disable @typescript-eslint/no-require-imports */
const compute = require('../src/services/zmanim/compute') as { fastKindOn?: (day: string, place: { timeZone: string }) => FastKind | null };
const sets = require('../src/services/zmanim/sets') as { fastZmanim?: (community: Community, kind: FastKind) => { begins: string | null; ends: string | null } };
const dayList = require('../src/services/zmanim/day-list') as {
  zmanDayForPlace: (place: Place, community: Community, day: string, options?: { quiet?: boolean }) => DayList;
  fastTimesAt?: (place: Place, community: Community, day: string, options?: { quiet?: boolean }) => FastTimes | null;
};
const listModule = require('../src/lib/calendar-view/zmanim-list') as { isZmanimList: (value: unknown) => boolean };
/* eslint-enable @typescript-eslint/no-require-imports */

const HARISH = { latitude: 32.46182, longitude: 35.04555, timeZone: 'Asia/Jerusalem' };
const at = (elevationM: number | null, base = HARISH): Place => ({ ...base, elevationM });
const REYKJAVIK: Place = { latitude: 64.1466, longitude: -21.9426, elevationM: null, timeZone: 'Atlantic/Reykjavik' };
const NEW_YORK: Place = { latitude: 40.7128, longitude: -74.006, elevationM: null, timeZone: 'America/New_York' };

const hhmm = (iso: string | null, zone = 'Asia/Jerusalem'): string | null =>
  iso === null ? null : new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
const list = (place: Place, community: Community, day: string): DayList => dayList.zmanDayForPlace(place, community, day, { quiet: true });
const marked = (l: DayList): Array<{ key: string; fast: string | undefined }> => l.rows.filter(r => 'fast' in r).map(r => ({ key: r.key, fast: r.fast }));
const row = (l: DayList, key: string): Row => {
  const found = l.rows.find(r => r.key === key);
  assert(found, `no ${key} row`);
  return found;
};

async function taskOne(): Promise<void> {
  await check('fastKindOn: the daytime fasts, Tisha B\'Av (also postponed), never the Firstborn or Yom Kippur', () => {
    assert(compute.fastKindOn, 'fastKindOn is not exported');
    const want: Record<string, FastKind | null> = {
      '2026-12-20': 'daytime', // Asara B'Tevet
      '2026-09-14': 'daytime', // Tzom Gedaliah
      '2027-03-22': 'daytime', // Ta'anit Esther
      '2027-07-22': 'daytime', // 17 Tammuz
      '2027-04-21': null, // Ta'anit Bechorot (owner: no times)
      '2026-09-21': null, // Yom Kippur (a Yom Tov block)
      '2026-09-20': null, // Erev Yom Kippur
      '2025-08-02': 'tishaBavEve',
      '2025-08-03': 'tishaBav',
      '2015-07-25': 'tishaBavEve', // 9 Av on Shabbat: the fast moves to Sunday
      '2015-07-26': 'tishaBav',
      '2026-12-21': null,
    };
    for (const [day, kind] of Object.entries(want)) assertSame(compute.fastKindOn(day, HARISH), kind, day);
    assertSame(compute.fastKindOn('2026-12-20', NEW_YORK), 'daytime', 'abroad');
  });

  await check('the ruling: each set\'s pointers, Tisha B\'Av\'s eve at sunset', () => {
    assert(sets.fastZmanim, 'fastZmanim is not exported');
    assertSame(sets.fastZmanim('sephardi', 'daytime'), { begins: 'ALOT', ends: 'TZEIT_LECHUMRA' }, 'sephardi');
    assertSame(sets.fastZmanim('ashkenazi', 'daytime'), { begins: 'ALOT', ends: 'TZEIT' }, 'ashkenazi');
    assertSame(sets.fastZmanim('chabad', 'daytime'), { begins: 'ALOT', ends: 'TZEIT' }, 'chabad');
    for (const c of ['sephardi', 'ashkenazi', 'chabad'] as const) {
      assertSame(sets.fastZmanim(c, 'tishaBavEve'), { begins: 'SHKIA', ends: null }, `${c} eve`);
      assertSame(sets.fastZmanim(c, 'tishaBav'), { begins: null, ends: c === 'sephardi' ? 'TZEIT_LECHUMRA' : 'TZEIT' }, `${c} day`);
    }
  });

  await check('Harish 2026-12-20, Sephardi at 270 m: dawn begins (05:33), the stricter nightfall ends (16:58), nothing else moves', () => {
    const fast = list(at(270), 'sephardi', '2026-12-20');
    assertSame(marked(fast), [{ key: 'ALOT', fast: 'begins' }, { key: 'TZEIT_LECHUMRA', fast: 'ends' }], 'marks');
    assertSame(hhmm(row(fast, 'ALOT').at), '05:33', 'begins');
    assertSame(hhmm(row(fast, 'TZEIT_LECHUMRA').at), '16:58', 'ends');
    const plain = list(at(270), 'sephardi', '2026-12-21');
    assertSame(fast.rows.map(r => r.key), plain.rows.map(r => r.key), 'same rows, same order as the next day');
  });

  await check('Harish 2026-12-20 at 100 m: the fast ends 16:57, Zmanei Yosef\'s "צאת תענית" at the home\'s height', () => {
    assertSame(hhmm(row(list(at(100), 'sephardi', '2026-12-20'), 'TZEIT_LECHUMRA').at), '16:57', 'ends');
  });

  await check('Ashkenazi and Chabad: dawn begins, the set\'s nightfall ends', () => {
    for (const c of ['ashkenazi', 'chabad'] as const) {
      assertSame(marked(list(at(270), c, '2026-12-20')), [{ key: 'ALOT', fast: 'begins' }, { key: 'TZEIT', fast: 'ends' }], c);
    }
  });

  await check('Tisha B\'Av on Saturday night: sunset begins it, Shabbat\'s end stays unmarked; Sunday ends it', () => {
    const eve = list(at(270), 'sephardi', '2025-08-02');
    assertSame(marked(eve), [{ key: 'SHKIA', fast: 'begins' }], 'eve');
    const shabbatEnds = row(eve, 'SHABBAT_ENDS');
    assert(shabbatEnds.at !== null && row(eve, 'SHKIA').at !== null && shabbatEnds.at > row(eve, 'SHKIA').at!, 'Shabbat ends after the fast begins');
    assertSame(marked(list(at(270), 'sephardi', '2025-08-03')), [{ key: 'TZEIT_LECHUMRA', fast: 'ends' }], 'day');
    assertSame(marked(list(at(270), 'sephardi', '2015-07-25')), [{ key: 'SHKIA', fast: 'begins' }], 'postponed eve');
    assertSame(marked(list(at(270), 'sephardi', '2015-07-26')), [{ key: 'TZEIT_LECHUMRA', fast: 'ends' }], 'postponed day');
  });

  await check('no mark on any other day: no row has the property at all', () => {
    for (const day of ['2026-12-21', '2026-09-21', '2026-09-20', '2027-04-21']) {
      for (const c of ['sephardi', 'ashkenazi', 'chabad'] as const) assertSame(marked(list(at(270), c, day)), [], `${c} ${day}`);
    }
  });

  await check('a Friday fast (2023-12-22): candle lighting and both marks', () => {
    const friday = list(at(270), 'sephardi', '2023-12-22');
    assert(friday.rows.some(r => r.key === 'CANDLE_LIGHTING'), 'candle lighting row');
    assertSame(marked(friday), [{ key: 'ALOT', fast: 'begins' }, { key: 'TZEIT_LECHUMRA', fast: 'ends' }], 'marks');
  });

  await check('the far north in summer (Reykjavik, 17 Tammuz 2027, Ashkenazi): no dawn, no nightfall, the rows keep their marks with a dash', () => {
    const north = list(REYKJAVIK, 'ashkenazi', '2027-07-22');
    assertSame(marked(north), [{ key: 'ALOT', fast: 'begins' }, { key: 'TZEIT', fast: 'ends' }], 'marks');
    assertSame([row(north, 'ALOT').at, row(north, 'TZEIT').at], [null, null], 'dashes');
  });

  await check('abroad (New York, 2026-12-20, Sephardi): marked on the set\'s rows', () => {
    const ny = list(NEW_YORK, 'sephardi', '2026-12-20');
    assertSame(marked(ny), [{ key: 'ALOT', fast: 'begins' }, { key: 'TZEIT_LECHUMRA', fast: 'ends' }], 'marks');
    assert(row(ny, 'ALOT').at !== null && row(ny, 'TZEIT_LECHUMRA').at !== null, 'times');
  });

  await check('fastTimesAt: the marked rows\' instants; null on another day', () => {
    assert(dayList.fastTimesAt, 'fastTimesAt is not exported');
    const times = dayList.fastTimesAt(at(270), 'sephardi', '2026-12-20', { quiet: true });
    const l = list(at(270), 'sephardi', '2026-12-20');
    assertSame(
      times && { kind: times.kind, begins: times.begins?.toISOString() ?? null, ends: times.ends?.toISOString() ?? null },
      { kind: 'daytime', begins: row(l, 'ALOT').at, ends: row(l, 'TZEIT_LECHUMRA').at },
      'times'
    );
    const eve = dayList.fastTimesAt(at(270), 'sephardi', '2025-08-02', { quiet: true });
    assertSame(eve && { kind: eve.kind, begins: eve.begins?.toISOString() ?? null, ends: eve.ends }, { kind: 'tishaBavEve', begins: row(list(at(270), 'sephardi', '2025-08-02'), 'SHKIA').at, ends: null }, 'eve');
    assertSame(dayList.fastTimesAt(at(270), 'sephardi', '2026-12-21', { quiet: true }), null, 'no fast');
  });

  await check('isZmanimList: a marked row passes, a mark it does not know fails', () => {
    const base = { day: '2026-12-20', tz: 'Asia/Jerusalem', community: 'sephardi', place: { source: 'zone' }, hours: [] };
    assert(listModule.isZmanimList({ ...base, rows: [{ key: 'ALOT', opinion: null, at: null, fast: 'begins' }] }), 'begins accepted');
    assert(!listModule.isZmanimList({ ...base, rows: [{ key: 'ALOT', opinion: null, at: null, fast: 'later' }] }), 'later refused');
  });
}

async function main(): Promise<void> {
  if (!process.env[CHILD]) return runChildren();
  await taskOne();
  let failed = 0;
  for (const r of results) {
    if (r.ok) console.log(`PASS ${r.name}`);
    else {
      failed++;
      console.log(`FAIL ${r.name}\n     ${r.reason}`);
    }
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
