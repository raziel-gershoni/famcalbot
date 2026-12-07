# The handle follows the finger — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** On an upright phone, dragging the split's handle moves the calendar area with the finger, continuously through the four steps (Agenda 0 → week → month → grown), and on release it settles on the nearest step (a flick: the next step in its direction), animating from where the finger left it.

**Spec:** `docs/superpowers/specs/2026-11-19-responsive-home-design.md` §3, amended by Task 4 (owner 2026-12-07: "start with A" — the handle only; pulling the list itself, B, is not built).

## Global Constraints

- Upright only (wide has no handle). Tap, Enter/Space and ArrowUp/ArrowDown keep their step rules; a screen reader's hidden "Agenda" button stays.
- No React render per pointer move: one frame per animation frame (requestAnimationFrame), visuals written straight to the region (CSS variables under `[data-live]`, the anchor month's transform); React renders only when the pane changes (week pane ↔ month pane) and on release.
- #54's rule stays true at rest: no stylesheet rule puts a transform, a filter or a clipping overflow on the squares' ancestors (live clipping uses `clip-path`, the anchor's shift is an inline style cleared on release).
- Under reduced motion the area still follows the finger (direct manipulation) but the release jumps (no transition).
- The gesture survives the Agenda step's region giving way to the Month's (window listeners, not the handle's capture); a click left by a gesture never steps again.

## Review Focus

1. A drag from the Agenda step down into the month and back up, one gesture: the region swaps under the finger, the pointer keeps driving, the release lands right.
2. Release at each interval with no movement after a pause (nearest) and with a flick (next step), including snapping back to the start step (no layout change, the inline overrides restored).
3. A pointercancel (a system gesture), a second finger, a lift of an item (never on the handle) and the keyboard during a drag.
4. A drag while a fold or the close/open is still running.
5. The Month's month in view after a drag up into the week and down again (the pane remounts on the selected day's month).

---

### Task 1: The controller (`app/[locale]/(app)/dashboard/live-split.ts`)

- `LiveGeometry = { week: number; split: number; grown: number }` (the pane's height over the handle at each step; the Agenda is 0).
- `liveTarget(h, velocity, geo): HomeView`: nearest step; with `|velocity| ≥ FLICK_PX_PER_MS` (0.5) the first step beyond `h` in its direction (the last one when none).
- `createLiveSplit(host)`: `host = { win: window-like; frame: (run) => cancel; enterWeek(): void; tap(from): void }`; returns `{ begin(e, from): boolean; register(target | null): void; clickSuppressed(): boolean; dispose(): void }`. `begin` takes the gesture when a target is registered or `from` is the Agenda; window `pointermove` / `pointerup` / `pointercancel` for that pointer; one `target.frame(h)` per frame; from the Agenda, the first move of `LIVE_START_PX` (4) down calls `enterWeek()` and the target registered after it gets the current `h` at once; a release under `HANDLE_TAP_PX` that never went live calls `tap(from)`; otherwise `target.settle(liveTarget(...), h, from)`; a cancel settles back on `from`. After any gesture, clicks are suppressed for 1 s.
- `LiveSplitContext` (React context) carries it; `SplitHandle` calls `begin` on pointerdown and, when taken, leaves the release to it (its click guard unchanged; a suppressed click does nothing).
- Tests (`scripts/smoke-live-split.ts`): `liveTarget` table; the controller with a fake window and target (frames coalesced, tap, flick, cancel, other pointer ignored, the Agenda's enter and late register, the click suppression, dispose).

### Task 2: MonthView as the target

- Registers `{ geometry, frame, settle }` while upright. `frame(h)`: the pane under `h` (`h < week`: the week pane; else the month pane, remounted on the selected day's month), `data-live` on the region with `--ch-live-pane` (h) and `--ch-live-scroller` (the split's scroller up to the split, `h − bar` beyond), the anchor month (the month in view holding the selected day) shifted by `−(1 − p) · row / weeks` between the week and the split; any running fold dropped.
- `settle(next, h, from)`: clears the live state, then starts the transition from `h`: the week pane closes into the Agenda or opens to the week (phase 1 at once), the month pane folds into the week or unfolds to the split (phase 1 at once), beyond the split the scroller's own transition; a layout change through `onSplit` with that fold (`settleFold` overrides `foldFor`), the same layout by `setFold`. Into the Agenda from a Month step, the view is the week first (the close then ends on the Agenda).
- CSS: `.ch-mv[data-live] > .ch-pane { block-size: var(--ch-live-pane) !important; clip-path: inset(0); transition: none }`, `.ch-mv[data-live] .ch-pane-scroller { block-size: var(--ch-live-scroller) !important; transition: none }`.
- CalendarHome: `createLiveSplit` with `enterWeek` (to the week with no open animation) and `tap` (`handleStep(from, 'tap')`), the provider around the home.
- Tests (smoke-calendar-home-render, window pointer events): live variables per interval, the anchor's shift, each release (nearest, flick, back to the start), the Agenda → week → month gesture, reduced motion, a cancel.

### Task 3: Spec, review, ship

- Spec §3 (gestures, motion); final review (workflow: correctness, browser/touch, regressions; verify); fix; delete this plan; CI mirror; push; deploy; notify.
