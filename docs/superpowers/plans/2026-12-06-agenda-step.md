# Agenda as the handle's fourth step — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** On an upright phone the Agenda / Month buttons go; the split's handle steps grown ↔ split ↔ week ↔ Agenda, the Agenda being the region under the handle with the calendar gone.

**Spec:** `docs/superpowers/specs/2026-11-19-responsive-home-design.md` §1 and §3, amended by Task 4 (owner 2026-12-06: "i think we can get rid of month/agenda buttons. next swipe up shows agenda", then "1a, 2b. go").

## Global Constraints

- Owner's decisions: (1A) wide screens (`WIDE_QUERY`) keep the Agenda | Month buttons, as today; (2B) every open starts on the Agenda, as today (the view is remembered for the session only, like the tab was).
- Claude's calls (told to the owner): short upright phones keep the full header on the Agenda step (the one-line header stays the Month's); the home's error cards (`card`, `blocked`) show the plain Agenda as today; Telegram's pull-down-to-close is off whenever the upright region shows (the Agenda step scrolls inside it).
- The Agenda step is not lazy: the region and the handle load with CalendarHome (the Agenda is the first screen); the Month stays its own chunk.
- Repo UI rules (logical properties, no hover, 44 px taps, nothing under 11 px, tokens); no `npm run build`.

## Review Focus

1. The first screen: a phone opens on the Agenda step with no Month chunk needed, the header full, the handle under it, the Agenda scrolling inside the region (not the page), "Show next week" and the banners there.
2. Wide ↔ upright with the Agenda or a Month step showing: the buttons appear and go, and the same view stays (the Agenda tab ↔ the Agenda step).
3. The loader: Agenda windows while the Agenda step shows (including a return to the foreground and Refresh), Month windows while a Month step shows.
4. Sheets, the item sheet and the BackButton work the same on the Agenda step.
5. Leaving the Agenda for the week and back keeps the selected day and the focus rules of the week.

---

### Task 1: The view and its memory; the handle's fourth step

- `home-storage.ts`: `HomeView = 'agenda' | 'week' | 'split' | 'grown'`; `homeViewKey(userId: number)` = `famcal:homeView:v1:<id>` in sessionStorage; `readHomeView(userId): HomeView` (default `'agenda'`, never throws), `writeHomeView(userId, view)`. Remove `homeTabKey`/`readHomeTab`/`writeHomeTab` and `monthSplitKey`/`readMonthSplit`/`writeMonthSplit` with the v1 mapping (legacy; the device memory of the split goes with decision 2B). `MonthSplit` stays the three Month steps; `HomeTab` stays (the wide buttons, the loader's panel).
- `SplitHandle`: `split: HomeView`; `handleStep` adds `'agenda'`: tap agenda→week; up week→agenda, agenda→null; down agenda→week.
- Tests: smoke-calendar-home-tabs #6/#6b/#7/#7b rewritten for the view memory; smoke-month-pane #42b's table with the agenda cases. RED first.

### Task 2: The Agenda region

- `app/[locale]/(app)/dashboard/AgendaRegion.tsx`: `AgendaRegion({ onStep, top, children })`: `<div class="ch-mv is-agenda">` (the region's shared rule) with `SplitHandle split="agenda"` and `<div class="ch-agenda-scroller">{top}{children}</div>` (flex 1, `overflow-y: auto`, `overscroll-behavior: contain`, its end padded by the bottom safe area).
- The region's base rule (`.ch-mv`: block-size from `--ch-top-h` and the safe areas, column, clip) moves to one shared constant used by `MONTH_VIEW_CSS` and the Agenda region.
- Tests (smoke-month-pane): markup, the handle's label, CSS lint, the scroller rule, a step down calls `onStep('week')`.

### Task 3: CalendarHome

- `view` state from `readHomeView` (session), `wide = useMediaQuery(WIDE_QUERY)`; the buttons show only when `wide` (and no card/block); `activeTab = view === 'agenda' ? 'agenda' : 'month'` (the card/block → 'agenda').
- `changeView(next)`: written to the session; crossing Agenda ↔ Month closes the sheets and the item sheet and the jump (as a tab switch did), leaving a Month step keeps the month in view (`focusMonth`), entering one drops the pane's reports; the week's focus rule (`focusJump` into and out of the week) as before. The wide buttons: Agenda → `'agenda'`, Month → `'split'` from the Agenda.
- Upright: `'agenda'` → AgendaRegion (banners first in its scroller), a Month step → MonthView with `split={view}`; `onSplit` → `changeView`. Telegram swipes off whenever the upright region shows. `HomeTop month` only for a Month step.
- Tests (smoke-calendar-home-render): every check that used the tabs on an upright phone moves to the handle (helpers `openMonth`: agenda → week → split; `toAgenda`), the session presets to `homeViewKey`; new checks for the first screen, the Agenda step's scroller and loader, wide ↔ upright, #43's chunk rule (the handle and the region in CalendarHome's chunk). RED first where new.

### Task 4: Spec, review, ship

- Spec §1/§3 amended; README/CLAUDE.md untouched unless they name the tabs; final review (Opus); fix; delete this plan; CI mirror; push; deploy check; notify.
