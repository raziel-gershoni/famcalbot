// Smoke test for the sky's times on the device (src/lib/sky/sky-times.ts, spec 2026-12-21-sky-revamp-design.md §6.1).
//
// - rows: the five instants come from the list's rows; no rows is stored as no times.
// - once-a-day: two ensures on a day make one request, a new day one more.
// - other-user: an entry for another user id is asked again.
// - home-shares: the home's explicit-day request and the ensure share one request, in either order.
// - stored-shape: the stored JSON holds user id, day, zone and instants only.
// - failed: a failed request stores nothing and is asked again by the next ensure only.
//
// Run with the fake env (no dotenv):
//   npx tsx scripts/smoke-sky-times.ts

import { wallTimeToInstant } from '../src/utils/wall-time';
import type { ZmanimListResponse } from '../src/lib/calendar-view/zmanim-list';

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

const TZ = 'Asia/Jerusalem';
const iso = (wall: string) => wallTimeToInstant(wall, TZ).toISOString();
const NOON = (day: string) => wallTimeToInstant(`${day}T12:00:00`, TZ).getTime();

function listFor(day: string, withRows = true): ZmanimListResponse {
  const key = (k: string, hhmm: string) => ({ key: k, opinion: null, at: iso(`${day}T${hhmm}`) });
  return {
    day,
    tz: TZ,
    community: 'sephardi',
    place: { source: 'saved', name: 'A Private Street Name 12' },
    rows: withRows
      ? [key('ALOT', '05:19'), key('NETZ', '06:37'), { key: 'SHEMA', opinion: 'gra', at: iso(`${day}T09:00`) }, key('CHATZOT', '11:38'), key('SHKIA', '16:40'), key('TZEIT', '17:20')]
      : [],
    hours: [],
  };
}

// A fake browser: localStorage and a fetch that serves /api/zmanim.
const store = new Map<string, string>();
const g = globalThis as unknown as Record<string, unknown>;
g.window = {
  localStorage: {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
  location: { hash: '' },
  sessionStorage: { getItem: () => null },
};
const calls: string[] = [];
const callCount = () => calls.length as number;
let serve: (url: URL) => { status: number; body: unknown } = () => ({ status: 200, body: listFor('2026-12-21') });
let gate: Promise<void> | null = null;
g.fetch = async (input: unknown) => {
  const url = new URL(String(input), 'http://x');
  calls.push(url.pathname + url.search);
  // The answer is the server's at the moment it is asked; the gate holds it on its way back
  const { status, body } = serve(url);
  if (gate) await gate;
  return new Response(JSON.stringify(body), { status });
};
const tick = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

async function main() {
  const sky = await import('../src/lib/sky/sky-times');
  const reset = () => {
    store.clear();
    calls.length = 0;
    gate = null;
    serve = () => ({ status: 200, body: listFor('2026-12-21') });
    sky.resetSkyTimesMemory();
  };
  const noQuiet = console.error;
  console.error = () => undefined; // the failed case logs on purpose

  await check('rows: the five instants come from the rows; a list with none gives null', () => {
    const t = sky.skyTimesFromList(listFor('2026-12-21'));
    assert(t !== null, 'times');
    assert(t.dawn === Date.parse(iso('2026-12-21T05:19')), 'dawn');
    assert(t.sunrise === Date.parse(iso('2026-12-21T06:37')), 'sunrise');
    assert(t.midday === Date.parse(iso('2026-12-21T11:38')), 'midday');
    assert(t.sunset === Date.parse(iso('2026-12-21T16:40')), 'sunset');
    assert(t.nightfall === Date.parse(iso('2026-12-21T17:20')), 'nightfall');
    assert(sky.skyTimesFromList(listFor('2026-12-21', false)) === null, 'no rows is null');
    const part = listFor('2026-12-21');
    part.rows = part.rows.map((r) => (r.key === 'TZEIT' ? { ...r, at: null } : r));
    assert(sky.skyTimesFromList(part)?.nightfall === null, 'a missing time is null');
  });

  await check('rows: a list with no rows is stored too, as no times', async () => {
    reset();
    serve = () => ({ status: 200, body: listFor('2026-12-21', false) });
    sky.ensureSkyTimes(7, NOON('2026-12-21'));
    await tick();
    const s = sky.readStoredSky();
    assert(s !== null && s.times === null && s.day === '2026-12-21' && s.userId === 7, `stored ${JSON.stringify(s)}`);
    sky.ensureSkyTimes(7, NOON('2026-12-21'));
    await tick();
    assert(callCount() === 1, `asked again: ${callCount()}`);
  });

  await check('once-a-day: two ensures make one request with no date; a new day one more', async () => {
    reset();
    sky.ensureSkyTimes(7, NOON('2026-12-21'));
    sky.ensureSkyTimes(7, NOON('2026-12-21'));
    await tick();
    sky.ensureSkyTimes(7, NOON('2026-12-21') + 3_600_000);
    await tick();
    assert(callCount() === 1, `calls ${callCount()}`);
    assert(!calls[0].includes('date='), `a date was sent: ${calls[0]}`);
    serve = () => ({ status: 200, body: listFor('2026-12-22') });
    sky.ensureSkyTimes(7, NOON('2026-12-22'));
    await tick();
    assert(callCount() === 2, `calls ${callCount()}`);
    assert(sky.readStoredSky()?.day === '2026-12-22', 'new day stored');
  });

  await check('other-user: an entry for user 7, ensured for user 8, makes one request', async () => {
    reset();
    sky.ensureSkyTimes(7, NOON('2026-12-21'));
    await tick();
    sky.ensureSkyTimes(8, NOON('2026-12-21'));
    await tick();
    assert(callCount() === 2, `calls ${callCount()}`);
    assert(sky.readStoredSky()?.userId === 8, 'stored for 8');
  });

  await check('home-shares: ensure in flight, then the home asks for that day: one request', async () => {
    reset();
    let open!: () => void;
    gate = new Promise<void>((r) => (open = r));
    sky.ensureSkyTimes(5, NOON('2026-12-21'));
    const home = sky.sharedZmanimList(5, '2026-12-21', NOON('2026-12-21'));
    open();
    const out = await home;
    await tick();
    assert(out.kind === 'ok' && out.list.day === '2026-12-21', 'the home got the list');
    assert(callCount() === 1, `calls ${callCount()}`);
  });

  await check('home-shares: the home in flight when the ensure runs: one request', async () => {
    reset();
    let open!: () => void;
    gate = new Promise<void>((r) => (open = r));
    const home = sky.sharedZmanimList(5, '2026-12-21', NOON('2026-12-21'));
    sky.ensureSkyTimes(5, NOON('2026-12-21'));
    open();
    await home;
    await tick();
    assert(callCount() === 1, `calls ${callCount()}`);
    assert(sky.readStoredSky()?.day === '2026-12-21', 'stored');
  });

  await check('no-day-cache: after an answer the home asking again makes a new request', async () => {
    reset();
    await sky.sharedZmanimList(5, '2026-12-21', NOON('2026-12-21'));
    await sky.sharedZmanimList(5, '2026-12-21', NOON('2026-12-21'));
    assert(callCount() === 2, `a kept answer hid a changed set: ${callCount()}`);
  });

  await check('blocked-storage: the entry is kept in memory and read from there', async () => {
    reset();
    const w = g.window as { localStorage: { setItem: (k: string, v: string) => void } };
    const orig = w.localStorage.setItem;
    w.localStorage.setItem = () => {
      throw new Error('blocked');
    };
    try {
      sky.ensureSkyTimes(7, NOON('2026-12-21'));
      await tick();
      assert(sky.readStoredSky()?.day === '2026-12-21', 'not kept in memory');
      sky.ensureSkyTimes(7, NOON('2026-12-21'));
      await tick();
      assert(callCount() === 1, `asked again: ${callCount()}`);
    } finally {
      w.localStorage.setItem = orig;
    }
  });

  await check('home-shares: the home asks first (explicit day), the answer fills the store, ensure makes no request', async () => {
    reset();
    const out = await sky.sharedZmanimList(5, '2026-12-21', NOON('2026-12-21'));
    assert(out.kind === 'ok', 'ok');
    assert(callCount() === 1 && calls[0].includes('date=2026-12-21'), `home call ${calls[0]}`);
    assert(sky.readStoredSky()?.day === '2026-12-21', 'stored by the home');
    sky.ensureSkyTimes(5, NOON('2026-12-21'));
    await tick();
    assert(callCount() === 1, `ensure asked again: ${callCount()}`);
  });

  await check('home-shares: a day that is not today is asked for and not stored', async () => {
    reset();
    serve = (u) => ({ status: 200, body: listFor(u.searchParams.get('date') ?? '2026-12-21') });
    await sky.sharedZmanimList(5, '2026-12-22', NOON('2026-12-21'));
    assert(callCount() === 1, 'asked');
    assert(sky.readStoredSky() === null, 'tomorrow stored as today');
  });

  await check('stored-shape: exactly userId, day, zone, times; no place', async () => {
    reset();
    sky.ensureSkyTimes(7, NOON('2026-12-21'));
    await tick();
    const raw = store.get('zehayom-sky:v1');
    assert(typeof raw === 'string', 'stored');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    assert(Object.keys(parsed).sort().join() === 'day,times,userId,zone', `keys ${Object.keys(parsed)}`);
    assert(!raw.includes('Private') && !raw.includes('Street'), 'place name stored');
    assert(Object.keys(parsed.times as object).sort().join() === 'dawn,midday,nightfall,sunrise,sunset', 'times keys');
  });

  await check('stored-shape: a bad entry reads as null', () => {
    reset();
    store.set('zehayom-sky:v1', '{not json');
    assert(sky.readStoredSky() === null, 'bad json');
    store.set('zehayom-sky:v1', JSON.stringify({ userId: 'x', day: 1, zone: 2, times: 3 }));
    assert(sky.readStoredSky() === null, 'bad shape');
    store.set('zehayom-sky:v1', JSON.stringify({ userId: 1, day: 'tomorrow', zone: TZ, times: null }));
    assert(sky.readStoredSky() === null, 'malformed day');
  });

  await check('failed: a 500 stores nothing; the next ensure asks again, once', async () => {
    reset();
    serve = () => ({ status: 500, body: {} });
    sky.ensureSkyTimes(7, NOON('2026-12-21'));
    await tick();
    assert(callCount() === 1 && sky.readStoredSky() === null, 'stored on a failure');
    sky.ensureSkyTimes(7, NOON('2026-12-21'));
    await tick();
    assert(callCount() === 2, `calls ${callCount()}`);
    serve = () => ({ status: 200, body: listFor('2026-12-21') });
    sky.ensureSkyTimes(7, NOON('2026-12-21'));
    await tick();
    assert(callCount() === 3 && sky.readStoredSky() !== null, 'recovered');
  });

  await check('other-user-reader: an entry stored for user 1 is no sky for a page of user 2: the screens draw none (the fallback day) once the page names its user, are told so, and draw user 2\'s own when it comes', async () => {
    reset();
    store.set('zehayom-sky:v1', JSON.stringify({ userId: 1, day: '2026-12-21', zone: TZ, times: sky.skyTimesFromList(listFor('2026-12-21')) }));
    assert(sky.screenSkyEntry()?.userId === 1, 'before any page names its user the stored entry is drawn (a loader)');
    let told = 0;
    const off = sky.subscribeSky(() => told++);
    let open!: () => void;
    gate = new Promise<void>((r) => (open = r));
    try {
      sky.ensureSkyTimes(2, NOON('2026-12-21'));
      assert(told >= 1, 'the screens were not told the page is another user\'s');
      assert(sky.screenSkyEntry() === null, `user 2's page draws user 1's sky: ${JSON.stringify(sky.screenSkyEntry())}`);
      open();
      await tick();
      assert(sky.screenSkyEntry()?.userId === 2, `user 2's own: ${JSON.stringify(sky.screenSkyEntry())}`);
    } finally {
      off();
    }
  });

  await check('home-shares: the ensure\'s request settles before the home asks for today (the home asks once its facts come): one request, the home gets the ensure\'s list; its next ask reads again', async () => {
    reset();
    sky.ensureSkyTimes(5, NOON('2026-12-21'));
    await tick();
    assert(callCount() === 1, `the ensure: ${callCount()}`);
    const out = await sky.sharedZmanimList(5, '2026-12-21', NOON('2026-12-21'));
    assert(out.kind === 'ok' && out.list.day === '2026-12-21', `the home's list: ${JSON.stringify(out).slice(0, 80)}`);
    assert(callCount() === 1, `today's list was asked twice: ${callCount()}`);
    await sky.sharedZmanimList(5, '2026-12-21', NOON('2026-12-21'));
    assert(callCount() === 2, `a kept answer hid a changed set: ${callCount()}`);
    // Another user's ask, and another day's, never take it
    reset();
    sky.ensureSkyTimes(5, NOON('2026-12-21'));
    await tick();
    serve = (u) => ({ status: 200, body: listFor(u.searchParams.get('date') ?? '2026-12-21') });
    await sky.sharedZmanimList(6, '2026-12-21', NOON('2026-12-21'));
    await sky.sharedZmanimList(5, '2026-12-22', NOON('2026-12-21'));
    assert(callCount() === 3, `another user's or day's ask took the ensure's list: ${callCount()}`);
  });

  await check('refresh: a change of place, zone or set (Settings) forgets the entry and asks once again; the old list is never handed to the home', async () => {
    reset();
    sky.ensureSkyTimes(7, NOON('2026-12-21'));
    await tick();
    assert(callCount() === 1 && sky.readStoredSky()?.userId === 7, 'stored');
    let open!: () => void;
    gate = new Promise<void>((r) => (open = r));
    serve = () => ({ status: 200, body: { ...listFor('2026-12-21'), tz: 'America/New_York' } });
    sky.refreshSkyTimes(7, NOON('2026-12-21'));
    assert(sky.readStoredSky() === null && sky.screenSkyEntry() === null, `the old entry is still drawn: ${JSON.stringify(sky.readStoredSky())}`);
    open();
    await tick();
    assert(callCount() === 2 && sky.readStoredSky()?.zone === 'America/New_York', `asked again: ${callCount()}, ${JSON.stringify(sky.readStoredSky())}`);
    // A request for the old place still on its way when the place changed: its late answer never replaces the new one
    reset();
    let late!: () => void;
    gate = new Promise<void>((r) => (late = r));
    sky.ensureSkyTimes(7, NOON('2026-12-21'));
    gate = null;
    serve = () => ({ status: 200, body: { ...listFor('2026-12-21'), tz: 'America/New_York' } });
    sky.refreshSkyTimes(7, NOON('2026-12-21'));
    await tick();
    late();
    await tick();
    assert(callCount() === 2 && sky.readStoredSky()?.zone === 'America/New_York', `the old place's late answer won: ${callCount()} calls, ${JSON.stringify(sky.readStoredSky())}`);
    const home = await sky.sharedZmanimList(7, '2026-12-21', NOON('2026-12-21'));
    assert(home.kind === 'ok' && home.list.tz === 'America/New_York', `the home got the old place's list: ${JSON.stringify(home).slice(0, 120)}`);
    // With storage that cannot keep it, the memory copy goes too
    reset();
    const w = g.window as { localStorage: { setItem: (k: string, v: string) => void } };
    const orig = w.localStorage.setItem;
    w.localStorage.setItem = () => {
      throw new Error('blocked');
    };
    try {
      sky.ensureSkyTimes(7, NOON('2026-12-21'));
      await tick();
      gate = new Promise<void>(() => undefined);
      sky.refreshSkyTimes(7, NOON('2026-12-21'));
      assert(sky.readStoredSky() === null, 'the memory copy outlived the refresh');
    } finally {
      w.localStorage.setItem = orig;
      gate = null;
    }
  });

  await check('unknown-zone: an answer in a zone this device does not know is stored under the device\'s own day and asked once a day, said once', async () => {
    reset();
    const warnings: string[] = [];
    const quiet = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
    try {
      serve = () => ({ status: 200, body: { ...listFor('2026-12-21'), tz: 'Mars/Olympus_Mons' } });
      sky.ensureSkyTimes(7, NOON('2026-12-21'));
      await tick();
      sky.ensureSkyTimes(7, NOON('2026-12-21'));
      await tick();
      sky.ensureSkyTimes(7, NOON('2026-12-21') + 3_600_000);
      await tick();
    } finally {
      console.warn = quiet;
    }
    assert(callCount() === 1, `asked on every page: ${callCount()}`);
    assert(sky.readStoredSky()?.day === '2026-12-21', `stored: ${JSON.stringify(sky.readStoredSky())}`);
    const said = warnings.filter((w) => w.startsWith('[sky-times]') && /not known to this device/.test(w));
    assert(said.length === 1, `the warnings: ${JSON.stringify(warnings)}`);
  });

  await check('blocked-read: a storage that cannot be read is said once, and the times are kept in memory', async () => {
    reset();
    const w = g.window as { localStorage: { getItem: (k: string) => string | null } };
    const orig = w.localStorage.getItem;
    w.localStorage.getItem = () => {
      throw new Error('denied');
    };
    const warnings: string[] = [];
    const quiet = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));
    try {
      sky.ensureSkyTimes(7, NOON('2026-12-21'));
      await tick();
      sky.ensureSkyTimes(7, NOON('2026-12-21'));
      await tick();
      assert(sky.readStoredSky()?.day === '2026-12-21' && callCount() === 1, `kept in memory: ${callCount()} calls`);
    } finally {
      w.localStorage.getItem = orig;
      console.warn = quiet;
    }
    const said = warnings.filter((x) => x.startsWith('[sky-times]') && /cannot be read/.test(x));
    assert(said.length === 1, `the warnings: ${JSON.stringify(warnings)}`);
  });

  console.error = noQuiet;
  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})`);
  process.exit(failed ? 1 : 0);
}

void main();
