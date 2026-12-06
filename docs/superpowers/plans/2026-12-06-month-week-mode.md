# Month week mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A third height for the upright Month: dragging the split's handle up from the collapsed split folds the month to the selected day's week (one row), and the day's list takes the rest.

**Architecture:** The split's memory gains `'week'`. Heights stay in `month-layout.ts` (`splitHeights` takes the layout). A week's model is built by `month.ts` from the store like a month's (one row, all 7 days real). A new `WeekPane` draws the same bar and weekday row as `MonthPane` (extracted, shared) over one row of `MonthSquaresGrid`. `MonthView` mounts `MonthPane` or `WeekPane` by the layout and runs the fold between them. `CalendarHome` keeps the focus month on the selected day's month while the week shows and moves the selection a week on a step.

**Tech Stack:** Next.js 16 client components, React 19, next-intl, @dnd-kit/core (existing), the repo's tsx smokes with `scripts/lib/fake-dom.ts`.

**Spec:** `docs/superpowers/specs/2026-11-19-responsive-home-design.md` §3, amended 2026-12-06 by this plan's Task 6 (the owner's "go" to the short plan in chat: decisions 1–4 as recommended).

## Global Constraints

- Upright split only; the wide layout (`WIDE_QUERY`) ignores `'week'` as it ignores `'grown'`.
- Owner's decisions (2026-12-06): (1) a sideways swipe on the week row or the ‹ › chevrons move a week; (2) a week step moves the selected day 7 days and the list follows; (3) the handle moves one step per drag, grown ↔ split ↔ week; a tap toggles split ↔ grown as today, and from the week a tap goes to the split; (4) the week row is the collapsed split's row height (`splitHeights(..., 'split')`'s `rowPx`) and shows all 7 days, the neighbouring month's included.
- Claude's calls (told to the owner): the week is remembered (`famcal:monthLayout:v2:{userId}` = `'week'`); leaving the week opens the selected day's month; Today goes to today's week; the fold animates (200 ms, none under reduced motion); no month pills over the week row; ArrowUp / ArrowDown on the handle step smaller / bigger; drag to move drops on the week's squares and a chevron dwell steps a week.
- Copy: `calendarHome.month.previousWeek` / `nextWeek`: en "Previous week" / "Next week", he "השבוע הקודם" / "השבוע הבא", ru "Предыдущая неделя" / "Следующая неделя".
- Repo UI rules: logical properties, no hover, nothing under 11 px, 44 px taps (squares excepted, as today), lucide-style inline icons only, tokens only; no `'use client'` file imports `src/services/zmanim`.
- Never run `npm run build`; gate is `npx tsc --noEmit`, `npm run lint`, `bash scripts/ci-smokes.sh`, `npx next build` (the CI mirror on a fresh clone).

## Review Focus

1. A week that crosses two months (Sun 29 Nov – Sat 5 Dec): both months' days drawn with their items and holidays, never blank, never "free" while the other month loads.
2. A swipe that is really a drag to move (a lifted chip or row over the week row) or a tap on a square: never steps the week; a short sideways move over one square never also selects it.
3. Leaving the week after steps or taps into another month: the month opens on the selected day's month, not the month seen before the week.
4. RTL: in Hebrew a swipe to the right goes to the next week (the content moves with the finger); the chevrons flip as today.
5. The reach's ends (the weeks holding 1 Jan 1900 and 31 Dec 2100, in either calendar): the chevron is disabled and a swipe does nothing.

---

### Task 1: The pure parts (layout, memory, week model, focus)

**Files:**
- Modify: `src/lib/calendar-view/month-layout.ts` (`splitHeights`)
- Modify: `src/lib/calendar-view/home-storage.ts` (`MonthSplit`, `readMonthSplit`)
- Modify: `src/lib/calendar-view/grid.ts` (`weekOf`, `weekRowOf`)
- Modify: `src/lib/calendar-view/month.ts` (`buildWeek`, `loadingWeek`, `weekModels`, `canStepWeek`, `focusWeek`)
- Test: `scripts/smoke-month-layout.ts`, `scripts/smoke-calendar-month.ts`, `scripts/smoke-calendar-home-tabs.ts`

**Interfaces:**
- Produces:
  - `export type SplitLayout = 'split' | 'grown' | 'week'` and `splitHeights(h, chrome, cellWidth, layout: SplitLayout, endInset = 0): SplitHeights` (month-layout.ts). `'week'`: `rowPx` = the `'split'` result's `rowPx`, `scrollerPx = rowPx`, `listPx = max(0, h − chrome − rowPx − HANDLE_PX)`.
  - `MonthSplit = 'split' | 'grown' | 'week'` (home-storage.ts; `readMonthSplit` returns a stored `'week'`).
  - `weekOf(day: DayKey, weekStart: WeekStart): DayKey[]` (the 7 days from the week start holding `day`; `[]` for a malformed day) and `weekRowOf(month: MonthKey, day: DayKey, weekStart: WeekStart): { row: number; weeks: number } | null` (grid.ts).
  - `buildWeek(store, day: DayKey, mode: MonthMode): MonthModel | null`: `month = monthOf(day, mode)`, `weeks = [buildRow(store, weekOf(day, facts.weekStart), month, first, last, …)]` with `first`/`last` the week's ends, so all 7 cells are `inMonth`; `status` from the 7 cells as `buildMonth`; `notices: []`. `loadingWeek(day, weekStart, today, mode): MonthModel` (7 loading cells). `weekModels(store): (day: DayKey, mode: MonthMode) => MonthModel | null` memoized per store like `monthModels`.
  - `canStepWeek(day: DayKey, delta: -1 | 1, today: DayKey, mode: MonthMode): boolean` (the day 7 days on lies in a month inside the reach, `windowOf`) and `focusWeek(f: MonthFocus, delta: -1 | 1, today: DayKey): MonthFocus` (`focusJump(f, selected ± 7)` when `canStepWeek`, else `f`).

- [ ] **Step 1: Write the failing tests**
  - smoke-month-layout.ts: migrate the existing calls (`false` → `'split'`, `true` → `'grown'`); add `assertJson(splitHeights(560, 76, 54, 'week'), { rowPx: 44, scrollerPx: 44, listPx: 418 }, 'week')`, `splitHeights(380, 76, 54, 'week')` → `{ rowPx: 36, scrollerPx: 36, listPx: 246 }`, `splitHeights(900, 76, 110, 'week')` → `{ rowPx: 82, scrollerPx: 82, listPx: 720 }`, and NaN → zeros.
  - smoke-calendar-home-tabs.ts #6: `writeMonthSplit('4', 'week')` then `readMonthSplit('4') === 'week'`.
  - smoke-calendar-month.ts: `weekOf('2026-11-30', 0)` = `2026-11-29 … 2026-12-05`; `weekOf('2026-11-30', 1)` starts `2026-11-30`; `weekRowOf('2026-10', '2026-10-15', 0)` = `{ row: 2, weeks: 5 }`; `buildWeek` over the fixture store for a cross-month week: 7 cells, every `inMonth`, today flagged, items from both months as `buildMonth` draws them on those days, `notices` `[]`; a month not fetched → its cells `'loading'`; `weekModels(store)` returns the same model object twice and a new store a new one; `canStepWeek('2100-12-30', 1, TODAY, 'gregorian') === false`, `canStepWeek('1900-01-03', -1, …) === false`, a middle day `true`; `focusWeek({ month: '2026-11', selected: '2026-11-30' }, 1, TODAY)` → `{ month: '2026-12', selected: '2026-12-07' }`; at the reach's end the same object.
- [ ] **Step 2: Run them (fake env, `bash <scratchpad>/repro/run-env.sh scripts/smoke-…`); expected: FAIL (missing exports, `'week'` read as `'split'`).**
- [ ] **Step 3: Implement the signatures above.**
- [ ] **Step 4: Run the three smokes plus `npx tsc --noEmit`; expected: PASS (MonthView's one `splitHeights` call updated to pass `grown ? 'grown' : 'split'` for now).**
- [ ] **Step 5: Commit** `feat(month): the split's week layout, a week's model and a week step (pure parts)`.

### Task 2: The handle's three steps

**Files:**
- Modify: `app/[locale]/(app)/dashboard/SplitHandle.tsx`
- Test: `scripts/smoke-month-pane.ts` (#40, #42; new #42b)

**Interfaces:**
- Consumes: `MonthSplit` (Task 1).
- Produces: `SplitHandleProps = { split: MonthSplit; onToggle: (next: MonthSplit) => void }`. Exported pure `handleStep(split: MonthSplit, gesture: 'tap' | 'up' | 'down'): MonthSplit | null` (null: nothing to do): tap grown→split, split→grown, week→split; up grown→split, split→week, week→null; down week→split, split→grown, grown→null.

- [ ] **Step 1: Write the failing tests:** `handleStep`'s nine cases; #42's runs keep their outcomes with `split` props; new runs: from `'split'` 30 px up → `["week"]`; from `'week'` 30 px down → `["split"]`, a 5 px tap → `["split"]`, 30 px up → `[]`; from `'grown'` 30 px down → `[]`; keydown ArrowUp on `'split'` → `["week"]` (default prevented), ArrowDown on `'week'` → `["split"]`, ArrowDown on `'grown'` → `[]`; #40: `aria-expanded="true"` only for `'grown'`, the label "Show the month bigger" for `'split'` and `'week'`.
- [ ] **Step 2: Run; expected FAIL.**
- [ ] **Step 3: Implement** (pointer and click paths call `handleStep`; `onKeyDown` handles ArrowUp/ArrowDown with `preventDefault`).
- [ ] **Step 4: Run smoke-month-pane.ts; expected PASS.**
- [ ] **Step 5: Commit** `feat(month): the split's handle steps grown, split and week`.

### Task 3: The week pane

**Files:**
- Create: `app/[locale]/(app)/dashboard/WeekPane.tsx`
- Modify: `app/[locale]/(app)/dashboard/MonthPane.tsx` (extract `PaneBar` and `WeekdayRow`, exported, same markup; MonthPane uses them)
- Modify: `app/[locale]/(app)/dashboard/MonthSquares.tsx` (`MonthSquaresGrid` prop `holidayMonths?: readonly MonthKey[]`, default `[month]`)
- Modify: `app/[locale]/(app)/dashboard/DragSurface.tsx` (`useLiftGuard(): () => boolean`: true while an item is lifted or within the post-drop click guard)
- Modify: `messages/{en,he,ru}.json` (`calendarHome.month.previousWeek`, `nextWeek`)
- Test: `scripts/smoke-month-pane.ts` (new section "The week pane", #60–#66)

**Interfaces:**
- Consumes: `weekOf`, `canStepWeek`, `loadingWeek`, `splitHeights` (Task 1); `MonthPaneHandle` (`step`).
- Produces: `WeekPane(props: WeekPaneProps)` with `ref?: Ref<MonthPaneHandle>` (`step(delta)` calls `onStepWeek(delta)` when `canStepWeek`), props: `today, weekStart, hebrewDates, monthMode, onMonthMode?, getWeek: (day: DayKey) => MonthModel | null, selected: DayKey, rowPx: number, onSelectDay, onStepWeek: (delta: -1 | 1) => void, onToday, onJump?, onMonthInView, onNearMonths`. Root `<section className="ch-pane is-week">`, the strip `<div className="ch-week" style={{ blockSize: rowPx }}>` holding `MonthSquaresGrid` with the week model (its `notices` empty), `holidayMonths` = the week's months, size `squareSize(rowPx, cell)`.
  - The bar: title `monthTitle(monthOf(selected, monthMode), …)`; chevrons labelled `previousWeek` / `nextWeek`, disabled by `canStepWeek`, still `useNavDrop` targets; Today shown while `selected !== today`; the mode switch as MonthPane's.
  - Reports `onMonthInView(monthOf(selected, mode))` and `onNearMonths(that month and its two neighbours)` on mount and when that month changes (`retryFailedHolidays()` on a change after the first, as MonthPane).
  - The swipe: pointer events on `.ch-week` (`touch-action: pan-y`), touch and pen only (a mouse uses the chevrons): on pointerup a move with `|dx| ≥ 40` and `|dx| > 1.5 × |dy|` steps a week, the next week for a move towards the start edge (left in LTR, right in RTL); ignored when `useLiftGuard()` says a lift is or was on; a recognised swipe swallows the click that follows within 1000 ms (capture phase) so no square is selected; pointercancel forgets the gesture. The new strip slides in from the side it came from (150 ms, none under reduced motion).

- [ ] **Step 1: Write the failing tests** (#60 markup en/he/ru: one row, 7 buttons for 2026-11-29 … 2026-12-05 with the selected day `aria-pressed`, no pill overlay even when a day failed, the title "November 2026" with its Hebrew months, the week labels; #61 chevron and `step` → `onStepWeek(±1)`, disabled at 2100-12-31's week; #62 Today shown only off today, calls `onToday`; #63 swipes in fake DOM: LTR left 60 px → `[1]`, right → `[-1]`, he right → `[1]`, 30 px → `[]`, mostly vertical → `[]`, mouse → `[]`, lift guard on → `[]`, the click after a swipe selects nothing, a plain tap selects; #64 reports: inView November and near Oct–Dec on mount, December after `selected` moves to 2026-12-07; #65 CSS lint clean, `touch-action: pan-y` on `.ch-week` only, the slide disabled under reduced motion; #66 `holidayMonths`: the strip asks both months' holidays (a Hanukkah day in the next month shows in a medium square).
- [ ] **Step 2: Run; expected FAIL (no WeekPane).**
- [ ] **Step 3: Implement** (extract the bar first and re-run the whole smoke to prove MonthPane's markup is unchanged, then WeekPane).
- [ ] **Step 4: Run smoke-month-pane.ts and smoke-i18n-style checks (`bash scripts/ci-smokes.sh` subset for messages); expected PASS.**
- [ ] **Step 5: Commit** `feat(month): the week pane: the selected day's week in one row, a week a swipe or a chevron`.

### Task 4: Wiring (MonthView and CalendarHome)

**Files:**
- Modify: `app/[locale]/(app)/dashboard/MonthView.tsx`
- Modify: `app/[locale]/(app)/dashboard/CalendarHome.tsx`
- Test: `scripts/smoke-month-pane.ts` (MonthView section, #67–#69), `scripts/smoke-calendar-home-render.ts` or `-tabs.ts` for the container's rules (#70)

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces: `MonthViewProps` gains `getWeek` and `onStepWeek`; region class `ch-mv is-split is-week` while the week shows. CalendarHome: `getWeek = (day) => weekModels(store)(day, monthMode)`; `stepWeek(delta)` = `changeFocus(focusWeek(focus, delta, today))` (no seek bump); `changeSplit(next)`: entering or leaving `'week'` also sets `focus` to `focusJump(focus, focus.selected)` (the focus month is the selected day's month while the week shows, and the month opens there after); `selectListDay` uses `focusJump` while `split === 'week'`.

- [ ] **Step 1: Write the failing tests:** #67 MonthView upright with `split="week"`: WeekPane mounted (`.ch-pane.is-week`), the strip `rowPx` from `splitHeights(…, 'week')`, the handle with `split="week"`, the list below; wide with `'week'` draws the month pane; #68 the DragLayer's `onNav` steps a week through the pane ref; #69 a square tap in the week selects without changing the layout; #70 the container: from the split at October with 2026-11-30 selected, entering the week then leaving it opens November's month (seek month), a step from 2026-11-30 selects 2026-12-07 and the near months follow.
- [ ] **Step 2: Run; expected FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the smokes and `npx tsc --noEmit`; expected PASS.**
- [ ] **Step 5: Commit** `feat(month): the week on the upright Month: the handle's third step, a week a step, the month back on the selected day`.

### Task 5: The fold

**Files:**
- Modify: `app/[locale]/(app)/dashboard/MonthView.tsx`, `app/[locale]/(app)/dashboard/MonthPane.tsx` (prop `fold?: { row: number; weeks: number; clipPx: number; shift: boolean } | null`)
- Test: `scripts/smoke-month-pane.ts` (#71–#72)

**Interfaces:**
- Consumes: `weekRowOf` (Task 1), MonthPane's month in view (a new `MonthPaneHandle.inView(): MonthKey`).
- Produces: MonthPane with `fold`: the section's block-size is `monthBarPx + clipPx` with `overflow: hidden`, and the month in view's box is `transform: translateY(-row × 100% / weeks)` while `shift`; both transition over 200 ms (`.ch-pane.is-folding`), none under reduced motion.
  - split → week (motion allowed, the selected day in the month in view): frame 0 `{ clipPx: scrollerPx, shift: false }`, next frame `{ clipPx: weekRowPx, shift: true }`, after `SETTLE_MS` the WeekPane mounts. Otherwise the WeekPane mounts at once.
  - week → split: the MonthPane mounts with `{ clipPx: weekRowPx, shift: true }`, next frame `{ clipPx: scrollerPx, shift: false }`, after `SETTLE_MS` no fold.
  - A layout change during a fold cancels it (timer and frame) and goes straight to the new layout.

- [ ] **Step 1: Write the failing tests:** #71 in fake DOM with motion: after the handle's up step the pane is `is-folding` with the clip at the split height, after a frame at the week row's with the October row 2 shifted, after 220 ms `.ch-pane.is-week`; reduced motion → `.is-week` at once; the selected day in another month → at once; #72 week → split: the month mounts shifted and clipped, after a frame unclipped toward the split height, after 220 ms no fold class; a step back during the fold lands on the split with no timer left.
- [ ] **Step 2: Run; expected FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run smoke-month-pane.ts; expected PASS.**
- [ ] **Step 5: Commit** `feat(month): the month folds to the selected week and unfolds from it`.

### Task 6: Spec, docs, gate, ship

- [ ] Amend the responsive home spec §3 (split heights, gestures, memory) with the week (owner 2026-12-06, decisions 1–4; Claude's calls), and its Status line.
- [ ] Headless Chrome screenshots of the week at 360 and 390 px in he/en/ru (scratchpad harness, temp script deleted after).
- [ ] Final whole-branch review (Opus, fresh reviewer); fix every valid finding RED→GREEN.
- [ ] Delete this plan file; CI mirror on a fresh clone; push to main; `wait-deploy.sh`; push notification.
