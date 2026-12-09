/**
 * POST /api/calendar/items/batch: Fill from text's "Add all" (docs/superpowers/specs/2026-12-09-fill-from-text-design.md,
 * decision 3): several new items in one action, each a CreateItemBody (src/lib/calendar-view/editor-types.ts) saved
 * by the editor's own write (createItem), one after another inside one withPartnerNoteBatch, so the partner gets one
 * note for them all.
 *
 *   X-Telegram-Init-Data: <initData>   (or the __Host-famcal_session cookie in a browser)
 *   { user_id, initData?, items: CreateItemBody[] }   (1 to BATCH_MAX items, without user_id and initData each)
 *
 * Every item is checked before any is written: one that doesn't parse answers 400 { error: 'invalid', field:
 * 'items.<i>.<field>' } and nothing is saved. Then 200 { status: 'ok', results }, one per item in order, each the
 * answer its own POST /api/calendar/items would have given (BatchItemResult). A title never reaches a log.
 */

import { NextRequest } from 'next/server';
import { verifyUserAuth } from '@/src/lib/api-auth';
import { calendarWriteRateLimiter } from '@/src/lib/rate-limit';
import { requestInitData } from '@/src/lib/request-init-data';
import { captureError } from '@/src/lib/error-capture';
import { resolveUserTimezone } from '@/src/lib/timezone';
import { authFailure, json, userIdOf, writeAnswer } from '@/src/services/calendar-write/respond';
import { parseCreate, type CreateCommand } from '@/src/services/calendar-write/validate';
import { createItem, scrubbed } from '@/src/services/calendar-write/write';
import { withPartnerNoteBatch } from '@/src/services/partner-notes/batch';
import type { BatchItemResult } from '@/src/lib/calendar-view/fill-types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** The most items one "Add all" saves (a reader's answer is far smaller). */
const BATCH_MAX = 30;

export async function POST(request: NextRequest) {
  const raw: unknown = await request.json().catch(() => null);
  const auth = await verifyUserAuth(request, userIdOf(raw), requestInitData(request, raw), calendarWriteRateLimiter, 'calendar-items-batch');
  if (!auth.success) return authFailure(auth.response);
  const user = auth.user;
  const items = (raw as { items?: unknown } | null)?.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > BATCH_MAX) return json({ error: 'invalid', field: 'items' }, 400);
  const commands: CreateCommand[] = [];
  for (const [i, item] of items.entries()) {
    const parsed = parseCreate(item);
    if (!parsed.ok) return json({ error: 'invalid', field: `items.${i}.${parsed.field}` }, 400);
    commands.push(parsed.value);
  }

  const tz = await resolveUserTimezone(user);
  const results = await withPartnerNoteBatch(async () => {
    const out: BatchItemResult[] = [];
    for (const command of commands) {
      try {
        out.push(writeAnswer(await createItem(user, command, tz)).body as BatchItemResult);
      } catch (err) {
        // The user id only: a store error quotes the title it was given.
        captureError(scrubbed(err), 'calendar-items-batch', { user_id: user.id });
        out.push({ error: 'internal_error' });
      }
    }
    return out;
  });
  const saved = results.filter((r) => 'status' in r).length;
  console.log(`[fill] user ${user.id}: Add all saved ${saved} of ${results.length}`);
  return json({ status: 'ok', results });
}
