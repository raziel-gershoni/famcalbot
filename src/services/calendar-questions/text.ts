/**
 * The answer to a question about one's own calendar, written by code (spec
 * docs/superpowers/specs/2026-12-17-calendar-questions-design.md §6.7-6.8): a heading, the items grouped by day under the
 * summaries' date line (weekday, day and month, and the Hebrew date for the Jewish calendar), 24 h times, whose an item
 * is when it isn't the asker's, at most MAX_LINES lines, and a spoken form of the heading and the first SPOKEN_LINES.
 * Every title, name and thing is escaped; a Hebrew answer leads right to left.
 */

import { escapeHtml } from '../../utils/html';
import type { Locale } from '../../utils/locale';
import { isolateLtr } from '../../lib/bidi-isolate';
import { hebrewDayLabel } from '../../lib/calendar-view/hebrew-date';
import { leadLtr, leadRtl, type AskTexts } from '../ask-in-chat/text';
import type { Person } from '../ask-in-chat/people';
import type { AskRange } from '../ask-in-chat/window';
import type { AnswerItem, FoundAnswer } from './find';
import type { AskedQuestion } from './types';

/** bot.calendarQuestion in messages/<locale>.json. */
export interface CalendarQuestionTexts {
  heading: string;
  headingThing: string;
  nothingOn: string;
  notFound: string;
  moreLines: string;
  googleGap: string;
  unknownPerson: string;
  tooManyDays: string;
  outOfRange: string;
  couldNotRead: string;
  proOnly: string;
  plansButton: string;
  windowWeek: string;
  windowYear: string;
  windowBack: string;
  windowRecent: string;
  birthday: string;
  birthdayAge: string;
  yearCount: string;
  reminder: string;
  until: string;
}

export interface AnswerWords {
  t: CalendarQuestionTexts;
  /** Ask in a chat's words, reused: the short date, a range, the parts of the day, the people's words. */
  ask: AskTexts;
  locale: Locale;
  tz: string;
  /** 'jewish' adds the Hebrew date to each day's line, as the summaries do. */
  culture?: string | null;
  /** Russian only: `calendarHome.hebrewMonthGenitive`, for "6 тевета". */
  genitive?: readonly string[];
}

export interface AnswerText {
  html: string;
  /** The same answer, short and plain, for the spoken result: the heading, SPOKEN_LINES lines, "and N more". */
  spoken: string;
  /** The item lines shown. */
  lines: number;
}

export const MAX_LINES = 25;
export const SPOKEN_LINES = 3;

/** The words of an answer in `locale` (the bot's catalogue). */
export async function wordsFor(locale: Locale): Promise<Omit<AnswerWords, 'tz' | 'culture'>> {
  const bot = await (await import('../../lib/bot-messages')).getBotMessages(locale);
  const genitive = locale === 'ru' ? (await import('../../../messages/ru.json')).default.calendarHome.hebrewMonthGenitive : undefined;
  return { t: bot.calendarQuestion as CalendarQuestionTexts, ask: bot.askInChat as AskTexts, locale, ...(genitive ? { genitive } : {}) };
}

/** A template's {placeholders} filled in one pass (a value holding "{x}" is never filled again). */
const fill = (template: string, values: Record<string, string>): string =>
  template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in values ? values[key] : whole));

const capitalise = (text: string, locale: Locale) => (locale === 'he' ? text : text.charAt(0).toUpperCase() + text.slice(1));

/** A line in the answer's direction. */
const lead = (line: string, locale: Locale) => (locale === 'he' ? leadRtl(line, locale) : leadLtr(line));

/** A plain date read as the UTC day it names, never through the server's zone. */
const noon = (day: string) => new Date(`${day}T12:00:00Z`);
const intlOf = (locale: Locale) => (locale === 'he' ? 'he-IL' : locale === 'ru' ? 'ru-RU' : 'en-US');
const ddmm = (day: string, w: AnswerWords) => {
  const text = `${day.slice(8, 10)}.${day.slice(5, 7)}`;
  return w.locale === 'he' ? isolateLtr(text) : text;
};

/** A day's line: the summaries' "Thursday, December 17", plus " • 6 Tevet" on the Jewish calendar. */
export function dayLine(day: string, w: AnswerWords): string {
  const date = capitalise(noon(day).toLocaleDateString(intlOf(w.locale), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }), w.locale);
  const hebrew = w.culture === 'jewish' ? hebrewDayLabel(day, w.locale, w.genitive) : '';
  return hebrew ? `${date} • ${hebrew}` : date;
}

/** A day in a range: Ask in a chat's "Friday 13.11" (lower case in Russian: the heading capitalises its start). */
function shortDay(day: string, w: AnswerWords): string {
  const weekday = new Intl.DateTimeFormat(w.locale, { weekday: 'long', timeZone: 'UTC' }).format(noon(day));
  return fill(w.ask.date, { weekday, date: ddmm(day, w) });
}

/** "Thursday 17.12–Friday 18.12"; spaced in Russian, whose days carry a comma ("четверг, 17.12 – пятница, 18.12"). */
const dayRange = (first: string, last: string, w: AnswerWords) => shortDay(first, w) + (w.locale === 'ru' ? ' – ' : '–') + shortDay(last, w);

const clock = (hhmm: string, w: AnswerWords) => (w.locale === 'he' ? isolateLtr(hhmm) : hhmm);

/** ", evening", ", 17:00", ", 18:00-20:00": the part of the day asked, or ''. */
function whenOf(range: AskRange, w: AnswerWords): string {
  switch (range.kind) {
    case 'day':
      return '';
    case 'part':
      return `, ${w.ask.parts[range.part]}`;
    case 'at':
      return `, ${clock(range.time, w)}`;
    case 'between':
      return `, ${fill(w.ask.range, { from: clock(range.from, w), to: clock(range.to, w) })}`;
  }
}

/** The window asked, in words: a day, a range of days, or the open window's words. */
function windowLabel(question: AskedQuestion, w: AnswerWords): string {
  const window = question.window;
  if (window.kind === 'days') {
    const first = window.days[0];
    const last = window.days[window.days.length - 1];
    const days = first === last ? dayLine(first, w) : dayRange(first, last, w);
    return days + whenOf(window.range, w);
  }
  const back = question.direction === 'last';
  return question.what ? (back ? w.t.windowBack : w.t.windowYear) : back ? w.t.windowRecent : w.t.windowWeek;
}

/** The person's name, or the language's word for a line with no name (Ask in a chat's nameOf). */
const nameOf = (person: Person, w: AnswerWords): string => person.name ?? w.ask.people[person.kind === 'kid' ? 'kids' : person.kind];

/** One item, plain: "16:00 Yoga (Dana)", "Noa (birthday, turns 9)", "Camp (until 19.12)". */
function itemLine(item: AnswerItem, w: AnswerWords): string {
  const tags: string[] = [];
  if (item.kind === 'birthday') tags.push(item.age ? fill(w.t.birthdayAge, { age: String(item.age) }) : w.t.birthday);
  else if (item.age) tags.push(fill(w.t.yearCount, { n: String(item.age) }));
  if (item.kind === 'reminder') tags.push(w.t.reminder);
  if (item.lastDay) tags.push(fill(w.t.until, { date: ddmm(item.lastDay, w) }));
  if (item.whose) tags.push(nameOf(item.whose, w));
  const time = item.startTime ? `${clock(item.startTime, w)} ` : '';
  return `${time}${item.title}${tags.length > 0 ? ` (${tags.join(', ')})` : ''}`;
}

/** A one-line answer: the html escaped and led, the spoken form the same text. */
function single(text: string, w: AnswerWords, note?: string): AnswerText {
  const parts = note ? [text, note] : [text];
  return { html: parts.map(p => lead(escapeHtml(p), w.locale)).join('\n\n'), spoken: parts.join(' '), lines: 0 };
}

export function answerText(found: FoundAnswer, question: AskedQuestion, w: AnswerWords): AnswerText {
  const { t } = w;
  const window = question.window;
  if (window.kind === 'tooManyDays') return single(t.tooManyDays, w);
  if (window.kind === 'outOfRange') return single(t.outOfRange, w);
  if (found.unknownPerson) return single(fill(t.unknownPerson, { name: question.who?.kind === 'person' ? question.who.name : '' }), w);

  const note = found.googleGap ? t.googleGap : undefined;
  const label = windowLabel(question, w);
  if (found.items.length === 0) {
    const empty = question.what ? fill(t.notFound, { thing: question.what, window: label }) : fill(t.nothingOn, { window: label });
    return single(empty, w, note);
  }

  const heading = question.what ? fill(t.headingThing, { thing: question.what }) : fill(t.heading, { window: capitalise(label, w.locale) });
  // One named day is the heading itself; any other answer heads each day with its line.
  const dayHeads = !(window.kind === 'days' && window.days.length === 1);
  const shown = found.items.slice(0, MAX_LINES);
  const more = found.items.length - shown.length;

  const html: string[] = [`<b>${escapeHtml(heading)}</b>`];
  if (!dayHeads) html.push('');
  let day = '';
  for (const item of shown) {
    if (dayHeads && item.day !== day) {
      day = item.day;
      html.push('', `<b>${escapeHtml(dayLine(day, w))}</b>`);
    }
    html.push(escapeHtml(itemLine(item, w)));
  }
  if (more > 0) html.push('', escapeHtml(fill(t.moreLines, { count: String(more) })));
  if (note) html.push('', escapeHtml(note));

  const spoken: string[] = [heading];
  let spokenDay = '';
  for (const item of found.items.slice(0, SPOKEN_LINES)) {
    const head = dayHeads && item.day !== spokenDay ? `${dayLine(item.day, w)}: ` : '';
    spokenDay = item.day;
    spoken.push(`${head}${itemLine(item, w)}`);
  }
  if (found.items.length > SPOKEN_LINES) spoken.push(fill(t.moreLines, { count: String(found.items.length - SPOKEN_LINES) }));
  if (note) spoken.push(note);

  return { html: html.map(line => (line ? lead(line, w.locale) : line)).join('\n'), spoken: spoken.join('\n'), lines: shown.length };
}
