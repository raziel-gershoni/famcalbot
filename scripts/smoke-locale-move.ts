// Smoke test for moves inside the Mini App that may land in another language (src/lib/locale-move.ts, 2026-12-21).
//
// React rebuilds <html> when a client move changes the [locale] segment, and on that rebuild it removes every
// attribute <html> has (react-dom's commitHostSingletonAcquisition), its style included. Telegram's SDK and the launch
// theme script keep their CSS variables there (the theme, the viewport, the safe areas under Telegram's fullscreen
// buttons), and Telegram sends them again only when they change. Opened from the chat list (BotFather's /en/dashboard)
// by a Hebrew user, the page gate's move to /he/dashboard dropped them: the page sat under Telegram's buttons in Telegram's
// fallback colours. So a move to another language is a full page load; a move within the page's language stays the
// router's.
//
// - moveInApp: another language → window.location (assign for push, replace for replace), never the router; the same
//   language or a path outside [locale] → the router, never window.location.
// - No router move in app/ or components/ may take a path whose language can differ from the page's: its argument is a
//   template literal starting with the page's own locale (`/${locale}/`, `/${o.locale}/`), or an identifier listed in
//   SAME_LANGUAGE with the reason it holds such a path; anything else goes through moveInApp.
//
// Run with the fake env (no dotenv):
//   npx tsx scripts/smoke-locale-move.ts

import fs from 'fs';
import path from 'path';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const ROOT = path.resolve(__dirname, '..');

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
const show = (value: unknown) => JSON.stringify(value);

/** A router and a window.location that record every move. */
function fakes() {
  const moves: string[] = [];
  const router = { push: (to: string) => void moves.push(`router.push ${to}`), replace: (to: string) => void moves.push(`router.replace ${to}`) };
  (globalThis as Row).window = {
    location: { assign: (to: string) => void moves.push(`location.assign ${to}`), replace: (to: string) => void moves.push(`location.replace ${to}`) },
  };
  return { moves, router };
}

/**
 * Router moves whose argument is a variable that holds a path in the page's own language, with the reason.
 * Key: `<file>: <argument>`.
 */
const SAME_LANGUAGE: Record<string, string> = {
  'app/[locale]/(app)/dashboard/CalendarHome.tsx: href':
    "navigate(href): its callers build href from the page's locale (CalendarHome's own `/${locale}/…`, MenuSheet's and HomeBanners' page())",
};

async function main() {
  const { moveInApp } = (await import(path.join(ROOT, 'src/lib/locale-move.ts'))) as Row;

  await check('#1 a move to another language is a full page load: assign for push, replace for replace; the router is not used', () => {
    const { moves, router } = fakes();
    moveInApp(router, '/he/dashboard?user_id=5550001', 'en', 'replace');
    moveInApp(router, '/ru/settings?user_id=5550001', 'he');
    assert(
      show(moves) === show(['location.replace /he/dashboard?user_id=5550001', 'location.assign /ru/settings?user_id=5550001']),
      `moves: ${show(moves)}`,
    );
  });

  await check("#2 a move within the page's language, or to a path outside [locale], stays the router's", () => {
    const { moves, router } = fakes();
    moveInApp(router, '/he/dashboard?user_id=5550001', 'he', 'replace');
    moveInApp(router, '/en/subscription?user_id=5550001', 'en');
    moveInApp(router, '/refresh-token?user_id=5550001', 'he');
    moveInApp(router, '/he', 'he');
    assert(
      show(moves) ===
        show([
          'router.replace /he/dashboard?user_id=5550001',
          'router.push /en/subscription?user_id=5550001',
          'router.push /refresh-token?user_id=5550001',
          'router.push /he',
        ]),
      `moves: ${show(moves)}`,
    );
  });

  await check("#3 no router move in app/ or components/ takes a path whose language can differ from the page's", () => {
    const stray: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(rel);
        else if (/\.(?:ts|tsx)$/.test(entry.name)) {
          const code = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
          for (const m of code.matchAll(/\brouter\.(?:push|replace)\(\s*([^,)]+)/g)) {
            const arg = m[1].trim();
            // A template literal, or a choice between such literals, each starting with the page's own locale
            const literals = arg.match(/`[^`]*`/g) ?? [];
            const rest = arg.replace(/`[^`]*`/g, '');
            const pageLocale = (lit: string) => /^`\/\$\{(?:o\.)?locale\}\//.test(lit);
            if (literals.length > 0 && literals.every(pageLocale) && (rest.trim() === '' || /^[^`]*\?\s*:\s*$/.test(rest.replace(/\s+/g, ' ').trim()))) continue;
            if (SAME_LANGUAGE[`${rel}: ${arg}`]) continue;
            stray.push(`${rel}: router move to ${arg.slice(0, 60)}`);
          }
        }
      }
    };
    for (const dir of ['app', 'components']) walk(dir);
    assert(stray.length === 0, `use moveInApp (src/lib/locale-move.ts) for these: ${show(stray)}`);
  });

  await check("#4 the page gate's language redirect and Settings' reload in a new language replace the page through moveInApp, from the page's own locale", () => {
    const gate = fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/PageGate.tsx'), 'utf8');
    assert(/moveInApp\(router, to, locale, 'replace'\)/.test(gate), "PageGate's redirect is not moveInApp(router, to, locale, 'replace')");
    const settings = fs.readFileSync(path.join(ROOT, 'app/[locale]/(app)/settings/SettingsClient.tsx'), 'utf8');
    assert(/const locale = useLocale\(\)/.test(settings), "Settings does not read the page's locale");
    assert(
      /moveInApp\(router, `\/\$\{posting\.language\}\/settings\?user_id=\$\{userId\}`, locale, 'replace'\)/.test(settings),
      "Settings' reload in a new language is not moveInApp(…, locale, 'replace')",
    );
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'OK' : 'FAIL'}  ${r.name}${r.ok ? '' : ` — ${r.reason}`}`);
    if (!r.ok) failed++;
  }
  console.log(`\n${results.length - failed}/${results.length} passed (process TZ=${process.env.TZ ?? 'unset'})`);
  process.exit(failed ? 1 : 0);
}

void main();
