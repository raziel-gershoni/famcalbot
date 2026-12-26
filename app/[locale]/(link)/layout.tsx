import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { locales, type Locale } from '@/i18n';
import { DOCUMENT_CSS } from '@/components/app-ui/document-css';
import { LAUNCH_THEME_SCRIPT } from '@/src/lib/telegram-sdk';
import '@fontsource/rubik/400.css';
import '@fontsource/rubik/500.css';
import '@fontsource/rubik/600.css';
import '@fontsource/rubik/700.css';
import '../../globals.css';

// The root layout of the zmanim link (/zman, the one address given to everybody; spec docs/superpowers/specs/2026-12-27-zman-link-design.md):
// the Mini App's document (../(app)/layout.tsx) without Telegram's script. Next starts a page only after that script came or failed, and
// where telegram.org is silently blocked (a filtered line, a country) it does neither: the link would turn its spinner for minutes for
// people who have nothing to do with Telegram. Its page needs none of it: Telegram's own browser is told by its bridge, and a launch inside
// Telegram loads the script by itself (ensureTelegramSdk). The launch theme stays, for that launch.

export { generateMetadata, generateStaticParams, viewport } from '../(app)/layout';

export default async function LinkLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!locales.includes(locale as Locale)) {
    notFound();
  }
  const messages = await getMessages();

  return (
    <html lang={locale} dir={locale === 'he' ? 'rtl' : 'ltr'}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: LAUNCH_THEME_SCRIPT }} />
        <style>{DOCUMENT_CSS}</style>
      </head>
      <body>
        <NextIntlClientProvider messages={messages}>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
