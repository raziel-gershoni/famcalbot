import createMiddleware from 'next-intl/middleware';
import { NextResponse, type NextRequest } from 'next/server';
import { routing } from './i18n/routing';
import { cityPageVerdict } from './src/lib/page-limit';
import { limitPage } from './src/lib/page-limit-page';

// Every page request passes here: first the zmanim city pages' request limit (src/lib/page-limit.ts: 60 city pages a
// minute from one address, then 429 with Retry-After until the minute ends and a one-line page in the visitor's
// language), then next-intl's locale handling.
//
// An address that names its language is served in it. next-intl does so for /he and /ru; /en/... it sends to the bare
// path (i18n/routing.ts, 'as-needed') with the choice in its NEXT_LOCALE cookie. That is right for the website, whose
// English pages have one address each. For the app's own pages it is not: Telegram Web shows them in a frame on another
// site, where the browser keeps no cookie of ours, so the bare path went by the browser's language, and an English
// account in a Hebrew browser was moved between /he/dashboard and /en/dashboard with no end. So an app page under /en is
// served there, with the same cookie for the bare links that follow (scripts/smoke-locale-move.ts #5, #6).

const intl = createMiddleware(routing);
const intlAsWritten = createMiddleware({ ...routing, localePrefix: 'always' });

/** The app's pages: the folders of app/[locale]/(app) and (link) (held equal by scripts/smoke-locale-move.ts). */
const APP_PAGES = ['admin-panel', 'calendars', 'dashboard', 'feedback', 'invite', 'pair', 'select-calendars', 'settings', 'share-story', 'subscription', 'zman'];
const ENGLISH_APP_PAGE = new RegExp(`^/${routing.defaultLocale}/(?:${APP_PAGES.join('|')})(?:/|$)`);

export default function proxy(request: NextRequest) {
  const verdict = cityPageVerdict(
    {
      path: request.nextUrl.pathname,
      address: request.headers.get('x-real-ip'),
    },
    Date.now(),
  );
  if (!verdict.ok) {
    return new NextResponse(limitPage(request.nextUrl.pathname).html, {
      status: 429,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Retry-After': String(verdict.retryAfterS), 'Cache-Control': 'no-store' },
    });
  }
  return ENGLISH_APP_PAGE.test(request.nextUrl.pathname) ? intlAsWritten(request) : intl(request);
}

export const config = {
  matcher: ['/((?!api|_next|_vercel|refresh-token|oauth-callback|oauth-complete|.*\\..*).*)',],
};
