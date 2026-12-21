# Fullscreen Mini App, no swipe-down-to-close (design)

Owner, 2026-12-21: Telegram's swipe-down-to-close makes landscape unusable, and in portrait it reads as off already: turn it off everywhere. The Mini App should open fullscreen, like BotFather's, everywhere it opens. Part 1 of two; part 2 is the visual revamp (sunrise light theme, sunset dark theme), its own spec.

## Goals
- Every Mini App screen runs in Telegram's fullscreen mode on phones, however it was opened (menu button, chat-list Open, a message button, a link).
- Telegram's swipe-down-to-close and minimise is off on every screen, in portrait and landscape, from the first frame.
- Nothing of the page hides under Telegram's floating buttons or the notch.

## Non-goals
- Colours: Telegram's frame keeps today's colours until part 2 sets the new palette.
- Desktop, macOS and web Telegram: they keep their window (no fullscreen request there).
- Locking the orientation.

## Approaches
1. **The app asks for fullscreen as it starts (chosen).** Covers every way of opening; the cost is a short jump from Telegram's sheet to fullscreen on launches Telegram doesn't open fullscreen itself.
2. BotFather's main-app launch mode only. Covers the chat-list Open and main-app links, not the menu button or message buttons: fails "everywhere".
3. Both: 1 for everything, plus the main app's own fullscreen launch where Telegram offers it, so the chat-list Open has no jump. Kept as an optional owner step on top of 1.

## Design
1. **Fullscreen:** `requestFullscreen()` (Bot API 8.0) once per launch, at the Mini App's start (`startMiniApp`, and the Google reconnect page's own start), on Telegram for iPhone/iPad and Android only (`platform` `ios`, `android`, `android_x`), and only when not already fullscreen. Once per launch: if the person leaves fullscreen, the next screen does not force it back. `expand()` stays for clients without fullscreen. The story-share page is unchanged (it never takes the full height by design and closes itself). A refused request (`fullscreenFailed`) is logged and reported to Sentry (tag `telegram-fullscreen`, with its code, the platform and the version; not `ALREADY_FULLSCREEN`), not retried.
2. **Telegram's floating buttons:** in fullscreen Telegram draws Back/Close, minimise, ⋯ and the bot name over the top of the page and reports that space (`--tg-content-safe-area-inset-top`) and the status bar (`--tg-safe-area-inset-top`). Every screen's top (screen headers, the home's header, the editor and full-height sheets, sticky day headers) starts below both; in landscape the sides keep clear of the notch (`--tg-safe-area-inset-left/right`), by the larger of the two on both sides, so Hebrew and English match. Telegram's BackButton shows as Back in those floating buttons, so the screens' Back wiring is unchanged.
3. **Swipes:** one `disableVerticalSwipes()` (Bot API 7.7) when the Mini App starts, on every screen. The screen-by-screen on/off (`useTelegramVerticalSwipes` and its callers, the swipe part of `releaseTelegramControls`, `enableTelegramVerticalSwipes`) goes away. Closing and minimising stay on Telegram's own buttons.
4. **Chat-list Open:** if BotFather offers a fullscreen launch mode for the main app, the owner sets it (steps given after the build), so that launch opens fullscreen with no jump.
5. **Docs and tests:** CLAUDE.md gets one rule (fullscreen once per launch on phones, swipes off everywhere, content below Telegram's controls) and its 2026-12-21 line that blamed purple opens on a missing SDK is corrected (Telegram sends different colours per launch place; part 2 removes the dependence). Smoke tests pin the start sequence, the platform gate, the once-per-launch rule and that no screen turns swipes back on.

## Left to the builder
- Whether the invite page, when opened inside Telegram, starts like the other screens.
- Which components need the safe-area tops added (most already add both).
