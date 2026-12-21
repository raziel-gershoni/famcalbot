// The sky's times on the device (spec 2026-12-21-sky-revamp-design.md §6.1). The five instants the sky turns on come
// from GET /api/zmanim's rows (the sun sheet's own route: the person's set, their own place or their zone's main
// city), kept in localStorage once a day per device and read by every screen. Nothing here counts a zman, and nothing
// stored names a place: the user id, the day, the zone and five instants.
//
// The home's own request for today (the header's zman lines) goes through `sharedZmanimList` and fills the same
// store, so today's list is never asked twice; `ensureSkyTimes` asks only when the store has no entry for this user
// and today. A failed request stores nothing and is asked again by the next ensure, never in a loop.

import { useSyncExternalStore } from 'react';
import { fetchZmanimList, type ZmanimListOutcome, type ZmanimListResponse } from '../calendar-view/zmanim-list';
import { instantToWallTime } from '../../utils/wall-time';
import type { SkyTimes } from './sky';

export type StoredSky = { userId: number; day: string; zone: string; times: SkyTimes | null };

export const SKY_STORAGE_KEY = 'zehayom-sky:v1';

const KEYS: Record<keyof SkyTimes, string> = { dawn: 'ALOT', sunrise: 'NETZ', midday: 'CHATZOT', sunset: 'SHKIA', nightfall: 'TZEIT' };

/** The five instants from a list's rows; null when the list has no rows (no place and no main city). */
export function skyTimesFromList(list: ZmanimListResponse): SkyTimes | null {
  if (list.rows.length === 0) return null;
  const instant = (key: string): number | null => {
    const row = list.rows.find((r) => r.key === key);
    const ms = row?.at ? Date.parse(row.at) : Number.NaN;
    return Number.isFinite(ms) ? ms : null;
  };
  return {
    dawn: instant(KEYS.dawn),
    sunrise: instant(KEYS.sunrise),
    midday: instant(KEYS.midday),
    sunset: instant(KEYS.sunset),
    nightfall: instant(KEYS.nightfall),
  };
}

const isInstant = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v));

function parseStored(raw: string | null): StoredSky | null {
  if (raw === null) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null) return null;
    const o = v as Record<string, unknown>;
    if (typeof o.userId !== 'number' || typeof o.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.day) || typeof o.zone !== 'string') return null;
    if (o.times === null) return { userId: o.userId, day: o.day, zone: o.zone, times: null };
    if (typeof o.times !== 'object') return null;
    const t = o.times as Record<string, unknown>;
    if (!isInstant(t.dawn) || !isInstant(t.sunrise) || !isInstant(t.midday) || !isInstant(t.sunset) || !isInstant(t.nightfall)) return null;
    return { userId: o.userId, day: o.day, zone: o.zone, times: { dawn: t.dawn, sunrise: t.sunrise, midday: t.midday, sunset: t.sunset, nightfall: t.nightfall } };
  } catch {
    return null;
  }
}

let warnedBad = false;
function rawStored(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    const v: unknown = window.localStorage.getItem(SKY_STORAGE_KEY);
    return typeof v === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** The stored entry, or null: none, blocked storage, or one that does not parse (logged once). */
export function readStoredSky(): StoredSky | null {
  const raw = rawStored();
  const parsed = parseStored(raw);
  if (raw !== null && parsed === null && !warnedBad) {
    warnedBad = true;
    console.error('[sky-times] the stored entry is not readable; asking again');
  }
  return parsed ?? (raw === null ? memEntry : null);
}

const listeners = new Set<() => void>();
// The last written entry: the store's fallback while the device's storage is blocked or full.
let memEntry: StoredSky | null = null;
function writeStored(entry: StoredSky): void {
  memEntry = entry;
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(SKY_STORAGE_KEY, JSON.stringify(entry));
  } catch (error) {
    console.error('[sky-times] the times could not be kept on this device:', error);
  }
  for (const l of listeners) l();
}

/** `now`'s civil day (yyyy-MM-dd) on the zone's clock; null for a zone the runtime does not know. */
function dayIn(zone: string, now: number): string | null {
  try {
    return instantToWallTime(new Date(now), zone).slice(0, 10);
  } catch {
    return null;
  }
}

// The requests in flight, one per user and day asked (`today` when no date is sent), so the home and the ensure share one
// request. An entry lives only until its request settles: a later ask is a new read, never a kept answer.
const inflight = new Map<string, Promise<ZmanimListOutcome>>();
const todayKey = (userId: number) => `${userId}:today`;
const hasInflight = (userId: number) => [...inflight.keys()].some((k) => k.startsWith(`${userId}:`));

/** Forgets the in-memory state (the smokes' reset). The device store is separate. */
export function resetSkyTimesMemory(): void {
  inflight.clear();
  memEntry = null;
  warnedBad = false;
}

function noteAnswer(userId: number, list: ZmanimListResponse, now: number): void {
  if (list.day !== dayIn(list.tz, now)) return; // another day's list is no sky for today
  writeStored({ userId, day: list.day, zone: list.tz, times: skyTimesFromList(list) });
}

/**
 * The list for `day` (yyyy-MM-dd), or for today in the person's zone when `day` is null (no date sent). A request in
 * flight is shared (the home's and the sky's), and an answer for today fills the store; once a request has settled the
 * next ask reads again, so a changed set or place is never hidden by a kept answer.
 */
export async function sharedZmanimList(userId: number, day: string | null, now: number = Date.now()): Promise<ZmanimListOutcome> {
  const key = day === null ? todayKey(userId) : `${userId}:${day}`;
  const same = inflight.get(key);
  if (same) return same;
  if (day !== null) {
    const pending = inflight.get(todayKey(userId));
    if (pending) {
      const out = await pending;
      if (out.kind === 'ok' && out.list.day === day) return out;
    }
  }
  const request = fetchZmanimList(userId, day).then((out) => {
    if (out.kind === 'ok') noteAnswer(userId, out.list, now);
    return out;
  });
  inflight.set(key, request);
  const done = () => {
    if (inflight.get(key) === request) inflight.delete(key);
  };
  request.then(done, done);
  return request;
}

/** Asks for today's times unless the store already has them for this user and today (in its zone). Never throws. */
export function ensureSkyTimes(userId: number, now: number = Date.now()): void {
  const stored = readStoredSky();
  if (stored && stored.userId === userId && stored.day === dayIn(stored.zone, now)) return;
  const ask = () => sharedZmanimList(userId, null, now);
  // A request already on its way (the home's) fills the store; wait for it, and ask only if it left nothing.
  const waiting = hasInflight(userId) ? Promise.allSettled([...inflight.entries()].filter(([k]) => k.startsWith(`${userId}:`)).map(([, p]) => p)) : null;
  const run = waiting
    ? waiting.then(() => {
        const s = readStoredSky();
        return s && s.userId === userId && s.day === dayIn(s.zone, now) ? undefined : ask();
      })
    : ask();
  Promise.resolve(run).catch((error: unknown) => {
    console.error('[sky-times] the times could not be asked for:', error);
  });
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === SKY_STORAGE_KEY || e.key === null) cb();
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(cb);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('storage', onStorage);
  };
}

let snapshotRaw: string | null | undefined;
let snapshotMem: StoredSky | null | undefined;
let snapshot: StoredSky | null = null;
function getSnapshot(): StoredSky | null {
  const raw = rawStored();
  if (raw !== snapshotRaw || memEntry !== snapshotMem) {
    snapshotRaw = raw;
    snapshotMem = memEntry;
    snapshot = readStoredSky();
  }
  return snapshot;
}

const subscribeNothing = () => () => {};
const nothingStored = (): StoredSky | null => null;

/**
 * The stored entry, live: a screen redraws when the times arrive. Null on the server and before any. With `read` false
 * (a page that is not the person's own) the device's storage is neither read nor listened to, and it is null.
 */
export function useStoredSky(read = true): StoredSky | null {
  return useSyncExternalStore(read ? subscribe : subscribeNothing, read ? getSnapshot : nothingStored, nothingStored);
}

/** Subscribes to changes of the stored entry (for code outside React). */
export function subscribeSky(cb: () => void): () => void {
  return subscribe(cb);
}
