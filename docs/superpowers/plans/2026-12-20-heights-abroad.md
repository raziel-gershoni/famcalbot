# Heights abroad Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sephardi times abroad count from the town's height: OpenStreetMap's `ele`, else Wikidata's P2044, else the GLO-90 pixel at the town's point, else sea level; the 84 cities abroad get heights by the same function.

**Architecture:** One async rule, `abroadHeight` (`src/services/zmanim/abroad-height.ts`), called only by `saveUserPlace` and the one-off city script; the map step reads one pixel through `heightAtPoint` (`src/services/zmanim/world-heights.ts`, geotiff over the retry loop). `compute.ts` uses the place's height for the Sephardi frame everywhere.

**Tech Stack:** TypeScript, Next 16 server, geotiff 3 (moved to dependencies), `fetchAndReadWithRetry`, tsx smokes with module stubs.

**Spec:** `docs/superpowers/specs/2026-12-20-heights-abroad-design.md`

## Global Constraints

- No outside call in a smoke: stub `world-heights.ts` and Wikidata in every smoke that saves an abroad place.
- No place name, coordinates or Wikidata id in a console line or Sentry field.
- Wikidata and the bucket only through `fetchAndReadWithRetry`; no timeout of our own; User-Agent `MET_USER_AGENT`'s value (`ZeHayom/1.0 (+https://zehayom.app)`).
- Israel's rule, Ashkenazi and Chabad unchanged; the API's raw coordinates abroad stay null.
- Smokes run with the fake env only (`smoke1v.sh`); never `npm run build`.

## Review Focus

- An abroad save whose Wikidata call fails, then the map read succeeds: height from the map, `heightRetry` false.
- A Nominatim answer with no `extratags` (older stubs, an object with none): the chain goes to the map, never throws.
- `ele` like `"1,234"`, `"33 ft"`, `"100;120"`: skipped, never parsed as a wrong number.
- A person whose zone is Israel's by fallback but whose place is at sea: no retry loop (the old `noIsraeliZone` case).
- Two background fills started in the same tick: the second waits its 1.1 s turn; a Settings save never waits.

---

### Task 1: The rule and the map reader

**Files:** Create `src/services/zmanim/world-heights.ts`, `src/services/zmanim/abroad-height.ts`, `scripts/smoke-heights-abroad.ts`. Modify `package.json` (geotiff to dependencies), `next.config.js` (`serverExternalPackages` + `'geotiff'`), `scripts/smoke-no-open-meteo.ts` (geotiff now in dependencies).

**Interfaces (produces):**
- `heightAtPoint(point: Coordinates): Promise<number | null>`: the GLO-90 pixel's height rounded; null for a missing tile (404) or a no-data pixel; throws on any other failure. `glo90TileName(point)` handles N/S/E/W.
- `readOsmEle(raw: unknown): number | null` (plain number or `<n> m`, -500..9000), `readWikidataElevation(body: unknown, id: string): number | null` (P2044, preferred else first normal rank; metre `Q11573` or foot `Q3710` x 0.3048; -500..9000).
- `abroadHeight(found: { latitude: number; longitude: number; ele?: string | null; wikidata?: string | null }, userId: number | null): Promise<{ metres: number | null; source: 'osm' | 'wikidata' | 'copernicus' | null; failed: boolean }>`: steps in order; a step that throws is captured under `zmanim-elevation` (step and kind only) and the next is tried; `failed` is true only when no height was found and a step threw.

- [ ] Write `smoke-heights-abroad.ts`: the parsers' table (`'10'`→10, `'10 m'`→10, `'33 ft'`→null, `'1,234'`→null, `'100;120'`→null, `'9500'`→null, `'-2'`→-2), Wikidata ranks/units/bad id, tile names (`N40W074`, `S23W044`, `N00E000`), the chain with stubbed fetch (OSM wins; Wikidata when no ele; map when neither; Wikidata 500 then map → map, failed false; all fail → null, failed true; no step logs a name, coordinates or the id). Run: fails (modules missing).
- [ ] Implement both modules (geotiff `fromCustomClient` with a `BaseClient` whose `request` sends the Range header through `fetchAndReadWithRetry`, reading the body in the attempt; a 404 throws `NoTile`, read as null). Run the smoke: passes.
- [ ] Commit.

### Task 2: The place save, the fill and the frame

**Files:** Modify `src/lib/timezone.ts` (`extratags=1`; `ResolvedLocation` gains `ele` and `wikidata`, null when absent), `src/services/zmanim/place.ts`, `src/services/zmanim/sets.ts` + `compute.ts` (`elevation: 'place' | 'never'`), `src/services/zmanim/pause-windows.ts:117`, `src/site/zmanim/city-view.ts:229`; smokes `smoke-zmanim.ts`, `smoke-location-timezone.ts`, `smoke-fast-times.ts`, and whatever pinned the old behaviour.

**Interfaces:** `SavedPlace` gains `heightSource` and `heightRetry: boolean` (Israel: `elevationM === null`, as today; abroad: `abroadHeight(...).failed`). `FillState.noIsraeliZone` becomes `noHeightRetry`. Lazy fills (`startFill`) run one at a time, `FILL_GAP_MS = 1100` apart; `saveUserPlace` called from Settings is not queued.

- [ ] Tests first: an abroad save reads `ele` from the answer and stores it with no map read; a save with `wikidata` only; a save with neither reads the map; `retryMissingElevation` for a person abroad fills once, does not retry after a clean none, retries after an hour after a failure; two fills are 1.1 s apart; New York Sephardi at 25 m ends the fast 16:48 on 2026-12-20 and at null 16:47; Ashkenazi New York unchanged; the log line names the source and no place. Run: fail.
- [ ] Implement. Run the touched smokes: pass. Run the zmanim, pause, api and site smokes and update pins that moved only by the height abroad (each change named in the commit).
- [ ] Commit.

### Task 3: Cities, credits, the Privacy Policy, docs

**Files:** `src/site/cities.ts` (`heightSource` on `City` and every row), `scripts/build-city-heights.ts` (`--abroad`: the town hit with `extratags=1`, then `abroadHeight`), `scripts/smoke-cities.ts`, `src/lib/api-v1/credits.ts` (+ smoke-api-v1), `components/site/zmanim/Sources.tsx` (lines by the page's `heightSource`; the index shows all), `messages/{en,he,ru}.json` (`zmanimSite.sources.osm` reworded, `zmanimSite.sources.wikidata` new; the two Privacy Policy lines and the "only what's listed above" sentence), `NOTICE`, `CLAUDE.md`.

- [ ] Tests first: every abroad row has a height or a ruling, every row a `heightSource`; credits follow it; the Privacy Policy names Wikidata and Amazon Web Services in all three languages and in the "only" sentence. Run: fail.
- [ ] Run `npx tsx scripts/build-city-heights.ts --abroad` (network: Nominatim at one request a second, Wikidata, the bucket); commit its diff to `cities.ts`.
- [ ] Implement the rest. Run the smokes: pass. Commit.

Then: CI mirror on a fresh clone, one whole-branch review (Opus), fix pass, fast-forward main, push, watch the deploy, notify.
