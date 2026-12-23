/**
 * Geocoding Service
 * Converts location strings to coordinates and timezone.
 * Uses the one place search (src/lib/place-search.ts: Nominatim, OpenStreetMap's) for the coordinates and our own zone map (zoneForCoords) for the zone.
 * FREE, no API key needed
 */

import { captureError } from '../../lib/error-capture';
import { searchPlace } from '../../lib/place-search';
import { zoneForCoords } from '../../lib/zone-for-coords';
import { Coordinates } from '../../types';

export interface GeoLocation extends Coordinates {
  /** The zone our map gives the coordinates (zoneForCoords); null when it has none, logged there. Never a default. */
  timezone: string | null;
}

// Simple in-memory cache for 24h
const geocodeCache = new Map<string, { location: GeoLocation; timestamp: number }>();
const displayNameCache = new Map<string, { name: string; timestamp: number }>();
const CACHE_DURATION = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Geocode a location string to coordinates and timezone
 * Uses Nominatim (OpenStreetMap) for the coordinates and our own zone map (zoneForCoords) for the zone
 *
 * @param location - Human-readable location (e.g., "Harish, Israel")
 * @returns GeoLocation {latitude, longitude, timezone}
 */
export async function geocodeLocation(location: string): Promise<GeoLocation> {
  // Check cache first
  const cached = geocodeCache.get(location);
  if (cached && Date.now() - cached.timestamp < CACHE_DURATION) {
    // The place (its name, its coordinates) never goes into a console line: Sentry attaches console lines to later error reports
    console.log(`[geocode] cached place, zone ${cached.location.timezone}`);
    return cached.location;
  }

  console.log('[geocode] fresh lookup');

  try {
    const place = await searchPlace(location);
    if (!place) throw new Error('Location not found');

    const latitude = parseFloat(place.lat);
    const longitude = parseFloat(place.lon);

    // The zone from our own map; null (logged there) for a point at sea, never Asia/Jerusalem by default
    const timezone = zoneForCoords(latitude, longitude);

    const geoLocation: GeoLocation = { latitude, longitude, timezone };

    // Cache the result, unless it has no zone: the next call asks again (and logs why) instead of repeating the gap for a day
    if (timezone !== null) geocodeCache.set(location, { location: geoLocation, timestamp: Date.now() });

    console.log(`[geocode] fresh place found, zone ${timezone}`);

    return geoLocation;
  } catch (error) {
    // The place is the person's free text: it is in no console line and no error (callers report the error to Sentry); the status or the error's name says why
    console.error('[geocode] lookup failed:', error);
    throw new Error('Could not geocode the location (the lookup logged why)');
  }
}

/**
 * The zone of a location (geocodeLocation's). Rejects when the place has none (the zone lookup logged why): a caller
 * never falls back to another zone's clock.
 */
export async function getTimezone(location: string): Promise<string> {
  const { timezone } = await geocodeLocation(location);
  if (!timezone) throw new Error('No time zone for the place (the zone lookup logged why)');
  return timezone;
}

/**
 * Get localized display name for a location (the place search, with its names in `language`).
 * Cached per location+language for 24h. Falls back to the typed name when none is found or the search fails (logged).
 */
export async function getLocalizedLocationName(location: string, language: string): Promise<string> {
  const cacheKey = `${location}:${language}`;
  const cached = displayNameCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CACHE_DURATION) {
    return cached.name;
  }

  try {
    const place = await searchPlace(location, { language });
    if (!place) {
      console.info('[geocode] no such place for the localized name; the typed one is used');
      return location;
    }

    // Build a short name: city/town + country
    const addr = place.address;
    const city = addr?.city || addr?.town || addr?.village;
    const country = addr?.country;
    const name = city && country ? `${city}, ${country}` : (place.display_name ?? location).split(',').slice(0, 2).join(',');

    displayNameCache.set(cacheKey, { name, timestamp: Date.now() });
    return name;
  } catch (error) {
    // The search's error says why by its kind, never with the place
    console.warn('[geocode] the localized name failed; the typed one is used:', error);
    captureError(error, 'localized-place-name', { service: 'geocoding' }, 'warning');
    return location;
  }
}

/**
 * Clear the geocode cache (useful for testing)
 */
export function clearGeocodeCache(): void {
  geocodeCache.clear();
  displayNameCache.clear();
}
