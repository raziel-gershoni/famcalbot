// Smoke test for the handle that follows the finger (owner 2026-12-07, "start with A";
// docs/superpowers/plans/2026-12-07-live-handle.md, Task 1): app/[locale]/(app)/dashboard/live-split.ts.
//
// It checks:
//  - liveTarget: the nearest step to the height the finger left, or, after a flick (0.5 px/ms or
//    faster), the first step beyond it in the flick's direction (the last one when there is none);
//  - the controller over a fake window and a fake target: it takes a gesture only with a target
//    or from the Agenda; a move under HANDLE_TAP_PX stays a tap (tap(from) on release, no frame);
//    past it the area follows the finger (start height + the move, clamped to 0 … grown), one frame
//    per animation frame however many moves; the release settles on liveTarget's step with the
//    move's velocity over its last 100 ms; a cancel settles back on the start; another pointer is
//    ignored, and so is a second gesture while one runs; from the Agenda, the first move down past
//    the tap calls enterWeek and the target registered after it gets the current height at once;
//    clicks are suppressed for a second after a gesture; dispose drops the listeners and the frame.
// Pure: no React, no network.
//
// Run with the fake env:
//   bash <scratchpad>/repro/run-env.sh scripts/smoke-live-split.ts

import { FLICK_PX_PER_MS, createLiveSplit, liveTarget, type LiveGeometry, type LivePointer, type LiveTarget } from '../app/[locale]/(app)/dashboard/live-split';
import { HANDLE_TAP_PX } from '../src/lib/calendar-view/month-layout';
import type { HomeView } from '../src/lib/calendar-view/home-storage';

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
/** Read through a call, so an assert's narrowing never makes a later comparison look impossible. */
const size = (list: readonly unknown[]) => list.length;
const num = (n: number) => n;
const GEO: LiveGeometry = { week: 120, split: 340, grown: 490 };

/** A window with listeners, a frame queue and a clock the checks move by hand. */
function world() {
  const listeners: { type: string; fn: (e: LivePointer) => void }[] = [];
  const frames: (() => void)[] = [];
  let now = 1000;
  const seen = { frames: [] as number[], settles: [] as string[], taps: [] as string[], enters: 0 };
  let target: LiveTarget | null = null;
  const makeTarget = (geo: LiveGeometry | null = GEO): LiveTarget => ({
    geometry: () => geo,
    frame: (h) => void seen.frames.push(h),
    settle: (next, h, from) => void seen.settles.push(`${from}→${next} at ${h}`),
  });
  const live = createLiveSplit({
    win: {
      addEventListener: (type: string, fn: (e: LivePointer) => void) => void listeners.push({ type, fn }),
      removeEventListener: (type: string, fn: (e: LivePointer) => void) => {
        const i = listeners.findIndex((l) => l.type === type && l.fn === fn);
        if (i >= 0) listeners.splice(i, 1);
      },
    },
    frame: (run) => {
      frames.push(run);
      return () => {
        const i = frames.indexOf(run);
        if (i >= 0) frames.splice(i, 1);
      };
    },
    now: () => now,
    enterWeek: () => {
      seen.enters++;
    },
    tap: (from: HomeView) => void seen.taps.push(from),
  });
  const fire = (type: string, y: number, id = 1) => listeners.filter((l) => l.type === type).forEach((l) => l.fn({ pointerId: id, clientY: y }));
  /** The handle a gesture began on: its own listeners (WebKit sends a touch's events there even once it is detached). */
  const elListeners: { type: string; fn: (e: LivePointer) => void }[] = [];
  const el = {
    addEventListener: (type: string, fn: (e: LivePointer) => void) => void elListeners.push({ type, fn }),
    removeEventListener: (type: string, fn: (e: LivePointer) => void) => {
      const i = elListeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) elListeners.splice(i, 1);
    },
  };
  /** One event object heard where `where` says: the handle, the window, or both (the handle first, as a bubble). */
  const send = (type: string, event: LivePointer, where: 'el' | 'win' | 'both') => {
    if (where !== 'win') elListeners.filter((l) => l.type === type).forEach((l) => l.fn(event));
    if (where !== 'el') listeners.filter((l) => l.type === type).forEach((l) => l.fn(event));
  };
  return {
    live,
    seen,
    listeners,
    el,
    elListeners,
    send,
    flush: () => frames.splice(0).forEach((run) => run()),
    pending: () => frames.length,
    tick: (ms: number) => {
      now += ms;
    },
    move: (y: number, id = 1) => fire('pointermove', y, id),
    up: (y: number, id = 1) => fire('pointerup', y, id),
    cancel: (y: number, id = 1) => fire('pointercancel', y, id),
    attach: (geo: LiveGeometry | null = GEO) => {
      target = makeTarget(geo);
      live.register(target);
      return target;
    },
    detach: () => live.register(null),
  };
}

async function main() {
  await check('liveTarget: the nearest step to the height left; a flick (0.5 px/ms) the first step beyond it in its direction, the last one at an end', () => {
    assert(FLICK_PX_PER_MS === 0.5, 'the flick speed');
    const cases: [number, number, HomeView][] = [
      [0, 0, 'agenda'],
      [55, 0, 'agenda'],
      [65, 0, 'week'],
      [229, 0, 'week'],
      [231, 0, 'split'],
      [414, 0, 'split'],
      [416, 0, 'grown'],
      [600, 0, 'grown'],
      [125, 0.6, 'split'],
      [125, -0.6, 'week'],
      [121, -0.6, 'week'],
      [120, -0.6, 'agenda'],
      [345, 0.6, 'grown'],
      [340, 0.6, 'grown'],
      [339, 0.6, 'split'],
      [490, 0.9, 'grown'],
      [10, -0.9, 'agenda'],
      [100, 0.4, 'week'],
      [100, -0.4, 'week'],
    ];
    for (const [h, v, want] of cases) assert(liveTarget(h, v, GEO) === want, `${h} at ${v}: ${liveTarget(h, v, GEO)} (want ${want})`);
  });

  await check('the controller takes a gesture only with a target, or from the Agenda; a second gesture while one runs is not taken', () => {
    const w = world();
    assert(w.live.begin({ pointerId: 1, clientY: 300 }, 'split') === false && size(w.listeners) === 0, 'no target: not taken');
    assert(w.live.begin({ pointerId: 1, clientY: 300 }, 'agenda') === true && size(w.listeners) === 3, 'the Agenda: taken, three window listeners');
    assert(w.live.begin({ pointerId: 2, clientY: 300 }, 'agenda') === false, 'a second gesture is not taken');
    w.up(300);
    assert(size(w.listeners) === 0, 'the listeners go with the release');
    w.attach();
    assert(w.live.begin({ pointerId: 1, clientY: 300 }, 'split') === true, 'with a target: taken');
    w.up(300);
  });

  await check('a move under HANDLE_TAP_PX is a tap: no frame, tap(from) on release, no settle', () => {
    const w = world();
    w.attach();
    w.live.begin({ pointerId: 1, clientY: 300 }, 'week');
    w.move(300 + HANDLE_TAP_PX - 1);
    w.flush();
    w.up(300 + HANDLE_TAP_PX - 1);
    assert(show(w.seen.frames) === '[]' && show(w.seen.taps) === show(['week']) && show(w.seen.settles) === '[]', `${show(w.seen)}`);
  });

  await check('past the tap the area follows the finger: the start step\'s height plus the move, clamped to 0 … grown, one frame per animation frame; the release settles on the nearest step after a pause', () => {
    const w = world();
    w.attach();
    w.live.begin({ pointerId: 1, clientY: 300 }, 'split');
    w.move(290);
    w.move(260);
    w.move(240);
    assert(w.pending() === 1, `one frame for three moves: ${w.pending()}`);
    w.flush();
    assert(show(w.seen.frames) === show([280]), `340 − 60: ${show(w.seen.frames)}`);
    w.move(-500);
    w.flush();
    w.move(900);
    w.flush();
    assert(show(w.seen.frames) === show([280, 0, 490]), `clamped: ${show(w.seen.frames)}`);
    w.move(130);
    w.flush();
    w.tick(500);
    w.move(130);
    w.up(130);
    assert(show(w.seen.settles) === show(['split→week at 170']), `the nearest after a pause: ${show(w.seen.settles)}`);
    assert(show(w.seen.taps) === '[]', 'no tap');
  });

  await check('a flick: the move\'s velocity over its last 100 ms picks the next step in its direction', () => {
    const w = world();
    w.attach();
    w.live.begin({ pointerId: 1, clientY: 300 }, 'week');
    w.tick(16);
    w.move(320);
    w.tick(16);
    w.move(345);
    w.tick(16);
    w.move(370);
    w.up(370);
    assert(show(w.seen.settles) === show(['week→split at 190']), `a flick down from 190 (nearer the week): ${show(w.seen.settles)}`);
    const v = world();
    v.attach();
    v.live.begin({ pointerId: 1, clientY: 300 }, 'split');
    v.tick(200);
    v.move(250);
    v.tick(400);
    v.move(249);
    v.up(249);
    assert(show(v.seen.settles) === show(['split→split at 289']), `a slow move: the nearest (only the last 100 ms count): ${show(v.seen.settles)}`);
  });

  await check('a cancel settles back on the start; another pointer\'s moves and release are ignored', () => {
    const w = world();
    w.attach();
    w.live.begin({ pointerId: 1, clientY: 300 }, 'split');
    w.move(250, 2);
    w.up(250, 2);
    w.flush();
    assert(show(w.seen.frames) === '[]' && show(w.seen.settles) === '[]' && size(w.listeners) === 3, 'pointer 2 ignored');
    w.move(250);
    w.cancel(250);
    assert(show(w.seen.settles) === show(['split→split at 290']) && size(w.listeners) === 0, `back on the start: ${show(w.seen.settles)}`);
    assert(w.pending() === 0, 'the pending frame dropped');
  });

  await check('from the Agenda: a move up stays put (0); the first move down past the tap calls enterWeek once; the target registered after it gets the current height at once; the release settles from the Agenda', () => {
    const w = world();
    w.live.begin({ pointerId: 1, clientY: 300 }, 'agenda');
    w.move(280);
    w.flush();
    assert(num(w.seen.enters) === 0 && show(w.seen.frames) === '[]', 'up: nothing');
    w.move(330);
    w.move(340);
    assert(num(w.seen.enters) === 1, `enterWeek once: ${w.seen.enters}`);
    w.flush();
    assert(show(w.seen.frames) === '[]', 'no target yet: no frame');
    w.attach();
    assert(show(w.seen.frames) === show([40]), `the registered target gets 40 at once: ${show(w.seen.frames)}`);
    w.tick(300);
    w.move(470);
    w.flush();
    assert(w.seen.frames.at(-1) === 170, `on into the month's interval: ${show(w.seen.frames)}`);
    w.tick(300);
    w.up(470);
    assert(show(w.seen.settles) === show(['agenda→week at 170']), `${show(w.seen.settles)}`);
  });

  await check('final review: a release after holding the finger still is no flick (the release counts as a sample: browsers send no move while a finger rests); a quick release still is', () => {
    const w = world();
    w.attach();
    w.live.begin({ pointerId: 1, clientY: 300 }, 'week');
    w.tick(16);
    w.move(320);
    w.tick(16);
    w.move(345);
    w.tick(16);
    w.move(370);
    w.tick(800);
    w.up(370);
    assert(show(w.seen.settles) === show(['week→week at 190']), `held still, then lifted at 190: the nearest: ${show(w.seen.settles)}`);
  });

  await check('final review: the moves and the release are heard on the handle the gesture began on (a detached handle\'s too), and an event heard on the handle and then on the window counts once', () => {
    const w = world();
    w.attach();
    w.live.begin({ pointerId: 1, clientY: 300 }, 'split', w.el);
    assert(size(w.elListeners) === 3, `three listeners on the handle: ${size(w.elListeners)}`);
    w.send('pointermove', { pointerId: 1, clientY: 250 }, 'el');
    w.flush();
    assert(show(w.seen.frames) === show([290]), `a move heard on the handle only: ${show(w.seen.frames)}`);
    const both = { pointerId: 1, clientY: 200 };
    w.send('pointermove', both, 'both');
    w.flush();
    assert(show(w.seen.frames) === show([290, 240]), `heard twice, drawn once: ${show(w.seen.frames)}`);
    w.tick(300);
    const up = { pointerId: 1, clientY: 200 };
    w.send('pointerup', up, 'both');
    assert(size(w.seen.settles) === 1 && size(w.elListeners) === 0 && size(w.listeners) === 0, `released once, every listener gone: ${show(w.seen.settles)}`);
  });

  await check('final review: a gesture whose release was lost (nothing heard for a second) ends at the next pointerdown, back where it began; within the second a second finger is refused and busy() says so; a mouse moving with no button held releases', () => {
    const w = world();
    w.attach();
    w.live.begin({ pointerId: 1, clientY: 300 }, 'split');
    w.move(250);
    assert(w.live.busy() && w.live.begin({ pointerId: 2, clientY: 300 }, 'split') === false, 'busy: a second finger refused');
    w.tick(1500);
    assert(!w.live.busy() && show(w.seen.settles) === show(['split→split at 290']), `stale: ended, back on the split: ${show(w.seen.settles)}`);
    assert(w.live.begin({ pointerId: 3, clientY: 300 }, 'split') === true, 'a new gesture taken');
    w.listeners.filter((l) => l.type === 'pointermove').forEach((l) => l.fn({ pointerId: 3, clientY: 250, pointerType: 'mouse', buttons: 1 }));
    w.tick(300);
    w.listeners.filter((l) => l.type === 'pointermove').forEach((l) => l.fn({ pointerId: 3, clientY: 250, pointerType: 'mouse', buttons: 0 }));
    assert(!w.live.busy() && size(w.listeners) === 0 && w.seen.settles.at(-1) === 'split→split at 290', `the buttonless move released: ${show(w.seen.settles)}`);
  });

  await check('clicks are suppressed for a second after a gesture from the Agenda (its handle gives way to the Month\'s; a tap\'s too), not after any other; dispose drops the listeners and the frame', () => {
    const w = world();
    w.attach();
    assert(!w.live.clickSuppressed(), 'none before');
    w.live.begin({ pointerId: 1, clientY: 300 }, 'week');
    w.move(250);
    w.up(250);
    assert(!w.live.clickSuppressed(), 'not after a gesture from the week');
    w.live.begin({ pointerId: 1, clientY: 300 }, 'agenda');
    w.up(300);
    assert(w.live.clickSuppressed(), 'right after a tap from the Agenda');
    w.tick(999);
    assert(w.live.clickSuppressed(), 'within a second');
    w.tick(2);
    assert(!w.live.clickSuppressed(), 'after a second');
    w.live.begin({ pointerId: 1, clientY: 300 }, 'week');
    w.move(200);
    const frames = size(w.seen.frames);
    w.live.dispose();
    assert(size(w.listeners) === 0 && w.pending() === 0, 'disposed');
    w.flush();
    assert(size(w.seen.frames) === frames, 'no frame after dispose');
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
