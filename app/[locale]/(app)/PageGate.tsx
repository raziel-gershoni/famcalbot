'use client';

// The [locale] Mini App pages render no user data on the server. This gate loads it
// with one authenticated POST to /api/page-data (Telegram initData first; a WhatsApp
// magic-link session rides along as the same-origin cookie), then renders the page's
// own client component with the same props it always had. A locale mismatch becomes a
// full page load in the person's language (moveInApp), a notice renders the page's static notice, and 401/403/404 show the
// pageGate card instead of anyone's data, with a way back to the chat; for a link to the zmanim (home-link.ts), 401 and 404
// show the zmanim screen of someone without an account instead (ZmanimVisitor), in their Telegram's language. The dashboard is
// the calendar home, inside its own chunk-load boundary. Every page is drawn in the app's own look (the home's tokens, no
// colour of ours on Telegram's chrome); Settings', Subscription's, Pair's, Calendars' and Select calendars' sit on the
// grouped ground.

import { Component, useEffect, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { notFound, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { AppScreen } from '@/components/app-ui/AppScreen';
import { StateCard } from '@/components/app-ui/StateCard';
import type { PageDataResult, PageName, PageNotice, PagePropsMap } from '@/src/lib/page-data';
import { moveInApp } from '@/src/lib/locale-move';
import type { CalendarHomeProps } from '@/src/lib/calendar-view/home-props';
import type { GateLinks } from '@/src/lib/gate-links';
import { homeLinkQuery, pendingHomeLink } from '@/src/lib/home-link';
import { closeMiniApp, openTelegramLink, startTelegramView } from '@/src/lib/telegram-ui';
import { ensureTelegramSdk } from '@/src/lib/telegram-sdk';
import { readInitData } from '@/src/lib/read-init-data';
import { ensureSkyTimes } from '@/src/lib/sky/sky-times';
import { moveIntoTelegram } from '@/src/lib/telegram-browser';
import { takeVisitorLanguage } from '@/src/lib/visitor-language';
import { signInHref } from '@/src/site/signin';
import { CHUNK_RELOAD_KEY, isChunkLoadError, reloadOnce } from '@/src/lib/calendar-view/reload-guard';

/**
 * What a page's own screen is drawn on, where it is not the plain ground: Settings', Subscription's, Pair's, Calendars' and
 * Select calendars' cards sit on the secondary one. Their loader takes the same, so Telegram's header and the page do not change colour when the
 * page arrives. The gate's and the error's cards are a different screen and stay plain.
 */
type Ground = 'grouped';
const GROUND: Partial<Record<PageName, Ground>> = {
  settings: 'grouped',
  subscription: 'grouped',
  pair: 'grouped',
  calendars: 'grouped',
  'select-calendars': 'grouped',
};

/** The loader: the home's own background, one spinner and the loading text for a screen reader (on the ground its page is drawn on). Exported for the dashboard's redirect, which shows the dashboard's own. */
export function PageLoader({ label, ground }: { label?: string; ground?: Ground }) {
  const t = useTranslations('pageGate');
  return (
    <AppScreen ground={ground}>
      <div className="ch-loader" role="status">
        <Loader2 size={32} className="ch-spin" aria-hidden="true" />
        <span className="ch-visually-hidden">{label ?? t('loading')}</span>
      </div>
    </AppScreen>
  );
}

/**
 * Telegram's start at once, not after the data round trip: startTelegramView (ready, expand,
 * swipe-down off, and on a phone one fullscreen request per launch), the one start of every
 * Mini App page. The page sets no colour of its own: its AppScreen gives Telegram the sky's
 * top colour for the header and the page's ground for the background (the soft surface in a
 * light page for a grouped screen, whose loader is grouped too).
 */
export function startMiniApp() {
  startTelegramView();
}

const appLoader = () => <PageLoader />;
const groupedAppLoader = () => <PageLoader ground="grouped" />;

// Each page's existing client component, loaded only once its data has arrived.
// The calendar home (spec §7.1), behind the dashboard's own loader; it applies its look on mount.
const CalendarHome = dynamic(() => import('./dashboard/CalendarHome'), { loading: appLoader });
// The zmanim screen for someone without an account, in place of the card.
const ZmanimVisitor = dynamic(() => import('./dashboard/ZmanimVisitor'), { loading: appLoader });
const Settings = dynamic(() => import('./settings/SettingsClient'), { loading: groupedAppLoader });
const SelectCalendars = dynamic(() => import('./select-calendars/SelectCalendarsClient'), { loading: groupedAppLoader });
const Subscription = dynamic(() => import('./subscription/SubscriptionClient'), { loading: groupedAppLoader });
const Calendars = dynamic(() => import('./calendars/CalendarsClient'), { loading: groupedAppLoader });
const Pair = dynamic(() => import('./pair/PairClient'), { loading: groupedAppLoader });

/** Starts fetching a page's chunk while its data is in flight. */
const PRELOAD: Record<PageName, () => Promise<unknown>> = {
  dashboard: () => import('./dashboard/CalendarHome'),
  settings: () => import('./settings/SettingsClient'),
  'select-calendars': () => import('./select-calendars/SelectCalendarsClient'),
  subscription: () => import('./subscription/SubscriptionClient'),
  calendars: () => import('./calendars/CalendarsClient'),
  pair: () => import('./pair/PairClient'),
};

const FAMCAL_ONLY: CalendarHomeProps['sources'] = ['famcal'];

/**
 * The calendar home's props from the dashboard's (spec §7.1). user.id stays the page's
 * ?user_id. The trial's days left show only for a trialing user who isn't an early
 * adopter, and hasLocation feeds the location banner (spec §7.2).
 */
function calendarHomeProps(p: PagePropsMap['dashboard']): CalendarHomeProps {
  return {
    user: { id: p.user.id, name: p.user.name, isAdmin: p.user.isAdmin },
    locale: p.locale,
    sources: p.sources ?? FAMCAL_ONLY,
    googleConnected: p.googleConnected ?? false,
    googleState: p.googleState ?? 'none',
    hints: p.hints,
    hasTelegram: p.hasTelegram,
    hasChat: p.hasChat,
    trialDaysLeft: !p.isEarlyAdopter && p.trial.isTrialing && p.trial.daysRemaining > 0 ? p.trial.daysRemaining : null,
    hasLocation: Boolean(p.user.location),
    lookahead7: p.lookahead7,
    jewish: p.jewish === true,
    dafYomi: p.dafYomi === true,
    monthMode: p.monthMode === 'hebrew' ? 'hebrew' : 'gregorian',
    push: p.push ?? null,
  };
}

/** The JSON props back in the shapes the client components take (Date, Set, Map). Exported for the smokes. */
export function renderPage(page: PageName, props: PagePropsMap[PageName], from?: 'settings') {
  switch (page) {
    case 'dashboard':
      return (
        <HomeChunkBoundary>
          <CalendarHome {...calendarHomeProps(props as PagePropsMap['dashboard'])} />
        </HomeChunkBoundary>
      );
    case 'settings':
      return <Settings {...(props as PagePropsMap['settings'])} />;
    case 'select-calendars': {
      const p = props as PagePropsMap['select-calendars'];
      const sel = p.currentSelections;
      return (
        <SelectCalendars
          {...p}
          currentSelections={{
            ...sel,
            selectedCalendars: new Set(sel.selectedCalendars),
            calendarLabels: new Map(sel.calendarLabels.map(([id, labels]) => [id, new Set(labels)])),
            calendarRules: new Map(sel.calendarRules),
          }}
        />
      );
    }
    case 'subscription':
      return <Subscription {...(props as PagePropsMap['subscription'])} from={from} />;
    case 'calendars':
      return <Calendars {...(props as PagePropsMap['calendars'])} />;
    case 'pair':
      return <Pair {...(props as PagePropsMap['pair'])} />;
  }
}

function reloadPage() {
  try {
    window.location.reload();
  } catch {
    // The card stays.
  }
}

/** A calendar home that didn't load: the gate's error card, whose button reloads the page. */
function HomeLoadFailed() {
  const t = useTranslations('pageGate');
  return <Gate title={t('errorTitle')} body={t('errorBody')} actions={[{ label: t('retry'), primary: true, onClick: reloadPage }]} />;
}

/**
 * Around the calendar home's chunk (spec §5). The home's own boundary lives inside that
 * chunk, so it can't catch the chunk itself failing to load, for example after a deploy
 * lands between the HTML and the chunk's fetch. A chunk-load error reloads the page once,
 * with the home's guard key (so the two boundaries reload once between them), behind the
 * loader; within the guard, or for any other error, the gate's error card, whose button
 * reloads. Never an empty tree. Exported for the smokes.
 */
export class HomeChunkBoundary extends Component<{ children: ReactNode }, { failed: boolean; reloading: boolean }> {
  state = { failed: false, reloading: false };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, reloading: isChunkLoadError(error) };
  }

  componentDidCatch(error: unknown) {
    console.error('[calendar-home] The home did not load:', error);
    if (isChunkLoadError(error) && !reloadOnce(CHUNK_RELOAD_KEY)) this.setState({ reloading: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return this.state.reloading ? <PageLoader /> : <HomeLoadFailed />;
  }
}

interface GateActionSpec {
  label: string;
  /** The filled one: the card's main way on. */
  primary?: boolean;
  href?: string;
  onClick?: () => void;
}

/** A gate's card: the app's StateCard inside its own screen. The first action is its filled one, the second and third its quieter ones. */
function Gate({ title, body, actions }: { title: string; body: string; actions: GateActionSpec[] }) {
  const [first, second, third] = actions;
  return (
    <AppScreen>
      <StateCard tone="crash" title={title} body={body} action={first} secondary={second} tertiary={third} />
    </AppScreen>
  );
}

/**
 * The card for a page nobody has proved they may see. Inside Telegram its first button opens the
 * bot's chat (a person with no account, who came by a shared t.me link, presses Start there; for
 * anyone else the chat's buttons reopen the page with fresh initData), and its second closes the
 * Mini App, back to the chat it was opened from. In a browser it says to sign in and
 * leads with Sign in (the web sign-in page, in the page's language; an account made on
 * famcal.bot has no chat to go back to, 6c-1), then WhatsApp ("settings" brings a fresh
 * magic link); a WhatsApp-only user who tapped the Telegram link would get a second, unlinked
 * account from /start, so that link comes last and says who it is for. The calendar home's own
 * 401 card is this same card. (pageGate.browserTitle and browserBody stay for /refresh-token's gate.)
 */
export function NoCredentialCard({ inTelegram, links }: { inTelegram: boolean; links: GateLinks }) {
  const t = useTranslations('pageGate');
  const locale = useLocale();
  if (inTelegram) {
    // Both take Telegram's SDK; without it (it did not load, even on its one more try) the buttons would do nothing,
    // so the card has none: Telegram's own close is in its header. Drawn on the client only, after that try.
    const hasSdk = typeof window !== 'undefined' && Boolean(window.Telegram?.WebApp);
    return (
      <Gate
        title={t('telegramTitle')}
        body={t('telegramBody')}
        actions={
          hasSdk
            ? [
                { label: t('openBotChat'), primary: true, onClick: () => void openTelegramLink(links.telegram) },
                { label: t('close'), onClick: () => void closeMiniApp() },
              ]
            : []
        }
      />
    );
  }
  return (
    <Gate
      title={t('signInTitle')}
      body={t('signInBody')}
      actions={[
        { label: t('signIn'), primary: true, href: signInHref(locale) },
        { label: t('openWhatsApp'), href: links.whatsapp },
        { label: t('openTelegram'), href: links.telegram },
      ]}
    />
  );
}

/** What a link to the zmanim shows someone nobody has proved: the zmanim screen by itself, inside the home's chunk-load boundary. */
export function VisitorZmanim({ locale, inTelegram, links }: { locale: string; inTelegram: boolean; links: GateLinks }) {
  return (
    <HomeChunkBoundary>
      <ZmanimVisitor locale={locale} inTelegram={inTelegram} links={links} />
    </HomeChunkBoundary>
  );
}

/**
 * Whether a refused dashboard shows the visitor's zmanim instead of the card: a link to the zmanim was pressed, and the answer was
 * "nobody" (401) or "no such account" (404). A 403 is an account that may not (suspended, or another person's): always the card.
 */
const isForVisitor = (page: PageName, status: number): boolean => page === 'dashboard' && (status === 401 || status === 404) && pendingHomeLink() === 'zmanim';

type Outcome =
  | { key: string; kind: 'data'; data: PageDataResult }
  | { key: string; kind: 'gate'; status: number; inTelegram: boolean }
  | { key: string; kind: 'error' };

interface PageGateProps {
  page: PageName;
  /** The page's ?user_id, as the client components have always received it. */
  userId: number;
  locale: string;
  /** The page's static notices (no user data), shown when the server picks one. */
  notices?: Partial<Record<PageNotice, ReactNode>>;
  /** Where the no-credential card sends someone (gateLinks(), from the server's env). */
  links: GateLinks;
  /** The Subscription screen opened from Settings (?from=settings): where its Back goes. No user data. */
  from?: 'settings';
}

export default function PageGate({ page, userId, locale, notices = {}, links, from }: PageGateProps) {
  const t = useTranslations('pageGate');
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // A result belongs to one request; a new page, user, locale or retry shows the loader.
  const key = `${page}|${userId}|${locale}|${attempt}`;

  // Declared before the data effect, so it runs in the hydration commit, before the fetch
  useEffect(() => {
    startMiniApp();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const initData = readInitData();
    PRELOAD[page]().catch(() => undefined);

    (async () => {
      // A Telegram SDK that did not load gets its one more try while the data is on its way (the request needs no SDK:
      // initData is read above), and the page is drawn only after both, so it has Telegram's Back button and events
      const sdk = ensureTelegramSdk();
      let next: Outcome;
      try {
        const res = await fetch('/api/page-data', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ page, user_id: userId, locale, initData }),
        });
        if (res.ok) {
          next = { key, kind: 'data', data: (await res.json()) as PageDataResult };
        } else if (res.status === 401 || res.status === 403 || res.status === 404) {
          next = { key, kind: 'gate', status: res.status, inTelegram: Boolean(initData) };
        } else {
          next = { key, kind: 'error' };
        }
      } catch (error) {
        console.error(`[PageGate] ${page}:`, error);
        next = { key, kind: 'error' };
      }
      const sdkState = await sdk;
      // Gone while it waited (unmounted, or a new page, user, locale or retry): nothing to draw, and the live request makes the calls
      if (cancelled) return;
      if (sdkState === 'loaded') startMiniApp();

      if (next.kind === 'data' && next.data.kind === 'redirect') {
        // A link to one of the home's screens (src/lib/home-link.ts) goes on to the home in the person's language
        const to = page === 'dashboard' ? `${next.data.to}${homeLinkQuery(pendingHomeLink())}` : next.data.to;
        // Only an app path; the loader stays up while the page moves on (to another language: a full page load, so
        // Telegram's CSS variables on <html> survive; src/lib/locale-move.ts)
        if (to.startsWith('/') && !to.startsWith('//')) {
          moveInApp(router, to, locale, 'replace');
          return;
        }
        next = { key, kind: 'error' };
      }
      if (next.kind === 'gate' && isForVisitor(page, next.status)) {
        // BotFather's link opens /en for everybody: once, to the language of the person's Telegram, before the screen is drawn
        const language = takeVisitorLanguage(locale);
        if (language !== null) {
          moveInApp(router, `/${language}/dashboard?user_id=${userId}${homeLinkQuery('zmanim')}`, locale, 'replace');
          return;
        }
        // A browser whose session was ended came here by its cookie: in Telegram's own browser on into the app, as from the link itself
        if (!next.inTelegram) moveIntoTelegram(links.zmanim);
      }
      setOutcome(next);
    })();

    return () => {
      cancelled = true;
    };
  }, [key, page, userId, locale, router, links.zmanim]);

  // The day's times for the sky: after a page's data has come, in the background, at most once a day per device
  const hasProps = outcome?.key === key && outcome.kind === 'data' && outcome.data.kind === 'props';
  useEffect(() => {
    if (hasProps) ensureSkyTimes(userId);
  }, [hasProps, userId]);

  if (!outcome || outcome.key !== key) {
    return <PageLoader label={t('loading')} ground={GROUND[page]} />;
  }

  const errorCard = (
    <Gate title={t('errorTitle')} body={t('errorBody')} actions={[{ label: t('retry'), primary: true, onClick: () => setAttempt((n) => n + 1) }]} />
  );

  if (outcome.kind === 'error') return errorCard;

  if (outcome.kind === 'gate') {
    if (isForVisitor(page, outcome.status)) return <VisitorZmanim locale={locale} inTelegram={outcome.inTelegram} links={links} />;
    return <NoCredentialCard inTelegram={outcome.inTelegram} links={links} />;
  }

  const data = outcome.data;
  switch (data.kind) {
    case 'props':
      return renderPage(page, data.props, from);
    case 'notice': {
      const notice = notices[data.notice];
      if (notice === undefined) return errorCard;
      return <>{notice}</>;
    }
    case 'notFound':
      // As the page's own notFound() did: the app's 404
      return notFound();
    case 'redirect':
      // Handled in the effect; the router is already moving on
      return <PageLoader label={t('loading')} ground={GROUND[page]} />;
  }
}
