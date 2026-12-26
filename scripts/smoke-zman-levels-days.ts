// Smoke test for the zmanim screen's store of loaded days (src/lib/zman-levels/days.ts) and the loader that makes its requests
// (days-loader.ts). Spec:
// docs/superpowers/specs/2026-12-25-zmanim-levels-design.md §2 (the list loads more days as it is scrolled, both ways, with no
// wall inside the picker's years).
//
// What it pins:
//   - the first window and a jump: from 4 days before the day, 14 days, and fewer where the picker's years end;
//   - what to ask as the view nears an edge: 14 days a time, both sides, fewer at the limits and nothing past them, one
//     request a side at a time, none while a jump is on its way;
//   - an edge that failed: the other side goes on, nothing is asked again by scrolling, Retry asks again;
//   - a jump replaces the window, and an older answer that lands late (before it, after it, or twice) changes nothing;
//   - far days are dropped and the window stays contiguous, with every day of the view in it, over two years of scrolling;
//   - the loader: it tells the screen only what changed, one asked window at a time wins, a request that throws is a failure (logged by
//     its days alone), Retry and letting go, days counted by another place open a new window, and nothing after it is disposed;
//   - values in, values out: no state is changed, and nothing here fetches, draws or waits.
//
// Pure: no database, Redis, network or env:
//   npx tsx scripts/smoke-zman-levels-days.ts

import fs from 'node:fs';
import path from 'node:path';
import { PICKER_MAX_DAY, PICKER_MIN_DAY } from '../src/lib/calendar-view/picker-model';
import type { ZmanimCountedDay, ZmanimRangeOutcome } from '../src/lib/calendar-view/zmanim-list';
import * as store from '../src/lib/zman-levels/days';
import type { DaysAsk, DaysState, DaysView } from '../src/lib/zman-levels/days';
import { countedBy, createDaysLoader, type DaysLoader, type DaysNow } from '../src/lib/zman-levels/days-loader';

const results: Array<{ name: string; ok: boolean; reason?: string }> = [];
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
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
const show = (value: unknown): string => JSON.stringify(value);

const after = (day: string, n: number): string => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const between = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/** What the server answers: only a day's own key matters to the store. */
const serve = (ask: DaysAsk): ZmanimCountedDay[] => Array.from({ length: ask.days }, (_, i) => ({ day: after(ask.from, i) }) as ZmanimCountedDay);
const ok = (ask: DaysAsk) => ({ kind: 'ok', days: serve(ask) }) as const;
const failed = { kind: 'failed', status: 500 } as const;
const keys = (s: DaysState): string[] => s.days.map((d) => d.day);
const hasDay = (s: DaysState, day: string): boolean => keys(s).includes(day);
const loading = (s: DaysState): boolean => store.edgeOf(s, 'replace') === 'loading';
const contiguous = (s: DaysState): boolean => s.days.every((d, i) => i === 0 || d.day === after(s.days[i - 1].day, 1));

const TODAY = '2026-12-25';
const LIMITS = { min: '2026-12-01', max: '2027-01-20' };
const view = (first: string, last = first): DaysView => ({ first, last });

/** A window of `n` days from `from`, as the answers made it. */
function windowOf(from: string, n: number, limits?: store.DaysLimits): DaysState {
  const first = store.askAround(store.emptyDays(limits), from);
  const ask = { ...first.ask, from, days: n };
  const s = store.receive({ ...first.state, pending: { ...first.state.pending, replace: ask } }, ask, ok(ask));
  assert(s.accepted && s.state.days.length === n, 'the window');
  return s.state;
}

async function main(): Promise<void> {
  await check('the constants: 14 days a time, 4 before the day, the picker\'s own years', () => {
  assert(store.BATCH_DAYS === 14 && store.LEAD_DAYS === 4, `${store.BATCH_DAYS} ${store.LEAD_DAYS}`);
  const s = store.emptyDays();
  assert(s.limits.min === PICKER_MIN_DAY && s.limits.max === PICKER_MAX_DAY && s.days.length === 0, show(s.limits));
});

  await check('the first window and a jump: from 4 days before the day, 14 days; at the limits fewer is never asked, the window slides in instead', () => {
  const around = (day: string, limits = LIMITS) => store.windowAround(day, limits);
  assert(show(around(TODAY)) === show({ from: '2026-12-21', days: 14 }), show(around(TODAY)));
  assert(show(around('2026-12-01')) === show({ from: '2026-12-01', days: 14 }), 'at the first day');
  assert(show(around('2026-12-03')) === show({ from: '2026-12-01', days: 14 }), 'two days from it');
  assert(show(around('2027-01-20')) === show({ from: '2027-01-07', days: 14 }), 'at the last day');
  assert(show(around('2027-01-18')) === show({ from: '2027-01-07', days: 14 }), 'near the last day');
  assert(show(around('2026-11-01')) === show({ from: '2026-12-01', days: 14 }), 'before the first day is the first day');
  assert(show(around('2027-03-01')) === show({ from: '2027-01-07', days: 14 }), 'after the last day is the last');
  assert(show(around('1900-01-01', { min: PICKER_MIN_DAY, max: PICKER_MAX_DAY })) === show({ from: '1900-01-01', days: 14 }), 'the picker\'s first day');
  assert(show(around('2100-12-31', { min: PICKER_MIN_DAY, max: PICKER_MAX_DAY })) === show({ from: '2100-12-18', days: 14 }), 'the picker\'s last day');
  const tiny = { min: '2026-12-10', max: '2026-12-12' };
  assert(show(around(TODAY, tiny)) === show({ from: '2026-12-10', days: 3 }), 'a range of years shorter than a batch is asked whole');
});

  await check('the first load: one ask with an id, nothing else is asked while it is on its way, and its answer is the window', () => {
  const first = store.askAround(store.emptyDays(LIMITS), TODAY);
  assert(first.ask.kind === 'replace' && first.ask.from === '2026-12-21' && first.ask.days === 14 && typeof first.ask.id === 'number', show(first.ask));
  assert(loading(first.state) && store.edgeOf(first.state, 'before') === 'idle', 'loading');
  const none = store.askNear(first.state, view(TODAY));
  assert(none.asks.length === 0 && none.state === first.state, 'nothing while the window is on its way');
  const landed = store.receive(first.state, first.ask, ok(first.ask));
  assert(landed.accepted && landed.change.replaced && keys(landed.state).length === 14 && keys(landed.state)[0] === '2026-12-21' && !loading(landed.state), show(landed.change));
  assert(keys(landed.state).indexOf(TODAY) === 4, 'the day it opened on is the fifth');
});

  await check('near an edge: 14 days before it, 14 after it, one ask a side at a time; not near, nothing', () => {
  const s = windowOf('2026-12-10', 30, { min: '2026-01-01', max: '2027-12-31' });
  const lim = { min: '2026-01-01', max: '2027-12-31' };
  assert(store.askNear(s, view('2026-12-20', '2026-12-25')).asks.length === 0, 'in the middle');
  const near = store.askNear({ ...s, limits: lim }, view('2026-12-14', '2026-12-25'));
  assert(near.asks.length === 1 && near.asks[0].kind === 'before' && near.asks[0].from === '2026-11-26' && near.asks[0].days === 14, show(near.asks));
  const both = store.askNear({ ...s, limits: lim }, view('2026-12-12', '2027-01-06'));
  assert(both.asks.length === 2, show(both.asks));
  const [b, a] = both.asks;
  assert(b.kind === 'before' && b.from === '2026-11-26' && b.days === 14 && a.kind === 'after' && a.from === '2027-01-09' && a.days === 14 && b.id !== a.id, show(both.asks));
  const again = store.askNear(both.state, view('2026-12-12', '2027-01-06'));
  assert(again.asks.length === 0 && store.edgeOf(again.state, 'before') === 'loading' && store.edgeOf(again.state, 'after') === 'loading', 'one a side at a time');
  // The view just at the threshold
  const at = store.askNear({ ...s, limits: lim }, view('2026-12-17', '2027-01-01'));
  assert(at.asks.length === 0, `7 days from both edges is not near: ${show(at.asks)}`);
  const just = store.askNear({ ...s, limits: lim }, view('2026-12-16', '2027-01-02'));
  assert(just.asks.length === 2, `6 days is: ${show(just.asks)}`);
});

  await check('an answer lands on its edge: before or after, contiguous, with what changed said; the other side is not touched', () => {
  const lim = { min: '2026-01-01', max: '2027-12-31' };
  const s = windowOf('2026-12-10', 30, lim);
  const asked = store.askNear(s, view('2026-12-12', '2027-01-06'));
  const [b, a] = asked.asks;
  const first = store.receive(asked.state, a, ok(a));
  assert(first.accepted && first.change.appended === 14 && first.change.prepended === 0 && keys(first.state).length === 44 && contiguous(first.state), show(first.change));
  assert(store.edgeOf(first.state, 'after') === 'idle' && store.edgeOf(first.state, 'before') === 'loading', 'the other side goes on');
  const second = store.receive(first.state, b, ok(b));
  assert(second.accepted && second.change.prepended === 14 && keys(second.state)[0] === '2026-11-26' && keys(second.state).length === 58 && contiguous(second.state), show(second.change));
});

  await check('the limits: fewer days than 14 close to them, nothing past them, and the edge says it is the end', () => {
  const low = windowOf('2026-12-06', 14, LIMITS);
  const l = store.askNear(low, view('2026-12-06'));
  assert(l.asks.length === 1 && l.asks[0].from === '2026-12-01' && l.asks[0].days === 5, show(l.asks));
  const landed = store.receive(l.state, l.asks[0], ok(l.asks[0]));
  assert(keys(landed.state)[0] === '2026-12-01' && store.edgeOf(landed.state, 'before') === 'end', 'the first day is the end');
  assert(store.askNear(landed.state, view('2026-12-01')).asks.length === 0, 'nothing past the first day');
  const high = windowOf('2027-01-01', 14, LIMITS);
  const h = store.askNear(high, view('2027-01-10', '2027-01-14'));
  assert(h.asks.length === 1 && h.asks[0].kind === 'after' && h.asks[0].from === '2027-01-15' && h.asks[0].days === 6, show(h.asks));
  const up = store.receive(h.state, h.asks[0], ok(h.asks[0]));
  assert(keys(up.state).at(-1) === '2027-01-20' && store.edgeOf(up.state, 'after') === 'end' && store.askNear(up.state, view('2027-01-19', '2027-01-20')).asks.length === 0, 'the last day');
  // The real years
  const wide = { min: PICKER_MIN_DAY, max: PICKER_MAX_DAY };
  const top = windowOf('2100-12-18', 14, wide);
  assert(store.askNear(top, view('2100-12-30', '2100-12-31')).asks.length === 0 && store.edgeOf(top, 'after') === 'end', 'the picker\'s last day');
});

  await check('an edge that failed: it says so, scrolling does not ask again, the other side goes on, and Retry asks the same edge again', () => {
  const lim = { min: '2026-01-01', max: '2027-12-31' };
  const s = windowOf('2026-12-10', 30, lim);
  const asked = store.askNear(s, view('2026-12-12', '2027-01-06'));
  const [b, a] = asked.asks;
  const lost = store.receive(asked.state, b, failed);
  assert(lost.accepted && store.edgeOf(lost.state, 'before') === 'failed' && keys(lost.state).length === 30, 'failed');
  const calm = store.askNear(lost.state, view('2026-12-12', '2027-01-06'));
  assert(calm.asks.length === 0 && calm.state === lost.state, `no new ask by scrolling: ${show(calm.asks)}`);
  const onAfter = store.receive(lost.state, a, ok(a));
  assert(onAfter.accepted && keys(onAfter.state).length === 44 && store.edgeOf(onAfter.state, 'before') === 'failed', 'the after side lands');
  assert(store.retry(onAfter.state, 'after').ask === null, 'nothing to retry on a side that did not fail');
  const again = store.retry(onAfter.state, 'before');
  assert(again.ask !== null && again.ask.kind === 'before' && again.ask.from === '2026-11-26' && again.ask.days === 14 && again.ask.id !== b.id && store.edgeOf(again.state, 'before') === 'loading', show(again.ask));
  assert(store.retry(again.state, 'before').ask === null, 'one at a time');
  const late = store.receive(again.state, b, ok(b));
  assert(!late.accepted && late.state === again.state, 'the old ask is not the one on its way');
  const done = store.receive(again.state, again.ask, ok(again.ask));
  assert(done.accepted && keys(done.state)[0] === '2026-11-26' && store.edgeOf(done.state, 'before') === 'idle', 'the retry lands');
  // A failed retry fails again
  const twice = store.receive(again.state, again.ask, failed);
  assert(store.edgeOf(twice.state, 'before') === 'failed', 'fails again');
});

  await check('a jump replaces the window; the answer of an older ask, before or after it, changes nothing', () => {
  const lim = { min: '2026-01-01', max: '2027-12-31' };
  const s = windowOf('2026-12-10', 30, lim);
  const edges = store.askNear(s, view('2026-12-12', '2027-01-06'));
  const jump = store.askAround(edges.state, '2027-06-15');
  assert(jump.ask.kind === 'replace' && jump.ask.from === '2027-06-11' && jump.ask.days === 14 && keys(jump.state).length === 30, 'the old window stays until the new one comes');
  assert(store.edgeOf(jump.state, 'before') === 'idle' && store.edgeOf(jump.state, 'after') === 'idle', 'the edges\' asks are given up');
  for (const ask of edges.asks) {
    const late = store.receive(jump.state, ask, ok(ask));
    assert(!late.accepted && late.state === jump.state, `an edge answer lands during the jump: ${ask.kind}`);
  }
  const landed = store.receive(jump.state, jump.ask, ok(jump.ask));
  assert(landed.accepted && keys(landed.state)[0] === '2027-06-11' && keys(landed.state).length === 14 && !hasDay(landed.state, TODAY), 'the window is the new one');
  for (const ask of edges.asks) assert(!store.receive(landed.state, ask, ok(ask)).accepted, `an edge answer lands after it: ${ask.kind}`);
  assert(!store.receive(landed.state, jump.ask, ok(jump.ask)).accepted, 'the same answer twice');
});

  await check('one newer request wins: of two jumps the older answer is dropped, whenever it lands', () => {
  const s = windowOf('2026-12-10', 30, { min: '2026-01-01', max: '2027-12-31' });
  const one = store.askAround(s, '2027-03-01');
  const two = store.askAround(one.state, '2027-09-01');
  assert(two.ask.id > one.ask.id, 'ids rise');
  const early = store.receive(two.state, one.ask, ok(one.ask));
  assert(!early.accepted && early.state === two.state, 'the older lands first: dropped');
  const newer = store.receive(two.state, two.ask, ok(two.ask));
  assert(newer.accepted && keys(newer.state)[0] === '2027-08-28', 'the newer lands');
  const late = store.receive(newer.state, one.ask, ok(one.ask));
  assert(!late.accepted && late.state === newer.state, 'the older lands last: dropped');
  // Back to now while a jump is out
  const back = store.askAround(one.state, TODAY);
  assert(!store.receive(back.state, one.ask, ok(one.ask)).accepted && store.receive(back.state, back.ask, ok(back.ask)).accepted, 'back to now wins over the jump');
});

  await check('a jump that failed keeps the window and says so; Retry asks the same window again, and a late answer of the failed ask is dropped', () => {
  const s = windowOf('2026-12-10', 30, { min: '2026-01-01', max: '2027-12-31' });
  const jump = store.askAround(s, '2027-06-15');
  const lost = store.receive(jump.state, jump.ask, failed);
  assert(lost.accepted && keys(lost.state).length === 30 && store.edgeOf(lost.state, 'replace') === 'failed' && !loading(lost.state), 'failed, window kept');
  const again = store.retry(lost.state, 'replace');
  assert(again.ask !== null && again.ask.from === jump.ask.from && again.ask.days === jump.ask.days && again.ask.id > jump.ask.id && loading(again.state), show(again.ask));
  assert(!store.receive(again.state, jump.ask, ok(jump.ask)).accepted, 'the failed one is not the one on its way');
  assert(store.receive(again.state, again.ask, ok(again.ask)).accepted, 'the retry lands');
  // The first load that failed: no days, a failure, Retry
  const first = store.askAround(store.emptyDays(LIMITS), TODAY);
  const none = store.receive(first.state, first.ask, failed);
  assert(none.state.days.length === 0 && store.edgeOf(none.state, 'replace') === 'failed', 'no days, failed');
  const retry = store.retry(none.state, 'replace');
  assert(retry.ask?.from === '2026-12-21' && store.receive(retry.state, retry.ask, ok(retry.ask)).state.days.length === 14, 'and it comes');
  // A new jump clears the failure
  const fresh = store.askAround(lost.state, TODAY);
  assert(fresh.state.failed.replace === null && store.edgeOf(fresh.state, 'replace') === 'loading', 'a new jump is not a failure');
});

  await check('an answer that is not the days asked for is a failure, not a hole in the window', () => {
  const s = windowOf('2026-12-10', 30, { min: '2026-01-01', max: '2027-12-31' });
  const asked = store.askNear(s, view('2026-12-12', '2026-12-14'));
  const b = asked.asks[0];
  const wrong: Array<[string, ZmanimCountedDay[]]> = [['short', serve(b).slice(1)], ['shifted', serve({ ...b, from: after(b.from, 1) })], ['reversed', serve(b).reverse()], ['empty', []]];
  for (const [label, days] of wrong) {
    const out = store.receive(asked.state, b, { kind: 'ok', days });
    assert(out.accepted && store.edgeOf(out.state, 'before') === 'failed' && out.state.days.length === 30 && contiguous(out.state), label);
  }
  const jump = store.askAround(s, '2027-06-15');
  const out = store.receive(jump.state, jump.ask, { kind: 'ok', days: serve(jump.ask).slice(2) });
  assert(out.accepted && store.edgeOf(out.state, 'replace') === 'failed' && out.state.days.length === 30, 'a jump too');
});

  await check('an edge answer that is no longer beside the window (the window moved under it) is dropped and given up, never glued on with a hole', () => {
  const s = windowOf('2026-12-10', 30, { min: '2026-01-01', max: '2027-12-31' });
  const [b, a] = store.askNear(s, view('2026-12-12', '2027-01-06')).asks;
  const asked = store.askNear(s, view('2026-12-12', '2027-01-06')).state;
  const moved = { ...asked, days: asked.days.slice(3) };
  const late = store.receive(moved, b, ok(b));
  assert(!late.accepted && late.state.days.length === 27 && store.edgeOf(late.state, 'before') === 'idle', 'before');
  const shorter = { ...asked, days: asked.days.slice(0, 20) };
  const lateAfter = store.receive(shorter, a, ok(a));
  assert(!lateAfter.accepted && lateAfter.state.days.length === 20 && contiguous(lateAfter.state), 'after');
});

  await check('far days are dropped: 42 days beyond the view on each side stay, the rest go, the window stays contiguous, and the edge that was beyond is idle again', () => {
  const lim = { min: '2026-01-01', max: '2027-12-31' };
  const s = windowOf('2026-06-01', 200, lim);
  const out = store.askNear(s, view('2026-08-01', '2026-08-03'));
  assert(keys(out.state)[0] === '2026-06-20' && keys(out.state).at(-1) === '2026-09-14' && contiguous(out.state), `${keys(out.state)[0]} ${keys(out.state).at(-1)}`);
  assert(out.change.droppedBefore === 19 && out.change.droppedAfter === 200 - 19 - (between('2026-06-20', '2026-09-14') + 1) && out.asks.length === 0, show(out.change));
  assert(store.askNear(out.state, view('2026-08-01', '2026-08-03')).state === out.state, 'nothing more to drop: the same state');
  // A view of many days keeps them all
  const wide = store.askNear(s, view('2026-07-01', '2026-09-15'));
  assert(hasDay(wide.state, '2026-07-01') && hasDay(wide.state, '2026-09-15') && contiguous(wide.state), 'a wide view');
  // Dropping a side gives up its ask: a late answer is dropped, not glued on with a hole
  const edges = store.askNear(windowOf('2026-06-01', 60, lim), view('2026-06-02', '2026-06-04'));
  assert(edges.asks.length === 1 && edges.asks[0].kind === 'before', 'asked before');
  const moved = store.askNear(edges.state, view('2026-07-25', '2026-07-27'));
  assert(moved.change.droppedBefore > 0 && store.edgeOf(moved.state, 'before') === 'idle', 'the before side was dropped and given up');
  assert(!store.receive(moved.state, edges.asks[0], ok(edges.asks[0])).accepted, 'its late answer is dropped');
  // A view just outside the window drops nothing and asks for the way to it
  const far = store.askNear(windowOf('2026-06-01', 30, lim), view('2026-07-10', '2026-07-12'));
  assert(far.state.days.length === 30 && far.asks.length === 1 && far.asks[0].kind === 'after' && far.asks[0].from === '2026-07-01', `outside: ${show(far.asks)} ${far.state.days.length}`);
  // One more than a batch from every loaded day is a jump: a window around it, the days kept till it lands, nothing else asked
  const fling = store.askNear(windowOf('2026-06-01', 30, lim), view('2026-08-20', '2026-08-22'));
  assert(fling.asks.length === 1 && fling.asks[0].kind === 'replace' && fling.asks[0].from === '2026-08-16' && fling.state.days.length === 30 && loading(fling.state), `fling: ${show(fling.asks)}`);
  const before = store.askNear(windowOf('2026-06-01', 30, lim), view('2026-05-01', '2026-05-03'));
  assert(before.asks.length === 1 && before.asks[0].kind === 'replace' && before.asks[0].from === '2026-04-27', `fling back: ${show(before.asks)}`);
  assert(store.askNear(windowOf('2026-06-01', 30, lim), view('2026-07-14', '2026-07-14')).asks[0].kind === 'after', 'exactly a batch is still the edge');
});

  await check('scrolling two years forward and back with answers that come late: every day once, in order, in the window when it is in view, one ask a side, at most 14 days an ask, and the window stays small', () => {
  const lim = { min: '2026-01-01', max: '2028-12-31' };
  const opened = store.askAround(store.emptyDays(lim), '2026-06-01');
  let s = opened.state;
  const inflight: DaysAsk[] = [];
  const land = (n: number) => {
    for (let i = 0; i < n && inflight.length; i++) {
      const ask = inflight.shift()!;
      s = store.receive(s, ask, ok(ask)).state;
    }
  };
  inflight.push(opened.ask);
  land(1);
  let biggest = 0;
  const walk = (from: string, to: string, step: number) => {
    for (let day = from; step > 0 ? day <= to : day >= to; day = after(day, step)) {
      const v = view(day, after(day, 3));
      const move = () => {
        const was = s.pending;
        const got = store.askNear(s, v);
        s = got.state;
        assert(contiguous(s), `a hole at ${day}`);
        for (const ask of got.asks) {
          assert(ask.days >= 1 && ask.days <= 14, `ask size ${ask.days}`);
          assert(was[ask.kind] === null, `a second ${ask.kind} ask at ${day}`);
          inflight.push(ask);
        }
      };
      move();
      if (day.endsWith('5')) { land(1); move(); } // an answer comes every so often, not at once; the view is looked at again when it does
      biggest = Math.max(biggest, s.days.length);
      if (hasDay(s, day) && hasDay(s, after(day, 3))) continue;
      assert(inflight.length > 0 || store.edgeOf(s, 'before') === 'end' || store.edgeOf(s, 'after') === 'end', `at ${day} the view is not in the window and nothing is on its way`);
    }
  };
  walk('2026-06-01', '2028-12-20', 2);
  walk('2028-12-20', '2026-01-02', -2);
  land(10);
  assert(biggest <= 42 * 2 + 4 + 14 * 3, `the window grew to ${biggest}`);
  assert(biggest >= 42, `it did hold days: ${biggest}`);
  assert(s.days[0].day >= lim.min && s.days.at(-1)!.day <= lim.max, 'inside the limits');
});

  await check('values in, values out: no call changes the state it was given, and a state is plain data', () => {
  const lim = { min: '2026-01-01', max: '2027-12-31' };
  const s = windowOf('2026-12-10', 30, lim);
  const frozen = JSON.parse(JSON.stringify(s)) as DaysState;
  const deep = (o: unknown): void => { if (o && typeof o === 'object') { Object.freeze(o); Object.values(o).forEach(deep); } };
  deep(s);
  const a = store.askNear(s, view('2026-12-12', '2027-01-06'));
  const j = store.askAround(a.state, '2027-06-01');
  deep(a.state); deep(j.state);
  store.receive(a.state, a.asks[0], ok(a.asks[0]));
  store.receive(j.state, j.ask, failed);
  store.retry(store.receive(a.state, a.asks[0], failed).state, 'before');
  store.askNear(windowOf('2026-06-01', 200, lim), view('2026-08-01'));
  assert(show(s) === show(frozen), 'the state given changed');
  assert(JSON.stringify(a.state) !== undefined && !/function/.test(Object.values(a.state).map((v) => typeof v).join()), 'plain data');
});

  await check('no fetch, no React, no timers, no clock and no global state in the store: its imports are the Mini App\'s own pure modules, and a second store is its own', () => {
  const file = fs.readFileSync(path.resolve(__dirname, '../src/lib/zman-levels/days.ts'), 'utf8');
  const code = file.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const from = [...code.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert(from.length > 0 && from.every((f) => /^\.\.\/calendar-view\/[\w-]+$/.test(f)), `imports ${show(from)}`);
  assert(!/\bfetch\b|\buseEffect\b|react|setTimeout|setInterval|requestAnimationFrame|Date\.now|new Date\(\)|performance\.now|globalThis|\bwindow\b|document\./.test(code), 'a side effect');
  assert(!/^(let|var) /m.test(code), 'module state');
  // Two stores meet nowhere: their ids are their own
  const x = store.askAround(store.emptyDays(), TODAY);
  const y = store.askAround(store.emptyDays(), TODAY);
  assert(x.ask.id === y.ask.id && store.receive(y.state, x.ask, ok(x.ask)).accepted, 'independent');
  assert(store.receive(store.emptyDays(), x.ask, ok(x.ask)).accepted === false, 'an answer for a store that asked nothing is dropped');
});

  // ---- The loader ----
  /** Read afresh: what a loader has now, how often it asked (the checks before it do not bind their types). */
  const nowOf = (l: DaysLoader): DaysNow => l.now;
  const count = (list: readonly unknown[]): number => list.length;
  const settle = () => new Promise((r) => setImmediate(r));
  const place = (name: string) => (d: ZmanimCountedDay) => ({ ...d, tz: 'Asia/Jerusalem', community: 'sephardi', place: { source: 'saved', name } }) as ZmanimCountedDay;
  /** A loader whose server is held: `land(n)` answers the n-th request. */
  const held = (name = 'A') => {
    const asked: DaysAsk[] = [];
    const lands: Array<(o: ZmanimRangeOutcome) => void> = [];
    const told: DaysNow[] = [];
    const loader = createDaysLoader((from, days) => {
      asked.push({ id: 0, kind: 'replace', from, days });
      return new Promise((resolve) => lands.push(resolve));
    }, (now) => told.push(now));
    return { loader, asked, told, land: async (n: number, o?: ZmanimRangeOutcome, by = name) => { lands[n](o ?? { kind: 'ok', days: serve(asked[n]).map(place(by)) }); await settle(); } };
  };

  await check('the loader: a window, then more on the side the view is near; what it tells is only what changed; the newest window wins over an older answer that lands after it', async () => {
    const h = held();
    h.loader.open(TODAY);
    assert(count(h.asked) === 1 && h.asked[0].from === '2026-12-21' && count(h.told) === 0 && nowOf(h.loader).window === 'loading', 'nothing new to tell: it began loading');
    await h.land(0);
    assert(count(h.told) === 1 && h.told[0].days.length === 14 && h.told[0].window === 'idle', show(h.told.map((t) => [t.days.length, t.window])));
    h.loader.view(view(TODAY, '2026-12-26'));
    assert(count(h.asked) === 2 && h.asked[1].from === '2026-12-07' && nowOf(h.loader).before === 'loading' && nowOf(h.loader).after === 'idle', show(h.asked));
    const n = count(h.told);
    h.loader.view(view(TODAY, '2026-12-26'));
    assert(count(h.asked) === 2 && count(h.told) === n, 'the same view asked or told again');
    h.loader.open('2027-06-01');
    h.loader.open('2027-09-01');
    await h.land(3);
    const days = nowOf(h.loader).days;
    assert(days[0].day === '2027-08-28', days[0].day);
    await h.land(2);
    await h.land(1);
    assert(nowOf(h.loader).days === days, 'an older answer took the window');
  });

  await check('the loader: a request that throws or fails is a failure, logged by its days alone; Retry asks for the same; let go, the days there are go on, and an edge can be asked again', async () => {
    const lines: string[] = [];
    const error = console.error;
    console.error = (...a: unknown[]) => lines.push(String(a[0]));
    try {
      let how: 'throw' | 'fail' | 'ok' = 'throw';
      const asked: string[] = [];
      const loader = createDaysLoader(async (from, days) => {
        asked.push(`${from}+${days}`);
        if (how === 'throw') throw new Error('Tel Aviv 32.08');
        return how === 'fail' ? { kind: 'failed', status: 500 } : { kind: 'ok', days: serve({ id: 0, kind: 'replace', from, days }).map(place('A')) };
      }, () => undefined);
      loader.open(TODAY);
      await settle();
      assert(nowOf(loader).window === 'failed' && count(nowOf(loader).days) === 0 && show(lines) === show(['[zman-levels] 14 days from 2026-12-21 could not be read:']), show([nowOf(loader).window, lines]));
      how = 'ok';
      loader.retry('replace');
      await settle();
      assert(show(asked) === show(['2026-12-21+14', '2026-12-21+14']) && count(nowOf(loader).days) === 14, show(asked));
      how = 'fail';
      loader.open('2028-01-01');
      await settle();
      assert(nowOf(loader).window === 'failed' && nowOf(loader).days[0].day === '2026-12-21', 'the days there were are gone');
      loader.dismiss();
      assert(nowOf(loader).window === 'idle', 'let go');
      loader.view(view('2027-01-01'));
      await settle();
      assert(nowOf(loader).after === 'failed' && nowOf(loader).before === 'idle', show([nowOf(loader).before, nowOf(loader).after]));
      how = 'ok';
      loader.retry('after');
      await settle();
      assert(nowOf(loader).after === 'idle' && count(nowOf(loader).days) === 28, `${count(nowOf(loader).days)} days`);
    } finally {
      console.error = error;
    }
  });

  await check('the loader: a window that is let go, on its way or failed, leaves the days there are as they were: its answer is dropped, and the edges near the view are asked for again', async () => {
    for (const fails of [false, true]) {
      const h = held();
      h.loader.open(TODAY);
      await h.land(0);
      h.loader.view(view('2027-01-02', '2027-01-03'));
      assert(count(h.asked) === 2 && h.asked[1].from === '2027-01-04' && nowOf(h.loader).after === 'loading', show(h.asked));
      h.loader.open('2027-06-01'); // gives up the edge that was on its way
      if (fails) await h.land(2, failed);
      assert(nowOf(h.loader).window === (fails ? 'failed' : 'loading') && nowOf(h.loader).after === 'idle', 'the far window');
      h.loader.dismiss();
      assert(nowOf(h.loader).window === 'idle' && nowOf(h.loader).after === 'loading' && count(h.asked) === 4 && h.asked[3].from === '2027-01-04', `the edge is silent: ${show([nowOf(h.loader).after, h.asked.map((a) => a.from)])}`);
      if (!fails) await h.land(2);
      assert(nowOf(h.loader).days[0].day === '2026-12-21', 'a window that was let go took the days');
      await h.land(3);
      assert(count(nowOf(h.loader).days) === 28 && nowOf(h.loader).after === 'idle', `${count(nowOf(h.loader).days)} days`);
    }
    // Nothing to let go: nothing is asked, and the first window is never one to let go
    const first = held();
    first.loader.open(TODAY);
    first.loader.dismiss();
    assert(nowOf(first.loader).window === 'loading' && count(first.asked) === 1, 'the first window was let go');
  });

  await check('the loader: days counted by another place, community or zone never join the ones there are: a new window opens where the person is looking; disposed, an answer that lands and a view change nothing', async () => {
    const h = held();
    h.loader.open(TODAY);
    await h.land(0);
    h.loader.view(view('2027-01-02', '2027-01-03'));
    assert(count(h.asked) === 2 && h.asked[1].from === '2027-01-04', show(h.asked));
    await h.land(1, undefined, 'B');
    assert(count(nowOf(h.loader).days) === 14 && count(h.asked) === 3 && h.asked[2].from === '2026-12-29' && nowOf(h.loader).window === 'loading', show([count(nowOf(h.loader).days), h.asked]));
    await h.land(2, undefined, 'B');
    assert(count(nowOf(h.loader).days) === 14 && nowOf(h.loader).days.every((d) => d.place?.source === 'saved' && d.place.name === 'B'), 'two places in one list');
    const a = place('A')(serve({ id: 1, kind: 'after', from: TODAY, days: 1 })[0]);
    assert(countedBy(a) !== countedBy({ ...a, community: 'chabad' }) && countedBy(a) !== countedBy({ ...a, tz: 'Europe/Kyiv' }) && countedBy(a) === countedBy({ ...a, day: '2030-01-01' }), 'what days are counted by');
    // A listed city (someone without an account): its slug tells it from another in the same zone and custom, and from a place saved by that name
    const city = (slug: string): ZmanimCountedDay => ({ ...a, place: { source: 'city', slug } });
    assert(countedBy(city('haifa')) !== countedBy(city('eilat')) && countedBy(city('haifa')) === countedBy({ ...city('haifa'), day: '2030-01-01' }) && countedBy(city('A')) !== countedBy(a), 'the listed city');
    h.loader.open('2027-05-01');
    const told = count(h.told);
    h.loader.dispose();
    await h.land(3);
    h.loader.view(view('2026-12-30'));
    assert(count(h.told) === told && count(h.asked) === 4, 'a closed screen was told something');
  });


let failedCount = 0;
for (const r of results) {
  console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
  if (!r.ok) failedCount++;
}
console.log(`\n${results.length - failedCount}/${results.length} passed`);
process.exit(failedCount === 0 ? 0 : 1);
}

void main();
