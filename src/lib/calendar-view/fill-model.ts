// Fill from text (docs/superpowers/specs/2026-12-09-fill-from-text-design.md) as the editor's form: a new item the
// reader found over the new-item defaults, and a change to an existing item applied the way the person's own taps
// would apply it (setAllDay, moveStart), so the editor's checks, scope plan and save treat it as typed. Pure and
// client-safe.

import {
  DEFAULT_EVENT_MINUTES,
  DEFAULT_EVENT_TIME,
  checkForm,
  isByZman,
  isNativeCalendar,
  moveStart,
  setAllDay,
  shiftWall,
  zmanFormOf,
  type EditorForm,
} from './editor-model';
import { formRepeat, isHebrewForm, toGregorian, type RepeatForm } from './repeat-model';
import type { EditorCalendar } from './editor-types';
import type { FillDraft, FillPatch } from './fill-types';

/** A wall form's day and time ('' for an all-day one). */
function splitWall(wall: string): { day: string; time: string } {
  return { day: wall.slice(0, 10), time: wall.length >= 16 ? wall.slice(11, 16) : '' };
}

/**
 * A new item the reader found as the editor's form, over `base` (the new-item defaults, newItemForm): the model's
 * calendar when the person can add to it (`calendars`, the editor info's), else the base's (the main one); a Hebrew
 * repeat on a Google calendar as the yearly one, as the Calendar row's pick makes it. An all-day item keeps 09:00 for an
 * hour behind its switch, as an edit does. A reminder by zman carries its rule; one with several opinions has none
 * picked, so Save asks for it.
 */
export function draftForm(draft: FillDraft, base: EditorForm, calendars: readonly EditorCalendar[]): EditorForm {
  const reminder = draft.kind === 'reminder';
  const start = splitWall(draft.start);
  const end = reminder ? start : splitWall(draft.end);
  const hidden = shiftWall(start.day, DEFAULT_EVENT_TIME, DEFAULT_EVENT_MINUTES);
  const calendarId = !reminder && draft.calendarId && calendars.some((c) => c.id === draft.calendarId) ? draft.calendarId : base.calendarId;
  let repeat: RepeatForm = draft.repeat ? formRepeat(draft.repeat, start.day) : 'none';
  if (!reminder && isHebrewForm(repeat) && !isNativeCalendar(calendarId)) repeat = toGregorian(repeat, start.day);
  const choose = reminder ? draft.zmanToChoose : undefined;
  const byZman = reminder && (draft.zmanSpec !== undefined || choose !== undefined);
  return {
    ...base,
    kind: draft.kind,
    title: draft.title,
    location: reminder ? '' : draft.location,
    notes: reminder ? '' : draft.notes,
    allDay: draft.allDay,
    startDay: start.day,
    startTime: start.time || DEFAULT_EVENT_TIME,
    endDay: end.day,
    endTime: end.time || (reminder ? DEFAULT_EVENT_TIME : hidden.time),
    repeat,
    calendarId,
    forWho: 'me',
    eachMarksDone: false,
    alert: 'default',
    birthday: false,
    ...(!byZman
      ? zmanFormOf(null, 'time')
      : choose
        ? // None picked, the offset kept: "10 minutes before" stays whichever opinion is picked.
          { ...zmanFormOf(null, 'time'), timeMode: 'zman' as const, zmanMinutes: Math.abs(choose.offsetMin), zmanBefore: choose.offsetMin <= 0, zmanDays: choose.days }
        : { ...zmanFormOf(draft.zmanSpec, 'zman'), timeMode: 'zman' as const }),
  };
}

/** A draft "Add all" can save as it is: the editor's own checks pass (a zman still to pick does not). */
export const readyToAdd = (form: EditorForm): boolean => Object.keys(checkForm(form)).length === 0;

/**
 * An edit's form (editItemForm) with the change the reader worked out, applied as the person's taps would: the title
 * and place, the all-day switch (a time given to a reminder by zman takes it off by zman), then the start (moveStart
 * keeps the length) and the end.
 */
export function patchedForm(form: EditorForm, patch: FillPatch): EditorForm {
  let next: EditorForm = { ...form };
  if (patch.title !== undefined) next.title = patch.title;
  if (patch.location !== undefined && next.kind === 'event') next.location = patch.location;
  if (patch.allDay === false && isByZman(next)) next = { ...next, timeMode: 'time' };
  if (patch.allDay !== undefined) next = setAllDay(next, patch.allDay);
  if (patch.start !== undefined) {
    const start = splitWall(patch.start);
    next = moveStart(next, { startDay: start.day, ...(start.time ? { startTime: start.time } : {}) });
  }
  if (patch.end !== undefined && next.kind === 'event') {
    const end = splitWall(patch.end);
    next = { ...next, endDay: end.day, ...(end.time ? { endTime: end.time } : {}) };
  }
  return next;
}
