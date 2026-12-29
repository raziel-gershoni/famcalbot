/**
 * The model's words for the answer to a question about one's own calendar (spec
 * docs/superpowers/specs/2026-12-17-calendar-questions-design.md §14): one call with the items the code found, the answer
 * checked before anything is sent (no clock time or date typed by the model, every token and number naming an item that
 * has it), asked again once after a rejection, as the question reader does. It writes nothing: text.ts fills the tokens
 * and draws the list. A failure here is the caller's to fall back from (answer.ts sends the code's list).
 */

import { buildCalendarAnswerPrompt, CALENDAR_ANSWER_SCHEMA, unmarkAnswerData } from '../../prompts/calendar-answer';
import { instantToWallTime } from '../../utils/wall-time';
import type { Locale } from '../../utils/locale';
import type { CompletionFn } from '../ask-in-chat/window';
import type { Person } from '../ask-in-chat/people';
import { withWeekday } from '../voice/event-lines';
import type { AnswerItem } from './find';

/** start: the list shows each item's start, as before; span: its start-end. */
export type ReplyTimes = 'start' | 'span';
export const REPLY_TIMES: readonly ReplyTimes[] = ['start', 'span'];

export interface ModelReply {
  /** One or two sentences; every clock time and date a {start:N}, {end:N} or {day:N} token (N 1-based). */
  answer: string;
  /** The items to list under it, 0-based, in the model's order. */
  show: number[];
  times: ReplyTimes;
}

/** The model's answer broke a rule. The message names the rule, never the answer. */
export class ModelReplyError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'ModelReplyError';
  }
}

/** Past this many items the code's list answers, with no call. */
export const ANSWER_ITEMS_MAX = 200;
export const ANSWER_MAX_CHARS = 400;
const REPLY_ATTEMPTS = 2;

/** A token the code fills in: {start:N}, {end:N}, {day:N}. */
export const REPLY_TOKEN = /\{(start|end|day):(\d+)\}/g;
/** A clock time or a date typed out: two digits joined by ":", ".", "/" or "-", or an hour with am/pm. */
const TYPED_TIME = /\d\s*[:./-]\s*\d|\d\s*(?:a\.?m\.?|p\.?m\.?)(?!\p{L})/iu;
/** A link, a web address or an @name. */
const LINK = /:\/\/|(?<![\p{L}\p{N}])www\.|(?<![\p{L}\p{N}])t\.me\/|(?<![\p{L}\p{N}_])@[\p{L}\p{N}_]{3,}|(?<![\p{L}\p{N}])[a-z0-9-]+\.(?:com|net|org|io|app|me|co|il|ru|bot|xyz|info|link|ly|us|to|ai|dev)(?![\p{L}\p{N}])/iu;

let monthNames: RegExp | null = null;
/**
 * A month's name in English (long and short, capitalised), Hebrew (with its prefix letters) or Russian (any case
 * ending), from Intl, never a list of our own.
 */
function monthName(): RegExp {
  if (monthNames) return monthNames;
  const months = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2026, i, 15, 12)));
  const name = (locale: string, options: Intl.DateTimeFormatOptions) => months.map(d => new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(d));
  const english = [...name('en-US', { month: 'long' }), ...name('en-US', { month: 'short' })];
  const hebrew = name('he-IL', { month: 'long' });
  // The nominative less its soft ending ("декабр", "ма"): "декабрь", "декабря", "декабре", "мая", "мае"
  const russian = name('ru-RU', { month: 'long' }).map(m => m.toLowerCase().replace(/[ьй]$/, ''));
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const en = `(?<!\\p{L})(?:${english.map(escape).join('|')})(?!\\p{L})`;
  const he = `(?<!\\p{L})[בלמוהשכ]{0,3}-?(?:${hebrew.map(escape).join('|')})(?!\\p{L})`;
  const ru = `(?<!\\p{L})(?:${russian.map(escape).join('|')})(?:ь|я|е|ю|а|й|и)?(?!\\p{L})`;
  monthNames = new RegExp(`${en}|${he}|(?i:${ru})`, 'u');
  return monthNames;
}

/** Item data as the model reads it: one line, no marker, no field separator. */
const oneLine = (text: string) => unmarkAnswerData(text.replace(/\s+/g, ' ').replace(/\|/g, '/')).replace(/\s+/g, ' ').trim();

/** One item as the model reads it: "1. Thursday 2026-12-17 | 07:30-13:00 | School | place: Main St | whose: Noa". */
export function itemForModel(item: AnswerItem, n: number, whoseWord: (p: Person) => string): string {
  // The reader's list knows when an item that began before its day started (startedOn); the questions' items do not
  const since = item.startedOn ? `${withWeekday(item.startedOn.day)}${item.startedOn.time ? ` ${item.startedOn.time}` : ''}` : null;
  const start = item.startTime ?? (since ? `${item.kind === 'reminder' ? 'open since' : 'began'} ${since}` : item.endTime ? 'began earlier' : 'all day');
  // An item that runs past its day ends on its last day: the model reads that day with the end
  const time = item.lastDay
    ? item.endTime ? `${start}, ends ${withWeekday(item.lastDay)} ${item.endTime}` : `${start}, until ${withWeekday(item.lastDay)}`
    : item.startTime && item.endTime ? `${item.startTime}-${item.endTime}`
      : item.endTime ? `${start}, ends ${item.endTime}`
        : start;
  const tags: string[] = [];
  if (item.kind === 'birthday') tags.push(item.age ? `birthday, turns ${item.age}` : 'birthday');
  else if (item.age) tags.push(`year ${item.age}`);
  if (item.kind === 'reminder' || item.kind === 'holiday') tags.push(item.kind);
  if (item.repeats) tags.push('repeats');
  if (item.place) tags.push(`place: ${oneLine(item.place)}`);
  const others = item.alsoWhose ?? [];
  const names = (people: readonly Person[]) => people.map(p => oneLine(whoseWord(p))).join(', ');
  if (item.whose) tags.push(`whose: ${names([item.whose, ...others])}`);
  else if (others.length > 0) tags.push(`also on the calendar of: ${names(others)}`);
  return [`${n}. ${withWeekday(item.day)}`, time, oneLine(item.title), ...tags].join(' | ');
}

/**
 * The model's answer as a reply for `items`, or ModelReplyError naming the broken rule. `quotes` (and every item's title
 * and place) may be quoted as they are, digits and links included: only what the model typed itself is checked.
 */
export function parseModelReply(text: string, items: AnswerItem[], quotes: readonly string[] = []): ModelReply {
  let raw: unknown;
  try {
    raw = JSON.parse(text.trim());
  } catch {
    throw new ModelReplyError('the answer is not JSON');
  }
  if (!raw || typeof raw !== 'object') throw new ModelReplyError('the answer is not a JSON object');
  const { answer: rawAnswer, show: rawShow, times } = raw as Record<string, unknown>;

  if (typeof rawAnswer !== 'string') throw new ModelReplyError('"answer" is not text');
  const answer = rawAnswer.replace(/\s+/g, ' ').trim();
  if (answer.length === 0) throw new ModelReplyError('"answer" is empty');
  if (answer.length > ANSWER_MAX_CHARS) throw new ModelReplyError(`"answer" is longer than ${ANSWER_MAX_CHARS} characters`);
  const untokened = answer.replace(REPLY_TOKEN, ' ');
  if (/[{}]/.test(untokened)) throw new ModelReplyError('"answer" has a token that is not {start:N}, {end:N} or {day:N}');
  // The data as the model read it, longest first so a title inside a place goes with the place
  const data = [...items.flatMap(i => [i.title, i.place ?? '']), ...quotes]
    .flatMap(q => [q.trim(), oneLine(q)])
    .filter(q => q.length > 0)
    .sort((a, b) => b.length - a.length);
  const typed = data.reduce((rest, q) => rest.split(q).join(' '), untokened);
  if (TYPED_TIME.test(typed) || monthName().test(typed)) {
    throw new ModelReplyError('"answer" types a clock time or a date (digits joined by : . / or -, an am/pm hour, or a month\'s name): write every time and date as a token, and a length in words');
  }
  if (LINK.test(typed)) throw new ModelReplyError('"answer" has a link, a web address or an @name that no item has');
  for (const [, field, number] of answer.matchAll(REPLY_TOKEN)) {
    const item = items[Number(number) - 1];
    if (!item) throw new ModelReplyError(`a token names item ${number}, and there are ${items.length}`);
    if (field === 'start' && !item.startTime) throw new ModelReplyError(`{start:${number}} names an item with no start time`);
    if (field === 'end' && !item.endTime) throw new ModelReplyError(`{end:${number}} names an item with no end time`);
  }

  if (!Array.isArray(rawShow)) throw new ModelReplyError('"show" is not a list');
  const show: number[] = [];
  for (const n of rawShow) {
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > items.length) throw new ModelReplyError(`"show" has a number that is not an item from 1 to ${items.length}`);
    if (show.includes((n as number) - 1)) throw new ModelReplyError('"show" names an item twice');
    show.push((n as number) - 1);
  }

  if (!REPLY_TIMES.includes(times as ReplyTimes)) throw new ModelReplyError('"times" is not start or span');
  return { answer, show, times: times as ReplyTimes };
}

export interface WriteReplyOptions {
  now: Date;
  tz: string;
  language: Locale;
  /** The word for whose an item is (text.ts's personWord): the name, or the language's word for a line with none. */
  whoseWord: (p: Person) => string;
  /** Google Calendar could not be read: the model is told the items may lack its events. */
  googleGap?: boolean;
  /** The caller's log prefix ("[ask-calendar] user <id>:"), for the rejection line. */
  logTag?: string;
  /** Defaults to generateAICompletion. Tests inject a fake. */
  complete?: CompletionFn;
}

export interface WriteReplyResult {
  /** Null with no call: no items, or more than ANSWER_ITEMS_MAX. */
  reply: ModelReply | null;
  attempts: number;
}

/**
 * The model's answer to `question` from `items`: one call, and one more after a rejection. Throws the second
 * ModelReplyError, or the call's own error after its retries (withGeminiRetry, inside the AI provider).
 */
export async function writeReply(question: string, items: AnswerItem[], options: WriteReplyOptions): Promise<WriteReplyResult> {
  if (items.length === 0 || items.length > ANSWER_ITEMS_MAX) return { reply: null, attempts: 0 };
  // Imported lazily so this file loads without the SDKs (the smokes inject `complete`).
  const complete = options.complete ?? (await import('../ai-provider')).generateAICompletion;
  const wall = instantToWallTime(options.now, options.tz);
  const today = wall.slice(0, 10);
  const prompt = buildCalendarAnswerPrompt({
    today,
    weekday: withWeekday(today).split(' ')[0],
    time: wall.slice(11, 16),
    tz: options.tz,
    language: options.language,
    question,
    items: items.map((item, i) => itemForModel(item, i + 1, options.whoseWord)),
    googleGap: options.googleGap,
  });
  const names = items.flatMap(item => [...(item.whose ? [item.whose] : []), ...(item.alsoWhose ?? [])].map(p => options.whoseWord(p)));
  const tag = options.logTag ?? '[ask-calendar]';
  let rejection: ModelReplyError | null = null;
  for (let attempt = 1; attempt <= REPLY_ATTEMPTS; attempt++) {
    const request = rejection
      ? `${prompt}\n\nYour previous answer was rejected: ${rejection.message}. Answer again with valid JSON that follows every rule above.`
      : prompt;
    const completion = await complete(request, undefined, { responseJsonSchema: CALENDAR_ANSWER_SCHEMA });
    try {
      return { reply: parseModelReply(completion.text, items, names), attempts: attempt };
    } catch (error) {
      if (!(error instanceof ModelReplyError)) throw error;
      console.warn(`${tag} answer rejected (attempt ${attempt}/${REPLY_ATTEMPTS}): ${error.message}`);
      rejection = error;
    }
  }
  throw rejection!;
}
