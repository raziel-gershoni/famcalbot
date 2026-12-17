/**
 * Reads a question about the person's own calendar (spec docs/superpowers/specs/2026-12-17-calendar-questions-design.md
 * §6.4): one model call with the schema, the answer checked field by field, asked again once after a rejection, as
 * Ask in a chat's readAskWindow does. The day fields go through Ask in a chat's own parser (parseWindowFields).
 */

import { CALENDAR_QUESTION_SCHEMA, buildCalendarQuestionPrompt } from '../../prompts/calendar-question';
import { instantToWallTime } from '../../utils/wall-time';
import type { DayKey } from '../calendar-read/types';
import { AskWindowError, type CompletionFn, nextDates, parseAskWho, parseWindowFields, readObject } from '../ask-in-chat/window';
import {
  type CalendarQuestion,
  type QuestionDirection,
  type QuestionWindow,
  QUESTION_DIRECTIONS,
  QUESTION_LIMITS,
  WHAT_MAX_CHARS,
} from './types';

const MAX_ATTEMPTS = 2;

/** The model's answer as a question, or not one. Throws AskWindowError naming a field, never a value. */
export function parseCalendarQuestion(text: string, today: DayKey): CalendarQuestion {
  const raw = readObject(text);
  const isQuestion = raw.isQuestion;
  if (typeof isQuestion !== 'boolean') throw new AskWindowError('"isQuestion" is not true or false');
  if (!isQuestion) return { kind: 'notQuestion' };

  const rawWhat = raw.what ?? null;
  if (rawWhat !== null && typeof rawWhat !== 'string') throw new AskWindowError('"what" is not text or null');
  const what = typeof rawWhat === 'string' ? rawWhat.trim() : '';
  if (what.length > WHAT_MAX_CHARS) throw new AskWindowError(`"what" is longer than ${WHAT_MAX_CHARS} characters`);

  // The 31-day cap is for listing days; a thing ("all the dentist appointments in the next two months") may span the
  // whole reachable window, and a range longer than that window cannot fit in it.
  const limits = what ? { ...QUESTION_LIMITS, maxDays: QUESTION_LIMITS.daysBack + QUESTION_LIMITS.daysAhead + 1 } : QUESTION_LIMITS;
  const fields = parseWindowFields(raw, today, limits);
  const window: QuestionWindow =
    fields.kind === 'noDate' ? { kind: 'open' }
      : fields.kind === 'window' ? { kind: 'days', days: fields.days, range: fields.range }
        : fields.kind === 'tooManyDays' && what ? { kind: 'outOfRange' }
          : fields;

  const rawDirection = raw.direction ?? null;
  if (rawDirection !== null && !QUESTION_DIRECTIONS.includes(rawDirection as QuestionDirection)) {
    throw new AskWindowError('"direction" is not next, last, all or null');
  }

  return {
    kind: 'question',
    window,
    what: what || null,
    direction: (rawDirection as QuestionDirection | null) ?? 'next',
    who: parseAskWho(text),
  };
}

export interface ReadCalendarQuestionOptions {
  now: Date;
  tz: string;
  language: 'en' | 'he' | 'ru';
  /** Defaults to generateAICompletion. Tests inject a fake. */
  complete?: CompletionFn;
}

export interface ReadCalendarQuestionResult {
  question: CalendarQuestion;
  /** The model's time over every attempt, in ms. */
  aiMs: number;
  attempts: number;
}

/** One question to the model (and one more after a rejection); throws AskWindowError after two, or the call's own error. */
export async function readCalendarQuestion(text: string, options: ReadCalendarQuestionOptions): Promise<ReadCalendarQuestionResult> {
  // Imported lazily so this file loads without the SDKs (the smokes inject `complete`).
  const complete = options.complete ?? (await import('../ai-provider')).generateAICompletion;
  const wall = instantToWallTime(options.now, options.tz);
  const today = wall.slice(0, 10);
  const prompt = buildCalendarQuestionPrompt({
    today,
    time: wall.slice(11, 16),
    tz: options.tz,
    dates: nextDates(today),
    language: options.language,
    text,
  });
  let rejection: AskWindowError | null = null;
  let aiMs = 0;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const request = rejection
      ? `${prompt}\n\nYour previous answer was rejected: ${rejection.message}. Answer again with valid JSON that follows every rule above.`
      : prompt;
    const startedAt = Date.now();
    const completion = await complete(request, undefined, { responseJsonSchema: CALENDAR_QUESTION_SCHEMA });
    aiMs += Date.now() - startedAt;
    try {
      return { question: parseCalendarQuestion(completion.text, today), aiMs, attempts: attempt };
    } catch (error) {
      if (!(error instanceof AskWindowError)) throw error;
      console.warn(`[ask-calendar] question rejected (attempt ${attempt}/${MAX_ATTEMPTS}): ${error.message}`);
      rejection = error;
    }
  }
  throw rejection!;
}
