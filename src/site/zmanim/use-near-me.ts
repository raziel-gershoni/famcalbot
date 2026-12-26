'use client';

// "Near me" as a hook: the zmanim index's button (components/site/zmanim/NearMe.tsx) and the city sheet of the zmanim screen for
// someone without an account (app/[locale]/(app)/dashboard/ZmanPlaceSheet.tsx) ask the browser for the position
// (src/lib/geolocation.ts, the Settings lookup's options) and find the nearest listed city on the device (src/site/near-city.ts,
// haversine). Within 30 km `onOpen` gets the city; from 30 to 100 km, in the device's own UTC offset, the state names it with its
// distance; anything else is a state to word. The position goes nowhere: no map, no lookup, no request, and the console lines say
// what kind of answer it was only. An answer that comes after the screen that asked has gone does nothing.

import { useEffect, useRef, useState } from 'react';
import { currentPosition } from '@/src/lib/geolocation';
import { nearAnswer, type NearCity } from '@/src/site/near-city';

export type NearMeState<C extends NearCity> =
  | { kind: 'idle' }
  | { kind: 'locating' }
  | { kind: 'opening'; city: C }
  | { kind: 'near'; city: C; km: number }
  | { kind: 'none' | 'denied' | 'unavailable' | 'unsupported' };

export function useNearMe<C extends NearCity>(cities: readonly C[], onOpen: (city: C) => void): { state: NearMeState<C>; find: () => Promise<void> } {
  const [state, setState] = useState<NearMeState<C>>({ kind: 'idle' });
  const isThere = useRef(false);
  useEffect(() => {
    isThere.current = true;
    return () => {
      isThere.current = false;
    };
  }, []);

  const find = async () => {
    setState({ kind: 'locating' });
    try {
      const found = await currentPosition();
      if (!isThere.current) return;
      if (found.kind !== 'ok') {
        console.warn(`[near-me] no position: ${found.kind}`);
        setState({ kind: found.kind });
        return;
      }
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const answer = nearAnswer({ latitude: found.latitude, longitude: found.longitude }, zone, new Date(), cities);
      const city = answer.kind === 'none' ? undefined : cities.find((c) => c.slug === answer.slug);
      if (answer.kind === 'open' && city) {
        setState({ kind: 'opening', city });
        onOpen(city);
        return;
      }
      if (answer.kind === 'near' && city) {
        setState({ kind: 'near', city, km: Math.round(answer.km) });
        return;
      }
      setState({ kind: 'none' });
    } catch (error) {
      console.error('[near-me] the nearest city could not be found:', error);
      setState({ kind: 'unavailable' });
    }
  };

  return { state, find };
}
