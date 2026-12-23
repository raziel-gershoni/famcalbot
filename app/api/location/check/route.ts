/**
 * POST /api/location/check { user_id (query), place, initData }: the check of a place typed in Settings, made by the
 * server (the final review's M-3), so the person's browser never calls OpenStreetMap for it and OpenStreetMap sees our
 * server's address, not theirs. The app's one place search (src/lib/place-search.ts; English names, so a collapsed
 * address is stored forward-geocodable), read by src/lib/location-place.ts. Answers { check }: valid (with the name to
 * store), notFound, or failed (Nominatim could not say: logged, never with the place's name).
 *
 * The person is authenticated like Settings' own save (Telegram initData or the WhatsApp session), on the general rate
 * limit: a place is checked each time the sheet closes on a new one.
 */

import { NextRequest, NextResponse } from 'next/server';
import { verifyUserAuth } from '@/src/lib/api-auth';
import { generalRateLimiter } from '@/src/lib/rate-limit';
import { captureError } from '@/src/lib/error-capture';
import { checkFromHit, MAX_LOCATION_LENGTH, type LocationCheck } from '@/src/lib/location-place';
import { searchPlace } from '@/src/lib/place-search';

export const dynamic = 'force-dynamic';

/** An error's text with the place cut out (plain and URL-encoded): a place is the person's free text, never logged. */
function withoutPlace(error: unknown, place: string): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return place ? text.split(place).join('[place]').split(encodeURIComponent(place)).join('[place]') : text;
}

export async function POST(request: NextRequest) {
  let place = '';
  let checkedFor = '';
  try {
    const userId = new URL(request.url).searchParams.get('user_id');
    const body = (await request.json()) as { place?: unknown; initData?: string };
    const auth = await verifyUserAuth(request, userId, body.initData, generalRateLimiter, 'location-check');
    if (!auth.success) return auth.response;

    if (typeof body.place !== 'string' || body.place.length > MAX_LOCATION_LENGTH) {
      return NextResponse.json({ error: `place is required, a string of at most ${MAX_LOCATION_LENGTH} characters` }, { status: 400 });
    }
    place = body.place.trim();
    checkedFor = ` for user ${auth.user.id}`;
    if (!place) return NextResponse.json({ check: { kind: 'valid', normalized: '' } satisfies LocationCheck });

    // Names we may store come back in English (as the reverse lookup asks), or a collapsed address lands in the local script
    return NextResponse.json({ check: checkFromHit(await searchPlace(place, { language: 'en' }), place) });
  } catch (error) {
    // Never the place's name: the error of a fetch can carry the URL, which holds it
    const why = withoutPlace(error, place);
    console.error(`[location-check] the check failed${checkedFor}: ${why}`);
    captureError(new Error(`The location check failed: ${why}`), 'location-check', { api_route: '/api/location/check' }, 'warning');
    return NextResponse.json({ check: { kind: 'failed' } satisfies LocationCheck });
  }
}
