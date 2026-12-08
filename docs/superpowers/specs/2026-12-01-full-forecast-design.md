# The full forecast sheet

Owner, 2026-12-01: "i want a full forecast opened when clicking on short one". Invitations in FamCal are parked until this ships.

## Intent

The calendar home's header shows a short forecast at the person's saved place: the place, the temperature now, today's low and high, and up to four days after today (`WeatherBlock` in `app/[locale]/(app)/dashboard/HomeHeader.tsx`, fed by `GET /api/home-weather`). Tapping it opens the full forecast, "like every other weather app". It shows whatever MET gives: hour by hour for as long as MET does (about two and a half days), then MET's 6-hour blocks.

The owner wants "hours" and "regular stuff": weather conditions, rain and temperature. They asked for "as much hourly as possible".

## Goals

1. Tapping the header's weather opens a sheet with the full forecast, in the Mini App and on the web, in he, en and ru.
2. **Now:** the place, the temperature now, the condition, feels like, today's low and high, wind (speed and direction), humidity, UV, and today's sunrise and sunset.
3. **The hours row:** a row that scrolls sideways, running through every hourly step MET gives, starting at the step that holds the present moment. Each step shows:
   - its time (hh:mm, 24 h);
   - an icon, a night icon when it is night;
   - the temperature;
   - the rain in mm, only when it rains.

   The day's name marks the first step of each new day.
4. **9 days:** one line per day (today first) with:
   - the weekday;
   - the icon;
   - the rain: mm and the hours it rains, worded as the summaries word it (`src/services/weather/rain.ts`);
   - the low and high.

   Tapping a day opens its details under it:
   - its steps, as a sideways row like the hours row: hour by hour where MET gave hours, MET's 6-hour blocks after. A 6-hour block shows its low and high, which MET gives for the block;
   - the day's sunrise and sunset, the highest UV, the strongest wind with its direction, and the humidity.

   Tapping the day again closes it. *(The details block and the 6-hour low and high are my call.)*
5. **Warnings:** a sharav or dust storm warning at the top of the sheet, only when there is one. There is one line per kind, naming each affected day (Today, Tomorrow, then the weekday) and its severity. A sharav line also shows its high, and either line shows "until hh:00" when the end hour is known. The facts are the bot's: `detectSharav` (`src/services/weather/sharav.ts`, over the 9 days) and `detectDustStorm` (`src/services/weather/dust-storm.ts`, over the about 5 days the dust data covers). Owner: "yeah".
6. **Warnings on the home too, as part of the short forecast** (owner 2026-12-01, with a screenshot):
   - "leverage the empty space on the bottom of the forecast for this, make it a part of the forecast, not a red banner warning". The header's weather block gets one quiet line per kind under its days row, filling the space the date and zman lines leave beside it.
   - It shows only for today and tomorrow, the summaries' rule. An example: Flame icon, "Severe sharav today, until 15:00".
   - It uses the block's own text style. The icon is in the accent, like the candle lighting's time, with no background, no border and no red.
   - The line is part of the block's one button, so tapping it opens the sheet, and it is in the block's accessible name.
   - Days after tomorrow show only in the sheet. *(The wording and the today-and-tomorrow limit are my call.)*
7. **No rain chance in %:** MET gives none, so none is shown.
8. **Who gets it:** everyone with a saved place, as the header's weather is today. No plan gate.

## Non-goals

- No change to the bot's /weather, the summaries, their wording or their image.
- No new weather source. MET Norway only (`fetchWeather`), and dust only through `fetchAirQuality`. Never OpenWeather, Google or Open-Meteo's API.
- No hourly chart or graph, no radar, no map, no rain chance.
- No sheet for a place other than the saved one, and no place picker.
- No change to the header's look, apart from it becoming tappable and the warning line under the days (goal 6). No banner for the weather.

## Anti-goals (a failure even if it works)

- The header's short forecast gets slower for everyone (beyond the rare dust read below), or the sheet shows a spinner on a normal open.
- The sheet shows hours that are already over when it opens.
- A place's name or coordinates reach a log line, a Sentry field or the answer's JSON outside `place` (the CLAUDE.md weather rule; the route's existing privacy stays).
- English or robotic Hebrew or Russian: every string goes through `messages/*.json`, with gender-neutral Hebrew and formal Russian (NBSP before "—" and after one-letter words).

## Decided

**Data, one request.** The full forecast comes in the header's existing request (`GET /api/home-weather`), so the sheet opens with no wait.
- The route reads the forecast and the dust together (`Promise.all([fetchWeather(...), fetchAirQuality(...)])`, as `src/services/telegram/summary.ts` does).
- The first open in an area after each new dust run waits for a few file reads. Most opens reuse the server's dust cache. Owner accepted ("Reading dust alongside the forecast means only that open is slower").
- `fetchAirQuality` already reports its own failure and returns null. With null, there is no dust line and the rest of the answer is unchanged.
- No timeout of our own (the repo rule).

**Freshness.** The home asks for the weather once per day. A home left open for hours would hold old steps, so:
- every step carries its start instant as well as its wall-clock label. The sheet drops the steps that ended before the moment it opens;
- opening the sheet also asks the server again in the background, when the held answer arrived more than 15 minutes ago. When the answer lands it replaces the held one in the sheet and the header, with no spinner. A failed re-ask keeps the held answer, logs a console line and shows nothing. The server's caches serve the re-ask: no MET request before the stored answer's `Expires`, and dust from its per-run cache. *(My call, including the 15 minutes.)*

**Gaps in the data.** A figure MET doesn't give is left out, never shown as 0.
- MET's UV (the clear-sky index, labelled plain "UV" as the bot does) reaches about 60 hours ahead. A day with `uvIndexMax: null` shows no UV entry, and neither does a step without one. *(My call.)*
- The day's figures (low, high, rain, wind, humidity) are `mapMetForecast`'s `daily`, as the header and the summaries use them. MET's answer starts at about the present hour, so today's figures cover the rest of today.
- A step's rain is its mapped `mm`: MET's amount for the step, prorated only for a block cut short where the hourly run ends, so the steps add up to the day's total. It is formatted by `rain.ts`'s number rule and shown only when it rounds above 0. *(My call.)*
- The warnings' end hours come as numbers read from the place's wall text (`sharavBreakHour`, `clearingHour`). Sharav's is set only for today and tomorrow, and dust's only where the dust data reaches.

**Times are the place's.** Step times and day names are on the place's clock, as the header's days already are (`fetchWeather(location, zone)` with the place's zone).
- The hour label is taken from the wall text (`.slice(11, 16)`), never from a `Date` read in the browser's or server's zone (the CLAUDE.md wall-time rule; `scripts/smoke-dst.ts` scans for it).
- A day's name is the plain date read as the UTC day it names (`formatForecastWeekday`, as the header does).

**Night icons.**
- A step is night when its middle is before that day's sunrise or after its sunset (the day's `sunrise`/`sunset` from `mapMetForecast`).
- A day with no sunrise or sunset (`''`) counts as day.
- Night changes only the clear and partly cloudy icons: code 0 becomes lucide `Moon`, and codes 1 to 3 become `CloudMoon`. Every other code keeps its icon.
- The server decides night and sends the icon's name, through the one mapping in `weatherIconName` (extended with a night flag).
- The day rows keep today's mapping: the day's most severe code, never a night icon. *(My call.)*

**Wording.**
- Conditions are worded on the server by `describeWeather` in the request's language, as the header's are now.
- Everything else is worded in the client from `messages/*.json`: titles, labels, units, severity words, "until hh:00", Today and Tomorrow.
- Rain amounts and hours follow `rain.ts`'s rules: one decimal at most in the person's numerals, the unit after a no-break space, each time range isolated left to right.

**The sheet.**
- It uses the app's `BottomSheet` (`components/app-ui/BottomSheet.tsx`), which becomes a centred card on wide screens like the home's other sheets.
- It mirrors the sun sheet's (`ZmanimSheet.tsx`) structure and tokens. No new visual language, lucide icons only, no emoji, no `:hover`, nothing under 11 px, logical properties, correct RTL. The sideways rows scroll in the reading direction in Hebrew.
- Its title is "Weather", with the place under it.
- The header's weather block becomes a button with an accessible name that says it opens the full forecast. Its look and its place in the header don't change. The loading ghost is not tappable.

**Rulings made while building** (2026-12-01):
- A later day's warnings (after tomorrow) sit in that day's own row in the sheet, not in the top line naming its weekday: the row already names the day, and Russian would need the weekday's case form ("в четверг"). Today's and tomorrow's stay at the top, as in the header.
- The UV now is always within MET's UV reach (the current step), so the answer's `uv` is a number; a day's `uvMax` is null where MET gives none.
- The now block's temperature, icon and condition are the step holding the moment (with its night icon); the header keeps the answer's now and the day's icon. *Amended 2026-12-08 (owner: "make it current, add a small today conditions icon in today high/low"): the header's icon beside the temperature now is the weather now, the same step through the same rule (`nowLook` in `forecast-view.ts`), and today's icon sits small beside the low and high; the label says today's condition with the low and high, then the condition now with the temperature (once, when the two are the same: "Clear sky, from 15° to 24°. Now 22°."). After the final review: the header's temperature is the same step's, as the sheet pairs them (the answer's own before any step), and the home moves the header's clock on at the end of the step holding the moment (`nextWeatherChange`: that end or a warning's, whichever is first) and on the foreground, so a home left open keeps the weather now current from the held answer's steps, with no request.*
- After the final review: the sheet's top lists every warning today and tomorrow (today's mild sharav and tomorrow's severe one both); the header keeps one line per kind, the earlier day's.
- A warning that has ended is not shown: the server reads the dust from the place's current hour (a storm that cleared this morning is gone) and drops today's sharav once its break hour has come; the home drops today's line at its end hour (a timer), and the sheet at the moment it opens.
- A dust read that gives up stops reads for 5 minutes (null meanwhile), so an S3 outage is one report and one wait, not one per home open.
- While a new day's answer is on its way after a refetch, the open sheet keeps the held answer; the midnight reset reloads the whole home and closes its sheets, as it does the sun sheet's; an answer with no forecast closes the sheet.

**Privacy.** As now: the answer holds the place only in `place` and no coordinates. No log line, Sentry field or tag holds the place, the coordinates or a dust grid cell.

## Left to the builder

- The answer's exact shape, under one constraint: nothing sent twice. The header's four days come from the same day list the sheet uses, not from a second copy. Grow `HomeWeather` and `isHomeWeather` (`src/lib/calendar-view/home-weather.ts`) so a malformed answer still reads as `failed` and never throws.
- How the client keeps a step's instant, in epoch milliseconds or an ISO string.
- The sharav and dust lucide icons, the expanded day's layout, and the sideways rows' sizes. Use the frontend-design skill for the sheet.
- The new keys' names, under the `calendarHome` messages.
- The smokes:
  - grow `scripts/smoke-home-weather.ts` (the shape, the route with dust, the privacy checks, the button) and add a smoke for the sheet in the pattern of `scripts/smoke-zmanim-sheet.ts`;
  - pin the night rule, the dropping of past steps, the 6-hour blocks, the warnings, a failed dust read and three process zones.
