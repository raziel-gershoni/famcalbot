// Smoke test for an event's place as a map link (src/lib/map-links.ts; spec
// docs/superpowers/specs/2026-12-24-event-location-maps-design.md).
//
// Pins: how a location is read (a place's words, a web link, both, neither), the three map addresses and their
// length, broken characters, which apps a device is offered, that no other file builds a map address, and the Privacy
// Policy's sentence in the three languages.
//
// Nothing is faked: no DB, Redis or network.

import fs from 'fs';
import path from 'path';
import { MAP_URL_MAX, mapAppsFor, mapUrl, placeOf, type MapApp } from '../src/lib/map-links';

const ROOT = path.resolve(__dirname, '..');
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
const show = (value: unknown) => JSON.stringify(value);
const APPS: MapApp[] = ['waze', 'google', 'apple'];

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : filesUnder(full);
    return /\.(ts|tsx|js)$/.test(e.name) ? [full] : [];
  });
}

async function main() {
  await check('placeOf: a place is its words, on one line; a blank one, or one with no letter or digit, is nothing', () => {
    const cases: [string | null | undefined, unknown][] = [
      ['Clinic on Herzl St', { text: 'Clinic on Herzl St', link: null }],
      ['  Clinic\n  Herzl 5,\tHaifa ', { text: 'Clinic Herzl 5, Haifa', link: null }],
      ['הרצל 5, חיפה', { text: 'הרצל 5, חיפה', link: null }],
      ['ул. Ленина, 5', { text: 'ул. Ленина, 5', link: null }],
      ['Room (5)', { text: 'Room (5)', link: null }],
      ['\u200Fהרצל 5\u200F, חיפה\u2069', { text: 'הרצל 5, חיפה', link: null }],
      ['Clinic 👩‍⚕️ 5', { text: 'Clinic 👩‍⚕️ 5', link: null }],
      ['', null],
      ['  \n ', null],
      ['-', null],
      ['📍', null],
      [null, null],
      [undefined, null],
    ];
    for (const [location, want] of cases) assert(show(placeOf(location)) === show(want), `${show(location)}: ${show(placeOf(location))}`);
  });

  await check('placeOf: a web link is the link, without the sentence\'s own marks; with other words it is both; only http and https count', () => {
    const cases: [string, unknown][] = [
      ['https://zoom.us/j/123?pwd=a.b', { text: null, link: 'https://zoom.us/j/123?pwd=a.b' }],
      [' HTTPS://meet.google.com/abc-defg-hij ', { text: null, link: 'https://meet.google.com/abc-defg-hij' }],
      ['(https://zoom.us/j/123).', { text: null, link: 'https://zoom.us/j/123' }],
      ['Zoom: https://zoom.us/j/123', { text: 'Zoom', link: 'https://zoom.us/j/123' }],
      ['Cafe, Herzl 5 - https://maps.app.goo.gl/x', { text: 'Cafe, Herzl 5', link: 'https://maps.app.goo.gl/x' }],
      ['https://a.example/1 https://b.example/2', { text: null, link: 'https://a.example/1' }],
      // A mark no one sees after the link (a paste from a Hebrew chat) ends it, and the Hebrew signs of a sentence do not join it
      ['https://zoom.us/j/123\u200F', { text: null, link: 'https://zoom.us/j/123' }],
      ['\u2068https://zoom.us/j/123.\u2069', { text: null, link: 'https://zoom.us/j/123' }],
      ['https://zoom.us/j/123\u200B', { text: null, link: 'https://zoom.us/j/123' }],
      ['https://zoom.us/j/123״', { text: null, link: 'https://zoom.us/j/123' }],
      ['https://zoom.us/j/123…', { text: null, link: 'https://zoom.us/j/123' }],
      // A bracket of the link's own stays; the sentence's goes, with its pair among the words
      ['https://en.wikipedia.org/wiki/Mercury_(planet)', { text: null, link: 'https://en.wikipedia.org/wiki/Mercury_(planet)' }],
      ['(https://en.wikipedia.org/wiki/Mercury_(planet)).', { text: null, link: 'https://en.wikipedia.org/wiki/Mercury_(planet)' }],
      ['Cafe (https://x.example/a) upstairs', { text: 'Cafe upstairs', link: 'https://x.example/a' }],
      ['Zoom <https://zoom.us/j/1>', { text: 'Zoom', link: 'https://zoom.us/j/1' }],
      ['javascript:alert(1)', { text: 'javascript:alert(1)', link: null }],
      ['ftp://files.example/x', { text: 'ftp://files.example/x', link: null }],
      ['https://', { text: 'https://', link: null }],
    ];
    for (const [location, want] of cases) assert(show(placeOf(location)) === show(want), `${show(location)}: ${show(placeOf(location))}`);
  });

  await check('mapUrl: each app\'s own search address, https, with the words encoded', () => {
    assert(mapUrl('waze', 'Herzl 5, Haifa & co') === 'https://waze.com/ul?q=Herzl%205%2C%20Haifa%20%26%20co', mapUrl('waze', 'Herzl 5, Haifa & co'));
    assert(mapUrl('google', 'הרצל 5') === 'https://www.google.com/maps/search/?api=1&query=%D7%94%D7%A8%D7%A6%D7%9C%205', mapUrl('google', 'הרצל 5'));
    assert(mapUrl('apple', 'A+B #3?') === 'https://maps.apple.com/?q=A%2BB%20%233%3F', mapUrl('apple', 'A+B #3?'));
    for (const app of APPS) {
      const read = new URL(mapUrl(app, 'ул. Ленина, 5 & "2"')).searchParams;
      assert((read.get('q') ?? read.get('query')) === 'ул. Ленина, 5 & "2"', `${app} reads back ${show([...read])}`);
    }
  });

  await check('mapUrl: a long place is cut between whole characters, under the limit; a usual long Hebrew address is not cut', () => {
    const usual = 'מרפאת שיניים, רחוב הרצל 5, קומה 3, כניסה ב, חיפה 3303105, ישראל. החניה מאחורי הבניין, ברחוב הצדדי, ליד הסופר';
    assert(new URL(mapUrl('google', usual)).searchParams.get('query') === usual, 'a usual address was cut');
    for (const [name, unit] of [['Hebrew', 'א'], ['emoji', '🏥'], ['Chinese', '家'], ['Latin', 'a']] as const) {
      for (const app of APPS) {
        const url = mapUrl(app, unit.repeat(3000));
        assert(url.length <= MAP_URL_MAX && MAP_URL_MAX <= 2048, `${name} in ${app}: ${url.length}`);
        const read = new URL(url).searchParams;
        const text = read.get('q') ?? read.get('query') ?? '';
        assert(text.length > 50 && text === unit.repeat([...text].length), `${name} in ${app}: a character was cut in half`);
      }
    }
  });

  await check('a broken character never throws: it is left out, and a place of nothing else is no place', () => {
    assert(show(placeOf('Hall \uD83C')) === show({ text: 'Hall', link: null }), show(placeOf('Hall \uD83C')));
    assert(placeOf('\uDC00') === null, 'a lone half is a place');
    for (const app of APPS) assert(mapUrl(app, 'Hall \uD83C 5').endsWith('Hall%20%205'), mapUrl(app, 'Hall \uD83C 5'));
  });

  await check('mapAppsFor: Waze and Google Maps everywhere, Apple Maps on an iPhone, an iPad and a Mac only', () => {
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15';
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15';
    const android = 'Mozilla/5.0 (Linux; Android 17; Pixel 11) AppleWebKit/537.36 Chrome/145 Mobile';
    for (const ua of [iphone, mac, iphone.replace('iPhone;', 'iPad;')]) assert(show(mapAppsFor(ua)) === show(['waze', 'google', 'apple']), `${ua}: ${show(mapAppsFor(ua))}`);
    for (const ua of [android, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', '', undefined]) assert(show(mapAppsFor(ua)) === show(['waze', 'google']), `${show(ua)}: ${show(mapAppsFor(ua))}`);
  });

  await check('a map address is built only in src/lib/map-links.ts', () => {
    const found = ['src', 'app', 'components']
      .flatMap((d) => filesUnder(path.join(ROOT, d)))
      .filter((f) => /waze\.com|google\.com\/maps|maps\.google|maps\.apple\.com/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f));
    assert(show(found) === show(['src/lib/map-links.ts']), show(found));
  });

  await check('the Privacy Policy says it in en, he and ru (owner-approved 2026-12-24), at the same place in the list, dated no earlier', async () => {
    const want = {
      en: 'When you tap an event’s location and choose a map app, it opens with that location’s text.',
      he: 'כשמקישים על המיקום של אירוע ובוחרים אפליקציית מפות, היא נפתחת עם הטקסט של המיקום הזה.',
      ru: 'Когда вы нажимаете на место события и\u00A0выбираете приложение с\u00A0картами, оно открывается с\u00A0текстом этого места.',
    };
    const at: number[] = [];
    for (const lang of ['en', 'he', 'ru'] as const) {
      const m = JSON.parse(fs.readFileSync(path.join(ROOT, `messages/${lang}.json`), 'utf8'));
      const list = m.legal.privacy.sections.processors.blocks[1] as unknown[];
      const i = list.indexOf(want[lang]);
      assert(i > 0, `${lang}: the sentence is not in the list`);
      at.push(i);
    }
    assert(new Set(at).size === 1, `positions ${show(at)}`);
    const { LEGAL_UPDATED } = await import('../src/site/legal');
    assert(LEGAL_UPDATED.privacy >= '2026-12-24', LEGAL_UPDATED.privacy);
  });

  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length - failed}/${results.length} passed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
