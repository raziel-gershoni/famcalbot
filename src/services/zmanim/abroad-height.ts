// The height of a place outside Israel (spec docs/superpowers/specs/2026-12-20-heights-abroad-design.md §5), the first
// of:
//   1. OpenStreetMap's `ele` of the object Nominatim found (in its answer, with extratags=1), when it reads as metres;
//   2. Wikidata's elevation above sea level (P2044) of the object's `wikidata` id: the preferred statement, else the first
//      normal one; metres, or feet converted;
//   3. the Copernicus GLO-90 pixel at the town's own point (world-heights.ts);
//   4. none: sea level.
// A value outside -500..9000 m is none at its step; 0 is a height. A step that fails is captured under zmanim-elevation
// (its step and kind, never the place, its coordinates or its id: the id names the town) and the next is tried.
// Asked only by saveUserPlace (place.ts) and the one-off city script (scripts/build-city-heights.ts). Server only.

import { captureError } from '../../lib/error-capture';
import { HttpStatusError, fetchAndReadWithRetry } from '../../utils/fetch-retry';
import type { Coordinates } from './elevation-grid';
import { HEIGHTS_USER_AGENT, heightAtPoint } from './world-heights';

/** Where a place's height came from: the credits a public page owes follow it. */
export type HeightSource = 'osm' | 'wikidata' | 'copernicus';

/** A place abroad's height: none when no step had one; `failed` when none was found and a step failed (worth a retry). */
export interface AbroadHeight {
  metres: number | null;
  source: HeightSource | null;
  failed: boolean;
}

/** What the place lookup found: the town's point, and the tags Nominatim sent with it. */
export type FoundPlace = Coordinates & { ele?: string | null; wikidata?: string | null };

const LOWEST_M = -500;
const HIGHEST_M = 9000;
const METRE = 'http://www.wikidata.org/entity/Q11573';
const FOOT = 'http://www.wikidata.org/entity/Q3710';
const FOOT_M = 0.3048;
const WIKIDATA_ID = /^Q[1-9]\d*$/;

const inRange = (metres: number): number | null => (Number.isFinite(metres) && metres >= LOWEST_M && metres <= HIGHEST_M ? Math.round(metres) : null);

/** OSM's `ele`: a number of metres, alone or followed by "m"; anything else (feet, lists, text) is none. */
export function readOsmEle(raw: unknown): number | null {
  if (typeof raw === 'number') return inRange(raw);
  if (typeof raw !== 'string') return null;
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*m?\s*$/.exec(raw);
  return match ? inRange(Number(match[1])) : null;
}

type Statement = { rank?: unknown; mainsnak?: { snaktype?: unknown; datavalue?: { value?: { amount?: unknown; unit?: unknown } } } };

/** Wikidata's wbgetclaims answer for P2044: the preferred statement, else the first normal one, in metres; none otherwise. */
export function readWikidataElevation(body: unknown): number | null {
  const list = (body as { claims?: { P2044?: unknown } } | null)?.claims?.P2044;
  if (!Array.isArray(list)) return null;
  const usable = (list as Statement[]).filter(s => s?.mainsnak?.snaktype === 'value' && (s.rank === 'preferred' || s.rank === 'normal'));
  const best = usable.find(s => s.rank === 'preferred') ?? usable[0];
  const value = best?.mainsnak?.datavalue?.value;
  if (!value || typeof value.amount !== 'string') return null;
  const amount = Number(value.amount);
  if (value.unit === METRE) return inRange(amount);
  if (value.unit === FOOT) return inRange(amount * FOOT_M);
  return null;
}

/** A failure named by its kind only: a refusal's status, or the error's class. */
function kindOf(error: unknown): string {
  if (error instanceof HttpStatusError) return `HTTP ${error.status}`;
  return error instanceof Error ? error.name : typeof error;
}

function captureStep(step: 'wikidata' | 'map', error: unknown, userId: number | null): void {
  captureError(new Error(`a height lookup failed at the ${step} step (${kindOf(error)})`), 'zmanim-elevation', { service: 'zmanim', step, ...(userId === null ? {} : { user_id: userId }) }, 'warning');
}

/** The place's height by the rule above. Never throws. `userId` names whose save it is in a failure's capture (null: the city script). */
export async function abroadHeight(found: FoundPlace, userId: number | null): Promise<AbroadHeight> {
  const osm = readOsmEle(found.ele);
  if (osm !== null) return { metres: osm, source: 'osm', failed: false };

  let failed = false;
  if (typeof found.wikidata === 'string' && WIKIDATA_ID.test(found.wikidata)) {
    const url = `https://www.wikidata.org/w/api.php?${new URLSearchParams({ action: 'wbgetclaims', entity: found.wikidata, property: 'P2044', format: 'json' })}`;
    try {
      const metres = await fetchAndReadWithRetry(
        url,
        { headers: { 'User-Agent': HEIGHTS_USER_AGENT, Accept: 'application/json' } },
        async response => readWikidataElevation(await response.json()),
        { label: '[heights-abroad]' },
      );
      if (metres !== null) return { metres, source: 'wikidata', failed: false };
    } catch (error) {
      failed = true;
      captureStep('wikidata', error, userId);
    }
  }

  try {
    const read = await heightAtPoint({ latitude: found.latitude, longitude: found.longitude });
    const metres = read === null ? null : inRange(read);
    if (metres !== null) return { metres, source: 'copernicus', failed: false };
  } catch (error) {
    failed = true;
    captureStep('map', error, userId);
  }
  return { metres: null, source: null, failed };
}
