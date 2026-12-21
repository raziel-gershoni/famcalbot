# Fullscreen and no swipe-down: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** every Mini App page starts the same way: ready, expand, Telegram's swipe-down off, and on a phone one fullscreen request per launch; nothing sits under Telegram's floating buttons.

**Architecture:** one start function, `startTelegramView()` in `src/lib/telegram-ui.ts`, replaces the three hand-written starts (PageGate's `startMiniApp`, RefreshTokenClient, InviteClient). The per-screen swipe hook and its callers go away. The sheets' layer keeps its panels inside Telegram's safe areas; the screens and the full sheets already do.

**Tech Stack:** Next.js 16 client components, Telegram WebApp SDK (Bot API 7.7 swipes, 8.0 fullscreen), tsx smokes with the fake DOM (`scripts/lib/fake-dom.ts`).

**Spec:** `docs/superpowers/specs/2026-12-21-fullscreen-no-swipe-design.md`

## Global Constraints

- Phones only: `tg.platform` is `ios`, `android` or `android_x`. Desktop, macOS and web never get a request.
- Fullscreen is asked at most once per launch (sessionStorage key `tg-fullscreen-asked`), only when `tg.isFullscreen` is false, only on a client at Bot API 8.0+. A person who leaves fullscreen is never put back.
- Swipes: `disableVerticalSwipes()` at every start on a 7.7+ client. No file but `src/lib/telegram-ui.ts` calls `enableVerticalSwipes`, `disableVerticalSwipes`, `requestFullscreen` or `exitFullscreen`.
- A refusal (`fullscreenFailed`) is logged once as `[telegram-ui] fullscreen refused: <error code>` and never retried. A throw is logged through `tgCall`, never raised.
- share-story keeps its own `ready()` only (it never takes the full height, by design).
- CSS: logical properties, no hover, px sizes 11+, colours from tokens (smoke-app-ui's lint).

## Review Focus

1. A person exits fullscreen, then opens Settings from the home: the new page must not ask again (test in Task 1).
2. A reload inside the same launch (HomeErrorBoundary's chunk-load reload): no second request, swipes still off (test in Task 1).
3. Telegram opened already fullscreen (a fullscreen launch mode): no request (test in Task 1).
4. sessionStorage that throws (private mode, a locked-down WebView): still one request per page load, the failure logged, nothing raised (test in Task 1).
5. Landscape on a notched iPhone and a tall sheet: a sheet's panel stays below Telegram's buttons and clear of the side insets (CSS test in Task 3).

---

### Task 1: One start, `startTelegramView()`

**Files:**
- Modify: `src/lib/telegram-ui.ts` (new `FULLSCREEN = '8.0'`, `EVENT_VERSION` gets `fullscreenChanged`/`fullscreenFailed` at 8.0, new export `startTelegramView`)
- Modify: `src/types/telegram-webapp.d.ts` (`isFullscreen: boolean`, `requestFullscreen(): void`, `exitFullscreen(): void`, events `fullscreenChanged`, `fullscreenFailed`)
- Modify: `app/[locale]/(app)/PageGate.tsx:55-68` (`startMiniApp` becomes `startTelegramView()`; its comment says so), `app/(connect)/refresh-token/RefreshTokenClient.tsx:341-345`, `app/[locale]/(app)/invite/[token]/InviteClient.tsx:87-90` (both call `startTelegramView()` in place of their own ready/expand)
- Test: `scripts/smoke-telegram-ui.ts` (new #19-#24), `scripts/smoke-miniapp-gate.ts` #2/#2b/#4, `scripts/smoke-app-ui.ts` #9/#9b, `scripts/smoke-feedback-render.ts` F5

**Interfaces:**
- Produces: `export function startTelegramView(): void`. Order of calls: `ready()`, `expand()`, `disableVerticalSwipes()` (7.7+), then on a phone at 8.0+ with `isFullscreen` false and no `tg-fullscreen-asked` in sessionStorage: subscribe `fullscreenFailed` (logs once, then unsubscribes both), subscribe `fullscreenChanged` (unsubscribes both), set the key, `requestFullscreen()`. If sessionStorage throws: a module flag on `globalThis` stands in for the key, and the throw is logged `[telegram-ui] fullscreen flag unavailable:`.

- [ ] **Step 1: Write the failing tests** in `scripts/smoke-telegram-ui.ts` (fake WebApp gains `platform`, `isFullscreen`, `requestFullscreen`, and a sessionStorage that keeps values):
  - `#19` on `ios` 8.0: calls are exactly `['ready()', 'expand()', 'disableVerticalSwipes()', 'onEvent(fullscreenFailed)', 'onEvent(fullscreenChanged)', 'requestFullscreen()']`; same on `android` and `android_x`.
  - `#20` on `tdesktop`, `macos`, `weba`, `webk`, `unknown`: `['ready()', 'expand()', 'disableVerticalSwipes()']`, no fullscreen call; 7.6 `ios`: `['ready()', 'expand()']`; 7.10 `ios`: no `requestFullscreen()`.
  - `#21` once per launch: a second `startTelegramView()` (another page, or a reload keeping sessionStorage) makes no second `requestFullscreen()`; after a `fullscreenChanged` to false (the person left) a third start asks nothing.
  - `#22` already fullscreen (`isFullscreen: true`): no request.
  - `#23` `fullscreenFailed` with `{ error: 'UNSUPPORTED' }`: one `console.warn` holding `[telegram-ui] fullscreen refused:` and `UNSUPPORTED`; both handlers unsubscribed (`offEvent` twice); no retry.
  - `#24` sessionStorage `getItem`/`setItem` throw: one request on the first start, none on the second, the warning logged, nothing raised; `requestFullscreen` that throws is logged, nothing raised.
  - Update smoke-miniapp-gate #2/#2b/#4, smoke-app-ui #9/#9b and smoke-feedback-render F5 to the new sequence (`ready()`, `expand()`, `disableVerticalSwipes()`; fakes without a phone platform ask no fullscreen).

- [ ] **Step 2: Run them to see them fail**
  Run: `bash $SP/smoke1v.sh scripts/smoke-telegram-ui.ts scripts/smoke-miniapp-gate.ts scripts/smoke-app-ui.ts scripts/smoke-feedback-render.ts`
  Expected: FAIL on #19-#24 (`startTelegramView` is not exported) and on the updated start sequences (`enableVerticalSwipes()` seen).

- [ ] **Step 3: Implement `startTelegramView()`** and wire PageGate, RefreshTokenClient and InviteClient to it.

- [ ] **Step 4: Run them to see them pass** (same command). Expected: every file's last line passes.

- [ ] **Step 5: Commit** `feat(miniapp): one start for every page: swipe-down off, fullscreen once per launch on phones`

### Task 2: No per-screen swipe lock

**Files:**
- Modify: `src/lib/telegram-ui.ts` (delete `setVerticalSwipes`' enable branch use, `useTelegramVerticalSwipes`, `enableTelegramVerticalSwipes`; `releaseTelegramControls` becomes the BackButton release only, its comment says why), the file header comment
- Modify callers: `dashboard/CalendarHome.tsx:1589`, `dashboard/HomeErrorBoundary.tsx:34,56`, `settings/SettingsClient.tsx:215`, `select-calendars/SelectCalendarsClient.tsx:275`, `select-calendars/GoogleReconnectNotice.tsx:39`, `calendars/CalendarsClient.tsx:172`, `pair/PairClient.tsx:61`, `admin-panel/sheets.tsx:34` (remove the hook and any state that existed only to feed it)
- Test: `scripts/smoke-telegram-ui.ts` (#15-#18 replaced by #25), `scripts/smoke-calendar-home-render.ts` (#45, #46, #57, #d2, #d6, #d7, P1, S1 and the checks at ~4013 and ~9944), `scripts/smoke-calendar-home-tabs.ts` #10, `scripts/smoke-calendars-screen.ts` S15, `scripts/smoke-pair-render.ts` P3, `scripts/smoke-date-picker-render.ts` (Settings source check), `scripts/smoke-settings-render.ts`, `scripts/smoke-select-calendars-screen.ts`

**Interfaces:**
- Consumes: Task 1's `startTelegramView()` (the only swipe call left).
- Produces: `releaseTelegramControls(): void` keeps its name and now only releases the BackButton.

- [ ] **Step 1: Write the failing tests**
  - `#25` in smoke-telegram-ui: a scan of `app/`, `components/`, `src/` (comments stripped) finds `enableVerticalSwipes`, `disableVerticalSwipes`, `requestFullscreen`, `exitFullscreen` and `useTelegramVerticalSwipes` nowhere but `src/lib/telegram-ui.ts` (and its type file), and `enableVerticalSwipes(` nowhere at all.
  - The screen smokes: each place that expected a swipe call now asserts the screen makes none through its whole check (home #46 walks the same states: Agenda, Month, the wide Agenda, a sheet, a drag, a tab switch; every step `[]`). HomeErrorBoundary #10: before the reload `['BackButton.offClick(fn1)', 'BackButton.hide()']`, the card makes no swipe call.

- [ ] **Step 2: Run them to see them fail**
  Run: `bash $SP/smoke1v.sh scripts/smoke-telegram-ui.ts scripts/smoke-calendar-home-render.ts scripts/smoke-calendar-home-tabs.ts scripts/smoke-calendars-screen.ts scripts/smoke-pair-render.ts scripts/smoke-date-picker-render.ts scripts/smoke-settings-render.ts scripts/smoke-select-calendars-screen.ts`
  Expected: FAIL where screens still call the swipes.

- [ ] **Step 3: Remove the hook, its callers and the enable path.**

- [ ] **Step 4: Run them to see them pass** (same command), then `npx tsc --noEmit` and `npx eslint` on the changed files. Expected: all pass, no unused imports.

- [ ] **Step 5: Commit** `refactor(miniapp): swipe-down stays off on every screen; the per-screen lock goes`

### Task 3: Sheets clear of Telegram's buttons, docs

**Files:**
- Modify: `components/app-ui/theme.ts` `.ch-sheet-layer` (padding on the block start by `--tg-safe-area-inset-top` + `--tg-content-safe-area-inset-top`, and on both inline sides by the side insets, each `0px` when unset) and `.ch-sheet` (`max-block-size: min(88vh, 100%)`); a full sheet keeps none of the layer's top padding (its `.ch-editor-head` already pads by both tops), so the top padding is on the layer of a non-full sheet only: `.ch-sheet-layer:not(:has(> .ch-sheet-full))`. The wide card layers (`@media (min-width: 600px)`: `.ch-sheet-card:not(.is-full)`, and `.ch-sheet-card.is-full` at 521 px+ high) add the same insets to their 16 px padding (a phone on its side is over 600 px wide, so its card would otherwise centre under Telegram's buttons), and their panels' `85vh` become `min(85vh, 100%)`
- Modify: `CLAUDE.md` (one new rule; the Telegram-theme bullet's last sentence corrected), `src/lib/telegram-sdk.ts:8-9` (the same correction)
- Test: `scripts/smoke-app-ui.ts` (new #9c)

- [ ] **Step 1: Write the failing test** `#9c` in smoke-app-ui: APP_THEME_CSS's `.ch-sheet-layer:not(:has(> .ch-sheet-full))` rule pads the block start by both top insets, and `.ch-sheet-layer` pads both inline sides by the left and right insets (safe and content); `.ch-sheet` has `max-block-size: min(88vh, 100%)`; `.ch-sheet-full` keeps `max-block-size: none`; both wide card rules pad by `16px` plus the insets and cap their panels at `min(85vh, 100%)`; the CSS lint (#2) still passes.
- [ ] **Step 2: Run it to see it fail**
  Run: `bash $SP/smoke1v.sh scripts/smoke-app-ui.ts`. Expected: FAIL on #9c.
- [ ] **Step 3: Implement the CSS; write the CLAUDE.md rule and the corrections.**
- [ ] **Step 4: Run it to see it pass**, then the whole gate: `bash $SP/ci-mirror.sh <outdir>` on the commit, reading `ci.log`. Expected: every step exit 0, every smoke file passing.
- [ ] **Step 5: Commit** `fix(miniapp): sheets stay clear of Telegram's floating buttons and the notch`
