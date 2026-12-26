'use client';

// "Near me" (spec 2026-10-30-public-zmanim §4.1.2), the zmanim index's only script. A tap finds the nearest listed city on the
// device (useNearMe, src/site/zmanim/use-near-me.ts) and answers by distance: within 30 km it opens that city's page; from
// 30 to 100 km, in the device's own UTC offset, it names the city and the distance, with a link; further away, or in another
// offset, it says no city is near yet and points to the list. A refusal, an unavailable position or a browser with no
// geolocation says so and points to the list (a refusal also says where to allow location). The button shows a loading state
// until any answer. Nothing is sent anywhere: no map, no lookup, no request; only the city's page is opened. It imports
// nothing from src/services (CLAUDE.md).

import type { ReactNode } from 'react';
import { Loader2, MapPin } from 'lucide-react';
import type { NearMeCity, NearMeWords } from '@/src/site/zmanim/near-words';
import { useNearMe } from '@/src/site/zmanim/use-near-me';

/** A template's {name}s filled in. */
function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
}

export function NearMe({ cities, words }: { cities: NearMeCity[]; words: NearMeWords }) {
  const { state, find } = useNearMe(cities, (city) => window.location.assign(city.href));

  const busy = state.kind === 'locating';
  const toList = (
    <p>
      <a className="site-zm-near-list" href="#cities">
        {words.toList}
      </a>
    </p>
  );
  let answer: ReactNode = null;
  if (state.kind === 'opening') answer = <p>{fill(words.opening, { city: state.city.name })}</p>;
  else if (state.kind === 'near') {
    const [before, after = ''] = words.near.split('{city}');
    const km = String(state.km);
    answer = (
      <p>
        {fill(before, { km })}
        <a href={state.city.href}>{state.city.name}</a>
        {fill(after, { km })}
      </p>
    );
  } else if (state.kind === 'none' || state.kind === 'denied' || state.kind === 'unavailable' || state.kind === 'unsupported') {
    answer = (
      <>
        <p>{words[state.kind]}</p>
        {toList}
      </>
    );
  }

  return (
    <div className="site-zm-near-body">
      <button type="button" className="site-zm-near-button" onClick={find} disabled={busy} aria-busy={busy}>
        {busy ? <Loader2 className="site-icon site-zm-spin" aria-hidden="true" focusable="false" /> : <MapPin className="site-icon" aria-hidden="true" focusable="false" />}
        {busy ? words.locating : words.button}
      </button>
      <p className="site-zm-near-privacy">{words.privacy}</p>
      <div className="site-zm-near-status" role="status" aria-live="polite">
        {answer}
      </div>
    </div>
  );
}
