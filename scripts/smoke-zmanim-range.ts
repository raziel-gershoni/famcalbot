// Smoke test for the zmanim screen's request for a range of days (src/lib/calendar-view/zmanim-list.ts: fetchZmanimRange and
// isZmanimCountedDay). Spec: docs/superpowers/specs/2026-12-25-zmanim-levels-design.md §3.
//
// What it pins:
//   - the request: GET /api/zmanim with user_id, from and days (no date), the init data in the header and never in the URL,
//     no store and the session cookie along;
//   - an answer is ok only when it is { days } of exactly the days asked for, in order, each with the single form's whole
//     shape and its counts either null or whole (every instant one that parses, every length a finite number);
//   - every other outcome is failed, with the status or null for no answer, and nothing throws;
//   - a range that cannot be asked (not 1 to 14 days, not a yyyy-MM-dd day) is failed with no request;
//   - the console lines hold no place's name, no time and no init data.
//
// Pure: no database, Redis, network or env:
//   npx tsx scripts/smoke-zmanim-range.ts

import { fetchZmanimRange, isZmanimCountedDay, ZMANIM_RANGE_MAX_DAYS, type ZmanimCountedDay, type ZmanimDayCounts } from '../src/lib/calendar-view/zmanim-list';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const results: Array<{ name: string; ok: boolean; reason?: string }> = [];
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

const PLACE = 'Tel Aviv';
const INIT = 'query_id=AAE&user=%7B%22id%22%3A5550001%7D&hash=abc';

function dayAfter(from: string, n: number): string {
  const [y, m, d] = from.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function counts(o: Partial<ZmanimDayCounts> = {}): ZmanimDayCounts {
  return {
    start: '2026-12-25T04:30:00.000Z',
    end: '2026-12-25T14:50:00.000Z',
    hourMs: 3_100_000,
    mga: { start: '2026-12-25T03:18:00.000Z', end: '2026-12-25T16:02:00.000Z', hourMs: 3_800_000 },
    midday: '2026-12-25T09:40:00.000Z',
    midnight: '2026-12-26T01:10:00.000Z',
    heightCounted: true,
    inIsrael: true,
    ...o,
  };
}

function countedDay(day: string, o: Partial<ZmanimCountedDay> = {}): ZmanimCountedDay {
  return {
    day,
    tz: 'Asia/Jerusalem',
    community: 'sephardi',
    place: { source: 'saved', name: PLACE },
    rows: [
      { key: 'NETZ', opinion: null, at: `${day}T04:41:00.000Z` },
      { key: 'ALOT', opinion: null, at: null },
      { key: 'SHKIA', opinion: null, at: `${day}T14:41:00.000Z`, fast: 'ends' },
    ],
    hours: [{ opinion: 'gra', ms: 3_100_000 }, { opinion: 'mga', ms: null }],
    counts: counts(),
    ...o,
  };
}

const range = (from: string, n: number): ZmanimCountedDay[] => Array.from({ length: n }, (_, i) => countedDay(dayAfter(from, i)));

// ---- The fake network and window ----

const logs: string[] = [];
for (const level of ['log', 'warn', 'error'] as const) console[level] = (...args: unknown[]) => void logs.push(args.map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : show(a))).join(' '));
const calls: Array<{ url: string; init: Row }> = [];
let answer: () => Promise<Row> = async () => ({ status: 200, json: async () => ({ days: [] }) });
(globalThis as Row).fetch = async (url: string, init: Row) => {
  calls.push({ url, init });
  return answer();
};
(globalThis as Row).window = { Telegram: { WebApp: { initData: INIT } } };
const reply = (status: number, body: unknown): (() => Promise<Row>) => async () => ({ status, json: async () => body });

async function run(): Promise<void> {
  await check('the request: GET /api/zmanim with user_id, from and days and no date; the init data in the header and never in the URL; ok with the days in order', async () => {
    calls.length = 0;
    answer = reply(200, { days: range('2026-12-21', 14) });
    const out = await fetchZmanimRange(5550001, '2026-12-21', 14);
    assert(out.kind === 'ok' && out.days.length === 14 && out.days[0].day === '2026-12-21' && out.days[13].day === '2027-01-03', `ok: ${show(out).slice(0, 120)}`);
    const url = new URL(calls[0].url, 'https://zehayom.test');
    assert(url.pathname === '/api/zmanim' && url.searchParams.get('user_id') === '5550001' && url.searchParams.get('from') === '2026-12-21' && url.searchParams.get('days') === '14' && !url.searchParams.has('date'), calls[0].url);
    assert(!calls[0].url.includes('hash') && !calls[0].url.includes('query_id'), 'init data in the URL');
    assert(calls[0].init.method === 'GET' && calls[0].init.headers['X-Telegram-Init-Data'] === INIT && calls[0].init.cache === 'no-store' && calls[0].init.credentials === 'same-origin', `init ${show(calls[0].init)}`);
  });

  await check('one day and the limits of the range are asked; null counts (nothing to count from) are ok', async () => {
    answer = reply(200, { days: [countedDay('2026-12-25', { counts: null, place: null, rows: [], hours: [] })] });
    const one = await fetchZmanimRange(1, '2026-12-25', 1);
    assert(one.kind === 'ok' && one.days.length === 1 && one.days[0].counts === null, show(one).slice(0, 100));
    assert(ZMANIM_RANGE_MAX_DAYS === 14, 'the longest range');
    answer = reply(200, { days: [countedDay('2026-12-25', { counts: counts({ start: null, end: null, hourMs: null, mga: null, midday: null, midnight: null, heightCounted: false, inIsrael: false }) })] });
    const polar = await fetchZmanimRange(1, '2026-12-25', 1);
    assert(polar.kind === 'ok', `a day with no sun counts as ok: ${show(polar).slice(0, 100)}`);
  });

  await check('every other outcome is failed with its status, or null for no answer, and logged; nothing throws', async () => {
    logs.length = 0;
    const failed = (status: number | null) => show({ kind: 'failed', status });
    answer = reply(500, { error: 'internal_error' });
    assert(show(await fetchZmanimRange(1, '2026-12-25', 3)) === failed(500), 'a 500');
    answer = reply(401, { error: 'Unauthorized' });
    assert(show(await fetchZmanimRange(1, '2026-12-25', 3)) === failed(401), 'a 401');
    answer = reply(400, { error: 'bad_request' });
    assert(show(await fetchZmanimRange(1, '2026-12-25', 3)) === failed(400), 'a 400');
    answer = async () => ({ status: 502, json: async () => { throw new SyntaxError('not json'); } });
    assert(show(await fetchZmanimRange(1, '2026-12-25', 3)) === failed(502), 'not JSON');
    answer = async () => { throw new TypeError('Failed to fetch'); };
    assert(show(await fetchZmanimRange(1, '2026-12-25', 3)) === failed(null), 'no answer');
    answer = reply(200, { day: '2026-12-25' });
    assert(show(await fetchZmanimRange(1, '2026-12-25', 3)) === failed(200), 'the single form is not a range');
    answer = reply(200, null);
    assert(show(await fetchZmanimRange(1, '2026-12-25', 3)) === failed(200), 'null');
    assert(logs.length >= 7 && logs.every((l) => l.startsWith('[zmanim-list]')), `logged: ${show(logs)}`);
  });

  await check('the days must be the ones asked for, in order: a short or long answer, a skipped, repeated, shifted or swapped day is failed', async () => {
    const ask = async (days: unknown) => {
      answer = reply(200, { days });
      return show(await fetchZmanimRange(1, '2026-12-25', 4));
    };
    const failed = show({ kind: 'failed', status: 200 });
    const good = range('2026-12-25', 4);
    assert((await ask(good)).startsWith('{"kind":"ok"'), 'the right days');
    assert((await ask(good.slice(0, 3))) === failed, 'a day short');
    assert((await ask([...good, countedDay('2026-12-29')])) === failed, 'a day over');
    assert((await ask([good[0], good[2], good[1], good[3]])) === failed, 'swapped');
    assert((await ask([good[0], good[1], good[1], good[3]])) === failed, 'repeated');
    assert((await ask(range('2026-12-26', 4))) === failed, 'shifted a day');
    assert((await ask('2026-12-25')) === failed, 'not a list');
    assert((await ask([...good.slice(0, 3), null])) === failed, 'a null day');
  });

  await check('a day of a range has the single form whole and its counts null or whole: each missing, mistyped or unparseable field is failed', async () => {
    const day = countedDay('2026-12-25');
    assert(isZmanimCountedDay(day), 'the whole day');
    assert(isZmanimCountedDay({ ...day, counts: null }), 'null counts');
    assert(!isZmanimCountedDay({ ...day, counts: undefined }), 'counts missing');
    const { counts: _omitted, ...bare } = day;
    assert(!isZmanimCountedDay(bare), 'no counts key');
    const wrong = (patch: Partial<ZmanimDayCounts> | Row) => !isZmanimCountedDay({ ...day, counts: { ...counts(), ...patch } });
    assert(wrong({ start: 5 }) && wrong({ end: undefined }) && wrong({ start: 'tomorrow' }) && wrong({ end: '' }), 'the day\'s start and end');
    assert(wrong({ hourMs: '3100000' }) && wrong({ hourMs: Number.NaN }) && wrong({ hourMs: Infinity }) && wrong({ hourMs: undefined }), 'the hour');
    assert(wrong({ midday: 1 }) && wrong({ midnight: 'x' }) && wrong({ midday: undefined }) && wrong({ midnight: undefined }), 'midday and midnight');
    assert(wrong({ heightCounted: 1 }) && wrong({ inIsrael: 'yes' }) && wrong({ heightCounted: undefined }) && wrong({ inIsrael: undefined }), 'the flags');
    assert(wrong({ mga: undefined }) && wrong({ mga: {} }) && wrong({ mga: { start: null, end: null } }) && wrong({ mga: { start: 'x', end: null, hourMs: null } }) && wrong({ mga: { start: null, end: null, hourMs: '5' } }), 'the Magen Avraham');
    assert(!wrong({ mga: { start: null, end: null, hourMs: null } }) && !wrong({ mga: null }), 'his day may have no instants, and may not be (Chabad)');
    assert(!isZmanimCountedDay({ ...day, rows: [{ key: 'NETZ', opinion: null, at: 'noon' }] }), 'a row\'s time that does not parse');
    assert(!isZmanimCountedDay({ ...day, tz: 5 }) && !isZmanimCountedDay({ ...day, community: 'other' }) && !isZmanimCountedDay({ ...day, hours: [{ opinion: 'x', ms: 1 }] }), 'the single form\'s fields');
    assert(isZmanimCountedDay({ ...day, place: { source: 'zone' } }) && isZmanimCountedDay({ ...day, place: { source: 'city', slug: 'haifa' } }), 'the other kinds of place');
    for (const place of [{ source: 'city' }, { source: 'city', slug: '' }, { source: 'city', slug: 5 }, { source: 'city', name: 'Haifa' }, { source: 'saved', slug: 'haifa' }, { source: 'town', slug: 'haifa' }, {}]) assert(!isZmanimCountedDay({ ...day, place }), `a place of no kind: ${show(place)}`);
    assert(!isZmanimCountedDay(null) && !isZmanimCountedDay([]) && !isZmanimCountedDay('2026-12-25'), 'not an object');
    // And inside an answer
    answer = reply(200, { days: [{ ...day, counts: { ...counts(), hourMs: 'long' } }] });
    assert(show(await fetchZmanimRange(1, '2026-12-25', 1)) === show({ kind: 'failed', status: 200 }), 'a bad count fails the whole answer');
  });

  await check('a range that cannot be asked is failed with no request: not 1 to 14 whole days, not a yyyy-MM-dd day', async () => {
    calls.length = 0;
    logs.length = 0;
    for (const [from, n] of [['2026-12-25', 0], ['2026-12-25', 15], ['2026-12-25', 1.5], ['2026-12-25', -1], ['2026-12-25', Number.NaN], ['2026-12-32', 3], ['2026-12-25T00:00', 3], ['', 3], ['25/12/2026', 3]] as const) {
      assert(show(await fetchZmanimRange(1, from, n)) === show({ kind: 'failed', status: null }), `${from} ${n}`);
    }
    assert(calls.length === 0, `requests: ${calls.length}`);
    assert(logs.length === 9 && logs.every((l) => l.startsWith('[zmanim-list]')), `logged: ${show(logs)}`);
  });

  await check('the console lines hold no place\'s name, no time of day and no init data', async () => {
    logs.length = 0;
    const times = /\d{2}:\d{2}/;
    answer = reply(200, { days: [{ ...countedDay('2026-12-25'), counts: { ...counts(), start: 'x' } }] });
    await fetchZmanimRange(5550001, '2026-12-25', 1);
    answer = reply(500, { error: 'x', place: PLACE });
    await fetchZmanimRange(5550001, '2026-12-25', 1);
    answer = async () => { throw new TypeError('Failed to fetch'); };
    await fetchZmanimRange(5550001, '2026-12-25', 1);
    assert(logs.length >= 3, `logged: ${show(logs)}`);
    for (const line of logs) assert(!line.includes(PLACE) && !times.test(line) && !line.includes('hash=abc') && !line.includes('query_id'), `a line holds data: ${line}`);
  });

  let failed = 0;
  for (const r of results) {
    console.info(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.info(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

void run();
