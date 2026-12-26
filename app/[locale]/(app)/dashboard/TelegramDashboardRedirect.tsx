'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { NoCredentialCard, PageLoader, startMiniApp, VisitorZmanim } from '../PageGate';
import type { GateLinks } from '@/src/lib/gate-links';
import { homeLinkQuery, pendingHomeLink, type HomeLink } from '@/src/lib/home-link';
import { initDataUserId, readInitData } from '@/src/lib/read-init-data';
import { moveIntoTelegram } from '@/src/lib/telegram-browser';
import { ensureTelegramSdk } from '@/src/lib/telegram-sdk';

interface TelegramDashboardRedirectProps {
  locale: string;
  /** Where the no-credential card sends someone (gateLinks(), from the server's env). */
  links: GateLinks;
  /** The home's screen that the page's own address stands for (/zman); without it the launch's or the address's link. */
  opens?: HomeLink;
}

export default function TelegramDashboardRedirect({ locale, links, opens }: TelegramDashboardRedirectProps) {
  const router = useRouter();
  // No Telegram user to send on: PageGate's card, in a browser or inside Telegram; for a link to the zmanim, the zmanim themselves
  const [gate, setGate] = useState<'browser' | 'telegram' | null>(null);

  useEffect(() => {
    // With Telegram's SDK: ready() first thing (full height before the dashboard loads; the dashboard's own
    // look, no colour of ours on Telegram's header: its AppScreen gives Telegram the sky's colours), then the
    // user on to their dashboard
    const go = () => {
      const tg = window.Telegram?.WebApp;
      if (tg) startMiniApp();
      // The SDK's user, or with no SDK (it did not load, even on its one more try) the launch's signed initData's: the
      // dashboard's PageGate proves that initData as it does with the SDK
      const initData = readInitData();
      const userId = tg ? tg.initDataUnsafe?.user?.id : initDataUserId(initData);
      if (userId) {
        // A link to one of the home's screens (t.me/<bot>?startapp=zmanim) goes on with the user
        const link = homeLinkQuery(opens ?? pendingHomeLink());
        router.push(`/${locale}/dashboard?user_id=${userId}${link}`);
        return;
      }
      // No Telegram user: a browser (a stale or used WhatsApp magic link lands here), or a launch without one. The SDK
      // defines Telegram.WebApp in any browser.
      setGate(initData ? 'telegram' : 'browser');
      // The zmanim link tapped in a chat opens Telegram's own browser: on into the app there, over the visitor's circle
      if ((opens ?? pendingHomeLink()) === 'zmanim') moveIntoTelegram(links.zmanim);
    };

    if (window.Telegram?.WebApp) {
      go();
      return;
    }
    // The SDK did not load (Next hydrates after a failed load): its one more try (src/lib/telegram-sdk.ts), then the same steps
    let cancelled = false;
    void ensureTelegramSdk().then(() => {
      if (!cancelled) go();
    });
    return () => {
      cancelled = true;
    };
  }, [router, locale, opens, links.zmanim]);

  if (gate) {
    if ((opens ?? pendingHomeLink()) === 'zmanim') return <VisitorZmanim locale={locale} inTelegram={gate === 'telegram'} links={links} />;
    return <NoCredentialCard inTelegram={gate === 'telegram'} links={links} />;
  }

  // The dashboard's own loader, the one PageGate shows while the home loads
  return <PageLoader />;
}
