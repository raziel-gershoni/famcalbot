/**
 * What the summary says of a fast's times (spec docs/superpowers/specs/2026-12-20-fast-times-design.md, "The summary"): which
 * of the bot's lines (bot.fastTimes.both / begins / ends) and its times, in 24 hours on the person's clock. The times are
 * code's (the person's set at their place, reminder-clock.ts fastTimesFor); the bot's own catalogue words them
 * (getBotMessage), so the model is handed the fast's name with its times already beside it.
 *
 *   a daytime fast   the tomorrow summary (sent the evening before) both; the daily one (sent on the day) its end
 *   Tisha B'Av's eve  its start, in either; Tisha B'Av itself: its end, in either
 *
 * A time the sun does not make is left out; with none left, null (the summary names the fast alone, as before).
 * Pure: no database, network or hebcal.
 */
import { instantToWallTime } from '../../utils/wall-time';
import type { FastTimes } from './day-list';

export type FastNote = { key: 'both' | 'begins' | 'ends'; params: Record<string, string> };

const hhmm = (instant: Date, zone: string): string => instantToWallTime(instant, zone).slice(11, 16);

export function fastNoteOf(fast: FastTimes, zone: string, daily: boolean): FastNote | null {
  const begins = fast.kind === 'tishaBav' || (fast.kind === 'daytime' && daily) ? null : fast.begins;
  const ends = fast.kind === 'tishaBavEve' ? null : fast.ends;
  if (begins && ends) return { key: 'both', params: { begins: hhmm(begins, zone), ends: hhmm(ends, zone) } };
  if (begins) return { key: 'begins', params: { begins: hhmm(begins, zone) } };
  if (ends) return { key: 'ends', params: { ends: hhmm(ends, zone) } };
  return null;
}
