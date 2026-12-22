# The Mini App's own look: a sky that follows the day (revamp, part 2)

Owner, 2026-12-21. Part 2 of the fullscreen work (`2026-12-21-fullscreen-no-swipe-design.md`, part 1, shipped). Mockups: the canvas "ZeHayom Mini App revamp directions", pages "Sun path (A + C)" (sun alone, row 1) and "Sky by the clock".

## 1. Why

- The app looked different on every open: it took its colours from Telegram, and Telegram hands different colours per launch place (chat list purple, inside the chat blue). The owner: "unacceptable that it opens differently every time".
- The brand purple is "not a thing anymore". The new identity comes from the logo: a sunrise-to-sunset sky with the sun. The name is "זה היום", so the day itself is the design: the home's header is the sky as it is now where the person lives, with the logo's sun where the day is.
- Light or dark still follows the phone (Telegram's light/dark, or the browser's). The owner's worry: most people never flip themes at sunset, so a light-mode user would see a morning sky at midnight. Hence: the sky follows the clock, the page follows the phone.

## 2. Goals

1. The app's own palette, the same on every open: the light page in sunrise colours, the dark page in sunset colours. From Telegram the app takes only light or dark.
2. One typeface for Hebrew, Russian and English: Rubik.
3. New shapes: the day list is a sheet that rises over the sky, with rounder cards, buttons and sheets (§5).
4. A sky band at the top of every screen whose colours follow the clock through the person's own day: dawn, sunrise, midday, sunset, nightfall (§6). On the home, the logo's sun sits where the day is (§7).
5. Telegram's own parts (status bar, floating buttons, header bar when not fullscreen, the bottom bar) and the browser's bar match the sky and the page (§8).

## 3. Non-goals

- Layouts, flows, texts and icons stay. Lucide icons only, as today.
- Weather around the sun (clouds over it, rain) is a later step. The sky is built in layers (sky colour, sun, then room for weather) so it can be added without rework.
- C's full zman progression (a line or circle of every zman) is a later step, in the zmanim sheet behind the Clock button. The two zman lines in the header stay exactly as they are: the last one over the next.
- The public website gets no sky (see decision D1 for its colours and font).
- Calendar colours (a person's own calendars) stay. Only their tones are re-checked against the new grounds.
- The weather photo (`src/services/weather/infographic.tsx`) keeps its own palette.

## 4. Anti-goals

- A header taller than today's, but for the home's sky header: it gets the room for the whole sun under its text (owner, 2026-12-22, D2 option a: `SUN_ROOM`, 36 px, under its last line in every layout with a sun, and a sun in every layout with the room). Every other header keeps its height, and there the sky costs no height: it is drawn behind what is already there.
- Text on the sky below 4.5:1 contrast at any minute of any day.
- Zmanim counted in a `'use client'` file, or any extra database query or network call per page for the sky.
- Anything that animates all the time. The sun moves once a minute; nothing loops.

## 5. Palette, type and shapes

The mockups are the reference. Values below come from them. The builder maps them onto the existing token keys (`APP_TOKENS`, `components/app-ui/tokens.ts`) and keeps every pair at 4.5:1 for text and 3:1 for marks, as `scripts/smoke-app-ui.ts` #2b checks today.

| Token | Light page (sunrise) | Dark page (sunset) |
|---|---|---|
| Ground | `#FCF9FB` | `#1D1736` |
| Text | `#2B1F45` | `#E6DEF7` |
| Secondary text | `#553456` | `#D6CDEE` |
| Hint / muted | `#665776` | `#B9AED6` |
| Day band, soft surfaces | `#F4ECF3` | `#2A2250` |
| Accent (links, "open", the week button) | `#A8326A` | `#EE93B5` |
| Filled button | `#2B1F45`, text `#FFF6EC` | `#FFF6EC`, text `#2B1F45` |
| Handle / grabber | `#8E7F9E` | `#8C80AE` |

- Danger, warning, separators, scrims and shadows: the builder picks them within this palette, at the same contrast rules.
- Where a mockup and this table differ, the table wins. A filled button and an ON switch take the filled button's ink (`--ch-button`, `#2B1F45` light, `#FFF6EC` dark), so the settings mockups' magenta Save and switch were not taken. The accent stays for links, "open" and the week button.
- The Agenda's rows keep today's weight, separators and chips: a regular title, a regular start time, a hairline between rows and the filled person chip. The mockups' semibold rows, missing separators and outlined chip with a person icon were not taken (§3: layouts and icons stay).
- `--ch-*` tokens stop reading `--tg-theme-*`. Every colour is the app's own.
- **Type:** Rubik as a variable font (300 to 700) with Hebrew, Latin and Cyrillic, served from the app's own build. There is no request to Google at runtime: use an npm font package or committed files under the OFL. Use `font-display: swap` with today's system stack as the fallback. The sizes and wrapping stay as today: the date title keeps its 22 px and wraps on its own, in weight 600. The mockup's 26 px two-line title was a mockup's. The header's lines keep their sizes and gaps, and the narrow thresholds (348/364 px) may not move. The only height a header gains is the home's room for the whole sun under its last line (§4, D2); every other header keeps its height. Where Rubik's wider letters would push a line over, a smoke measures the longest weekday and date per language with the font's own metrics against the room the header gives them, and the sizes are trimmed until they fit. Nothing goes under 11 px (`lintCss`).
- **The home:** the header (and the Agenda/Month buttons on a wide screen) sits on the sky. The region below it (Agenda, Month, week) is a sheet with a 28 px top radius. Its top edge is the horizon. No grabber is added: the existing handle stays where it is today (at the sheet's top on the Agenda step, between the month and the day list on the others) and works as today.
- **Round header buttons (44 px):** translucent on the sky. On a day sky `rgba(255,246,236,.6)` with dark ink. On a night sky `rgba(255,255,255,.14)` with light ink. The Add button is filled with the band's ink, and its icon takes the other colour.
- Day bands get a 14 to 15 px radius. Cards (`FormCard`, `StateCard`, `Notice`) get about 18 px. Sheets (`BottomSheet`, the editor) get 28 px at the top with the grabber. Pills, chips and the "next week" button are fully round. Radii become tokens instead of today's scattered literals.
- **Today in the Month and week:** a sun-gold disc (`#FFD36E` family) under the day number. On the light page the disc gets a thin ring in a deeper gold that reaches 3:1 against the ground (the gold alone is about 1.4:1). On the dark page the disc alone passes. The number on it keeps 4.5:1.

## 6. The sky

### 6.1 The day's times

- The sky takes its times from `GET /api/zmanim` with no date: the sun sheet's own route, which answers with today's rows in the person's own zone (`zmanDayList`: the saved place, else the zone's main city, a background place lookup, for everyone, whatever their calendar). No new server code counts anything, and the sky turns at the same sunrise the header's zman line shows.
- From its rows the sky reads the person's own set's `ALOT` (dawn), `NETZ` (sunrise), `CHATZOT` (midday), `SHKIA` (sunset) and `TZEIT` (nightfall), any of them null, and the answer's `tz`.
- **At most once a day per device:** the times are kept in `localStorage` (the user id, the day, the zone and the five instants; no place) and asked again only when the stored day is not today in the stored zone, or the user id differs. The home's own zman-lines request for today fills the same store, so it is never asked twice. Every other screen and every loader reads the store, and with none asks once in the background, drawing the fallback (§6.2) meanwhile.
- No rows (no place and no main city) is stored too, and the sky draws the fallback that day.
- A stored entry for another user than the page's (a browser two accounts share) counts as missing: the screens draw the fallback until the page's own user's times come, never the other person's day. The page's user is the last one a screen asked for (`ensureSkyTimes` / `sharedZmanimList`).
- When the home asks for today's list after the background request has already answered, that answer is handed over once, so today's list is still asked once. A later ask reads again.
- **A change of place or of the zmanim set** in Settings forgets the stored times and asks for today's again at once (`refreshSkyTimes`, after the save succeeds), so the sky turns at the new place's sunrise today, not tomorrow. An answer still on its way for the old place does not overwrite the new one.
- A zone the device's `Intl` does not know (a new IANA name on an older WebView) keeps the times by the device's own day, said once in the console; a storage that cannot be read keeps them in memory, said once.
- The screens opened straight from the bot with no page gate (Feedback, the story share) ask for the times themselves. The admin panel is opened by a Telegram id, not the person's own user id: it reads the store or draws the fallback and asks for nothing.
- The pages that are not the person's own (the connect pages, `invite`) use the fallback.
- `page-data` is not changed: looking up the zone on every page would cost a Redis read, and on a miss would make the page wait.

### 6.2 The sky function (client)

One pure function, client-safe, in its own module (no zmanim import): `skyAt(now, times, zone)` returns the band's three colour stops, its ink (`day` or `night`) and the sun's place (§7). It runs on these keyframes. The colours are top, middle and bottom of the band:

| From | Colours | Ink |
|---|---|---|
| Night (until dawn, and from nightfall + 40 min) | `#141030 #231C48 #3B2C70` | night |
| Dawn → sunrise: night blends into dawn | `#2B2160 #4E3F92 #7A4A86` | night |
| At sunrise (one step), then → morning by sunrise + 40 min | `#E9C3D9 #FFC6A6 #FFD36E` | day |
| Morning | `#FFD36E #FFBE98 #EE93B5` | day |
| Midday (at `midday`) | `#FFE4A3 #FFD2B8 #F5BACF` | day |
| Morning again by sunset − 50 min, then → the last light at sunset | `#C9A6E0 #F4A3B8 #FFB48C` | day |
| At sunset (one step), dusk → nightfall | `#3A2D7A #5E4696 #7E4782` → `#231C48 #3B2C70 #5E3E7E` | night |

- Between keyframes the colours blend evenly.
- The sky changes in one step at sunrise and at sunset. In the middle of a blend, neither dark nor light text would read, so the step is what keeps every minute at 4.5:1 or better: in the mockup the weakest is 5.1:1.
- The ink decides every colour on the sky: the header's text, the zman lines, the weather, the round buttons and the Agenda/Month buttons.
- A day after or before the one the times are for: shift the instants by whole days (24 h). Sunrise moves about a minute a day, so a page left open overnight stays right without asking again.
- **Fallback:** used with no stored times, a day with no rows, a missing sunrise or sunset (a polar day or night), and before any data. Dawn 05:00, sunrise 06:00, midday 12:00, sunset 18:00, nightfall 18:40, as wall times in the stored zone (else the device's) made into instants with `wallTimeToInstant`.

### 6.3 Where the band is

- **The home:** the band spans the whole header block (`HomeTop`, its height is `--ch-top-h`) behind Telegram's floating buttons, and the sheet's top edge is its horizon.
- **Every other screen:** a short band behind Telegram's buttons and the screen's title (`ScreenHeader`), with the same sky and ink and no sun.
  - Its bottom is a horizon, as on the home and in the mockups: the content rises over the sky as a sheet with the 28 px top corners, in the screen's own ground (the page's, or the grouped one). The band reaches a sheet's radius under the header (`SKY_UNDER_HORIZON`) and its last stretch is that ground, so the sky shows in the two corners only. It costs no height: the title stays on the sky where it was, and the content starts where it did.
- Sheets, the editor and the content below the band use the page's colours.
- The band is decorative: `aria-hidden`, behind the text, takes no taps.
- **Updates:** once a minute, on a timer set to the next whole minute. Nothing runs while the page is hidden. It is recomputed when the page shows again (`visibilitychange`, Telegram's `activated`).

## 7. The sun (home only)

- **The logo's sun:** a light disc with 16 rays, long and short, fading outward, with a soft glow. The same bright sun day and night, so it is never mistaken for the moon.
- **Sunrise to sunset:** on an arc from the start side at sunrise to the end side at sunset, highest halfway. Its x is linear in time and its height is sin(π·t). The start side is the right in Hebrew and the left in English and Russian.
- **Sunset to nightfall:** at the end side, sinking under the horizon.
- **Nightfall to sunrise:** resting half under the horizon on the start side, where it will rise. At nightfall it glides there along the horizon, over about a second. With `prefers-reduced-motion` it moves without gliding.
- **The glide is the one exception to the contrast rule below.** Its size is fitted at the two ends only, so for that one second the sun crosses the band at the start side's size and can pass under the header's text. It happens at most once a day, and only when the home is open at nightfall. Fading the rays and glow during the glide was weighed and left out: it hides the glide this bullet asks for, and it needs state that a hidden page or a sun hidden in a small band can leave stuck.
- **The arc:** spans the band between its side insets (`TG_SIDE_INSET`). Its bottom is the horizon, and its top sits just under Telegram's buttons (the band's top inset).
- In the one-line headers (the short Month header upright, a phone held sideways), which take the room back (§11 D2), and before the header's height is known, there is no sun, and the sky stays. Every other home header has the room and the sun, whatever its lines: where the sun is drawn never depends on the header's height. (Until 2026-12-22 a band under 150 px had no sun; that also hid it in every header with no weather and no zman lines, an account with no saved place, which paid for the room with an empty sky.)
- In the light page's daytime the sun is the cream disc of the mockup. In the dark page it stays the same bright sun: by day the sky is light in both modes, so the dark page's red disc of the first mockup is gone.
- **The sun never costs the text its contrast.** The 4.5:1 rule is measured over the plain sky (`smoke-sky`).
  - By day the light sun sits under dark text and only helps: its disc, rays and glow are lighter than every day sky.
  - By night (sunset to sunrise) light text over a bright sun would fail, so the sun never reaches the text. It is the logo's bright sun at its place, scaled down only as far as the room under the header's text and icons on its side needs. It is never larger than the day sun, and its rays, disc and glow stay 2 px under every text or icon box they meet (`smoke-sun-layer` night-fit).
  - When that room holds less than half of the sun there is no sun: a smaller one reads as the moon.
  - The room is read from the layout whenever the header can have changed: on mount, a resize, a change inside it that keeps its size, the fonts loading and a change of side. It is never read while the page is hidden, and a night that starts on a hidden page shows no sun until the room is read.
  - The one exception is the glide at nightfall (above).

## 8. Telegram, the browser, the manifest

- **Telegram's header:** `setHeaderColor(<the sky's top colour, hex>)` whenever it changes (at most once a minute) and on a theme change. Telegram picks its status bar's and floating buttons' light or dark from this colour. On iOS it reads the header colour's lightness, from Telegram's source.
- `setBackgroundColor(<page ground hex>)` and, from Bot API 7.10, `setBottomBarColor(<page ground hex>)`.
- No more `'bg_color'` / `'secondary_bg_color'` keys. A hex colour in `setHeaderColor` needs Bot API 6.9 (today's gate is 6.1, keywords only), so the calls are gated at 6.9, with no colour call below it. Calls stay only in `src/lib/telegram-ui.ts`, as today.
- `LAUNCH_THEME_SCRIPT` keeps deciding light or dark before the first paint (`--tg-color-scheme`). The `--tg-theme-*` variables it writes are no longer read. Writing them stays harmless. `moveInApp` stays, because the safe-area insets still live on `<html>`.
- **In a browser (an account with no chat):** `<meta name="theme-color">` follows the sky's top colour.
- The manifest's `theme_color` and `background_color`, and the viewport `themeColor`, are the page grounds.
- **BotFather (an owner step, with exact values given at release):** the loading screen's colours are the light and dark grounds.
- **The share-story summary image** (`src/services/summary-card.tsx`): the old purple gradient (`#667eea → #764ba2`) becomes the morning sky (`#FFD36E → #FFBE98 → #EE93B5`) with dark ink.

## 9. Tests and rules

- **A smoke for `skyAt`:**
  - Keyframes and the two steps.
  - Every minute of sample days: Tel Aviv in December and June, a northern city in June (no nightfall), the fallback and a shifted day. For each, the ink is at 4.5:1 or better over the band's text zone.
  - The sun's place by time and phase.
  - Start side by `dir`.
  - Reduced motion.
- **A smoke for the sky's times:** read from the zmanim rows (a saved place, a zone's city, none, a missing time), stored once a day per device, asked again on a new day or another user, filled by the home's own request without a second one.
- **The title fits:** the longest weekday and date per language, measured with Rubik's metrics, fit the room the header gives them at the current thresholds.
- **Every pin of Telegram's colour keys moves to the new calls and values:**
  - `smoke-app-ui` #2b, #4, #9, K5, K12, K16
  - `smoke-calendar-home-render` #14, #22
  - `smoke-telegram-ui` #8, #9
  - `smoke-miniapp-gate`'s colour checks
  - `smoke-telegram-launch` stays as it is.
- **CLAUDE.md's Telegram theme rule is rewritten.** The colours are the app's own (`APP_TOKENS`), Telegram gives light/dark only, the sky is `skyAt` fed by the zmanim route's rows (stored once a day per device), and the header colour calls carry the sky's hex. The README's line about the tokens follows.

## 10. Approaches considered

- **A** (the sky band behind the header, the date as a rising sun) and **B** (a soft glow from the top corner) were shown. So was **C** (a horizon line with every zman as a tick, 66 px taller). The owner liked A and wanted C's progress: the mix is A's sky with the sun where the day is.
- The sun alone was chosen over the sun on a marked path (busier, and it crossed Telegram's title). The date is plain text again: one sun only, and A's date-sun was close to the rejected date tile.
- **The sky's colours:** following the theme (sunrise light, sunset dark) was the first plan. It gives a morning sky at midnight to everyone who stays in light mode. Switching the app to dark at sunset overrides the person's choice. A night scene per theme doubles everything. Chosen: the sky follows the clock and the page follows the phone.
- **At night:** no sun was the first plan. The owner chose a sun that stays bright like the logo, resting where it will rise.

## 11. Owner decisions in this spec

- **D1 (settled 2026-12-21: the owner approved the spec with the recommendation; the site and the link preview take the new palette and Rubik, with no sky):** the public website and the link-preview image read the same colour tokens. Recommended: they take the new palette and Rubik too, with no sky, because one brand and one token source is what the code already does. The other way: freeze the site's current values in tokens of its own.
- **D2 (settled 2026-12-22: the owner chose option a): room for the whole sun under the home's header.**
  - The mockup's header leaves about 54 px of sky under the weather, where the setting sun sits whole; the built header left about 12 px, so the night and setting sun were drawn small or not at all.
  - The home's sky header now has `SUN_ROOM` of sky under its last line: the sun's reach over its centre and the 2 px margin, from `SUN_GEOMETRY` (36 px). It is there in every layout with a sun, at every hour, so nothing moves at sunset or nightfall.
  - The room and the sun follow one rule (review 2026-12-22): the one-line headers (the short Month upright, a phone held sideways) take the room back and have no sun, in the same media queries, and every other home header has both, whatever its lines. So no header pays for an empty sky, and every sun drawn has its room. Every other screen keeps its height.
    - An account with no saved place has no weather and no zman lines. Its header (72 to 133 px) was under the old 150 px rule, so it had no sun, and with the room alone (108 to 169 px) mostly still none. It now has the whole sun, day and night.
    - The narrow four-button header under 348 px (owner 2026-12-08) takes the room too and gains a whole sun: 133.1 px with no sun before the room, now 169.1 (Hebrew at 340 and 320, English at 340), and 160.6 px with the setting sun at 0.62, now 196.6 (English at 320, Russian at 340 and 320). It gives 36 of the about 124 px of list its compaction won.
    - The wide layout (a tablet held sideways) takes the room too: without it the fit saw no text there (it reads text and icon boxes, not the tab bar's pill), and the resting sun sat behind the selected tab's opaque pill, the setting one under the tab bar's track. With it the sun clears the tab bar; the header goes from 202.3 to 238.3 px.
  - It costs 36 px of list on the home. On the upright Month the week rows give it first on phones up to about 760 px tall, down to their 36 px floor: in fullscreen (93 px of top insets) 375×740 rows 44 to 39 and the list 130 to 124, 393×720 rows 42 to 36. Near the short-phone threshold the list can fall under its 120 px floor (393×701: 121 to 103). `SHORT_UPRIGHT_QUERY` stays at 700 px (2026-12-22): the owner took the room's cost, and raising it to 736 px would take the full header (weather, zman lines, sun) off the Month on 701 to 736 px phones (`smoke-month-layout` pins these numbers).
  - Measured in headless Chrome on the real header (Tel Aviv 2026-12-21; he, en and ru, today with four later weather days):
    - The full header at 390 and 348 px, light and dark: every resting (03:00) and setting (17:00) sun is drawn whole, at scale 1, at least 19.9 px under the text it meets. Before, they were 0.58 to 0.87, or none. No line of the header moved: every text and icon box sits where it did, and the header is exactly 36 px taller.
    - The narrow header at 340 and 320 px: whole, at least 29.7 px under the text.
    - No saved place, at 390, 360 and 320 px: with the Jewish calendar whole, at least 16 px under the text (header 140.6 to 169.1 px); without it whole, at least 14.5 px under the text (header 108 to 147.5 px).
    - A tablet held sideways (1024×681 and 800×600 viewports, the Agenda and the Month): whole, at least 68 px under the text and the tab bar.
    - By day (12:10) the sun is drawn in every one of these headers; the one-line headers have neither the room nor the sun.
  - The night fit and its half-size floor stay as the guard for any layout with less room.
- Settled 2026-12-21: A + C as the sun alone; the sky by the clock with the page by the phone; the bright night sun.

## 12. Settled after the builder check (my calls, for the owner to check)

- The sky's times come from the sun sheet's route once a day per device, not from `page-data` on every page (§6.1).
- The title keeps today's size, and the header's lines keep their sizes and gaps (§5).
- No new grabber; the handle stays (§5).
- Today's gold disc gets a deeper ring on the light page (§5).
- The night and setting sun are the logo's sun, scaled to the room under the header's text on its side; no sun when the room is too small.
- The home's room for the whole sun (D2, §11) is the header wrapper's own bottom padding (`SUN_ROOM`, in `HOME_TOP_CSS`), added in full under the header's own 12 px, so the whole sun stays about 14 px or more under the text. The one-line headers take it back, and hide the sun, in the same media queries that make them one line, so a layout has the room if and only if it has the sun (`smoke-sun-layer` room). No sun is drawn before the header's height is published (the band is then the strip behind Telegram's buttons).
- The glide at nightfall is exempt from the contrast rule for its one second (§7).
- Hex colour calls from Bot API 6.9 (§8).
- A fixed strip of the sky over the two top insets (SkyBand's `.ch-sky-strip`, z-index 45, under the sheets) keeps Telegram's status bar and buttons on the sky while a page scrolls; the home's (the sun's glow reaches the insets, and its page scrolls on a wide Agenda only) is hidden at rest and fades in over the first 8 px of scroll.

## 13. Left to the builder

- The mapping of these colours onto the token keys.
- The danger, warning and separator colours.
- The exact radii per component.
- The font package.
- The arc's insets and the glide's timing.
- How the band's text zone is sampled for the contrast smoke.
- Whether `HomeTabs` sits on the sky or the sheet on a wide screen (on the sky in the mockup).
