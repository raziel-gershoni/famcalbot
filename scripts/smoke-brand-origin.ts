// Smoke test for the one origin (rebrand spec 2026-12-16 "Address"; plan 2026-12-16-rebrand-zehayom Task 1).
//
//  - #1 the site's own URL is the brand module's origin, https://zehayom.app.
//  - #2 in production every built link is on https://zehayom.app, whatever NEXT_PUBLIC_APP_URL says (a Railway variable
//       left at famcal.bot can't send a link, an OAuth redirect or a menu button to the old host).
//  - #3 outside production NEXT_PUBLIC_APP_URL still decides (local development), else localhost:3000.
//  - #4 nothing in the app reads NEXT_PUBLIC_APP_URL but src/config/urls.ts, so every link goes through the one origin.
//
// Run with the fake env (never the real one), from the repo root:
//   bash <scratchpad>/repro/run-env.sh scripts/smoke-brand-origin.ts

let failed = 0;
function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Runs fn with NODE_ENV and NEXT_PUBLIC_APP_URL set as given (undefined: unset), then puts them back. */
function withEnv(env: { NODE_ENV: string; NEXT_PUBLIC_APP_URL?: string }, fn: () => void) {
  const saved = { NODE_ENV: process.env.NODE_ENV, NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL };
  const set = (name: string, value: string | undefined) => {
    if (value === undefined) delete (process.env as Record<string, string | undefined>)[name];
    else (process.env as Record<string, string | undefined>)[name] = value;
  };
  set('NODE_ENV', env.NODE_ENV);
  set('NEXT_PUBLIC_APP_URL', env.NEXT_PUBLIC_APP_URL);
  try {
    fn();
  } finally {
    set('NODE_ENV', saved.NODE_ENV);
    set('NEXT_PUBLIC_APP_URL', saved.NEXT_PUBLIC_APP_URL);
  }
}

async function main() {
  const brand = await import('../src/config/brand');
  const { SITE_URL } = await import('../src/site/config');
  const { getBaseUrl, buildUrl } = await import('../src/config/urls');

  await check('#1 SITE_URL is the brand origin https://zehayom.app', () => {
    assert(brand.APP_ORIGIN === 'https://zehayom.app', `APP_ORIGIN ${brand.APP_ORIGIN}`);
    assert(SITE_URL === brand.APP_ORIGIN, `SITE_URL ${SITE_URL}`);
    assert(brand.APP_HOST === 'zehayom.app' && brand.OLD_HOST === 'famcal.bot' && brand.BRAND_NAME === 'ZeHayom', 'brand constants');
  });

  await check('#2 production: every built link is on https://zehayom.app, even with NEXT_PUBLIC_APP_URL at famcal.bot', () => {
    withEnv({ NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'https://famcal.bot' }, () => {
      assert(getBaseUrl() === 'https://zehayom.app', `getBaseUrl ${getBaseUrl()}`);
      assert(buildUrl('/he/dashboard') === 'https://zehayom.app/he/dashboard', `buildUrl ${buildUrl('/he/dashboard')}`);
    });
    withEnv({ NODE_ENV: 'production' }, () => assert(getBaseUrl() === 'https://zehayom.app', `unset: ${getBaseUrl()}`));
  });

  await check('#3 outside production NEXT_PUBLIC_APP_URL decides, else localhost:3000', () => {
    withEnv({ NODE_ENV: 'development', NEXT_PUBLIC_APP_URL: 'http://localhost:4000' }, () =>
      assert(getBaseUrl() === 'http://localhost:4000', `set: ${getBaseUrl()}`));
    withEnv({ NODE_ENV: 'development' }, () => assert(getBaseUrl() === 'http://localhost:3000', `unset: ${getBaseUrl()}`));
  });

  await check('#4 only src/config/urls.ts reads NEXT_PUBLIC_APP_URL', () => {
    const { readdirSync, readFileSync, statSync } = require('node:fs') as typeof import('node:fs');
    const { join } = require('node:path') as typeof import('node:path');
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name.startsWith('.')) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx|js|mjs)$/.test(name) && path !== 'src/config/urls.ts' && readFileSync(path, 'utf8').includes('NEXT_PUBLIC_APP_URL')) hits.push(path);
      }
    };
    for (const dir of ['src', 'app', 'components', 'i18n']) walk(dir);
    for (const file of ['proxy.ts', 'instrumentation.ts', 'next.config.js']) {
      try {
        if (readFileSync(file, 'utf8').includes('NEXT_PUBLIC_APP_URL')) hits.push(file);
      } catch {
        // the file is optional
      }
    }
    assert(hits.length === 0, `read directly in: ${hits.join(', ')}`);
  });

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
