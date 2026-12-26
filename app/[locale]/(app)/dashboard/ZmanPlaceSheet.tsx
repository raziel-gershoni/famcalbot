'use client';

// The city sheet of the zmanim screen for someone without an account (ZmanimVisitor.tsx; spec
// docs/superpowers/specs/2026-12-26-zmanim-visitor-design.md §1): what the times are counted by, a listed city and one of the three
// customs. The kit's BottomSheet, a card on a wide window.
//
// - The three customs apply at once and leave the sheet open; a city closes it (its caller's to do). Until a custom is picked the
//   one marked is the city's default, as the server's answer named it.
// - "Find the nearest city" is the public pages' own (useNearMe): on the device, sent nowhere. Within 30 km it picks the city, to
//   100 km it names the city as a button, and every other answer says why not in the public pages' words, but for a refusal inside
//   Telegram, where the permission is the phone's.
// - The search takes a name in any of the app's languages (src/site/zmanim/city-search.ts). On a phone it stands alone over its
//   results from the first touch until its X, and does not go back by itself when the keyboard closes: a row under a finger would
//   move. With the keyboard open the sheet stands in what is left of the window, which iOS tells through the visual viewport only.
// - The cities by country as on the public index (cityGroups), the chosen one marked.
// - In a browser one line for a person who has an account in Telegram: the same screen there, at their own place. They find it here, where
//   a wrong city brings them, and the drawing stays clean.
//
// Client component: it never imports the zmanim service. Its CSS is src/lib/calendar-view/zman-visitor-css.ts.

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Loader2, MapPin, Search, X } from 'lucide-react';
import { ZMAN_PLACE_CSS } from '@/src/lib/calendar-view/zman-visitor-css';
import type { ZmanCommunity } from '@/src/lib/calendar-view/zmanim-list';
import { CITIES } from '@/src/site/cities';
import { cityGroups } from '@/src/site/zmanim/city-groups';
import { searchCities } from '@/src/site/zmanim/city-search';
import { useNearMe } from '@/src/site/zmanim/use-near-me';
import { BottomSheet } from '@/components/app-ui/BottomSheet';
import { FORM_CSS, Segmented } from '@/components/app-ui/form-kit';

const CUSTOMS: readonly ZmanCommunity[] = ['sephardi', 'ashkenazi', 'chabad'];
/** What an open keyboard takes at least: less is a browser's own bar. */
const KEYBOARD_PX = 120;

/** The part of the window that is in sight over an open keyboard; null with none (or a browser that does not say). */
function useRoomOverKeyboard(): { top: number; height: number } | null {
  const [room, setRoom] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    // In the page's own pixels: a page zoomed in shows less of itself with no keyboard at all
    const read = () => setRoom(window.innerHeight - view.height * view.scale > KEYBOARD_PX ? { top: view.offsetTop, height: view.height } : null);
    view.addEventListener('resize', read);
    view.addEventListener('scroll', read);
    return () => {
      view.removeEventListener('resize', read);
      view.removeEventListener('scroll', read);
    };
  }, []);
  return room;
}

export interface ZmanPlaceSheetProps {
  locale: string;
  /** The city on the screen; null before one was picked. */
  slug: string | null;
  /** The custom the times are counted by; null while it is not known yet. */
  community: ZmanCommunity | null;
  inTelegram: boolean;
  /** The screen inside Telegram, for a person who has an account there and finds a guessed city here; null inside Telegram. */
  appHref: string | null;
  onPickCity: (slug: string) => void;
  onPickCustom: (community: ZmanCommunity) => void;
  onClose: () => void;
}

export function ZmanPlaceSheet({ locale, slug, community, inTelegram, appHref, onPickCity, onPickCustom, onClose }: ZmanPlaceSheetProps) {
  const t = useTranslations('calendarHome');
  const tNear = useTranslations('zmanimSite.near');
  const tCity = useTranslations('cities');
  const tCountry = useTranslations('countries');
  const room = useRoomOverKeyboard();
  const { state: near, find } = useNearMe(CITIES, (city) => onPickCity(city.slug));
  const [typed, setTyped] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const choices = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const groups = useMemo(() => cityGroups(CITIES, (city) => tCity(city), (country) => tCountry(country), new Intl.Collator(locale)), [locale, tCity, tCountry]);
  const all = useMemo(() => groups.flatMap((group) => group.cities.map((city) => ({ ...city, country: group.name }))), [groups]);
  const found = useMemo(() => searchCities(all, typed), [all, typed]);

  const type = (text: string) => {
    setTyped(text);
    setIsSearching(true);
    // The results begin under the search, wherever the list was scrolled to
    const el = scroller.current;
    if (el) el.scrollTop = Math.min(el.scrollTop, choices.current?.offsetHeight ?? 0);
  };
  const cancelSearch = () => {
    setTyped('');
    setIsSearching(false);
    input.current?.blur();
  };

  const row = (city: { slug: string; name: string }, country?: string) => (
    <li key={city.slug}>
      <button type="button" className="ch-zp-row" aria-current={city.slug === slug ? 'true' : undefined} onClick={() => onPickCity(city.slug)}>
        <span className="ch-zp-name">{city.name}</span>
        {country ? <span className="ch-zp-country">{country}</span> : null}
        {city.slug === slug ? <Check aria-hidden="true" /> : null}
      </button>
    </li>
  );

  const isLocating = near.kind === 'locating';
  let answer: ReactNode = null;
  if (near.kind === 'near') {
    const { city, km } = near;
    // The words round the name, which is a button
    const [before, after] = tNear('near', { city: '|', km: String(km) }).split('|');
    answer = (
      <>
        {before}
        <button type="button" className="ch-zp-city" onClick={() => onPickCity(city.slug)}>
          {tCity(city.slug)}
        </button>
        {after}
      </>
    );
  } else if (near.kind === 'denied' && inTelegram) answer = t('zmanim.visitor.deniedTelegram');
  else if (near.kind === 'none' || near.kind === 'denied' || near.kind === 'unavailable' || near.kind === 'unsupported') answer = tNear(near.kind);

  const view = ['ch-zp-view', isSearching ? 'is-searching' : '', room ? 'has-keyboard' : ''].filter(Boolean).join(' ');
  return (
    <div className={view} style={room ? ({ '--zp-top': `${room.top}px`, '--zp-height': `${room.height}px` } as CSSProperties) : undefined}>
      <BottomSheet label={t('zmanim.visitor.title')} closeLabel={t('actions.close')} onClose={onClose} card>
        <style>{FORM_CSS}</style>
        <style>{ZMAN_PLACE_CSS}</style>
        <div ref={scroller} className="ch-zp">
          <div ref={choices} className="ch-zp-choices">
            <h2 className="ch-sheet-heading">{t('zmanim.visitor.title')}</h2>
            <Segmented label={t('zmanim.visitor.custom')} value={community} options={CUSTOMS.map((value) => ({ value, text: t(`zmanimList.community.${value}`) }))} onChange={onPickCustom} />
            <button type="button" className="ch-btn ch-zp-near" disabled={isLocating} aria-busy={isLocating} onClick={() => void find()}>
              {isLocating ? <Loader2 className="ch-spin" aria-hidden="true" /> : <MapPin aria-hidden="true" />}
              {isLocating ? tNear('locating') : tNear('button')}
            </button>
            <p className="ch-zp-privacy">{t('zmanim.visitor.privacy')}</p>
            <div className="ch-zp-answer" role="status">
              {answer}
            </div>
            {appHref ? (
              <a className="ch-zp-app" href={appHref}>
                {t('zmanim.visitor.hasAccount')} <span>{t('zmanim.visitor.openInTelegram')}</span>
              </a>
            ) : null}
          </div>
          <div className="ch-zp-search">
            <div className="ch-zp-field">
              <Search aria-hidden="true" />
              <input
                ref={input}
                type="search"
                className="ch-zp-input"
                aria-label={t('zmanim.visitor.search')}
                placeholder={t('zmanim.visitor.search')}
                dir={typed === '' ? undefined : 'auto'}
                enterKeyHint="search"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                value={typed}
                onFocus={() => setIsSearching(true)}
                onChange={(e) => type(e.target.value)}
                onKeyDown={(e) => {
                  // The keyboard goes, the results stay
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
              {isSearching ? (
                <button type="button" className="ch-zp-cancel" aria-label={t('editor.cancel')} onClick={cancelSearch}>
                  <X aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
          {found === null ? (
            groups.map((group) => (
              <section key={group.country} aria-label={group.name}>
                <h3 className="ch-section-label">{group.name}</h3>
                <ul className="ch-zp-list">{group.cities.map((city) => row(city))}</ul>
              </section>
            ))
          ) : found.length > 0 ? (
            <ul className="ch-zp-list">{found.map((city) => row(city, city.country))}</ul>
          ) : (
            <p className="ch-zp-none" role="status">
              {t('zmanim.visitor.noMatch')}
            </p>
          )}
        </div>
      </BottomSheet>
    </div>
  );
}
