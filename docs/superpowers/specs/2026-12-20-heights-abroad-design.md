# Heights abroad: the Sephardi times count from the town's height outside Israel too

Owner, 2026-12-20. Approved direction: option B ("ok"), after the sample check and the FABDEM comparison below.

## 1. Why

The Sephardi set follows Zmanei Yosef (ZY). We assumed ZY counts from sea level abroad, so the set uses a height in Israel
only (`frame: { kind: 'horizon', elevation: 'israel' }`, `sets.ts`; `compute.ts` reads it with `inIsrael`). The owner's
check proved otherwise: ZY with New York chosen gives צאת תענית 16:48 on 2026-12-20 with "times by height" on (New York at
11 m) and 16:47 with it off. We give 16:47, because we count abroad from sea level. Every Sephardi time abroad that hangs
on sunrise or sunset is off by the same seconds, up to minutes in high towns (Johannesburg 1,753 m, Denver 1,609 m).

## 2. Goals, non-goals, anti-goals

Goals:
- A Sephardi person abroad gets their times from their town's height, as a person in Israel does.
- The 84 public cities abroad (`src/site/cities.ts`, `elevationM: null` today) get heights, by the same rule and the same
  code, so a city's page and a person who typed that city get the same times.

Non-goals:
- Israel: rule and data unchanged (the highest of 25 points within 3 km, from the stored map, `highestHeight`).
- Ashkenazi (sea level) and Chabad (an angle): unchanged; they read no height.
- The public API's raw coordinates abroad stay at sea level: a height there would be an outside lookup per request, which
  the API may not make (`docs/superpowers/specs/2026-11-07-zmanim-api-design.md`). Its city slugs get the new heights.
- A manual height in Settings (ZY has one): not asked for.
- The place lookup that takes a river for "Днепр"/"Dnipro" (the first Nominatim hit, no settlement filter) and its 3 s
  cut with no retry: existing faults found on the way, a separate fix.
- Google's elevation API (may not be stored; paid), Open-Meteo's API (no commercial use), FABDEM (non-commercial licence).

Anti-goals: a height that blocks saving a place; a place name, coordinates or a Wikidata id in a log or Sentry; an outside
call on the hot paths (summaries, reminders, pages, the API): heights are looked up only when a place is saved or filled.

## 3. What the research found (2026-12-20)

- MET Norway's height is a 1 km model ("may be incorrect in hilly terrain", its docs) at our point rounded to ~1 km: dropped.
- Open-Meteo's elevation is the same Copernicus GLO-90 map we store for Israel (checked to the metre: New York 51 m,
  London 23, Paris 43, Moscow 151). GLO-90 is a surface model: buildings and trees count.
- FABDEM (GLO-30 with buildings and trees removed) is only 1-13 m lower at city points and Israeli grids (Tel Aviv 65 -> 57 m,
  about 6 s of sunset) and still reads 27-39 m in lower Manhattan. Buildings are a small part of the gap; where the height is
  taken (an official reference point vs a map pixel) is most of it.
- Official heights (sample of 116 places: the 84 cities and 32 typed the way people type them): OpenStreetMap's `ele` on 54,
  Wikidata's elevation (P2044) on 100, either on 101 of the 115 found; 78 of 83 cities, 23 of 32 typed places (suburbs and
  neighbourhoods have none: Golders Green, Stamford Hill, Thornhill, Côte Saint-Luc, Passaic, Zelenograd). The two sources
  differ by over 15 m on 10 of the 45 that have both (Washington 7 vs 72, Boston 13 vs 43). New York: OSM 10, Wikidata 25;
  both give 16:48, as ZY.
- Halacha: "the highest point" is read as the ground, not buildings (ZY's own option is "topography"; the one ruling found on
  buildings puts upper floors at the ground's times). The Baal HaTanya may count buildings; Chabad's set reads no height.
- Size of an error: at New York in December, sunset moves about 12 s x the square root of the height in metres
  (11 m: 39 s, 51 m: 84 s). Source disagreements are mostly under half a minute, a minute at worst in the sample.

## 4. Approaches considered

- A. The map everywhere (Israel's rule abroad): one rule and source, no new credit; reads rooftops in dense centres
  (New York 51 m: 16:49, a minute after ZY).
- **B. The town's official height, the map where it has none (chosen).** Matches ZY in New York; official heights are ground
  heights at a reference point, which is also what ZY's New York looks like. Costs: two sources that sometimes disagree,
  suburbs falling back to the map, two new outside parties (section 7).
- C. MET's height: coarse, dropped. Google, Open-Meteo's API, FABDEM: ruled out above.

## 5. The rule

For a place whose zone is not Israel's (`inIsrael` false) and not null:
1. OpenStreetMap's `ele` of the object Nominatim found (in the answer itself, with `extratags=1`), when it reads as metres:
   a plain number or a number followed by `m`. Anything else (feet, ranges, text) is skipped.
2. Else Wikidata's elevation above sea level (P2044) of the object's `wikidata` tag: the preferred-rank statement, else the
   first normal-rank one; metres as they are, feet times 0.3048; any other unit is skipped.
3. Else the Copernicus GLO-90 height at the town's own point (one pixel, not the 25-point grid), read from the public
   bucket `copernicus-dem-90m` (the tile scheme of `scripts/lib/glo90.ts`, extended to south and west); a tile that does not
   exist (404, all sea) is no height.
4. Else none (null): sea level, as today.

A value outside -500..9000 m is treated as absent at its step. Rounded to whole metres. 0 is a height (a known sea-level
town), not none. Negative values are stored as they are; `compute.ts` already counts below sea level as sea level.

Steps 1 and 2 read the one Nominatim search `resolveLocation` already makes (`src/lib/timezone.ts`): it adds
`extratags=1` and its result gains optional `ele` and `wikidata` fields; no second Nominatim call. A missing tile in step 3
is the bucket's 404 (as `scripts/lib/glo90.ts` already reads N33 E034); any other refusal is a failure.

Where it runs: the place's height is looked up only in `saveUserPlace` (the one writer; the lazy fill and the retry go
through it) and in the one-off city script. Israel keeps `highestHeight` over the grid. Every person abroad gets a height
whatever their community (it is the place's, and the community can change), as Israel does today.

`compute.ts`: the Sephardi frame uses the place's height everywhere (`elevation: 'israel'` becomes a value meaning "the
place's height"; Ashkenazi stays `'never'`). Everything that today gates a height on `inIsrael` follows: the city page's
shown height (`city-view.ts` `heightM`: Sephardi with a height, any country), the pause windows' shorter cache while a
height is missing (`pause-windows.ts`), the place fill's `noIsraeliZone` and `retryMissingElevation` (abroad places with no
height are filled and retried at most once an hour, like Israel's).

The fill (calls made in the spec, not the owner's):
- It goes through `saveUserPlace`, as Israel's retry does today: the place is looked up again and its coordinates are
  written with the height (one writer, one path). The same text gives the same first hit, so a person's point stays.
- Background fills abroad run one at a time, at least 1 s apart (Nominatim's usage policy is one request a second); a
  person's own save in Settings is not queued.
- Only a failed step (no answer, a 5xx) is retried, at most once an hour. A lookup where every step answered and none gave
  a height (no official height and a sea pixel or missing tile) is not retried in that process.

## 6. Cities

`scripts/build-city-heights.ts` also fills the rows abroad, run once on a developer machine, its diff to `cities.ts`
committed: it finds each town as it does for Israeli rows (Nominatim's settlement search near the GeoNames point, one
request a second), then calls the same function as the app (section 5) on what it found. A row keeps where its height came
from (`heightSource: 'osm' | 'wikidata' | 'copernicus'`; Israeli rows `'copernicus'`), for the credits.

## 7. Credits and the Privacy Policy

- Zmanim pages (`zmanimSite.sources`, three languages): the OSM line covers heights too ("Town outlines and some heights:
  © OpenStreetMap contributors"), a Wikidata line where a page's height came from it (CC0, no credit required; named for
  honesty), the Copernicus notice where it came from the map. Each page shows only the lines its own height used.
- API credits (`credits.ts`): by the city row's `heightSource`: `copernicus-dem` (as today), `openstreetmap` with a heights
  text, or none for Wikidata. Only city rows carry `heightSource`; raw coordinates are unchanged (Israel's point height keeps
  the Copernicus credit, abroad they have no height and no height credit).
- `NOTICE`: the city table's heights from OSM (ODbL) and Wikidata (CC0).
- **Privacy Policy (owner's word needed, three languages, a new `LEGAL_UPDATED`):** two new parties get something derived
  from a person's place. Wikidata (the Wikimedia Foundation): the town's Wikidata id, to read its official height. Amazon
  Web Services: which square of about 100 km of the public height map holds the town, to read its height. The processors
  list gains both, and "OpenStreetMap and MET Norway get only what's listed above" names them too. The keep-section line
  ("we look up that place's map position and height") already covers the height.

## 8. Outside calls

Wikidata and the bucket go through `fetchAndReadWithRetry` / `fetchWithRetry` (`src/utils/fetch-retry.ts`), with no
timeout of our own. `geotiff` moves from devDependencies to dependencies, server only (never a `'use client'` file), read
through a client that uses the retry loop; nothing is kept between lookups (no tile cache: saves are rare and the heap is
capped at 256 MB). A failure at a step is logged by kind and the next step is tried; the place is always saved.

## 9. Logs

One line per save, extended: `[zmanim] place saved for user <id>: zone <zone>, height <n> m from osm|wikidata|map, or
none`. No place name, coordinates or Wikidata id anywhere (the id names the town). Failures: `captureError` under
`zmanim-elevation` with the step and the status.

## 10. Tests (smokes, fake env, no real network)

- The rule: OSM `ele` forms (plain, `m`, feet, text), Wikidata ranks and units, the range bound, each fallback step, a
  failure at each step moving on, a 404 tile as none; south and west tile names.
- `compute.ts`: New York Sephardi at 25 m gives the fast's end 16:48 on 2026-12-20 (`smoke-fast-times.ts`, today pinned
  16:47 at sea level), Ashkenazi abroad unchanged, Israel unchanged.
- The fill: a person abroad with coordinates and no height is filled once, retried at most hourly after a failure.
- `cities.ts`: every row has a height or a reason; `heightSource` set; the API's credits follow it.
- Logs: the existing no-personal-logs and no-place-in-logs scanners cover the new module.

## 11. Rollout

No migration (`User.elevationM` exists). People abroad are filled lazily, each when their times are next counted, one
Nominatim lookup each, as Israel's fill does. Their Sephardi times move by seconds, a minute or two in high towns; no notice.

## 12. Left to the builder

The module's name and shape; how the frame value is renamed; the geotiff client wiring; the exact credit and policy wording
(drafted for the owner's approval with the plan).
