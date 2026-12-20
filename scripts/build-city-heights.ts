// The heights of the cities in src/site/cities.ts, by the bot's own rules:
// - Israel (spec docs/superpowers/specs/2026-10-30-public-zmanim-design.md §5.2), "the highest point in the place":
//   elevationGrid (src/services/zmanim/elevation-grid.ts) over the town's OpenStreetMap box, held to 3 km around the
//   city's point, and the highest of those points, rounded. Source 'copernicus'.
// - Abroad, with --abroad (spec docs/superpowers/specs/2026-12-20-heights-abroad-design.md §6), the town's own height:
//   the app's abroadHeight (src/services/zmanim/abroad-height.ts) on what the town search found: OpenStreetMap's ele, else
//   Wikidata's P2044, else the GLO-90 pixel at the town's point. Source as the rule says.
//
// Run once, on a developer machine, never in CI or at runtime; the diff it makes to src/site/cities.ts is committed:
//   npx tsx scripts/build-city-heights.ts            the Israeli rows
//   npx tsx scripts/build-city-heights.ts --abroad   the rows abroad
//
// - The box: one Nominatim search per city (the city's Hebrew name from messages/he.json, then its English name), held
//   to a box around the city's GeoNames point and to settlements, taking the first result that is the town itself (a
//   search can rank a neighbourhood first), at one request a second with the app's User-Agent, as Nominatim's usage
//   policy asks (about 51 requests).
// - The heights: the Copernicus DEM GLO-90 tiles in AWS's public bucket (no account; a tile per whole degree,
//   Copernicus_DSM_COG_30_N<lat>_00_E<lon>_00_DEM), read by `geotiff` with range requests: one window per tile a town's
//   points fall in, and each point's own pixel.
// - A network step that fails (a reset, a closed socket) is tried again after 2, 4 and 8 s, and logged.
// - It stops with nothing written when a city is not found, is found more than 10 km from its point, or reads no height
//   (abroad: when a step of the rule failed, or no step had a height). Only the rows of the mode's own side change: their
//   elevationM and heightSource.

import fs from 'node:fs';
import path from 'node:path';
import { CITIES, type City } from '../src/site/cities';
import { haversineKm } from '../src/site/near-city';
import { SELLER } from '../src/lib/seller';
import { SITE_URL } from '../src/site/config';
import { BRAND_NAME } from '../src/config/brand';
import { elevationGrid, type Coordinates } from '../src/services/zmanim/elevation-grid';
import type { BoundingBox } from '../src/lib/timezone';
import { abroadHeight, type HeightSource } from '../src/services/zmanim/abroad-height';
import { openTile, pause, tileName, withRetry } from './lib/glo90';

const ROOT = path.resolve(__dirname, '..');
const TABLE = path.join(ROOT, 'src/site/cities.ts');
const USER_AGENT = `${BRAND_NAME}/1.0 (${SITE_URL}; ${SELLER.email})`;
/** Nominatim's policy: at most one request a second. */
const NOMINATIM_GAP_MS = 1100;
/** How far a found town may be from the city's GeoNames point. */
const MAX_DRIFT_KM = 10;
/** The search box around the city's point, in degrees each way. */
const SEARCH_REACH_DEG = 0.15;
/** The kinds of result that are the town itself: a search may rank one of its neighbourhoods first (Kiryat Ata's). */
const TOWN_TYPES: ReadonlySet<string> = new Set(['city', 'town', 'village', 'municipality']);

type Names = { cities: Record<string, string> };
const names = (locale: 'en' | 'he'): Record<string, string> =>
  (JSON.parse(fs.readFileSync(path.join(ROOT, `messages/${locale}.json`), 'utf8')) as Names).cities;

/** Nominatim's `boundingbox` ([south, north, west, east] as strings), or null when it is missing or not four numbers. */
function readBox(raw: unknown): BoundingBox | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const box = raw.map((value) => parseFloat(String(value)));
  return box.every(Number.isFinite) ? (box as BoundingBox) : null;
}

let lastSearch = 0;

type Found = { point: Coordinates; box: BoundingBox | null; driftKm: number; name: string; ele: string | null; wikidata: string | null };

/** A tag of Nominatim's `extratags` when it is a string; null otherwise. */
const tag = (extratags: unknown, name: string): string | null => {
  const value = extratags && typeof extratags === 'object' ? (extratags as Record<string, unknown>)[name] : undefined;
  return typeof value === 'string' ? value : null;
};

/** The town from one Nominatim search for `query` near the city: its first result within MAX_DRIFT_KM that is a town, with its tags. Null when there is none. */
async function searchTown(city: City, query: string, language: 'he' | 'en'): Promise<Found | null> {
  const wait = lastSearch + NOMINATIM_GAP_MS - Date.now();
  if (wait > 0) await pause(wait);
  lastSearch = Date.now();
  const viewbox = [city.longitude - SEARCH_REACH_DEG, city.latitude + SEARCH_REACH_DEG, city.longitude + SEARCH_REACH_DEG, city.latitude - SEARCH_REACH_DEG].join(',');
  const url = `https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q: query, format: 'jsonv2', limit: '10', featureType: 'settlement', viewbox, bounded: '1', extratags: '1' })}`;
  const response = await withRetry(`searching ${city.slug}`, () => fetch(url, { headers: { 'User-Agent': USER_AGENT, 'Accept-Language': language } }));
  if (!response.ok) throw new Error(`Nominatim answered ${response.status} for ${city.slug}`);
  const results = (await response.json()) as Array<{ lat: string; lon: string; addresstype?: string; type?: string; boundingbox?: unknown; display_name?: string; extratags?: unknown }>;
  // Only a result within MAX_DRIFT_KM of the city's point can be it (Dubai's first 'city' is a district 15 km off).
  const near = (Array.isArray(results) ? results : [])
    .map((result) => ({ result, point: { latitude: parseFloat(result.lat), longitude: parseFloat(result.lon) } }))
    .filter(({ point }) => Number.isFinite(point.latitude) && Number.isFinite(point.longitude) && haversineKm(city, point) <= MAX_DRIFT_KM);
  // Abroad a city's own boundary can carry another kind (Rio de Janeiro's is a 'district'): when no result is a town, the
  // first administrative area is taken there.
  const town = near.find(({ result }) => TOWN_TYPES.has(result.addresstype ?? '')) ?? (language === 'en' ? near.find(({ result }) => result.type === 'administrative') : undefined);
  if (!town) return null;
  const { result, point } = town;
  return { point, box: readBox(result.boundingbox), driftKm: haversineKm(city, point), name: `${result.display_name ?? ''} (${result.addresstype})`, ele: tag(result.extratags, 'ele'), wikidata: tag(result.extratags, 'wikidata') };
}

/** The town of `city`: searched by its name in `first`, then in the other language; within MAX_DRIFT_KM of its point. */
async function townOf(city: City, first: Record<string, string>, second: Record<string, string>, language: 'he' | 'en'): Promise<Found> {
  const found = (await searchTown(city, first[city.slug], language)) ?? (await searchTown(city, second[city.slug], language));
  if (!found) throw new Error(`Nominatim found no ${city.slug} within ${MAX_DRIFT_KM} km of ${city.latitude},${city.longitude}`);
  if (found.driftKm > MAX_DRIFT_KM) throw new Error(`${city.slug}: Nominatim's ${found.name} is ${found.driftKm.toFixed(1)} km from the city's point`);
  return found;
}

/** The model's height at each point, in metres (the pixel that holds it): one window read per tile the points touch. */
async function heightsAt(points: Coordinates[]): Promise<number[]> {
  const byTile = new Map<string, number[]>();
  points.forEach((point, index) => byTile.set(tileName(point), [...(byTile.get(tileName(point)) ?? []), index]));
  const heights: number[] = new Array(points.length).fill(NaN);
  for (const [name, indexes] of byTile) {
    const image = await openTile(name);
    const [originX, originY] = image.getOrigin();
    const [resolutionX, resolutionY] = image.getResolution();
    const pixel = (index: number) => ({
      x: Math.min(image.getWidth() - 1, Math.max(0, Math.floor((points[index].longitude - originX) / resolutionX))),
      y: Math.min(image.getHeight() - 1, Math.max(0, Math.floor((points[index].latitude - originY) / resolutionY))),
    });
    const pixels = indexes.map(pixel);
    const left = Math.min(...pixels.map((p) => p.x));
    const top = Math.min(...pixels.map((p) => p.y));
    const width = Math.max(...pixels.map((p) => p.x)) - left + 1;
    const height = Math.max(...pixels.map((p) => p.y)) - top + 1;
    const [band] = (await withRetry(`reading ${name}`, () => image.readRasters({ window: [left, top, left + width, top + height] }))) as unknown as [ArrayLike<number>];
    indexes.forEach((index, i) => {
      heights[index] = band[(pixels[i].y - top) * width + (pixels[i].x - left)];
    });
  }
  return heights;
}

type Height = { metres: number; source: HeightSource };

/** An Israeli city's height: the highest of its grid's points on the map. */
async function israeliHeight(city: City, he: Record<string, string>, en: Record<string, string>): Promise<Height> {
  const found = await townOf(city, he, en, 'he');
  const points = elevationGrid(city, found.box);
  const heights = (await heightsAt(points)).filter((m) => Number.isFinite(m) && m > -1000);
  if (heights.length === 0) throw new Error(`${city.slug}: the model read no height`);
  const highest = Math.round(Math.max(...heights));
  console.log(`[city-heights] ${city.slug}: ${highest} m (${points.length} points over ${found.box ? found.box.join(',') : 'no box'}; ${found.name})`);
  return { metres: highest, source: 'copernicus' };
}

/** A city abroad's height: the app's rule on the town the search found. */
async function abroadCityHeight(city: City, he: Record<string, string>, en: Record<string, string>): Promise<Height> {
  const found = await townOf(city, en, he, 'en');
  const height = await abroadHeight({ ...found.point, ele: found.ele, wikidata: found.wikidata }, null);
  if (height.failed) throw new Error(`${city.slug}: a step of the height rule failed`);
  if (height.metres === null || height.source === null) throw new Error(`${city.slug}: no step of the height rule had a height`);
  console.log(`[city-heights] ${city.slug}: ${height.metres} m from ${height.source} (ele ${found.ele ?? 'none'}, wikidata ${found.wikidata ?? 'none'}; ${found.name}, ${found.driftKm.toFixed(1)} km from the point)`);
  return { metres: height.metres, source: height.source };
}

async function main(): Promise<void> {
  const abroad = process.argv.includes('--abroad');
  const he = names('he');
  const en = names('en');
  const rows = CITIES.filter((city) => (city.country === 'IL') !== abroad);
  const heights = new Map<string, Height>();
  for (const city of rows) heights.set(city.slug, await (abroad ? abroadCityHeight : israeliHeight)(city, he, en));

  let table = fs.readFileSync(TABLE, 'utf8');
  for (const [slug, { metres, source }] of heights) {
    const row = new RegExp(`(\\{ slug: '${slug}',[^\\n]*elevationM: )(?:null|-?\\d+), heightSource: (?:null|'[a-z]+')( \\})`);
    if (!row.test(table)) throw new Error(`no row for ${slug} in src/site/cities.ts`);
    table = table.replace(row, `$1${metres}, heightSource: '${source}'$2`);
  }
  fs.writeFileSync(TABLE, table);
  console.log(`[city-heights] wrote ${heights.size} heights to src/site/cities.ts`);
}

main().catch((error: unknown) => {
  console.error('[city-heights] stopped, nothing written:', error);
  process.exit(1);
});
