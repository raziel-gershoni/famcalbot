'use client';

// The app's screen root (spec 2026-10-19 §4; plan F1).
//
// - AppScreen is a whole screen: the root carries .ch-app (the tokens, ./theme.ts) and
//   .ch-screen (the frame and the page paint, ./screen.ts) with data-theme, dir and lang,
//   and renders both style sheets before its children. A screen's own class (the home's
//   .ch-home) goes in `className`; its own style sheets are its first children, after the two.
// - Telegram's BackButton has one owner per screen, and it is this one: it shows exactly
//   while `onBack` is set, and a tap calls the latest `onBack`. Nothing below a screen calls
//   useTelegramBackButton. Telegram's header takes the sky's top colour, and its background and
//   bottom bar the page's ground (a grouped screen, ground="grouped": the soft surface in a
//   light page), all hex colours of the app's own (useTelegramTheme).
// - The sky (spec 2026-12-21-sky-revamp-design.md §6.3): the top of every screen is sky, so the
//   colour Telegram's header gets is what is under its status bar. The sky is the clock's, once a
//   minute (useScreenSky, src/lib/sky/use-sky.ts), over the device's stored times; the root
//   carries its ink (data-sky-ink, the --ch-sky-* tokens of ./sky-css.ts), SkyContext hands it
//   down (useSky), and one SkyBand paints it after the style sheets, behind the content: the two
//   top insets high, or down to the screen's header (ScreenHeader puts --ch-sky-h on the root).
//   `sun` marks the home's band. `fallbackSky` is for the pages that are not the person's own (the
//   connect pages, invite: spec §6.1): the fallback day, and the device's stored times (another
//   account's, on a shared browser) are never read; `ownSky` is for a page that brings the times itself (the zmanim of
//   someone without an account), and there they are never read either. Before the client knows the clock (the server,
//   a hydration) there is no ink and no colour, so both render the same markup.
// - What covers the whole window with its own colour says so through useTopColour() while it does, and Telegram's header follows it.
// - useAppScheme() gives a part of a screen the scheme the root renders ('light' | 'dark').
//
// Client-safe: nothing here reaches a server module.

import { createContext, useContext, useState, type ReactNode, type Ref } from 'react';
import { useLocale } from 'next-intl';
import { SkyContext, useScreenSky, type OwnSky } from '@/src/lib/sky/use-sky';
import { useTelegramBackButton, useTelegramTheme } from '@/src/lib/telegram-ui';
import { APP_SCREEN_CSS } from './screen';
import { SkyBand } from './SkyBand';
import { SKY_CSS } from './sky-css';
import { APP_THEME_CSS } from './theme';

type Scheme = 'light' | 'dark';

const SchemeContext = createContext<Scheme>('light');

/** The scheme of the nearest AppScreen ('light' outside one). */
export function useAppScheme(): Scheme {
  return useContext(SchemeContext);
}

const noop = () => {};

const TopColourContext = createContext<(colour: string | null) => void>(noop);

/**
 * For a part that covers the whole window with a colour of its own (the zmanim screen's circle): hands AppScreen the hex colour at the
 * window's top, which Telegram's header (in a browser, the address bar) takes instead of the screen's sky; null gives it back.
 * The function stays the same one, and calling it draws none of the screen's content again.
 */
export function useTopColour(): (colour: string | null) => void {
  return useContext(TopColourContext);
}

/** The page's direction: Hebrew reads right to left. */
const dirOf = (locale: string) => (locale === 'he' ? 'rtl' : 'ltr');

export interface AppScreenProps {
  /** The screen's own class beside ch-app and ch-screen (the home's ch-home). */
  className?: string;
  /** 'grouped': cards on the secondary ground (Settings), painted and handed to Telegram's header as such. Default 'plain'. */
  ground?: 'plain' | 'grouped';
  /** The BackButton shows while this is set, and a tap calls it. Null or absent: no BackButton. */
  onBack?: (() => void) | null;
  /** The root element, for a screen that sets a custom property on it. */
  rootRef?: Ref<HTMLDivElement>;
  /** The home's band: the one the logo's sun is drawn on. Default false. */
  sun?: boolean;
  /** A page that is not the person's own (the connect pages, invite): the fallback sky, the stored times unread. Default false. */
  fallbackSky?: boolean;
  /** The page's own times and zone for the sky, null until it has them (the fallback day); given, null too, the stored times are unread. */
  ownSky?: OwnSky | null;
  children: ReactNode;
}

export function AppScreen({ className, ground = 'plain', onBack, rootRef, sun = false, fallbackSky = false, ownSky, children }: AppScreenProps) {
  const locale = useLocale();
  const sky = useScreenSky({ fallback: fallbackSky, own: ownSky });
  const [covered, setCovered] = useState<string | null>(null);
  const scheme = useTelegramTheme(ground, covered ?? sky?.top ?? null);
  useTelegramBackButton(onBack != null, onBack ?? noop);
  const classes = ['ch-app', 'ch-screen', ground === 'grouped' ? 'ch-grouped' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <SchemeContext value={scheme}>
      <TopColourContext value={setCovered}>
      <SkyContext value={sky}>
        <div ref={rootRef} className={classes} data-theme={scheme} dir={dirOf(locale)} lang={locale} data-sky-ink={sky?.ink}>
          <style>{APP_THEME_CSS}</style>
          <style>{APP_SCREEN_CSS}</style>
          <style>{SKY_CSS}</style>
          <SkyBand sun={sun} />
          {children}
        </div>
      </SkyContext>
      </TopColourContext>
    </SchemeContext>
  );
}
