// The endless list: the days that are loaded, one row after another, and where each row stands. An item is a day's header or one of its
// zmanim; `u` is a place among the items (12.5 = halfway between items 12 and 13); a position is in pixels down the line, in the list
// and on the wheel. Pure, and never changed after it is built: more days on either side are a new timeline, and `moved` says where a
// place of the old one is in the new one, so nothing moves on the screen.

import { wallTimeToInstant } from '../../utils/wall-time';
import type { DayKey } from '../calendar-view/types';
import type { LevelDay, LevelRow } from './day';
import { clamp, mix } from './maths';

/** How tall a day's header and a zman are, in the list and on the wheel. */
export const LIST_STEP = { head: 52, row: 44 } as const;
export const WHEEL_STEP = { head: 32, row: 36 } as const;

export class Timeline {
  /** How many items there are. */
  readonly size: number;
  /** For each item: the number of its day, and of its row there (-1 for the day's header). */
  readonly dayIx: number[] = [];
  readonly rowIx: number[] = [];
  /** The first item of each day: its header. */
  readonly start: number[] = [];
  /**
   * When each item is, never earlier than the one before it: what the sun walks by between them. A day starts at its midnight, or
   * after the last zman of the day before where that is later; a zman the sun does not make takes a time between its neighbours.
   */
  readonly time: number[] = [];
  private readonly list: number[] = [];
  private readonly wheel: number[] = [];
  private readonly byDay = new Map<DayKey, number>();

  constructor(readonly days: readonly LevelDay[]) {
    let list = 0;
    let wheel = 0;
    let last: number | null = null;
    const known: Array<number | null> = [];
    days.forEach((day, i) => {
      this.byDay.set(day.day, i);
      this.start.push(this.dayIx.length);
      const midnight = wallTimeToInstant(`${day.day}T00:00`, day.source.tz).getTime() / 1000;
      const add = (row: number, t: number | null, step: { list: number; wheel: number }): void => {
        this.dayIx.push(i);
        this.rowIx.push(row);
        known.push(t);
        this.list.push(list + step.list / 2);
        this.wheel.push(wheel + step.wheel / 2);
        list += step.list;
        wheel += step.wheel;
      };
      add(-1, last === null ? midnight : Math.max(midnight, last + 60), { list: LIST_STEP.head, wheel: WHEEL_STEP.head });
      day.rows.forEach((row, j) => {
        add(j, row.t, { list: LIST_STEP.row, wheel: WHEEL_STEP.row });
        if (row.t !== null) last = last === null ? row.t : Math.max(last, row.t);
      });
    });
    this.size = this.dayIx.length;
    // never backwards, and the gaps filled evenly
    for (let i = 0, before = -Infinity; i < known.length; i++) {
      if (known[i] !== null) {
        before = Math.max(before, known[i] as number);
        this.time.push(before);
        continue;
      }
      let j = i;
      while (j < known.length && known[j] === null) j++;
      const after = j < known.length ? Math.max(before, known[j] as number) : before + 60 * (j - i + 1);
      this.time.push(before + (after - before) / (j - i + 1));
      before = this.time[i];
    }
  }

  indexOf(day: DayKey): number {
    return this.byDay.get(day) ?? -1;
  }

  /** The zman of an item; null for a day's header. */
  row(i: number): LevelRow | null {
    return this.days[this.dayIx[i]]?.rows[this.rowIx[i]] ?? null;
  }

  /** The item after the last of this day's. */
  endOf(day: number): number {
    return this.start[day + 1] ?? this.size;
  }

  /** Is this moment in the days that are loaded? */
  covers(t: number): boolean {
    return this.size > 0 && t >= this.time[0] && t < this.time[this.size - 1] + 3600;
  }

  private find(at: (i: number) => number, v: number): number {
    const last = this.size - 1;
    if (last < 1 || v <= at(0)) return 0;
    if (v >= at(last)) return last;
    let a = 0;
    let b = last;
    while (b - a > 1) {
      const m = (a + b) >> 1;
      if (at(m) <= v) a = m;
      else b = m;
    }
    return a + (v - at(a)) / (at(b) - at(a) || 1);
  }

  private between(at: (i: number) => number, u: number): number {
    if (this.size < 2) return at(0);
    const i = clamp(Math.floor(u), 0, this.size - 2);
    return mix(at(i), at(i + 1), u - i);
  }

  /** The place of a moment, and the moment of a place. */
  uOf(t: number): number {
    return this.find((i) => this.time[i], t);
  }
  timeAt(u: number): number {
    return this.between((i) => this.time[i], u);
  }

  /** Where a place is in pixels, and which place is there: `e` 0 in the list, 1 on the wheel, between them on the way. */
  posOf(u: number, e: number): number {
    return this.between((i) => mix(this.list[i], this.wheel[i], e), u);
  }
  uAt(pos: number, e: number): number {
    return this.find((i) => mix(this.list[i], this.wheel[i], e), pos);
  }

  dayOfU(u: number): number {
    return this.dayIx[clamp(Math.floor(u), 0, this.size - 1)];
  }
  dayOfTime(t: number): number {
    return this.dayOfU(this.uOf(t));
  }

  /** The zman ahead that comes first (of two at one time the first in the list); -1 when none is loaded. */
  nextItem(t: number): number {
    const day = this.dayOfTime(t);
    let best = -1;
    for (let i = this.start[Math.max(0, day - 1)]; i < this.size; i++) {
      if (best >= 0 && this.dayIx[i] > this.dayIx[best] + 1) break;
      const at = this.row(i)?.t ?? null;
      if (at !== null && at > t && (best < 0 || at < (this.row(best)?.t as number))) best = i;
    }
    return best;
  }

  /** The days round this one that all have a sunrise and a sunset: as far as the wheel and the circle go. */
  sunnyRun(day: number): [first: number, last: number] {
    let first = day;
    let last = day;
    while (this.days[first - 1]?.sunny) first--;
    while (this.days[last + 1]?.sunny) last++;
    return [first, last];
  }

  /** Where the place `u` of `from` is here; null when its day is not here. A zman that is gone from its day gives the day's header. */
  moved(from: Timeline, u: number): number | null {
    const i = clamp(Math.floor(u), 0, from.size - 1);
    const day = this.indexOf(from.days[from.dayIx[i]].day);
    if (day < 0) return null;
    const row = from.row(i);
    const j = row ? this.days[day].rows.findIndex((r) => r.key === row.key) : -1;
    return this.start[day] + (j < 0 ? 0 : j + 1) + (u - i);
  }
}
