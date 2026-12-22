# The sky revamp Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the Mini App's own palette and typeface, rounder shapes, and a sky band on every screen that follows the person's own day, with the logo's sun on the home.

**Architecture:**
- One pure, client-safe sky model (`src/lib/sky/sky.ts`) turns now and the day's five instants into the band's colours, its ink and the sun's place.
- One device store (`src/lib/sky/sky-times.ts`) gets those instants once a day from the zmanim route the sun sheet already uses.
- `AppScreen` computes the sky once a minute and hands it to the band, the sun and Telegram's colour calls.
- The tokens become the app's own values, and `--tg-theme-*` is no longer read.

**Tech Stack:** Next.js 16, React 19, CSS-in-TS strings (`components/app-ui/*`), `@fontsource/rubik` (OFL), `opentype.js` (devDependency, for the title-fit smoke), smokes in `scripts/` run with fake env.

**Spec:** `docs/superpowers/specs/2026-12-21-sky-revamp-design.md` (owner-approved 2026-12-21; D1: the website and the link preview take the new palette and Rubik, no sky).

## Global Constraints

- **No colour from Telegram's theme.** Light or dark comes from `colorSchemeNow` (Telegram's `colorScheme`, else `--tg-color-scheme`, else `prefers-color-scheme`).
- **Zmanim are never counted in a client file.** The sky's instants come only from `GET /api/zmanim` rows `ALOT`, `NETZ`, `CHATZOT`, `SHKIA`, `TZEIT`.
- **Wall time to instant only through `wallTimeToInstant`** (`src/utils/wall-time.ts`). Never `setHours`/`setDate`.
- **Contrast:** text 4.5:1 and marks 3:1 on every ground, in light and dark. Text on the sky reaches 4.5:1 at every minute over the plain band; the sun never reaches the text by night (spec §7: fitted to the room under it, no sun below half size; the nightfall glide is the one exception).
- **The header never gets taller,** but for the home's room for the whole sun under its last line (`SUN_ROOM`, 36 px, in every layout with a sun; owner 2026-12-22, spec §11 D2). The narrow thresholds (348/364 px), the title's 22 px and the header's own lines stay.
- **Telegram calls** live only in `src/lib/telegram-ui.ts`. Hex colours need Bot API 6.9, and `setBottomBarColor` needs 7.10. Below those, no call.
- **No timers while hidden.** The sky updates at most once a minute, and nothing loops.
- **`localStorage` holds no place name and no coordinates:** user id, day, zone and five instants only. No console line holds a time with a place.
- Lucide icons only. No `:hover`. Nothing under 11 px (`lintCss`). Strings come from `messages/`, and this work adds none.
- Every surface stays usable in a browser (an account with no chat).

## Review Focus

1. **A page left open past midnight or for days:** the sky moves on by shifting the instants by whole days, with no new request (Task 1 test `shift`).
2. **No place, or a polar day (sunrise or sunset null):** the fallback day (05:00/06:00/12:00/18:00/18:40 in the stored zone), never a crash or a blank band (Tasks 1 and 2).
3. **Two accounts on one browser:** a stored entry for another user id is asked again for this one (Task 2 test `other-user`).
4. **A Telegram client older than 6.9 or 7.10:** no colour call, no throw. The page still paints its own colours (Task 4).
5. **Hebrew against English and Russian:** the sun rises on the start side, which is right in Hebrew and left otherwise (Task 6 test `start-side`).

---

### Task 1: The sky model

**Files:**
- Create: `src/lib/sky/sky.ts`
- Test: `scripts/smoke-sky.ts`

**Interfaces:**
- Produces:
  - `type SkyTimes = { dawn: number | null; sunrise: number | null; midday: number | null; sunset: number | null; nightfall: number | null }` (epoch ms).
  - `type SkyInk = 'day' | 'night'`.
  - `type SunPlace = { phase: 'arc' | 'setting' | 'resting'; x: number; y: number }`: `x` runs 0 (start side) to 1 (end side), `y` is the height above the horizon as a share of the arc's height (negative under it).
  - `type SkyState = { stops: [string, string, string]; top: string; ink: SkyInk; sun: SunPlace }`.
  - `skyAt(now: number, times: SkyTimes | null, zone: string | null): SkyState`.
  - `SKY_INK: Record<SkyInk, { text: string; text2: string; round: string; plusBg: string; plusFg: string; pill: string }>`.
  - `SUN_LOOK: Record<SkyInk, { glow: string; glowAlpha: number; rayAlpha: number; sink: number }>`: the night sun is as bright as the logo's; `sink` is how far the setting sun's centre sinks by nightfall, as a share of its own drawn reach.
  - Revised 2026-12-22 (the night-sun fix, spec §7 and §12): the night sun was first dimmed and set low (`discBelow`, a share of the arc) and composited under the text in `contrast`. It is now the logo's bright sun, scaled to the room under the header's text in `SunLayer` (`fitNightSun`, pinned by `smoke-sun-layer` night-fit and night-measure), so `contrast` measures the plain band. The lines below are updated to match.

- [ ] **Step 1: Write `scripts/smoke-sky.ts`**
  - `keyframes`: Tel Aviv 2026-12-21 times (ALOT 05:19, NETZ 06:37, CHATZOT 11:38, SHKIA 16:40, TZEIT 17:20 Asia/Jerusalem, made with `wallTimeToInstant`).
    - 03:00 gives the night stops `#141030 #231C48 #3B2C70`.
    - 12:00 gives stops within 2 per channel of the midday `#FFE4A3 #FFD2B8 #F5BACF`.
  - `steps`: one ms before sunrise the ink is `night`, at sunrise it is `day`. One ms before sunset `day`, at sunset `night`. The top colour jumps there.
  - `contrast`: for every minute of 2026-12-21 and 2026-06-21 in Tel Aviv, a 2026-06-21 Oslo-like day with `nightfall: null`, the fallback day, and `times: null`, at each of 11 points down the band, `SKY_INK[ink].text` and `.text2` over the band colour reach 4.5:1. Nothing of the sun is composited: by night it never reaches the text (`smoke-sun-layer` night-fit).
  - `sun`:
    - Sunrise gives `{phase:'arc', x:0, y:0}`.
    - Halfway between sunrise and sunset gives `x≈0.5, y≈1`.
    - Between sunset and nightfall: `phase:'setting', x:1`, with `y` falling from 0 to `-SUN_LOOK.night.sink` (a share of the sun's own drawn reach).
    - After nightfall and before sunrise: `phase:'resting', x:0, y:0` (its centre on the horizon, half under it).
  - `shift`: `skyAt` on 2026-12-23 08:00 with the 2026-12-21 times equals `skyAt` on 2026-12-21 08:00 (whole days shifted). The same holds for 2026-12-19.
  - `fallback`:
    - `times: null` in `Asia/Jerusalem` at 06:00:00 local is the sunrise step.
    - `sunrise: null` gives the fallback too.
    - `zone: null` uses the device zone without a throw.
- [ ] **Step 2: Run it and watch it fail**

  Run: `bash $SP/smoke1v.sh scripts/smoke-sky.ts`
  Expected: FAIL (module not found).
- [ ] **Step 3: Implement `skyAt` from the spec §6.2 table and §7**
  - Blend evenly between keyframes.
  - Two keys on one minute are a step.
  - Shift the instants to the day nearest `now` by whole 24 h.
  - Fallback wall times go through `wallTimeToInstant`.
  - `top` is `stops[0]`.
  - `SUN_LOOK.night` is the mockup's bright sun (the night-sun fix; it was first tuned until a composited `contrast` passed).
- [ ] **Step 4: Run it and see it pass**, then a mutation check: drop the sunrise step and `contrast` must fail.
- [ ] **Step 5: Commit** `feat(sky): the sky model, the day's colours, ink and sun by the clock`

### Task 2: The day's times on the device

**Files:**
- Create: `src/lib/sky/sky-times.ts`
- Modify:
  - `src/lib/calendar-view/zmanim-list.ts`: `fetchZmanimList(userId, day: string | null)`; null sends no `date`.
  - `app/[locale]/(app)/PageGate.tsx`: after a `props` answer, `ensureSkyTimes(userId)`.
  - `app/[locale]/(app)/dashboard/CalendarHome.tsx`: `REAL_ZMANIM` goes through `sharedZmanimList`.
- Test: `scripts/smoke-sky-times.ts`

**Interfaces:**
- Consumes: `SkyTimes` (Task 1).
- Produces:
  - `type StoredSky = { userId: number; day: string; zone: string; times: SkyTimes | null }`.
  - `skyTimesFromList(list: ZmanimListResponse): SkyTimes | null`: null when the list has no rows.
  - `readStoredSky(): StoredSky | null`, under `localStorage` key `zehayom-sky:v1`. A bad or missing entry is null and logged once.
  - `ensureSkyTimes(userId: number, now?: number): void`: asks only when the stored entry is for another user, or its day is not today in its zone.
  - `sharedZmanimList(userId: number, day: string | null): Promise<ZmanimListOutcome>`: one request in flight per user for today. An explicit `day` that equals the in-flight today answer's `day` reuses it. Every ok answer for today is stored.
  - `subscribeSky(cb): () => void` and `useStoredSky(): StoredSky | null`.

- [ ] **Step 1: Write `scripts/smoke-sky-times.ts`** with a fake `fetch` and `localStorage`.
  - `rows`: a list with all five keys gives their instants. A list with `rows: []` gives `times: null`, and that is stored too.
  - `once-a-day`: two `ensureSkyTimes` calls on the same day make one request. A new day makes one more.
  - `other-user`: a stored entry for user 7, ensured for user 8, makes one request.
  - `home-shares`:
    - `ensureSkyTimes(5)` in flight, then `sharedZmanimList(5, '<that day>')`, makes one request in all.
    - The home's own `sharedZmanimList(5, today)` answer fills the store with no second request.
  - `stored-shape`: the stored JSON has exactly `userId`, `day`, `zone` and `times`, with no place name.
  - `failed`: a 500 stores nothing and is asked again on the next ensure. That is not a loop: one request per ensure call.
- [ ] **Step 2: Watch it fail** (`bash $SP/smoke1v.sh scripts/smoke-sky-times.ts`).
- [ ] **Step 3: Implement**, then wire PageGate and CalendarHome.
  - Today in a zone is `instantToWallTime`'s day.
  - Update `smoke-calendar-home-render` and `smoke-miniapp-gate` fakes for the extra ensure call where they count requests.
- [ ] **Step 4: Run it, plus `smoke-calendar-home-render`, `smoke-miniapp-gate` and `smoke-zmanim-*`**, and see them pass.
- [ ] **Step 5: Commit** `feat(sky): the day's times once a day per device, from the sun sheet's route`

### Task 3: The palette and the typeface

**Files:**
- Modify:
  - `components/app-ui/tokens.ts` (the spec §5 values; the keys stay, `section` is added to light).
  - `components/app-ui/theme.ts` (every `--ch-*` is the app's own value; no `--tg-theme-*`; `font-family: 'Rubik', system-ui, …`).
  - `components/app-ui/screen.ts` (`html:has(.ch-screen)` paints the grounds from tokens).
  - `app/globals.css` (brand values equal to tokens).
  - `src/site/site-css.ts` (font stack).
  - `app/og/[file]/route.tsx` (Rubik woff from `@fontsource/rubik/files`).
  - `app/manifest.ts`.
  - `app/[locale]/(app)/layout.tsx`, `app/(connect)/ConnectShell.tsx` and the site layout (import `@fontsource/rubik/{400,500,600,700}.css`).
  - `src/services/summary-card.tsx` (gradient `#FFD36E → #FFBE98 → #EE93B5`, ink `#2B1F45`).
  - `src/lib/calendar-view/colours.ts` (the grounds the calendar tones are checked against).
  - `package.json`.
- Test:
  - Update `scripts/smoke-app-ui.ts` #2b/#4/#9/K16, `smoke-calendar-home-render` #14, and the site and OG smokes that pin values.
  - Create `scripts/smoke-title-fit.ts`.

**Interfaces:**
- Produces: `APP_TOKENS.{light,dark}` with the same keys. The grouped ground (`surface`) is the soft surface, the cards are the ground.

- [ ] **Step 1: Write the failing pins.**
  - #2b's pins expect `--ch-bg: #FCF9FB` (light) and `#1D1736` (dark), and no `--tg-theme-` anywhere in `APP_THEME_CSS` or `APP_SCREEN_CSS`.
  - `smoke-title-fit.ts` reads `node_modules/@fontsource/rubik/files/rubik-{latin,hebrew,cyrillic}-600-normal.woff` with `opentype.js`. It measures the widest word the title can hold per language: each weekday's long form with its comma, `formatDayLong` for every day of 2027, split on spaces, at 22 px. It asserts each is at most the text column's room at 390 px with 4 buttons: `390 − 32 − (4×44 + 3×12) − 12`.
- [ ] **Step 2: Watch them fail.**
- [ ] **Step 3: Implement.**
  - `npm i @fontsource/rubik@5.3.1` and `npm i -D opentype.js@2.0.2`, pinned.
  - Map the palette and pick danger, warn and separator within it.
  - Re-run #2b until every pair passes. Tune the token, never the test.
  - If title-fit fails, trim the title's letter-spacing or weight within the spec, never past 22 px down to under 20 px; past that, stop and ledger a ruling.
- [ ] **Step 4: Run the full suite** (`bash scripts/ci-smokes.sh > $WS/t3.log; tail`) and `npx tsc --noEmit`.
- [ ] **Step 5: Commit** `feat(look): the app's own sunrise and sunset palette, and Rubik`

### Task 4: Telegram's colours from ours

**Files:**
- Modify:
  - `src/lib/telegram-ui.ts`: `applyTelegramColours({ header, background }: { header: string; background: string })`, hex, 6.9+; `setBottomBarColor(background)` at 7.10+; `useTelegramTheme(ground, skyTop: string)`. In a browser it sets `<meta name="theme-color">` to `skyTop`.
  - `src/types/telegram-webapp.d.ts` (`setBottomBarColor`).
  - `app/[locale]/(app)/layout.tsx` (viewport `themeColor` from the grounds).
- Test: `smoke-telegram-ui` #8/#9, `smoke-app-ui` #4/K5/K12, `smoke-calendar-home-render` #22, `smoke-miniapp-gate` colour checks.

**Interfaces:**
- Consumes: `SkyState.top` (Task 1), `APP_TOKENS` (Task 3).
- Produces: `useTelegramTheme(ground: 'plain' | 'grouped', skyTop: string): ColorScheme`. It re-applies when `skyTop` changes (at most once a minute) and on `themeChanged`.

- [ ] **Step 1: Rewrite the pins.**
  - On mount: `setHeaderColor('<skyTop hex>')`, `setBackgroundColor('<ground hex>')`, `setBottomBarColor('<ground hex>')`.
  - On a 6.8 client: no colour call.
  - On 7.0: no bottom bar call.
  - A `skyTop` change makes one new header call. A `themeChanged` re-applies with the other ground.
  - No `'bg_color'` string is left in `src/`.
- [ ] **Step 2: Watch them fail.**
- [ ] **Step 3: Implement** (each call on its own `tgCall`, as today).
- [ ] **Step 4: Run them and the suite.**
- [ ] **Step 5: Commit** `feat(telegram): Telegram's header, background and bottom bar take the sky's and the page's colours`

### Task 5: The sky on every screen

The top of every screen is sky, so the header colour given to Telegram always matches what is under its status bar. That includes the loader and the gate's cards.

**Files:**
- Create:
  - `components/app-ui/sky-css.ts` (band and ink classes).
  - `components/app-ui/SkyBand.tsx`.
  - `src/lib/sky/use-sky.ts` (`useSkyNow`, the minute ticker; `publishSkyHeight`).
- Modify:
  - `components/app-ui/AppScreen.tsx`. `.ch-screen` becomes `position: relative`, and its first child is one `<SkyBand>` layer: absolute, top 0, full width, height `var(--ch-sky-h)`, defaulting to the two top insets (a strip behind Telegram's buttons). It adds a `SkyContext` holding `SkyState` from `skyAt(now, stored?.times ?? null, stored?.zone ?? null)`, passes `skyTop` to `useTelegramTheme`, and takes a new prop `sun?: boolean` (the home's).
  - `components/app-ui/ScreenHeader.tsx`: its bottom edge from the screen's top (the insets included) goes on the screen root as `--ch-sky-h` (layout effect + ResizeObserver, the `publishTopHeight` pattern), and its title and back button take the sky ink.
- Test: create `scripts/smoke-sky-band.ts`.

**Interfaces:**
- Consumes: Tasks 1, 2 and 4.
- Produces:
  - `useSky(): SkyState` (context).
  - `<SkyBand sun={boolean}>` (aria-hidden, no pointer events, behind the content) painting `linear-gradient(180deg, stops…)`.
  - `data-sky-ink` on the screen root, with the ink tokens `--ch-sky-text`, `--ch-sky-text2`, `--ch-sky-round`, `--ch-sky-plus-bg`, `--ch-sky-plus-fg` for whatever sits on the band.

- [ ] **Step 1: Write `smoke-sky-band.ts`** with the fake DOM.
  - `ticker`: one timer, armed to the next whole minute. None while hidden. `visibilitychange` to visible and Telegram's `activated` recompute at once. Unmount clears it.
  - `every-screen`: a bare `AppScreen` (the loader) renders one band with height `var(--ch-sky-h)` defaulting to the insets.
  - `screen-band`: ScreenHeader publishes `--ch-sky-h`, and its title reads `var(--ch-sky-text)`.
  - `stops`: the band carries the stored sky's stops, `data-sky-ink` and `aria-hidden="true"`.
  - `no-store`: with nothing stored the band draws the fallback.
  - `one-band`: a screen renders exactly one band.
- [ ] **Step 2: Watch it fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run it and the render smokes of every screen** (settings, subscription, pair, feedback, invite, admin, select-calendars, calendars, miniapp-gate).
- [ ] **Step 5: Commit** `feat(sky): the top of every screen is the sky, behind Telegram's buttons`

### Task 6: The home's sky and sun

**Files:**
- Create: `app/[locale]/(app)/dashboard/SunLayer.tsx` (the logo's sun: a disc and 16 rays, long and short, plus the glow).
- Modify:
  - `CalendarHome.tsx`: the home's `AppScreen` gets `sun`, and its `--ch-sky-h` is `calc(<top insets> + var(--ch-top-h))`, so the band spans the header and tabs. `SkyBand` draws the `SunLayer` when `sun` is set.
  - `home-shell.ts` (header text, zman lines, weather and round buttons read the `--ch-sky-*` ink; the Add button is filled; the region below is the sheet with a 28 px top radius).
  - `HomeHeader.tsx` (classes only).
  - `AgendaRegion.tsx` and `MonthView.tsx` (the sheet's top corners).
- Test: create `scripts/smoke-sun-layer.ts` and update `smoke-calendar-home-render`.

**Interfaces:**
- Consumes: `useSky()` (Task 5), `SunPlace` and `SUN_LOOK` (Task 1).

- [ ] **Step 1: Write `smoke-sun-layer.ts`.**
  - `start-side`:
    - In `dir="rtl"` at sunrise the sun's `inset-inline-start` maps to the right edge.
    - In `ltr` it maps to the left.
    - In both, halfway it sits at the middle.
  - `phases`: at night the sun rests half under the horizon on the start side, and after sunset it is at the end side, sinking by `sink` of its reach; by night it is scaled to the room under the header's text (`night-fit`, `night-measure`, `night-content`).
  - `small-band` (since the review of 2026-12-22 `one-line`, with the room check): no sun in the one-line headers (the short Month upright, a phone held sideways) and before the header's height is published, and the sky stays; the sun never hangs on the header's height (the 150 px rule hid it in every header with no weather and no zman lines).
  - `reduced-motion`: the transition is `none` under `prefers-reduced-motion: reduce`.
  - `aria`: the layer is aria-hidden and takes no pointer events.
  - `ink`: the header's title, lines and round buttons use `var(--ch-sky-text…)`, and the region has `border-start-start-radius: 28px`.
- [ ] **Step 2: Watch it fail.**
- [ ] **Step 3: Implement.**
  - Position by percentages of the band, between `TG_SIDE_INSET` and the band's top inset.
  - The glide at nightfall is a CSS transition on `transform` (about 1 s).
- [ ] **Step 4: Run it, `smoke-calendar-home-render`, `smoke-month-pane`, `smoke-app-ui` and the suite.**
- [ ] **Step 5: Commit** `feat(home): the header on the sky, the logo's sun where the day is, the list as a sheet`

### Task 7: The shapes

**Files:**
- Modify:
  - `components/app-ui/theme.ts` (radius tokens `--ch-r-card: 18px`, `--ch-r-sheet: 28px`, `--ch-r-band: 15px`, `--ch-r-pill: 999px`).
  - `screen.ts`, `form-kit.tsx`, `BottomSheet.tsx`, `StateCard`/`Notice` CSS.
  - `dashboard/AgendaView.tsx` (day bands), `MonthSquares.tsx` and `WeekPane.tsx` (today: a `#FFD36E`-family disc, and on the light page a deeper gold ring reaching 3:1 on the ground).
  - `dashboard/form-kit.tsx`, `subscription-css.ts`, `admin-css.ts`, `connect-css.ts`.
- Test: `smoke-app-ui` (a new check: no `border-radius` literal outside the token list in these files, and the today ring at 3:1 through `css-resolve`), and the render smokes.

- [ ] **Step 1: Write the failing checks.**
- [ ] **Step 2: Watch them fail.**
- [ ] **Step 3: Replace the radii with tokens and draw today's disc.**
- [ ] **Step 4: Run the suite and `npx tsc --noEmit`.**
- [ ] **Step 5: Commit** `feat(look): rounder cards, sheets, bands and pills; today is a gold disc`

### Task 8: Rules, review and release

**Files:** `CLAUDE.md` (the Telegram theme rule, spec §9), `README.md` (the tokens line), and this plan (deleted once shipped).

- [ ] **Step 1:** Rewrite the CLAUDE.md rule.
  - The colours are `APP_TOKENS`, and Telegram gives light/dark only.
  - The sky is `skyAt` fed by `sky-times.ts` from `/api/zmanim` once a day per device.
  - The colour calls carry hex from 6.9.
  - Name the new smokes.
- [ ] **Step 2:** Run a whole-branch review on the most capable model, then fix every valid finding, each red then green.
- [ ] **Step 3:** Run the CI mirror on a fresh clone. Read `ci.log`: npmci, generate, tsc, lint, smokes and build all exit 0, with N/N smokes.
- [ ] **Step 4:** Merge to main, push, and wait for the deploy.
- [ ] **Step 5:** Give the owner the BotFather loading colours: light `#FCF9FB`, dark `#1D1736`.
- [ ] **Step 6:** Delete this plan.
