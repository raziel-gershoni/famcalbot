/**
 * GET /api/zmanim/city: several days' zmanim in a row at a listed city, for the zmanim screen of someone without an account
 * (spec docs/superpowers/specs/2026-12-26-zmanim-visitor-design.md §2). No credential.
 *
 *   ?city=<slug>&from=<yyyy-MM-dd>&days=<n>[&community=<sephardi|ashkenazi|chabad>]     (1 to 14 days, all inside the picker's years)
 *
 * It answers { days } (ZmanimDaysResponse), each day what GET /api/zmanim answers for a range; with no community, by the
 * city's default, which the answer names. A city's days do not change, so a browser may keep them for an hour.
 *
 * - 400 for a city that is not listed, a range or a community that is not one; 429 with Retry-After past the limit
 *   (page-limit.ts cityDaysVerdict: every request counts, a refused one too, by the address the proxy reads).
 * - No database and no Redis, and nothing here logs what was asked or by whom: not the city, the custom, the days or the address.
 */

import { NextRequest, NextResponse } from 'next/server';
import { captureError } from '@/src/lib/error-capture';
import { cityDaysVerdict } from '@/src/lib/page-limit';
import { RANGE_DETAIL, rangeOf } from '@/src/lib/zmanim-range';
import type { ZmanimDaysResponse } from '@/src/lib/calendar-view/zmanim-list';
import { json } from '@/src/services/calendar-write/respond';
import { isCommunity } from '@/src/services/zmanim/sets';
import { cityBySlug } from '@/src/site/cities';
import { cityDayRange } from '@/src/site/zmanim/city-days';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const refused = (detail: string): NextResponse => json({ error: 'bad_request', detail }, 400);

export async function GET(request: NextRequest) {
  const verdict = cityDaysVerdict(request.headers.get('x-real-ip'), Date.now());
  if (!verdict.ok) {
    const answer = json({ error: 'rate_limited' }, 429);
    answer.headers.set('Retry-After', String(verdict.retryAfterS));
    return answer;
  }
  const params = request.nextUrl.searchParams;
  const city = cityBySlug(params.get('city') ?? '');
  if (!city) return refused('city is not one of the listed cities');
  const range = rangeOf(params);
  if (range === null || range === 'bad') return refused(RANGE_DETAIL);
  const community = params.get('community');
  if (community !== null && !isCommunity(community)) return refused('community is sephardi, ashkenazi or chabad');
  try {
    const body: ZmanimDaysResponse = { days: cityDayRange(city, community, range.from, range.days) };
    return NextResponse.json(body, { headers: { 'Cache-Control': 'public, max-age=3600' } });
  } catch (err) {
    captureError(err, 'zmanim-city', {});
    return json({ error: 'internal_error' }, 500);
  }
}
