// Smoke test for finding what a question about one's own calendar asks for (src/services/calendar-questions/find.ts;
// spec docs/superpowers/specs/2026-12-17-calendar-questions-design.md §6.5-6.6): the window read, whose each item is,
// the asked person, a range within the day, the series rule, the matcher and its 1,500 cut, Google failing, the
// holidays by culture (summaryHolidays: the weekly portion is left out there, smoke-hebrew-holidays). Every dependency is a fake: no database, no Google, no model.
//
//   npx tsx scripts/smoke-calendar-question-find.ts

import type { CalendarAssignment, CalendarEvent, UserConfig } from '../src/types';
import type { DigestEvents, DigestRead } from '../src/services/calendar-read/digest';
import type { Holiday } from '../src/services/hebrew-holidays';
import type { AskedQuestion, QuestionWindow } from '../src/services/calendar-questions/types';
import { findAnswer, type FindDeps } from '../src/services/calendar-questions/find';
import { startOfLocalDay } from '../src/utils/day-events';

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

const IL = 'Asia/Jerusalem';
const NY = 'America/New_York';
const NOW = new Date('2026-12-17T08:00:00Z'); // Thursday 10:00 in Israel
const user = (culture: string | null = 'jewish') => ({ id: 'u1', name: 'Avi', culture, pairingId: null }) as unknown as UserConfig;

const ASSIGNMENTS: CalendarAssignment[] = [
  { calendarId: 'native:me', labels: ['primary'], name: 'Mine', color: '' },
  { calendarId: 'native:dana', labels: ['spouse'], name: 'Dana', color: '', personName: 'Dana' },
  { calendarId: 'native:kid', labels: ['kids'], name: 'Noa', color: '', personName: 'Noa' },
];

const ev = (summary: string, calendarId: string, start: string, end: string, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  summary, start, end, calendarName: calendarId, calendarId, ...extra,
});

interface ReadCall { start: Date; end: Date; tz: string; ids: readonly string[]; read: DigestRead }

/** Fake deps: the reader keeps the calls and returns the events on the asked calendars that touch [start, end]. */
function deps(events: CalendarEvent[], extra: Partial<FindDeps> & { gap?: 'unavailable'; throws?: string } = {}) {
  const calls: ReadCall[] = [];
  const matchCalls: CalendarEvent[][] = [];
  const holidayCalls: string[][] = [];
  const d: FindDeps = {
    now: NOW,
    calendarsOf: async () => ({ assignments: ASSIGNMENTS, partnerOwned: new Set<string>() }),
    partnerOf: async () => ({ name: 'Dana' }),
    reader: {
      DEFAULT_ON_DEMAND_READ: { mode: 'onDemand', deadlineMs: 10_000 },
      readLookaheadEvents: async (_u, start, end, tz, ids, read) => {
        calls.push({ start, end, tz, ids, read });
        if (extra.throws) throw new Error(extra.throws);
        const instant = (s: string, allDayTz: string) => (s.includes('T') ? Date.parse(s) : startOfLocalDay(s, allDayTz).getTime());
        const found = events.filter(e => ids.includes(e.calendarId) && instant(e.start, tz) <= end.getTime() && instant(e.end, tz) > start.getTime());
        const out = found as DigestEvents;
        if (extra.gap) out.googleGap = extra.gap;
        return out;
      },
    },
    holidays: (from, to, lang) => {
      holidayCalls.push([from, to, lang]);
      const h = (title: string, kind: Holiday['kind']): Holiday => ({ title, brief: title, chag: false, kind });
      return { '2026-12-17': [h('Fast of Tevet', 'fast')] };
    },
    match: async (_description, candidates) => {
      matchCalls.push(candidates);
      return candidates.flatMap((c, i) => (/dentist|haircut/i.test(c.summary) ? [i] : []));
    },
    ...extra,
  };
  return { d, calls, matchCalls, holidayCalls };
}

const days = (list: string[], range: AskedQuestion extends { window: infer W } ? W extends { kind: 'days'; range: infer R } ? R : never : never = { kind: 'day' }): QuestionWindow => ({ kind: 'days', days: list, range });
const q = (window: QuestionWindow, more: Partial<AskedQuestion> = {}): AskedQuestion => ({ kind: 'question', window, what: null, direction: 'next', who: null, ...more });

const THURSDAY = [
  ev('Gym', 'native:me', '2026-12-17T14:00:00Z', '2026-12-17T15:00:00Z'),
  ev('Yoga', 'native:dana', '2026-12-17T16:00:00Z', '2026-12-17T17:00:00Z'),
  ev('Piano', 'native:kid', '2026-12-17T12:00:00Z', '2026-12-17T13:00:00Z'),
  ev('Friday swim', 'native:me', '2026-12-18T07:00:00Z', '2026-12-18T08:00:00Z'),
];

async function main() {
  await check('a day lists everyone\'s items; whose is set for others only', async () => {
    const { d, calls } = deps(THURSDAY);
    const found = await findAnswer(user(null), q(days(['2026-12-17'])), IL, 'en', d);
    assert(found.from === '2026-12-17' && found.to === '2026-12-17', show([found.from, found.to]));
    const titles = found.items.map(i => i.title);
    assert(show(titles) === show(['Piano', 'Gym', 'Yoga']), show(titles));
    const whose = Object.fromEntries(found.items.map(i => [i.title, i.whose?.name ?? null]));
    assert(whose.Gym === null && whose.Yoga === 'Dana' && whose.Piano === 'Noa', show(whose));
    assert(found.items.find(i => i.title === 'Gym')?.startTime === '16:00', 'Gym not at 16:00');
    assert(calls.length === 1 && calls[0].start.toISOString() === '2026-12-16T22:00:00.000Z', show(calls.map(c => c.start)));
    assert(calls[0].read.mode === 'onDemand', 'not the on-demand read');
    assert(!found.googleGap && !found.unknownPerson, 'flags set');
  });

  await check('a named person keeps only their calendars', async () => {
    const { d, calls } = deps(THURSDAY);
    const found = await findAnswer(user(null), q(days(['2026-12-17']), { who: { kind: 'person', name: 'Dana', spellings: ['דנה'] } }), IL, 'en', d);
    assert(show(found.items.map(i => i.title)) === show(['Yoga']), show(found.items.map(i => i.title)));
    assert(show(calls[0].ids) === show(['native:dana']), show(calls[0].ids));
  });

  await check('an unknown name: unknownPerson and no read', async () => {
    const { d, calls } = deps(THURSDAY);
    const found = await findAnswer(user(), q(days(['2026-12-17']), { who: { kind: 'person', name: 'Zed', spellings: [] } }), IL, 'en', d);
    assert(found.unknownPerson && found.items.length === 0, show(found));
    assert(calls.length === 0, 'the reader was called');
  });

  // Final review I3: a name inside the thing asked about ("Noa's birthday") is no reason to read only that person's
  // calendars, or to answer that nobody has that name: a birthday sits on the family's or the birthdays calendar.
  const birthdays = (_d: string, candidates: CalendarEvent[]) => Promise.resolve(candidates.flatMap((c, i) => (/birthday|piano/i.test(c.summary) ? [i] : [])));
  await check('a thing with a named person: every calendar is read, the person\'s own matches kept when there are any', async () => {
    const yearOpen = q({ kind: 'open' }, { what: "Noa's birthday", who: { kind: 'person', name: 'Noa', spellings: [] } });
    const onFamily = deps([ev("Noa's birthday", 'native:me', '2027-02-03', '2027-02-04')], { match: birthdays });
    const found = await findAnswer(user(null), yearOpen, IL, 'en', onFamily.d);
    assert(show(found.items.map(i => i.title)) === show(["Noa's birthday"]) && !found.unknownPerson, show(found));
    assert(show(onFamily.calls[0].ids) === show(ASSIGNMENTS.map(a => a.calendarId)), show(onFamily.calls[0].ids));

    const nobody = deps([ev("Zed's birthday", 'native:me', '2027-02-03', '2027-02-04')], { match: birthdays });
    const zed = await findAnswer(user(null), q({ kind: 'open' }, { what: "Zed's birthday", who: { kind: 'person', name: 'Zed', spellings: [] } }), IL, 'en', nobody.d);
    assert(!zed.unknownPerson && zed.items.length === 1, show(zed));

    const both = deps([
      ev('Piano', 'native:kid', '2026-12-20T12:00:00Z', '2026-12-20T13:00:00Z'),
      ev('Piano', 'native:dana', '2026-12-21T12:00:00Z', '2026-12-21T13:00:00Z'),
    ], { match: birthdays });
    const dana = await findAnswer(user(null), q({ kind: 'open' }, { what: 'piano', direction: 'all', who: { kind: 'person', name: 'Dana', spellings: [] } }), IL, 'en', both.d);
    assert(dana.items.length === 1 && dana.items[0].whose?.name === 'Dana', show(dana.items));
  });

  // Final review I5: the summary shows open reminders only (shapeDayReminders drops a done one)
  await check('a done reminder is not listed; an open one is', async () => {
    const reminder = (summary: string, done: boolean) =>
      ev(summary, 'native:me', '2026-12-17T06:00:00Z', '2026-12-17T06:00:00Z', { eventType: 'reminder', reminder: { ownerIsViewer: true, creatorIsViewer: true, done } });
    const { d } = deps([reminder('Call mom', true), reminder('Pay rent', false)]);
    const found = await findAnswer(user(null), q(days(['2026-12-17'])), IL, 'en', d);
    assert(show(found.items.map(i => i.title)) === show(['Pay rent']), show(found.items));
  });

  // Final review M1 (graded up): the summary leaves out last night's tail that ends before 06:00 (daySpanOf)
  await check('last night\'s event that ended before 06:00 is not on today; one that runs past 06:00 is', async () => {
    const { d } = deps([
      ev('Party', 'native:me', '2026-12-16T20:00:00Z', '2026-12-17T00:30:00Z'), // 22:00-02:30 in Israel
      ev('Night shift', 'native:me', '2026-12-16T20:00:00Z', '2026-12-17T05:00:00Z'), // 22:00-07:00
    ]);
    const found = await findAnswer(user(null), q(days(['2026-12-17'])), IL, 'en', d);
    assert(show(found.items.map(i => i.title)) === show(['Night shift']), show(found.items));
  });

  await check('a camp from yesterday to tomorrow, asked today: listed on today with its last day', async () => {
    const { d } = deps([ev('Camp', 'native:kid', '2026-12-16', '2026-12-19')]);
    const found = await findAnswer(user(null), q(days(['2026-12-17'])), IL, 'en', d);
    assert(found.items.length === 1, show(found.items));
    const camp = found.items[0];
    assert(camp.day === '2026-12-17' && camp.lastDay === '2026-12-18' && camp.startTime === null, show(camp));
  });

  await check('America/New_York on 2026-03-08: 23:30 local is on the 8th', async () => {
    const { d, calls } = deps([ev('Late call', 'native:me', '2026-03-09T03:30:00Z', '2026-03-09T04:00:00Z')], { now: new Date('2026-03-08T12:00:00Z') });
    const found = await findAnswer(user(null), q(days(['2026-03-08'])), NY, 'en', d);
    assert(calls[0].start.toISOString() === '2026-03-08T05:00:00.000Z', calls[0].start.toISOString());
    assert(found.items.length === 1 && found.items[0].day === '2026-03-08' && found.items[0].startTime === '23:30', show(found.items));
  });

  await check('at 17:00 keeps 16:30-17:30 and drops 10:00', async () => {
    const { d } = deps([
      ev('Meeting', 'native:me', '2026-12-17T14:30:00Z', '2026-12-17T15:30:00Z'),
      ev('Morning', 'native:me', '2026-12-17T08:00:00Z', '2026-12-17T09:00:00Z'),
    ]);
    const found = await findAnswer(user(null), q(days(['2026-12-17'], { kind: 'at', time: '17:00' })), IL, 'en', d);
    assert(show(found.items.map(i => i.title)) === show(['Meeting']), show(found.items.map(i => i.title)));
  });

  await check('open + a thing, next: a year ahead, series once, ended items out, the earliest match', async () => {
    const weekly = ['2026-12-20', '2026-12-27', '2027-01-03'].map(day => ev('Swim', 'native:me', `${day}T10:00:00Z`, `${day}T11:00:00Z`, { recurringEventId: 'swim' }));
    const { d, calls, matchCalls } = deps([
      ev('Dentist early', 'native:me', '2026-12-17T05:00:00Z', '2026-12-17T06:00:00Z'),
      ev('Dentist', 'native:me', '2027-02-02T08:00:00Z', '2027-02-02T09:00:00Z'),
      ev('Dentist', 'native:me', '2027-01-05T08:00:00Z', '2027-01-05T09:00:00Z'),
      ...weekly,
    ]);
    const found = await findAnswer(user(null), q({ kind: 'open' }, { what: 'dentist' }), IL, 'en', d);
    assert(calls[0].start.toISOString() === '2026-12-16T22:00:00.000Z', calls[0].start.toISOString());
    assert(calls[0].end.getTime() === startOfLocalDay('2027-12-19', IL).getTime() - 1, calls[0].end.toISOString());
    const sent = matchCalls[0].map(c => c.summary);
    assert(sent.filter(s => s === 'Swim').length === 1 && !sent.includes('Dentist early'), show(sent));
    assert(found.items.length === 1 && found.items[0].day === '2027-01-05', show(found.items));
    assert(found.from === '2026-12-17' && found.to === '2027-12-18', show([found.from, found.to]));
  });

  await check('open + a thing, all: every match, a series by its next occurrence', async () => {
    const { d } = deps([
      ev('Dentist', 'native:me', '2027-02-02T08:00:00Z', '2027-02-02T09:00:00Z'),
      ev('Dentist', 'native:me', '2027-01-05T08:00:00Z', '2027-01-05T09:00:00Z'),
    ]);
    const found = await findAnswer(user(null), q({ kind: 'open' }, { what: 'dentist', direction: 'all' }), IL, 'en', d);
    assert(show(found.items.map(i => i.day)) === show(['2027-01-05', '2027-02-02']), show(found.items.map(i => i.day)));
  });

  await check('open + a thing, last: 92 days back, the latest past match', async () => {
    const { d, calls } = deps([
      ev('Haircut', 'native:me', '2026-10-01T08:00:00Z', '2026-10-01T09:00:00Z'),
      ev('Haircut', 'native:me', '2026-11-20T08:00:00Z', '2026-11-20T09:00:00Z'),
      ev('Haircut', 'native:me', '2026-12-20T08:00:00Z', '2026-12-20T09:00:00Z'),
    ]);
    const found = await findAnswer(user(null), q({ kind: 'open' }, { what: 'haircut', direction: 'last' }), IL, 'en', d);
    assert(calls[0].start.toISOString() === startOfLocalDay('2026-09-16', IL).toISOString(), calls[0].start.toISOString());
    assert(found.items.length === 1 && found.items[0].day === '2026-11-20', show(found.items));
    assert(found.from === '2026-09-16' && found.to === '2026-12-17', show([found.from, found.to]));
  });

  await check('open with no thing: today and the next 6 days, from now on', async () => {
    const { d, calls } = deps([
      ev('Earlier', 'native:me', '2026-12-17T05:00:00Z', '2026-12-17T06:00:00Z'),
      ev('Later', 'native:me', '2026-12-19T05:00:00Z', '2026-12-19T06:00:00Z'),
    ]);
    const found = await findAnswer(user(null), q({ kind: 'open' }), IL, 'en', d);
    assert(calls[0].end.getTime() === startOfLocalDay('2026-12-24', IL).getTime() - 1, calls[0].end.toISOString());
    assert(show(found.items.map(i => i.title)) === show(['Later']), show(found.items.map(i => i.title)));
    assert(found.from === '2026-12-17' && found.to === '2026-12-23', show([found.from, found.to]));
  });

  await check('1,600 candidates: the 1,500 nearest go to the matcher, 100 cut', async () => {
    const many = Array.from({ length: 1600 }, (_, i) => {
      const at = new Date(NOW.getTime() + (i + 1) * 3_600_000);
      return ev(`Item ${i}`, 'native:me', at.toISOString(), new Date(at.getTime() + 1_800_000).toISOString());
    });
    const { d, matchCalls } = deps(many);
    const found = await findAnswer(user(null), q({ kind: 'open' }, { what: 'nothing' }), IL, 'en', d);
    assert(found.candidatesCut === 100, String(found.candidatesCut));
    assert(matchCalls[0].length === 1500 && matchCalls[0][0].summary === 'Item 0' && matchCalls[0][1499].summary === 'Item 1499', 'not the nearest 1,500');
  });

  await check('Google failing: googleGap, the FamCal items kept', async () => {
    const { d } = deps(THURSDAY, { gap: 'unavailable' });
    const found = await findAnswer(user(null), q(days(['2026-12-17'])), IL, 'en', d);
    assert(found.googleGap && found.items.length === 3, show(found));
  });

  await check('Google failing with no FamCal item: googleGap, no throw', async () => {
    const { d } = deps(THURSDAY, { throws: 'GOOGLE_FETCH_FAILED' });
    const found = await findAnswer(user(null), q(days(['2026-12-17'])), IL, 'en', d);
    assert(found.googleGap && found.items.length === 0, show(found));
  });

  await check('another failure is thrown', async () => {
    const { d } = deps(THURSDAY, { throws: 'database down' });
    let threw = false;
    try {
      await findAnswer(user(null), q(days(['2026-12-17'])), IL, 'en', d);
    } catch {
      threw = true;
    }
    assert(threw, 'did not throw');
  });

  await check('holidays for a Jewish-culture account only', async () => {
    const jewish = deps([]);
    const found = await findAnswer(user('jewish'), q(days(['2026-12-17'])), IL, 'he', jewish.d);
    assert(show(found.items.map(i => [i.kind, i.title])) === show([['holiday', 'Fast of Tevet']]), show(found.items));
    assert(show(jewish.holidayCalls[0]) === show(['2026-12-17', '2026-12-17', 'he']), show(jewish.holidayCalls));
    const other = deps([]);
    const none = await findAnswer(user('none'), q(days(['2026-12-17'])), IL, 'en', other.d);
    assert(none.items.length === 0 && other.holidayCalls.length === 0, show(none.items));
  });

  await check('a named person gets no holidays', async () => {
    const { d, holidayCalls } = deps(THURSDAY);
    const found = await findAnswer(user('jewish'), q(days(['2026-12-17']), { who: { kind: 'person', name: 'Dana', spellings: [] } }), IL, 'en', d);
    assert(!found.items.some(i => i.kind === 'holiday') && holidayCalls.length === 0, show(found.items));
  });

  await check('a birthday carries its age; a reminder its kind', async () => {
    const { d } = deps([
      ev('Noa', 'native:kid', '2026-12-17', '2026-12-18', { eventType: 'birthday', anniversary: 9 }),
      ev('Call mom', 'native:me', '2026-12-17T15:00:00Z', '2026-12-17T15:00:00Z', { eventType: 'reminder' }),
    ]);
    const found = await findAnswer(user(null), q(days(['2026-12-17'])), IL, 'en', d);
    const byTitle = Object.fromEntries(found.items.map(i => [i.title, i]));
    assert(byTitle.Noa?.kind === 'birthday' && byTitle.Noa.age === 9 && byTitle.Noa.startTime === null, show(byTitle.Noa));
    assert(byTitle['Call mom']?.kind === 'reminder' && byTitle['Call mom'].startTime === '17:00', show(byTitle['Call mom']));
  });

  // One Google event on several chosen calendars (owner 2026-12-29): the reader gives it once, with the other calendars' ids
  const TWO_KIDS: CalendarAssignment[] = [...ASSIGNMENTS, { calendarId: 'native:dan', labels: ['kids'], name: 'Dan', color: '', personName: 'Dan' }];
  const twoKids = { calendarsOf: async () => ({ assignments: TWO_KIDS, partnerOwned: new Set<string>() }) };
  const people = (i: { whose: { name: string | null } | null; alsoWhose?: { name: string | null }[] }) => [i.whose?.name ?? null, (i.alsoWhose ?? []).map(p => p.name)];

  await check('the read asks for each Google event once', async () => {
    const { d, calls } = deps(THURSDAY);
    await findAnswer(user(null), q(days(['2026-12-17'])), IL, 'en', d);
    assert(calls[0].read.oncePerEvent === true && calls[0].read.mode === 'onDemand' && calls[0].read.deadlineMs === 10_000, show(calls[0].read));
  });

  await check('an event on the asker\'s calendar and another\'s is the asker\'s own, the other named beside it, whichever copy came', async () => {
    const dinner = (on: string, also: string) => ev('Dinner', on, '2026-12-17T17:00:00Z', '2026-12-17T19:00:00Z', { alsoOnCalendarIds: [also] });
    for (const event of [dinner('native:me', 'native:dana'), dinner('native:dana', 'native:me')]) {
      const found = await findAnswer(user(null), q(days(['2026-12-17'])), IL, 'en', deps([event]).d);
      assert(show(found.items.map(people)) === show([[null, ['Dana']]]), show(found.items.map(people)));
    }
  });

  await check('an event on two kids\' calendars names both; one on a single calendar has no alsoWhose', async () => {
    const show2 = ev('School play', 'native:kid', '2026-12-17T15:00:00Z', '2026-12-17T16:00:00Z', { alsoOnCalendarIds: ['native:dan'] });
    const found = await findAnswer(user(null), q(days(['2026-12-17'])), IL, 'en', deps([show2, THURSDAY[1]], twoKids).d);
    assert(show(found.items.map(people)) === show([['Noa', ['Dan']], ['Dana', []]]), show(found.items.map(people)));
    assert(!('alsoWhose' in found.items[1]), 'an event on one calendar carries alsoWhose');
  });

  await check('a thing asked of a person: a match shown from another calendar that is also on theirs is theirs', async () => {
    const mineToo = ev('Dentist', 'native:me', '2026-12-18T07:00:00Z', '2026-12-18T08:00:00Z', { alsoOnCalendarIds: ['native:dana'] });
    const noas = ev('Dentist', 'native:kid', '2026-12-17T12:00:00Z', '2026-12-17T13:00:00Z');
    const { d } = deps([noas, mineToo]);
    const found = await findAnswer(user(null), q({ kind: 'open' }, { what: 'dentist', who: { kind: 'person', name: 'Dana', spellings: [] } }), IL, 'en', d);
    assert(found.items.length === 1 && found.items[0].day === '2026-12-18', show(found.items));
    assert(show(people(found.items[0])) === show(['Dana', []]), show(people(found.items[0])));
  });

  await check('each item carries its end (null for all-day, reminders and no length) and its place', async () => {
    const { d } = deps([
      ev('School', 'native:kid', '2026-12-17T05:30:00Z', '2026-12-17T11:00:00Z', { location: ' Main St ' }),
      ev('Noa', 'native:kid', '2026-12-17', '2026-12-18', { eventType: 'birthday', anniversary: 9 }),
      ev('Call mom', 'native:me', '2026-12-17T15:00:00Z', '2026-12-17T16:00:00Z', { eventType: 'reminder' }),
      ev('Pin', 'native:me', '2026-12-17T09:00:00Z', '2026-12-17T09:00:00Z'),
      ev('Camp', 'native:kid', '2026-12-16T06:00:00Z', '2026-12-17T11:00:00Z'),
      ev('Party', 'native:dana', '2026-12-17T20:00:00Z', '2026-12-18T00:00:00Z'),
    ]);
    const found = await findAnswer(user(null), q(days(['2026-12-17'])), IL, 'en', d);
    const byTitle = Object.fromEntries(found.items.map(i => [i.title, i]));
    assert(byTitle.School?.startTime === '07:30' && byTitle.School.endTime === '13:00' && byTitle.School.place === 'Main St', show(byTitle.School));
    assert(byTitle.Noa?.endTime === null && byTitle.Noa.place === null, show(byTitle.Noa));
    assert(byTitle['Call mom']?.endTime === null, show(byTitle['Call mom']));
    assert(byTitle.Pin?.endTime === null, show(byTitle.Pin));
    assert(byTitle.Camp?.startTime === null && byTitle.Camp.endTime === '13:00', show(byTitle.Camp));
    assert(byTitle.Party?.startTime === '22:00' && byTitle.Party.endTime === '02:00', show(byTitle.Party));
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
