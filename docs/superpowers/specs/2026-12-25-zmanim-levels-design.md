# The zmanim screen in two levels: a line, a full day

Owner 2026-12-24: the screen should explain how zmanim work, not only list them. A line with a dot per zman scrolls through the days; an arrow closes it into the whole day as a circle, with the logo's sun riding on it. (Until 2026-12-27 there was a level between them, the line bent into a wheel; owner: "arc mode in zmanim is excessive, does not add anything, let's skip it, from line straight to circle".) The look and the movement were settled on a private prototype, in rounds with the owner. This spec holds the decisions; the prototype's files are the reference for the drawing.

## 1. What the owner decided

- **Two levels:** the list (calm, as today's screen) and the circle. **Only the arrow** moves between them: no pull, no swipe between levels, no grab bar. The line still bends on its way, in one movement of about a second with no stop on it; the wheel is only the shape it passes half way (the code calls it so).
- **The arrow points sideways** and stands right above the line, never beside a date. It is one, and turns round in the circle, where it leads back (with two levels a second one would always be dimmed). A double tap on it is one press.
- **Each language is a full mirror of the other** (2026-12-25): English and Russian have the line on the left and a clockwise circle, Hebrew the line on the right and a counterclockwise one ("so that everything is looking the same"). Nothing turns over on the way.
- **The circle has two views:** Watch (the thin line, names and times, the next zman in the middle) and Study (the thick ring, 12 numbered hours, how each zman is counted). Watch the first time, then the one used last on this device.
- **The sun** is only the logo's disc and rays, in the list and in Watch, day and night: nothing behind it, and it cuts nothing.
- **In Study a hand stands in its place** (owner 2026-12-27: "in study mode replace sun with some other indication, so it does not hide data"): a small golden bead inside the ring on a stem that touches the ring's inner edge at this minute, cream after sunset. It covers no hour and no number, the words in the middle keep clear of it, and it is dragged as the sun is.
- **Back** (Telegram's, the browser's, Close) goes to the calendar from both.
- **The sentences** say "the day begins / ends", never "the day's 12 hours"; one line under the circle says there are 12. Hours are "halachic hours". They cover Sephardi, Ashkenazi and Chabad, in he, en and ru, and state each set's own rule (`src/services/zmanim/sets.ts`).
- **"A halachic hour has 60 halachic minutes"** shows with the zmanim counted in halachic minutes. That times round to the strict side ("30 minutes after" can show as 31) is not explained.
- **Direct links** (A, for people with an account): Telegram `t.me/<bot>?startapp=zmanim`, web `/dashboard?open=zmanim`. They open straight on the whole day's circle (owner 2026-12-26); the Clock button opens the list. B, the same screen for people without one (they choose a city and a custom, with a way to join): docs/superpowers/specs/2026-12-26-zmanim-visitor-design.md.

## 2. The screen

- It replaces the sheet behind the home's Clock button; the home's header does not change. Same place, community and calculation as today (`zmanDayForPlace`), with today's notes for a person with no saved place.
- **The list** opens on now and loads more days as it is scrolled, both ways, with no wall inside the picker's years; tapping the date opens a date picker. "Back to now" shows when now is out of sight.
- **List only, the arrow dimmed:** a phone held sideways, and a day with no sunrise or sunset.
- The halachic hour's length, at the bottom of today's list, moves into Study.
- Reduced motion: every change of level is instant.

## 3. What it needs from the server

`GET /api/zmanim` answers one day. It also takes `from=<yyyy-MM-dd>&days=<n>` (1 to 14) and answers those days in order, each a `ZmanimListResponse` with, beside it, what the drawing and the sentences count by:

- the start and the end of the set's own 12 hours, and the unrounded length of one;
- for a set with the Magen Avraham's Shema: his day's start and end, and his hour's length;
- midday and the night's midpoint after it;
- whether the place's height is counted, and whether the place is in Israel (by its zone, as the end of Shabbat is chosen).

All of it comes from `src/services/zmanim` (never counted in the client or the route), through the same memo, with no new database query. The single-day form keeps its answer: the sky, the editor and the public pages read it.

## 4. The sentences in the app

- They live in `messages/` (he, en, ru), and one client-safe function picks a zman's sentence from its key, the community, the height flag, the Israel flag and the day's hour length. No component holds a rule.
- The texts are the approved ones, for the three communities; a smoke compares each sentence's rule with the set's own (`sets.ts`), so a changed set cannot leave an old sentence, and checks that no sentence says 12 but the 12-hours line and the Magen Avraham's, which stands in its place while his Shema is chosen.

## 5. The links

- One list of what a link may open (`zmanim` only). An unknown value is ignored and logged by its length only.
- Telegram: the Main Mini App's start parameter (`start_param` in the launch data, and `tgWebAppStartParam` in the address). Web: `?open=zmanim`. Every step on the way keeps it: `/dashboard`'s redirects, the page gate's language move, the browser session.
- It opens on the circle at once, with no way there from the list, in the view used last; while the first days load, or when they fail, the empty sheet covers the window as the circle will, with Telegram's header in its colour. On a screen too low for the circle it is the list, and the circle as soon as the screen is tall enough (Telegram still growing), unless the person did something first. On a day with no sunrise or sunset it is the list. Drawn again for another place, it stays in the circle and on its day.
- It opens the zmanim screen once per launch: not again after it is closed, on a reload in the same launch, or when the home is drawn again. A person with the Jewish calendar off gets it too, at their own place (owner 2026-12-26).
- A person with no account who opens the link sees the same screen as a page of its own, with a listed city and a way to join (version B: docs/superpowers/specs/2026-12-26-zmanim-visitor-design.md); a suspended account sees today's card.
- Web sign-in is still off in production, so the web link works in a browser that is signed in already. Coming back to the link after a sign-in is for when it is on.

## 6. Order

1. The server's days, the sentences and the links, on today's screen.
2. The drawing, after the owner has seen the prototype's last round. Nothing is pushed before that.

## 7. Not in this work

The public zmanim pages, reminders set from this screen, sounds, sharing.
