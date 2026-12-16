import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { LegalPage } from '@/components/site/LegalPage';
import { siteMetadata } from '@/src/site/seo';

// The privacy page (spec 2026-10-28-public-website §7): its text in messages (legal.privacy), drawn by LegalPage. Static per locale.

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale });
  return siteMetadata({ locale, path: '/privacy', title: t('site.meta.privacy.title'), description: t('site.meta.privacy.description'), siteName: t('common.appName'), imageAlt: t('landing.meta.ogImageAlt') });
}

export default async function Page({ params }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <LegalPage locale={locale} doc="privacy" />;
}
