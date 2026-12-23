/**
 * Where a person is, for zmanim: their coordinates and the highest ground in their place, saved
 * with their location and filled lazily for anyone who has a place name and none of these.
 * Plan: docs/superpowers/plans/2026-10-28-zmanim-reminders.md (Task 1).
 *
 *   saveUserPlace          the one writer of User.latitude / longitude / elevationM (a saved location,
 *                          the lazy fill and the height's retry all go through it); a saved place wakes the
 *                          native reminders' due gate, because every time counted from it has moved
 *   ensureUserCoordinates  the lazy fill: once per person and place, logged (`background`: started, not waited for)
 *   retryMissingElevation  a place saved without a height after a lookup that failed (Israel: the map had none or could
 *                          not be read; abroad: a step got no answer) is looked up again in the background, at most once an hour
 *   getUserPlace           a Place for compute.ts: coordinates (filled if need be) + the person's zone
 *
 * The height (the Sephardi times count from it, compute.ts):
 *  - in Israel, the highest point in the place (Rav Ovadia's rule): a 5 x 5 grid over the place's Nominatim bounding box,
 *    capped at 3 km around the centre (elevationGrid, in the pure elevation-grid.ts), read from the stored Israel height
 *    map (heights.ts, Copernicus GLO-90); the highest of the 25 is kept;
 *  - abroad, the town's own height: OpenStreetMap's ele, else Wikidata's, else the GLO-90 pixel at its point
 *    (abroadHeight, abroad-height.ts; spec docs/superpowers/specs/2026-12-20-heights-abroad-design.md);
 *  - none for a place with no zone (at sea).
 * A failure is logged and leaves the elevation null: it never blocks saving the place.
 *
 * The place lookup is resolveLocation's (src/lib/timezone.ts): the one place search; the zone is local. The lazy fills
 * (not a save from Settings) run one at a time, at least NOMINATIM_GAP_MS apart: Nominatim's usage policy is one request a second.
 */

import { prisma } from '../../utils/prisma';
import { redis } from '../../utils/redis';
import { REDIS_KEYS } from '../../config/redis-keys';
import { captureError, captureWarning } from '../../lib/error-capture';
import { NOMINATIM_GAP_MS } from '../../lib/place-search';
import { TIMEZONE_CACHE_TTL, resolveLocation, resolveUserTimezone, type ResolvedLocation } from '../../lib/timezone';
import { invalidateDueGate } from '../native-reminders/due-gate';
import { inIsrael } from '../../utils/locale-rules';
import type { Place } from './compute';
import { abroadHeight, type HeightSource } from './abroad-height';
import { elevationGrid, type Coordinates } from './elevation-grid';
import { highestHeight } from './heights';

// The grid lives in the pure elevation-grid.ts, so scripts/build-city-heights.ts counts the public cities' heights by the same rule.
export { elevationGrid, type Coordinates } from './elevation-grid';

/** After a lazy fill finds nothing, the same person and place are not looked up again for this long. */
const RETRY_AFTER_MS = 60 * 60 * 1000;

/** The fields of a user the place is read from. `UserConfig` has all of them. */
export interface PlaceUser {
  id: number;
  location: string;
  latitude: number | null;
  longitude: number | null;
  elevationM: number | null;
  googleRefreshToken?: string;
  /** For a row read without the token (resolveUserTimezone reads it only when no zone is cached). */
  loadGoogleToken?: () => Promise<string>;
  telegramId?: number | null;
}

/** What a saved place holds. */
export interface SavedPlace extends Coordinates {
  elevationM: number | null;
  /** The zone our map gives the place; null when it has none (at sea). */
  timeZone: string | null;
  /** Where the height came from (Israel's is the map's); null with no height. */
  heightSource: HeightSource | null;
  /** No height, and a lookup failed that a later one may answer: the fill tries again after an hour. */
  heightRetry: boolean;
}

/** The place's height by its zone: Israel's map over the grid, the rule abroad, none at sea. */
async function heightOf(resolved: ResolvedLocation, userId: number): Promise<{ elevationM: number | null; heightSource: HeightSource | null; heightRetry: boolean; words: string }> {
  if (resolved.timezone === null) return { elevationM: null, heightSource: null, heightRetry: false, words: 'height none (no zone)' };
  if (inIsrael(resolved.timezone)) {
    const points = elevationGrid(resolved, resolved.boundingBox);
    const elevationM = fetchHighestElevation(points, userId);
    // The map's none is retried, as before heights abroad: a place in Israel is on the map, so none is a failure there.
    return elevationM === null
      ? { elevationM, heightSource: null, heightRetry: true, words: `height unknown over ${points.length} point(s)` }
      : { elevationM, heightSource: 'copernicus', heightRetry: false, words: `height ${elevationM} m from map over ${points.length} point(s)` };
  }
  const found = await abroadHeight({ latitude: resolved.latitude, longitude: resolved.longitude, ele: resolved.ele, wikidata: resolved.wikidata }, userId);
  const source = found.source === 'copernicus' ? 'map' : found.source;
  return { elevationM: found.metres, heightSource: found.source, heightRetry: found.failed, words: found.metres === null ? 'height none' : `height ${found.metres} m from ${source}` };
}

/**
 * The highest ground among `points`, in whole metres, from the stored Israel height map (heights.ts). Null, and logged
 * under zmanim-elevation, when no point is on the map (a warning) or the map can't be read (an error): the place is
 * kept without an elevation.
 */
export function fetchHighestElevation(points: Coordinates[], userId: number): number | null {
  const context = { service: 'zmanim', user_id: userId };
  try {
    const metres = highestHeight(points);
    if (metres === null) captureWarning('No point of the place is on the Israel height map: the place is kept without an elevation', 'zmanim-elevation', context);
    return metres;
  } catch (error) {
    captureError(error, 'zmanim-elevation', context);
    return null;
  }
}

/**
 * Looks `location` (trimmed) up and saves its coordinates and highest ground on the user, and
 * the zone the lookup found in the zone cache. The one writer of those columns. Nothing is
 * written when the user's stored location is no longer `location` (two quick saves each schedule a
 * lookup, and the older can land last). A failed elevation leaves it null; a failed zone leaves
 * the cached one as it is. Null when the place is not found or was changed meanwhile; throws
 * only what the database or Redis throws.
 *
 * `paced` (the lazy fills): the place lookup waits its turn in the fill queue, one Nominatim request at a time and
 * NOMINATIM_GAP_MS apart; the height and the write that follow run outside it. A save from Settings is not paced.
 */
export async function saveUserPlace(userId: number, location: string, options: { paced?: boolean } = {}): Promise<SavedPlace | null> {
  const resolved = await (options.paced ? inFillQueue(() => resolveLocation(location)) : resolveLocation(location));
  if (!resolved) {
    console.warn(`[zmanim] no coordinates for user ${userId}: the lookup found no place`);
    return null;
  }
  const { elevationM, heightSource, heightRetry, words } = await heightOf(resolved, userId);

  // A row that is gone reads as ''. Compared trimmed, as the save compares it.
  const stored = await prisma.user.findUnique({ where: { id: userId }, select: { location: true } });
  if (!stored || stored.location.trim() !== location) {
    console.warn(`[zmanim] the location of user ${userId} changed while it was looked up: nothing saved`);
    return null;
  }
  // Compare and set in one statement: a save in between leaves the count at 0.
  const { count } = await prisma.user.updateMany({
    where: { id: userId, location: stored.location },
    data: { latitude: resolved.latitude, longitude: resolved.longitude, elevationM },
  });
  if (count === 0) {
    console.warn(`[zmanim] the location of user ${userId} changed while it was saved: nothing saved`);
    return null;
  }
  console.log(`[zmanim] place saved for user ${userId}: zone ${resolved.timezone ?? 'none'}, ${words}`);
  // Every zman time counted from this place has moved: the due gate holds the earliest due time of the old one for up to
  // an hour, so a reminder whose new time is earlier would wait for it.
  invalidateDueGate();

  if (resolved.timezone) await redis.set(REDIS_KEYS.userTimezone(userId), resolved.timezone, { ex: TIMEZONE_CACHE_TTL });
  return { latitude: resolved.latitude, longitude: resolved.longitude, elevationM, timeZone: resolved.timezone, heightSource, heightRetry };
}

/** Whether the user has both coordinates saved (numbers: a null or a missing field is none). */
function hasCoordinates(user: Pick<PlaceUser, 'latitude' | 'longitude'>): user is { latitude: number; longitude: number } & typeof user {
  return typeof user.latitude === 'number' && typeof user.longitude === 'number';
}

/**
 * The lazy fills, on globalThis (Next 16 gives the scheduler and the routes separate module
 * instances), keyed `${userId}|${location}`: the ones running, the ones that found a place (so a
 * caller holding the user as it was before the fill gets it without another lookup), when
 * each that found nothing last tried, the places saved with no height where no later lookup would find one (every step
 * answered and none had a height, or a place at sea), and the queue the fills' place lookups run in: one Nominatim
 * request at a time, NOMINATIM_GAP_MS apart (its usage policy).
 */
interface FillState {
  running: Map<string, Promise<(Coordinates & { elevationM: number | null }) | null>>;
  filled: Map<string, Coordinates & { elevationM: number | null }>;
  failedAt: Map<string, number>;
  noHeightRetry: Set<string>;
  queue: Promise<unknown>;
  /** performance.now() when the last fill's place lookup ended: its last request (a retry) can be much later than its start. */
  lastEndedAt: number;
}
const shared = globalThis as { __zmanimPlaceFill?: FillState; __zmanimFillPacingForTests?: { sleep?: (ms: number) => Promise<void> } | null };
const fills: FillState = (shared.__zmanimPlaceFill ??= { running: new Map(), filled: new Map(), failedAt: new Map(), noHeightRetry: new Set(), queue: Promise.resolve(), lastEndedAt: -Infinity });

/** Tests only: replaces the wait between two fills. */
export function __useFillPacingForTests(seam: { sleep?: (ms: number) => Promise<void> } | null): void {
  shared.__zmanimFillPacingForTests = seam;
}
const pause = (ms: number): Promise<void> => (shared.__zmanimFillPacingForTests?.sleep ?? (wait => new Promise<void>(resolve => setTimeout(resolve, wait))))(ms);

/** Runs `task` (a fill's place lookup) after every one queued before it, at least NOMINATIM_GAP_MS after the last one ended. */
function inFillQueue<T>(task: () => Promise<T>): Promise<T> {
  const run = fills.queue.then(async () => {
    const wait = fills.lastEndedAt + NOMINATIM_GAP_MS - performance.now();
    if (wait > 0) await pause(wait);
    try {
      return await task();
    } finally {
      fills.lastEndedAt = performance.now();
    }
  });
  fills.queue = run.catch(() => undefined);
  return run;
}

/** What the lookups give a place: its coordinates and height (null where none was found or it could not be read). */
type FilledPlace = Coordinates & { elevationM: number | null };

/** The key of a person and their place name in the lazy fills (a row from a cache that predates the columns may lack the name). */
const fillKey = (user: Pick<PlaceUser, 'id' | 'location'>): string => `${user.id}|${(user.location ?? '').trim()}`;

/**
 * Starts the lookup that saves `location` on the user (saveUserPlace), shared by every caller that needs it: one at a
 * time per person and place, its place lookup paced in the fill queue, its outcome remembered for the process. A place saved without a height
 * is marked as tried, so the height's retry (retryMissingElevation) waits an hour after a lookup that failed to find it,
 * or as not worth a retry, when every step answered and none had one (or the place is at sea).
 */
function startFill(userId: number, location: string, key: string, paced = true): Promise<SavedPlace | null> {
  const save = saveUserPlace(userId, location, { paced })
    .then(saved => {
      if (!saved) {
        fills.failedAt.set(key, performance.now());
        return null;
      }
      fills.filled.set(key, { latitude: saved.latitude, longitude: saved.longitude, elevationM: saved.elevationM });
      if (saved.elevationM === null && !saved.heightRetry) fills.noHeightRetry.add(key);
      else fills.noHeightRetry.delete(key);
      if (saved.elevationM === null) fills.failedAt.set(key, performance.now());
      return saved;
    })
    .catch(error => {
      captureError(error, 'zmanim-place-fill', { service: 'zmanim', user_id: userId }, 'warning');
      fills.failedAt.set(key, performance.now());
      return null;
    });
  const fill = save
    .then(saved => (saved ? { latitude: saved.latitude, longitude: saved.longitude, elevationM: saved.elevationM } : null))
    .finally(() => {
      fills.running.delete(key);
    });
  fills.running.set(key, fill);
  return save;
}

/**
 * A place the person saved in Settings, looked up and saved at once (not paced: it answers the person's own save), as a
 * fill of its own: a read meanwhile joins it instead of asking again, and its outcome is remembered like a lazy fill's
 * (a clean "no height" is not looked up again, a failed lookup waits its hour). Never throws: a failure is captured
 * and reads as null.
 */
export function savePlaceNow(userId: number, location: string): Promise<SavedPlace | null> {
  const name = location.trim();
  const key = `${userId}|${name}`;
  // A new save starts the place afresh: what an earlier save of the same name found or missed no longer holds.
  fills.filled.delete(key);
  fills.failedAt.delete(key);
  fills.noHeightRetry.delete(key);
  return startFill(userId, name, key, false);
}

/**
 * The user's coordinates and highest ground: the saved ones, else (a place name and none of
 * these) filled now, once: the lookup is saved in the database, remembered for the process, and
 * logged. Null for a user with no place name, or whose place the lookup does not find (tried
 * again after an hour). Never throws: a failure is logged and reads as no place.
 *
 * `background`: a lookup this call would have to wait for is started (or joined) and the answer is null at once, for a
 * caller that has a stand-in for this one time and must not be held up for the place lookup (the editor's info).
 */
export async function ensureUserCoordinates(user: PlaceUser, options: { background?: boolean } = {}): Promise<FilledPlace | null> {
  const key = fillKey(user);
  // typeof, not !== null: a user read from a cache that predates these columns has them undefined.
  if (hasCoordinates(user)) {
    const own = { latitude: user.latitude, longitude: user.longitude, elevationM: typeof user.elevationM === 'number' ? user.elevationM : null };
    // A height the row lacks may have been found since the caller read it (retryMissingElevation).
    return own.elevationM === null ? (fills.filled.get(key) ?? own) : own;
  }
  const location = (user.location ?? '').trim();
  if (location === '') return null;

  const known = fills.filled.get(key);
  if (known) return known;
  const failedAt = fills.failedAt.get(key);
  if (failedAt !== undefined && performance.now() - failedAt < RETRY_AFTER_MS) return null;
  const running = fills.running.get(key);
  if (running) return options.background ? null : running;

  console.log(`[zmanim] user ${user.id} has a place name and no coordinates: filling them in, once`);
  void startFill(user.id, location, key);
  return options.background ? null : (fills.running.get(key) ?? null);
}

/**
 * A place saved without a height is looked up again, in the background and at most once an hour per person and place:
 * the Sephardi times and the pause's windows are cut at the elevation, so a missing height is a few minutes off for good
 * otherwise. It covers every row saved before heights abroad (abroad had none then) and a lookup that failed. Nothing
 * waits for it, and nothing is asked where the row has the height, for a person with no place name, or for a place whose
 * last lookup found that no later one would have a height (every step answered without one, or the place is at sea). The
 * height found is saved (saveUserPlace) and read by callers still holding the row as they read it (ensureUserCoordinates).
 * The place's own zone, found by the lookup, decides what is read, never the person's (an Israeli fallback at sea).
 */
export function retryMissingElevation(user: PlaceUser): void {
  if (!hasCoordinates(user) || typeof user.elevationM === 'number') return;
  const location = (user.location ?? '').trim();
  if (location === '') return;
  const key = fillKey(user);
  if (fills.noHeightRetry.has(key) || typeof fills.filled.get(key)?.elevationM === 'number' || fills.running.has(key)) return;
  const failedAt = fills.failedAt.get(key);
  if (failedAt !== undefined && performance.now() - failedAt < RETRY_AFTER_MS) return;
  console.log(`[zmanim] user ${user.id} has a place and no height: looking it up again, in the background`);
  void startFill(user.id, location, key);
}

/** A Place from a user's saved coordinates and a zone, or null where the user has no coordinates. */
export function placeOf(user: Pick<PlaceUser, 'latitude' | 'longitude' | 'elevationM'>, timeZone: string): Place | null {
  if (!hasCoordinates(user)) return null;
  return { latitude: user.latitude, longitude: user.longitude, elevationM: typeof user.elevationM === 'number' ? user.elevationM : null, timeZone };
}

/**
 * The Place of a user whose coordinates `ensureUserCoordinates` found, in their zone: with no height the place is used as
 * it is now and the height is looked up again in the background (retryMissingElevation). The one way a caller
 * turns those coordinates into a Place.
 */
export function placeWithHeightRetry(user: PlaceUser, coordinates: FilledPlace, timeZone: string): Place | null {
  if (coordinates.elevationM === null) retryMissingElevation(user);
  return placeOf(coordinates, timeZone);
}

/**
 * The user's Place for compute.ts: their coordinates (filled once if they have a place name and
 * none) and their timezone (resolveUserTimezone). Null where there are no coordinates to be had
 * (no place name, or a place the lookup does not find): the caller falls back as its own task says
 * and logs that; a lookup that fails has been logged here.
 */
export async function getUserPlace(user: PlaceUser): Promise<Place | null> {
  const coordinates = await ensureUserCoordinates(user);
  if (!coordinates) return null;
  return placeWithHeightRetry(user, coordinates, await resolveUserTimezone(user));
}
