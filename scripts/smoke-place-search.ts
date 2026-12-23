// Smoke test for the one place search (src/lib/place-search.ts; spec docs/superpowers/specs/2026-12-23-cleanup-batch-design.md
// §1). OpenStreetMap's search ranks the river Dnieper before the city of Dnipro, and all four lookups took the first hit,
// so a person in Dnipro got the river's middle: Belarus's weather, zone and sunset.
//
//  - P1 the four lookups (resolveLocation, geocodeLocation, getLocalizedLocationName and the check in Settings) find the
//    city, each with one request of the same shape, our User-Agent and no time limit of our own.
//  - P2 the real answers of 2026-12-23 (scripts/fixtures/nominatim-places.json): the city for Dnipro's three spellings
//    that rank the river first; the first hit for its Hebrew name, a street address, a neighbourhood and a city.
//  - P3 the first hit stands unless it is water or a height AND a town is among the hits.
//  - P4 a failure is retried by the shared loop at Nominatim's pace, logged by its kind, never with the place's name; a
//    refusal is not asked again; a localized name that fails is logged and falls back to the typed one.
//  - P5 no other file of the app asks Nominatim's search, and none puts a time limit on it.
//
// The real modules and the real route run; the network, the waits, the auth, Redis and error capture are faked. No
// network, no DB. Run with the fake env (never the real one), from the repo root, as scripts/ci-smokes.sh does.

import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const FIXTURES = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/nominatim-places.json'), 'utf8')) as Record<string, Row[]>;

const results: { name: string; ok: boolean; reason?: string }[] = [];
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
const show = (v: unknown) => JSON.stringify(v);

// A check that never settles would let Node drain its event loop and exit 0 in silence: that must read as a failure.
let reported = false;
process.on('exit', () => {
  if (!reported) {
    console.error('FAIL  the smoke ended before its checks did (a promise that never settled)');
    process.exitCode = 1;
  }
});

// ---- Boundaries ----

const asked: { url: URL; headers: Row; signal: unknown }[] = [];
const json = (body: unknown, status = 200, headers: Row = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
let answer: (n: number) => Response = () => json([]);
globalThis.fetch = (async (input: unknown, init: RequestInit = {}) => {
  const url = new URL(String(input));
  asked.push({ url, headers: Object.fromEntries(new Headers(init.headers).entries()), signal: init.signal });
  if (url.host !== 'nominatim.openstreetmap.org') throw new Error(`an unexpected request: ${url.host}`);
  return answer(asked.length);
}) as typeof fetch;

const captured: { context: string; message: string }[] = [];
const stubs: Record<string, object> = {
  [`${SRC}/utils/redis.ts`]: { redis: { get: async () => null, set: async () => 'OK', del: async () => 0 } },
  [`${SRC}/services/calendar.ts`]: { getUserCalendarTimezone: async () => null },
  [`${SRC}/lib/api-auth.ts`]: { verifyUserAuth: async () => ({ success: true, user: { id: 7 }, via: 'telegram' }) },
  [`${SRC}/lib/rate-limit.ts`]: { generalRateLimiter: {} },
  [`${SRC}/lib/error-capture.ts`]: {
    captureError: (e: unknown, context: string) => void captured.push({ context, message: e instanceof Error ? `${e.message}\n${e.stack}\n${String(e.cause)}` : String(e) }),
    captureWarning: (message: string, context: string) => void captured.push({ context, message }),
    captureInfo: () => undefined,
  },
};
const ModuleInternals = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _resolveFilename: (request: string, parent: unknown, isMain: boolean) => string;
};
const realLoad = ModuleInternals._load;
ModuleInternals._load = function (request, parent, isMain) {
  let resolved = request;
  try {
    resolved = ModuleInternals._resolveFilename(request, parent, isMain);
  } catch {
    // An unresolvable request goes to the real loader, which says why
  }
  return stubs[resolved] ?? realLoad.call(this, request, parent, isMain);
};

const logs: string[] = [];
const CONSOLE = { log: console.log, info: console.info, warn: console.warn, error: console.error };
async function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const take = (...args: unknown[]) => void logs.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}\n${a.stack}\n${String(a.cause)}` : String(a))).join(' '));
  Object.assign(console, { log: take, info: take, warn: take, error: take });
  try {
    return await fn();
  } finally {
    Object.assign(console, CONSOLE);
  }
}

const waits: number[] = [];
/** Read through a function: TypeScript would keep a length an earlier assert compared. */
const nAsked = () => asked.length;
const CITY = { lat: 48.4680221, lon: 35.0417711 };

async function main() {
  const { POST } = await import('../app/api/location/check/route');
  const { NextRequest } = await import('next/server');
  const { resolveLocation } = await import('../src/lib/timezone');
  const { geocodeLocation, getLocalizedLocationName, clearGeocodeCache } = await import('../src/services/weather/geocoding');
  const { __useRetryForTests } = await import('../src/utils/fetch-retry');
  const { BRAND_NAME, APP_ORIGIN } = await import('../src/config/brand');
  const picker = async () => ((await import('../src/lib/place-search')) as { pickPlace: (hits: unknown) => Row | null }).pickPlace;

  __useRetryForTests({ sleep: async (ms) => void waits.push(ms), random: () => 0 });
  const reset = () => {
    asked.length = 0;
    logs.length = 0;
    captured.length = 0;
    waits.length = 0;
    answer = () => json([]);
    clearGeocodeCache();
  };
  const settingsCheck = async (place: string) => {
    const response = await POST(new NextRequest('https://app.test/api/location/check?user_id=7', { method: 'POST', body: JSON.stringify({ initData: 'x', place }) }));
    return ((await response.json()) as Row).check as Row;
  };

  await check('P1 the four lookups find the city of Dnipro, not the river that OpenStreetMap ranks first: one request each, of one shape, with our User-Agent and no time limit of our own', async () => {
    const river: Row[] = FIXTURES.Dnipro.map((hit) => (hit.addresstype === 'city'
      ? { ...hit, display_name: 'Dnipro, Ukraine', address: { city: 'Dnipro', country: 'Ukraine' }, extratags: { wikidata: 'Q48256' }, boundingbox: ['48.35', '48.57', '34.74', '35.24'] }
      : { ...hit, display_name: 'Dnieper, Belarus', address: { river: 'Dnieper', country: 'Belarus' }, extratags: { wikidata: 'Q40855' }, boundingbox: ['46.4', '55.8', '30.0', '35.1'] }));
    assert(river[0].class === 'waterway', 'the fixture no longer ranks the river first');
    const sent: ({ name: string; language: string | undefined } & (typeof asked)[number])[] = [];
    const ask = async <T>(name: string, language: string | undefined, fn: () => Promise<T>): Promise<T> => {
      reset();
      answer = () => json(river);
      const got = await quietly(fn);
      assert(asked.length === 1, `${name}: ${asked.length} requests`);
      sent.push({ name, language, ...asked[0] });
      return got;
    };
    const saved = await ask('resolveLocation', undefined, () => resolveLocation('Dnipro'));
    assert(saved?.latitude === CITY.lat && saved.longitude === CITY.lon && saved.timezone === 'Europe/Kyiv', `resolveLocation: ${show(saved)}`);
    assert(saved.wikidata === 'Q48256' && saved.boundingBox?.[0] === 48.35, `the tags and the box are not the city's: ${show(saved)}`);
    const geo = await ask('geocodeLocation', undefined, () => geocodeLocation('Dnipro'));
    assert(geo.latitude === CITY.lat && geo.longitude === CITY.lon && geo.timezone === 'Europe/Kyiv', `geocodeLocation: ${show(geo)}`);
    const name = await ask('getLocalizedLocationName', 'ru', () => getLocalizedLocationName('Dnipro', 'ru'));
    assert(name === 'Dnipro, Ukraine', `getLocalizedLocationName: ${name}`);
    const checked = await ask('the check', 'en', () => settingsCheck('Dnipro'));
    assert(show(checked) === show({ kind: 'valid', normalized: 'Dnipro' }), `the check: ${show(checked)}`);
    for (const { name: who, language, headers, signal } of sent) {
      assert(headers['user-agent'] === `${BRAND_NAME}/1.0 (+${APP_ORIGIN})`, `${who}: the User-Agent ${headers['user-agent']}`);
      assert(headers['accept-language'] === language, `${who}: the language ${headers['accept-language']}`);
      assert(signal === undefined || signal === null, `${who}: the request carries a signal of our own (a time limit)`);
    }
    const shapes = sent.map(({ url }) => url.toString());
    assert(new Set(shapes).size === 1, `the four ask differently, so they can find different places: ${show(shapes)}`);
    const q = new URL(shapes[0]).searchParams;
    assert(q.get('q') === 'Dnipro' && q.get('format') === 'json' && q.get('limit') === '10' && q.get('addressdetails') === '1' && q.get('extratags') === '1', `the request ${shapes[0]}`);
  });

  await check('P2 the real answers: the city for "Dnipro", "Днепр" and "Дніпро", where a river comes first; the first hit, unmoved, for "דניפרו", a street address, a neighbourhood and a city', async () => {
    const pickPlace = await picker();
    for (const typed of ['Dnipro', 'Днепр', 'Дніпро']) {
      assert(FIXTURES[typed][0].class === 'waterway', `${typed}: the fixture's first hit is no river`);
      const got = pickPlace(FIXTURES[typed]);
      assert(got?.addresstype === 'city' && Number(got.lat) === CITY.lat, `${typed}: ${show(got)}`);
    }
    for (const typed of ['דניפרו', '10 Downing Street, London', 'Florentin, Tel Aviv', 'Haifa']) {
      assert(FIXTURES[typed].length > 0 && pickPlace(FIXTURES[typed]) === FIXTURES[typed][0], `${typed} moved: ${show(pickPlace(FIXTURES[typed]))}`);
    }
  });

  await check('P3 the first hit stands unless it is water or a height and a town is among the hits: a river with no town, a street, a suburb, a region, a valley or an island before a town stay; a lake and a mountain give the town, the first of several', async () => {
    const pickPlace = await picker();
    const hit = (cls: string, type: string, addresstype = type): Row => ({ class: cls, type, addresstype });
    const town = hit('place', 'town');
    const boundaryCity = hit('boundary', 'administrative', 'city');
    for (const first of [hit('waterway', 'river'), hit('waterway', 'stream'), hit('natural', 'water'), hit('natural', 'peak'), hit('natural', 'mountain_range')]) {
      assert(pickPlace([first, hit('highway', 'residential', 'road'), town, boundaryCity]) === town, `${first.type} before a town: ${show(pickPlace([first, town]))}`);
      assert(pickPlace([first, boundaryCity, town]) === boundaryCity, `${first.type} before a city mapped as a boundary`);
      assert(pickPlace([first]) === first, `${first.type} alone`);
      for (const other of [hit('highway', 'residential', 'road'), hit('boundary', 'administrative', 'state'), hit('tourism', 'hotel'), hit('waterway', 'river')]) {
        assert(pickPlace([first, other]) === first, `${first.type} with no town, only a ${other.addresstype}, moved`);
      }
    }
    for (const first of [hit('building', 'yes', 'building'), hit('highway', 'residential', 'road'), hit('place', 'suburb'), hit('place', 'neighbourhood'), hit('place', 'island'), hit('boundary', 'administrative', 'state'), hit('natural', 'valley'), hit('natural', 'peninsula'), hit('leisure', 'park')]) {
      assert(pickPlace([first, town]) === first, `a ${first.addresstype} before a town moved`);
    }
    for (const none of [[], null, undefined, {}, 'x', [null], [3]]) assert(pickPlace(none) === null, `${show(none)}: ${show(pickPlace(none))}`);
  });

  await check('P4 a failure is retried by the shared loop, at least 1.1 s apart (Nominatim allows one request a second), then logged by its kind and never with the place\'s name; a refusal is not asked again; an answer cut off is asked again', async () => {
    const PLACE = 'Qwertyland Secretville';
    const leak = () => [...logs, ...captured.map((c) => c.message)].filter((l) => /Qwerty|Secretville/i.test(l));
    const failures: [string, () => Response, number, RegExp][] = [
      ['503', () => json({}, 503), 4, /HTTP 503/],
      ['403', () => json({}, 403), 1, /HTTP 403/],
      ['no answer', () => { throw Object.assign(new TypeError(`fetch failed for q=${encodeURIComponent(PLACE)} (${PLACE})`), { cause: Object.assign(new Error(PLACE), { code: 'ECONNRESET' }) }); }, 4, /TypeError.*ECONNRESET/],
      ['a body cut off', () => new Response(`[{"display_name":"${PLACE}`, { status: 200 }), 4, /unreadable answer/],
      ['no list', () => json({ error: PLACE }), 4, /unreadable answer/],
    ];
    const lookups: [string, () => Promise<unknown>, (got: unknown) => boolean][] = [
      ['resolveLocation', () => resolveLocation(PLACE), (got) => got === null],
      ['geocodeLocation', () => geocodeLocation(PLACE).catch((e: Error) => `threw ${e.message}\n${e.stack}\n${String(e.cause)}`), (got) => String(got).startsWith('threw') && !/Qwerty|Secretville/.test(String(got))],
      ['getLocalizedLocationName', () => getLocalizedLocationName(PLACE, 'ru'), (got) => got === PLACE],
      ['the check', () => settingsCheck(PLACE), (got) => show(got) === show({ kind: 'failed' })],
    ];
    for (const [why, how, requests, kind] of failures) {
      for (const [who, ask, right] of lookups) {
        reset();
        answer = how;
        const got = await quietly(ask);
        assert(right(got), `${who}, ${why}: ${show(got)}`);
        assert(asked.length === requests, `${who}, ${why}: ${asked.length} requests, not ${requests}`);
        assert(waits.length === requests - 1 && waits.every((ms) => ms >= 1100), `${who}, ${why}: the waits ${show(waits)}`);
        // The retries' own lines (the loop's) are not the answer to "why did it fail": the caller says it once more
        const said = [...logs.filter((l) => !/retry \d of/.test(l)), ...captured.map((c) => c.message)];
        assert(said.some((l) => kind.test(l)), `${who}, ${why}: no line says why: ${show(said)}`);
        assert(leak().length === 0, `${who}, ${why}: the place is in a log or in Sentry: ${show(leak())}`);
      }
    }
    reset();
    answer = (n) => (n === 1 ? new Response('[{"lat":"48.4', { status: 200 }) : json(FIXTURES.Dnipro));
    assert((await quietly(() => resolveLocation('Dnipro')))?.latitude === CITY.lat && asked.length === 2, `after a cut-off answer: ${asked.length} requests`);
    reset();
    await quietly(() => getLocalizedLocationName(PLACE, 'ru'));
    assert(nAsked() === 1 && logs.some((l) => l.includes('no such place')) && captured.length === 0 && leak().length === 0, `a name not found: ${show(logs)}`);
  });

  await check('P5 the search is asked in one file only, and nothing there or in its callers sets a time limit or sleeps', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry.name)) files.push(full);
      }
    };
    for (const dir of ['src', 'app', 'components']) walk(path.join(ROOT, dir));
    assert(files.length > 300, `only ${files.length} files scanned`);
    const asking = files.filter((f) => /nominatim\.openstreetmap\.org\/search/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f));
    assert(show(asking) === show(['src/lib/place-search.ts']), `asked in ${show(asking)}`);
    for (const file of ['src/lib/place-search.ts', 'src/services/weather/geocoding.ts', 'app/api/location/check/route.ts']) {
      assert(!/AbortSignal|AbortController|setTimeout|FamilyCalendarBot/.test(fs.readFileSync(path.join(ROOT, file), 'utf8')), `${file} has a time limit, a sleep or the old name`);
    }
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  reported = true;
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
