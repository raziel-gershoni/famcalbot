// Settings → Sign in on the web → Remove (web sign-in spec §4, §2.13, §2.17).
//
// POST /api/signin-methods/remove?user_id=…  body { which: 'google' | 'email' | 'calendar-google', endpoint?: string }
//   endpoint: this browser's push subscription (6c-2 spec §2.4), whose device is kept when every other one of the
//   account is deleted with the sessions; absent or null keeps none. One we would not accept (not https, not a URL, too
//   long, a host that is not a push service, not a string) matches no stored device, so it keeps none too: the removal
//   goes ahead and one line says so (the endpoint is never logged).
//   → { ok: true, methods }. When something was removed (or the calendar switch turned off), every web session of the
//     account ends (sessionsValidAfter), and the device this came from, when it is a web session, gets a fresh cookie
//     with the same method and a sign-in time of now, so it stays signed in. The cookie keeps its proved-at
//     (reissueSessionToken): a removal is no sign-in, so it never restarts Connect Telegram's hour (web sign-up spec
//     §2.9). A WhatsApp link's cookie keeps its own expiry (spec §2.4: never renewed); a web session gets a full new
//     life. A removal that found nothing changes nothing and sets no cookie (the device's own still works). Any Google
//     removal turns the calendar's Google account off (googleCalendarSignIn). `methods` is null when the list can't be
//     read after a finished removal: Settings reads it again.
//   → 409 last-way: the account's only durable way to sign in (web sign-up spec 2026-11-03 §2.12; removeSignInMethod
//     counts with the account's row locked), nothing removed and no cookie set.
//   → 400 invalid for anything else (Telegram and WhatsApp can't be removed here), 500 failed.
//
// Security: Origin and JSON first, then verifyUserAuth with the settings limiter; acts on the proved user only.

import { NextRequest, NextResponse } from 'next/server';
import { verifyUserAuth } from '@/src/lib/api-auth';
import { requestInitData } from '@/src/lib/request-init-data';
import { settingsRateLimiter } from '@/src/lib/rate-limit';
import { captureSignInFailure, SafeSignInError, safeErrorSummary } from '@/src/services/web-signin/safe-error';
import { captureError } from '@/src/lib/error-capture';
import { refuseCrossSite } from '@/src/lib/same-origin';
import { reissueSessionToken, setSessionCookie } from '@/src/lib/session-auth';
import { getUserById } from '@/src/services/user-service';
import { listSignInMethods, removeSignInMethod, type RemovableWay, type SignInMethodsView } from '@/src/services/web-signin/identities';
import { isValidEndpoint } from '@/src/services/web-push/devices';

export const dynamic = 'force-dynamic';

const WAYS: readonly RemovableWay[] = ['google', 'email', 'calendar-google'];
const isWay = (value: unknown): value is RemovableWay => typeof value === 'string' && (WAYS as readonly string[]).includes(value);

export async function POST(request: NextRequest) {
  const refused = refuseCrossSite(request);
  if (refused) return refused;
  let userId: number | undefined;
  try {
    // A body that is not JSON is read as no body; the fact is logged, never the parse message
    const body = await request.json().catch(() => {
      console.warn('[signin-methods] the body is not JSON');
      return null;
    });
    const auth = await verifyUserAuth(request, request.nextUrl.searchParams.get('user_id'), requestInitData(request, body), settingsRateLimiter, 'signin-methods-remove');
    if (!auth.success) return auth.response;
    userId = auth.user.id;
    const which: unknown = body?.which;
    if (!isWay(which)) {
      console.warn(`[signin-methods] user ${userId}: refused a removal of an unknown way`);
      return NextResponse.json({ ok: false, error: 'invalid' }, { status: 400 });
    }
    // This browser's push subscription, so its device stays (never logged: it is a capability). One that is not valid
    // (a push host outside PUSH_SERVICE_HOSTS, say) matches no stored row, so it keeps none: refusing the whole removal
    // for it would leave the person unable to remove a way in that browser.
    const sent: unknown = body?.endpoint ?? null;
    const endpoint = isValidEndpoint(sent) ? sent : null;
    if (sent !== null && endpoint === null) console.warn(`[signin-methods] user ${userId}: kept no device: endpoint not valid`);
    // Only a web session stays signed in after the removal, so only its browser keeps its device
    const keep = auth.via === 'session' ? endpoint : null;
    const outcome = await removeSignInMethod(userId, which, keep);
    if (outcome === 'last-way') {
      return NextResponse.json({ ok: false, error: 'last-way' }, { status: 409 });
    }
    let session: { token: string; maxAgeSec?: number } | null = null;
    if (auth.via === 'session' && outcome === 'removed') {
      // Signed in now, so after the new sessionsValidAfter: this device stays signed in, every other one is out. The
      // proved-at is the session's own. A WhatsApp link is never renewed: its cookie keeps the link's own expiry and
      // only the seconds left.
      const keep = auth.session.method === 'wa' ? auth.session.exp : null;
      const token = reissueSessionToken(auth.session, { signedInAt: Date.now(), ...(keep === null ? {} : { exp: keep }) });
      session = { token, ...(keep === null ? {} : { maxAgeSec: Math.max(1, keep - Math.floor(Date.now() / 1000)) }) };
    }
    let methods: SignInMethodsView | null = null;
    try {
      methods = await listSignInMethods((await getUserById(userId)) ?? auth.user);
    } catch (error) {
      captureError(new SafeSignInError(`signin-methods-list: ${safeErrorSummary(error)}`), 'signin-methods-list', { user_id: userId }, 'warning');
    }
    const response = NextResponse.json({ ok: true, methods });
    if (session) setSessionCookie(response, session.token, session.maxAgeSec === undefined ? undefined : { maxAgeSec: session.maxAgeSec });
    return response;
  } catch (error) {
    captureSignInFailure(error, 'signin-methods-remove', { user_id: userId });
    return NextResponse.json({ ok: false, error: 'failed' }, { status: 500 });
  }
}
