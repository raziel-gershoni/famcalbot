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
//   bottom bar the page's ground (a grouped screen, ground="grouped": the soft surface in a light page), all hex
//   colours of the app's own (useTelegramTheme).
// - useAppScheme() gives a part of a screen the scheme the root renders ('light' | 'dark').
//
// Client-safe: nothing here reaches a server module.

import { createContext, useContext, useMemo, useState, type ReactNode, type Ref } from 'react';
import { useLocale } from 'next-intl';
import { skyAt } from '@/src/lib/sky/sky';
import { useStoredSky } from '@/src/lib/sky/sky-times';
import { useTelegramBackButton, useTelegramTheme } from '@/src/lib/telegram-ui';
import { APP_SCREEN_CSS } from './screen';
import { APP_THEME_CSS } from './theme';

type Scheme = 'light' | 'dark';

const SchemeContext = createContext<Scheme>('light');

/** The scheme of the nearest AppScreen ('light' outside one). */
export function useAppScheme(): Scheme {
  return useContext(SchemeContext);
}

const noop = () => {};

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
  children: ReactNode;
}

export function AppScreen({ className, ground = 'plain', onBack, rootRef, children }: AppScreenProps) {
  const locale = useLocale();
  // The sky's top colour is Telegram's header; the band itself and the minute ticker come with the sky screens (Task 5)
  const stored = useStoredSky();
  const [opened] = useState(() => Date.now());
  const skyTop = useMemo(() => skyAt(opened, stored?.times ?? null, stored?.zone ?? null).top, [opened, stored]);
  const scheme = useTelegramTheme(ground, skyTop);
  useTelegramBackButton(onBack != null, onBack ?? noop);
  const classes = ['ch-app', 'ch-screen', ground === 'grouped' ? 'ch-grouped' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <SchemeContext value={scheme}>
      <div ref={rootRef} className={classes} data-theme={scheme} dir={dirOf(locale)} lang={locale}>
        <style>{APP_THEME_CSS}</style>
        <style>{APP_SCREEN_CSS}</style>
        {children}
      </div>
    </SchemeContext>
  );
}
