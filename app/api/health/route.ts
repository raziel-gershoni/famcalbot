import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Liveness only: Railway calls this every 30 seconds while a deployment is live, so it answers
 * from the process and touches nothing else. A database query here keeps Neon awake around the
 * clock (it suspends after 5 idle minutes). The database check and the subscription reminders
 * run once a day in the 03:00 job (`handleHealth`, src/cron/scheduler.ts).
 */
export async function GET() {
  return NextResponse.json({ status: 'healthy', timestamp: new Date().toISOString() });
}
