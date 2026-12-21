/**
 * The health route (`GET /api/health`) is a liveness check: Railway calls it every 30 seconds
 * for as long as a deployment is live (its continuous healthchecks), so it answers from the
 * process alone, with no database query and no subscription run. A query there kept Neon awake
 * around the clock from the 2026-12-16 deploy on (it suspends only after 5 idle minutes, and
 * its free compute is ~100 CU-hours a month). The daily 03:00 job (`handleHealth`, scheduler.ts)
 * still checks the database and runs the subscription reminders, once a day.
 *
 * Run: npx tsx scripts/smoke-health-route.ts
 */

import path from 'node:path';
import { stubModules, recorder, type Call } from './lib/dst-harness';

const SRC = path.join(path.resolve(__dirname, '..'), 'src');

const dbCalls: Call[] = [];
let subscriptionRuns = 0;

stubModules({
  [`${SRC}/utils/prisma.ts`]: { prisma: recorder(dbCalls), withRetry: (fn: () => unknown) => fn() },
  [`${SRC}/services/subscription-reminders.ts`]: { processSubscriptionReminders: async () => { subscriptionRuns++; } },
});

const results: Array<{ name: string; ok: boolean; reason?: string }> = [];

async function check(name: string, fn: () => Promise<void>) {
  dbCalls.length = 0;
  subscriptionRuns = 0;
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, reason: err instanceof Error ? err.message : String(err) });
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

async function main() {
  console.log = () => {};

  await check('GET /api/health answers 200 from the process: no database query, no subscription run', async () => {
    const { GET } = await import('../app/api/health/route');
    const res = await GET();
    assert(res.status === 200, `status ${res.status}`);
    const body = await res.json() as { status?: string };
    assert(body.status === 'healthy', `body ${JSON.stringify(body)}`);
    assert(dbCalls.length === 0, `database calls: ${dbCalls.map(c => c.path).join(', ')}`);
    assert(subscriptionRuns === 0, `subscription runs: ${subscriptionRuns}`);
  });

  await check('the daily health job still checks the database and runs the subscription reminders once', async () => {
    const { handleHealth } = await import('../src/cron/handlers');
    await handleHealth();
    await new Promise(resolve => setImmediate(resolve));
    assert(dbCalls.some(c => c.path === '$queryRaw'), `database calls: ${dbCalls.map(c => c.path).join(', ') || 'none'}`);
    assert(subscriptionRuns === 1, `subscription runs: ${subscriptionRuns}`);
  });

  const failed = results.filter(r => !r.ok);
  for (const r of results) process.stdout.write(`${r.ok ? 'OK ' : 'FAIL'}  ${r.name}${r.reason ? ` — ${r.reason}` : ''}\n`);
  process.stdout.write(`\nscripts/smoke-health-route.ts: ${results.length - failed.length}/${results.length} passed\n`);
  process.exit(failed.length ? 1 : 0);
}

main().catch(err => {
  process.stderr.write(`smoke-health-route crashed: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
