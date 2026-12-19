// Smoke test for what the Privacy Policy and the Terms say about asking the bot about your calendar (spec
// docs/superpowers/specs/2026-12-17-calendar-questions-design.md §8; the owner approved the wording on
// 2026-12-17): scripts/lib/legal-questions.ts holds each sentence and its place, and this holds messages/<lang>.json to it.
//
// What it pins:
//   - L1 the nine edits word for word, each in its place, the same places in en, he and ru;
//   - L2 no text still says a sentence the edits replaced;
//   - L3 LEGAL_UPDATED is the day of the change or later for both texts, and not in the future;
//   - L4 the Russian edits bind a one-letter word to the next, and a dash to the word before it, with a no-break space.
// No network, no DB.

import path from 'node:path';
import en from '../messages/en.json';
import he from '../messages/he.json';
import ru from '../messages/ru.json';
import { QUESTIONS_LEGAL, QUESTIONS_LEGAL_REPLACED } from './lib/legal-questions';
import { nodeAt, plain, problem, type Locale } from './lib/legal-push';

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

const MESSAGES: Record<Locale, { legal: Record<string, { sections: unknown }> }> = { en, he, ru } as never;
const LOCALES: Locale[] = ['en', 'he', 'ru'];
/** The day the owner approved the latest wording ("go", 2026-12-18: the model writes the answers, spec §14.6). */
/** The day each text last changed here: the Privacy Policy's Q6-Q8 on 2026-12-19 (typed changes), the Terms' on 2026-12-18. */
const QUESTIONS_WORDING_DAY = { privacy: '2026-12-20', terms: '2026-12-18' };

const strings = (node: unknown): string[] =>
  typeof node === 'string' ? [node] : node && typeof node === 'object' ? Object.values(node).flatMap(strings) : [];

async function main() {
  await check('L1 each language holds the nine edits word for word, each in its place, the same places in en, he and ru', () => {
    const places = (l: Locale) => show(QUESTIONS_LEGAL[l].map(op => [op.id, op.doc, op.path, op.kind]));
    assert(places('he') === places('en') && places('ru') === places('en'), 'the edits sit in different places in different languages');
    const problems: string[] = [];
    for (const locale of LOCALES) {
      if (QUESTIONS_LEGAL[locale].length !== 9) problems.push(`${locale}: ${QUESTIONS_LEGAL[locale].length} edits, want 9`);
      for (const op of QUESTIONS_LEGAL[locale]) {
        const why = problem(op, MESSAGES[locale].legal[op.doc].sections);
        if (why) problems.push(`${locale} ${why}`);
      }
    }
    assert(problems.length === 0, problems.join('\n'));
  });

  await check('L2 no text still says a sentence the edits replaced', () => {
    for (const locale of LOCALES) {
      const all = [...strings(MESSAGES[locale].legal.privacy), ...strings(MESSAGES[locale].legal.terms)].map(plain);
      for (const old of QUESTIONS_LEGAL_REPLACED[locale]) assert(!all.includes(old), `${locale} still says: ${old.slice(0, 80)}`);
    }
  });

  await check('L3 LEGAL_UPDATED is the day of the change or later for both texts, and not in the future', async () => {
    const { LEGAL_UPDATED } = (await import(path.join(__dirname, '../src/site/legal.ts'))) as { LEGAL_UPDATED: { privacy: string; terms: string } };
    assert(LEGAL_UPDATED.privacy >= QUESTIONS_WORDING_DAY.privacy && LEGAL_UPDATED.terms >= QUESTIONS_WORDING_DAY.terms, show(LEGAL_UPDATED));
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    assert(LEGAL_UPDATED.privacy <= tomorrow && LEGAL_UPDATED.terms <= tomorrow, `in the future: ${show(LEGAL_UPDATED)}`);
  });

  await check('L4 the Russian edits bind a one-letter word to the next, and a dash to the word before it, with a no-break space', () => {
    for (const op of QUESTIONS_LEGAL.ru) {
      const node = nodeAt(MESSAGES.ru.legal[op.doc].sections, op.path);
      assert(typeof node === 'string', `${op.id}: nothing at ${op.path}`);
      assert(!/(^|[\s(«])[вскоуиаяВСКОУИАЯ] /.test(node), `${op.id}: a one-letter word before a plain space: ${node.slice(0, 80)}`);
      assert(!/ —/.test(node), `${op.id}: a plain space before a dash`);
    }
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
