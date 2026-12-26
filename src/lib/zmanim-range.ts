// The days a zmanim request may ask for: `from` (yyyy-MM-dd) and `days` (1 to ZMANIM_RANGE_MAX_DAYS), all inside the
// picker's years. Read in one place for the signed route (GET /api/zmanim) and the listed cities' one with no account
// (GET /api/zmanim/city), so both take and refuse the same ranges. Pure.

import { PICKER_MAX_DAY, PICKER_MIN_DAY, isDayKey } from './calendar-view/picker-model';
import { ZMANIM_RANGE_MAX_DAYS } from './calendar-view/zmanim-list';
import { addDaysToDate } from '../utils/day-events';

/** What a refused range is told. */
export const RANGE_DETAIL = `from is a yyyy-MM-dd day and days a whole number from 1 to ${ZMANIM_RANGE_MAX_DAYS}, with no date, all between ${PICKER_MIN_DAY} and ${PICKER_MAX_DAY}`;

/** A day the picker offers. */
export const isPickerDay = (day: string): boolean => isDayKey(day) && day >= PICKER_MIN_DAY && day <= PICKER_MAX_DAY;

/** The range a request asks for: null when it asks for none, 'bad' when it is not one. */
export function rangeOf(params: URLSearchParams): { from: string; days: number } | 'bad' | null {
  const [from, count] = [params.get('from'), params.get('days')];
  if (from === null && count === null) return null;
  const days = count !== null && /^\d{1,2}$/.test(count) ? Number(count) : 0;
  if (from === null || params.has('date') || days < 1 || days > ZMANIM_RANGE_MAX_DAYS) return 'bad';
  return isPickerDay(from) && isPickerDay(addDaysToDate(from, days - 1)) ? { from, days } : 'bad';
}
