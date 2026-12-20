// Heights abroad (spec docs/superpowers/specs/2026-12-20-heights-abroad-design.md §5, §8, §9): the rule a place outside
// Israel gets its height by (OpenStreetMap's ele, else Wikidata's P2044, else the Copernicus GLO-90 pixel at the town's
// point, else none) and the map reader. No network: fetch is faked, the retry loop's waits are skipped.
//
//   npx tsx scripts/smoke-heights-abroad.ts

import Module from 'node:module';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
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

let reported = false;
process.on('exit', () => {
  if (!reported) {
    console.error('FAIL  the smoke ended before its checks did (a promise that never settled)');
    process.exitCode = 1;
  }
});

// ---- Stubs: error capture recorded, fetch faked ----

type Row = Record<string, unknown>;
const internals = Module as unknown as { _cache: Record<string, unknown> };
function stub(rel: string, exports: Row): void {
  const filename = path.join(ROOT, rel);
  const mod = new (Module as unknown as new (id: string) => Row)(filename);
  Object.assign(mod, { filename, loaded: true, exports });
  internals._cache[filename] = mod;
}

const captured: { context: string; message: string; extra: unknown; severity: unknown }[] = [];
stub('src/lib/error-capture.ts', {
  captureError: (error: unknown, context: string, extra?: unknown, severity?: unknown) => { captured.push({ context, message: error instanceof Error ? error.message : String(error), extra, severity }); },
  captureWarning: (message: string, context: string, extra?: unknown) => { captured.push({ context, message, extra, severity: 'warning' }); },
  captureInfo: (message: string, context: string, extra?: unknown) => { captured.push({ context, message, extra, severity: 'info' }); },
});

const requests: { url: string; headers: Record<string, string> }[] = [];
/** Every URL the run asked, never cleared: Sentry keeps a breadcrumb of each outgoing request. */
const everyUrl: string[] = [];
let serve: (url: string, headers: Record<string, string>) => Response | Error = () => new Error('no scenario');
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const headers = Object.fromEntries(new Headers(init?.headers).entries());
  requests.push({ url: String(input), headers });
  everyUrl.push(String(input));
  const answer = serve(String(input), headers);
  if (answer instanceof Error) throw answer;
  return answer;
}) as typeof fetch;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Every console line the run printed (the retry loop's included), to scan for a place. */
const lines: string[] = [];
for (const level of ['log', 'info', 'warn', 'error'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    lines.push(args.map(a => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : show(a))).join(' '));
    if (process.env.SMOKE_VERBOSE) original(...args);
  };
}

type Coordinates = { latitude: number; longitude: number };
type World = {
  glo90TileName: (point: Coordinates) => string;
  pixelOf: (grid: { originX: number; originY: number; resolutionX: number; resolutionY: number; width: number; height: number }, point: Coordinates) => { x: number; y: number };
  heightAtPoint: (point: Coordinates) => Promise<number | null>;
};
type AbroadResult = { metres: number | null; source: 'osm' | 'wikidata' | 'copernicus' | null; failed: boolean };
type Abroad = {
  readOsmEle: (raw: unknown) => number | null;
  readWikidataElevation: (body: unknown) => number | null;
  abroadHeight: (found: Coordinates & { ele?: string | null; wikidata?: string | null }, userId: number | null) => Promise<AbroadResult>;
};

// New York's GeoNames point; Q60 is New York City.
const NY = { latitude: 40.7143, longitude: -74.006 };
const claim = (amount: string, unit: string, rank = 'normal', snaktype = 'value') => ({ rank, mainsnak: { snaktype, datavalue: { value: { amount, unit: `http://www.wikidata.org/entity/${unit}` } } } });
const claims = (...list: unknown[]) => ({ claims: { P2044: list } });

async function main(): Promise<void> {
  const retry = require('../src/utils/fetch-retry') as { __useRetryForTests: (seam: Row | null) => void }; // eslint-disable-line @typescript-eslint/no-require-imports
  retry.__useRetryForTests({ sleep: async () => {}, random: () => 0.5 });

  // ============ The map reader (the real module) ============
  const world = require('../src/services/zmanim/world-heights') as World; // eslint-disable-line @typescript-eslint/no-require-imports
  const geotiffLoaded = () => Object.keys(require.cache).some(file => file.includes(`${path.sep}node_modules${path.sep}geotiff${path.sep}`));

  await check('the map library (geotiff) loads on the first map read, not with the module: the pause, the clock and the summaries import this file, and a library that cannot load is then one failed map step', () => {
    assert(!geotiffLoaded(), 'geotiff was loaded with world-heights');
  });

  await check('the GLO-90 tile of a point: whole degrees down, N/S and E/W, two and three digits (New York is in W075, Rio in S23 W044)', () => {
    const name = world.glo90TileName;
    assert(name(NY) === 'Copernicus_DSM_COG_30_N40_00_W075_00_DEM', `New York: ${name(NY)}`);
    assert(name({ latitude: -22.9068, longitude: -43.1729 }) === 'Copernicus_DSM_COG_30_S23_00_W044_00_DEM', `Rio: ${name({ latitude: -22.9068, longitude: -43.1729 })}`);
    assert(name({ latitude: 0.5, longitude: 0.5 }) === 'Copernicus_DSM_COG_30_N00_00_E000_00_DEM', 'the equator and Greenwich');
    assert(name({ latitude: 55.752, longitude: 37.6178 }) === 'Copernicus_DSM_COG_30_N55_00_E037_00_DEM', 'Moscow');
    assert(name({ latitude: -33.8688, longitude: 151.2093 }) === 'Copernicus_DSM_COG_30_S34_00_E151_00_DEM', 'Sydney');
  });

  await check('the pixel that holds a point: counted from the tile\'s top-left corner, clamped to the tile (New York: column 1192, row 342 of W075 at 3 arc-seconds)', () => {
    const grid = { originX: -75, originY: 41, resolutionX: 1 / 1200, resolutionY: -1 / 1200, width: 1200, height: 1200 };
    assert(show(world.pixelOf(grid, NY)) === show({ x: 1192, y: 342 }), `New York: ${show(world.pixelOf(grid, NY))}`);
    assert(show(world.pixelOf(grid, { latitude: 41, longitude: -75 })) === show({ x: 0, y: 0 }), 'the top-left corner');
    assert(show(world.pixelOf(grid, { latitude: 40, longitude: -74 })) === show({ x: 1199, y: 1199 }), 'the far corner is clamped into the tile');
    // A pixel edge: 40.75 is 300 rows down exactly, and the point is in the row that edge opens, whatever the float makes of it.
    assert(world.pixelOf(grid, { latitude: 40.75, longitude: -74.5 }).y === 300, `an edge: ${show(world.pixelOf(grid, { latitude: 40.75, longitude: -74.5 }))}`);
  });

  await check('a tile the bucket does not have (404: all sea) is no height, asked once, with our User-Agent, nothing captured', async () => {
    requests.length = 0;
    captured.length = 0;
    serve = () => new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 });
    const metres = await world.heightAtPoint(NY);
    assert(metres === null, `got ${show(metres)}`);
    assert(requests.length === 1, `${requests.length} requests`);
    assert(requests[0].url === 'https://copernicus-dem-90m.s3.amazonaws.com/Copernicus_DSM_COG_30_N40_00_W075_00_DEM/Copernicus_DSM_COG_30_N40_00_W075_00_DEM.tif', requests[0].url);
    assert(requests[0].headers['user-agent'] === 'ZeHayom/1.0 (+https://zehayom.app)', `user agent ${show(requests[0].headers)}`);
    assert(/^bytes=\d+-\d+$/.test(requests[0].headers.range ?? ''), `a range request: ${show(requests[0].headers)}`);
    assert(captured.length === 0, `captured ${show(captured)}`);
  });

  await check('a bucket that keeps failing (5xx) is tried 4 times through the retry loop and then throws: the caller logs it', async () => {
    requests.length = 0;
    serve = () => new Response('slow down', { status: 503 });
    let thrown: unknown;
    await world.heightAtPoint(NY).catch(error => { thrown = error; });
    assert(thrown instanceof Error, `threw ${show(thrown)}`);
    assert(requests.length === 4, `${requests.length} requests`);
  });

  await check('a refusal other than 404 (403) is a failure, not "no tile": it throws at once', async () => {
    requests.length = 0;
    serve = () => new Response('denied', { status: 403 });
    let thrown: unknown;
    await world.heightAtPoint(NY).catch(error => { thrown = error; });
    assert(thrown instanceof Error && requests.length === 1, `threw ${show(String(thrown))} after ${requests.length} requests`);
  });

  // ============ The rule (the map step stubbed) ============
  let mapAnswer: () => Promise<number | null> = async () => 51;
  const mapCalls: Coordinates[] = [];
  stub('src/services/zmanim/world-heights.ts', {
    ...world,
    heightAtPoint: (point: Coordinates) => {
      mapCalls.push(point);
      return mapAnswer();
    },
  });
  delete internals._cache[path.join(ROOT, 'src/services/zmanim/abroad-height.ts')];
  const abroad = require('../src/services/zmanim/abroad-height') as Abroad; // eslint-disable-line @typescript-eslint/no-require-imports

  await check('OpenStreetMap\'s ele: a number of metres, with or without "m"; feet, lists, separators, text and the absurd are none', () => {
    const table: Array<[unknown, number | null]> = [
      ['10', 10], ['10 m', 10], [' 12.6m ', 13], ['-2', -2], ['0', 0], [10, 10],
      ['33 ft', null], ["33'", null], ['1,234', null], ['100;120', null], ['about 100', null], ['', null], ['9500', null], ['-600', null], [null, null], [undefined, null], [{}, null],
    ];
    for (const [raw, expected] of table) assert(abroad.readOsmEle(raw) === expected, `${show(raw)}: ${show(abroad.readOsmEle(raw))}, expected ${show(expected)}`);
  });

  await check('Wikidata\'s P2044: the preferred statement, else the first normal one; metres as they are, feet converted, other units, deprecated and no-value statements skipped', () => {
    const read = abroad.readWikidataElevation;
    assert(read(claims(claim('+10', 'Q11573'))) === 10, 'metres');
    assert(read(claims(claim('+33', 'Q3710'))) === 10, `feet: ${read(claims(claim('+33', 'Q3710')))}`);
    assert(read(claims(claim('+25', 'Q11573'), claim('+40', 'Q11573', 'preferred'))) === 40, 'the preferred one');
    assert(read(claims(claim('+25', 'Q11573', 'deprecated'), claim('+30', 'Q11573'))) === 30, 'a deprecated one is skipped');
    assert(read(claims(claim('+25', 'Q11573', 'normal', 'novalue'), claim('+31', 'Q11573'))) === 31, 'a no-value statement is skipped');
    assert(read(claims(claim('+25', 'Q828224'))) === null, 'kilometres are not read');
    assert(read(claims(claim('+9500', 'Q11573'))) === null, 'out of range');
    assert(read(claims(claim('-2', 'Q11573'))) === -2, 'below sea level');
    assert(read({ claims: {} }) === null && read({}) === null && read(null) === null && read('<html>') === null, 'no statement');
  });

  const reset = () => {
    requests.length = 0;
    captured.length = 0;
    mapCalls.length = 0;
    mapAnswer = async () => 51;
    serve = () => new Error('no scenario');
  };

  await check('OSM\'s ele wins: no Wikidata call and no map read', async () => {
    reset();
    const out = await abroad.abroadHeight({ ...NY, ele: '10', wikidata: 'Q60' }, 7);
    assert(show(out) === show({ metres: 10, source: 'osm', failed: false }), show(out));
    assert(requests.length === 0 && mapCalls.length === 0, `${requests.length} requests, ${mapCalls.length} map reads`);
  });

  await check('no usable ele: Wikidata\'s P2044 of the object\'s id, one GET of that property only, with our User-Agent; no map read', async () => {
    reset();
    serve = () => json(claims(claim('+25', 'Q11573')));
    const out = await abroad.abroadHeight({ ...NY, ele: '33 ft', wikidata: 'Q60' }, 7);
    assert(show(out) === show({ metres: 25, source: 'wikidata', failed: false }), show(out));
    assert(requests.length === 1 && mapCalls.length === 0, `${requests.length} requests, ${mapCalls.length} map reads`);
    const url = new URL(requests[0].url);
    assert(url.host === 'www.wikidata.org' && url.searchParams.get('action') === 'wbgetclaims' && url.searchParams.get('entity') === 'Q60' && url.searchParams.get('property') === 'P2044', requests[0].url);
    assert(requests[0].headers['user-agent'] === 'ZeHayom/1.0 (+https://zehayom.app)', show(requests[0].headers));
  });

  await check('no official height (no ele, no id, an id that is no Q-number, or no P2044): the map at the town\'s own point', async () => {
    const cases: Array<Coordinates & { ele?: string | null; wikidata?: string | null }> = [{ ...NY }, { ...NY, ele: null, wikidata: null }, { ...NY, wikidata: 'Q60; DROP' }, { ...NY, wikidata: 'Q60' }];
    for (const found of cases) {
      reset();
      serve = () => json({ claims: {} });
      const out = await abroad.abroadHeight(found, 7);
      assert(show(out) === show({ metres: 51, source: 'copernicus', failed: false }), `${show(found)}: ${show(out)}`);
      assert(show(mapCalls) === show([{ latitude: NY.latitude, longitude: NY.longitude }]), `map read ${show(mapCalls)}`);
      assert(requests.length === (found.wikidata === 'Q60' ? 1 : 0), `${show(found)}: ${requests.length} requests`);
    }
  });

  await check('Wikidata failing (5xx through the retries) moves on to the map: a height from the map is no failure, and the failure is captured by step and kind', async () => {
    reset();
    serve = () => new Response('busy', { status: 503 });
    const out = await abroad.abroadHeight({ ...NY, wikidata: 'Q60' }, 7);
    assert(show(out) === show({ metres: 51, source: 'copernicus', failed: false }), show(out));
    assert(requests.length === 4, `${requests.length} Wikidata requests`);
    assert(captured.length === 1 && captured[0].context === 'zmanim-elevation' && show(captured[0].extra).includes('"step":"wikidata"') && show(captured[0].extra).includes('"user_id":7'), show(captured));
  });

  await check('a map with no height there (sea, no tile, or outside -500..9000 m) after no official height: none, and no failure (nothing to retry)', async () => {
    reset();
    mapAnswer = async () => null;
    const out = await abroad.abroadHeight({ ...NY }, 7);
    assert(show(out) === show({ metres: null, source: null, failed: false }), show(out));
    assert(captured.length === 0, show(captured));
    // The one range rule at every step (-500..9000 m): a map value outside it is none too, and a whole metre inside it.
    for (const [value, want] of [[9500, null], [-700, null], [8999.6, 9000]] as [number, number | null][]) {
      mapAnswer = async () => value;
      const got = await abroad.abroadHeight({ ...NY }, 7);
      assert(got.metres === want && got.failed === false, `the map's ${value}: ${show(got)}`);
    }
  });

  await check('every step failing: none, failed (retried later), each failure captured once', async () => {
    reset();
    serve = () => new TypeError('fetch failed');
    mapAnswer = async () => { throw new Error('HTTP 500'); };
    const out = await abroad.abroadHeight({ ...NY, wikidata: 'Q60' }, 7);
    assert(show(out) === show({ metres: null, source: null, failed: true }), show(out));
    assert(captured.length === 2 && captured.every(c => c.context === 'zmanim-elevation'), show(captured));
    assert(show(captured.map(c => (c.extra as Row).step)) === show(['wikidata', 'map']), show(captured));
  });

  await check('no console line, captured message or Sentry breadcrumb of a request holds the place: its coordinates, its tile or its Wikidata id', () => {
    const { scrubServerBreadcrumb } = require('../src/lib/sentry-scrub') as typeof import('../src/lib/sentry-scrub'); // eslint-disable-line @typescript-eslint/no-require-imports
    // The breadcrumb Sentry's fetch integration records: the URL without its query, and the query apart.
    const crumbs = everyUrl.map(u => {
      const url = new URL(u);
      return show(scrubServerBreadcrumb({ category: 'http', type: 'http', data: { url: `${url.origin}${url.pathname}`, 'http.query': url.search, 'http.method': 'GET' } }));
    });
    assert(everyUrl.some(u => u.includes('wikidata')) && everyUrl.some(u => u.includes('W075')), `the run asked both hosts: ${show(everyUrl)}`);
    const leaks = [...lines, ...captured.map(c => `${c.message} ${show(c.extra)}`), ...crumbs].filter(line => /40\.71|74\.00|N40|W075|Q60\b/.test(line));
    assert(leaks.length === 0, `leaks: ${show(leaks)}`);
  });

  await check('the Privacy Policy names both new parties in en, he and ru (owner-approved 2026-12-20): Wikidata (the Wikimedia Foundation) and Amazon Web Services in the processors list, and in "get only what\'s listed above"; the page is dated on or after the change', () => {
    const fs = require('node:fs') as typeof import('node:fs'); // eslint-disable-line @typescript-eslint/no-require-imports
    for (const lang of ['en', 'he', 'ru']) {
      const m = JSON.parse(fs.readFileSync(path.join(ROOT, `messages/${lang}.json`), 'utf8'));
      const list = (m.legal.privacy.sections.processors.blocks[1] as unknown[]).filter((x): x is string => typeof x === 'string');
      assert(list.some(x => x.startsWith('**Wikidata (') && x.includes('Wikidata')), `${lang}: no Wikidata line`);
      assert(list.some(x => x.startsWith('**Amazon Web Services:**') && /100/.test(x)), `${lang}: no Amazon Web Services line`);
      // The map is read when no official height could be read: none, or a Wikidata step that failed (the chain moves on).
      const aws = list.find(x => x.startsWith('**Amazon Web Services:**')) as string;
      const READ = { en: 'no official height of its town could be read', he: 'גובה רשמי שאפשר לקרוא', ru: 'получить не\u00a0удалось' } as Record<string, string>;
      assert(aws.includes(READ[lang]), `${lang}: the Amazon line says when the map is read: ${aws}`);
      const only = (m.legal.privacy.sections.processors.blocks[3] as string[]).find(x => x.includes('MET Norway'));
      assert(only && only.includes('Wikidata') && only.includes('Amazon Web Services'), `${lang}: "only what's listed" ${show(only)}`);
      assert(typeof m.zmanimSite.sources.wikidata === 'string' && m.zmanimSite.sources.wikidata.includes('<link>Wikidata</link>'), `${lang}: the zmanim pages' Wikidata line`);
    }
    const { LEGAL_UPDATED } = require('../src/site/legal') as { LEGAL_UPDATED: { privacy: string } }; // eslint-disable-line @typescript-eslint/no-require-imports
    assert(LEGAL_UPDATED.privacy >= '2026-12-21', `LEGAL_UPDATED.privacy ${LEGAL_UPDATED.privacy}`);
  });

  reported = true;
  let failed = 0;
  for (const r of results) {
    process.stdout.write(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}\n`);
    if (!r.ok) failed++;
  }
  process.stdout.write(`\n${results.length - failed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})\n`);
  process.exit(failed ? 1 : 0);
}

main().catch(err => {
  process.stderr.write(`${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
