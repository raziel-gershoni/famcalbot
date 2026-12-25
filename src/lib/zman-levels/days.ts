// The zmanim screen's store of loaded days (spec docs/superpowers/specs/2026-12-25-zmanim-levels-design.md §2): the days
// the list, the wheel and the circle draw, as one contiguous run around where the person is looking, and what to ask the server
// for next. Values in, values out: it fetches nothing, draws nothing, waits for nothing and keeps nothing between calls; the
// caller makes each request (`fetchZmanimRange`), says what came back (`receive`) and keeps the state it is given.
//
// How it is used:
//   - First open, a jump to a far day, "Back to now": `askAround(state, day)`: a new window of 14 days from 4 before `day`.
//     The days already loaded stay until its answer lands (the screen keeps drawing them); an answer for any older ask of
//     the same kind is dropped, so the newest request wins.
//   - Every time the view moves: `askNear(state, view)` with the first and the last day in sight. It gives up the days far
//     from the view (keeping the memory flat) and asks for the next 14 days on a side the view is near, one ask a side at a
//     time, fewer where the picker's years end and none past them.
//   - Every answer: `receive(state, ask, outcome)`. An answer that is no longer the one on its way (a newer ask, a side that
//     was dropped, a window that moved) is ignored and the state comes back as it was. A failed edge is kept as failed:
//     scrolling does not ask it again; `retry` does.
//
// `change` says what moved at the ends so the drawing can keep what is on the screen where it is: days prepended or dropped
// at the start shift every index by that many.

import { addDaysToKey } from '../calendar-view/store';
import { daysBetween } from '../calendar-view/format';
import { PICKER_MAX_DAY, PICKER_MIN_DAY } from '../calendar-view/picker-model';
import { ZMANIM_RANGE_MAX_DAYS, type ZmanimCountedDay, type ZmanimRangeOutcome } from '../calendar-view/zmanim-list';

/** Days asked for at a time, at an edge and in a window. */
export const BATCH_DAYS = ZMANIM_RANGE_MAX_DAYS;
/** A window opens on the day with this many days before it. */
export const LEAD_DAYS = 4;
/** The view is near an edge when the nearest day it shows is fewer than this many days from it. */
export const NEAR_EDGE_DAYS = 7;
/** Days kept beyond the view on each side; the rest are dropped. */
export const KEEP_DAYS = 42;

/** What an ask is for: a whole new window, or more days before or after the window. */
export type AskKind = 'replace' | 'before' | 'after';

/** A request to make: `days` days from `from` (yyyy-MM-dd), and the id its answer must carry back. */
export interface DaysAsk {
  id: number;
  kind: AskKind;
  from: string;
  days: number;
}

/** The first and the last day the picker offers: nothing is asked outside them. */
export interface DaysLimits {
  min: string;
  max: string;
}

export interface DaysState {
  readonly limits: DaysLimits;
  /** Contiguous, in order, one a day. */
  readonly days: readonly ZmanimCountedDay[];
  /** The last id given. */
  readonly seq: number;
  /** The ask on its way, for each kind; its answer is the only one taken. */
  readonly pending: { readonly replace: DaysAsk | null; readonly before: DaysAsk | null; readonly after: DaysAsk | null };
  /** The ask of a window that failed, to be asked again; the edges that failed (their ask is worked out again). */
  readonly failed: { readonly replace: DaysAsk | null; readonly before: boolean; readonly after: boolean };
}

/** The days in sight, first to last (yyyy-MM-dd). */
export interface DaysView {
  first: string;
  last: string;
}

/** What an answer or a drop did to the ends of the window, in days. */
export interface DaysChange {
  replaced: boolean;
  prepended: number;
  appended: number;
  droppedBefore: number;
  droppedAfter: number;
}

/** Where an edge (or the first window) stands, for the screen to word: loading, failed (offer Retry), the end of the years, or nothing to say. */
export type EdgeStatus = 'idle' | 'loading' | 'failed' | 'end';

const NO_CHANGE: DaysChange = { replaced: false, prepended: 0, appended: 0, droppedBefore: 0, droppedAfter: 0 };

/** No days and nothing asked, over the picker's years unless the caller says others (a smoke does). */
export function emptyDays(limits: DaysLimits = { min: PICKER_MIN_DAY, max: PICKER_MAX_DAY }): DaysState {
  return { limits, days: [], seq: 0, pending: { replace: null, before: null, after: null }, failed: { replace: null, before: false, after: false } };
}

const clampDay = (day: string, { min, max }: DaysLimits): string => (day < min ? min : day > max ? max : day);
const firstOf = (s: DaysState): string | null => s.days[0]?.day ?? null;
const lastOf = (s: DaysState): string | null => s.days[s.days.length - 1]?.day ?? null;

/** The window that opens on `day`: from 4 days before it, 14 days, slid in where the years end (so a window is always 14 days unless the years are fewer). */
export function windowAround(day: string, limits: DaysLimits): { from: string; days: number } {
  const target = clampDay(day, limits);
  let from = clampDay(addDaysToKey(target, -LEAD_DAYS), limits);
  const to = (start: string): string => (addDaysToKey(start, BATCH_DAYS - 1) > limits.max ? limits.max : addDaysToKey(start, BATCH_DAYS - 1));
  if (daysBetween(from, to(from)) + 1 < BATCH_DAYS) from = clampDay(addDaysToKey(to(from), -(BATCH_DAYS - 1)), limits);
  return { from, days: daysBetween(from, to(from)) + 1 };
}

/** The days to ask for beside the window on one side, or null where the years end. */
function edgeAsk(s: DaysState, kind: 'before' | 'after', id: number): DaysAsk | null {
  const first = firstOf(s);
  const last = lastOf(s);
  if (first === null || last === null) return null;
  if (kind === 'before') {
    if (first <= s.limits.min) return null;
    const from = clampDay(addDaysToKey(first, -BATCH_DAYS), s.limits);
    return { id, kind, from, days: daysBetween(from, first) };
  }
  if (last >= s.limits.max) return null;
  const from = addDaysToKey(last, 1);
  return { id, kind, from, days: Math.min(BATCH_DAYS, daysBetween(from, s.limits.max) + 1) };
}

const withPending = (s: DaysState, kind: AskKind, ask: DaysAsk | null): DaysState => ({ ...s, pending: { ...s.pending, [kind]: ask } });

/**
 * A new window around `day` (the first load, a jump to a far day, "Back to now"). The days already loaded stay in the state
 * until the answer lands; the asks of the edges are given up, and a failure of an earlier window is not one any more.
 */
export function askAround(state: DaysState, day: string): { state: DaysState; ask: DaysAsk } {
  const { from, days } = windowAround(day, state.limits);
  const ask: DaysAsk = { id: state.seq + 1, kind: 'replace', from, days };
  return { state: { ...state, seq: ask.id, pending: { replace: ask, before: null, after: null }, failed: { replace: null, before: false, after: false } }, ask };
}

/** Where a side stands. 'replace' is the window itself. */
export function edgeOf(state: DaysState, kind: AskKind): EdgeStatus {
  if (state.pending[kind]) return 'loading';
  if (kind === 'replace' ? state.failed.replace : state.failed[kind]) return 'failed';
  if (kind === 'replace' || state.days.length === 0) return 'idle';
  return (kind === 'before' ? firstOf(state)! <= state.limits.min : lastOf(state)! >= state.limits.max) ? 'end' : 'idle';
}

/**
 * The view moved: give up the days far from it, then ask for more on each side it is near. Nothing is asked while a window is
 * on its way (it is for other days), or on a side with an ask on its way, or on a side that failed (that is `retry`'s), or
 * past the picker's years. A view just outside the window drops nothing and asks for the way to it; one more than a batch
 * away from every loaded day (a fling past a slow answer) asks for a new window around it, the one `ask` of kind 'replace'.
 */
export function askNear(state: DaysState, view: DaysView): { state: DaysState; asks: DaysAsk[]; change: DaysChange } {
  let s = state;
  const first = firstOf(s);
  const last = lastOf(s);
  if (s.pending.replace || first === null || last === null) return { state, asks: [], change: NO_CHANGE };
  // A view more than a batch away from every loaded day (a fling past a slow answer) is a jump: a new window, not a chain of edges
  const gap = view.first > last ? daysBetween(last, view.first) : first > view.last ? daysBetween(view.last, first) : 0;
  if (gap > BATCH_DAYS) {
    const around = askAround(state, view.first);
    return { state: around.state, asks: [around.ask], change: NO_CHANGE };
  }
  let change = NO_CHANGE;

  // Far days go, if some of the window is left near the view; a side that lost days gives up its ask and its failure
  const keepFrom = addDaysToKey(view.first, -KEEP_DAYS);
  const keepTo = addDaysToKey(view.last, KEEP_DAYS);
  const newFirst = first > keepFrom ? first : keepFrom;
  const newLast = last < keepTo ? last : keepTo;
  if (newFirst <= newLast && (newFirst > first || newLast < last)) {
    const droppedBefore = newFirst > first ? daysBetween(first, newFirst) : 0;
    const droppedAfter = newLast < last ? daysBetween(newLast, last) : 0;
    s = {
      ...s,
      days: s.days.slice(droppedBefore, s.days.length - droppedAfter),
      pending: { ...s.pending, before: droppedBefore ? null : s.pending.before, after: droppedAfter ? null : s.pending.after },
      failed: { ...s.failed, before: droppedBefore ? false : s.failed.before, after: droppedAfter ? false : s.failed.after },
    };
    change = { ...NO_CHANGE, droppedBefore, droppedAfter };
  }

  const windowFirst = firstOf(s)!;
  const windowLast = lastOf(s)!;
  const asks: DaysAsk[] = [];
  for (const kind of ['before', 'after'] as const) {
    if (s.pending[kind] || s.failed[kind]) continue;
    const near = kind === 'before' ? daysBetween(windowFirst, view.first) < NEAR_EDGE_DAYS : daysBetween(view.last, windowLast) < NEAR_EDGE_DAYS;
    if (!near) continue;
    const ask = edgeAsk(s, kind, s.seq + 1);
    if (!ask) continue;
    s = { ...withPending(s, kind, ask), seq: ask.id };
    asks.push(ask);
  }
  return { state: change === NO_CHANGE && asks.length === 0 ? state : s, asks, change };
}

/** Asks again what failed: the window, or one edge. No ask where nothing failed, one is on its way, or the years end. */
export function retry(state: DaysState, kind: AskKind): { state: DaysState; ask: DaysAsk | null } {
  if (state.pending[kind]) return { state, ask: null };
  const id = state.seq + 1;
  if (kind === 'replace') {
    const lost = state.failed.replace;
    if (!lost) return { state, ask: null };
    const ask: DaysAsk = { ...lost, id };
    return { state: { ...state, seq: id, pending: { ...state.pending, replace: ask }, failed: { ...state.failed, replace: null } }, ask };
  }
  if (!state.failed[kind]) return { state, ask: null };
  const cleared: DaysState = { ...state, failed: { ...state.failed, [kind]: false } };
  const ask = edgeAsk(cleared, kind, id);
  if (!ask) return { state: cleared, ask: null };
  return { state: { ...withPending(cleared, kind, ask), seq: id }, ask };
}

/** A window that failed, or is on its way, is let go: the person goes on with the days there are. The first one never is: there are none. */
export function dismiss(state: DaysState): DaysState {
  if (state.days.length === 0 || (!state.failed.replace && !state.pending.replace)) return state;
  return { ...state, pending: { ...state.pending, replace: null }, failed: { ...state.failed, replace: null } };
}

/** Whether `days` are exactly the days `ask` asked for, in order. */
const answers = (ask: DaysAsk, days: readonly ZmanimCountedDay[]): boolean => days.length === ask.days && days.every((d, i) => d.day === addDaysToKey(ask.from, i));

/**
 * An answer to `ask`. Taken only while `ask` is the one on its way for its kind (and, at an edge, still beside the window):
 * anything else comes back as it was, `accepted` false. A failure, or days that are not the ones asked for, leaves the window
 * as it is and marks the edge (or the window) failed.
 */
export function receive(state: DaysState, ask: DaysAsk, outcome: ZmanimRangeOutcome): { state: DaysState; accepted: boolean; change: DaysChange } {
  const dropped = { state, accepted: false, change: NO_CHANGE };
  if (state.pending[ask.kind]?.id !== ask.id) return dropped;
  const first = firstOf(state);
  const last = lastOf(state);
  if (ask.kind !== 'replace' && (first === null || last === null || (ask.kind === 'before' ? addDaysToKey(ask.from, ask.days) !== first : ask.from !== addDaysToKey(last, 1)))) {
    return { state: withPending(state, ask.kind, null), accepted: false, change: NO_CHANGE };
  }
  const settled = withPending(state, ask.kind, null);
  if (outcome.kind !== 'ok' || !answers(ask, outcome.days)) {
    const marked: DaysState = ask.kind === 'replace' ? { ...settled, failed: { ...settled.failed, replace: ask } } : { ...settled, failed: { ...settled.failed, [ask.kind]: true } };
    return { state: marked, accepted: true, change: NO_CHANGE };
  }
  if (ask.kind === 'replace') {
    return { state: { ...settled, days: outcome.days, pending: { replace: null, before: null, after: null }, failed: { replace: null, before: false, after: false } }, accepted: true, change: { ...NO_CHANGE, replaced: true } };
  }
  if (ask.kind === 'before') return { state: { ...settled, days: [...outcome.days, ...settled.days] }, accepted: true, change: { ...NO_CHANGE, prepended: outcome.days.length } };
  return { state: { ...settled, days: [...settled.days, ...outcome.days] }, accepted: true, change: { ...NO_CHANGE, appended: outcome.days.length } };
}
