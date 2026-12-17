// Smoke test for the matcher's all-matches mode and the series rule (src/services/voice/match-all.ts; spec
// docs/superpowers/specs/2026-12-17-calendar-questions-design.md §6.5-6.6):
//   - matchAll: one call with the schema; the prompt numbers every candidate from 1 and holds the thing asked about;
//     the answer's 1-based indexes come back 0-based; an index outside the list is dropped and counted in a log line
//     that holds no title; an answer that is not JSON throws MatchAllError;
//   - collapseSeries: one occurrence per series, the first or the last; one-off items and other series kept.
// The model is a fake `complete`: no network.
//
//   npx tsx scripts/smoke-calendar-question-match.ts

import type { AICompletionOptions, AICompletionResult } from '../src/services/ai-provider';
import type { CalendarEvent } from '../src/types';
import { MatchAllError, collapseSeries, matchAll } from '../src/services/voice/match-all';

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
const completion = (text: string): AICompletionResult => ({ text, usage: { inputTokens: 1, outputTokens: 1 }, stopReason: 'STOP', model: 'fake', durationMs: 1 });

const TZ = 'Asia/Jerusalem';
const NOW = new Date('2026-12-17T08:00:00Z');
const ev = (summary: string, start: string, end: string, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  summary, start, end, calendarName: 'Home', calendarId: 'famcal:1', ...extra,
});
const CANDIDATES = [
  ev('Dentist TITLEMARK', '2026-12-20T08:00:00Z', '2026-12-20T09:00:00Z'),
  ev('Swimming', '2026-12-21T15:00:00Z', '2026-12-21T16:00:00Z'),
  ev('Dentist check-up', '2027-02-02T07:00:00Z', '2027-02-02T08:00:00Z'),
];

async function main() {
  await check('matchAll: one call, the schema, numbered candidates, 0-based answer', async () => {
    const calls: { prompt: string; options?: AICompletionOptions }[] = [];
    const complete = async (prompt: string, _m?: string, options?: AICompletionOptions) => {
      calls.push({ prompt, options });
      return completion('{"matchedIndexes":[1,3]}');
    };
    const found = await matchAll('dentist', CANDIDATES, 'en', NOW, TZ, complete);
    assert(show(found) === show([0, 2]), show(found));
    assert(calls.length === 1, `calls ${calls.length}`);
    assert(calls[0].options?.responseJsonSchema, 'no schema');
    const p = calls[0].prompt;
    assert(p.includes('1. ') && p.includes('2. ') && p.includes('3. '), 'candidates not numbered');
    assert(p.includes('"dentist"'), 'no description');
  });

  await check('matchAll: an index outside the list is dropped and counted, with no title in the log', async () => {
    const logs: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
    try {
      const found = await matchAll('dentist', CANDIDATES, 'en', NOW, TZ, async () => completion('{"matchedIndexes":[1,10,0]}'));
      assert(show(found) === show([0]), show(found));
    } finally {
      console.warn = warn;
    }
    assert(logs.some(l => l.includes('2')), `no count logged: ${show(logs)}`);
    assert(!logs.some(l => l.includes('TITLEMARK') || l.includes('dentist')), `a log holds a title or the thing: ${show(logs)}`);
  });

  await check('matchAll: an answer that is not JSON throws MatchAllError', async () => {
    let threw = false;
    try {
      await matchAll('dentist', CANDIDATES, 'en', NOW, TZ, async () => completion('sorry'));
    } catch (error) {
      threw = error instanceof MatchAllError;
    }
    assert(threw, 'did not throw MatchAllError');
  });

  await check('matchAll: no candidates makes no call', async () => {
    let called = false;
    const found = await matchAll('dentist', [], 'en', NOW, TZ, async () => { called = true; return completion('{"matchedIndexes":[]}'); });
    assert(!called && found.length === 0, 'called with no candidates');
  });

  await check('collapseSeries: first and last of a series; one-off items and another series kept', () => {
    const weekly = [1, 8, 15].map(d => ev('Class', `2027-01-${String(d).padStart(2, '0')}T15:00:00Z`, `2027-01-${String(d).padStart(2, '0')}T16:00:00Z`, { recurringEventId: 'w' }));
    const birthday = [ev('Noa birthday', '2027-03-03', '2027-03-04', { recurringEventId: 'b' })];
    const oneOff = ev('Dentist', '2027-01-05T08:00:00Z', '2027-01-05T09:00:00Z');
    const all = [weekly[2], oneOff, weekly[0], birthday[0], weekly[1]];
    const first = collapseSeries(all, 'first');
    assert(first.length === 3, show(first.map(e => e.start)));
    assert(first.includes(weekly[0]) && first.includes(oneOff) && first.includes(birthday[0]), 'first: wrong items');
    const last = collapseSeries(all, 'last');
    assert(last.length === 3 && last.includes(weekly[2]), show(last.map(e => e.start)));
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
