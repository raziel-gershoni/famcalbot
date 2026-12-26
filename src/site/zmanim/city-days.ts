// A listed city's days for the zmanim screen of someone without an account (spec
// docs/superpowers/specs/2026-12-26-zmanim-visitor-design.md §2): each day is what the signed route answers for a range
// (reminder-times.ts zmanDayRange), from the same two functions, at the city's point and height (cityPlace).
//
// One memo per call, quiet: a visitor can never flush the bot's process memo, and a zman the sun does not make is a dash on
// the screen, never a log line. Server only by import discipline (src/services/zmanim). Pure: no database, Redis or network.

import type { ZmanimCountedDay } from '@/src/lib/calendar-view/zmanim-list';
import { zmanDayCounts, zmanDayForPlace, type ZmanListOptions } from '@/src/services/zmanim/day-list';
import type { ZmanimCommunity } from '@/src/services/zmanim/sets';
import type { City } from '@/src/site/cities';
import { cityPlace, defaultCommunity } from '@/src/site/zmanim/city-view';
import { addDaysToDate } from '@/src/utils/day-events';

/** The `days` civil days from `from` in the city, in order, under `community` (null: the city's default, which the answer names). */
export function cityDayRange(city: City, community: ZmanimCommunity | null, from: string, days: number): ZmanimCountedDay[] {
  const place = cityPlace(city);
  const custom = community ?? defaultCommunity(city);
  const options: ZmanListOptions = { memo: new Map(), quiet: true };
  return Array.from({ length: days }, (_, i) => {
    const day = addDaysToDate(from, i);
    return { ...zmanDayForPlace(place, custom, day, options), place: { source: 'city', slug: city.slug }, counts: zmanDayCounts(place, custom, day, options) };
  });
}
