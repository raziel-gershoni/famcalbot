'use client';

// Where to open an event's place (spec 2026-12-24-event-location-maps): a small sheet over the item sheet, with the
// place's own words, the web link when the location holds one, the map apps this device can have, and Copy address. It
// asks every time: Telegram cannot say which apps are installed. A choice opens the app through openExternalLink, in the
// tap itself (Telegram opens nothing later), and closes this sheet; the details stay.
//
// The container owns Telegram's BackButton and whether this is open (CalendarHome's `place`).

import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { mapAppsFor, mapUrl, placeOf } from '@/src/lib/map-links';
import { openExternalLink } from '@/src/lib/telegram-ui';
import { BottomSheet } from '@/components/app-ui/BottomSheet';
import { FORM_CSS } from '@/components/app-ui/form-kit';
import { useCopy } from '@/components/app-ui/use-copy';
import { EDITOR_FORM_CSS } from './form-kit';

export function PlaceSheet({ location, onClose }: { location: string; onClose: () => void }) {
  const t = useTranslations('calendarHome');
  const [blocked, setBlocked] = useState(false);
  const { copied, copy } = useCopy(location, () => setBlocked(true));
  const place = placeOf(location);
  const text = place?.text ?? null;
  const choices: { key: string; label: string; url: string }[] = [
    ...(place?.link ? [{ key: 'link', label: t('place.link'), url: place.link }] : []),
    ...(text ? mapAppsFor(navigator.userAgent).map((app) => ({ key: app, label: t(`place.${app}`), url: mapUrl(app, text) })) : []),
  ];
  const open = (url: string) => {
    if (openExternalLink(url)) onClose();
    // openExternalLink logs a throw of Telegram's; a refusal has no line of its own, and the address holds the place
    else console.warn('[place] nothing could be opened');
  };
  const tryCopy = () => {
    setBlocked(false);
    void copy();
  };
  return (
    <BottomSheet label={t('place.label')} closeLabel={t('actions.close')} onClose={onClose} card>
      <style>{FORM_CSS}</style>
      <style>{EDITOR_FORM_CSS}</style>
      <div className="ch-scope">
        <h2 className="ch-scope-title ch-place-title" dir="auto">
          {location}
        </h2>
        {blocked ? (
          <p className="ch-form-error" role="alert">
            {t('place.copyFailed')}
          </p>
        ) : null}
        <p className="ch-scope-body">{t('place.ask')}</p>
        {choices.map((choice) => (
          <button key={choice.key} type="button" className="ch-btn ch-scope-choice" onClick={() => open(choice.url)}>
            {choice.label}
          </button>
        ))}
        <button type="button" className="ch-btn ch-scope-choice ch-place-copy" onClick={tryCopy}>
          {copied ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}
          {copied ? t('place.copied') : t('place.copy')}
        </button>
        <span className="ch-visually-hidden" role="status">
          {copied ? t('place.copied') : ''}
        </span>
      </div>
    </BottomSheet>
  );
}
