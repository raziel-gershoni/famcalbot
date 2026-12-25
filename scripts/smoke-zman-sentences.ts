// Smoke test for the zmanim screen's words (calendarHome.zmanim.levels in messages/, picked by
// src/lib/calendar-view/zman-how.ts). Spec: docs/superpowers/specs/2026-12-25-zmanim-levels-design.md §4.
//
// What it pins:
//   - every zman of every community's set (sets.ts), and every window row, has a sentence in en, he and ru: in Tel Aviv,
//     Jerusalem and New York, with a height and without one, on a day of short hours and on one of long hours;
//   - each sentence says the set's own rule: it is read back into what it claims (the number, the unit, before or after, what it
//     counts from) by the patterns below, one list a language, and compared with the same reading of the set's rule.
//     A changed set, or a changed sentence, fails;
//   - what the sentences say of the day's start and end is true of the instants (compute.ts);
//   - no sentence says 12 but the line under the circle that says the hours are 12 (and the Magen Avraham's line, which
//     stands in its place while his Shema is chosen);
//   - the lines' numbers are the sets' own; the short names; the three languages have the same messages; Russian's no-break
//     spaces; the picker is client-safe.
//
// Pure: no database, Redis, network or env:
//   npx tsx scripts/smoke-zman-sentences.ts

import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
import { createTranslator } from 'next-intl';
import * as how from '../src/lib/calendar-view/zman-how';
import type { ZmanimDayCounts } from '../src/lib/calendar-view/zmanim-list';
import type { ZmanWordsT } from '../src/lib/calendar-view/zman-words';
import type { Rule, ZmanKey, ZmanimCommunity, ZmanimSet } from '../src/services/zmanim/sets';

const ROOT = path.resolve(__dirname, '..');

// @hebcal/core is ESM-only and tsx loads src/ as CommonJS: point it at its ESM build before the calculator loads.
const internals = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
const resolveFilename = internals._resolveFilename;
internals._resolveFilename = function (request: string, ...rest: unknown[]) {
  if (request === '@hebcal/core') return path.resolve(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, ...rest);
};

type Place = { latitude: number; longitude: number; elevationM: number | null; timeZone: string };
/* eslint-disable @typescript-eslint/no-require-imports */
const sets = require('../src/services/zmanim/sets') as typeof import('../src/services/zmanim/sets');
const compute = require('../src/services/zmanim/compute') as {
  exactZmanimForDay: (day: string, place: Place, community: ZmanimCommunity, options: { quiet: boolean }) => Partial<Record<ZmanKey, Date | null>>;
};
const dayList = require('../src/services/zmanim/day-list') as {
  zmanDayCounts: (place: Place, community: ZmanimCommunity, day: string, options: { memo: Map<string, number | null>; quiet: boolean }) => ZmanimDayCounts;
};
/* eslint-enable @typescript-eslint/no-require-imports */

// ---- Checks ----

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

// ---- The words ----

const LOCALES = ['en', 'he', 'ru'] as const;
type Locale = (typeof LOCALES)[number];
type Tree = { [key: string]: string | Tree };
const catalogue = Object.fromEntries(LOCALES.map((l) => [l, JSON.parse(fs.readFileSync(path.join(ROOT, `messages/${l}.json`), 'utf8'))])) as Record<Locale, { calendarHome: { zmanim: { levels?: Tree } } }>;
const missing: string[] = [];
const t = Object.fromEntries(
  LOCALES.map((l) => [l, createTranslator({ locale: l, messages: catalogue[l] as never, namespace: 'calendarHome' as never, onError: (error) => missing.push(`${l}: ${error.message}`) }) as unknown as ZmanWordsT]),
) as Record<Locale, ZmanWordsT>;
const leaves = (node: Tree | string | undefined, at = ''): Array<[string, string]> =>
  node === undefined ? [] : typeof node === 'string' ? [[at, node]] : Object.entries(node).flatMap(([k, v]) => leaves(v, at ? `${at}.${k}` : k));
const words = (l: Locale): Array<[string, string]> => {
  const all = leaves(catalogue[l].calendarHome.zmanim.levels);
  assert(all.length > 0, `${l}: no calendarHome.zmanim.levels`);
  return all;
};

// ---- What a sentence claims, and what a rule is, in one form ----

/**
 * One reading of both. `day:9.5` is 9.5 of the set's own hours after its day starts (so 2.5 before it ends, or half an hour after
 * midday at 6.5), `mga:3` the same on the Magen Avraham's day, `TZEIT:-1.25` hours from the nightfall row, `clock:SHKIA:-20`
 * ordinary minutes from the sunset row, `angle:16.1:beforeSunrise` the sun's depth, `night` the middle of the night,
 * `sun:rise:height:earlier` the sun itself, with where the set's day starts beside it.
 */
type Claim = string;
type Anchor = 'start' | 'end' | 'sunset' | 'midday' | 'nightfall';
const num = (n: number): string => String(Number(n.toFixed(4)));

const SHOWN_SUNSET = (set: ZmanimSet): string => set.zmanim.SHKIA!.rule.op;

function hoursFrom(set: ZmanimSet, from: Anchor, hours: number): Claim {
  if (from === 'nightfall') return `TZEIT:${num(hours)}`;
  // The sunset a sentence names is the sunset row: the day's end only where the set's hours end at it.
  if (from === 'sunset' && SHOWN_SUNSET(set) !== 'frameSunset') return `from a sunset the hours do not end at:${num(hours)}`;
  return `day:${num({ start: 0, midday: 6, end: 12, sunset: 12 }[from] + hours)}`;
}

/** The set's rule for a zman, in the same form. */
function claimOfRule(key: ZmanKey, rule: Rule, set: ZmanimSet, facts: ZmanimDayCounts): Claim {
  const startsWithSun = set.frame.kind === 'horizon' && !facts.heightCounted;
  switch (rule.op) {
    case 'hoursFromSunrise': return hoursFrom(set, 'start', rule.hours);
    case 'hoursFromSunset': return hoursFrom(set, 'end', rule.hours);
    case 'zmFromSunrise': return hoursFrom(set, 'start', rule.zm / 60);
    case 'zmFromSunset': return hoursFrom(set, 'end', rule.zm / 60);
    case 'midday': return hoursFrom(set, 'midday', 0);
    case 'afterMidday': return facts.hourMs! * rule.hours > rule.minutes * 60_000 ? hoursFrom(set, 'midday', rule.hours) : `clock:midday:${rule.minutes}`;
    case 'mgaHours': return `mga:${num(rule.hours)}`;
    case 'hoursFromZman': return `${rule.zman}:${num(rule.hours)}`;
    case 'clockFromSunset': return rule.from === SHOWN_SUNSET(set) ? `clock:SHKIA:${rule.minutes}` : `clock:${rule.from}:${rule.minutes}`;
    case 'midnight': return 'night';
    case 'byPlace': return claimOfRule(key, facts.inIsrael ? rule.israel : rule.abroad, set, facts);
    case 'angle': {
      const nightfall = set.zmanim.TZEIT!.rule;
      const when = rule.rising ? 'beforeSunrise' : key === 'TZEIT' || nightfall.op !== 'angle' ? 'afterSunset' : rule.degrees === nightfall.degrees ? 'atNightfall' : rule.degrees > nightfall.degrees ? 'afterNightfall' : 'beforeNightfall';
      return `angle:${num(rule.degrees)}:${when}`;
    }
    case 'seaLevelSunrise': return `sun:rise:${facts.heightCounted ? 'seaLevel' : 'plain'}:${startsWithSun ? 'same' : 'earlier'}`;
    case 'frameSunset': return `sun:set:${facts.heightCounted ? 'height' : 'plain'}:same`;
    case 'seaLevelSunset': return `sun:set:plain:${startsWithSun ? 'same' : 'later'}`;
  }
}

/** "9½", "1¼", "16.1", Russian "16,1". */
const N = '(\\d+(?:[.,]\\d+)?[½¼]?)';
const amount = (text: string): number => {
  const m = /^(\d+(?:[.,]\d+)?)([½¼]?)$/.exec(text);
  assert(m, `not a number: ${text}`);
  return Number(m[1].replace(',', '.')) + (m[2] === '½' ? 0.5 : m[2] === '¼' ? 0.25 : 0);
};

type Reading = [pattern: RegExp, claim: (set: ZmanimSet, m: string[]) => Claim];
const sun = (text: string, claim: Claim): Reading => [new RegExp(`^${text.replace(/[.]/g, '\\.')}$`), () => claim];

const ANCHORS: Record<Locale, Record<string, Anchor>> = {
  en: { 'the day begins': 'start', 'the day ends': 'end', sunset: 'sunset', midday: 'midday', nightfall: 'nightfall' },
  he: { 'תחילת היום': 'start', 'סוף היום': 'end', השקיעה: 'sunset', 'חצות היום': 'midday', 'צאת הכוכבים': 'nightfall' },
  ru: { 'начала дня': 'start', 'конца дня': 'end', заката: 'sunset', полудня: 'midday', 'выхода звёзд': 'nightfall' },
};
const anchorsOf = (l: Locale): string => `(${Object.keys(ANCHORS[l]).join('|')})`;
const clock = (l: Locale, from: string, minutes: number): Claim => `clock:${ANCHORS[l][from] === 'sunset' ? 'SHKIA' : ANCHORS[l][from]}:${num(minutes)}`;

const READINGS: Record<Locale, Reading[]> = {
  en: [
    [new RegExp(`^${N} halachic (minutes|hours) (before|after) ${anchorsOf('en')}$`), (set, [n, unit, side, from]) => hoursFrom(set, ANCHORS.en[from], ((side === 'before' ? -1 : 1) * amount(n)) / (unit === 'minutes' ? 60 : 1))],
    [new RegExp(`^(One|Half a) halachic hour (before|after) ${anchorsOf('en')}$`), (set, [n, side, from]) => hoursFrom(set, ANCHORS.en[from], (side === 'before' ? -1 : 1) * (n === 'One' ? 1 : 0.5))],
    [new RegExp(`^After ${N} halachic hours of the day$`), (set, [n]) => hoursFrom(set, 'start', amount(n))],
    [new RegExp(`^After ${N} halachic hours, in a day counted from dawn until after nightfall$`), (_set, [n]) => `mga:${num(amount(n))}`],
    [new RegExp(`^${N} minutes (before|after) ${anchorsOf('en')}(?:, because on this day half a halachic hour is less)?$`), (_set, [n, side, from]) => clock('en', from, (side === 'before' ? -1 : 1) * amount(n))],
    [new RegExp(`^(Before sunrise|After sunset|At nightfall|After nightfall), when the sun is ${N} degrees below the horizon$`), (_set, [when, n]) => `angle:${num(amount(n))}:${{ 'Before sunrise': 'beforeSunrise', 'After sunset': 'afterSunset', 'At nightfall': 'atNightfall' }[when] ?? 'afterNightfall'}`],
    [/^Halfway between the start and the end of the day$/, (set) => hoursFrom(set, 'midday', 0)],
    sun('Halfway from sunset to the next sunrise', 'night'),
    sun('At sea level; your place is higher, so the day begins a bit earlier', 'sun:rise:seaLevel:earlier'),
    sun('The sun appears on the horizon, and the day begins', 'sun:rise:plain:same'),
    sun('The sun appears on the horizon, a little after the day begins', 'sun:rise:plain:earlier'),
    sun('Sunset as seen from your place’s height; the day ends', 'sun:set:height:same'),
    sun('The sun disappears below the horizon, and the day ends', 'sun:set:plain:same'),
    sun('The sun disappears below the horizon, a little before the day ends', 'sun:set:plain:later'),
  ],
  he: [
    [new RegExp(`^${N} דקות זמניות (לפני|אחרי) ${anchorsOf('he')}$`), (set, [n, side, from]) => hoursFrom(set, ANCHORS.he[from], ((side === 'לפני' ? -1 : 1) * amount(n)) / 60)],
    [new RegExp(`^(שעה זמנית אחת|שעה זמנית ורבע|חצי שעה זמנית) (לפני|אחרי) ${anchorsOf('he')}$`), (set, [n, side, from]) => hoursFrom(set, ANCHORS.he[from], (side === 'לפני' ? -1 : 1) * (n.startsWith('חצי') ? 0.5 : n.endsWith('ורבע') ? 1.25 : 1))],
    [new RegExp(`^אחרי ${N} שעות זמניות מתחילת היום$`), (set, [n]) => hoursFrom(set, 'start', amount(n))],
    [new RegExp(`^אחרי ${N} שעות זמניות, לפי יום שמתחיל בעלות השחר ונגמר אחרי צאת הכוכבים$`), (_set, [n]) => `mga:${num(amount(n))}`],
    [new RegExp(`^${N} דקות (לפני|אחרי) ${anchorsOf('he')}(?:, כי ביום הזה חצי שעה זמנית קצרה מ־\\1 דקות)?$`), (_set, [n, side, from]) => clock('he', from, (side === 'לפני' ? -1 : 1) * amount(n))],
    [new RegExp(`^(לפני הנץ החמה|אחרי השקיעה|בצאת הכוכבים|אחרי צאת הכוכבים), כשהשמש ${N} מעלות מתחת לאופק$`), (_set, [when, n]) => `angle:${num(amount(n))}:${{ 'לפני הנץ החמה': 'beforeSunrise', 'אחרי השקיעה': 'afterSunset', 'בצאת הכוכבים': 'atNightfall' }[when] ?? 'afterNightfall'}`],
    [/^באמצע בין תחילת היום לסופו$/, (set) => hoursFrom(set, 'midday', 0)],
    sun('באמצע בין השקיעה להנץ החמה שלמחרת', 'night'),
    sun('בגובה פני הים. המקום גבוה יותר, ולכן היום מתחיל קצת קודם', 'sun:rise:seaLevel:earlier'),
    sun('השמש מופיעה באופק, והיום מתחיל', 'sun:rise:plain:same'),
    sun('השמש מופיעה באופק, קצת אחרי תחילת היום', 'sun:rise:plain:earlier'),
    sun('השקיעה שנראית מגובה המקום, ובה נגמר היום', 'sun:set:height:same'),
    sun('השמש נעלמת מתחת לאופק, והיום נגמר', 'sun:set:plain:same'),
    sun('השמש נעלמת מתחת לאופק, קצת לפני סוף היום', 'sun:set:plain:later'),
  ],
  // Read with plain spaces; the no-break ones have their own check.
  ru: [
    [new RegExp(`^(За|Через) ${N} галахическ\\S+ (минут|час)\\S* (до|после) ${anchorsOf('ru')}$`), (set, [lead, n, unit, side, from]) => {
      assert((lead === 'За') === (side === 'до'), `"${lead} … ${side}"`);
      return hoursFrom(set, ANCHORS.ru[from], ((side === 'до' ? -1 : 1) * amount(n)) / (unit === 'минут' ? 60 : 1));
    }],
    [new RegExp(`^(За галахический час до|Через половину галахического часа после) ${anchorsOf('ru')}$`), (set, [lead, from]) => hoursFrom(set, ANCHORS.ru[from], lead.startsWith('За') ? -1 : 0.5)],
    [new RegExp(`^Через ${N} галахических часа после алот ха-шахар, если считать день до полной темноты$`), (_set, [n]) => `mga:${num(amount(n))}`],
    [new RegExp(`^(За|Через) ${N} минут (до|после) ${anchorsOf('ru')}(?:: в этот день половина галахического часа короче)?$`), (_set, [lead, n, side, from]) => {
      assert((lead === 'За') === (side === 'до'), `"${lead} … ${side}"`);
      return clock('ru', from, (side === 'до' ? -1 : 1) * amount(n));
    }],
    [new RegExp(`^(До восхода|После заката|С выходом звёзд|Позже выхода звёзд), когда солнце на ${N}° ниже горизонта$`), (_set, [when, n]) => `angle:${num(amount(n))}:${{ 'До восхода': 'beforeSunrise', 'После заката': 'afterSunset', 'С выходом звёзд': 'atNightfall' }[when] ?? 'afterNightfall'}`],
    [/^Посередине между началом и концом дня$/, (set) => hoursFrom(set, 'midday', 0)],
    sun('Посередине между закатом и следующим восходом', 'night'),
    sun('На уровне моря; ваше место выше, и день начинается чуть раньше', 'sun:rise:seaLevel:earlier'),
    sun('Солнце появляется над горизонтом, и начинается день', 'sun:rise:plain:same'),
    sun('Солнце появляется над горизонтом чуть позже начала дня', 'sun:rise:plain:earlier'),
    sun('Закат, видимый с высоты вашего места; им заканчивается день', 'sun:set:height:same'),
    sun('Солнце уходит за горизонт, и день заканчивается', 'sun:set:plain:same'),
    sun('Солнце уходит за горизонт чуть раньше конца дня', 'sun:set:plain:later'),
  ],
};
const plain = (text: string): string => text.replace(/\u00a0/g, ' ');

function claimOfSentence(l: Locale, text: string, set: ZmanimSet): Claim {
  const hits = READINGS[l].flatMap(([pattern, claim]) => {
    const m = pattern.exec(plain(text));
    return m ? [claim(set, m.slice(1))] : [];
  });
  assert(hits.length === 1, `${l}: ${hits.length ? 'read in two ways' : 'a sentence this smoke cannot read'}: ${text}`);
  return hits[0];
}

// ---- The days ----

const TEL_AVIV: Place = { latitude: 32.0809, longitude: 34.7806, elevationM: 65, timeZone: 'Asia/Jerusalem' };
const JERUSALEM: Place = { latitude: 31.778, longitude: 35.235, elevationM: 754, timeZone: 'Asia/Jerusalem' };
const NEW_YORK: Place = { latitude: 40.7127, longitude: -74.006, elevationM: 10, timeZone: 'America/New_York' };
const PLACES = [TEL_AVIV, JERUSALEM, NEW_YORK].flatMap((place) => [place, { ...place, elevationM: null }]);
const SHORT_DAY = '2026-12-25';
const LONG_DAY = '2026-06-21';
const WINDOW_KEYS = ['SHABBAT_ENDS', 'YOM_TOV_ENDS', 'SHABBAT_YOM_TOV_ENDS', 'CANDLE_LIGHTING_NOT_BEFORE'];

type Case = { community: ZmanimCommunity; set: ZmanimSet; place: Place; day: string; facts: ZmanimDayCounts & { community: ZmanimCommunity }; label: string };
const CASES: Case[] = sets.COMMUNITIES.flatMap((community) =>
  PLACES.flatMap((place) =>
    [SHORT_DAY, LONG_DAY].map((day) => ({
      community, set: sets.zmanimSet(community), place, day, facts: { community, ...dayList.zmanDayCounts(place, community, day, { memo: new Map(), quiet: true }) },
      label: `${community} ${place.timeZone} at ${place.elevationM} ${day}`,
    })),
  ),
);
/** Every row a day can have under the set, with the set's zman it is: its own, and the window rows, which are its end of Shabbat. */
const rowsOf = (community: ZmanimCommunity): Array<[row: string, zman: ZmanKey]> => [
  ...sets.zmanimOfSet(community).map((key): [string, ZmanKey] => [key, key]),
  ...WINDOW_KEYS.filter((key) => key !== 'SHABBAT_ENDS').map((key): [string, ZmanKey] => [key, 'SHABBAT_ENDS']),
];

function run(): void {
  const used = new Set<string>();

  check('every zman of every set, and every window row, says its set\'s own rule in en, he and ru: Tel Aviv, Jerusalem and New York, with a height and without, on a short day and a long one; every sentence in the catalogue is one of them', () => {
    assert(CASES.some((c) => c.facts.heightCounted) && CASES.some((c) => c.facts.inIsrael) && CASES.some((c) => !c.facts.inIsrael), 'the cases cover heights and both places');
    for (const { community, set, facts, label } of CASES) {
      for (const [row, zman] of rowsOf(community)) {
        const want = claimOfRule(zman, set.zmanim[zman]!.rule, set, facts);
        for (const l of LOCALES) {
          const text = how.zmanSentence(t[l], row, facts);
          assert(text, `${label} ${row}: no sentence`);
          const got = claimOfSentence(l, text, set);
          assert(got === want, `${label} ${row} (${l}): "${text}" says ${got}, the set's rule is ${want}`);
          used.add(`${l} ${text}`);
        }
      }
    }
    assert(missing.length === 0, `messages missing: ${show(missing.slice(0, 3))}`);
    for (const l of LOCALES) for (const [key, text] of words(l).filter(([k]) => k.startsWith('how.'))) assert(used.has(`${l} ${text}`), `${l}: ${key} is never picked`);
  });

  check('mincha gedola\'s sentence is picked by the day\'s own unrounded hour: 30 minutes at 60 minutes to the hour, half an hour a moment past it, always half for Chabad, none where the day has no hour; over a year it agrees with the zman itself', () => {
    const at = (community: ZmanimCommunity, hourMs: number | null) => how.zmanSentence(t.en, 'MINCHA_GEDOLA', { community, hourMs, mga: null, heightCounted: false, inIsrael: true });
    const [thirty, half] = [at('sephardi', 3_000_000), at('sephardi', 4_000_000)];
    assert(thirty?.startsWith('30 minutes') && half?.startsWith('Half'), `${thirty} / ${half}`);
    assert(at('sephardi', 3_600_000) === thirty && at('ashkenazi', 3_600_000) === thirty && at('sephardi', 3_600_000.25) === half, 'the edge');
    assert(at('chabad', 3_000_000) === half && at('chabad', 4_000_000) === half && at('sephardi', null) === null, 'Chabad, and a day with no hour');
    for (const community of ['sephardi', 'ashkenazi'] as const) {
      for (let n = 0; n < 365; n++) {
        const day = new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);
        const counts = dayList.zmanDayCounts(TEL_AVIV, community, day, { memo: new Map(), quiet: true });
        const exact = compute.exactZmanimForDay(day, TEL_AVIV, community, { quiet: true });
        const after = (exact.MINCHA_GEDOLA!.getTime() - Date.parse(counts.midday!)) / 60_000;
        const says = how.zmanSentence(t.en, 'MINCHA_GEDOLA', { community, ...counts });
        assert(says === (after > 30.02 ? half : thirty) || Math.abs(after - 30) < 0.02, `${community} ${day}: ${after} minutes, "${says}"`);
      }
    }
  });

  check('a zman the set does not have, or a key no set has, gets no sentence (null), never another set\'s', () => {
    for (const { community, facts, label } of CASES) {
      const own = rowsOf(community).map(([row]) => row);
      for (const key of [...sets.ZMAN_KEYS, 'NOT_A_ZMAN'].filter((k) => !own.includes(k))) assert(how.zmanSentence(t.en, key, facts) === null, `${label}: ${key}`);
    }
    assert(missing.length === 0, show(missing.slice(0, 3)));
  });

  check('what the sentences say of the day is true of the instants: the sunrise row stands after the day\'s start where they say so, and at it where they say that; the same for the sunset; the Magen Avraham\'s day begins at the dawn row and ends after both nightfalls, and his hour is longer than the GRA\'s', () => {
    for (const { community, place, day, facts, label } of CASES) {
      const exact = compute.exactZmanimForDay(day, place, community, { quiet: true });
      const [rise, set] = [exact.NETZ!.getTime() - Date.parse(facts.start!), Date.parse(facts.end!) - exact.SHKIA!.getTime()];
      const says = (row: string): string => claimOfSentence('en', how.zmanSentence(t.en, row, facts)!, sets.zmanimSet(community)).split(':')[3];
      assert(says('NETZ') === (rise > 1000 ? 'earlier' : 'same') && rise >= -1000 && rise < 8 * 60_000, `${label}: the sunrise row is ${rise / 1000} s after the start, the sentence says ${says('NETZ')}`);
      assert(says('SHKIA') === (set > 1000 ? 'later' : 'same') && set >= -1000 && set < 8 * 60_000, `${label}: the sunset row is ${set / 1000} s before the end, the sentence says ${says('SHKIA')}`);
      if (!facts.mga) continue;
      const nights = [exact.TZEIT, exact.TZEIT_LECHUMRA].filter((d): d is Date => !!d);
      assert(Math.abs(Date.parse(facts.mga.start!) - exact.ALOT!.getTime()) <= 1000 && nights.every((d) => Date.parse(facts.mga!.end!) > d.getTime()), `${label}: his day`);
      assert(facts.mga.hourMs! > facts.hourMs!, `${label}: his hour`);
    }
  });

  check('no sentence says 12 but the 12-hours line, and the Magen Avraham\'s that stands in its place: not in a digit, nor in a word', () => {
    for (const l of LOCALES) {
      for (const [key, text] of words(l)) {
        const says = /12|twelve|двенадцат|שתים[ -]עשרה|שנים[ -]עשר/i.test(text);
        assert(says === /^lines\.(hours|mgaDay)\./.test(key), `${l}: ${key} ${says ? 'says 12' : 'does not say the hours are 12'}: ${text}`);
      }
    }
  });

  check('the line under the circle is the community\'s own, with the sets\' own numbers: as seen from the height where one is counted, Chabad\'s 1.583 degrees, the Magen Avraham\'s while his Shema is chosen (72 halachic minutes, or 16.1 degrees) with his hour in minutes', () => {
    for (const { community, set, facts, label } of CASES) {
      for (const l of LOCALES) {
        const line = plain(how.zmanDayLine(t[l], null, facts, l));
        const height = { en: 'height', he: 'מגובה המקום', ru: 'с высоты' }[l];
        assert(line.includes(height) === facts.heightCounted, `${label} (${l}): ${line}`);
        const degrees = set.frame.kind === 'angle' ? num(set.frame.degrees) : null;
        assert(line.replace('12', '').replace(',', '.').match(/\d+(?:\.\d+)?/g)?.join() === (degrees ?? undefined), `${label} (${l}): the numbers of ${line}`);
        assert(how.zmanDayLine(t[l], 'SOF_SHMA_GRA', facts, l) === how.zmanDayLine(t[l], null, facts, l), `${label}: another zman chosen`);
        if (!set.mgaDay) continue;
        assert(show(set.mgaDay.begin) === show(set.zmanim.ALOT!.rule), `${community}: his day begins at another dawn than the row the line names`);
        const his = plain(how.zmanDayLine(t[l], 'SOF_SHMA_MGA', facts, l));
        const end = set.mgaDay.end;
        assert(end.op === 'zmFromSunset' || (end.op === 'angle' && !end.rising), `${community}: his day ends by another rule (${end.op})`);
        const minutes = how.hourMinutes(facts.mga!.hourMs!, l);
        for (const part of [end.op === 'angle' ? num(end.degrees).replace('.', l === 'ru' ? ',' : '.') : `${end.zm} `, minutes, '12']) assert(his.includes(part), `${label} (${l}): no ${part} in ${his}`);
        const halachic = { en: 'halachic minutes', he: 'דקות זמניות', ru: 'галахические минуты' }[l];
        assert(his.includes(halachic) === (end.op === 'zmFromSunset'), `${label} (${l}): ${his}`);
      }
    }
    assert(missing.length === 0, show(missing.slice(0, 3)));
  });

  check('an hour\'s length has one decimal in every language, .0 too: 50.5 and 60.0, Russian 50,5 and 60,0', () => {
    for (const [ms, dot] of [[3_030_000, '50.5'], [3_600_000, '60.0'], [3_636_400, '60.6']] as const) {
      for (const l of LOCALES) assert(how.hourMinutes(ms, l) === (l === 'ru' ? dot.replace('.', ',') : dot), `${l} ${ms}: ${how.hourMinutes(ms, l)}`);
    }
  });

  check('the line that an hour has 60 halachic minutes goes with exactly the zmanim whose sentence says halachic minutes', () => {
    for (const { community, facts, label } of CASES) {
      for (const [row] of rowsOf(community)) assert(how.saysHalachicMinutes(row, community) === how.zmanSentence(t.en, row, facts)!.includes('halachic minutes'), `${label}: ${row}`);
    }
    for (const l of LOCALES) assert(t[l]('zmanim.levels.lines.halachicMinute').includes('60'), `${l}: 60`);
  });

  check('every row has a short name in the three languages, the Baal HaTanya\'s for Chabad\'s Shema and plag; two rows of one set never share one', () => {
    for (const community of sets.COMMUNITIES) {
      for (const l of LOCALES) {
        const names = rowsOf(community).map(([row]) => how.zmanShortName(t[l], { key: row, opinion: sets.zmanimSet(community).zmanim[row as ZmanKey]?.opinion ?? null }));
        assert(names.every((n) => n && !n.includes('zmanim')) && new Set(names).size === names.length, `${community} ${l}: ${show(names)}`);
      }
    }
    for (const [key, name] of [['SOF_SHMA_GRA', 'Latest Shema'], ['PLAG_GRA', 'Plag hamincha']]) {
      assert(how.zmanShortName(t.en, { key, opinion: 'baalHatanya' }) === `${name} (Baal HaTanya)` && how.zmanShortName(t.en, { key, opinion: 'gra' }) === `${name} (GRA)`, key);
    }
    assert(missing.length === 0, show(missing.slice(0, 3)));
  });

  check('the three languages have the same messages with the same arguments, each in its own letters; Russian binds a one-letter word to the next and a dash to the word before it with a no-break space', () => {
    const args = (text: string) => [...text.matchAll(/\{(\w+)/g)].map((m) => m[1]).sort().join();
    const en = new Map(words('en'));
    for (const l of ['he', 'ru'] as const) {
      const own = words(l);
      assert(show(own.map(([k]) => k).sort()) === show([...en.keys()].sort()), `${l}: other keys than en`);
      for (const [key, text] of own) {
        assert(args(text) === args(en.get(key)!), `${l}: ${key}: the arguments of ${text}`);
        // ICU's own words (plural, one, two, other) are not language; a message that is only arguments and numbers has no letters to check
        const letters = text.replace(/\{\w+\}/g, '').replace(/\{\w+, plural,|\b(one|two|few|many|other)\b|[{}#]/g, '');
        assert(!letters.trim() || ((l === 'he' ? /[א-ת]/ : /[А-Яа-яЁё]/).test(letters) && !/[A-Za-z]/.test(letters)), `${l}: ${key} is not in its own letters: ${text}`);
      }
    }
    // The tallit's short name breaks after its "и" on a narrow phone (smoke-zman-levels-words.ts says why)
    for (const [key, text] of words('ru')) if (key !== 'names.MISHEYAKIR') assert(!/(?<![А-Яа-яЁё])[А-Яа-яЁё] /.test(text) && !text.includes(' —'), `ru: ${key} needs a no-break space: ${text}`);
    // An ASCII apostrophe or a brace quotes in ICU: it would be swallowed
    for (const l of LOCALES) for (const [key, text] of words(l)) assert(!text.includes("'") && text.trim() === text, `${l}: ${key}: ${text}`);
  });

  check('client-safe, and no astronomy in it: the picker imports only the Mini App\'s own modules, reads no clock and holds no number of a rule but mincha gedola\'s half hour (what the ring lights, under it, holds the sets\' numbers: smoke-zman-count.ts)', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/lib/calendar-view/zman-how.ts'), 'utf8');
    const from = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    assert(from.length > 0 && from.every((f) => /^\.\/[\w-]+$/.test(f)), `imports ${show(from)}`);
    const [picker, ring] = source.split('// ---- What the ring lights ----');
    assert(ring && ring.includes('zmanCount'), 'the ring\'s part is not where this check looks');
    const code = picker.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert(!/\bDate\b|Math\.(sin|cos)|hebcal/.test(code), 'a clock or a calculation');
    const numbers = [...code.matchAll(/\b\d[\d_.]*\b/g)].map((m) => m[0]).filter((n) => !['1', '2', '60_000', '1_800_000'].includes(n));
    assert(numbers.length === 0, `numbers ${show(numbers)}`);
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

run();
