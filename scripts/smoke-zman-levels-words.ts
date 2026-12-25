// Smoke test for the zmanim screen's own words (calendarHome.zmanim.levels.* in messages/, picked by
// src/lib/calendar-view/zman-levels-words.ts). Spec: docs/superpowers/specs/2026-12-25-zmanim-levels-design.md §2.
//
// What it pins:
//   - the labels the prototype's owner round settled (the arrows, "Back to now", the sun, the date, the Watch or Study group),
//     in he, en and ru, exactly as seen; "Tomorrow", Close, Retry and the failed line are the home's existing words;
//   - a span of time in the three languages at 0, 1, 2, 5, 21 minutes and 1, 2, 5 hours (and the two together): Hebrew's
//     one, two and many, the "and" that takes a hyphen before a number, Russian's no-break spaces;
//   - how far a zman is: in a span, a span ago, now, in less than a minute, and another day by its name, the day by the
//     person's own zone;
//   - the three languages have the same messages with the same arguments, in their own letters, and the picker reads no
//     clock of its own.
//
// Pure: no database, Redis, network or env:
//   npx tsx scripts/smoke-zman-levels-words.ts

import fs from 'node:fs';
import path from 'node:path';
import { createTranslator } from 'next-intl';
import * as words from '../src/lib/calendar-view/zman-levels-words';
import type { ZmanWordsT } from '../src/lib/calendar-view/zman-words';
import { upright } from '../src/lib/zman-levels/middle';

const ROOT = path.resolve(__dirname, '..');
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

const LOCALES = ['en', 'he', 'ru'] as const;
type Locale = (typeof LOCALES)[number];
type Tree = { [key: string]: string | Tree };
const catalogue = Object.fromEntries(LOCALES.map((l) => [l, JSON.parse(fs.readFileSync(path.join(ROOT, `messages/${l}.json`), 'utf8'))])) as Record<Locale, { calendarHome: { zmanim: { levels: Tree } } }>;
const missing: string[] = [];
const t = Object.fromEntries(
  LOCALES.map((l) => [l, createTranslator({ locale: l, messages: catalogue[l] as never, namespace: 'calendarHome' as never, onError: (error) => missing.push(`${l}: ${error.message}`) }) as unknown as ZmanWordsT]),
) as Record<Locale, ZmanWordsT>;

const NB = '\u00a0';
const MIN = 60;
const HOUR = 3600;

check('the labels as the owner saw them: the four arrows, back to now, the sun, the date, the group of two views; and the words the home already has (tomorrow, retry, the failed line)', () => {
  const expected: Record<Locale, Record<string, string>> = {
    he: { openWheel: 'פתיחת הגלגל', openCircle: 'פתיחת היום המלא', backToList: 'חזרה לרשימה', backToWheel: 'חזרה לגלגל', backToNow: 'חזרה לעכשיו', sunLabel: 'השמש: השעה עכשיו', sunAt: 'השמש בשעה', pickDate: 'בחירת תאריך', viewGroup: 'איך להציג את העיגול', tomorrow: 'מחר', retry: 'לנסות שוב', edgeFailed: 'לא הצלחנו לטעון את הזמנים' },
    en: { openWheel: 'Open the wheel', openCircle: 'Open the full day', backToList: 'Back to the list', backToWheel: 'Back to the wheel', backToNow: 'Back to now', sunLabel: 'The sun: the time now', sunAt: 'The sun at', pickDate: 'Pick a date', viewGroup: 'How to show the circle', tomorrow: 'Tomorrow', retry: 'Retry', edgeFailed: 'Couldn’t load the zmanim' },
    ru: { openWheel: 'Открыть колесо', openCircle: 'Открыть весь день', backToList: `Назад к${NB}списку`, backToWheel: `Назад к${NB}колесу`, backToNow: `К${NB}текущему времени`, sunLabel: 'Солнце: время сейчас', sunAt: 'Солнце в', pickDate: 'Выбрать дату', viewGroup: 'Как показать круг', tomorrow: 'Завтра', retry: 'Повторить', edgeFailed: 'Не удалось загрузить зманим' },
  };
  for (const l of LOCALES) {
    const w = words.zmanLevelsWords(t[l], l, 'Asia/Jerusalem');
    const got = { openWheel: w.arrows.openWheel, openCircle: w.arrows.openCircle, backToList: w.arrows.backToList, backToWheel: w.arrows.backToWheel, backToNow: w.backToNow, sunLabel: w.sun.label, sunAt: w.sun.at, pickDate: w.pickDate, viewGroup: w.viewGroup, tomorrow: w.tomorrow, retry: w.retry, edgeFailed: w.edgeFailed };
    assert(show(got) === show(expected[l]), `${l}: ${show(got)}`);
    assert(w.views.watch === { en: 'Watch', he: 'מבט', ru: 'Обзор' }[l] && w.views.study === { en: 'Study', he: 'לימוד', ru: 'Изучение' }[l], `${l}: the views`);
  }
  assert(missing.length === 0, show(missing.slice(0, 3)));
});

const SPANS: Array<[number, Record<Locale, string>]> = [
  [0, { en: 'less than a minute', he: 'פחות מדקה', ru: 'меньше минуты' }],
  [1 * MIN, { en: `1${NB}min`, he: 'דקה', ru: `1${NB}мин` }],
  [2 * MIN, { en: `2${NB}min`, he: '2 דקות', ru: `2${NB}мин` }],
  [5 * MIN, { en: `5${NB}min`, he: '5 דקות', ru: `5${NB}мин` }],
  [21 * MIN, { en: `21${NB}min`, he: '21 דקות', ru: `21${NB}мин` }],
  [1 * HOUR, { en: `1${NB}h`, he: 'שעה', ru: `1${NB}ч` }],
  [2 * HOUR, { en: `2${NB}h`, he: 'שעתיים', ru: `2${NB}ч` }],
  [5 * HOUR, { en: `5${NB}h`, he: '5 שעות', ru: `5${NB}ч` }],
  [1 * HOUR + 1 * MIN, { en: `1${NB}h 1${NB}min`, he: 'שעה ודקה', ru: `1${NB}ч 1${NB}мин` }],
  [2 * HOUR + 1 * MIN, { en: `2${NB}h 1${NB}min`, he: 'שעתיים ודקה', ru: `2${NB}ч 1${NB}мин` }],
  [1 * HOUR + 58 * MIN, { en: `1${NB}h 58${NB}min`, he: 'שעה ו־58 דקות', ru: `1${NB}ч 58${NB}мин` }],
  [2 * HOUR + 27 * MIN, { en: `2${NB}h 27${NB}min`, he: 'שעתיים ו־27 דקות', ru: `2${NB}ч 27${NB}мин` }],
  [12 * HOUR + 59 * MIN, { en: `12${NB}h 59${NB}min`, he: '12 שעות ו־59 דקות', ru: `12${NB}ч 59${NB}мин` }],
  [21 * HOUR + 21 * MIN, { en: `21${NB}h 21${NB}min`, he: '21 שעות ו־21 דקות', ru: `21${NB}ч 21${NB}мин` }],
  [29, { en: 'less than a minute', he: 'פחות מדקה', ru: 'меньше минуты' }],
  [30, { en: `1${NB}min`, he: 'דקה', ru: `1${NB}мин` }],
  [90, { en: `2${NB}min`, he: '2 דקות', ru: `2${NB}мин` }],
  [-5, { en: 'less than a minute', he: 'פחות מדקה', ru: 'меньше минуты' }],
];

check('a span of time, in each language, at 0, 1, 2, 5 and 21 minutes and 1, 2 and 5 hours, and the two together: Hebrew\'s one, two and many, its "and" with a hyphen before a number, and Russian\'s no-break spaces', () => {
  for (const l of LOCALES) {
    for (const [seconds, want] of SPANS) {
      const got = words.spanWords(t[l], seconds);
      assert(got === want[l], `${l} ${seconds} s: "${got}" is not "${want[l]}"`);
    }
  }
  assert(missing.length === 0, show(missing.slice(0, 3)));
});

// 2026-12-25 12:00 in Jerusalem, on a whole minute
const FROM = Date.parse('2026-12-25T10:00:00.000Z');
const at = (seconds: number): number => FROM + seconds * 1000;
const ZONE = 'Asia/Jerusalem';

check('how far a zman is: in a span, a span ago, now, in less than a minute', () => {
  const cases: Array<[number, Record<Locale, string>]> = [
    [1 * HOUR + 58 * MIN, { en: `in 1${NB}h 58${NB}min`, he: 'בעוד שעה ו־58 דקות', ru: `через 1${NB}ч 58${NB}мин` }],
    [-(12 * HOUR + 59 * MIN), { en: `12${NB}h 59${NB}min ago`, he: 'לפני 12 שעות ו־59 דקות', ru: `12${NB}ч 59${NB}мин назад` }],
    [5 * MIN, { en: `in 5${NB}min`, he: 'בעוד 5 דקות', ru: `через 5${NB}мин` }],
    [-1 * MIN, { en: `1${NB}min ago`, he: 'לפני דקה', ru: `1${NB}мин назад` }],
    [2 * HOUR, { en: `in 2${NB}h`, he: 'בעוד שעתיים', ru: `через 2${NB}ч` }],
    [0, { en: 'now', he: 'עכשיו', ru: 'сейчас' }],
    [23 * HOUR + 59 * MIN, { en: `in 23${NB}h 59${NB}min`, he: 'בעוד 23 שעות ו־59 דקות', ru: `через 23${NB}ч 59${NB}мин` }],
  ];
  for (const l of LOCALES) {
    for (const [seconds, want] of cases) {
      const got = words.distanceWords(t[l], l, ZONE, at(seconds), FROM);
      assert(got === want[l], `${l} ${seconds} s: "${got}" is not "${want[l]}"`);
    }
    // The minutes the clock shows, not the seconds between: 12:00:50 to 12:01:10 is one minute away, and two inside the same minute are now
    assert(words.distanceWords(t[l], l, ZONE, FROM + 59_000, FROM) === words.distanceWords(t[l], l, ZONE, FROM, FROM), `${l}: the same minute is now`);
    assert(words.distanceWords(t[l], l, ZONE, FROM + 10_000 + 60_000, FROM + 50_000) === words.distanceWords(t[l], l, ZONE, FROM + 60_000, FROM), `${l}: counted from the minutes the clock shows`);
  }
  // `until` is always "in": a zman in the same minute is less than a minute away, not now
  const soon: Record<Locale, string> = { en: 'in less than a minute', he: 'בעוד פחות מדקה', ru: 'меньше чем через минуту' };
  for (const l of LOCALES) {
    assert(words.untilWords(t[l], at(20), FROM) === soon[l], `${l}: ${words.untilWords(t[l], at(20), FROM)}`);
    assert(words.untilWords(t[l], at(2 * HOUR), FROM) === words.distanceWords(t[l], l, ZONE, at(2 * HOUR), FROM), `${l}: until is the distance within a day`);
  }
  assert(missing.length === 0, show(missing.slice(0, 3)));
});

check('a zman more than a day away is the day it falls on, by the person\'s zone, in the language\'s own words; less than a day is a span even across midnight', () => {
  const day = 24 * HOUR;
  const want: Record<Locale, Record<number, string>> = {
    en: { 1: 'tomorrow', 3: 'in 3 days', [-1]: 'yesterday', [-3]: '3 days ago' },
    he: { 1: 'מחר', 3: 'בעוד 3 ימים', [-1]: 'אתמול', [-3]: 'לפני 3 ימים' },
    ru: { 1: 'завтра', 3: 'через 3 дня', [-1]: 'вчера', [-3]: '3 дня назад' },
  };
  for (const l of LOCALES) {
    for (const days of [1, 3, -1, -3]) {
      const got = words.distanceWords(t[l], l, ZONE, at(days * day), FROM).replace(/\u00a0/g, ' ');
      assert(got === want[l][days], `${l} ${days}: "${got}"`);
    }
  }
  // 23:30 in Jerusalem, a zman an hour later (00:30 tomorrow) is "in 1 h"; 24 hours later is tomorrow; the same instants in UTC are the same date
  const lateNight = Date.parse('2026-12-25T21:30:00.000Z');
  assert(words.distanceWords(t.en, 'en', ZONE, lateNight + HOUR * 1000, lateNight) === `in 1${NB}h`, 'across midnight within a day');
  assert(words.distanceWords(t.en, 'en', ZONE, lateNight + 24 * HOUR * 1000, lateNight) === 'tomorrow', 'a day later');
  // 25 hours after 12:00 is 13:00 on the next day: tomorrow; 24 hours before 12:00 is yesterday
  assert(words.distanceWords(t.en, 'en', ZONE, FROM + 25 * HOUR * 1000, FROM) === 'tomorrow', '25 hours');
  // The day is the person's zone's: 21:30 UTC on the 25th is 23:30 on the 25th in Jerusalem, and 25 hours later is the 27th there but the 26th in UTC
  assert(words.distanceWords(t.en, 'en', ZONE, lateNight + 25 * HOUR * 1000, lateNight) === 'in 2 days' && words.distanceWords(t.en, 'en', 'UTC', lateNight + 25 * HOUR * 1000, lateNight) === 'tomorrow', 'the zone decides the day');
  assert(words.distanceWords(t.en, 'en', 'No/Such_Zone', FROM + 2 * HOUR * 1000, FROM) === `in 2${NB}h`, 'a zone Intl does not know does not throw');
});

check('the three languages have the same messages with the same arguments, each in its own letters (ICU syntax aside); Russian binds a one-letter word to the next', () => {
  const leaves = (node: Tree | string, at_ = ''): Array<[string, string]> => (typeof node === 'string' ? [[at_, node]] : Object.entries(node).flatMap(([k, v]) => leaves(v, at_ ? `${at_}.${k}` : k)));
  const own = (l: Locale): Array<[string, string]> => leaves(catalogue[l].calendarHome.zmanim.levels);
  const ids = (text: string) => [...text.matchAll(/\{(\w+)/g)].map((m) => m[1]).sort().join();
  const en = new Map(own('en'));
  for (const l of ['he', 'ru'] as const) {
    assert(show(own(l).map(([k]) => k).sort()) === show([...en.keys()].sort()), `${l}: other keys than en`);
    for (const [key, text] of own(l)) {
      assert(ids(text) === ids(en.get(key)!), `${l}: ${key}: the arguments of ${text}`);
      const letters = text.replace(/\{\w+\}/g, '').replace(/\{\w+, plural,|\b(one|two|few|many|other)\b|[{}#]/g, '');
      assert(!letters.trim() || ((l === 'he' ? /[א-ת]/ : /[А-Яа-яЁё]/).test(letters) && !/[A-Za-z]/.test(letters)), `${l}: ${key} is not in its own letters: ${text}`);
    }
  }
  // But the tallit's short name: beside the ring of a 360 px phone it breaks after its "и" as the owner saw it; "и тфилин" in one line has no room there, and its label would go far down from its dot
  for (const [key, text] of own('ru')) if (key !== 'names.MISHEYAKIR') assert(!/(?<![А-Яа-яЁё])[А-Яа-яЁё] /.test(text), `ru: ${key} needs a no-break space: ${text}`);
  for (const l of LOCALES) for (const [key, text] of own(l)) assert(!text.includes("'") && text.trim() === text, `${l}: ${key}: ${text}`);
});

check('the middle of the wheel and the circle breaks no hyphenated word, and leaves no preposition alone on a line: a number stays with the word before it where the messages bind the two, else with the one after it; a fraction reads the same way inside Hebrew', () => {
  const [WJ, LRI, PDI] = ['\u2060', '\u2066', '\u2069'];
  const cases: Array<[string, string]> = [
    ['Плаг а-минха (Баал а-Тания)', `Плаг а${WJ}-${WJ}минха (Баал а${WJ}-${WJ}Тания)`],
    [`Через${NB}3 галахических часа`, `Через${NB}3 галахических часа`],
    [`За${NB}1¼ галахического часа до заката`, `За${NB}${LRI}1¼${PDI} галахического часа до заката`],
    ['After 3 halachic hours', `After 3${NB}halachic hours`],
    ['13½ דקות זמניות', `${LRI}13½${PDI}${NB}דקות זמניות`],
    ['3 שעות', `3${NB}שעות`],
    ['16,1° ниже', '16,1° ниже'],
  ];
  for (const [text, want] of cases) assert(upright(text) === want, `${show(text)}: ${show(upright(text))}, not ${show(want)}`);
  const how = (node: Tree | string): string[] => (typeof node === 'string' ? [node] : Object.values(node).flatMap(how));
  for (const text of how(catalogue.ru.calendarHome.zmanim.levels.how)) assert(!/(За|Через) \d/.test(text), `ru: a preposition may stand alone at a line's end: ${text}`);
});

check('client-safe: the picker imports only the Mini App\'s own modules, reads no clock and holds no number but a minute and the day', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/lib/calendar-view/zman-levels-words.ts'), 'utf8');
  const from = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert(from.length > 0 && from.every((f) => /^\.\/[\w-]+$/.test(f)), `imports ${show(from)}`);
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert(!/\bDate\.now|new Date\(\)|hebcal|setTimeout|document\.|window\./.test(code), 'a clock or a side effect');
  const numbers = [...code.matchAll(/\b\d[\d_.]*\b/g)].map((m) => m[0]).filter((n) => !['0', '1', '60', '60_000', '1440'].includes(n));
  assert(numbers.length === 0, `numbers ${show(numbers)}`);
});

let failed = 0;
for (const r of results) {
  console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
  if (!r.ok) failed++;
}
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed === 0 ? 0 : 1);
