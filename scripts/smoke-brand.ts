// Guard smoke for the product's name and address (rebrand spec 2026-12-16 "Guard"; plan 2026-12-16-rebrand-zehayom
// Task 3): the old name and the old host don't come back.
//
//  - #1 the guard itself, on planted samples: a message value with FamCal or famcal.bot is a hit, the rename notice
//       (bot.rebrandNotice, which names the old name on purpose) is not; in code a string, a template or JSX text with
//       famcal.bot is a hit, a comment is not.
//  - #2 the repo: no message value in en, he or ru says FamCal or famcal.bot, and no string in src/, app/, components/,
//       i18n/ or public/ holds famcal.bot, but src/config/brand.ts (OLD_HOST) and next.config.js's redirect (not scanned).
//
// "FamCal" in code stays allowed: it is the built-in calendar store's internal name (the 'famcal' source, logs).
//
// Run with the fake env (never the real one), from the repo root:
//   bash <scratchpad>/repro/run-env.sh scripts/smoke-brand.ts

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

/** Message key paths whose values may name the old product, in every language. */
const MESSAGE_ALLOW = new Set(['bot.rebrandNotice']);
/** Files whose strings may hold the old host. */
const FILE_ALLOW = new Set(['src/config/brand.ts']);
const OLD_NAME = /FamCal/;
const OLD_HOST = /famcal\.bot/i;

export interface BrandInput {
  messages: Record<string, unknown>;
  files: { path: string; text: string }[];
}

/** Every place the old name (messages) or the old host (messages and code strings) still shows, as "where: text". */
export function brandHits(input: BrandInput): string[] {
  const hits: string[] = [];
  const walk = (value: unknown, path: string[]) => {
    if (typeof value === 'string') {
      const key = path.slice(1).join('.');
      if (!MESSAGE_ALLOW.has(key) && (OLD_NAME.test(value) || OLD_HOST.test(value))) hits.push(`${path.join('.')}: ${value}`);
    } else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(v, [...path, k]);
    }
  };
  for (const [locale, catalogue] of Object.entries(input.messages)) walk(catalogue, [locale]);

  for (const file of input.files) {
    if (FILE_ALLOW.has(file.path)) continue;
    const kind = file.path.endsWith('.tsx') ? ts.ScriptKind.TSX : file.path.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, kind);
    const visit = (node: ts.Node) => {
      let text: string | null = null;
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text;
      else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) text = node.text;
      else if (ts.isJsxText(node)) text = node.text;
      if (text !== null && OLD_HOST.test(text)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        hits.push(`${file.path}:${line + 1}: ${text.trim()}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return hits;
}

/** The app's code files under the scanned folders. */
function codeFiles(): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx|js|mjs)$/.test(name)) out.push({ path, text: readFileSync(path, 'utf8') });
    }
  };
  for (const dir of ['src', 'app', 'components', 'i18n', 'public']) walk(dir);
  return out;
}

let failed = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`);
  }
}
function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function main() {
  check('#1 the guard on planted samples', () => {
    const count = (input: Partial<BrandInput>) => brandHits({ messages: {}, files: [], ...input }).length;
    assert(count({ messages: { en: { a: 'Hi FamCal' } } }) === 1, 'a message with FamCal');
    assert(count({ messages: { en: { a: { b: 'see famcal.bot/he' } } } }) === 1, 'a message with famcal.bot');
    assert(count({ messages: { he: { bot: { rebrandNotice: 'FamCal נקרא מעכשיו ״זה היום״' } } } }) === 0, 'the rename notice is allowed');
    assert(count({ messages: { en: { a: 'ZeHayom' } } }) === 0, 'the new name');
    assert(count({ files: [{ path: 'src/x.ts', text: "const u = 'https://famcal.bot/x';" }] }) === 1, 'a string');
    assert(count({ files: [{ path: 'src/x.ts', text: 'const u = `https://famcal.bot/${p}`;' }] }) === 1, 'a template');
    assert(count({ files: [{ path: 'src/x.ts', text: '// an account made on famcal.bot\n/* famcal.bot */ const a = 1;' }] }) === 0, 'comments');
    assert(count({ files: [{ path: 'components/x.tsx', text: 'export const X = () => <p>famcal.bot</p>;' }] }) === 1, 'JSX text');
    assert(count({ files: [{ path: 'src/config/brand.ts', text: "export const OLD_HOST = 'famcal.bot';" }] }) === 0, 'the brand module');
    assert(count({ files: [{ path: 'src/x.ts', text: "log('[famcal] store');" }] }) === 0, 'the internal name in code');
  });

  check('#2 the repo: no old name in the catalogues, no old host in the code', () => {
    const messages = Object.fromEntries(['en', 'he', 'ru'].map((l) => [l, JSON.parse(readFileSync(`messages/${l}.json`, 'utf8'))]));
    const hits = brandHits({ messages, files: codeFiles() });
    assert(hits.length === 0, `${hits.length} left:\n  ${hits.join('\n  ')}`);
  });

  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll checks passed');
}

main();
