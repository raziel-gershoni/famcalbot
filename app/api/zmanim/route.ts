/**
 * GET /api/zmanim: a day's zmanim at the person's place (the home's sky and its header's two lines), or several days' in a row (the
 * home's zmanim screen).
 *
 *   ?user_id=<id>&date=<yyyy-MM-dd>             (no date: today in the person's zone)
 *   ?user_id=<id>&from=<yyyy-MM-dd>&days=<n>    (1 to 14 days, all inside the picker's years)
 *   X-Telegram-Init-Data: <initData>     (or the __Host-famcal_session cookie in a browser)
 *
 * The answer is a ZmanimListResponse (src/lib/calendar-view/zmanim-list.ts): the day, the zone, the community, where the
 * times are counted (the saved place, the zone's main city, or none), the rows in the order of the day (the candle
 * lighting, the day's own time, and the end of Shabbat or Yom Tov on the days they fall) and the halachic hour. The client words it; the
 * instants come from src/services/zmanim only (zmanDayList). Authenticated like the editor's info.
 *
 * A range answers { days } (ZmanimDaysResponse): each day is the single form's answer for it, with `counts` beside it, what
 * the zmanim screen's drawing and sentences count by (spec docs/superpowers/specs/2026-12-25-zmanim-levels-design.md §3).
 */

import { NextRequest } from 'next/server';
import { verifyUserAuth } from '@/src/lib/api-auth';
import { calendarRateLimiter } from '@/src/lib/rate-limit';
import { requestInitData } from '@/src/lib/request-init-data';
import { captureError } from '@/src/lib/error-capture';
import { loggable } from '@/src/lib/oauth-state';
import { resolveUserTimezone } from '@/src/lib/timezone';
import { PICKER_MAX_DAY, PICKER_MIN_DAY, isDayKey } from '@/src/lib/calendar-view/picker-model';
import { ZMANIM_RANGE_MAX_DAYS, type ZmanimDaysResponse } from '@/src/lib/calendar-view/zmanim-list';
import { zmanDayList, zmanDayRange } from '@/src/services/zmanim/reminder-times';
import { addDaysToDate, localDate } from '@/src/utils/day-events';
import { authFailure, json } from '@/src/services/calendar-write/respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** A day the picker offers. */
const isPickerDay = (day: string): boolean => isDayKey(day) && day >= PICKER_MIN_DAY && day <= PICKER_MAX_DAY;

/** The range a request asks for: null when it asks for none, 'bad' when it is not one. */
function rangeOf(params: URLSearchParams): { from: string; days: number } | 'bad' | null {
  const [from, count] = [params.get('from'), params.get('days')];
  if (from === null && count === null) return null;
  const days = count !== null && /^\d{1,2}$/.test(count) ? Number(count) : 0;
  if (from === null || params.has('date') || days < 1 || days > ZMANIM_RANGE_MAX_DAYS) return 'bad';
  return isPickerDay(from) && isPickerDay(addDaysToDate(from, days - 1)) ? { from, days } : 'bad';
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  // A GET has no body: the init data comes from the header only, never the query.
  const auth = await verifyUserAuth(request, params.get('user_id'), requestInitData(request), calendarRateLimiter, 'zmanim');
  if (!auth.success) return authFailure(auth.response);
  const user = auth.user;
  const range = rangeOf(params);
  if (range === 'bad') {
    const asked = ['from', 'days', 'date'].map((name) => `${name}=${params.has(name) ? loggable(params.get(name) ?? '') : 'none'}`).join(' ');
    console.warn(`[zmanim] user ${user.id} asked for days that are not a range (${asked}): refused`);
    return json({ error: 'bad_request', detail: `from is a yyyy-MM-dd day and days a whole number from 1 to ${ZMANIM_RANGE_MAX_DAYS}, with no date, all between ${PICKER_MIN_DAY} and ${PICKER_MAX_DAY}` }, 400);
  }
  const date = params.get('date');
  if (date !== null && !isPickerDay(date)) {
    console.warn(`[zmanim] user ${user.id} asked for a day that is not one (${loggable(date)}): refused`);
    return json({ error: 'bad_request', detail: `date is a yyyy-MM-dd day between ${PICKER_MIN_DAY} and ${PICKER_MAX_DAY}` }, 400);
  }
  try {
    const zone = await resolveUserTimezone(user);
    if (range) return json({ days: await zmanDayRange(user, zone, range.from, range.days) } satisfies ZmanimDaysResponse);
    return json(await zmanDayList(user, zone, date ?? localDate(new Date(), zone)));
  } catch (err) {
    // No place or titles in the context: the user id only.
    captureError(err, 'zmanim-list', { user_id: user.id });
    return json({ error: 'internal_error' }, 500);
  }
}
