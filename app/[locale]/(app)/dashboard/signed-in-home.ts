import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { homeLinkQuery, type HomeLink } from '@/src/lib/home-link';
import { SESSION_COOKIE_NAME, validateSessionToken } from '@/src/lib/session-auth';
import { localeHref } from '@/src/site/zmanim/links';
import { normalizeLocale } from '@/src/utils/locale';

/**
 * A browser with a session (signed in on the website, or by a WhatsApp link) goes on to its own calendar: the cookie names the DB id.
 * Only its signature is checked here. page-data checks it against the row and clears a refused cookie with its answer, so a revoked one
 * lands on the gate once and does not come back here signed in. `link`: the home's screen to open there. Without a session it returns.
 */
export async function sendSignedInHome(locale: string, link: HomeLink | null): Promise<void> {
  const cookie = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  const session = cookie ? validateSessionToken(cookie) : null;
  if (session) redirect(localeHref(normalizeLocale(locale), `/dashboard?user_id=${session.userId}${homeLinkQuery(link)}`));
}
