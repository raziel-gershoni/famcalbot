// Smoke test for the calendar screen's merge of one Google event on several chosen calendars
// (spec docs/superpowers/specs/2026-11-29-calendar-same-event-design.md):
// mergeSameGoogleEvents (src/services/calendar-read/same-event.ts) and the DTO fields it feeds,
// `alsoOn` and `invitation` (src/services/calendar-read/dto.ts). Pure: no network, no database,
// no Redis.
//
//   npx tsx scripts/smoke-calendar-same-event.ts

import { mergeSameGoogleEvents } from '../src/services/calendar-read/same-event';
import { toItemDto, toRangeDays } from '../src/services/calendar-read/dto';
import type { CalendarRef, ReadItem } from '../src/services/calendar-read/types';
import type { EventInvitation } from '../src/types';

let passed = 0;
let failed = 0;

async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL ${name}\n       ${(err as Error).message}`);
  }
}

function assert(cond: boolean, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

function assertSame(got: unknown, want: unknown, label: string) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  assert(g === w, `${label}: got ${g}, want ${w}`);
}

// ---- Fixtures ----

const IL = 'Asia/Jerusalem';
const NOW = new Date('2026-10-16T07:30:00Z');
const TODAY = '2026-10-16';

const OWN: CalendarRef = { id: 'tal@example.com', source: 'google', name: 'Tal', color: '#7986CB', mine: true, inLegend: true };
const KIDS: CalendarRef = { id: 'kids-1@group.calendar.google.com', source: 'google', name: 'Kids', color: '#33B679', mine: true, inLegend: true };
const SPOUSE: CalendarRef = { id: 'dan@example.com', source: 'google', name: 'Dan', color: '#E67C73', mine: false, ownerName: 'Dan', inLegend: true };

interface GoogleExtra {
  iCalUID?: string | null;
  originalStart?: string | null;
  organizedHere?: boolean;
  invitation?: EventInvitation;
  editable?: boolean;
  canWrite?: boolean;
}

/** A Google ReadItem as mapGoogleEvent and attachGoogleCalendars build one. */
function google(calendar: CalendarRef, id: string, title: string, start: string, end: string, extra: GoogleExtra = {}): ReadItem {
  return {
    source: 'google',
    key: `google|${calendar.id}|${id}`,
    event: {
      summary: title,
      start,
      end,
      calendarName: calendar.name,
      calendarId: calendar.id ?? '',
      eventType: 'default',
      eventId: id,
      provider: 'google',
      ...(extra.invitation ? { invitation: extra.invitation } : {}),
    },
    calendar: extra.canWrite === undefined ? calendar : { ...calendar, canWrite: extra.canWrite },
    title,
    kind: 'event',
    seriesId: extra.originalStart ? id.split('_')[0] : null,
    originalStart: extra.originalStart ?? null,
    recurring: !!extra.originalStart,
    rrule: null,
    hebrewRule: null,
    hebrewAnchor: null,
    google: {
      birthday: false,
      htmlLink: `https://www.google.com/calendar/event?eid=${id}`,
      editable: extra.editable ?? false,
      ...(extra.iCalUID === undefined ? {} : { iCalUID: extra.iCalUID }),
      ...(extra.organizedHere ? { organizedHere: true } : {}),
    },
  };
}

/** A FamCal ReadItem. */
function famcal(eventId: string, title: string, start: string, end: string): ReadItem {
  const calendar: CalendarRef = { id: 'native:cal-own', source: 'famcal', name: 'Tal', color: '#F4511E', mine: true, inLegend: true, canWrite: true };
  return {
    source: 'famcal',
    key: `famcal|${eventId}`,
    event: { summary: title, start, end, calendarName: 'Tal', calendarId: 'native:cal-own', eventId, provider: 'native' },
    calendar,
    title,
    kind: 'event',
    seriesId: eventId,
    originalStart: start,
    recurring: false,
    rrule: null,
    hebrewRule: null,
    hebrewAnchor: null,
  };
}

const FLIGHT_UID = 'flight-7q2@google.com';
const SHIRA: EventInvitation = { from: 'Shira', answer: 'needsAction' };
const flightOn = (calendar: CalendarRef, extra: GoogleExtra = {}) =>
  google(calendar, 'flight7q2', 'Flight to Rome', '2026-10-16T09:00:00+03:00', '2026-10-16T12:30:00+03:00', { iCalUID: FLIGHT_UID, invitation: SHIRA, ...extra });

const keys = (items: readonly ReadItem[]) => items.map((i) => i.key);
const alsoOnIds = (item: ReadItem) => (item.alsoOn ?? []).map((c) => c.id);

async function main() {
  console.log('smoke-calendar-same-event');

  await check('#1 one invitation on the person\'s calendar and the spouse\'s: one item, the person\'s own copy, the spouse\'s calendar in alsoOn', () => {
    const merged = mergeSameGoogleEvents([flightOn(SPOUSE), flightOn(OWN)]);
    assertSame(keys(merged), [`google|${OWN.id}|flight7q2`], 'kept');
    assertSame(alsoOnIds(merged[0]), [SPOUSE.id], 'alsoOn');
  });

  await check('#2 the organizer\'s copy wins over the person\'s own: the spouse made it and invited the person', () => {
    const own = google(OWN, 'dinner1', 'Dinner', '2026-10-16T19:00:00+03:00', '2026-10-16T21:00:00+03:00', { iCalUID: 'dinner1@google.com' });
    const spouse = google(SPOUSE, 'dinner1', 'Dinner', '2026-10-16T19:00:00+03:00', '2026-10-16T21:00:00+03:00', { iCalUID: 'dinner1@google.com', organizedHere: true });
    const merged = mergeSameGoogleEvents([own, spouse]);
    assertSame(keys(merged), [spouse.key], 'kept');
    assertSame(alsoOnIds(merged[0]), [OWN.id], 'alsoOn');
  });

  await check('#3 with no organizer copy and no own copy, the first in the reader\'s order is shown', () => {
    const otherSpouse: CalendarRef = { ...SPOUSE, id: 'dan-work@example.com', name: 'Dan work' };
    const merged = mergeSameGoogleEvents([flightOn(SPOUSE), flightOn(otherSpouse)]);
    assertSame(keys(merged), [`google|${SPOUSE.id}|flight7q2`], 'kept');
    assertSame(alsoOnIds(merged[0]), [otherSpouse.id], 'alsoOn');
  });

  await check('#4 three calendars: one item, the first of the person\'s own calendars in the reader\'s order (a kids calendar is theirs too), the others in alsoOn in that order; the item keeps the first copy\'s place in the list', () => {
    const before = google(OWN, 'early', 'Early', '2026-10-16T07:00:00+03:00', '2026-10-16T08:00:00+03:00', { iCalUID: 'early@google.com' });
    const after = google(OWN, 'late', 'Late', '2026-10-16T20:00:00+03:00', '2026-10-16T21:00:00+03:00', { iCalUID: 'late@google.com' });
    const merged = mergeSameGoogleEvents([before, flightOn(SPOUSE), flightOn(KIDS), flightOn(OWN), after]);
    assertSame(keys(merged), [before.key, `google|${KIDS.id}|flight7q2`, after.key], 'order');
    assertSame(alsoOnIds(merged[1]), [SPOUSE.id, OWN.id], 'alsoOn');
    assert(merged[0].alsoOn === undefined && merged[2].alsoOn === undefined, 'a single copy has no alsoOn');
  });

  await check('#5 the same identity at another time is another occurrence: not merged', () => {
    const moved = google(SPOUSE, 'flight7q2', 'Flight to Rome', '2026-10-16T10:00:00+03:00', '2026-10-16T13:30:00+03:00', { iCalUID: FLIGHT_UID });
    const merged = mergeSameGoogleEvents([flightOn(OWN), moved]);
    assertSame(keys(merged), [`google|${OWN.id}|flight7q2`, moved.key], 'both');
    const longer = google(SPOUSE, 'flight7q2', 'Flight to Rome', '2026-10-16T09:00:00+03:00', '2026-10-16T13:00:00+03:00', { iCalUID: FLIGHT_UID });
    assertSame(keys(mergeSameGoogleEvents([flightOn(OWN), longer])).length, 2, 'another end');
  });

  await check('#6 a series: occurrences share the iCalUID; each occurrence merges with its own copy only', () => {
    const uid = 'yoga@google.com';
    const occ = (calendar: CalendarRef, day: string) =>
      google(calendar, `yoga_${day.replace(/-/g, '')}T150000Z`, 'Yoga', `${day}T18:00:00+03:00`, `${day}T19:00:00+03:00`, { iCalUID: uid, originalStart: `${day}T18:00:00+03:00` });
    const merged = mergeSameGoogleEvents([occ(OWN, '2026-10-16'), occ(SPOUSE, '2026-10-16'), occ(OWN, '2026-10-23'), occ(SPOUSE, '2026-10-23')]);
    assertSame(keys(merged), [`google|${OWN.id}|yoga_20261016T150000Z`, `google|${OWN.id}|yoga_20261023T150000Z`], 'one per occurrence');
    assertSame(merged.map(alsoOnIds), [[SPOUSE.id], [SPOUSE.id]], 'alsoOn');
  });

  await check('#7 the same instant written with other offsets is the same time', () => {
    const utc = google(SPOUSE, 'flight7q2', 'Flight to Rome', '2026-10-16T06:00:00Z', '2026-10-16T09:30:00Z', { iCalUID: FLIGHT_UID });
    assertSame(keys(mergeSameGoogleEvents([flightOn(OWN), utc])), [`google|${OWN.id}|flight7q2`], 'merged');
  });

  await check('#8 an entry cached without iCalUID: the event id is the identity; other ids at the same time stay apart', () => {
    const a = google(OWN, 'abc', 'Lunch', '2026-10-16T12:00:00+03:00', '2026-10-16T13:00:00+03:00');
    const b = google(SPOUSE, 'abc', 'Lunch', '2026-10-16T12:00:00+03:00', '2026-10-16T13:00:00+03:00');
    const c = google(SPOUSE, 'xyz', 'Lunch', '2026-10-16T12:00:00+03:00', '2026-10-16T13:00:00+03:00');
    assertSame(keys(mergeSameGoogleEvents([a, b])), [a.key], 'same id');
    assertSame(keys(mergeSameGoogleEvents([a, c])), [a.key, c.key], 'other ids');
    const d = google(SPOUSE, 'other-id', 'Lunch', '2026-10-16T12:00:00+03:00', '2026-10-16T13:00:00+03:00', { iCalUID: null });
    assertSame(keys(mergeSameGoogleEvents([a, d])), [a.key, d.key], 'a null iCalUID falls back to the id');
  });

  await check('#9 iCalUID decides over the id: an invitation from another system has other ids on each calendar', () => {
    const a = google(OWN, 'id-on-tal', 'Board meeting', '2026-10-16T12:00:00+03:00', '2026-10-16T13:00:00+03:00', { iCalUID: '040000008200E00074C5B7101A82E008@outlook.com' });
    const b = google(SPOUSE, 'id-on-dan', 'Board meeting', '2026-10-16T12:00:00+03:00', '2026-10-16T13:00:00+03:00', { iCalUID: '040000008200E00074C5B7101A82E008@outlook.com' });
    assertSame(keys(mergeSameGoogleEvents([b, a])), [a.key], 'merged');
    const c = google(SPOUSE, 'id-on-tal', 'Board meeting', '2026-10-16T12:00:00+03:00', '2026-10-16T13:00:00+03:00', { iCalUID: 'another@google.com' });
    assertSame(keys(mergeSameGoogleEvents([a, c])).length, 2, 'same id, other iCalUIDs: not merged');
  });

  await check('#10 all-day copies merge by their dates', () => {
    const a = google(OWN, 'trip', 'Trip', '2026-10-16', '2026-10-19', { iCalUID: 'trip@google.com' });
    const b = google(SPOUSE, 'trip', 'Trip', '2026-10-16', '2026-10-19', { iCalUID: 'trip@google.com' });
    const c = google(KIDS, 'trip', 'Trip', '2026-10-16', '2026-10-18', { iCalUID: 'trip@google.com' });
    const merged = mergeSameGoogleEvents([a, b, c]);
    assertSame(keys(merged), [a.key, c.key], 'c ends earlier');
    assertSame(alsoOnIds(merged[0]), [SPOUSE.id], 'alsoOn');
  });

  await check('#11 FamCal items are never merged, not with each other and not with a Google copy', () => {
    const f1 = famcal('ev1', 'Flight to Rome', '2026-10-16T06:00:00.000Z', '2026-10-16T09:30:00.000Z');
    const f2 = famcal('ev1', 'Flight to Rome', '2026-10-16T06:00:00.000Z', '2026-10-16T09:30:00.000Z');
    const g = google(OWN, 'ev1', 'Flight to Rome', '2026-10-16T09:00:00+03:00', '2026-10-16T12:30:00+03:00');
    assertSame(keys(mergeSameGoogleEvents([f1, f2, g])), [f1.key, f2.key, g.key], 'untouched');
  });

  await check('#12 the input is not changed, and a list with nothing to merge comes back item for item', () => {
    const own = flightOn(OWN);
    const spouse = flightOn(SPOUSE);
    const input = [spouse, own];
    mergeSameGoogleEvents(input);
    assert(input.length === 2 && own.alsoOn === undefined && spouse.alsoOn === undefined, 'input mutated');
    const twiceOnOne = mergeSameGoogleEvents([flightOn(OWN), flightOn(OWN), flightOn(SPOUSE)]);
    assertSame([keys(twiceOnOne), alsoOnIds(twiceOnOne[0])], [[`google|${OWN.id}|flight7q2`], [SPOUSE.id]], 'a copy listed twice on one calendar names it once, never beside itself');
    const single = [flightOn(OWN), famcal('x', 'X', '2026-10-16T06:00:00.000Z', '2026-10-16T07:00:00.000Z')];
    const out = mergeSameGoogleEvents(single);
    assert(out.length === 2 && out[0] === single[0] && out[1] === single[1], 'not the same items');
  });

  await check('#13 the DTO: alsoOn carries the other calendars\' names only; invitation carries the organizer\'s name only', () => {
    const [kept] = mergeSameGoogleEvents([flightOn(SPOUSE), flightOn(OWN)]);
    const dto = toItemDto(kept, null, { now: NOW, open: false, openSince: null });
    assertSame(dto.alsoOn, ['Dan'], 'alsoOn');
    assertSame(dto.invitation, { from: 'Shira' }, 'invitation');
    assertSame(dto.calendar.name, 'Tal', 'the shown copy\'s calendar');
    const json = JSON.stringify(dto);
    assert(!json.includes('needsAction') && !json.includes('answer'), 'the answer reaches the client');
    assert(!json.includes(SPOUSE.id as string), 'the other calendar\'s id reaches the client');
  });

  await check('#14 the DTO: no name from Google is from: null; no invitation and no alsoOn on a plain item, nor on FamCal', () => {
    const unnamed = toItemDto(flightOn(OWN, { invitation: { from: null, answer: 'tentative' } }), null, { now: NOW, open: false, openSince: null });
    assertSame(unnamed.invitation, { from: null }, 'unnamed');
    assert(unnamed.alsoOn === undefined, 'no alsoOn on a single copy');
    const plain = toItemDto(google(OWN, 'p', 'Plain', '2026-10-16T09:00:00+03:00', '2026-10-16T10:00:00+03:00'), null, { now: NOW, open: false, openSince: null });
    assert(!('invitation' in plain) && !('alsoOn' in plain), `plain: ${JSON.stringify(plain)}`);
    const own = famcal('f', 'F', '2026-10-16T06:00:00.000Z', '2026-10-16T07:00:00.000Z');
    const withInvite = { ...own, event: { ...own.event, invitation: SHIRA } };
    const f = toItemDto(withInvite, null, { now: NOW, open: false, openSince: null });
    assert(!('invitation' in f) && !('alsoOn' in f), `famcal: ${JSON.stringify(f)}`);
  });

  await check('#15 days: a merged multi-day event is listed once on each of its days', () => {
    const a = google(OWN, 'trip', 'Trip', '2026-10-16', '2026-10-19', { iCalUID: 'trip@google.com' });
    const b = google(SPOUSE, 'trip', 'Trip', '2026-10-16', '2026-10-19', { iCalUID: 'trip@google.com' });
    const days = toRangeDays(mergeSameGoogleEvents([a, b]), '2026-10-16', '2026-10-20', IL, NOW, TODAY);
    assertSame(days.map((d) => d.items.map((i) => `${i.key}:${(i.alsoOn ?? []).join(',')}`)), [
      [`${a.key}:Dan`], [`${a.key}:Dan`], [`${a.key}:Dan`], [],
    ], 'days');
  });

  await check('#16 "Open in Google" opens the person\'s own copy when the partner\'s organizer copy is shown; everything else is the shown copy\'s', () => {
    const own = google(OWN, 'dinner1', 'Dinner', '2026-10-16T19:00:00+03:00', '2026-10-16T21:00:00+03:00', { iCalUID: 'dinner1@google.com', canWrite: true });
    const spouse = google(SPOUSE, 'dinner1', 'Dinner', '2026-10-16T19:00:00+03:00', '2026-10-16T21:00:00+03:00', { iCalUID: 'dinner1@google.com', organizedHere: true, editable: true, canWrite: false });
    spouse.google = { ...spouse.google!, htmlLink: 'https://www.google.com/calendar/event?eid=spouse-copy' };
    own.google = { ...own.google!, htmlLink: 'https://www.google.com/calendar/event?eid=own-copy' };
    const [shown] = mergeSameGoogleEvents([own, spouse]);
    assertSame([shown.key, shown.calendar.id, shown.google?.htmlLink, shown.google?.organizedHere, shown.google?.editable], [spouse.key, SPOUSE.id, 'https://www.google.com/calendar/event?eid=own-copy', true, true], 'shown');
    const dto = toItemDto(shown, null, { now: NOW, open: false, openSince: null });
    assertSame([dto.key, dto.calendar.color, dto.canEdit, dto.htmlLink], [spouse.key, SPOUSE.color, false, 'https://www.google.com/calendar/event?eid=own-copy'], 'dto: the spouse copy\'s colour and rights, the own copy\'s link');
    assert(spouse.google?.htmlLink === 'https://www.google.com/calendar/event?eid=spouse-copy', 'the input copy changed');
    const [ownShown] = mergeSameGoogleEvents([flightOn(SPOUSE), flightOn(OWN)]);
    assertSame(ownShown.google?.htmlLink, 'https://www.google.com/calendar/event?eid=flight7q2', 'the own copy shown keeps its link');
    const otherSpouse: CalendarRef = { ...SPOUSE, id: 'dan-work@example.com', name: 'Dan work' };
    const a = flightOn(SPOUSE);
    a.google = { ...a.google!, htmlLink: 'https://www.google.com/calendar/event?eid=a' };
    const [none] = mergeSameGoogleEvents([a, flightOn(otherSpouse)]);
    assertSame(none.google?.htmlLink, 'https://www.google.com/calendar/event?eid=a', 'no own copy: the shown copy\'s link');
  });

  await check('#17 the order of the copies never changes which one is shown', () => {
    const own = google(OWN, 'dinner1', 'Dinner', '2026-10-16T19:00:00+03:00', '2026-10-16T21:00:00+03:00', { iCalUID: 'dinner1@google.com' });
    const kids = google(KIDS, 'dinner1', 'Dinner', '2026-10-16T19:00:00+03:00', '2026-10-16T21:00:00+03:00', { iCalUID: 'dinner1@google.com' });
    const spouse = google(SPOUSE, 'dinner1', 'Dinner', '2026-10-16T19:00:00+03:00', '2026-10-16T21:00:00+03:00', { iCalUID: 'dinner1@google.com', organizedHere: true });
    const orders = [[own, kids, spouse], [spouse, own, kids], [kids, spouse, own], [own, spouse, kids]];
    assertSame(orders.map((o) => mergeSameGoogleEvents(o).map((i) => i.key)), orders.map(() => [spouse.key]), 'always the organizer\'s copy');
  });

  await check('#18 an all-day occurrence of a series (originalStart a date) merges with its own copy only', () => {
    const occ = (calendar: CalendarRef, day: string, next: string) =>
      google(calendar, `bin_${day.replace(/-/g, '')}`, 'Bins out', day, next, { iCalUID: 'bins@google.com', originalStart: day });
    const merged = mergeSameGoogleEvents([occ(OWN, '2026-10-16', '2026-10-17'), occ(SPOUSE, '2026-10-16', '2026-10-17'), occ(SPOUSE, '2026-10-17', '2026-10-18')]);
    assertSame([keys(merged), merged.map(alsoOnIds)], [[`google|${OWN.id}|bin_20261016`, `google|${SPOUSE.id}|bin_20261017`], [[SPOUSE.id], []]], 'merged');
  });

  await check('#19 a time Google wrote in a form that does not parse is compared as text', () => {
    const odd = (calendar: CalendarRef, start: string) => google(calendar, 'odd', 'Odd', start, start, { iCalUID: 'odd@google.com' });
    assertSame(keys(mergeSameGoogleEvents([odd(OWN, '2026-10-16Tsoon'), odd(SPOUSE, '2026-10-16Tsoon')])), [`google|${OWN.id}|odd`], 'same text');
    assertSame(keys(mergeSameGoogleEvents([odd(OWN, '2026-10-16Tsoon'), odd(SPOUSE, '2026-10-16Tlater')])).length, 2, 'other text');
  });

  await check('#20 the DTO names each calendar once: a name the shown calendar or an earlier one already has is left out', () => {
    const family2: CalendarRef = { ...KIDS, id: 'family-2@group.calendar.google.com', name: 'Tal' };
    const dan2: CalendarRef = { ...SPOUSE, id: 'dan-2@example.com' };
    const [kept] = mergeSameGoogleEvents([flightOn(OWN), flightOn(family2), flightOn(SPOUSE), flightOn(dan2)]);
    assertSame(alsoOnIds(kept), [family2.id, SPOUSE.id, dan2.id], 'the calendars');
    assertSame(toItemDto(kept, null, { now: NOW, open: false, openSince: null }).alsoOn, ['Dan'], 'the names');
    const [same] = mergeSameGoogleEvents([flightOn(OWN), flightOn(family2)]);
    assert(!('alsoOn' in toItemDto(same, null, { now: NOW, open: false, openSince: null })), 'only the shown calendar\'s name: no alsoOn');
  });

  await check('#21 a copy whose words Google hides (busy times only, or a private event) is shown with the words of the copy that has them; which copy is shown does not change', () => {
    const [start, end] = ['2026-10-16T10:00:00+03:00', '2026-10-16T11:00:00+03:00'];
    const dentist = (calendar: CalendarRef, hidden: boolean, extra: GoogleExtra = {}): ReadItem => {
      const item = google(calendar, 'dentist1', 'Dentist', start, end, { iCalUID: 'dentist1@google.com', ...extra });
      return hidden
        ? { ...item, title: null, event: { ...item.event, summary: 'No title' } }
        : { ...item, event: { ...item.event, location: 'Main 1', description: 'Bring the card' } };
    };
    const words = (item: ReadItem) => [item.key, item.title, item.event.summary, item.event.location ?? null, item.event.description ?? null];
    for (const items of [
      [dentist(KIDS, true), dentist(OWN, false)], // hidden and first of the person's own
      [dentist(OWN, false), dentist(KIDS, true, { organizedHere: true })], // hidden on the organizer's
    ]) {
      const [kept, ...rest] = mergeSameGoogleEvents(items);
      assertSame(rest.length, 0, 'one item');
      assertSame(words(kept), [`google|${KIDS.id}|dentist1`, 'Dentist', 'Dentist', 'Main 1', 'Bring the card'], 'the words');
      assertSame(alsoOnIds(kept), [OWN.id], 'alsoOn');
    }
    const [hidden] = mergeSameGoogleEvents([dentist(OWN, true), dentist(SPOUSE, true)]);
    assertSame(words(hidden), [`google|${OWN.id}|dentist1`, null, 'No title', null, null], 'hidden everywhere stays untitled');
    const [titled] = mergeSameGoogleEvents([dentist(OWN, false), { ...dentist(SPOUSE, false), title: 'Tandarts' }]);
    assertSame(titled.title, 'Dentist', 'a copy with its own title keeps it');
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
