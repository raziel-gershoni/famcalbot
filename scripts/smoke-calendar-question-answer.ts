// Smoke test for answering a question about one's own calendar and the typed routes
// (src/services/calendar-questions/answer.ts; spec docs/superpowers/specs/2026-12-17-calendar-questions-design.md §6.1-6.9):
// the plan gate before any model call, today's routes for text that is no question, the Telegram answer with the Open
// button, the WhatsApp one with the Telegram promotion, the spoken form for voice only, the failures, the logs that hold
// no text, title or name, and the Telegram route's order (a group chat, a reminder, the Pro line).
// Every dependency is a fake: no database, no model, no Telegram.
//
//   npx tsx scripts/smoke-calendar-question-answer.ts

import type { UserConfig } from '../src/types';
import type { MessageOptions } from '../src/services/messaging/types';
import { MessagingPlatform, MessageFormat } from '../src/services/messaging/types';
import { AskWindowError } from '../src/services/ask-in-chat/window';
import type { CalendarQuestion } from '../src/services/calendar-questions/types';
import type { AnswerItem, FoundAnswer } from '../src/services/calendar-questions/find';
import type { ModelReply } from '../src/services/calendar-questions/reply';
import { answerCalendarQuestion, routeTypedTelegramText, type AnswerDeps } from '../src/services/calendar-questions/answer';
import en from '../messages/en.json';

/** The line for a plan without questions, as the messages hold it. */
const PRO_LINE = en.bot.calendarQuestion.proOnly;

type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];
async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, reason: err instanceof Error ? err.message : String(err) });
  }
}
function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}
const show = (v: unknown) => JSON.stringify(v);

const user = (more: Partial<UserConfig> = {}) => ({ id: 'u1', name: 'Avi', language: 'en', culture: null, telegramId: 111, pairingId: null, ...more }) as unknown as UserConfig;

const QUESTION: CalendarQuestion = { kind: 'question', window: { kind: 'days', days: ['2026-12-17'], range: { kind: 'day' } }, what: null, direction: 'next', who: null };
const FOUND: FoundAnswer = {
  from: '2026-12-17', to: '2026-12-17', googleGap: false, unknownPerson: false, candidatesCut: 0,
  items: [{ day: '2026-12-17', startTime: '16:00', endTime: '17:00', place: 'PLACEMARK', title: 'Gym TITLEMARK', whose: { key: 'partner', kind: 'partner', name: 'NAMEMARK', aliases: [], calendarIds: [] }, kind: 'event' }],
};

interface Sent { platform: MessagingPlatform; chatId: number | string; html: string; options: MessageOptions }

/** Fake deps that record every call; `read` and `find` answer as given. */
function fakes(more: { allowed?: boolean; question?: CalendarQuestion; readError?: Error; findError?: Error; found?: FoundAnswer; reply?: ModelReply | null | Error } = {}) {
  const replyCalls: { text: string; items: AnswerItem[]; tz: string; googleGap: boolean; tag: string }[] = [];
  const nows: { read?: Date; find?: Date } = {};
  const sent: Sent[] = [];
  const spoken: string[] = [];
  const reads: string[] = [];
  const reports: unknown[] = [];
  const typing: string[] = [];
  const deps: AnswerDeps = {
    typing: async chatId => {
      typing.push(`start:${chatId}`);
      return () => typing.push(`stop:${chatId}`);
    },
    access: async () => more.allowed ?? true,
    timezoneOf: async () => 'Asia/Jerusalem',
    read: async (text, options) => {
      nows.read = options.now;
      reads.push(text);
      if (more.readError) throw more.readError;
      return { question: more.question ?? QUESTION, aiMs: 7, attempts: 1 };
    },
    find: async (_user, _question, _tz, _locale, now) => {
      nows.find = now;
      if (more.findError) throw more.findError;
      return more.found ?? FOUND;
    },
    // No smoke reaches the model: the default is "no model answer" (the code's list)
    reply: async (text, items, ctx) => {
      replyCalls.push({ text, items, tz: ctx.tz, googleGap: ctx.googleGap, tag: ctx.tag });
      if (more.reply instanceof Error) throw more.reply;
      return { reply: more.reply ?? null, attempts: more.reply ? 1 : 0 };
    },
    send: async (platform, chatId, html, options) => {
      sent.push({ platform, chatId, html, options });
    },
    speak: async (_chatId, line) => {
      spoken.push(line);
    },
    report: error => {
      reports.push(error);
    },
  };
  return { deps, sent, spoken, reads, reports, typing, replyCalls, nows };
}

/** Every console line a run writes. */
async function capture<T>(fn: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
  const lines: string[] = [];
  const saved = { log: console.log, warn: console.warn, error: console.error };
  const keep = (...args: unknown[]) => {
    lines.push(args.map(a => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };
  console.log = keep;
  console.warn = keep;
  console.error = keep;
  try {
    return { value: await fn(), lines };
  } finally {
    Object.assign(console, saved);
  }
}

const input = (more: Partial<Parameters<typeof answerCalendarQuestion>[0]> = {}) => ({
  user: user(), text: 'what do I have QMARKER thursday', platform: MessagingPlatform.TELEGRAM, chatId: 111, source: 'typed' as const, ...more,
});

async function main() {
  await check('not allowed: no model call, notAllowed', async () => {
    const f = fakes({ allowed: false });
    const outcome = await answerCalendarQuestion(input(), f.deps);
    assert(outcome === 'notAllowed' && f.reads.length === 0 && f.sent.length === 0, show({ outcome, reads: f.reads, sent: f.sent.length }));
  });

  await check('allowed, not a question: nothing sent, notQuestion', async () => {
    const f = fakes({ question: { kind: 'notQuestion' } });
    const outcome = await answerCalendarQuestion(input(), f.deps);
    assert(outcome === 'notQuestion' && f.sent.length === 0, show({ outcome, sent: f.sent }));
  });

  await check('a question on Telegram: one HTML send with the Open button to the home', async () => {
    const f = fakes();
    const outcome = await answerCalendarQuestion(input(), f.deps);
    assert(outcome === 'answered' && f.sent.length === 1, show({ outcome, sent: f.sent.length }));
    const { html, options } = f.sent[0];
    assert(options.format === MessageFormat.HTML && html.includes('16:00 Gym TITLEMARK'), html);
    const markup = options.replyMarkup as { inline_keyboard: { text: string; web_app?: { url: string } }[][] };
    const url = markup?.inline_keyboard?.[0]?.[0]?.web_app?.url ?? '';
    assert(url.includes('/en/dashboard?user_id=111'), url);
    assert(f.spoken.length === 0, 'typed text was spoken');
  });

  await check('a question on WhatsApp: the Telegram promotion, no Mini App button', async () => {
    const f = fakes();
    await answerCalendarQuestion(input({ platform: MessagingPlatform.WHATSAPP, chatId: 'wa-chat' }), f.deps);
    const { options } = f.sent[0];
    assert(options.telegramCta && !options.replyMarkup && options.format === MessageFormat.HTML, show(options));
  });

  await check('voice: the spoken form goes to speakOutcome', async () => {
    const f = fakes();
    await answerCalendarQuestion(input({ source: 'voice' }), f.deps);
    assert(f.spoken.length === 1 && f.spoken[0].includes('16:00 Gym TITLEMARK'), show(f.spoken));
  });

  await check('the reader giving up: couldNotRead, answered', async () => {
    const f = fakes({ readError: new AskWindowError('"date" is not a date') });
    const outcome = await answerCalendarQuestion(input(), f.deps);
    assert(outcome === 'answered' && f.sent.length === 1 && f.sent[0].html.includes("Couldn't make out"), show(f.sent));
  });

  await check('any other failure: reported, the generic error sent, answered', async () => {
    const f = fakes({ findError: new Error('database down') });
    const outcome = await answerCalendarQuestion(input(), f.deps);
    assert(outcome === 'answered' && f.reports.length === 1 && f.sent.length === 1, show({ outcome, reports: f.reports.length, sent: f.sent }));
  });

  await check('no log line holds the question, a title or a name; one [ask-calendar] line per answer', async () => {
    const f = fakes({ question: { ...QUESTION, what: 'QMARKER', who: { kind: 'person', name: 'NAMEMARK', spellings: [] } } as CalendarQuestion });
    const { lines } = await capture(() => answerCalendarQuestion(input(), f.deps));
    const errorRun = await capture(() => answerCalendarQuestion(input(), fakes({ findError: new Error('boom') }).deps));
    const all = [...lines, ...errorRun.lines];
    assert(!all.some(l => /QMARKER|TITLEMARK|NAMEMARK/.test(l)), show(all));
    const done = lines.filter(l => l.startsWith('[ask-calendar] user u1:'));
    assert(done.length === 1 && /source=typed platform=telegram kind=thing dir=next window=days who=person found=1 lines=1 cut=0 gap=0 ai=7/.test(done[0]), show(lines));
  });

  // The model's answer (spec §14)
  const MODEL: ModelReply = { answer: 'ANSWERMARK Gym ends at {end:1}.', show: [0], times: 'span' };

  await check('the model is asked with the question and the items; its answer is sent and spoken', async () => {
    const f = fakes({ reply: MODEL });
    await answerCalendarQuestion(input({ source: 'voice' }), f.deps);
    assert(f.replyCalls.length === 1 && f.replyCalls[0].text === input().text && f.replyCalls[0].items === FOUND.items && f.replyCalls[0].tz === 'Asia/Jerusalem', show(f.replyCalls));
    const html = f.sent[0]?.html ?? '';
    assert(html.includes('<b>ANSWERMARK Gym ends at 17:00.</b>') && html.includes('16:00–17:00 Gym TITLEMARK (NAMEMARK)'), html);
    assert(f.spoken.length === 1 && f.spoken[0].startsWith('ANSWERMARK Gym ends at 17:00.'), show(f.spoken));
  });

  await check('no model call when there is nothing to show: no item, an unknown name, too many days', async () => {
    const none = fakes({ found: { ...FOUND, items: [] }, reply: MODEL });
    await answerCalendarQuestion(input(), none.deps);
    const unknown = fakes({ found: { ...FOUND, items: [], unknownPerson: true }, reply: MODEL });
    await answerCalendarQuestion(input(), unknown.deps);
    const tooMany = fakes({ question: { ...QUESTION, window: { kind: 'tooManyDays' } } as CalendarQuestion, reply: MODEL });
    await answerCalendarQuestion(input(), tooMany.deps);
    assert(none.replyCalls.length + unknown.replyCalls.length + tooMany.replyCalls.length === 0, 'the model was asked');
    assert(none.sent.length === 1 && unknown.sent.length === 1 && tooMany.sent.length === 1, 'no single line sent');
  });

  await check('the model failing: today\'s list goes out, the failure reported at stage reply; no answer: the list', async () => {
    const failing = fakes({ reply: new Error('gemini 503') });
    const run = await capture(() => answerCalendarQuestion(input(), failing.deps));
    assert(run.value === 'answered' && failing.sent.length === 1 && failing.sent[0].html.includes('\n16:00 Gym TITLEMARK (NAMEMARK)'), show(failing.sent));
    assert(failing.reports.length === 1, show(failing.reports));
    assert(run.lines.some(l => /answer=fallback/.test(l)) && !run.lines.some(l => /gemini 503/.test(l) && !/^\[ask-calendar\]/.test(l)), show(run.lines));
    const capped = fakes({ reply: null });
    const cappedRun = await capture(() => answerCalendarQuestion(input(), capped.deps));
    assert(capped.sent[0]?.html.includes('\n16:00 Gym TITLEMARK') && cappedRun.lines.some(l => /answer=fallback/.test(l)), show(cappedRun.lines));
  });

  await check('the log line says how the answer was made; no line holds the answer, a title, a place or a name', async () => {
    const model = await capture(() => answerCalendarQuestion(input(), fakes({ reply: MODEL }).deps));
    const none = await capture(() => answerCalendarQuestion(input(), fakes({ found: { ...FOUND, items: [] } }).deps));
    const failed = await capture(() => answerCalendarQuestion(input(), fakes({ reply: new Error('ANSWERMARK TITLEMARK') }).deps));
    const done = (lines: string[]) => lines.find(l => l.startsWith('[ask-calendar] user u1: source=')) ?? '';
    assert(/ ai=7 answer=model ai2=\d+$/.test(done(model.lines)), done(model.lines));
    assert(/ ai=7 answer=none ai2=0$/.test(done(none.lines)), done(none.lines));
    assert(/ ai=7 answer=fallback ai2=\d+$/.test(done(failed.lines)), done(failed.lines));
    const all = [...model.lines, ...none.lines, ...failed.lines];
    assert(!all.some(l => /ANSWERMARK|TITLEMARK|NAMEMARK|PLACEMARK|QMARKER/.test(l)), show(all));
  });

  await check('one now for the reader, the finder and the answer; the gap and the log tag reach the model call', async () => {
    const f = fakes({ found: { ...FOUND, googleGap: true }, reply: MODEL });
    await answerCalendarQuestion(input(), f.deps);
    assert(f.nows.read instanceof Date && f.nows.find === f.nows.read, show(f.nows));
    assert(f.replyCalls[0]?.googleGap === true && f.replyCalls[0].tag === '[ask-calendar] user u1:', show(f.replyCalls));
  });

  // The Telegram route
  const routeFakes = (more: { allowed?: boolean; question?: CalendarQuestion; account?: boolean; held?: Set<string>; shown?: Set<number> } = {}) => {
    const f = fakes(more);
    const reminder: string[] = [];
    const changes: string[] = [];
    const held = more.held ?? new Set<string>();
    const shown = more.shown ?? new Set<number>();
    const claims: string[] = [];
    return {
      ...f,
      reminder,
      changes,
      claims,
      route: (text: string, chatType = 'private') =>
        routeTypedTelegramText(111, 111, text, 5, chatType, {
          reminderStep: async (_c, _u, t) => {
            reminder.push(t);
          },
          changeStep: async (u, chatId, t, messageId) => {
            changes.push(`${u.id}:${chatId}:${messageId}:${t}`);
          },
          userOf: async () => (more.account === false ? null : user()),
          hasReminderKeyword: t => /remind/i.test(t),
          claim: async key => {
            claims.push(key);
            if (held.has(key)) return null;
            held.add(key);
            return () => claims.push(`stopped:${key}`);
          },
          proLine: async userId => {
            if (shown.has(userId)) return false;
            shown.add(userId);
            return true;
          },
          answerDeps: f.deps,
        }),
    };
  };

  await check('a reminder the reader calls no question takes the reminder step once', async () => {
    const r = routeFakes({ question: { kind: 'notQuestion' } });
    await r.route('remind me to call mom at 5');
    assert(r.reads.length === 1 && show(r.reminder) === show(['remind me to call mom at 5']) && r.sent.length === 0, show({ reads: r.reads, reminder: r.reminder }));
  });

  await check('typed: no question and no reminder word goes to the change step, not the reminder step', async () => {
    const r = routeFakes({ question: { kind: 'notQuestion' } });
    await r.route('Noa finishes at 12 tomorrow');
    assert(show(r.changes) === show([`${user().id}:111:5:Noa finishes at 12 tomorrow`]) && r.reminder.length === 0 && r.sent.length === 0, show({ changes: r.changes, reminder: r.reminder }));
  });

  await check('a reminder word still goes to the reminder step, not the change step', async () => {
    const r = routeFakes({ question: { kind: 'notQuestion' } });
    await r.route('remind me to call mom at 5');
    assert(r.changes.length === 0 && r.reminder.length === 1, show(r.changes));
  });

  await check('not allowed is unchanged: the Pro line, no change step', async () => {
    const r = routeFakes({ allowed: false });
    await r.route('the dentist is at 5 now');
    assert(r.changes.length === 0 && r.sent.length === 1 && r.sent[0].html === PRO_LINE, show({ changes: r.changes, sent: r.sent.length }));
  });

  await check('a question answered: no reminder step', async () => {
    const r = routeFakes();
    await r.route('what do I have thursday');
    assert(r.reminder.length === 0 && r.sent.length === 1, show(r.reminder));
  });

  await check('not allowed: "hi" gets the Pro line with the plans button; a reminder keyword the reminder step', async () => {
    const hi = routeFakes({ allowed: false });
    await hi.route('hi');
    assert(hi.sent.length === 1 && hi.sent[0].html === PRO_LINE && hi.reminder.length === 0, show(hi.sent));
    const markup = hi.sent[0].options.replyMarkup as { inline_keyboard: { url?: string }[][] };
    assert((markup?.inline_keyboard?.[0]?.[0]?.url ?? '').endsWith('#plans'), show(markup));
    const remind = routeFakes({ allowed: false });
    await remind.route('remind me to call mom');
    assert(remind.sent.length === 0 && remind.reminder.length === 1 && remind.reads.length === 0, show(remind));
  });

  await check('a group chat: the reader is never called; the reminder step as today', async () => {
    const r = routeFakes();
    await r.route('what do I have thursday', 'group');
    assert(r.reads.length === 0 && r.sent.length === 0 && r.reminder.length === 1, show(r));
  });

  await check('no account: the reminder step as today, no read', async () => {
    const r = routeFakes({ account: false });
    await r.route('what do I have thursday');
    assert(r.reads.length === 0 && r.reminder.length === 1, show(r));
  });

  // Final review C1: the default send on Telegram is the one getBot() client (telegram/bot's getMessagingService); the
  // factory needs a bot passed and threw on every Telegram send. The client's methods are stubbed: no Telegram call.
  await check('the default send and the Pro line reach Telegram through the getBot() client', async () => {
    const { getMessagingService } = await import('../src/services/telegram/bot');
    const tg = getMessagingService() as unknown as Record<string, unknown>;
    const got: { chatId: unknown; html: string }[] = [];
    tg.sendMessage = async (chatId: unknown, html: string) => {
      got.push({ chatId, html });
      return 1;
    };
    tg.sendTypingIndicator = async () => {};
    const f = fakes();
    const { send: _send, ...noSend } = f.deps;
    const outcome = await answerCalendarQuestion(input(), noSend);
    assert(outcome === 'answered' && got.length === 1 && got[0].html.includes('Gym TITLEMARK') && f.reports.length === 0, show({ got, reports: f.reports.map(String) }));
    const r = routeFakes({ allowed: false });
    const { send: _s2, ...proNoSend } = r.deps;
    await routeTypedTelegramText(111, 111, 'hi', 9, 'private', {
      reminderStep: async () => {},
      userOf: async () => user(),
      hasReminderKeyword: () => false,
      claim: async () => () => {},
      proLine: async () => true,
      answerDeps: proNoSend,
    });
    assert(got.slice(1).length === 1 && got[1].html === PRO_LINE && r.reports.length === 0, show({ got: got.length, reports: r.reports.map(String) }));
  });

  // Final review I1: Telegram redelivers an update it got no answer to; a slow question must not be answered twice
  await check('a redelivered Telegram message is handled once (the ask: claim), its keep-alive stopped after', async () => {
    const held = new Set<string>();
    const first = routeFakes({ held });
    await first.route('what do I have thursday');
    const again = routeFakes({ held });
    await again.route('what do I have thursday');
    assert(first.sent.length === 1 && first.claims[0] === 'ask:111:5' && first.claims.includes('stopped:ask:111:5'), show(first.claims));
    assert(again.reads.length === 0 && again.sent.length === 0 && again.reminder.length === 0, show({ reads: again.reads, reminder: again.reminder }));
  });

  await check('Telegram shows typing while the question is worked on; WhatsApp has its own', async () => {
    const tg = fakes();
    await answerCalendarQuestion(input(), tg.deps);
    assert(show(tg.typing) === show(['start:111', 'stop:111']), show(tg.typing));
    const notAllowed = fakes({ allowed: false });
    await answerCalendarQuestion(input(), notAllowed.deps);
    assert(notAllowed.typing.length === 0, show(notAllowed.typing));
    const wa = fakes();
    await answerCalendarQuestion(input({ platform: MessagingPlatform.WHATSAPP, chatId: 'wa-chat' }), wa.deps);
    assert(wa.typing.length === 0, show(wa.typing));
  });

  // Final review I2: WhatsApp's runAsync tells a linked Telegram chat which command ran; a typed question is no command,
  // and "thanks" answered by the menu sent "WhatsApp Command: /question" to Telegram
  await check('the WhatsApp question runs without the Telegram command notice', async () => {
    const { readFileSync } = await import('node:fs');
    const webhook = readFileSync('src/services/webhook-handlers.ts', 'utf8');
    assert(/runAsync\(async \(\) => \{[\s\S]{0,600}?answerCalendarQuestion[\s\S]{0,400}?\}, 'question', \{ notifyTelegram: false \}\)/.test(webhook), 'the question is run with the notice');
    assert(/if \(tgId && notifyTelegram\)/.test(webhook), 'runAsync does not honour notifyTelegram');
  });

  // Owner 2026-12-17: the Pro line for typed text at most once every several hours (6), so chit-chat is not met with
  // an upsell each time; a reminder still takes the reminder route
  await check('the Pro line: once in the gap; a second "thanks" gets nothing, a reminder still takes its route', async () => {
    const shown = new Set<number>();
    const first = routeFakes({ allowed: false, shown });
    await first.route('hi');
    const second = routeFakes({ allowed: false, shown });
    await second.route('thanks');
    assert(first.sent.length === 1 && first.sent[0].html === PRO_LINE, show(first.sent));
    assert(second.sent.length === 0 && second.reminder.length === 0, show({ sent: second.sent, reminder: second.reminder }));
    const remind = routeFakes({ allowed: false, shown });
    await remind.route('remind me to call mom');
    assert(remind.reminder.length === 1 && remind.sent.length === 0, show(remind.reminder));
  });

  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : `: ${r.reason}`}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exit(1);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
