/**
 * POST /api/calendar/fill: the calendar home's Fill from text (docs/superpowers/specs/2026-12-09-fill-from-text-design.md).
 *
 *   ?user_id=<id>                      (in the query, so the person is known before the body is read)
 *   X-Telegram-Init-Data: <initData>   (or the __Host-famcal_session cookie in a browser)
 *   multipart/form-data: text (up to FILL_TEXT_MAX characters), files (up to FILL_FILES_MAX photos or PDFs, at most
 *   FILL_BYTES_MAX together)
 *
 * Reads them with the bot's readers (src/services/fill/read.ts) and answers what they found, in the editor's wall form:
 * 200 { status: 'ok', ...FillAnswer } (src/lib/calendar-view/fill-types.ts). Nothing is written or stored. 403
 * not_allowed when the plan has no AI events (the bot's voice_events) or the person can add nothing; 400 invalid with
 * the field; 413 too_large; 500 failed (the model or a read, reported). Auth and the rate limit (10 a minute: each read
 * is a model call) answer as every route does. No log line holds the text, a file, a title or a name.
 */

import { NextRequest } from 'next/server';
import { verifyUserAuth } from '@/src/lib/api-auth';
import { fillRateLimiter } from '@/src/lib/rate-limit';
import { requestInitData } from '@/src/lib/request-init-data';
import { captureError } from '@/src/lib/error-capture';
import { authFailure, json } from '@/src/services/calendar-write/respond';
import { FILL_BYTES_MAX, FILL_FILES_MAX, FILL_IMAGE_TYPES, FILL_PDF_TYPE, FILL_TEXT_MAX, type FillAnswer } from '@/src/lib/calendar-view/fill-types';
import { fillAllowed } from '@/src/services/fill/access';
import { readFill, type FillFile } from '@/src/services/fill/read';
import { trackActivityAsync } from '@/src/services/analytics-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** A form's slack beyond its files (the text, the boundaries): a declared length past it is refused unread. */
const FORM_SLACK_BYTES = 64 * 1024;

/** A file's type as the reader takes it, or null. A JPEG named image/jpg is a JPEG. */
function typeOf(file: File): string | null {
  const type = file.type.toLowerCase() === 'image/jpg' ? 'image/jpeg' : file.type.toLowerCase();
  return type === FILL_PDF_TYPE || (FILL_IMAGE_TYPES as readonly string[]).includes(type) ? type : null;
}

/**
 * The body's bytes, or null once they pass `cap`: the rest is not read. A body with no declared length (chunked) is
 * held to the cap as it arrives, so nothing larger is ever buffered.
 */
async function readCapped(body: ReadableStream<Uint8Array> | null, cap: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!body) return new Uint8Array(new ArrayBuffer(0));
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(new ArrayBuffer(size));
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/** How a read came out, for the one log line and the usage event. */
function outcomeOf(answer: FillAnswer): string {
  return answer.kind === 'none' ? `none (${answer.reason})` : answer.kind;
}

export async function POST(request: NextRequest) {
  const auth = await verifyUserAuth(request, request.nextUrl.searchParams.get('user_id'), requestInitData(request), fillRateLimiter, 'calendar-fill');
  if (!auth.success) return authFailure(auth.response);
  const user = auth.user;

  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > FILL_BYTES_MAX + FORM_SLACK_BYTES) {
    console.warn(`[fill] user ${user.id}: refused a ${declared}-byte form unread`);
    return json({ error: 'too_large' }, 413);
  }
  if (!(await fillAllowed(user))) {
    console.log(`[fill] user ${user.id}: not allowed (plan or nothing to add to)`);
    return json({ error: 'not_allowed' }, 403);
  }

  const bytes = await readCapped(request.body, FILL_BYTES_MAX + FORM_SLACK_BYTES);
  if (!bytes) {
    console.warn(`[fill] user ${user.id}: refused a form over ${FILL_BYTES_MAX + FORM_SLACK_BYTES} bytes as it arrived`);
    return json({ error: 'too_large' }, 413);
  }
  let form: FormData;
  try {
    form = await new Response(bytes, { headers: { 'content-type': request.headers.get('content-type') ?? '' } }).formData();
  } catch {
    return json({ error: 'bad_request' }, 400);
  }
  const rawText = form.get('text');
  const text = typeof rawText === 'string' ? rawText : '';
  if (rawText !== null && typeof rawText !== 'string') return json({ error: 'invalid', field: 'text' }, 400);
  if (text.length > FILL_TEXT_MAX) return json({ error: 'invalid', field: 'text' }, 400);
  const parts = form.getAll('files');
  if (parts.some((p) => typeof p === 'string') || parts.length > FILL_FILES_MAX) return json({ error: 'invalid', field: 'files' }, 400);
  const uploads = parts as File[];
  if (uploads.reduce((sum, f) => sum + f.size, 0) > FILL_BYTES_MAX) return json({ error: 'too_large' }, 413);
  const types = uploads.map(typeOf);
  if (types.some((t) => t === null) || uploads.some((f) => f.size === 0)) return json({ error: 'invalid', field: 'files' }, 400);
  if (text.trim() === '' && uploads.length === 0) return json({ error: 'invalid', field: 'text' }, 400);

  const started = Date.now();
  try {
    const files: FillFile[] = await Promise.all(uploads.map(async (f, i) => ({ buffer: Buffer.from(await f.arrayBuffer()), mimeType: types[i] as string })));
    const answer = await readFill(user, { text, files });
    const items = answer.kind === 'create' ? answer.items.length : 0;
    console.log(`[fill] user ${user.id}: ${outcomeOf(answer)} from ${text.length} chars and ${files.length} file(s), ${items} item(s) in ${Date.now() - started} ms`);
    trackActivityAsync(user.id, 'calendar_fill_read', { files: files.length, outcome: answer.kind === 'none' ? answer.reason : answer.kind, items, source: 'app' });
    return json({ status: 'ok', ...answer });
  } catch (err) {
    // As the bot's readers report it (forward-handler, image-handler): a model error names its status, never the text.
    console.error(`[fill] user ${user.id}: the read failed after ${Date.now() - started} ms (${text.length} chars, ${uploads.length} file(s)):`, err);
    captureError(err, 'calendar-fill', { user_id: user.id, files: uploads.length });
    return json({ error: 'failed' }, 500);
  }
}
