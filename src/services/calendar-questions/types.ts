/**
 * A question about the person's own calendar, as the reader read it (spec
 * docs/superpowers/specs/2026-12-17-calendar-questions-design.md §4, §6.4).
 */

import type { DayKey } from '../calendar-read/types';
import type { AskRange, AskWho, WindowLimits } from '../ask-in-chat/window';

/** next: the coming one; last: the latest one before now; all: every one in the window. */
export type QuestionDirection = 'next' | 'last' | 'all';
export const QUESTION_DIRECTIONS: readonly QuestionDirection[] = ['next', 'last', 'all'];

/** The days a question asks about: named days, no day at all (the open window), or a day it can't take. */
export type QuestionWindow =
  | { kind: 'days'; days: DayKey[]; range: AskRange }
  | { kind: 'open' }
  | { kind: 'tooManyDays' }
  | { kind: 'outOfRange' };

export type AskedQuestion = { kind: 'question'; window: QuestionWindow; what: string | null; direction: QuestionDirection; who: AskWho | null };

export type CalendarQuestion = { kind: 'notQuestion' } | AskedQuestion;

/** A named range of at most a month; a day 3 months back to a year ahead (owner's answer 5, 2026-12-17). */
export const QUESTION_LIMITS: WindowLimits = { maxDays: 31, daysBack: 92, daysAhead: 366 };

/** No day and no thing ("what's coming up?"): today and the next 6 days. */
export const OPEN_DAYS_NO_THING = 7;

/** A thing asked about longer than this is no thing. */
export const WHAT_MAX_CHARS = 80;

/**
 * The voice reader's result for a note that only asks about the calendar (gemini-voice.ts, re-exported there): a
 * `create` at low confidence with no event, so every flow that does not know it replies as to a note not understood.
 */
export const QUESTION_ONLY = 'question_only';

/** The most of a voice note's question the reader keeps: its own words, as said. */
export const VOICE_QUESTION_MAX_CHARS = WHAT_MAX_CHARS * 4;
