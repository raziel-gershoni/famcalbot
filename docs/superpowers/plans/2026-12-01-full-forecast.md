# Full Forecast Sheet Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tapping the home header's short weather opens a sheet with the full MET forecast (now, every hourly step, 9 days with their steps, sharav and dust warnings), and the header shows today's and tomorrow's warnings under its days.

**Architecture:**
- `GET /api/home-weather` grows its one answer: the current extras, 9 days, every step from now, and warnings. The route reads `fetchAirQuality` beside `fetchWeather`.
- The server words everything that has a server-side single source: conditions, rain, wind direction.
- The client words the rest from `messages/*.json` and draws a new `ForecastSheet` on the app's `BottomSheet`.
- The home holds the answer with the time it arrived. Opening the sheet re-asks in the background when that is over 15 minutes old.

**Tech Stack:** Next.js 16, React, next-intl, lucide-react, tsx smokes on `scripts/lib/fake-dom.ts`.

**Spec:** `docs/superpowers/specs/2026-12-01-full-forecast-design.md`

## Global Constraints

- Weather comes from MET only (`fetchWeather`); dust only through `fetchAirQuality`. No other provider.
- The answer holds the place only in `place`, with no coordinates. No console line, Sentry field or tag holds the place, the coordinates or a grid cell.
- Wall-time rules (CLAUDE.md):
  - an hour label is the wall text's `.slice(11, 16)`, and a day is `.slice(0, 10)`;
  - logic uses `instantToWallTime`;
  - nothing calls `Date` local-field setters or getters;
  - a plain date's weekday is read as the UTC day it names (`formatForecastWeekday`, `formatWeekdayLong`).
- A `'use client'` file and `src/lib/calendar-view/*` never import `src/services/*`.
- Every string is in `messages/{en,he,ru}.json` under `calendarHome`.
  - Hebrew is gender-neutral (plural imperative).
  - Russian is formal, with U+00A0 before "—" and after one-letter words.
  - It reads as natively written in each language.
- Icons are lucide only, with no emoji. CSS has no `:hover`, no font under 11 px, logical properties only, and no colour literal (tokens only).
- No timeout, retry loop or sleep of our own around any call.
- Rain is worded only by `src/services/weather/rain.ts`. A day's phrase is `rainPhrase`, and a step's amount is `formatRainAmount`.
- The header's look is unchanged except that the block becomes a button and gains the warning lines.
- Never `npm run build`. Smokes run with the fake env (`scripts/ci-smokes.sh`'s variables).

## Review Focus

1. **A day where MET's hourly run ends mid-day.** Its steps mix 1-hour steps and a block cut short. They are listed in order, and the block shows its own low and high. → Task 1 b2, Task 3 s3.
2. **A sheet opened long after the home loaded.** Steps already over never show. A stale answer re-asks once, and a failed re-ask keeps the held one. → Task 2 v1, Task 4 h4.
3. **Hebrew RTL.**
   - The sideways rows start at the right edge.
   - Times and temperatures sit inside `<bdi dir="ltr">`.
   - The header's warning wraps inside the side column without widening it.

   → Task 3 s2, Task 4 h2.
4. **A dust read that fails or throws.** The answer still carries the forecast and any sharav, and the failure is logged with no place. → Task 1 b4.
5. **Edge cases:**
   - a day with no sunrise or sunset (`''`) counts as day for the night rule;
   - steps after the last of the 9 days are not sent;
   - the night rule gives the same result under three process zones.

   → Task 1 b2, b3.

---

### Task 1: The answer (server, shape, validator, header reads the new shape)

**Files:**
- Modify: `src/types.ts:213-223` (`WeatherData.hourly`)
- Modify: `src/services/weather/forecast.ts:280-330` (`mapMetForecast` fills the new arrays)
- Modify: `src/services/weather/weather-icons.tsx:201` (`weatherIconName` night flag, `WeatherIconName` union)
- Modify: `src/services/weather/home-weather.ts` (whole builder)
- Modify: `app/api/home-weather/route.ts` (dust beside the forecast)
- Modify: `src/lib/calendar-view/home-weather.ts` (shape, `isHomeWeather`, `HOME_WEATHER_MAX_DAYS`)
- Modify: `app/[locale]/(app)/dashboard/HomeHeader.tsx` (`WeatherBlock` reads `days[0]` and `days.slice(1, 5)`; the icon map gains `moon: Moon`, `cloudMoon: CloudMoon`)
- Test: `scripts/smoke-home-weather.ts`, `scripts/smoke-met-weather.ts`

**Interfaces:**
- Produces, `src/types.ts`: `WeatherData.hourly` gains required parallel arrays, filled by `mapMetForecast`:
  - `at: number[]`: the start instant in epoch ms;
  - `hours: number[]`: the step's `hours`;
  - `max: (number | null)[]` and `min: (number | null)[]`: a block's `max`/`min`, rounded to 1 decimal, and null for an hourly step.
- Produces: `weatherIconName(code: number, night?: boolean): WeatherIconName`.
  - With `night`: code 0 → `'moon'`, codes 1–3 → `'cloudMoon'`, every other code unchanged.
  - The union gains `'moon' | 'cloudMoon'`.
- Produces, `src/lib/calendar-view/home-weather.ts` (client-safe):

```ts
export interface HomeWeatherStep {
  at: number;            // start instant, epoch ms
  time: string;          // 'yyyy-MM-ddTHH:mm' at the place
  hours: number;         // 1, or a block's length (up to 6)
  temp: number;          // whole degrees
  low: number | null;    // a block's lowest, whole degrees; null for an hourly step
  high: number | null;   // a block's highest
  rain: string | null;   // formatRainAmount when the mm rounds above 0, else null
  icon: string;          // weatherIconName(code, night)
  condition: string;     // describeWeather
}
export interface HomeWeatherDay {
  date: string;          // yyyy-MM-dd at the place
  low: number; high: number;
  icon: string; condition: string;      // the day's code, never a night icon
  rain: string | null;   // rainPhrase when hasRain, else null
  sunrise: string; sunset: string;      // 'HH:mm', '' when none
  uvMax: number | null;  // whole; null where MET gave none
  windMax: number;       // km/h, whole
  windDir: string;       // getWindDirectionLabel(windDirection, language)
  humidity: number;      // %, whole
}
export interface HomeWeatherWarning {
  kind: 'sharav' | 'dust';
  date: string;
  severity: 'mild' | 'moderate' | 'severe';
  high: number | null;   // sharav's tempMax; null for dust
  until: number | null;  // end hour 0–23 at the place (sharavBreakHour / clearingHour)
}
export interface HomeWeather {
  place: string;
  now: number; feelsLike: number; humidity: number;
  wind: number; windDir: string;
  uv: number | null;     // whole
  days: HomeWeatherDay[];        // today first, 1..HOME_WEATHER_MAX_DAYS (9)
  steps: HomeWeatherStep[];      // from the step holding the server's now, through the last day in `days`
  warnings: HomeWeatherWarning[];// in date order, sharav before dust on a date
}
export const HOME_WEATHER_MAX_DAYS = 9;
export const HEADER_DAYS = 4;    // the header shows days[1..4]
```

- Produces, `src/services/weather/home-weather.ts`: `homeWeatherOf(weather: WeatherData, t: BotMessages, place: string, o: { zone: string; language: string; air: AirQualityData | null; now: Date }): HomeWeather`.
  - A step is night when its middle (`at + hours × 30 min`, read through `instantToWallTime(…, zone)`) is before its date's sunrise or at or after its sunset. A date with `''` counts as day.
  - Steps that ended at or before `now` are dropped, and so are steps whose date is not in `days`.
  - Warnings come from `detectSharav(weather)` and `detectDustStorm(o.air)`, kept for dates in `days`.

- [ ] **Step 1 (b1–b4): Write the failing checks in `scripts/smoke-home-weather.ts`.** Rewrite a and b for the new shape:
  - **b1:** `homeWeatherOf` on a 9-day fixture keeps exactly the keys above. Today is `days[0]`, there are at most 9 days, and every number is a whole degree (never `-0`).
  - **b2:** the steps start at the one holding `now`.
    - A fixture whose hourly run ends at 14:00 on day 2 gives hourly steps until then. After them comes a block of 4 hours (to 18:00 when the next step is 18:00) whose low and high are set, then 6-hour blocks.
    - No step dated after the last day is sent.
    - `rain` is null at 0.04 mm and `'0.4 mm'`/`'0,4 мм'` at 0.4 mm.
  - **b3:** the night rule.
    - A clear step at 22:00 with sunset 16:45 gives `'moon'`, and a partly cloudy one gives `'cloudMoon'`.
    - The same at 12:00 gives `'sun'`/`'cloudSun'`, and rain at night keeps `'cloudRain'`.
    - A date with `sunrise: ''` gives day.
    - The same result holds under process TZ=UTC, Asia/Jerusalem and America/New_York (rerun the check in child processes, as check e does).
  - **b4:** the route.
    - It asks `fetchAirQuality(place, zone)` beside the forecast.
    - A fake sharav (by fixture temperatures) and a fake dust series produce warnings with `until` set.
    - A dust fake that returns null gives no dust warning, and one that throws still answers 200 with the forecast. That console line holds no place, coordinates or error message.
    - The JSON holds the place only in `place`, and no coordinates.

  Also in `scripts/smoke-met-weather.ts`: the mapped `hourly.at`, `hours`, `max`, `min` align with `time` for one hourly and one 6-hour step.
- [ ] **Step 2:** Run `npx tsx scripts/smoke-home-weather.ts` and `npx tsx scripts/smoke-met-weather.ts` with the fake env. Expected: the new checks FAIL.
- [ ] **Step 3:** Implement the interfaces above.
  - The route keeps its auth, its errors and its privacy wording.
  - Dust goes through `fetchAirQuality(...).catch(err => { log '[home-weather] dust: <name>'; return null; })`.
  - The header reads today from `days[0]` and its strip from `days.slice(1, 1 + HEADER_DAYS)`. Its look is unchanged.
  - `isHomeWeather` checks every field's type, requires 1–9 days, and checks the warning kinds and severities. A malformed answer reads `failed`.
- [ ] **Step 4:** Rerun both smokes, plus `npx tsc --noEmit`. Expected: PASS, with the old c, d and e checks still green after their fixtures are updated to the new shape.
- [ ] **Step 5:** Commit: `feat(weather): the home's weather answer carries the full forecast and its warnings`.

### Task 2: The sheet's view helpers and words

**Files:**
- Create: `src/lib/calendar-view/forecast-view.ts` (pure, client-safe)
- Modify: `messages/en.json`, `messages/he.json`, `messages/ru.json` (`calendarHome.forecast.*`)
- Test: `scripts/smoke-forecast-sheet.ts` (new; pure part)

**Interfaces:**
- Consumes: Task 1's types.
- Produces:
  - `liveSteps(steps: HomeWeatherStep[], nowMs: number): HomeWeatherStep[]`: drops steps whose `at + hours × 3 600 000 <= nowMs`.
  - `hourRow(steps: HomeWeatherStep[]): HomeWeatherStep[]`: the leading run of `hours === 1` steps.
  - `stepsOfDay(steps: HomeWeatherStep[], date: string): HomeWeatherStep[]`.
  - `nearWarnings(weather: HomeWeather): HomeWeatherWarning[]`: at most one per kind, the earliest on `days[0]` or `days[1]`, sharav first.
  - `isStale(receivedAt: number, nowMs: number): boolean`: true over 15 × 60 000 ms.
  - `untilLabel(hour: number): string`: `'HH:00'`.
- Produces, the messages under `calendarHome.forecast`:
  - `title`: "Weather";
  - `open`: the button's addition, "Opens the full forecast";
  - `feelsLike`, `wind` ({speed} km/h {dir}), `humidity`, `uv`, `sunrise`, `sunset`;
  - `hourRowLabel`, `daysLabel`, `today`, `tomorrow`;
  - `hazard`: an ICU select on kind × severity giving a capitalised phrase, with gender agreement in he and ru: "Severe sharav", "Mild dust storm", "שרב כבד", "סופת אבק קלה", "Сильный шарав", "Слабая пылевая буря";
  - `warningToday`: "{hazard} today", and `warningTomorrow`;
  - `warningUntil`: "{warning}, until {time}", and `warningHigh`: "{warning} ({high}°)";
  - `stepLabel` for readers: "{time}: {condition}, {temp}°", plus the rain when any;
  - `dayOpen` and `dayClose` for the day row's button state.

- [ ] **Step 1 (v1–v3):** Write the failing pure checks.
  - **v1:** `liveSteps` drops a step ending exactly at now, and keeps the step holding now and a block that started 2 hours ago with 6 hours.
  - **v2:** `hourRow` stops at the first block. `stepsOfDay` keeps order. `nearWarnings` picks today's sharav over tomorrow's and gives dust its own line.
  - **v3:** every `calendarHome.forecast` key exists in all three files with the same ICU arguments. In ru, NBSP follows each one-letter word.
- [ ] **Step 2:** Run `npx tsx scripts/smoke-forecast-sheet.ts`. Expected: FAIL (the module is missing).
- [ ] **Step 3:** Implement the helpers and write the copy, natively in each language.
- [ ] **Step 4:** Rerun. Expected: v1–v3 PASS.
- [ ] **Step 5:** Commit: `feat(weather): the forecast sheet's view helpers and words`.

### Task 3: ForecastSheet

**Files:**
- Create: `app/[locale]/(app)/dashboard/ForecastSheet.tsx`
- Create: `src/lib/calendar-view/forecast-sheet-css.ts` (re-exported by the sheet, as `ZMANIM_SHEET_CSS` is)
- Create: `app/[locale]/(app)/dashboard/weather-icons.ts`: the lucide map `WEATHER_ICONS: Record<string, LucideIcon>`, moved out of HomeHeader. The header imports it, and smoke c's union check reads it.
- Test: `scripts/smoke-forecast-sheet.ts` (render part, real React on fake-dom, en, he, ru)

**Interfaces:**
- Consumes: Task 1's types and Task 2's helpers and keys.
- Produces: `ForecastSheet({ weather, locale, nowMs, onClose }: { weather: HomeWeather; locale: string; nowMs: number; onClose: () => void })`.

- [ ] **Step 1 (s1–s4):** Write the failing render checks.
  - **s1:** the `BottomSheet` dialog is labelled "Weather", has the place under the heading, and carries the `card` prop. The now block shows the temperature, condition, feels like, wind with direction, humidity, UV (absent when `uv` is null), and today's sunrise and sunset.
  - **s2:** the hour row lists `hourRow(liveSteps(...))` in order. The first step's time is the step holding `nowMs`. Each time sits in `<bdi dir="ltr">`, and the weekday appears at the first step of each new date. Rain shows only where `rain` is set. In he, the row has `dir="rtl"` scrolling from its start edge.
  - **s3:** the 9 day rows each show the weekday (today's reads "Today"), icon, rain phrase when set, and `low°–high°`.
    - Tapping a row (a button with `aria-expanded`) opens its steps: hourly ones, then blocks shown with `low°–high°`. It also opens sunrise and sunset, UV when set, `windMax` with `windDir`, and humidity.
    - Tapping again closes it, and only one day is open at a time.
    - A day whose warnings are not today's or tomorrow's shows them inside its row, as "{hazard}" plus until when set. *(Ruling: later days' warnings live in their own day row, which already names the day, instead of a top line naming weekdays. This avoids weekday case forms in Russian.)*
  - **s4:**
    - Warnings at the top, from `nearWarnings`: `warningToday`/`warningTomorrow`, plus `warningUntil` when `until` is set and `warningHigh` for sharav. Flame is used for sharav and Wind for dust.
    - None of these appear when `warnings` is empty.
    - The CSS: nothing under 11 px, logical properties only, no `:hover`, no colour literal (the zmanim sheet smoke's CSS checks, reused through `scripts/lib/css-lint.ts`).
- [ ] **Step 2:** Run. Expected: s1–s4 FAIL.
- [ ] **Step 3:** Implement with the frontend-design skill.
  - Mirror the sun sheet's tokens: `ch-sheet-heading` and the `ch-zl-*` rhythm.
  - Each sideways row is `overflow-x: auto` with `scroll-snap-type: inline proximity`, no page overflow, and touch columns at least 44 px wide.
- [ ] **Step 4:** Rerun the sheet smoke, the zmanim sheet smoke and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(weather): the full forecast sheet`.

### Task 4: The header button, the warning lines and the home's wiring

**Files:**
- Modify: `app/[locale]/(app)/dashboard/HomeHeader.tsx`
  - The `WeatherBlock` is a `<button>` when `onWeather` is given (props `onWeather?: () => void`, `weatherOpen?: boolean`).
  - Its label is the block's existing label plus the warnings and `forecast.open`, with `aria-haspopup="dialog"` and `aria-expanded`.
  - It gains warning lines under the days row: one per `nearWarnings` entry, with its lucide icon in `var(--ch-accent)` and the text in the block's muted style, no background and no border.
- Modify: `app/[locale]/(app)/dashboard/home-shell.ts` (the button reset, a 44 px minimum height, focus-visible; the warning lines wrap inside the column; hidden in the Month one-line header and the short landscape header like the days)
- Modify: `app/[locale]/(app)/dashboard/CalendarHome.tsx`
  - The `sheet` union gains `'forecast'`.
  - The `weatherAt` state is the ms when the held answer arrived.
  - On open, `isStale(weatherAt, Date.now())` sends `deps.weather.load` in the background. An ok answer replaces `weather` and `weatherAt`. A failure logs `console.warn('[home-weather] re-ask failed', status)` and keeps the held answer.
  - It renders `<ForecastSheet>` with the live `weather` and the open time as `nowMs`.
- Test: `scripts/smoke-home-weather.ts` (c), `scripts/smoke-calendar-home-render.ts` (#126y, #126z)

- [ ] **Step 1 (h1–h4):** Write the failing checks.
  - **h1 (smoke c):** with `onWeather` the block is one button with the full label. Without it, it is still the `role="img"` block. The ghost is never a button.
  - **h2 (smoke c):** a sharav today plus dust tomorrow give two lines in that order, in each language, with the Flame and Wind icons. With no warnings there are no lines. In he, the line stays inside the column: the CSS keeps `inline-size: 0; min-inline-size: 100%` on the block, and the line's text wraps.
  - **h3 (#126y):** tapping the block opens the forecast sheet (`aria-expanded` true), and Close closes it.
  - **h4 (#126z):**
    - An answer under 15 minutes old opens with no new request.
    - After 16 minutes (a fake clock) the open sends one request. Its new temperature reaches both the sheet and the header.
    - A failed re-ask keeps the old answer and logs the warning.
- [ ] **Step 2:** Run both smokes. Expected: h1–h4 FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Rerun both smokes, `scripts/smoke-zmanim-sheet.ts` (the header-room check) and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(weather): the header's weather opens the full forecast and names today's and tomorrow's warnings`.

### Task 5: Docs and the gate

**Files:**
- Modify: `CLAUDE.md`, the weather bullet. The header's forecast answer now carries the 9 days, the steps from now and the warnings, and the route reads `fetchAirQuality` beside `fetchWeather`. Keep the privacy words.
- Modify: the spec's §Decided, with Task 3's ruling on where later days' warnings appear.
- Delete this plan file once shipped.

- [ ] **Step 1:** Edit the docs.
- [ ] **Step 2:** Commit, then run the CI mirror on a fresh clone. Expected: lint 0, tsc 0, every smoke passes, and `next build` 0.
- [ ] **Step 3:** Final whole-branch review by a fresh reviewer on the most capable model. Fix every valid finding, each RED→GREEN, then rerun the mirror.
- [ ] **Step 4:** Push to main, run wait-deploy, and notify the owner.
