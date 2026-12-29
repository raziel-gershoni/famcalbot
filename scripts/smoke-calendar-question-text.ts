// Smoke test for the answer's text (src/services/calendar-questions/text.ts; spec
// docs/superpowers/specs/2026-12-17-calendar-questions-design.md §6.7-6.8): day headers in order, 24 h times, whose a
// line is, the birthday's age, the 25-line cap, the spoken form, the Hebrew direction, escaping, the Google note, the
// empty and refused answers, and the strings in three languages. The real message catalogues; nothing else.
//
//   npx tsx scripts/smoke-calendar-question-text.ts

import fs from 'fs';
import path from 'path';
import type { Person } from '../src/services/ask-in-chat/people';
import type { AnswerItem, FoundAnswer } from '../src/services/calendar-questions/find';
import type { AskedQuestion, QuestionWindow } from '../src/services/calendar-questions/types';
import { answerText, wordsFor, type AnswerWords } from '../src/services/calendar-questions/text';
import { leadRtl } from '../src/services/ask-in-chat/text';
import { isolateLtr } from '../src/lib/bidi-isolate';
import type { ModelReply } from '../src/services/calendar-questions/reply';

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
const show = (v: unknown) => JSON.stringify(v);
/** A template's text before its first placeholder: what any filled copy of it holds. */
const stem = (template: string) => template.split('{')[0].trim();
const fill = (template: string, values: Record<string, string>) => template.replace(/\{(\w+)\}/g, (w, k: string) => values[k] ?? w);

const TZ = 'Asia/Jerusalem';
const DANA: Person = { key: 'partner', kind: 'partner', name: 'Dana', aliases: ['dana'], calendarIds: ['native:dana'] };
const item = (day: string, startTime: string | null, title: string, more: Partial<AnswerItem> = {}): AnswerItem => ({
  day, startTime, endTime: null, place: null, title, whose: null, kind: 'event', ...more,
});
const found = (items: AnswerItem[], more: Partial<FoundAnswer> = {}): FoundAnswer => ({
  from: '2026-12-17', to: '2026-12-18', items, googleGap: false, unknownPerson: false, candidatesCut: 0, ...more,
});
const daysWindow = (days: string[]): QuestionWindow => ({ kind: 'days', days, range: { kind: 'day' } });
const q = (window: QuestionWindow, more: Partial<AskedQuestion> = {}): AskedQuestion => ({ kind: 'question', window, what: null, direction: 'next', who: null, ...more });
const TWO_DAYS = q(daysWindow(['2026-12-17', '2026-12-18']));

async function main() {
  const en: AnswerWords = { ...(await wordsFor('en')), tz: TZ, culture: null };
  const he: AnswerWords = { ...(await wordsFor('he')), tz: TZ, culture: 'jewish' };

  await check('two days: headers in order, 24 h times, whose on the partner\'s line only', () => {
    const out = answerText(found([
      item('2026-12-17', '16:00', 'Gym'),
      item('2026-12-17', '18:00', 'Yoga', { whose: DANA }),
      item('2026-12-18', '09:00', 'Swim'),
    ]), TWO_DAYS, en);
    const thursday = out.html.indexOf('Thursday, December 17');
    const friday = out.html.indexOf('Friday, December 18');
    assert(thursday >= 0 && friday > thursday, out.html);
    assert(out.html.includes('16:00 Gym\n') && out.html.includes('18:00 Yoga (Dana)') && out.html.includes('09:00 Swim'), out.html);
    assert(out.lines === 3, String(out.lines));
  });

  await check('a nameless partner is called by the language\'s word', () => {
    const out = answerText(found([item('2026-12-17', '18:00', 'Yoga', { whose: { ...DANA, name: null } })]), TWO_DAYS, en);
    assert(out.html.includes('18:00 Yoga (Partner)'), out.html);
  });

  await check('an all-day birthday shows the age and no time; a camp its last day', () => {
    const out = answerText(found([
      item('2026-12-17', null, 'Noa', { kind: 'birthday', age: 9 }),
      item('2026-12-17', null, 'Camp', { lastDay: '2026-12-19' }),
    ]), TWO_DAYS, en);
    assert(out.html.includes(`Noa (${fill(en.t.birthdayAge, { age: '9' })})`), out.html);
    assert(out.html.includes(`Camp (${fill(en.t.until, { date: '19.12' })})`), out.html);
    assert(!/\d\d:\d\d Noa/.test(out.html), 'a time on the birthday');
  });

  await check('30 items: 25 lines, then "and 5 more"', () => {
    const many = Array.from({ length: 30 }, (_, i) => item('2026-12-17', `${String(8 + Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`, `Item ${i}`));
    const out = answerText(found(many), TWO_DAYS, en);
    assert(out.lines === 25, String(out.lines));
    assert(out.html.includes('Item 24') && !out.html.includes('Item 25'), 'not the first 25');
    assert(out.html.includes(fill(en.t.moreLines, { count: '5' })), out.html);
    assert(out.spoken.includes('Item 2') && !out.spoken.includes('Item 3'), out.spoken);
    assert(out.spoken.includes(fill(en.t.moreLines, { count: '27' })), out.spoken);
    assert(!/<[a-z/]/.test(out.spoken), `HTML in the spoken form: ${out.spoken}`);
  });

  await check('Hebrew: the text and a Latin line start in the right-to-left direction', () => {
    const out = answerText(found([item('2026-12-20', '16:00', 'Zoom')]), q({ kind: 'open' }, { what: 'Zoom' }), he);
    assert(out.html.startsWith('\u200F'), show(out.html.slice(0, 12)));
    assert(out.html === leadRtl(out.html, 'he'), 'not led');
    const line = out.html.split('\n').find(l => l.includes('Zoom') && l.includes('16:00'));
    assert(line && line.startsWith('\u200F'), show(line));
  });

  await check('a title, a name and the thing are escaped', () => {
    const out = answerText(found([item('2026-12-17', '10:00', '<b>x</b>', { whose: { ...DANA, name: 'A&B' } })]), q({ kind: 'open' }, { what: '<i>' }), en);
    assert(out.html.includes('&lt;b&gt;x&lt;/b&gt;') && !out.html.includes('<b>x</b>'), out.html);
    assert(out.html.includes('(A&amp;B)') && out.html.includes('&lt;i&gt;'), out.html);
  });

  await check('googleGap adds its note and keeps the items', () => {
    const out = answerText(found([item('2026-12-17', '16:00', 'Gym')], { googleGap: true }), TWO_DAYS, en);
    assert(out.html.includes(en.t.googleGap) && out.html.includes('16:00 Gym'), out.html);
  });

  await check('the empty, unknown and refused answers use their own lines', () => {
    const nothing = answerText(found([]), TWO_DAYS, en);
    assert(nothing.html.includes(stem(en.t.nothingOn)) && nothing.lines === 0, nothing.html);
    const notFound = answerText(found([]), q({ kind: 'open' }, { what: 'dentist' }), en);
    assert(notFound.html.includes(stem(en.t.notFound)) && notFound.html.includes('dentist'), notFound.html);
    const unknown = answerText(found([], { unknownPerson: true }), q(daysWindow(['2026-12-17']), { who: { kind: 'person', name: 'Zed', spellings: [] } }), en);
    assert(unknown.html.includes(stem(en.t.unknownPerson)) && unknown.html.includes('Zed'), unknown.html);
    const tooMany = answerText(found([]), q({ kind: 'tooManyDays' }), en);
    assert(tooMany.html === en.t.tooManyDays, tooMany.html);
    const outOfRange = answerText(found([]), q({ kind: 'outOfRange' }), en);
    assert(outOfRange.html === en.t.outOfRange, outOfRange.html);
  });

  await check('every bot.calendarQuestion key is in he, en and ru, none empty, the same placeholders', () => {
    const ROOT = path.resolve(__dirname, '..');
    const flat = (o: Record<string, unknown>, prefix = ''): Record<string, string> =>
      Object.entries(o).reduce<Record<string, string>>((acc, [k, v]) => (typeof v === 'string' ? { ...acc, [prefix + k]: v } : { ...acc, ...flat(v as Record<string, unknown>, `${prefix}${k}.`) }), {});
    const of = (lang: string) => flat(JSON.parse(fs.readFileSync(path.join(ROOT, 'messages', `${lang}.json`), 'utf8')).bot.calendarQuestion ?? {});
    const [enKeys, heKeys, ruKeys] = ['en', 'he', 'ru'].map(of);
    const needed = ['heading', 'headingThing', 'nothingOn', 'notFound', 'moreLines', 'googleGap', 'unknownPerson', 'tooManyDays', 'outOfRange', 'couldNotRead', 'proOnly', 'plansButton'];
    for (const key of needed) assert(key in enKeys, `en lacks ${key}`);
    for (const [lang, keys] of [['he', heKeys], ['ru', ruKeys]] as const) {
      assert(show(Object.keys(keys).sort()) === show(Object.keys(enKeys).sort()), `${lang} keys differ`);
      for (const [key, value] of Object.entries(keys)) {
        assert(value.trim(), `${lang} ${key} empty`);
        const holes = (s: string) => show((s.match(/\{\w+\}/g) ?? []).sort());
        assert(holes(value) === holes(enKeys[key]), `${lang} ${key} placeholders differ`);
      }
    }
    assert(enKeys.proOnly === 'Adding events by message and asking about your calendar come with Pro.', enKeys.proOnly);
  });

  // The model's answer (spec §14.2 step 6)
  const NOA: Person = { key: 'kid:noa', kind: 'kid', name: 'Noa', aliases: ['noa'], calendarIds: ['native:kid'] };
  const AVI: Person = { key: 'kid:avi', kind: 'kid', name: 'Avi', aliases: ['avi'], calendarIds: ['native:avi'] };
  const KIDS = [
    item('2026-12-18', '08:15', 'School', { endTime: '14:30', whose: NOA }),
    item('2026-12-18', '07:30', 'Kindergarten', { endTime: '13:00', whose: AVI }),
    item('2026-12-18', null, 'Camp', { endTime: '12:00', lastDay: '2026-12-19' }),
    item('2026-12-18', null, 'Hanukkah', { kind: 'holiday' }),
  ];
  const FRIDAY = q(daysWindow(['2026-12-18']));
  const reply = (answer: string, show: number[], times: ModelReply['times'] = 'span'): ModelReply => ({ answer, show, times });

  await check('a reply: the answer bold with its tokens filled, then the shown items in its order, span times', () => {
    const out = answerText(found(KIDS), FRIDAY, en, reply('The kids finish by {end:1} on {day:1}; Noa is last.', [1, 0, 2]));
    const lines = out.html.split('\n');
    assert(lines[0] === '<b>The kids finish by 14:30 on Friday 18.12; Noa is last.</b>', show(lines[0]));
    assert(lines[1] === '', show(lines));
    assert(lines[2] === '07:30–13:00 Kindergarten (Avi)' && lines[3] === '08:15–14:30 School (Noa)', show(lines));
    assert(lines[4] === 'Camp (until 19.12 12:00)', show(lines[4]));
    assert(!out.html.includes('Hanukkah') && out.lines === 3, out.html);
  });

  await check('a reply with start times lists the starts as before; no show is the answer alone', () => {
    const starts = answerText(found(KIDS), FRIDAY, en, reply('Two schools today.', [1, 0], 'start'));
    assert(starts.html.includes('\n07:30 Kindergarten (Avi)') && starts.html.includes('\n08:15 School (Noa)'), starts.html);
    const alone = answerText(found(KIDS), FRIDAY, en, reply('Noa finishes last, at {end:1}.', []));
    assert(alone.html === '<b>Noa finishes last, at 14:30.</b>' && alone.lines === 0, alone.html);
    assert(alone.spoken === 'Noa finishes last, at 14:30.', alone.spoken);
  });

  await check('a reply in Hebrew: times isolated left to right, every line led right to left', () => {
    const out = answerText(found(KIDS), FRIDAY, he, reply('הילדים מסיימים עד {end:1}.', [1, 0]));
    assert(out.html.includes(`עד ${isolateLtr('14:30')}`), show(out.html));
    assert(out.html.includes(isolateLtr('07:30–13:00')), show(out.html));
    for (const line of out.html.split('\n').filter(Boolean)) assert(line.startsWith('‏'), show(line));
  });

  await check('a reply in Russian fills {day:N} with Ask in a chat\'s short day', async () => {
    const ru: AnswerWords = { ...(await wordsFor('ru')), tz: TZ, culture: null };
    const out = answerText(found(KIDS), FRIDAY, ru, reply('Всё закончится к {end:1}, {day:1}.', [0]));
    assert(out.html.startsWith('<b>Всё закончится к 14:30, пятница, 18.12.</b>'), show(out.html.split('\n')[0]));
  });

  await check('an event on two people\'s calendars is one line with both names; the asker\'s own names nobody', () => {
    const play = item('2026-12-17', '18:00', 'Play', { whose: NOA, alsoWhose: [AVI] });
    const own = item('2026-12-17', '20:00', 'Dinner', { alsoWhose: [DANA] });
    const out = answerText(found([play, own]), TWO_DAYS, en).html;
    assert(out.includes(`18:00 Play (${NOA.name}, ${AVI.name})`), out);
    assert(/20:00 Dinner(?! \()/.test(out) && !out.includes('Dana'), out);
  });

  await check('a reply whose items fall on several days: a day line at every change of day, in the model\'s order', () => {
    const items = [
      item('2026-12-17', '16:00', 'Gym', { endTime: '17:00' }),
      item('2026-12-18', '09:00', 'Swim', { endTime: '10:00' }),
      item('2026-12-17', '18:00', 'Yoga', { endTime: '19:00' }),
    ];
    const out = answerText(found(items), TWO_DAYS, en, reply('Here is when each ends.', [0, 1, 2]));
    const heads = out.html.split('\n').filter(l => /^<b>(Thursday|Friday)/.test(l));
    assert(show(heads) === show(['<b>Thursday, December 17</b>', '<b>Friday, December 18</b>', '<b>Thursday, December 17</b>']), show(heads));
    // Items of one day in a two-day question: that day's line once, so the answer shows which day
    const oneDay = answerText(found(items), TWO_DAYS, en, reply('Thursday only.', [0, 2]));
    assert(oneDay.html.split('<b>Thursday, December 17</b>').length === 2 && !oneDay.html.includes('Friday'), oneDay.html);
  });

  await check('a reply: escaped, 25 lines then "and N more", the spoken form, the Google note', () => {
    const many = Array.from({ length: 30 }, (_, i) => item('2026-12-18', `${String(8 + Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`, `Item ${i}`));
    const out = answerText(found(many, { googleGap: true }), FRIDAY, en, reply('<i>All</i> & more', many.map((_, i) => i), 'start'));
    assert(out.html.startsWith('<b>&lt;i&gt;All&lt;/i&gt; &amp; more</b>'), out.html.slice(0, 60));
    assert(out.lines === 25 && out.html.includes(fill(en.t.moreLines, { count: '5' })) && out.html.endsWith(en.t.googleGap), out.html.slice(-120));
    const spoken = out.spoken.split('\n');
    assert(spoken[0] === '<i>All</i> & more' && spoken[1] === '08:00 Item 0' && spoken.length === 6, show(spoken));
    assert(spoken[4] === fill(en.t.moreLines, { count: '27' }) && spoken[5] === en.t.googleGap, show(spoken));
  });

  await check('no reply: the same text as before', () => {
    const items = [item('2026-12-18', '07:30', 'Kindergarten', { endTime: '13:00', whose: AVI })];
    assert(show(answerText(found(items), FRIDAY, en)) === show(answerText(found(items), FRIDAY, en, null)), 'differs');
    assert(answerText(found(items), FRIDAY, en).html.includes('\n07:30 Kindergarten (Avi)'), 'no start line');
  });

  await check('an item that runs past its day: {end:N} names its last day; span lines carry the end in the until tag', () => {
    const items = [
      item('2026-12-21', '09:00', 'Conference', { endTime: '17:00', lastDay: '2026-12-23' }),
      item('2026-12-21', null, 'Retreat', { endTime: '10:00', lastDay: '2026-12-22' }),
      item('2026-12-21', null, 'Camp', { endTime: '13:00' }),
    ];
    const out = answerText(found(items), q(daysWindow(['2026-12-21'])), en, reply('The conference ends {end:1}.', [0, 1, 2]));
    const lines = out.html.split('\n');
    assert(lines[0] === '<b>The conference ends Wednesday 23.12 17:00.</b>', show(lines[0]));
    assert(lines[2] === '09:00 Conference (until 23.12 17:00)' && lines[3] === 'Retreat (until 22.12 10:00)' && lines[4] === 'until 13:00 Camp', show(lines));
  });

  await check('a reply outside one named day always shows the day of what it lists', () => {
    const items = [item('2026-12-21', '10:00', 'Meeting', { endTime: '11:00' })];
    const open = answerText(found(items), q({ kind: 'open' }, { what: 'meeting' }), en, reply('Your next meeting is at {start:1}.', [0]));
    assert(open.html.includes('<b>Monday, December 21</b>'), open.html);
    const named = answerText(found(items), q(daysWindow(['2026-12-21'])), en, reply('At {start:1}.', [0]));
    assert(!named.html.includes('<b>Monday, December 21</b>'), named.html);
  });

  await check('an English heading that starts in Hebrew is led left to right inside the bold', () => {
    const out = answerText(found(KIDS), FRIDAY, en, reply('חוג ציור is at {start:1}.', []));
    assert(out.html.startsWith('<b>‎חוג ציור'), show(out.html.slice(0, 12)));
  });

  await check('a Russian answer that starts with a token starts with a capital', async () => {
    const ru: AnswerWords = { ...(await wordsFor('ru')), tz: TZ, culture: null };
    const out = answerText(found(KIDS), FRIDAY, ru, reply('{day:1} у вас школа.', []));
    assert(out.html.startsWith('<b>Пятница, 18.12 у вас школа.</b>') && out.spoken.startsWith('Пятница, 18.12'), show(out.html));
  });

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : `: ${r.reason}`}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exit(1);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
