// Smoke test for the Google copy calendar's name (rebrand spec 2026-12-16 "Google copy calendars"; plan
// 2026-12-16-rebrand-zehayom Task 6): "<brand> · <name>" from the catalogue (bot.googleSync.calendarName) in the user's
// language, the name bidi-isolated (FSI U+2068 … PDI U+2069) when the name or the language's own prefix is right to
// left, so the separator stays between them in every app that shows it.
//
//  - #1 an English prefix and a Latin name: no isolation.
//  - #2 the Hebrew prefix: the name is isolated, Hebrew or Latin.
//  - #3 an English prefix and a Hebrew name: isolated.
//  - #4 a Russian prefix and a Cyrillic name: no isolation.
//  - #5 COPY_BRAND is 'zehayom' (the worker renames every copy whose pushedBrand differs).
//
// No network, no database. Run with the fake env (never the real one), from the repo root:
//   bash <scratchpad>/repro/run-env.sh scripts/smoke-google-copy-name.ts

import { COPY_BRAND, copyName } from '../src/services/google-sync/calendars';

let failed = 0;
async function check(name: string, actual: () => Promise<unknown>, expected: unknown) {
  const got = await actual();
  if (got === expected) console.log(`PASS ${name}`);
  else {
    failed++;
    console.log(`FAIL ${name}\n  got ${JSON.stringify(got)}, wanted ${JSON.stringify(expected)}`);
  }
}

async function main() {
  await check('#1 en, a Latin name: "ZeHayom · Family"', () => copyName('en', 'Family'), 'ZeHayom · Family');
  await check('#2 he, a Hebrew name: isolated', () => copyName('he', 'משפחה'), 'זה היום · ⁨משפחה⁩');
  await check('#2 he, a Latin name: isolated (the prefix is right to left)', () => copyName('he', 'Family'), 'זה היום · ⁨Family⁩');
  await check('#3 en, a Hebrew name: isolated', () => copyName('en', 'משפחה'), 'ZeHayom · ⁨משפחה⁩');
  await check('#4 ru, a Cyrillic name: no isolation', () => copyName('ru', 'Семья'), 'ZeHayom · Семья');
  await check('#5 COPY_BRAND', async () => COPY_BRAND, 'zehayom');
  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll checks passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
