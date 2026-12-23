/**
 * The one search for a place by its name (spec docs/superpowers/specs/2026-12-23-cleanup-batch-design.md §1): Nominatim,
 * OpenStreetMap's. Its four users ask one request and pick one way: a saved place (resolveLocation,
 * src/lib/timezone.ts), the forecast's and a zone's (geocodeLocation), the localized name on the weather photo
 * (getLocalizedLocationName, both in src/services/weather/geocoding.ts) and the check in Settings
 * (app/api/location/check).
 *
 * It asks for several hits because the first can be a river: "Dnipro" gives the Dnieper, whose point is in Belarus,
 * before the city (pickPlace). It runs through the shared retry loop with no time limit of our own, its retries at the
 * pace Nominatim's usage policy sets. The place is the person's free text: no line and no error here holds it.
 * Server only.
 */

import { APP_USER_AGENT } from '../config/brand';
import { HttpStatusError, fetchAndReadWithRetry } from '../utils/fetch-retry';
import { wholeJson } from '../utils/whole-json';
import { errorKindForLog } from './log-safe';

/** Nominatim's usage policy is one request a second: retries, and the lazy fills (zmanim/place.ts), keep this far apart. */
export const NOMINATIM_GAP_MS = 1100;

/** One of Nominatim's hits: the fields the app reads. */
export interface PlaceHit {
  lat: string;
  lon: string;
  /** OpenStreetMap's main tag: `place` / `city`, `boundary` / `administrative`, `waterway` / `river`, `natural` / `peak`. */
  class?: string;
  type?: string;
  /** What the hit is as an address: a city mapped as a boundary is `city` here. */
  addresstype?: string;
  place_rank?: number;
  display_name?: string;
  address?: Record<string, string>;
  boundingbox?: unknown;
  extratags?: unknown;
}

/** The kinds of `natural` that are water or a height. The others (a valley, a peninsula) can be where a person lives. */
const WATER_OR_HEIGHT: ReadonlySet<string> = new Set(['water', 'bay', 'strait', 'spring', 'glacier', 'peak', 'volcano', 'ridge', 'mountain_range']);
/** The kinds of place that are a town of its own, however it is mapped. */
const TOWNS: ReadonlySet<string> = new Set(['city', 'town', 'village', 'hamlet', 'municipality']);

const isWaterOrHeight = (hit: PlaceHit): boolean => hit.class === 'waterway' || (hit.class === 'natural' && WATER_OR_HEIGHT.has(hit.type ?? ''));

/**
 * The place a search answer means: its first hit, unless that is water or a height and a town is among the hits, then
 * the first town. Null for no hits. Pure.
 */
export function pickPlace(answer: unknown): PlaceHit | null {
  if (!Array.isArray(answer)) return null;
  const hits = answer.filter((hit): hit is PlaceHit => typeof hit === 'object' && hit !== null);
  const first = hits[0] ?? null;
  if (first === null || !isWaterOrHeight(first)) return first;
  return hits.find(hit => TOWNS.has(hit.addresstype ?? '')) ?? first;
}

/** Why a search failed, by its kind only: the status, a connection's error and its code, or an answer that is no list. */
function failureKind(error: unknown): string {
  if (error instanceof HttpStatusError) return `HTTP ${error.status}`;
  if (!(error instanceof Error)) return typeof error;
  if (error.name === 'Error') return 'unreadable answer'; // readHits' own, and wholeJson's
  return error.cause === undefined ? errorKindForLog(error) : `${errorKindForLog(error)}, ${errorKindForLog(error.cause)}`;
}

/** The answer read to its end inside the attempt, so one that comes cut off is asked again. */
async function readHits(response: Response): Promise<unknown[]> {
  const hits: unknown = await (await wholeJson(response)).json();
  if (!Array.isArray(hits)) throw new Error('the answer is not a list');
  return hits;
}

/**
 * The place OpenStreetMap finds for `query`, or null when it finds none. `language`: the language of the names it sends
 * (Accept-Language). Throws, with the failure's kind and nothing of the
 * place, when Nominatim refuses or does not answer: the caller logs it.
 */
export async function searchPlace(query: string, options: { language?: string } = {}): Promise<PlaceHit | null> {
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&limit=10&addressdetails=1&extratags=1`;
  const headers: Record<string, string> = { 'User-Agent': APP_USER_AGENT };
  if (options.language) headers['Accept-Language'] = options.language;
  try {
    return pickPlace(await fetchAndReadWithRetry(url, { headers }, readHits, { label: '[place-search]', minWaitMs: NOMINATIM_GAP_MS, describeError: failureKind }));
  } catch (error) {
    throw new Error(`The place search failed (${failureKind(error)})`);
  }
}
