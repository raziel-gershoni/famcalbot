import { getTranslations } from 'next-intl/server';
import { routing } from '@/i18n/routing';
import { webManifest } from '@/src/site/manifest';
import { ZMAN_LINK_PATH } from '@/src/site/zman-link';

// The zmanim link's own web app manifest, one per language (/zman-manifest/he.webmanifest; the page's metadata names it): someone who adds
// the circle to the Home Screen gets it there, under the zmanim's name, where the site's manifest would open the calendar's sign-in. Its
// id is its own address, so a phone does not take it for the app. A path with a dot, so the proxy adds no locale.

export const dynamic = 'force-static';
export const dynamicParams = false;

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ file: `${locale}.webmanifest` }));
}

export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  const locale = routing.locales.find((l) => file === `${l}.webmanifest`);
  if (!locale) return new Response('Not found', { status: 404 });
  const t = await getTranslations({ locale });
  // Always with its language, English too: the proxy serves /en/zman as it is written
  const startUrl = `/${locale}${ZMAN_LINK_PATH}`;
  return Response.json({ ...webManifest({ name: t('calendarHome.zmanimList.titleOther'), startUrl }), id: startUrl }, { headers: { 'Content-Type': 'application/manifest+json' } });
}
