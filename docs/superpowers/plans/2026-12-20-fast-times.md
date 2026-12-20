# Fast Times Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On a fast day, the day's zmanim list, the header's zman lines, the public pages, the API and the summary give when the fast begins and ends, by the person's community.

**Architecture:** The fast's begin and end are existing zmanim of each set (a `fast` pointer in `sets.ts`); `compute.ts` says which days are fasts (hebcal flags, the place's schedule); `zmanDayForPlace` marks the row of that zman (`fast: 'begins' | 'ends'`), so every surface that reads the list gets one row with one time and names the fast from the mark. The summary adds a code-worded note to the fast's holiday title.

**Tech Stack:** TypeScript, Next.js 16, @hebcal/core, next-intl messages, tsx smokes.

**Spec:** `docs/superpowers/specs/2026-12-20-fast-times-design.md`

## Global Constraints

- Sephardi: begins `ALOT`, ends `TZEIT_LECHUMRA`; Ashkenazi: begins `ALOT`, ends `TZEIT` (8.5°); Chabad: begins `ALOT`, ends `TZEIT` (6°). Tisha B'Av always begins at the eve's `SHKIA`.
- Fasts: `MINOR_FAST` except hebcal desc `Ta'anit Bechorot` (daytime); `MAJOR_FAST | EREV` (Tisha B'Av eve: begins only); `MAJOR_FAST` without `EREV` and without `CHAG` (Tisha B'Av: ends only). Yom Kippur (`CHAG`) gets nothing.
- Row names: he "תחילת הצום" / "צאת הצום"; en "Fast begins" / "Fast ends"; ru «Начало поста» / «Конец поста».
- No new rows and no new keys: a fast marks an existing row (`ZmanimListRow.fast`), present only on that row on that day, so every other list is byte-identical.
- Sheet and public day page: the row's own name, and under it the fast's name in the accent. Header: the marked row's line is named by the fast. Month list: the fast's entry names its marked rows by the fast alone. API: `fast` and `fastName` on the marked row.
- No zman counted outside the set's rules; a plain date read as the UTC day it names (`hdateOf`); nothing from `src/services/zmanim` in a `'use client'` file; no place or coordinates in a log; no owner's home coordinates in the repo.
- Daily summary: a daytime fast gives the end only; tomorrow summary gives both; Tisha B'Av eve gives the begin; Tisha B'Av gives the end. Without a fast, every summary prompt is byte-identical (`smoke-summary-prompt-parity`).

## Review Focus

1. The server's own zone (UTC, Asia/Jerusalem, Pacific/Kiritimati) moving the fast to the wrong civil day: the fast stays on its day (Task 1 test runs under three `TZ`).
2. A Friday fast (Asara B'Tevet 2023-12-22): the list has candle lighting and both marks (Task 1).
3. The far north in summer (Ashkenazi set, Reykjavik, 17 Tammuz 2027-07-22): dawn does not exist, the `ALOT` row keeps its mark with `at: null`, nothing throws (Task 1).
4. A diaspora place (New York, 2026-12-20): the marks are there, on the set's sea-level rows (Task 1).
5. A Saturday Erev Tisha B'Av (2025-08-02): the month list's Shabbat entry carries no mark, the fast's own entry shows its time once (Task 3).

---

### Task 1: The rule, the days and the mark

**Files:**
- Modify: `src/services/zmanim/sets.ts` (`ZmanimSet.fast`, the three sets, `FastKind`, `fastZmanim`)
- Modify: `src/services/zmanim/compute.ts` (`fastKindOn`, beside `isYomTovAt`)
- Modify: `src/services/zmanim/day-list.ts` (`fastTimesAt`; `zmanDayForPlace` marks the rows)
- Modify: `src/lib/calendar-view/zmanim-list.ts` (`ZmanimListRow.fast?: 'begins' | 'ends'`; `isZmanimList` accepts it)
- Test: Create `scripts/smoke-fast-times.ts` (load @hebcal/core's ESM build the way `scripts/smoke-zmanim.ts` does)

**Interfaces:**
- Produces: `ZmanimSet.fast: { begins: ZmanKey; ends: ZmanKey }`; `type FastKind = 'daytime' | 'tishaBavEve' | 'tishaBav'`; `fastZmanim(community: ZmanimCommunity, kind: FastKind): { begins: ZmanKey | null; ends: ZmanKey | null }` (Tisha B'Av's eve: `SHKIA`, no end; Tisha B'Av: no begin); `fastKindOn(day: string, place: Pick<Place, 'timeZone'>): FastKind | null`; `type FastTimes = { kind: FastKind; begins: Date | null; ends: Date | null }`; `fastTimesAt(place: Place, community: ZmanimCommunity, day: string, options?: ZmanListOptions): FastTimes | null` (through `instantAt`).

- [ ] **Step 1: Write the failing tests** in `scripts/smoke-fast-times.ts`, at the Harish point `{ latitude: 32.46182, longitude: 35.04555, timeZone: 'Asia/Jerusalem' }`:
  - `fastKindOn`: 2026-12-20 `daytime`; 2027-03-22 `daytime`; 2027-04-21 (Ta'anit Bechorot) null; 2026-09-21 (Yom Kippur) null; 2025-08-02 `tishaBavEve`; 2025-08-03 `tishaBav`; 2015-07-25 `tishaBavEve` and 2015-07-26 `tishaBav` (postponed); 2026-12-21 null.
  - Sephardi at 270 m, 2026-12-20: exactly two rows marked, `ALOT.fast === 'begins'` (05:33), `TZEIT_LECHUMRA.fast === 'ends'` (16:58); row count and order equal 2026-12-21's. At 100 m: the `ends` row shows 16:57.
  - Ashkenazi and Chabad: `ALOT` begins, `TZEIT` ends.
  - 2025-08-02 (Sephardi): `SHKIA.fast === 'begins'`, no `ends`, `SHABBAT_ENDS` unmarked; 2025-08-03: `TZEIT_LECHUMRA` ends only; 2026-12-21 and 2026-09-21: no row has the `fast` property at all.
  - Review Focus 2, 3, 4 as written above.
  - `fastTimesAt` on 2026-12-20 equals the marked rows' instants; null on 2026-12-21.
  - `isZmanimList` accepts a marked row and refuses `fast: 'later'`.
- [ ] **Step 2: Run under three clocks; expect FAIL** (`fastKindOn` not exported):
  `for tz in UTC Asia/Jerusalem Pacific/Kiritimati; do TZ=$tz bash <scratchpad>/smoke1v.sh scripts/smoke-fast-times.ts; done`
- [ ] **Step 3: Implement** the Interfaces. `fastKindOn` reads `HebrewCalendar.getHolidaysOnDate` flags for the plain date read as the UTC day it names, on the place's schedule (as `isYomTovAt`). `zmanDayForPlace` sets `fast` on the row whose key is the pointer (a missing row logs one warning).
- [ ] **Step 4: Run under three clocks; expect PASS.** Then `bash <scratchpad>/smoke1v.sh scripts/smoke-zmanim.ts scripts/smoke-zman-day-list.ts scripts/smoke-zmanim-sheet.ts scripts/smoke-dst.ts` → all pass.
- [ ] **Step 5: Commit** `feat(zmanim): a fast day marks the rows its fast begins and ends at, by the person's community`.

### Task 2: The words and the drawing

**Files:**
- Modify: `src/lib/calendar-view/zman-words.ts` (`fastName`, `zmanLineName`), `messages/{en,he,ru}.json` (`calendarHome.zmanimList.fastBegins` / `fastEnds`)
- Modify: `components/app-ui/ZmanimRows.tsx` (second line; `fastOnly` prop), `src/lib/calendar-view/zmanim-sheet-css.ts` (the second line in the accent, mirroring `is-key`)
- Modify: `app/[locale]/(app)/dashboard/HomeHeader.tsx` (`ZmanLine` and the line's words through `zmanLineName`; `is-key` also for a marked row)
- Test: `scripts/smoke-fast-times.ts` (section "words"), `scripts/smoke-zmanim-sheet.ts`

**Interfaces:**
- Consumes: `ZmanimListRow.fast` (Task 1).
- Produces: `fastName(t: ZmanWordsT, fast: 'begins' | 'ends'): string`; `zmanLineName(t: ZmanWordsT, row: ZmanimListRow): string` (the fast's name for a marked row, else `zmanRowName`); `ZmanimRows` prop `fastOnly?: boolean` (a marked row named by the fast alone, no second line).

- [ ] **Step 1: Failing tests:** `fastName` in en/he/ru gives the Global Constraints' words; `zmanLineName` of a marked `TZEIT_LECHUMRA` row is "צאת הצום", of an unmarked one its `zmanRowName`; `renderToStaticMarkup(ZmanimRows)` of a marked list holds the row's own name and a `ch-zl-fast` line "צאת הצום" inside the same `li`, one time; with `fastOnly` the `li` holds "צאת הצום" and not the twin's name; an unmarked list renders byte-identical to before.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `smoke-fast-times.ts`, `smoke-zmanim-sheet.ts` and the header smoke that renders `ZmanLine` (grep `scripts/` for `HomeHeader`) → PASS.
- [ ] **Step 5: Commit** `feat(home): the sun sheet and the header name a fast on its row`.

### Task 3: Public pages and the API

**Files:**
- Modify: `src/site/zmanim/city-view.ts` (`MonthEntry.fast: ZmanimListRow[]`: the day list's marked rows), `components/site/zmanim/MonthList.tsx` (render them with `ZmanimRows` `fastOnly`; `dashed` counts them)
- Modify: `src/services/zmanim/api-view.ts` (`rowJson` adds `fast` and `fastName` on a marked row), `docs/api/jewish-times-v1.md`, `docs/superpowers/specs/2026-10-30-public-zmanim-design.md` (the "fast times are left out" lines point to the new spec)
- Test: `scripts/smoke-zmanim-public-view.ts`, `scripts/smoke-api-v1.ts`

- [ ] **Step 1: Failing tests:** the December 2026 month view's 2026-12-20 entry has `fast` = the `ALOT` and `TZEIT_LECHUMRA` rows, both marked; 2025-08-02's entry has `shabbat.rows` with no `fast` property and `fast` = `[SHKIA]` (Review Focus 5); `/api/v1/day` for Harish 2026-12-20 (lang en) has the `TZEIT_LECHUMRA` row with `fast: "ends"`, `fastName: "Fast ends"`, and 2026-12-21's rows have no `fast` field; `/api/v1/shabbat` over 2025-08-01..03 has no `fast` field.
- [ ] **Step 2: Run; expect FAIL** on `fast`.
- [ ] **Step 3: Implement**; edit the two docs.
- [ ] **Step 4: Run** both smokes and `smoke-zmanim-pages.ts`, `smoke-zmanim-api.ts` → PASS.
- [ ] **Step 5: Commit** `feat(site): the month list and the API give each fast its times`.

### Task 4: The summary

**Files:**
- Create: `src/services/zmanim/fast-note.ts` (`fastNote`, pure)
- Modify: `src/services/zmanim/reminder-clock.ts` (`fastTimesFor`: the person's `zmanClockFor` clock, `clock.instant(day, { zman: <the set's fast pointer>, offsetMin: 0 })`, so the summary times a fast only through the clock)
- Modify: `src/services/hebrew-holidays.ts` (`getHolidaysForDate(date, language, timezone, fastNote?: string)`: the `kind === 'fast'` title becomes `${title} (${fastNote})`)
- Modify: `src/services/telegram/summary.ts` (`fastTimesFor(user, zone, summaryDay)` → `fastNote` in `userContext`), `src/services/claude.ts` (`SummaryUserContext.fastNote?: string`, passed to `getHolidaysForDate`)
- Modify: `messages/{en,he,ru}.json` `bot.fastTimes.{both,begins,ends}` with `{begins}`/`{ends}`: en "the fast begins at {begins} and ends at {ends}" / "the fast begins at {begins}" / "the fast ends at {ends}"; he "הצום מתחיל ב-{begins} ומסתיים ב-{ends}" / "הצום מתחיל ב-{begins}" / "הצום מסתיים ב-{ends}"; ru "пост начинается в {begins} и заканчивается в {ends}" / "пост начинается в {begins}" / "пост заканчивается в {ends}" (NBSP after «в», as the repo's Russian copy does)
- No prompt change (spec: a rule only if the model drops the times); the voice show reads the summary text, so its golden stays.
- Test: `scripts/smoke-fast-times.ts` (section "summary"), `scripts/smoke-summary-prompt-parity.ts`

**Interfaces:**
- Consumes: `fastKindOn`, `fastZmanim`, `FastTimes` (Task 1).
- Produces: `fastTimesFor(user: ZmanUser, zone: string, day: string): Promise<FastTimes | null>`; `fastNote(words: { both: string; begins: string; ends: string }, fast: FastTimes, zone: string, daily: boolean): string | null` (HH:MM 24 h in `zone`; a null time drops its half; both null → null).

- [ ] **Step 1: Failing tests:** `fastNote` for `daytime` daily → ends only; tomorrow → both; `tishaBavEve` → begins; `tishaBav` → ends; `getHolidaysForDate` with a note on 2026-12-20 gives "עשרה בטבת (הצום מסתיים ב-16:58)" and leaves other holidays' titles as they are; `fastTimesFor` for a Sephardi user at the Harish point equals the day list's `FAST_*` instants; the parity smoke: every fixture prompt unchanged.
- [ ] **Step 2: Run; expect FAIL.**
- [ ] **Step 3: Implement.** No place → no note and one line `[fast-times] user <id>: no place; the summary names the fast without times`.
- [ ] **Step 4: Run** `smoke-fast-times.ts` and `smoke-summary-prompt-parity.ts` under the three clocks, plus `smoke-summary-seam.ts`, `smoke-no-personal-logs.ts`, `smoke-pause.ts` → PASS.
- [ ] **Step 5: Commit** `feat(summary): a fast day's summary gives the fast's times`.

### Task 5: Rules, docs and the gate

**Files:**
- Modify: `CLAUDE.md` (one sentence in the zmanim rule: a fast's times are the set's own zmanim by its `fast` pointer, marked on their rows by `zmanDayForPlace` and read by the summary through `fastTimesFor`'s clock; never a row or a count of their own)
- Modify: `docs/superpowers/specs/2026-12-20-fast-times-design.md` (golden line: Zmanei Yosef's 16:57 came from its current-location mode at the home's own height, 114 m; our town rule counts from Harish's highest ground, 270 m)
- Delete: this plan file (it ships with the work)
- Modify: memory `project_zmanim.md` (the ruling and the Harish height finding)

- [ ] **Step 1:** Edit CLAUDE.md, the spec and memory; delete the plan.
- [ ] **Step 2:** `bash scripts/ci-smokes.sh` → all files pass; `npx tsc --noEmit` clean; `npx eslint` on changed files clean.
- [ ] **Step 3: Commit** `docs: fast times in CLAUDE.md`, then the CI mirror on a fresh clone and push (owner's standing rule).
