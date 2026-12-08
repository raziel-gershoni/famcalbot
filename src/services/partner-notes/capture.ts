// What a FamCal write changed in the writer's partner's calendar (docs/superpowers/specs/2026-12-08-partner-calendar-notes-design.md),
// for the event store's four writes only: the one place every FamCal write goes through, so no writer skips it. What
// the write is about is read before it (the series, the occurrence, the calendars' owners, the pairing); the change is
// recorded after it succeeds (batch.ts). Nothing here fails a write: an error is logged and reported, and the write
// goes on without a note. A write that touches no calendar of the writer's partner costs a read of its calendar (and,
// for an update or a delete, of its series first).

import type { NativeEvent } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { captureError } from '../../lib/error-capture';
import { TIMEZONE } from '../../config/constants';
import type { DeleteNativeEventInput, UpdateNativeEventInput, UpdateNativeEventResult } from '../native-calendar/event-store';
import { recordPartnerChange, type ChangeVerb, type NoteItem } from './batch';

/** The store, read when a hook runs: it imports this file. */
const store = () => import('../native-calendar/event-store');

/** What runs after the write succeeds. */
export type AfterWrite<R> = (result: R) => Promise<void>;

/** A hook's failure: logged and reported, the write goes on without a note. */
function failed(what: string, writerId: number, error: unknown): void {
  console.error(`[partner-note] user ${writerId}: working out the partner's note (${what}) failed`);
  captureError(error, 'partner-note-capture', { user_id: writerId, step: what }, 'warning');
}

/** The writer's ACTIVE partner, or null. */
async function partnerOf(writerId: number): Promise<number | null> {
  const writer = await prisma.user.findUnique({ where: { id: writerId }, select: { pairingId: true } });
  if (!writer?.pairingId) return null;
  return (await store()).getPartnerUserId(writerId, writer.pairingId);
}

async function ownerOf(calendarCuid: string): Promise<number | null> {
  const calendar = await prisma.nativeCalendar.findUnique({ where: { id: calendarCuid }, select: { ownerUserId: true } });
  return calendar?.ownerUserId ?? null;
}

/** An occurrence as a note line words it: the series' row with the occurrence's own title and times, and no repeat. */
function occurrenceItem(series: NativeEvent, occ: { title: string; startsAt: Date; endsAt: Date; allDay: boolean }, tail?: NoteItem['tail']): NoteItem {
  return {
    source: { ...series, title: occ.title, startsAt: occ.startsAt, endsAt: occ.endsAt, allDay: occ.allDay, rrule: null, hebrewRule: null, hebrewAnchor: null, exdates: [] },
    seriesId: series.id,
    whole: false,
    ...(tail ? { tail } : {}),
  };
}

const seriesItem = (series: NativeEvent, tail?: NoteItem['tail']): NoteItem => ({ source: series, seriesId: series.id, whole: true, ...(tail ? { tail } : {}) });

async function seriesNow(seriesCuid: string): Promise<NativeEvent | null> {
  return prisma.nativeEvent.findUnique({ where: { id: seriesCuid } });
}

/** The occurrence at `slot` as it stands (its override applied), or undefined. */
async function occurrenceOf(series: NativeEvent, slot: Date) {
  const overrides = await prisma.nativeEventInstance.findMany({ where: { seriesEventId: series.id } });
  return (await store()).occurrenceAt(series, overrides, slot);
}

/** After a create: the new item, when it is on a calendar the writer's partner owns. */
export async function noteCreated(writerId: number, event: NativeEvent): Promise<void> {
  try {
    const owner = await ownerOf(event.calendarId);
    if (owner === null || owner === writerId) return;
    if ((await partnerOf(writerId)) !== owner) return;
    recordPartnerChange(writerId, owner, { verb: 'added', item: seriesItem(event) });
  } catch (error) {
    failed('create', writerId, error);
  }
}

/**
 * Before an update: what it does to the partner's calendars. Moved there from a calendar the partner doesn't own:
 * added; moved from there to one they don't own: removed; on their calendars before and after: a new time when its
 * start, end, all day, repeat or zman changed (a title, place, notes or alert alone is none). Null when it is none of
 * these. The line's item is read after the write (where the store left the opened occurrence).
 */
export async function beforeUpdate(given: UpdateNativeEventInput): Promise<AfterWrite<UpdateNativeEventResult> | null> {
  const writerId = given.actingUserId;
  try {
    const series = await seriesNow(given.seriesCuid);
    if (!series || series.isDeleted) return null;
    const from = await ownerOf(series.calendarId);
    const moves = given.calendarId !== undefined && given.calendarId !== series.calendarId;
    const to = moves ? await ownerOf(given.calendarId as string) : from;
    if ((from === writerId || from === null) && (to === writerId || to === null)) return null;
    const partnerId = await partnerOf(writerId);
    if (partnerId === null || (from !== partnerId && to !== partnerId)) return null;

    const slot = series.rrule && given.instanceStartsAt ? given.instanceStartsAt : null;
    const occ = slot ? await occurrenceOf(series, slot) : undefined;
    let verb: ChangeVerb;
    if (from !== partnerId) verb = 'added';
    else if (to !== partnerId) verb = 'removed';
    else if (await retimes(series, given, occ)) verb = 'retimed';
    else return null;
    // An occurrence that is already gone (a second press, a retried webhook, an old key): nothing of the partner's changes.
    if (verb !== 'added' && slot && !occ && given.scope !== 'all') return null;
    // A repeat stopped: the opened occurrence stays, alone, and the line says it no longer repeats.
    const stop = given.rrule === null && !!series.rrule;

    if (verb === 'removed') {
      // Moved away: a series from an occurrence on names that occurrence, ", and the ones after"; else the item as it was.
      const item = given.scope === 'following' && occ ? occurrenceItem(series, occ, 'andAfter') : seriesItem(series);
      return async () => recordPartnerChange(writerId, partnerId, { verb, item });
    }
    return async (result) => {
      try {
        // One occurrence changed alone: that occurrence as it is now; anything else: the item where the store left it.
        if (verb === 'retimed' && given.scope === 'single' && occ) {
          const allDay = given.allDay ?? occ.allDay;
          const startsAt = given.startsAt ?? occ.startsAt;
          const endsAt = series.kind === 'REMINDER' ? startsAt : (given.endsAt ?? occ.endsAt);
          recordPartnerChange(writerId, partnerId, { verb, item: occurrenceItem(series, { title: given.title ?? occ.title, startsAt, endsAt, allDay }) });
          return;
        }
        const now = await seriesNow(result.key.seriesId);
        if (now) recordPartnerChange(writerId, partnerId, { verb, item: seriesItem(now, stop ? 'noRepeat' : undefined) });
      } catch (error) {
        failed('update, after', writerId, error);
      }
    };
  } catch (error) {
    failed('update', writerId, error);
    return null;
  }
}

/**
 * Whether an edit gives the item a new time: a start, an end (not a reminder's: it has none) or all day other than the
 * occurrence's it names (the series' own for a change to all of it with its own times), or a new repeat or zman (the
 * store's changesOnly decides those, as the write does).
 */
async function retimes(series: NativeEvent, given: UpdateNativeEventInput, occ: { startsAt: Date; endsAt: Date; allDay: boolean } | undefined): Promise<boolean> {
  const { changesOnly, normalizeReminderTimes } = await store();
  const changes = changesOnly(series, given);
  if (changes.rrule !== undefined || changes.zmanSpec !== undefined) return true;
  const current = occ && (given.scope !== 'all' || given.occurrenceTimes) ? occ : series;
  const reminder = series.kind === 'REMINDER';
  const allDay = given.allDay ?? current.allDay;
  if (given.allDay !== undefined && given.allDay !== current.allDay) return true;
  if (given.startsAt) {
    const start = reminder ? normalizeReminderTimes(given.startsAt, allDay, series.timeZone || TIMEZONE).startsAt : given.startsAt;
    if (start.getTime() !== current.startsAt.getTime()) return true;
  }
  return !reminder && given.endsAt !== undefined && given.endsAt.getTime() !== current.endsAt.getTime();
}

/**
 * Before a delete: what it removes from the partner's calendar, or null. One occurrence: that occurrence; a series from
 * an occurrence on: that occurrence, ", and the ones after"; a one-off or a whole series: the item as it was.
 */
export async function beforeDelete(input: DeleteNativeEventInput): Promise<AfterWrite<void> | null> {
  const writerId = input.actingUserId;
  try {
    const series = await seriesNow(input.seriesCuid);
    if (!series || series.isDeleted) return null;
    const owner = await ownerOf(series.calendarId);
    if (owner === null || owner === writerId) return null;
    if ((await partnerOf(writerId)) !== owner) return null;
    const slot = series.rrule && input.instanceStartsAt && input.scope !== 'all' ? input.instanceStartsAt : null;
    const occ = slot ? await occurrenceOf(series, slot) : undefined;
    // An occurrence that is already gone (a second press, a retried webhook, an old key): nothing of the partner's goes.
    if (slot && !occ) return null;
    const item = occ ? occurrenceItem(series, occ, input.scope === 'following' ? 'andAfter' : undefined) : seriesItem(series);
    return async () => recordPartnerChange(writerId, owner, { verb: 'removed', item });
  } catch (error) {
    failed('delete', writerId, error);
    return null;
  }
}
