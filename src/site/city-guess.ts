// The city the zmanim screen opens on for someone without an account whose device has kept none (spec
// docs/superpowers/specs/2026-12-26-zmanim-visitor-design.md §1): a listed city in the device's own time zone. Read on the
// device from its clock's zone alone: no position, no request. Client-safe: it imports the city table only.
//
// A zone has several names (Europe/Kiev and Europe/Kyiv, US/Eastern and America/New_York), and which one a device gives is up
// to its browser, so the names are compared as Intl resolves them, on both sides.

import { CITIES, type City } from './cities';

const ISRAEL = 'Asia/Jerusalem';
/** Israel's zone under its old names, for a browser whose Intl keeps the name it is given. */
const ISRAEL_OLD_NAMES: readonly string[] = ['Asia/Tel_Aviv', 'Israel'];

/** Intl's own name for a zone; null for one it does not know (an old browser, a device with no zone). */
function canonicalZone(zone: string): string | null {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    // The device's input, not a failure: there is no guess, and the screen asks for a city.
    return null;
  }
}

/** The slug of the city a zone is named after: America/Argentina/Buenos_Aires is buenos-aires. */
const namedAfter = (zone: string): string => zone.slice(zone.lastIndexOf('/') + 1).toLowerCase().replaceAll('_', '-');

/**
 * The listed city for a device whose zone is `deviceZone` (Intl.DateTimeFormat().resolvedOptions().timeZone): the one the
 * zone is named after (Jerusalem in Israel), else the first listed in that zone, else null. Never throws.
 */
export function guessCity(deviceZone: string, cities: readonly City[] = CITIES): City | null {
  // An empty zone, or none at all, would be read as the default one by Intl, not as unknown
  if (typeof deviceZone !== 'string' || deviceZone === '') return null;
  const zone = canonicalZone(ISRAEL_OLD_NAMES.includes(deviceZone) ? ISRAEL : deviceZone);
  if (zone === null) return null;
  const known = new Map<string, string | null>();
  const inZone = cities.filter((city) => {
    if (!known.has(city.timeZone)) known.set(city.timeZone, canonicalZone(city.timeZone));
    return known.get(city.timeZone) === zone;
  });
  return inZone.find((city) => city.slug === namedAfter(city.timeZone)) ?? inZone[0] ?? null;
}
