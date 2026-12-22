// Smoke test for the writers of a Google refresh token and the once-per-outage mark of the summary's WhatsApp reconnect
// notice (spec docs/superpowers/specs/2026-12-22-whatsapp-quiet-design.md).
//
// The summary's Google reconnect notice goes out on WhatsApp once per outage: User.googleReconnectWaNotifiedAt is set
// after the send, and EVERY write that saves a new Google token must clear it, or a person whose Google broke a second
// time would never be told. What it pins:
//   - the audit: every file under src/ and app/ that writes `googleRefreshToken` (a prisma write of the User row with the
//     field in its data, a call of updateUser / updateUserById / updateGoogleRefreshToken that passes one, or a raw
//     statement that sets it) is listed in CLEARS (and its writes clear the mark) or in NO_NEW_TOKEN with the reason; a
//     new writer fails here until it is classified, and a listed file that no longer writes fails too;
//   - the three generic writers in user-service.ts each clear the mark in their own body when given a token.
//
// No network, no database: it reads source text only.
//   npx tsx scripts/smoke-google-token-writers.ts

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');

type Result = { name: string; ok: boolean; reason?: string };
const results: Result[] = [];

async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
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

/** Every .ts/.tsx file under src/ and app/. */
function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === '.next' || entry.startsWith('.')) continue;
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry)) out.push(path.relative(ROOT, full));
    }
  };
  for (const root of ['src', 'app']) walk(path.join(ROOT, root));
  return out.sort();
}

/** The text of the call whose opening parenthesis is at `open`, to its closing one (strings and comments are not parsed: the writers' calls hold none with a stray parenthesis). */
function callText(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '(') depth++;
    else if (source[i] === ')' && --depth === 0) return source.slice(open, i + 1);
  }
  return source.slice(open);
}

/** One write of a token: what kind it is, the text of the call, where the call starts, and (for built data) the function around it. */
type TokenWrite = { label: string; call: string; start: number; kind: 'inline' | 'built' | 'generic' | 'definition' | 'raw' };

/** True when the `data` argument of a prisma write is not an object literal: `data,` / `data }` (the shorthand) or `data: <name>` / `data: f(...)`. */
function dataIsBuilt(call: string): boolean {
  const at = call.search(/\bdata\b\s*([:,}\n)])/);
  if (at < 0) return false;
  const rest = call.slice(at).replace(/^data\s*/, '');
  if (!rest.startsWith(':')) return true; // shorthand
  return !/^:\s*\{/.test(rest);
}

/** The writes of a token in a file, one entry each. */
function tokenWrites(source: string): TokenWrite[] {
  const found: TokenWrite[] = [];
  // 1. A prisma write of the User row (prisma.user.x or a transaction client's tx.user.x): the field in a data literal, or
  //    data built beforehand (`data`, `data: patch`) in a file that handles the token at all, which is then one to classify
  for (const m of source.matchAll(/\.user\.(update|updateMany|upsert|create|createMany)\(/g)) {
    const start = m.index! + m[0].length - 1;
    const call = callText(source, start);
    const data = call.indexOf('data:');
    if (data >= 0 && /\bgoogleRefreshToken\b/.test(call.slice(data))) found.push({ label: `prisma user.${m[1]}`, call, start, kind: 'inline' });
    // A new row starts with the mark null (the column's default), so only a write to an existing row can need the clear
    else if (!m[1].startsWith('create') && dataIsBuilt(call) && /\bgoogleRefreshToken\b/.test(source)) found.push({ label: `prisma user.${m[1]} with built data`, call, start, kind: 'built' });
  }
  // 2. The generic writers, given a token: a call whose arguments name the field (their own definitions are the third kind)
  for (const m of source.matchAll(/\b(updateUser|updateUserById|updateGoogleRefreshToken)\(/g)) {
    const start = m.index! + m[0].length - 1;
    if (/\bfunction\s*$/.test(source.slice(Math.max(0, m.index! - 20), m.index!))) {
      found.push({ label: `defines ${m[1]}`, call: '', start, kind: 'definition' });
      continue;
    }
    const call = callText(source, start);
    if (/\bgoogleRefreshToken\b/.test(call)) found.push({ label: `${m[1]} with a token`, call, start, kind: 'generic' });
  }
  // 3. A raw statement that sets it
  for (const m of source.matchAll(/\$(executeRaw|queryRaw)\b[\s\S]{0,400}/g)) {
    if (/\bgoogleRefreshToken\b/.test(m[0]) && /\bUPDATE\b|\bINSERT\b/i.test(m[0])) found.push({ label: `raw ${m[1]}`, call: m[0], start: m.index!, kind: 'raw' });
  }
  return found;
}

/** The text from the start of the function around `at` to the end of the call that starts there: where a built data object is made. */
function functionAround(source: string, at: number, call: string): string {
  const starts = [...source.slice(0, at).matchAll(/(?:^|\n)(?:export\s+)?(?:async\s+)?function\s+\w+/g)];
  const from = starts.length > 0 ? starts[starts.length - 1].index! : 0;
  return source.slice(from, at) + call;
}

const CLEAR = /googleReconnectWaNotifiedAt\s*(?::|=)\s*null/;

/** Files whose writes clear the mark (checked: the file sets the field to null), with what they write. */
const CLEARS: Record<string, string> = {
  'src/services/user-service.ts': 'updateUser, updateUserById and updateGoogleRefreshToken (every token save through the generic writers, commitGoogleToken\'s included), each clears it in its own body',
  'src/services/account-linking.ts': 'the merge moves W\'s Google connection to T when T has none: a token T never had, so T\'s mark is cleared with it',
  'src/services/google-disconnect.ts': 'the token is removed (and the copies\' notice stamp cleared with it): the mark goes too, so the next connection starts clean',
};

/** Files that save a token through a generic writer of user-service.ts, which clears the mark itself (the third check below). */
const VIA_GENERIC: Record<string, string> = {
  'src/services/google-connect.ts': 'commitGoogleToken, the one place a consent\'s token is saved (the OAuth callbacks, the refresh-token page and the connect flows all end in it), through updateUserById',
};

/** Files that write the field but save no new token, each with why. */
const NO_NEW_TOKEN: Record<string, string> = {
  'src/services/key-rotation.ts': 're-encrypts the stored token under the new key: the same token, the same outage',
};

async function main(): Promise<void> {
  const files = sourceFiles();
  const text = new Map(files.map(file => [file, readFileSync(path.join(ROOT, file), 'utf8')]));
  const writers = new Map<string, TokenWrite[]>();
  const labels = (file: string) => writers.get(file)!.map(w => w.label);
  for (const file of files) {
    const found = tokenWrites(text.get(file)!);
    if (found.length > 0) writers.set(file, found);
  }

  await check('every file that writes a Google token is classified: its writes clear the once-per-outage mark, or it is listed with why it saves no new token; a new writer fails here until it is', () => {
    const known = new Set([...Object.keys(CLEARS), ...Object.keys(VIA_GENERIC), ...Object.keys(NO_NEW_TOKEN)]);
    const unclassified = [...writers.keys()].filter(file => !known.has(file));
    assert(unclassified.length === 0, `unclassified writers of googleRefreshToken (clear googleReconnectWaNotifiedAt: null in the same write, then list the file in CLEARS (or VIA_GENERIC when it saves through user-service's writers); or list it in NO_NEW_TOKEN with why): ${unclassified.map(f => `${f} [${labels(f).join(', ')}]`).join('; ')}`);
    const stale = [...known].filter(file => !writers.has(file));
    assert(stale.length === 0, `listed but no longer a writer: ${stale.join(', ')}`);
  });

  await check('each write in a file listed as clearing the mark clears it in the same write: an inline data object or a raw statement holds the clear in its own call, built data in the function that builds it (a clear elsewhere in the file does not count)', () => {
    const bad: string[] = [];
    for (const file of Object.keys(CLEARS)) {
      const source = text.get(file)!;
      for (const write of writers.get(file) ?? []) {
        if (write.kind === 'generic' || write.kind === 'definition') continue; // the generic writers: the next check
        const where = write.kind === 'built' ? functionAround(source, write.start, write.call) : write.call;
        if (!CLEAR.test(where)) bad.push(`${file} [${write.label}]`);
      }
    }
    assert(bad.length === 0, `no \`googleReconnectWaNotifiedAt: null\` in the same write: ${bad.join('; ')}`);
  });

  await check('the scan sees both shapes it once missed: data built beforehand, and a clear that sits in another write of the file', () => {
    const built = 'async function save(id: number, patch: object) {\n  await prisma.user.update({ where: { id }, data: patch });\n}\n// googleRefreshToken lives here\n';
    const shorthand = 'const data = {};\n// googleRefreshToken\nawait tx.user.updateMany({ where: { id }, data });\n';
    assert(tokenWrites(built).some(w => w.kind === 'built'), '`data: patch` is not seen');
    assert(tokenWrites(shorthand).some(w => w.kind === 'built'), 'the `data` shorthand is not seen');
    assert(tokenWrites('await prisma.user.update({ where: { id }, data: { name: "x" } });\n// googleRefreshToken\n').length === 0, 'a literal data object with no token is flagged');
    const twoWrites = 'async function a() {\n  await prisma.user.update({ where: { id }, data: { googleRefreshToken: t } });\n}\nasync function b() {\n  await prisma.user.update({ where: { id }, data: { googleReconnectWaNotifiedAt: null } });\n}\n';
    const [only] = tokenWrites(twoWrites);
    assert(only && only.kind === 'inline' && !CLEAR.test(only.call), 'the clear of another write counts for the token write');
    const patched = 'async function c(patch: any) {\n  patch.googleReconnectWaNotifiedAt = null;\n  await prisma.user.update({ where: { id }, data: patch });\n}\n// googleRefreshToken\n';
    const [made] = tokenWrites(patched);
    assert(made && CLEAR.test(functionAround(patched, made.start, made.call)), 'a clear in the function that builds the data is not seen');
  });

  await check('the generic writers (updateUser, updateUserById, updateGoogleRefreshToken) each clear the mark in their own body', () => {
    const source = text.get('src/services/user-service.ts')!;
    for (const name of ['updateUser', 'updateUserById', 'updateGoogleRefreshToken']) {
      const start = source.search(new RegExp(`export async function ${name}\\(`));
      assert(start >= 0, `no ${name}`);
      const end = source.indexOf('\n}\n', start);
      assert(/googleReconnectWaNotifiedAt\s*=\s*null|googleReconnectWaNotifiedAt:\s*null/.test(source.slice(start, end)), `${name} does not clear googleReconnectWaNotifiedAt`);
    }
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : `\n     ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
