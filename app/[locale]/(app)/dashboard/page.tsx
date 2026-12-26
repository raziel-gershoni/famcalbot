import TelegramDashboardRedirect from './TelegramDashboardRedirect';
import PageGate from '../PageGate';
import { gateLinks } from '@/src/lib/gate-links';
import { readHomeLink } from '@/src/lib/home-link';
import { sendSignedInHome } from './signed-in-home';

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ user_id?: string; open?: string; tgWebAppStartParam?: string }>;
}

export default async function DashboardPage({ params, searchParams }: PageProps) {
  // Await params and searchParams (Next.js 15+ requirement)
  const { locale } = await params;
  const searchParamsData = await searchParams;
  const userId = searchParamsData.user_id ? parseInt(searchParamsData.user_id) : null;

  if (!userId) {
    // A link to one of the home's screens (?open=zmanim; Telegram writes ?tgWebAppStartParam) goes on with a signed-in browser
    await sendSignedInHome(locale, readHomeLink(searchParamsData.open || searchParamsData.tgWebAppStartParam));

    // No session: the Telegram redirect reads initData, else shows the no-credential card
    return <TelegramDashboardRedirect locale={locale} links={gateLinks()} />;
  }

  // No user data in the server HTML: PageGate loads it through /api/page-data
  // (src/lib/page-data.ts), which proves the user first.
  return <PageGate page="dashboard" userId={userId} locale={locale} links={gateLinks()} />;
}
