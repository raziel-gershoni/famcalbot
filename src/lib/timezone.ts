/**
 * User Timezone Resolution
 * Resolves user's timezone via Redis cache → Geocoding → Google Calendar → UTC
 */

import { redis } from '@/src/utils/redis';
import { TIMEZONE } from '../config/constants';
import { REDIS_KEYS } from '../config/redis-keys';
import { getUserCalendarTimezone } from '../services/calendar';
import { fetchWithTimeout, geocodeLocation } from '../services/weather/geocoding';
import { captureError, captureInfo, captureWarning } from './error-capture';
import { zoneForCoords } from './zone-for-coords';

// A place's zone from its coordinates: one function, in a leaf module so geocoding.ts can use it without importing this
// file (which imports geocoding.ts). Re-exported here.
export { pickZone, zoneForCoords } from './zone-for-coords';

/** How long a resolved zone stays in Redis (resolveUserTimezone, and a saved location's). */
export const TIMEZONE_CACHE_TTL = 24 * 60 * 60; // 24 hours in seconds
/** Nominatim's lookup of a place waits this long, with no retry (spec 2026-10-31 §7 leaves it as it is). */
export const LOOKUP_TIMEOUT_MS = 3000;

/** Nominatim's bounding box of a place: [south, north, west, east], in degrees. */
export type BoundingBox = [number, number, number, number];

/** A place as one fresh lookup finds it. */
export interface ResolvedLocation {
  latitude: number;
  longitude: number;
  /** Null when Nominatim sent no box we can read. */
  boundingBox: BoundingBox | null;
  /** The zone our map gives the coordinates (zoneForCoords); null when it has none (at sea) or its data is missing, logged there. */
  timezone: string | null;
  /**
   * OpenStreetMap's tags on the object found (extratags=1): its `ele` (its official height, as mapped) and its `wikidata`
   * id, as Nominatim sent them; null when absent. Read only by the height of a place abroad (zmanim/abroad-height.ts).
   */
  ele: string | null;
  wikidata: string | null;
}

/** A tag of Nominatim's `extratags` when it is a string; null otherwise. */
function readTag(extratags: unknown, name: string): string | null {
  const value = extratags && typeof extratags === 'object' ? (extratags as Record<string, unknown>)[name] : undefined;
  return typeof value === 'string' ? value : null;
}

/** Nominatim's `boundingbox` ([south, north, west, east] as strings), or null when it is missing or not four numbers. */
function readBoundingBox(raw: unknown): BoundingBox | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const box = raw.map(value => parseFloat(String(value)));
  return box.every(Number.isFinite) ? (box as BoundingBox) : null;
}

/**
 * A place looked up fresh: one Nominatim request for the place (its coordinates, bounding box and tags, 3 s, no retry), and
 * its zone from our own map (zoneForCoords). Unlike geocodeLocation it neither reads nor fills the in-process geocode
 * cache. Null when Nominatim fails or does not find the place; the zone alone is null when the map has none, as the
 * coordinates are good without it. Every failure is logged (never with the place's name). Never throws.
 */
export async function resolveLocation(location: string): Promise<ResolvedLocation | null> {
  try {
    const searchUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(location)}&format=json&limit=1&extratags=1`;
    const place = await fetchWithTimeout(searchUrl, { headers: { 'User-Agent': 'FamilyCalendarBot/1.0' } }, LOOKUP_TIMEOUT_MS, 0);
    if (!place.ok) {
      captureWarning(`Nominatim answered ${place.status}`, 'location-lookup', { service: 'timezone' });
      return null;
    }
    const results = await place.json() as Array<{ lat: string; lon: string; boundingbox?: unknown; extratags?: unknown }>;
    if (!Array.isArray(results) || results.length === 0) {
      console.info('[location-lookup] Nominatim found no such place');
      return null;
    }
    const latitude = parseFloat(results[0].lat);
    const longitude = parseFloat(results[0].lon);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      captureWarning('Nominatim sent coordinates that are not numbers', 'location-lookup', { service: 'timezone' });
      return null;
    }

    const timezone = zoneForCoords(latitude, longitude);
    const { boundingbox, extratags } = results[0];
    return { latitude, longitude, boundingBox: readBoundingBox(boundingbox), timezone, ele: readTag(extratags, 'ele'), wikidata: readTag(extratags, 'wikidata') };
  } catch (error) {
    captureError(error, 'location-lookup', { service: 'timezone' }, 'warning');
    return null;
  }
}

/**
 * The timezone of a location, looked up fresh (resolveLocation's). Null when Nominatim fails, the place is not found,
 * or the map has no zone for it. Never throws.
 */
export async function resolveTimezoneForLocation(location: string): Promise<string | null> {
  return (await resolveLocation(location))?.timezone ?? null;
}

export type TimezoneUser = {
  id: number;
  location?: string;
  googleRefreshToken?: string;
  telegramId?: number | null;
  /**
   * For a row read without the token (resolveUserTimezoneById): the token, read only when the cache has no zone, so the
   * Google step is never skipped (a lookup without it caches the default for a day over the zone Google gives).
   */
  loadGoogleToken?: () => Promise<string>;
};

/**
 * The lookups in flight, one per user, location and whether a Google token is there:
 * `${id}|${location}|g` (or no `g`), each with when it started. The range route waits
 * at most 2 s for a zone and lets the lookup go on, and the Month opens several windows
 * at once, so an open within JOIN_MS of a lookup's start joins it rather than starting
 * another Nominatim request. On globalThis: Next 16 gives the scheduler and the routes
 * separate module instances. The keys hold a location: they are never logged.
 */
/** A lookup and when it started, on the process's monotonic clock (performance.now(): no wall-clock jumps). */
type InflightLookup = { lookup: Promise<string>; startedAt: number };
const shared = globalThis as { __tzInflight?: Map<string, InflightLookup> };
const inflight: Map<string, InflightLookup> = (shared.__tzInflight ??= new Map());

/**
 * How long a lookup takes callers in: under the range route's 2 s wait. An older one is
 * slower than any open waits for, or stuck on a call with no time limit of its own (a
 * Redis read, Google's settings call), so it holds no later caller: the next one starts
 * its own lookup, which takes callers in from then on. At most one lookup per key starts
 * in any 1.5 s.
 */
const JOIN_MS = 1500;

/**
 * Resolve user's timezone dynamically
 * Priority: Redis cache → Geocoding → Google Calendar → UTC
 * Caches successful result for 24h to avoid repeated API calls.
 * Calls made within JOIN_MS of the start of a lookup for the same user, location and
 * token presence share it: one answer, or one rejection, for all of them. The entry goes
 * when it settles, unless a newer lookup has taken its place.
 */
export async function resolveUserTimezone(user: TimezoneUser): Promise<string> {
  const key = `${user.id}|${user.location ?? ''}|${user.googleRefreshToken ? 'g' : user.loadGoogleToken ? 'l' : ''}`;
  const now = performance.now();
  const running = inflight.get(key);
  if (running && now - running.startedAt < JOIN_MS) return running.lookup;
  const lookup = lookUpUserTimezone(user).finally(() => {
    if (inflight.get(key)?.lookup === lookup) inflight.delete(key);
  });
  inflight.set(key, { lookup, startedAt: now });
  return lookup;
}

/**
 * A user's zone when their row was read without the Google token (a partner's, a reminder's recipient): resolveUserTimezone
 * with the stored token read, and opened, only on a cache miss. A lookup given no token skips the Google step and caches
 * the default for a day over the zone Google would give.
 */
export function resolveUserTimezoneById(id: number, location: string | null | undefined): Promise<string> {
  return resolveUserTimezone({
    id,
    location: location ?? '',
    loadGoogleToken: async () => {
      const [{ prisma }, { readStoredToken }] = await Promise.all([import('../utils/prisma'), import('../utils/encryption')]);
      const row = await prisma.user.findUnique({ where: { id }, select: { googleRefreshToken: true } });
      return row?.googleRefreshToken ? readStoredToken(row.googleRefreshToken, { userId: id, column: 'googleRefreshToken' }) : '';
    },
  });
}

/**
 * How long a screen waits for the user's timezone (the calendar home's range answer, and
 * Settings, which shows the week start). A tz:user miss (once a day per user) asks
 * Nominatim, or Google's settings, with retries that take about 48 s when
 * those are slow. Past this the answer goes out in the fallback zone.
 */
export const TZ_LOOKUP_MS = 2000;

/**
 * The user's timezone, or null when resolveUserTimezone takes longer than `ms`. The lookup
 * carries on and caches its answer for the next open, as it always does; the caller caches
 * nothing. A lookup that fails within `ms` rejects, as before.
 */
export async function timezoneWithin(user: TimezoneUser, ms: number): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([resolveUserTimezone(user), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * An error for the log with the place cut out. A place is the user's free text: it reaches neither the console lines
 * written here nor Sentry. geocodeLocation's own error no longer names it, but a lookup that fails below it (a library,
 * a URL in a message) might, so the place goes out of the message and the stack, in its plain and its URL-encoded form.
 */
function withoutPlace(error: unknown, place: string): Error {
  const cut = (text: string): string => text.split(place).join('[place]').split(encodeURIComponent(place)).join('[place]');
  if (!(error instanceof Error)) return new Error(cut(String(error)));
  const safe = new Error(cut(error.message));
  safe.name = error.name;
  if (error.stack) safe.stack = cut(error.stack);
  return safe;
}

/** One lookup: Redis cache → Geocoding → Google Calendar → the default (resolveUserTimezone's order). */
async function lookUpUserTimezone(user: TimezoneUser): Promise<string> {
  const cacheKey = REDIS_KEYS.userTimezone(user.id);

  // 1. Check Redis cache
  const cached = await redis.get<string>(cacheKey);
  if (cached) return cached;

  // 2. Try geocoding from location (with 1 retry). A failed lookup is logged and waited out once;
  // a zone it found stands even when caching it fails (as in step 3), and a place that was
  // found without a zone is not asked again.
  if (user.location) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let zone: string | null;
      try {
        zone = (await geocodeLocation(user.location)).timezone || null;
      } catch (error) {
        const retrying = attempt === 0;
        const safe = withoutPlace(error, user.location);
        console.warn(`[timezone] user ${user.id}: the place lookup failed (attempt ${attempt + 1} of 2; ${retrying ? 'retrying' : 'giving up'})`, safe);
        captureError(safe, 'timezone-resolution', { user_id: user.id, service: 'timezone', step: 'geocode', attempt: attempt + 1 }, 'warning');
        if (retrying) await new Promise(r => setTimeout(r, 2000));
        continue;
      }
      if (!zone) break; // got result but no timezone, don't retry
      try {
        await redis.set(cacheKey, zone, { ex: TIMEZONE_CACHE_TTL });
      } catch (error) {
        // The place answered: the zone stands, and the next lookup caches it. Retrying would ask Nominatim again and then fall through to the default.
        console.warn(`[timezone] user ${user.id}: caching the place's zone failed; used uncached`, error);
        captureError(error, 'timezone-resolution', { user_id: user.id, service: 'timezone', step: 'geocode-cache' }, 'warning');
      }
      return zone;
    }
  }

  // 3. Try Google Calendar settings. One call: getUserCalendarTimezone catches every Google
  // failure itself (it logs it and answers null), and its requests carry the one Google retry
  // policy (google-retry.ts), so a retry loop here never had an error to retry.
  let token = user.googleRefreshToken;
  if (!token && user.loadGoogleToken) {
    try {
      token = await user.loadGoogleToken();
    } catch (error) {
      // The token could not be read: the default answers this once, uncached, so it never stands a day over Google's zone.
      console.warn(`[timezone] user ${user.id}: reading the Google token failed; the default zone, uncached`, error);
      captureError(error, 'timezone-resolution', { user_id: user.id, service: 'timezone', step: 'google-token' }, 'warning');
      return TIMEZONE;
    }
  }
  if (token) {
    let gcalTz: string | null = null;
    try {
      gcalTz = await getUserCalendarTimezone(token);
    } catch (error) {
      // Not expected (it answers null instead); logged all the same, and step 4 decides.
      console.warn(`[timezone] user ${user.id}: the Google Calendar zone lookup threw`, error);
      captureError(error, 'timezone-resolution', { user_id: user.id, service: 'timezone', step: 'google' }, 'warning');
    }
    if (gcalTz) {
      try {
        await redis.set(cacheKey, gcalTz, { ex: TIMEZONE_CACHE_TTL });
      } catch (error) {
        // Google answered: the zone stands, and the next lookup caches it. Falling through would cache the default for a day over it.
        console.warn(`[timezone] user ${user.id}: caching the Google Calendar zone failed; used uncached`, error);
        captureError(error, 'timezone-resolution', { user_id: user.id, service: 'timezone', step: 'google-cache' }, 'warning');
      }
      return gcalTz;
    }
  }

  // 4. No timezone resolved — fall back to the default (cached once per 24h).
  // Distinguish "a configured source failed" (worth a warning — e.g. a revoked
  // Google token or a geocoding outage) from "no source configured at all"
  // (expected for location-less WhatsApp users — log at info, not as an error).
  const attemptedSource = !!user.location || !!token;
  const ctx = {
    user_id: user.id,
    service: 'timezone',
    hasToken: !!token,
    hasLocation: !!user.location,
  };
  if (attemptedSource) {
    captureWarning('Timezone sources failed; using default', 'timezone-resolution', ctx);
  } else {
    captureInfo('No timezone source configured; using default', 'timezone-resolution', ctx);
  }

  await redis.set(cacheKey, TIMEZONE, { ex: TIMEZONE_CACHE_TTL });
  return TIMEZONE;
}
