// The zmanim screen's days for a smoke or a harness: the real ones, from the same functions the route answers with
// (zmanDayForPlace and zmanDayCounts), at public cities. Pure: no database, Redis or network.

import Module from 'node:module';
import path from 'node:path';
import type { ZmanimCountedDay } from '../../src/lib/calendar-view/zmanim-list';

export const ROOT = path.resolve(__dirname, '../..');

// @hebcal/core is ESM-only and tsx loads src/ as CommonJS: point it at its ESM build before the calculator loads.
const internals = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
const resolveFilename = internals._resolveFilename;
internals._resolveFilename = function (request: string, ...rest: unknown[]) {
  if (request === '@hebcal/core') return path.resolve(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, ...rest);
};

/* eslint-disable @typescript-eslint/no-require-imports */
export const sets = require('../../src/services/zmanim/sets') as typeof import('../../src/services/zmanim/sets');
export const compute = require('../../src/services/zmanim/compute') as typeof import('../../src/services/zmanim/compute');
const dayList = require('../../src/services/zmanim/day-list') as typeof import('../../src/services/zmanim/day-list');
/* eslint-enable @typescript-eslint/no-require-imports */

export type Community = ZmanimCountedDay['community'];
export const COMMUNITIES: readonly Community[] = ['sephardi', 'ashkenazi', 'chabad'];

export const CITIES = {
  telAviv: { latitude: 32.0809, longitude: 34.7806, elevationM: 65, timeZone: 'Asia/Jerusalem' },
  jerusalem: { latitude: 31.7683, longitude: 35.2137, elevationM: 800, timeZone: 'Asia/Jerusalem' },
  moscow: { latitude: 55.7558, longitude: 37.6173, elevationM: 156, timeZone: 'Europe/Moscow' },
  petersburg: { latitude: 59.9386, longitude: 30.3141, elevationM: 3, timeZone: 'Europe/Moscow' },
  kyiv: { latitude: 50.4501, longitude: 30.5234, elevationM: 179, timeZone: 'Europe/Kyiv' },
  london: { latitude: 51.5074, longitude: -0.1278, elevationM: 11, timeZone: 'Europe/London' },
  newYork: { latitude: 40.7128, longitude: -74.006, elevationM: 10, timeZone: 'America/New_York' },
  sydney: { latitude: -33.8688, longitude: 151.2093, elevationM: 58, timeZone: 'Australia/Sydney' },
  tromso: { latitude: 69.6492, longitude: 18.9553, elevationM: 5, timeZone: 'Europe/Oslo' },
} as const;
export type City = keyof typeof CITIES;

/** `days` civil days in a row from `from` at the city under the community's set, as GET /api/zmanim's range answers them. */
export function countedDays(city: City, community: Community, from: string, days: number): ZmanimCountedDay[] {
  const place = CITIES[city];
  const options = { memo: new Map<string, number | null>(), quiet: true };
  return Array.from({ length: days }, (_, i) => {
    const day = new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    return { ...dayList.zmanDayForPlace(place, community, day, options), place: { source: 'saved' as const, name: city }, counts: dayList.zmanDayCounts(place, community, day, options) };
  });
}

export const LOCALES = ['he', 'en', 'ru'] as const;
export type Locale = (typeof LOCALES)[number];
