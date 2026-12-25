/**
 * What the bot does with what the reader found in a person's text: the one decision for Telegram (typed-route.ts, the
 * 'change' mode) and WhatsApp (whatsapp-typed.ts), each with its own way of sending (TypedChat). Specs:
 * docs/superpowers/specs/2026-12-25-typed-events-design.md and 2026-12-25-whatsapp-typed-events-design.md.
 *
 * Everything found is answered: a card for what is new (nothing is saved before a tap), a question for a reminder that
 * can't be placed, one line for a zman the parser refused, then the first change where the chat has a change flow.
 * Something new whose time couldn't be read gets one line, when nothing else was answered.
 */

import { getBotMessages } from '../../lib/bot-messages';
import { captureError } from '../../lib/error-capture';
import { errorKindForLog } from '../../lib/log-safe';
import { zmanParseQuestion } from '../voice/confirmations';
import type { ParsedEvent, VoiceIntentResult } from '../event-parser';
import type { UserConfig } from '../../types';
import { resolveReminderIntents, type ReminderFailure } from './resolve';

export type CreateResult = VoiceIntentResult & { event: ParsedEvent };

/** How the answer reaches the person: their chat's own cards and messages. Each throws when nothing was shown. */
export interface TypedChat {
  /** One card, or the list for several. */
  showNew: (creates: CreateResult[]) => Promise<void>;
  /** A question for each reminder that can't be placed. `answered`: something was already shown. */
  ask: (failures: ReminderFailure[], answered: boolean) => Promise<void>;
  /** One line of plain text. */
  say: (line: string) => Promise<void>;
  /** An edit or a delete; absent where the chat has no change flow (WhatsApp), and then a change is no answer. */
  change?: (change: VoiceIntentResult) => Promise<void>;
}

export interface TypedRead {
  /** Every item read, as read: an event stays an event. */
  results: VoiceIntentResult[];
  /** Given when the reader resolved the reminders itself (readForwardedText): the ones it couldn't place, which `results` holds as creates with no event. */
  failures?: ReminderFailure[];
}

const KINDS = ['event', 'reminder', 'edit', 'delete', 'unreadable'] as const;

/** What the reader found, by kind: counts only. A zman the parser refused is one of the unreadable. */
function countRead({ results, failures = [] }: TypedRead): Record<(typeof KINDS)[number], number> {
  const is = (test: (r: VoiceIntentResult) => boolean) => results.filter(test).length;
  return {
    event: is(r => r.intent === 'create' && !!r.event && r.event.kind !== 'reminder'),
    reminder: is(r => r.intent === 'create' && r.event?.kind === 'reminder') + failures.length,
    edit: is(r => r.intent === 'edit'),
    delete: is(r => r.intent === 'delete'),
    unreadable: is(r => r.intent === 'create' && !r.event && !r.nothingFound) - failures.length,
  };
}

/** The counts for a log line ("event=1 reminder=0 …"), never a word of the text; null when nothing was found. */
export function readForLog(read: TypedRead): string | null {
  const counts = countRead(read);
  return KINDS.every(kind => counts[kind] === 0) ? null : KINDS.map(kind => `${kind}=${counts[kind]}`).join(' ');
}

export interface TypedAnswer {
  /** The parts that reached the person, in order: card, bulk, question, zman, edit, delete, unclear. */
  sent: string[];
  failed: Array<{ part: string; error: unknown }>;
}

/** Answers what was found. Each part is on its own, so one that fails leaves the others. Never throws (settleTyped reports). */
export async function answerTyped(user: UserConfig, timezone: string, read: TypedRead, chat: TypedChat): Promise<TypedAnswer> {
  const { results } = read;
  const answer: TypedAnswer = { sent: [], failed: [] };
  /** Runs one part, which says whether it sent anything. */
  const part = async (name: string, run: () => Promise<boolean>) => {
    try {
      if (await run()) answer.sent.push(name);
    } catch (error) {
      answer.failed.push({ part: name, error });
    }
  };
  const language = user.language || 'en';

  let intents = results;
  let failures = read.failures ?? [];
  if (!read.failures && results.some(r => r.event?.kind === 'reminder')) {
    // Reminders that can't be resolved are left out, so the events beside them still get their card
    intents = results.filter(r => r.event?.kind !== 'reminder');
    await part('resolve', async () => {
      // No selfOnly, as in the reminder mode: these are the person's own words
      ({ intents, failures } = await resolveReminderIntents(user, results, timezone));
      return false;
    });
  }

  // An event with a remark in `error` still gets its card, as a single one does in voice: nothing is saved before a tap
  const creates = intents.filter((r): r is CreateResult => r.intent === 'create' && !!r.event);
  if (creates.length > 0) await part(creates.length > 1 ? 'bulk' : 'card', async () => (await chat.showNew(creates), true));
  if (failures.length > 0) await part('question', async () => (await chat.ask(failures, answer.sent.length > 0), true));
  await part('zman', async () => {
    const line = await zmanParseQuestion(results, language);
    if (line) await chat.say(line);
    return !!line;
  });
  const { change: showChange } = chat;
  const change = showChange && results.find(r => r.intent === 'edit' || r.intent === 'delete');
  if (change) await part(change.intent, async () => (await showChange(change), true));

  // Something new with no day or time that could be read: said only when the message got no other answer
  if (answer.sent.length === 0 && answer.failed.length === 0 && countRead(read).unreadable > 0) {
    await part('unclear', async () => (await chat.say((await getBotMessages(language)).nativeReminders.typed.eventUnclear), true));
  }
  return answer;
}

/**
 * Reports the parts that failed and says in one line what was sent. Once a part reached the person, another part's failure
 * is a warning only, and they are not told anything failed. With nothing sent, the first failure is the whole message's:
 * it is returned, for the caller to report and answer.
 */
export function settleTyped({ sent, failed }: TypedAnswer, tag: string, context: string, userId: number): { part: string; error: unknown } | null {
  const whole = sent.length === 0 && failed.length > 0 ? failed[0] : null;
  for (const { part, error } of whole ? failed.slice(1) : failed) captureError(error, context, { user_id: userId, part }, 'warning');
  if (whole) return whole;
  const lost = failed.map(({ part, error }) => `${part} (${errorKindForLog(error)})`).join(', ');
  if (sent.length > 0) console.log(`${tag} sent ${sent.join(',')}${lost ? `; failed ${lost}` : ''}`);
  return null;
}
