import { NextIntlClientProvider } from 'next-intl';
import { getMessages, getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import Script from 'next/script';
import { locales, type Locale } from '@/i18n';
import type { Metadata, Viewport } from 'next';
import { APP_TOKENS } from '@/components/app-ui/tokens';
import { TelegramSdkCheck } from '@/components/app-ui/TelegramSdkCheck';
import { LAUNCH_THEME_SCRIPT, TELEGRAM_SDK_URL } from '@/src/lib/telegram-sdk';
import '@fontsource/rubik/400.css';
import '@fontsource/rubik/500.css';
import '@fontsource/rubik/600.css';
import '@fontsource/rubik/700.css';
import '../../globals.css';

// The Mini App's root layout (spec 2026-10-28-public-website §6.1): every page that opens inside Telegram, or in a
// browser from the bot's magic link. The public pages have their own root layout (../(site)/layout.tsx); moving
// between the two is a full page load. URLs don't change: route groups add nothing to the path.
//
// - The Telegram SDK loads before the app (beforeInteractive), so the pages read Telegram.WebApp on their first render.
//   Telegram's theme does not wait for it: the launch theme script, the first of <head>'s own children (before the SDK's
//   script and the body), writes it before the first paint. TelegramSdkCheck reports an SDK that did not load, and the
//   pages that draw after its one more try (PageGate, TelegramDashboardRedirect) load it once more (src/lib/telegram-sdk.ts).
// - No zoom (the Mini App is an app, not a document), 16 px inputs (iOS zooms into anything smaller) and
//   touch-action: manipulation (no double-tap zoom).
// - The typeface is Rubik, served from the app's own build (@fontsource/rubik's 400 to 700, which the screens use; each
//   weight's Hebrew, Latin and Cyrillic files load only for the characters a page draws), never from Google's servers.
// - Every page here is private to its person: none is indexed. The tab's title, in a browser, is the brand alone.
// - The whole message catalogue reaches the client, as the pages read many namespaces.

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  // The installed app's bar (app/manifest.ts holds the light one) follows the device's light or dark, as the screens do
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: APP_TOKENS.light.bg },
    { media: '(prefers-color-scheme: dark)', color: APP_TOKENS.dark.bg },
  ],
};

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale: locales.includes(locale as Locale) ? locale : 'en', namespace: 'common' });
  return { title: t('appName'), robots: { index: false, follow: false } };
}

export function generateStaticParams() {
  return locales.map((locale) => ({ locale }));
}

export default async function AppLayout({ children, params }: { children: React.ReactNode; params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!locales.includes(locale as Locale)) {
    notFound();
  }
  const messages = await getMessages();

  return (
    <html lang={locale} dir={locale === 'he' ? 'rtl' : 'ltr'}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: LAUNCH_THEME_SCRIPT }} />
        <Script src={TELEGRAM_SDK_URL} strategy="beforeInteractive" />
        <style>{`
          /* Prevent iOS auto-zoom on input focus (requires 16px minimum) */
          input, select, textarea {
            font-size: 16px !important;
          }
          /* Disable touch manipulation zoom */
          html {
            touch-action: manipulation;
          }
        `}</style>
      </head>
      <body>
        <TelegramSdkCheck />
        <NextIntlClientProvider messages={messages}>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
