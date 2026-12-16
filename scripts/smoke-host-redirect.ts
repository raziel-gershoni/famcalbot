// Smoke test for the old host's redirect (rebrand spec 2026-12-16 decision 3; plan 2026-12-16-rebrand-zehayom Task 2).
//
//  - #1 a page on famcal.bot moves to the same path and query on zehayom.app (307 until a week after the cutover).
//  - #2 the root moves too.
//  - #3 an old Mini App button (…/he/dashboard?user_id=…) keeps its query, so the person opens signed in.
//  - #4 the three exempt paths stay: Telegram's and Meta's webhook (they don't follow a redirect), the service worker
//       (a browser refuses a redirected sw.js) and the Jewish times API (the owner's apps call it).
//  - #5 only those exact paths: /api/webhookx and /api/v1 with no slash still move.
//  - #6 zehayom.app itself is never redirected, and the site's own redirects still work there.
//  - #7 the two hosts in next.config.js (CommonJS, no import of the brand module) match src/config/brand.ts.
//
// The real next.config.js runs through Next's own config tester. No network.
//
// Run with the fake env (never the real one), from the repo root:
//   bash <scratchpad>/repro/run-env.sh scripts/smoke-host-redirect.ts

import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { APP_ORIGIN, OLD_HOST } from '../src/config/brand';

// Next's server puts AsyncLocalStorage on globalThis before it loads anything (next/dist/server/node-environment); the
// config tester loads Next's request storage, so it needs the same before it is required.
(globalThis as { AsyncLocalStorage?: typeof AsyncLocalStorage }).AsyncLocalStorage = AsyncLocalStorage;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { unstable_getResponseFromNextConfig } = require('next/experimental/testing/server') as typeof import('next/experimental/testing/server');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const nextConfig = require('../next.config.js');

let failed = 0;
function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n  ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** What the config answers for a URL: the status and the Location header (null when it is no redirect). */
async function answer(url: string): Promise<{ status: number; location: string | null }> {
  const res = await unstable_getResponseFromNextConfig({ url, nextConfig, headers: { host: new URL(url).host } });
  return { status: res.status, location: res.headers.get('location') };
}

async function expectMove(from: string, to: string, status = 307) {
  const got = await answer(from);
  assert(got.status === status && got.location === to, `${from}: ${got.status} ${got.location} (wanted ${status} ${to})`);
}

async function expectStay(url: string) {
  const got = await answer(url);
  assert(got.location === null, `${url}: redirected ${got.status} to ${got.location}`);
}

async function main() {
  await check('#1 a page on famcal.bot moves to the same path and query on zehayom.app (307)', async () => {
    await expectMove('https://famcal.bot/he/zmanim?x=1', 'https://zehayom.app/he/zmanim?x=1');
    await expectMove('https://famcal.bot/ru/zmanim/jerusalem', 'https://zehayom.app/ru/zmanim/jerusalem');
  });

  await check('#2 the root moves', async () => {
    await expectMove('https://famcal.bot/', 'https://zehayom.app/');
  });

  await check('#3 an old Mini App button keeps its query', async () => {
    await expectMove('https://famcal.bot/he/dashboard?user_id=123', 'https://zehayom.app/he/dashboard?user_id=123');
  });

  await check('#4 the webhook, the service worker and the Jewish times API stay on famcal.bot', async () => {
    await expectStay('https://famcal.bot/api/webhook');
    await expectStay('https://famcal.bot/api/webhook/whatsapp');
    await expectStay('https://famcal.bot/api/v1/shabbat?city=jerusalem');
    await expectStay('https://famcal.bot/api/v1/day');
    await expectStay('https://famcal.bot/sw.js');
  });

  await check('#5 only those exact paths are exempt', async () => {
    await expectMove('https://famcal.bot/api/webhookx', 'https://zehayom.app/api/webhookx');
    await expectMove('https://famcal.bot/api/v1', 'https://zehayom.app/api/v1');
    await expectMove('https://famcal.bot/sw.jsx', 'https://zehayom.app/sw.jsx');
    await expectMove('https://famcal.bot/api/calendar/items', 'https://zehayom.app/api/calendar/items');
  });

  await check('#6 zehayom.app is never redirected, and the site\'s own redirects still work there', async () => {
    await expectStay('https://zehayom.app/he/zmanim');
    await expectStay('https://zehayom.app/');
    await expectMove('https://zehayom.app/how-it-works', 'https://zehayom.app/#how', 308);
  });

  await check('#7 next.config.js names the brand module\'s two hosts', async () => {
    const text = readFileSync('next.config.js', 'utf8');
    assert(text.includes(`value: '${OLD_HOST}'`), `no host rule for ${OLD_HOST}`);
    assert(text.includes(`destination: '${APP_ORIGIN}/:path`), `no destination on ${APP_ORIGIN}`);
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
