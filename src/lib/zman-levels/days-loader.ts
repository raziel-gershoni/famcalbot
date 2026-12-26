// The zmanim screen's requests: it holds the loaded days (days.ts, which says what to ask for), makes each request, and tells the
// screen what there is now. No React and no DOM: the screen gives it the request (`fetchZmanimRange`) and says where the person is
// looking. An answer that lands late, or after the screen closed, changes nothing. It asks nothing by itself: no timer, no second try.
//
// The person's place, community or zone may change on the server while the screen is open (Settings on another device): days counted by
// both never stand in one list. An edge that answers by another one opens a new window where the person is looking, all by the new one
// (the screen makes the drawing again and goes to the day it was on, ZmanimSheet.tsx).

import type { ZmanimCountedDay, ZmanimRangeOutcome } from '../calendar-view/zmanim-list';
import { askAround, askNear, dismiss, edgeOf, emptyDays, receive, retry, type AskKind, type DaysAsk, type DaysState, type DaysView, type EdgeStatus } from './days';

/** What tells a place from another of its kind: the person's own words for it, or the listed city's slug. */
const placeName = (place: ZmanimCountedDay['place']): string | null => (place?.source === 'saved' ? place.name : place?.source === 'city' ? place.slug : null);

/** What the days are counted by: the days of one list have it in common. */
export const countedBy = (day: ZmanimCountedDay): string => JSON.stringify([day.tz, day.community, day.place?.source ?? null, placeName(day.place)]);

/** What the screen draws from. */
export interface DaysNow {
  /** Contiguous, in order; empty until the first answer. The same array while the days are the same. */
  days: readonly ZmanimCountedDay[];
  /** The window that was asked for: the first one, a picked day's, or now's. */
  window: 'idle' | 'loading' | 'failed';
  before: 'idle' | 'loading' | 'failed';
  after: 'idle' | 'loading' | 'failed';
}

export interface DaysLoader {
  readonly now: DaysNow;
  /** Opens a window round a day; the days there are stay until it comes. */
  open: (day: string) => void;
  /** The days in sight, whenever they change. */
  view: (view: DaysView) => void;
  /** Asks again for what failed. */
  retry: (kind: AskKind) => void;
  /** The window that was asked for is let go, on its way or failed: the days there are go on, and their edges with them. */
  dismiss: () => void;
  dispose: () => void;
}

const said = (status: EdgeStatus): 'idle' | 'loading' | 'failed' => (status === 'end' ? 'idle' : status);

export const NO_DAYS: DaysNow = { days: [], window: 'loading', before: 'idle', after: 'idle' };

export function createDaysLoader(load: (from: string, days: number) => Promise<ZmanimRangeOutcome>, onChange: (now: DaysNow) => void): DaysLoader {
  let state: DaysState = emptyDays();
  let now: DaysNow = { ...NO_DAYS, days: state.days };
  let seen: DaysView | null = null;
  let gone = false;

  const take = (next: DaysState): void => {
    state = next;
    const to: DaysNow = { days: state.days, window: said(edgeOf(state, 'replace')), before: said(edgeOf(state, 'before')), after: said(edgeOf(state, 'after')) };
    if (to.days === now.days && to.window === now.window && to.before === now.before && to.after === now.after) return;
    now = to;
    onChange(now);
  };
  const ask = (wanted: DaysAsk): void => {
    load(wanted.from, wanted.days)
      .catch((error: unknown): ZmanimRangeOutcome => {
        console.error(`[zman-levels] ${wanted.days} days from ${wanted.from} could not be read:`, error);
        return { kind: 'failed', status: null };
      })
      .then((outcome) => answer(wanted, outcome));
  };
  const answer = (wanted: DaysAsk, outcome: ZmanimRangeOutcome): void => {
    if (gone) return;
    const isLive = state.pending[wanted.kind]?.id === wanted.id;
    if (isLive && wanted.kind !== 'replace' && outcome.kind === 'ok' && outcome.days.length > 0 && countedBy(outcome.days[0]) !== countedBy(state.days[0])) {
      open(seen?.first ?? wanted.from);
      return;
    }
    take(receive(state, wanted, outcome).state);
  };
  const look = (view: DaysView): void => {
    if (gone) return;
    seen = view;
    const next = askNear(state, view);
    take(next.state);
    next.asks.forEach(ask);
  };
  const open = (day: string): void => {
    const next = askAround(state, day);
    take(next.state);
    ask(next.ask);
  };

  return {
    get now() {
      return now;
    },
    open,
    view: look,
    retry: (kind) => {
      const next = retry(state, kind);
      take(next.state);
      if (next.ask) ask(next.ask);
    },
    dismiss: () => {
      const next = dismiss(state);
      if (next === state) return;
      take(next);
      if (seen) look(seen); // the window's ask gave up the edges'
    },
    dispose: () => {
      gone = true;
    },
  };
}
