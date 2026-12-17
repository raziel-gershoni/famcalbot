// Smoke test: the Privacy Policy and the Terms say what asking FamCal in another chat adds (spec
// docs/superpowers/specs/2026-11-07-ask-in-chat-design.md §9; CLAUDE.md: the legal texts change only on the owner's word,
// in all three languages at once, with a new LEGAL_UPDATED):
//   - G1 each language holds the eight edits of scripts/lib/legal-ask.ts word for word, each in its place, the same
//     places in en, he and ru, and the entry after each new one is the one that moved on;
//   - G2 none still says a sentence an edit replaced;
//   - G3 LEGAL_UPDATED is the day of the change or later (the Terms never older than their own Pro-only change of
//     2026-11-20; each text moves alone when only it changes), and not in the future;
//   - G4 the Russian edits bind a one-letter word and a dash with a no-break space;
//   - G5 every edit of the 2026-11-08 people spec still in its wording (A1, A6, A8; A7 has said the calendar questions too
//     since 2026-12-17, legal-questions.ts Q5) is drafted in that spec's section 6 in all three languages, word for word,
//     so the owner has seen the wording that is in the messages;
//   - G6 the base spec's ruling 13 (answer language) points to the people spec's section 9, so the older spec is not read
//     as saying an account holder's answer is in the caller's FamCal language.
// Nothing is faked: no DB, Redis or network.
//
//   npx tsx scripts/smoke-ask-in-chat-legal.ts

import fs from 'node:fs';
import path from 'node:path';
import en from '../messages/en.json';
import he from '../messages/he.json';
import ru from '../messages/ru.json';
import { ASK_LEGAL, ASK_LEGAL_REPLACED } from './lib/legal-ask';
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
/** The day the ask-in-chat wording last changed (the lines by person, spec 2026-11-08-ask-in-chat-people §6). */
const ASK_WORDING_DAY = '2026-11-08';
/** The day the Terms said Ask FamCal in a chat is Pro only (owner 2026-11-20). */
const ASK_PRO_ONLY_DAY = '2026-11-20';

const strings = (node: unknown): string[] =>
  typeof node === 'string' ? [node] : node && typeof node === 'object' ? Object.values(node).flatMap(strings) : [];

async function main() {
  await check('G1 each language holds the eight edits word for word, each in its place, the same places in en, he and ru', () => {
    const places = (l: Locale) => show(ASK_LEGAL[l].map(op => [op.id, op.doc, op.path, op.kind]));
    assert(places('he') === places('en') && places('ru') === places('en'), 'the edits sit in different places in different languages');
    const problems: string[] = [];
    for (const locale of LOCALES) {
      if (ASK_LEGAL[locale].length !== 8) problems.push(`${locale}: ${ASK_LEGAL[locale].length} edits, want 8`);
      for (const op of ASK_LEGAL[locale]) {
        const why = problem(op, MESSAGES[locale].legal[op.doc].sections);
        if (why) problems.push(`${locale} ${why}`);
      }
    }
    assert(problems.length === 0, problems.join('\n'));
  });

  await check('G2 no text still says a sentence an edit replaced', () => {
    for (const locale of LOCALES) {
      const all = [...strings(MESSAGES[locale].legal.privacy), ...strings(MESSAGES[locale].legal.terms)].map(plain);
      for (const old of ASK_LEGAL_REPLACED[locale]) assert(!all.includes(old), `${locale} still says: ${old.slice(0, 80)}`);
    }
  });

  await check('G3 LEGAL_UPDATED is the day of the change or later, the Terms never older than their Pro-only change, not in the future', async () => {
    const { LEGAL_UPDATED } = (await import(path.join(__dirname, '../src/site/legal.ts'))) as { LEGAL_UPDATED: { privacy: string; terms: string } };
    const today = new Date().toISOString().slice(0, 10);
    assert(LEGAL_UPDATED.privacy >= ASK_WORDING_DAY && LEGAL_UPDATED.terms >= ASK_WORDING_DAY, show(LEGAL_UPDATED));
    // The Terms moved on alone 2026-11-20 (Ask FamCal in a chat is Pro only), and the Privacy Policy alone 2026-11-24 (the
    // menu revamp moved Disconnect Google): each date is its own text's, so the Terms only never go back past their change
    assert(LEGAL_UPDATED.terms >= ASK_PRO_ONLY_DAY, show(LEGAL_UPDATED));
    // One day of slack: the ship day is Israel's, and UTC can still be on the day before.
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    assert(LEGAL_UPDATED.privacy <= tomorrow && LEGAL_UPDATED.terms <= tomorrow, `in the future: ${show(LEGAL_UPDATED)}`);
  });

  await check('G4 the Russian edits bind a one-letter word to the next, and a dash to the word before it, with a no-break space', () => {
    for (const op of ASK_LEGAL.ru) {
      const node = nodeAt(MESSAGES.ru.legal[op.doc].sections, op.path);
      assert(typeof node === 'string', `${op.id}: nothing at ${op.path}`);
      assert(!/(^|[\s(«])[вскоуиаяВСКОУИАЯ] /.test(node), `${op.id}: a one-letter word before a plain space: ${node.slice(0, 80)}`);
      assert(!/ —/.test(node), `${op.id}: a plain space before a dash`);
    }
  });

  await check('G5 the edits of the people spec still in its wording (A1, A6, A8) are drafted in its section 6, word for word in every language', () => {
    const spec = fs.readFileSync(path.join(__dirname, '../docs/superpowers/specs/2026-11-08-ask-in-chat-people-design.md'), 'utf8').replace(/\u00a0/g, ' ');
    const section = spec.slice(spec.indexOf('## 6. The Privacy Policy'), spec.indexOf('## 7. Files'));
    const problems: string[] = [];
    // A7's 2026-11-08 draft is in that spec; since 2026-12-17 it also says the calendar questions (legal-questions.ts Q5, spec 2026-12-17 §8)
    for (const id of ['A1', 'A6', 'A8']) {
      const at = section.indexOf(`### ${id}.`);
      if (at < 0) {
        problems.push(`${id}: no "### ${id}." draft in the spec's section 6`);
        continue;
      }
      const draft = section.slice(at).split(/\n### /)[0] ?? '';
      // The spec is a dated record and still says FamCal: it is read in the product's new name (the Hebrew rules of the rename: a prefix letter joins the opening gershayim)
      const rebranded = (locale: Locale) => (locale === 'he' ? draft.replace(/([בלמשוכ])[-־]FamCal/g, '$1״זה היום״').replace(/FamCal/g, '״זה היום״') : draft.replace(/FamCal/g, 'ZeHayom'));
      for (const locale of LOCALES) {
        const op = ASK_LEGAL[locale].find(o => o.id === id);
        if (!op || !('text' in op) || !rebranded(locale).includes(`New: ${op.text}`)) problems.push(`${id} ${locale}: the spec's draft is not the messages' wording`);
      }
    }
    assert(problems.length === 0, problems.join('\n'));
  });

  await check("G6 the base spec's ruling 13 points to the people spec's section 9 (answer language)", () => {
    const base = fs.readFileSync(path.join(__dirname, '../docs/superpowers/specs/2026-11-07-ask-in-chat-design.md'), 'utf8');
    const line = base.split('\n').find(l => /^13\. \*\*Language/.test(l));
    assert(line, 'ruling 13 (Language) not found in the base spec');
    assert(line.includes('2026-11-08-ask-in-chat-people-design.md') && line.includes('§9'), "ruling 13 does not point to the people spec's §9");
    assert(line.includes('language_code'), 'ruling 13 lost the no-account language_code part');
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
  console.error('smoke crashed:', err);
  process.exit(1);
});
