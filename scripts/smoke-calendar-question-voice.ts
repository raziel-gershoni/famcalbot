// Smoke test for questions in a voice note (src/services/voice/gemini-voice.ts and
// src/services/calendar-questions/answer.ts; spec docs/superpowers/specs/2026-12-17-calendar-questions-design.md §6.1,
// §6.4, §6.8): the voice prompt's "question" field and "none", a note that only asks, a note that acts and asks, the
// text reader left as it was, and the step both voice handlers call (the answer, the Pro line on Telegram, today's reply
// otherwise). The model and every send are fakes.
//
//   npx tsx scripts/smoke-calendar-question-voice.ts

import fs from 'fs';
import path from 'path';
import Module from 'module';
import type { CalendarAssignment } from '../src/types';
import type { VoiceIntentResult } from '../src/services/event-parser';
import type { MessageOptions } from '../src/services/messaging/types';
import { MessagingPlatform } from '../src/services/messaging/types';
import type { CalendarQuestion } from '../src/services/calendar-questions/types';
import type * as GeminiVoice from '../src/services/voice/gemini-voice';
import type * as Answer from '../src/services/calendar-questions/answer';
import en from '../messages/en.json';

/** The line for a plan without questions, as the messages hold it. */
const PRO_LINE = en.bot.calendarQuestion.proOnly;

// @hebcal/core is ESM-only and tsx loads src/ as CommonJS (smoke-hebrew-holidays.ts): point it at its ESM build first.
const ROOT = path.resolve(__dirname, '..');
const M = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
const resolveFilename = M._resolveFilename;
M._resolveFilename = function (request: string, ...rest: unknown[]) {
  if (request === '@hebcal/core') return path.resolve(ROOT, 'node_modules/@hebcal/core/dist/esm/index.js');
  return resolveFilename.call(this, request, ...rest);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const voice = require('../src/services/voice/gemini-voice') as typeof GeminiVoice;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const answer = require('../src/services/calendar-questions/answer') as typeof Answer;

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

const TZ = 'Asia/Jerusalem';
const CALS: CalendarAssignment[] = [{ calendarId: 'primary', labels: ['primary'], name: 'Mine', color: '' }];
const NOW = new Date('2026-12-17T08:00:00Z');
const CREATE = {
  intent: 'create', confidence: 'high',
  event: { title: 'Dentist', startDate: '2026-12-20', startTime: '10:00', endDate: '2026-12-20', endTime: '11:00', allDay: false, calendarId: 'primary', calendarName: 'Mine', recurrence: null },
};

async function main() {
  await check('the voice prompt asks for "question" and allows "none"', () => {
    const prompt = voice.buildEventExtractionPrompt('en', CALS, TZ, 'voice');
    assert(prompt.includes('"question":'), 'no "question" field');
    assert(prompt.includes('"intent": "create" | "edit" | "delete" | "none"'), 'voice intents lack "none"');
  });

  await check('the text and image prompts have no "question" field', () => {
    for (const mode of ['text', 'image'] as const) {
      const prompt = voice.buildEventExtractionPrompt('en', CALS, TZ, mode);
      assert(!prompt.includes('"question"'), `${mode} prompt mentions "question"`);
    }
  });

  await check('a note that only asks: QUESTION_ONLY with its question, no intents list', () => {
    const read = voice.readVoiceAnswer({ transcription: 'when is the dentist?', intent: 'none', question: '  when is the dentist?  ' }, CALS, TZ, false, NOW);
    assert(read.intentResult.error === voice.QUESTION_ONLY && read.intentResult.intent === 'create', show(read.intentResult));
    assert(read.question === 'when is the dentist?' && read.intentResults === undefined, show(read));
  });

  await check('a note that acts and asks keeps both', () => {
    const read = voice.readVoiceAnswer({ transcription: 'dentist sunday at 10 and when is the recital', ...CREATE, question: 'when is the recital?' }, CALS, TZ, false, NOW);
    assert(read.intentResult.event?.title === 'Dentist' && !read.intentResult.error, show(read.intentResult));
    assert(read.question === 'when is the recital?', show(read.question));
  });

  await check('a note that asks and has its one action in a list of its own keeps both; one whose list says "none" only asks', () => {
    const both = voice.readVoiceAnswer({ transcription: 'x', intent: 'none', intents: [CREATE], question: 'when is the recital?' }, CALS, TZ, false, NOW);
    assert(both.intentResult.event?.title === 'Dentist' && both.intentResults?.length === 1 && both.question === 'when is the recital?', show(both));
    const asks = voice.readVoiceAnswer({ transcription: 'x', intent: 'none', intents: [{ intent: 'none' }], question: 'when is the recital?' }, CALS, TZ, false, NOW);
    assert(asks.intentResult.error === voice.QUESTION_ONLY && asks.intentResults === undefined, show(asks));
  });

  await check('"none" with no question stays today\'s not-understood result; a long or odd question is cut or dropped', () => {
    const none = voice.readVoiceAnswer({ transcription: 'done', intent: 'none', error: 'nothing to change' }, CALS, TZ, false, NOW);
    assert(none.intentResult.error !== voice.QUESTION_ONLY && none.question === null, show(none));
    const long = voice.readVoiceAnswer({ transcription: 'x', intent: 'none', question: 'q'.repeat(400) }, CALS, TZ, false, NOW);
    assert(long.question?.length === 320, String(long.question?.length));
    const odd = voice.readVoiceAnswer({ transcription: 'x', ...CREATE, question: 42 }, CALS, TZ, false, NOW);
    assert(odd.question === null, show(odd.question));
  });

  await check('the text reader ignores a "question" field', () => {
    const intents = voice.extractIntents({ intent: 'none', question: 'when is the dentist?', error: 'no event' }, CALS, TZ);
    assert(intents.length === 1 && !('question' in intents[0]) && intents[0].error !== voice.QUESTION_ONLY, show(intents));
  });

  await check('isQuestionOnly: only a question, no action', () => {
    const only: VoiceIntentResult = { intent: 'create', confidence: 'low', error: voice.QUESTION_ONLY };
    assert(answer.isQuestionOnly(only, undefined), 'question only not seen');
    const withAction = voice.readVoiceAnswer({ transcription: 'x', ...CREATE, question: 'q?' }, CALS, TZ, false, NOW);
    assert(!answer.isQuestionOnly(withAction.intentResult, withAction.intentResults), 'an action counted as question only');
  });

  // The step both voice handlers call
  const user = { id: 'u1', name: 'Avi', language: 'en', culture: null, telegramId: 111, pairingId: null } as never;
  const fakes = (more: { allowed?: boolean; question?: CalendarQuestion } = {}) => {
    const sent: { html: string; options: MessageOptions }[] = [];
    const reads: string[] = [];
    const spoken: string[] = [];
    const deps: Answer.AnswerDeps = {
      access: async () => more.allowed ?? true,
      timezoneOf: async () => TZ,
      read: async text => {
        reads.push(text);
        return { question: more.question ?? { kind: 'question', window: { kind: 'open' }, what: 'dentist', direction: 'next', who: null }, aiMs: 1, attempts: 1 };
      },
      find: async () => ({ from: '2026-12-17', to: '2027-12-18', items: [{ day: '2027-01-05', startTime: '10:00', endTime: null, place: null, title: 'Dentist', whose: null, kind: 'event' }], googleGap: false, unknownPerson: false, candidatesCut: 0 }),
      // No smoke reaches the model: no model answer, the code's list
      reply: async () => ({ reply: null, attempts: 0 }),
      send: async (_p, _c, html, options) => {
        sent.push({ html, options });
      },
      speak: async (_c, line) => {
        spoken.push(line);
      },
      // Telegram's typing indicator is a Bot API call too: left to its default it reached the live API.
      typing: async () => () => {},
      report: () => {},
    };
    return { deps, sent, reads, spoken };
  };

  await check('a question answered once by voice, spoken, nothing else sent', async () => {
    const f = fakes();
    const done = await answer.answerVoiceQuestion('when is the dentist?', { user, platform: MessagingPlatform.TELEGRAM, chatId: 111 }, { answerDeps: f.deps });
    assert(done && f.reads.length === 1 && f.sent.length === 1 && f.spoken.length === 1, show({ done, reads: f.reads, sent: f.sent.length, spoken: f.spoken }));
    assert(!f.sent[0].html.includes("didn't understand"), f.sent[0].html);
  });

  await check('no plan for it: the Pro line once on Telegram; nothing on WhatsApp, today\'s reply follows', async () => {
    const tg = fakes({ allowed: false });
    const tgDone = await answer.answerVoiceQuestion('when is the dentist?', { user, platform: MessagingPlatform.TELEGRAM, chatId: 111 }, { answerDeps: tg.deps });
    assert(tgDone && tg.sent.length === 1 && tg.sent[0].html === PRO_LINE && tg.reads.length === 0, show(tg.sent));
    const wa = fakes({ allowed: false });
    const waDone = await answer.answerVoiceQuestion('when is the dentist?', { user, platform: MessagingPlatform.WHATSAPP, chatId: 'wa' }, { answerDeps: wa.deps });
    assert(!waDone && wa.sent.length === 0, show(wa.sent));
  });

  await check('the question reader disagreeing: nothing sent, today\'s reply follows', async () => {
    const f = fakes({ question: { kind: 'notQuestion' } });
    const done = await answer.answerVoiceQuestion('hmm', { user, platform: MessagingPlatform.TELEGRAM, chatId: 111 }, { answerDeps: f.deps });
    assert(!done && f.sent.length === 0, show(f.sent));
  });

  await check('both voice handlers take the question step', () => {
    const telegram = fs.readFileSync(path.join(ROOT, 'src/services/voice/handler.ts'), 'utf8');
    const webhook = fs.readFileSync(path.join(ROOT, 'src/services/webhook-handlers.ts'), 'utf8');
    const start = webhook.indexOf('async function handleWhatsAppVoice(');
    assert(start >= 0, 'handleWhatsAppVoice not found');
    const whatsapp = webhook.slice(start, webhook.indexOf('\nasync function ', start + 10) > 0 ? webhook.indexOf('\nasync function ', start + 10) : undefined);
    for (const [name, source] of [['Telegram', telegram], ['WhatsApp', whatsapp]] as const) {
      assert(source.includes('isQuestionOnly(') && source.includes('answerVoiceQuestion('), `${name} handler has no question step`);
      const onlyAt = source.indexOf('isQuestionOnly(');
      const notUnderstood = source.indexOf('notUnderstood');
      assert(notUnderstood < 0 || onlyAt < notUnderstood, `${name}: the question step comes after the not-understood reply`);
    }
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
