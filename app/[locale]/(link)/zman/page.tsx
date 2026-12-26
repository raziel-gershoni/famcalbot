import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { gateLinks } from '@/src/lib/gate-links';
import { SITE_URL } from '@/src/site/config';
import { siteMetadata } from '@/src/site/seo';
import { ZMAN_LINK_PATH } from '@/src/site/zman-link';
import { sendSignedInHome } from '../../(app)/dashboard/signed-in-home';
import TelegramDashboardRedirect from '../../(app)/dashboard/TelegramDashboardRedirect';

// zehayom.app/zman, the one link to the zmanim screen for everybody (spec docs/superpowers/specs/2026-12-27-zman-link-design.md): a
// signed-in browser goes on to its own home, on the circle; a page opened from a chat in Telegram moves into the app there; anyone else
// gets the visitor's circle at this address. A chat shows it with a picture of the circle (/og/zman-<locale>.png, src/site/og-zman.tsx).
// It waits for nothing of Telegram's (../layout.tsx). Added to the Home Screen it opens here again (app/zman-manifest). Kept out of search,
// like the app's pages: the city pages (/zmanim) are the ones to find.

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale });
  return {
    ...siteMetadata({
      locale,
      path: ZMAN_LINK_PATH,
      title: t('zmanimSite.link.title'),
      description: t('zmanimSite.link.description'),
      siteName: t('common.appName'),
      imageAlt: t('zmanimSite.link.imageAlt'),
      image: `/og/zman-${locale}.png`,
      absoluteTitle: true,
    }),
    metadataBase: new URL(SITE_URL),
    manifest: `/zman-manifest/${locale}.webmanifest`,
    robots: { index: false, follow: false },
  };
}

export default async function ZmanLinkPage({ params }: Props) {
  const { locale } = await params;
  await sendSignedInHome(locale, 'zmanim');
  return <TelegramDashboardRedirect locale={locale} links={gateLinks()} opens="zmanim" />;
}
