# Fast times: when a fast begins and ends

Owner, 2026-12-20 (Asara B'Tevet): "lets do fasts times". The zmanim show no start or end of a fast; the public zmanim spec
(2026-10-30) left them out because no one had ruled which nightfall ends a fast in each community. This spec makes that
ruling and shows the two times.

## Intent

On a fast day, a person sees when the fast begins and when it ends, at their own place, by their own community's luach, in
the same places they already see zmanim, and the summary tells them. The owner missed today's fast because its name
("עשרה בטבת") does not say "fast": the header's zman line saying "צאת הצום 16:57" fixes that too.

## Goals

- On the days they fall, **תחילת הצום** (Fast begins, «Начало поста») and **צאת הצום** (Fast ends, «Конец поста»), the
  owner's own words in Hebrew, as a second line on the row of the zman the fast begins or ends at: one row, one time
  (owner, 2026-12-20: "merge this into one time ... won't be ambiguous or prone to errors"), as Zmanei Yosef writes
  "תענית מתחיל" under its dawn.
- They appear wherever the day's zmanim list appears, through the one list (`zmanDayForPlace`): the sun sheet, the
  header's two zman lines, the public zmanim day pages, `/api/v1/day`.
- The public zmanim pages' month list gives each fast its two times, as it gives each Shabbat its candles and end.
- The text summary (daily and tomorrow, Jewish culture) gives the fast's times beside its name. The voice note is written
  from the summary text, so it follows with no change to the show's prompts.

## Non-goals

- Reminders by zman for a fast ("10 minutes before the fast ends"): later (owner, 2026-12-20). No new `ZMAN_KEYS`, no reader
  prompt change, no paid eval.
- The Fast of the Firstborn (Ta'anit Bechorot): no times (owner, 2026-12-20). It keeps its holiday name as today.
- Yom Kippur: unchanged. It is a Yom Tov block: the eve's candle lighting and sunset, and the day's "Yom Tov ends".
- No change to the Shabbat and Yom Tov pause: a fast pauses nothing.
- No change to holiday names (the owner, on "it doesn't say fast": back to the times).
- No fast in a Shabbat or Yom Tov block's rows (the month list's Shabbat entries, `/api/v1/shabbat`: window rows only): a
  Friday fast or a Saturday Erev Tisha B'Av shows its times in its own entry only.
- No times in the answers about one's own calendar (`summaryHolidays` in `calendar-questions/find.ts`): the summaries only.

## Anti-goals

- A fast that ends earlier than the person's luach says. Where a community's rule is unconfirmed, take the later time.
- A second computation of a zman: the fast's times are existing zmanim of the person's set, read through `instantAt` /
  `zmanInstant`, never counted again.

## The ruling: which zman begins and ends a fast

| Community | Daytime fast begins | Tisha B'Av begins (on the eve) | Fast ends | Source |
|---|---|---|---|---|
| Sephardi (Zmanei Yosef) | `ALOT` (72 halachic minutes) | `SHKIA` | `TZEIT_LECHUMRA` (20 halachic minutes) | the owner's Zmanei Yosef screenshot, 2026-12-20: "צאת תענית 16:57", the same minute as its "צאת הכוכבים לחומרא" |
| Ashkenazi (Israeli luach) | `ALOT` (16.1°) | `SHKIA` | `TZEIT` (8.5°) | unconfirmed: the set's own nightfall, later than the common fast-end opinions (7.083°, 6.45°), so it never ends a fast early; match a printed Ashkenazi luach when the owner can show one |
| Chabad | `ALOT` (16.9°) | `SHKIA` (sea level) | `TZEIT` (6°) | chabad.org: minor fasts begin at dawn (16.9°) and end at nightfall (6°) |

The ruling is data in `sets.ts`, beside each set: `fast: { begins: ZmanKey; ends: ZmanKey }` (Tisha B'Av's eve always
begins at `SHKIA`), so a change is one line.

## Which days

From hebcal's flags on the place's schedule (`il` by the zone, as `isYomTovAt`):

- **Daytime fasts** (`MINOR_FAST`, except Ta'anit Bechorot): Tzom Gedaliah, Asara B'Tevet, Ta'anit Esther, 17 Tammuz. On the
  fast's own day: **Fast begins** at the set's `begins`, **Fast ends** at its `ends`. Postponed dates (Ta'anit Esther on
  Thursday, a fast moved off Shabbat) are hebcal's.
- **Tisha B'Av:** hebcal flags Erev Tisha B'Av `MAJOR_FAST | EREV` and Tisha B'Av `MAJOR_FAST` alone (checked for 2025, when
  the fast moved to Sunday and the eve was Saturday, and 2026). **Fast begins** on the eve (`MAJOR_FAST` and `EREV`) at the
  eve's `SHKIA`; **Fast ends** on the day (`MAJOR_FAST`, no `EREV`, no `CHAG`) at `ends`. On a Saturday eve the list has
  "Fast begins" at sunset and, later the same evening, "Shabbat ends" (30 minutes after sunset or 8.5°): two different times.
- **Yom Kippur** (`CHAG`): no fast rows.

## The rows

- No new rows. On a fast day the row of the zman the fast begins or ends at (the set's pointer above) carries
  `fast: 'begins' | 'ends'` (`ZmanimListRow.fast`, absent on every other row and day, so other days' lists are unchanged).
  Its time is that row's own (`instantAt`); where the sun makes no such zman (the far north) the row has its dash as today,
  still marked.
- **The sheet and the public day page:** the row keeps its own name and time; under the name a second line names the fast
  ("צאת הצום") in the accent, as the Shabbat rows are.
- **The header:** a marked row's line is named by the fast ("צאת הצום 16:58"), in the accent: on a fast day that is what a
  person looks for, and it is the same minute. No tie rule: there is one row.
- **The month list:** a fast's entry lists its marked rows named by the fast alone ("תחילת הצום 05:33", "צאת הצום 16:58").
- **`/api/v1/day`:** a marked row gains `fast` ("begins" or "ends") and `fastName`; `docs/api/jewish-times-v1.md` says so.
- Names from `messages/` (`calendarHome.zmanimList.fastBegins`, `fastEnds`; he, en, ru), read through `zman-words.ts`.

## The summary

- The summary's holidays line (Jewish culture) gives a fast's times beside its name, worded by a catalogue line (he, en, ru;
  times in the person's zone, 24 h). The times are code's (the person's place and set, `zmanClockFor`), never the model's;
  they are added where the summary knows the person (`summary.ts` builds the note, `claude.ts` hands it to
  `getHolidaysForDate`).
  - A daytime fast: the **tomorrow** summary (sent the evening before) gives "begins HH:MM, ends HH:MM", so anyone who eats
    before dawn sees it in time; the **daily** summary (sent on the day, usually after dawn) gives "ends HH:MM".
  - Erev Tisha B'Av, in either summary: "the fast begins at HH:MM".
  - Tisha B'Av, in either summary: "ends HH:MM".
- No place (a person with no saved place and no zone city): the name alone, as today, with one log line naming the user id and
  the reason.
- The summary prompt keeps the holidays line; if the model drops the times in testing, add one rule line to the summary
  prompt ("say the fast's times as given"). The voice show's prompts and its golden fixture do not change.

## Public pages and the API

- The day page's list: the marked rows, by the same list.
- The month list: each fast entry (Tisha B'Av's eve and day, each daytime fast) gets its time(s) as the Shabbat entries get
  theirs.
- `/api/v1/day`: the marked rows (above).
- The public zmanim spec's line "the start and end times of fasts ... are left out" is replaced by a pointer here.

## Constraints

- CLAUDE.md's zmanim rules: no zman counted outside the set's rules; nothing from `src/services/zmanim` in a `'use client'`
  file; the server's zone never matters (`scripts/smoke-dst.ts`); no place name or coordinates in a log.
- Copy: Hebrew gender-neutral and natural, Russian formal with its NBSP rules, no emoji.
- Golden: a Sephardi test on 2026-12-20 at the Harish point's coordinates (32.46182, 35.04555) pins Fast begins = ALOT and
  Fast ends = TZEIT_LECHUMRA. The owner's screenshot of that day was Zmanei Yosef's current-location mode, counted at the
  home's own height (about 114 m): there its "צאת תענית" is 16:57, ours at 100 m is 16:57 too. Our town rule counts from
  Harish's highest ground (270 m, the height Zmanei Yosef's city mode also used in October), where the nightfalls come 1 to
  2 minutes later: the height, not the formulas. The town's own synagogue board counts from sea level by another method
  (its fast ends 16:53), so it differs from both by method; Zmanei Yosef stays the Sephardi baseline.
- Abroad, the Sephardi fast ends at the same 20 halachic minutes: Zmanei Yosef with New York chosen gives "צאת תענית"
  16:48 on 2026-12-20 (owner), with New York at 11 m. The app counts abroad from sea level (heights are Israel's map
  only): 16:46:45, shown 16:47. The minute is the height, not the rule; `scripts/smoke-fast-times.ts` pins 16:47.

## Approaches

- **A, chosen:** each community's own rule, taken from its luach, expressed as a pointer to one of its existing zmanim.
  Matches the luach a person trusts; a correction is one line.
- B: hebcal's built-in "Fast begins / Fast ends" (16.1° and 7.083°): least work, but one rule for everyone, matching none of
  the three sets.
- C: relabel each set's plain dawn and nightfall on a fast day: wrong for Sephardi, whose fast ends at the stricter nightfall.

## Left to the builder

- The summary line's exact words (natural in each language).
- The smoke layout.
