// Smoke test for the days of a listed city with no account (spec docs/superpowers/specs/2026-12-26-zmanim-visitor-design.md §2, §3):
// GET /api/zmanim/city (the route itself, called with a NextRequest), its request, the city guessed from the device's zone and
// the city kept on the device.
//
//  - C1 one code path: a day and a fortnight are the signed route's own (zmanDayRange for a person at the city's point and
//    height): rows, hours, counts, zone and custom, in three customs, across a clock change and in Moscow's June.
//  - C2 the custom: none asked for is Sephardi in Israel and Ashkenazi abroad, and the answer names it; one asked for wins.
//  - C3 Tromso in June (no listed city, so through cityDayRange): dashes and null counts, nothing thrown, nothing logged.
//  - C4 every refusal: a city, a range or a custom that is not one is 400 and kept nowhere.
//  - C5 the headers: a day is public for an hour; a refusal is not stored.
//  - C6 the limit: 300 a minute from one address, then 429 with Retry-After; the next minute, another address and the city
//    pages' own count are not touched.
//  - C7 a failure is 500, captured as zmanim-city with nothing about the visitor.
//  - C8 no database, Redis or network, the process's zman memo untouched, and nothing logged that names the city, the custom,
//    the day or the address (every request of C1 to C6).
//  - C9 the request (fetchCityZmanimRange): no init data, no credentials, the browser's cache left to work, the same strictness
//    and the same failures as the signed one, and console lines that name no city, custom or day.
//  - C10 the guess, over every zone Intl knows: never throws, always a city on the device's own clock.
//  - C11 the storage: what is written is read back; anything else reads as nothing; a storage that throws is nothing.
//
// Run with the fake env (never the real one), from the repo root, as ci-smokes.sh does.

import { assert, check, finish, load, readSource, show, stub, type Row } from './lib/site-harness';

const ADDRESS = '203.0.113.7';
const OTHER = '198.51.100.20';
/** 12:00:20 UTC: 40 seconds are left in its minute. */
const T0 = Date.UTC(2026, 11, 26, 12, 0, 20);

// ---- The boundaries: any use of the database, Redis or the network fails ----

const touched: string[] = [];
const refuse = (what: string) =>
  new Proxy({}, {
    get: (_target, prop) => {
      if (typeof prop !== 'string' || prop === 'then' || prop === '__esModule') return undefined;
      touched.push(`${what}.${prop}`);
      throw new Error(`the ${what} was used (${prop})`);
    },
  });
stub('src/utils/prisma.ts', { prisma: refuse('database'), withRetry: () => { touched.push('withRetry'); throw new Error('the database was used'); } });
stub('src/utils/redis.ts', { redis: refuse('Redis') });
const captured: { ctx: string; extra: unknown; message: string }[] = [];
stub('src/lib/error-capture.ts', {
  captureError: (e: unknown, ctx: string, extra?: unknown) => { captured.push({ ctx, extra, message: e instanceof Error ? e.message : String(e) }); },
  captureWarning: (message: string, ctx: string, extra?: unknown) => { captured.push({ ctx, extra, message }); },
});
const noNetwork = async (url: unknown): Promise<never> => {
  touched.push(`fetch ${String(url)}`);
  throw new Error('the network was used');
};
globalThis.fetch = noNetwork as typeof fetch;

/** Every console line while `fn` runs. */
async function lines(fn: () => unknown): Promise<string[]> {
  const out: string[] = [];
  const real = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  const keep = (...args: unknown[]) => void out.push(args.map((a) => (a instanceof Error ? `${a.name} ${a.message}` : typeof a === 'string' ? a : show(a))).join(' '));
  Object.assign(console, { log: keep, info: keep, warn: keep, error: keep, debug: keep });
  try {
    await fn();
  } finally {
    Object.assign(console, real);
  }
  return out;
}

/** The clock, held still at `ms`. */
async function at<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => ms;
  try {
    return await fn();
  } finally {
    Date.now = real;
  }
}

async function main() {
  const { NextRequest } = await import('next/server');
  const { GET } = await load('app/api/zmanim/city/route.ts');
  const { cityDayRange } = await load('src/site/zmanim/city-days.ts');
  const { zmanDayRange } = await load('src/services/zmanim/reminder-times.ts');
  const { CITIES, cityBySlug } = await load('src/site/cities.ts');
  const list = await load('src/lib/calendar-view/zmanim-list.ts');
  const limit = await load('src/lib/page-limit.ts');
  const shared = globalThis as Row;

  /** Lines logged by any request of the route below, to be looked at once (C8). */
  const routeLines: string[] = [];
  let hit = 0;
  /** One request, each from an address of its own unless one is given, so the limit is C6's alone. */
  const get = async (query: string, address: string | null = `192.0.2.${hit++ % 250}`): Promise<Response> => {
    let res: Response | null = null;
    routeLines.push(...(await lines(async () => {
      res = await GET(new NextRequest(`https://zehayom.app/api/zmanim/city${query}`, { headers: address === null ? {} : { 'x-real-ip': address } }));
    })));
    return res as unknown as Response;
  };
  const daysOf = async (query: string): Promise<Row[]> => {
    const res = await get(query);
    assert(res.status === 200, `${query}: ${res.status}`);
    return (await res.json()).days;
  };
  /** What the signed route answers a person whose saved place is the city (its log lines are its own). */
  const signed = async (slug: string, community: string, from: string, days: number): Promise<Row[]> => {
    const city = cityBySlug(slug);
    let out: Row[] = [];
    await lines(async () => {
      out = await zmanDayRange({ id: 1, location: slug, latitude: city.latitude, longitude: city.longitude, elevationM: city.elevationM, zmanimCommunity: community, googleRefreshToken: '' }, city.timeZone, from, days);
    });
    return out;
  };
  const PARTS = ['day', 'tz', 'community', 'rows', 'hours', 'counts'] as const;

  await check('C1 one code path: one day and fourteen are the signed route\'s own for the same place and custom (rows, hours, counts, zone), across the clock changes and in Moscow\'s June, and the client takes them', async () => {
    const cases: [string, string, string, number][] = [
      ['jerusalem', 'sephardi', '2026-12-26', 1],
      ['jerusalem', 'sephardi', '2026-12-21', 14],
      ['haifa', 'chabad', '2027-03-20', 14],
      ['tel-aviv', 'ashkenazi', '2027-09-30', 14],
      ['new-york', 'ashkenazi', '2027-03-08', 14],
      ['london', 'sephardi', '2027-10-25', 14],
      ['moscow', 'ashkenazi', '2027-06-14', 14],
    ];
    for (const [slug, community, from, n] of cases) {
      const where = `${slug} ${community} ${from}`;
      const got = await daysOf(`?city=${slug}&from=${from}&days=${n}&community=${community}`);
      const want = JSON.parse(show(await signed(slug, community, from, n)));
      assert(got.length === n && want.length === n, `${where}: ${got.length} days`);
      for (const [i, day] of got.entries()) {
        for (const part of PARTS) assert(show(day[part]) === show(want[i][part]), `${where} day ${i} ${part}\n     got  ${show(day[part])}\n     want ${show(want[i][part])}`);
        assert(show(day.place) === show({ source: 'city', slug }), `${where}: the place ${show(day.place)}`);
        assert(list.isZmanimCountedDay(day), `${where} day ${i}: not a day the client takes`);
        assert(show(Object.keys(day).sort()) === show([...PARTS, 'place'].sort()), `${where}: the fields ${Object.keys(day)}`);
      }
      assert(got[0].rows.length > 8 && got[0].counts.midday, `${where}: an empty day`);
    }
    // Moscow's June has dashes, so the comparison above covered them
    assert((await daysOf('?city=moscow&from=2027-06-20&days=1'))[0].rows.some((r: Row) => r.at === null), 'no dash in Moscow in June');
  });

  await check('C2 the custom: with none asked for, Sephardi in Israel and Ashkenazi abroad, and the answer names it; one asked for wins', async () => {
    const custom = async (query: string) => (await daysOf(`?from=2026-12-26&days=1&${query}`))[0].community;
    assert((await custom('city=jerusalem')) === 'sephardi' && (await custom('city=eilat')) === 'sephardi', 'Israel');
    assert((await custom('city=new-york')) === 'ashkenazi' && (await custom('city=paris')) === 'ashkenazi', 'abroad');
    for (const c of ['sephardi', 'ashkenazi', 'chabad']) for (const slug of ['jerusalem', 'paris']) assert((await custom(`city=${slug}&community=${c}`)) === c, `${slug} ${c}`);
  });

  await check('C3 Tromso in June: rows with no time and null counts, no hour, nothing thrown and nothing logged; no custom is its default', async () => {
    const tromso = { slug: 'tromso', geonameId: 0, country: 'NO', latitude: 69.6492, longitude: 18.9553, timeZone: 'Europe/Oslo', elevationM: 10, heightSource: null };
    let days: Row[] = [];
    const said = await lines(() => { days = cityDayRange(tromso, null, '2027-06-10', 14); });
    assert(said.length === 0, `logged: ${show(said.slice(0, 3))}`);
    assert(days.length === 14 && days[13].day === '2027-06-23' && days.every((d) => list.isZmanimCountedDay(d) && d.community === 'ashkenazi'), show(days[0]).slice(0, 200));
    for (const d of days) {
      assert(d.rows.length > 8 && d.rows.some((r: Row) => r.at === null) && d.hours.every((h: Row) => h.ms === null), `${d.day}: ${show(d.hours)}`);
      assert(d.counts.start === null && d.counts.end === null && d.counts.hourMs === null && d.counts.inIsrael === false, `${d.day}: ${show(d.counts)}`);
    }
  });

  await check('C4 every refusal is 400: a city that is not listed, a range that is not one, a custom that is not one of the three', async () => {
    const ok = 'from=2026-12-26&days=3';
    const bad = [
      '', `?${ok}`, `?city=&${ok}`, `?city=atlantis&${ok}`, `?city=Jerusalem&${ok}`, `?city=__proto__&${ok}`, `?city=constructor&${ok}`, `?city=jerusalem%20&${ok}`,
      '?city=jerusalem', '?city=jerusalem&from=2026-12-26', '?city=jerusalem&days=3', '?city=jerusalem&date=2026-12-26', `?city=jerusalem&${ok}&date=2026-12-26`,
      ...['0', '15', '-1', '1.5', 'x', '', '014', '1e1'].map((n) => `?city=jerusalem&from=2026-12-26&days=${n}`),
      ...['2026-02-30', '26-12-2026', '', 'today', '1899-12-31', '2101-01-01'].map((d) => `?city=jerusalem&from=${d}&days=1`),
      '?city=jerusalem&from=2100-12-31&days=2',
      ...['', 'litvak', 'Sephardi', 'toString'].map((c) => `?city=jerusalem&${ok}&community=${c}`),
    ];
    for (const query of bad) {
      const res = await get(query);
      const text = await res.text();
      assert(res.status === 400 && JSON.parse(text).error === 'bad_request', `${query}: ${res.status} ${text.slice(0, 80)}`);
      assert(res.headers.get('cache-control') === 'private, no-store', `${query}: ${res.headers.get('cache-control')}`);
      assert(!/jerusalem|atlantis|litvak/i.test(text), `${query}: the answer repeats what was asked: ${text}`);
    }
    // The picker's years, as the signed route's
    assert((await daysOf('?city=jerusalem&from=2100-12-31&days=1')).length === 1 && (await daysOf('?city=jerusalem&from=1900-01-01&days=2')).length === 2, 'the first and last days');
    assert(/from '@\/src\/lib\/zmanim-range'/.test(readSource('app/api/zmanim/route.ts')) && /from '@\/src\/lib\/zmanim-range'/.test(readSource('app/api/zmanim/city/route.ts')), 'the two routes do not share the range parser');
  });

  await check('C5 the headers: JSON, public for an hour, no cookie', async () => {
    const res = await get('?city=jerusalem&from=2026-12-26&days=1');
    assert(res.headers.get('cache-control') === 'public, max-age=3600' && res.headers.get('content-type')?.startsWith('application/json') === true && res.headers.get('set-cookie') === null, show([...res.headers]));
  });

  await check('C6 the limit: 300 a minute from one address, refusals counted too, then 429 with Retry-After and nothing counted; the next minute, another address and the city pages\' count are not touched', async () => {
    const query = '?city=jerusalem&from=2026-12-26&days=1';
    assert(limit.CITY_DAYS_LIMIT === 300, `the limit ${limit.CITY_DAYS_LIMIT}`);
    delete shared.__zmanimDaysLimit;
    delete shared.__zmanimPageLimit;
    await at(T0, async () => {
      for (let i = 1; i <= 300; i++) {
        const res = await get(i % 2 ? query : '?city=atlantis', ADDRESS);
        assert(res.status === (i % 2 ? 200 : 400), `request ${i}: ${res.status}`);
      }
      const refused = await get(query, ADDRESS);
      assert(refused.status === 429 && refused.headers.get('retry-after') === '40' && refused.headers.get('cache-control') === 'private, no-store', `the 301st: ${refused.status} ${show([...refused.headers])}`);
      assert((await refused.json()).error === 'rate_limited', 'the refusal\'s body');
      assert((await get(query, OTHER)).status === 200, 'another address');
    });
    assert(shared.__zmanimPageLimit === undefined, 'the days counted against the pages');
    assert(limit.cityPageVerdict({ path: '/zmanim/jerusalem', address: ADDRESS }, T0).ok, 'the pages are refused by the days\' count');
    assert(shared.__zmanimPageLimit.counts.get(ADDRESS) === 1 && shared.__zmanimDaysLimit.counts.get(ADDRESS) === 301, 'the two counts are one');
    const before = routeLines.length;
    await at(T0 + 40_000, async () => assert((await get(query, ADDRESS)).status === 200, 'the next minute'));
    const said = routeLines.slice(before);
    assert(said.length === 1 && said[0].includes('refused 1 requests for a city\'s days') && said[0].includes('2026-12-26T12:00:00.000Z'), `the minute's line ${show(said)}`);
    routeLines.splice(before);
    // Requests with no address are one count
    delete shared.__zmanimDaysLimit;
    await at(T0, async () => {
      await get(query, null);
      assert(shared.__zmanimDaysLimit.counts.get('none') === 1, 'no address');
    });
    delete shared.__zmanimDaysLimit;
    delete shared.__zmanimPageLimit;
  });

  await check('C7 a failure is 500, not stored, and captured as zmanim-city with an empty context', async () => {
    captured.length = 0;
    const city = cityBySlug('tokyo');
    const zone = city.timeZone;
    city.timeZone = 'Not/AZone';
    try {
      const res = await get('?city=tokyo&from=2026-12-26&days=1', ADDRESS);
      assert(res.status === 500 && (await res.json()).error === 'internal_error' && res.headers.get('cache-control') === 'private, no-store', `${res.status}`);
    } finally {
      city.timeZone = zone;
    }
    assert(captured.length === 1 && captured[0].ctx === 'zmanim-city' && show(captured[0].extra) === '{}', show(captured));
    assert(!/2026-12-26|tokyo|203\.0/.test(captured[0].message), captured[0].message);
  });

  await check('C8 no database, Redis or network, the process\'s memo untouched, and not one line logged by all the requests above', async () => {
    assert(touched.length === 0, `touched: ${show(touched)}`);
    assert(routeLines.length === 0, `logged: ${show(routeLines.slice(0, 5))}`);
    const memo = shared.__zmanReminderAnswers as Map<string, unknown>;
    assert(memo.size > 0, 'the signed side left no answers in the process memo: the check below would prove nothing');
    memo.clear();
    await daysOf('?city=vienna&from=2027-06-14&days=14');
    assert(memo.size === 0, `${memo.size} answers in the process memo`);
  });

  await check('C9 the request: /api/zmanim/city with the city, the days and only a picked custom; no init data, no credentials, no cache rule; as strict as the signed one; console lines name no city, custom or day', async () => {
    const calls: { url: string; init: Row }[] = [];
    let answer: () => Promise<Row> = async () => ({});
    const reply = (status: number, body: unknown) => async () => ({ status, json: async () => body });
    globalThis.fetch = (async (url: string, init: Row) => { calls.push({ url, init }); return answer(); }) as unknown as typeof fetch;
    shared.window = { Telegram: { WebApp: { initData: 'query_id=AAE&hash=abc' } } };
    const said = await lines(async () => {
      const days = await daysOf('?city=haifa&from=2026-12-21&days=14');
      answer = reply(200, { days });
      const out = await list.fetchCityZmanimRange({ slug: 'haifa', community: null }, '2026-12-21', 14);
      assert(out.kind === 'ok' && show(out.days) === show(days), 'the days');
      assert(calls[0].url === '/api/zmanim/city?city=haifa&from=2026-12-21&days=14', calls[0].url);
      const { init } = calls[0];
      assert(init.method === 'GET' && init.credentials === 'omit' && init.referrerPolicy === 'no-referrer' && init.headers === undefined && init.cache === undefined, `init ${show(init)}`);
      await list.fetchCityZmanimRange({ slug: 'haifa', community: 'chabad' }, '2026-12-21', 14);
      assert(new URL(calls[1].url, 'https://x.test').searchParams.get('community') === 'chabad', calls[1].url);

      const ask = async (body: unknown, status = 200) => {
        answer = reply(status, body);
        return show(await list.fetchCityZmanimRange({ slug: 'haifa', community: 'chabad' }, '2026-12-21', 14));
      };
      const failed = (status: number | null) => show({ kind: 'failed', status });
      const first = days[0];
      const swap = (o: Row) => ({ days: [{ ...first, ...o }, ...days.slice(1)] });
      assert((await ask({ days: days.slice(1) })) === failed(200), 'a day short');
      assert((await ask(swap({ day: '2026-12-22' }))) === failed(200), 'another day');
      assert((await ask(swap({ counts: undefined }))) === failed(200), 'no counts');
      assert((await ask(swap({ place: { source: 'city', slug: '' } }))) === failed(200) && (await ask(swap({ place: { source: 'city' } }))) === failed(200) && (await ask(swap({ place: { source: 'city', slug: 5 } }))) === failed(200), 'a city with no slug');
      assert((await ask({ error: 'bad_request' }, 400)) === failed(400) && (await ask({ error: 'rate_limited' }, 429)) === failed(429), 'a refusal');
      answer = async () => ({ status: 502, json: async () => { throw new SyntaxError('Unexpected token in {"slug":"haifa"} 2026-12-21'); } });
      assert(show(await list.fetchCityZmanimRange({ slug: 'haifa', community: 'chabad' }, '2026-12-21', 14)) === failed(502), 'not JSON');
      answer = async () => { throw new TypeError('Failed to parse URL from /api/zmanim/city?city=haifa&from=2026-12-21'); };
      assert(show(await list.fetchCityZmanimRange({ slug: 'haifa', community: 'chabad' }, '2026-12-21', 14)) === failed(null), 'no answer');
      calls.length = 0;
      for (const [from, n] of [['2026-12-21', 0], ['2026-12-21', 15], ['2026-02-30', 1]] as const) assert(show(await list.fetchCityZmanimRange({ slug: 'haifa', community: 'chabad' }, from, n)) === failed(null), `${from} ${n}`);
      assert(calls.length === 0, 'a range that cannot be asked was asked');
    });
    globalThis.fetch = noNetwork as typeof fetch;
    delete shared.window;
    assert(said.length >= 12 && said.every((l) => l.startsWith('[zmanim-list]')), `lines ${show(said)}`);
    for (const line of said) assert(!/haifa|chabad|2026|hash=|query_id/i.test(line), `a line names what was asked: ${line}`);
  });

  await check('C10 the guess: Jerusalem for Israel\'s zone and its old spellings; the city a zone is named after, else the first listed in it, under any of the zone\'s names; none for a zone with no listed city or an odd one; over every zone Intl knows, a city on that very clock', async () => {
    const { guessCity } = await load('src/site/city-guess.ts');
    const { utcOffsetMinutes } = await load('src/site/near-city.ts');
    const slug = (zone: string) => guessCity(zone)?.slug ?? null;
    const want: Record<string, string | null> = {
      'Asia/Jerusalem': 'jerusalem', 'Asia/Tel_Aviv': 'jerusalem', Israel: 'jerusalem',
      'America/New_York': 'new-york', 'US/Eastern': 'new-york', 'Europe/Rome': 'rome', 'Europe/Kiev': 'kyiv', 'Europe/Kyiv': 'kyiv', 'Europe/Moscow': 'moscow',
      'America/Buenos_Aires': 'buenos-aires', 'America/Argentina/Buenos_Aires': 'buenos-aires', 'America/Sao_Paulo': 'sao-paulo', 'America/Toronto': 'toronto', 'America/Montreal': 'toronto',
      'Africa/Johannesburg': 'johannesburg', 'Europe/Berlin': 'berlin', 'Europe/Brussels': 'brussels', 'America/Panama': 'panama-city', 'Asia/Nicosia': 'limassol',
      'Atlantic/Reykjavik': null, UTC: null, GMT: null, 'Etc/GMT-2': null, '+02:00': null,
      '': null, 'Not/AZone': null, 'Etc/Unknown': null, undefined: null, ' ': null,
    };
    for (const [zone, city] of Object.entries(want)) assert(slug(zone) === city, `${zone}: ${slug(zone)}, want ${city}`);
    assert(guessCity(undefined) === null && guessCity(null) === null && guessCity(5) === null, 'not a string');
    const now = new Date(T0);
    const summer = new Date(Date.UTC(2027, 6, 1));
    let found = 0;
    const zones = [...new Set([...Intl.supportedValuesOf('timeZone'), ...CITIES.map((c: Row) => c.timeZone)])] as string[];
    for (const zone of zones) {
      const city = guessCity(zone);
      if (!city) continue;
      found++;
      for (const when of [now, summer]) assert(utcOffsetMinutes(city.timeZone, when) === utcOffsetMinutes(zone, when), `${zone}: ${city.slug} is on another clock`);
    }
    for (const c of CITIES) assert(guessCity(c.timeZone) !== null, `${c.slug}'s own zone gives nothing`);
    assert(zones.length > 400 && found >= 50 && found < 80, `${found} of ${zones.length} zones`);
    // The first listed where no city has the zone's name, by the list given
    const rows = CITIES.filter((c: Row) => c.timeZone === 'Europe/Rome' && c.slug !== 'rome');
    assert(guessCity('Europe/Rome', rows)?.slug === 'milan' && guessCity('Europe/Paris', rows) === null && guessCity('Asia/Jerusalem', []) === null, 'a list of its own');
    // An engine that keeps the name it is given (the proposal some browsers follow) still knows Israel's old spellings
    const real = Intl.DateTimeFormat;
    try {
      (Intl as Row).DateTimeFormat = function (_l: string, o: Row) { return { resolvedOptions: () => ({ timeZone: o.timeZone }) }; };
      assert(slug('Asia/Tel_Aviv') === 'jerusalem' && slug('Israel') === 'jerusalem' && slug('Europe/Rome') === 'rome', 'an engine that keeps names');
    } finally {
      (Intl as Row).DateTimeFormat = real;
    }
    for (const file of ['src/site/city-guess.ts', 'src/lib/calendar-view/zmanim-list.ts', 'src/lib/calendar-view/home-storage.ts']) assert(!/from '[^']*(services|utils\/locale-rules|@hebcal)/.test(readSource(file)), `${file} imports a server module`);
  });

  await check('C11 the storage: the city, and the custom if one was picked, read back; an odd slug, an unknown custom or another form is nothing; no window and a storage that throws are nothing', async () => {
    const storage = await load('src/lib/calendar-view/home-storage.ts');
    assert(storage.ZMAN_PLACE_KEY === 'zehayom:zmanPlace:v1' && storage.readZmanPlace() === null, 'no window');
    storage.writeZmanPlace({ slug: 'haifa', community: null });
    const kept = new Map<string, string>();
    shared.window = { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } };
    try {
      assert(storage.readZmanPlace() === null, 'nothing stored');
      for (const [ask, text] of [[{ slug: 'haifa', community: null }, 'haifa'], [{ slug: 'new-york', community: 'chabad' }, 'new-york chabad'], [{ slug: 'paris', community: 'sephardi' }, 'paris sephardi'], [{ slug: 'rome', community: 'ashkenazi' }, 'rome ashkenazi']] as const) {
        storage.writeZmanPlace(ask);
        assert(kept.size === 1 && kept.get('zehayom:zmanPlace:v1') === text, show([...kept]));
        assert(show(storage.readZmanPlace()) === show(ask), show(storage.readZmanPlace()));
      }
      for (const odd of ['', ' ', 'new_york', 'a/b', '<b>', 'חיפה', 'haifa litvak', 'haifa toString', 'haifa ', ' chabad', 'haifa  chabad', 'haifa chabad x', 'haifa\nchabad', '{"slug":"haifa"}']) {
        kept.set('zehayom:zmanPlace:v1', odd);
        assert(storage.readZmanPlace() === null, `${show(odd)}: ${show(storage.readZmanPlace())}`);
      }
      shared.window = { get localStorage() { throw new Error('blocked'); } };
      storage.writeZmanPlace({ slug: 'haifa', community: null });
      assert(storage.readZmanPlace() === null, 'a storage that throws');
    } finally {
      delete shared.window;
    }
  });

  finish();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
