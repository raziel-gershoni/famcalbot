// One day as the drawing needs it: its zmanim in seconds from its own midday, and what the ring is cut by. Made from a day of
// GET /api/zmanim's range (ZmanimCountedDay); nothing is counted here, only measured from the instants the server sent. Pure.
//
// Times are epoch SECONDS, and a place in the day is its distance from that day's midday in seconds ("off"): midday stands on top of
// the circle, and a day of 23 or 25 clock hours is a turn like any other.

import { wallTimeToInstant } from '../../utils/wall-time';
import type { DayKey } from '../calendar-view/types';
import { WINDOW_ROW_KEYS, type ZmanimCountedDay, type ZmanimListRow } from '../calendar-view/zmanim-list';
import type { SkyTimes } from '../sky/sky';
import { clamp, mix, PI, TAU } from './maths';

export const DAY = 86_400;
export const HALF = DAY / 2;

/** A row of the day. `t` and `off` are null where the sun does not make the zman that day: it stands in the list, and nowhere on the circle. */
export interface LevelRow {
  key: string;
  source: ZmanimListRow;
  t: number | null;
  off: number | null;
  fast: 'begins' | 'ends' | null;
  /** The candles and the ends of Shabbat and Yom Tov, in the accent. */
  accent: boolean;
}

/** Where the ring and the line change colour, in seconds from midday, and how long an hour is. */
export interface RingShape {
  /** The start and the end of the set's own 12 hours: the ring's day part, and the horizon. */
  rise: number;
  set: number;
  dawn: number;
  dusk: number;
  /** The sunrise and the sunset shown. */
  netz: number;
  shkia: number;
  hour: number;
  /** The Magen Avraham's day, for a set with his Shema on a day that has it. */
  mga: { start: number; end: number; hour: number } | null;
}

export interface LevelDay {
  day: DayKey;
  source: ZmanimCountedDay;
  /** Midday; about noon on the clock where the sun makes none. */
  mid: number;
  rows: LevelRow[];
  /** The sun rises and sets: without it there is the list only, and `ring` is for the line's colour. */
  sunny: boolean;
  /** The sun rises or sets: `ring` is the day's own. With neither it is the sky's fallback day (sky.ts). */
  timed: boolean;
  ring: RingShape;
}

const seconds = (iso: string | null | undefined): number | null => {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(ms) ? ms / 1000 : null;
};

/** What stands in for a dawn or a nightfall the day does not have, as in the sky (sky.ts wholeDay). */
const DAWN_BEFORE = 3600;
const DUSK_AFTER = 2400;
/** The least of the night that is drawn on either side of the bottom. */
const LEAST_NIGHT = 1;

export function levelDay(source: ZmanimCountedDay): LevelDay {
  const { counts } = source;
  const start = seconds(counts?.start);
  const end = seconds(counts?.end);
  const at = (key: string): number | null => seconds(source.rows.find((r) => r.key === key)?.at);
  const netz = at('NETZ');
  const shkia = at('SHKIA');
  const sunny = start !== null && end !== null && netz !== null && shkia !== null && start < end;
  const noon = wallTimeToInstant(`${source.day}T12:00`, source.tz).getTime() / 1000;
  // In the far north a day may have one of the two alone. Where the midnight sun ends (or begins) it is light up to that sunset (or from that
  // sunrise), which is about midnight; there the day's middle is moved so that both it and some night are within its turn. Where the polar
  // night begins or ends there is a midday, and the light is as long on its other side
  const midday = at('CHATZOT');
  const midOf = (): number => midday ?? (netz === null && shkia !== null ? Math.max(noon, shkia + DUSK_AFTER - HALF) : netz !== null && shkia === null ? Math.min(noon, netz - DAWN_BEFORE + HALF) : noon);
  const mid = sunny ? (start + end) / 2 : midOf();

  const rows = source.rows.map((row): LevelRow => {
    const t = seconds(row.at);
    return { key: row.key, source: row, t, off: t === null ? null : t - mid, fast: row.fast ?? null, accent: WINDOW_ROW_KEYS.includes(row.key) };
  });

  const timed = netz !== null || shkia !== null;
  const other = (t: number): number => (midday === null ? HALF : Math.abs(t - mid));
  const half = (v: number): number => clamp(v, LEAST_NIGHT, HALF - LEAST_NIGHT);
  const rise = sunny ? start - mid : !timed ? -HALF / 2 : -half(netz !== null ? mid - netz : other(shkia as number));
  const set = sunny ? end - mid : !timed ? HALF / 2 : half(shkia !== null ? shkia - mid : other(netz as number));
  // Under the horizon the colours turn within the half day that is there: a night of five hours is a whole night too
  const dawnAt = at('ALOT');
  const duskAt = at('TZEIT');
  const dawn = clamp(dawnAt !== null && dawnAt - mid < rise ? dawnAt - mid : rise - DAWN_BEFORE, -HALF, rise - LEAST_NIGHT);
  const dusk = clamp(duskAt !== null && duskAt - mid > set ? duskAt - mid : set + DUSK_AFTER, set + LEAST_NIGHT, HALF);
  const mgaStart = seconds(counts?.mga?.start);
  const mgaEnd = seconds(counts?.mga?.end);
  return {
    day: source.day,
    source,
    mid,
    rows,
    sunny,
    timed,
    ring: {
      rise,
      set,
      dawn,
      dusk,
      netz: sunny ? netz - mid : rise,
      shkia: sunny ? shkia - mid : set,
      hour: (set - rise) / 12,
      mga: sunny && mgaStart !== null && mgaEnd !== null ? { start: mgaStart - mid, end: mgaEnd - mid, hour: (mgaEnd - mgaStart) / 12 } : null,
    },
  };
}

/** The shape between two days, while one gives way to the other under a swipe. */
export function mixRing(a: RingShape, b: RingShape, w: number): RingShape {
  if (w === 0) return a;
  const m = (k: 'rise' | 'set' | 'dawn' | 'dusk' | 'netz' | 'shkia' | 'hour'): number => mix(a[k], b[k], w);
  const mga = a.mga && b.mga ? { start: mix(a.mga.start, b.mga.start, w), end: mix(a.mga.end, b.mga.end, w), hour: mix(a.mga.hour, b.mga.hour, w) } : a.mga;
  return { rise: m('rise'), set: m('set'), dawn: m('dawn'), dusk: m('dusk'), netz: m('netz'), shkia: m('shkia'), hour: m('hour'), mga };
}

/** The angle of a time of day on the circle: midday on top, clockwise (Hebrew's mirror is made where a thing is put on the screen). */
export const theta = (off: number): number => (off / DAY) * TAU - PI / 2;

/** The same moment of the day within one turn, midnight to midnight round midday. */
export const oneTurn = (off: number): number => off - Math.round(off / DAY) * DAY;

/** The five instants the app's sky is asked by (epoch ms): the sunrise and the sunset shown, and the dawn and the nightfall of this shape. */
export function skyTimesOf(mid: number, ring: RingShape, timed: boolean): SkyTimes | null {
  if (!timed) return null;
  const ms = (off: number): number => (mid + off) * 1000;
  return { dawn: ms(ring.dawn), sunrise: ms(ring.netz), midday: ms(0), sunset: ms(ring.shkia), nightfall: ms(ring.dusk) };
}

/** How long the sun is up, from the sunrise shown to the sunset shown, in the minutes a clock shows. */
export function dayMinutes(day: LevelDay): number {
  const minute = (off: number): number => Math.floor((day.mid + off) / 60);
  return minute(day.ring.shkia) - minute(day.ring.netz);
}
