// The write routes' common answers (home editing spec §3): private, no-store JSON, and a
// WriteResult as its status code.

import { NextResponse } from 'next/server';
import type { WriteResponse } from '../../lib/calendar-view/editor-types';
import type { WriteResult } from './write';

export const NO_STORE = 'private, no-store';

export function json(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': NO_STORE } });
}

/** A failed auth answer (400/401/403/404/429), made private as the home's other routes do. */
export function authFailure(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', NO_STORE);
  return response;
}

/** The body's user_id (the Telegram id, or the account's id for a browser session), as a string. */
export function userIdOf(raw: unknown): string | null {
  const id = (raw as { user_id?: unknown } | null)?.user_id;
  return typeof id === 'string' ? id : typeof id === 'number' ? String(id) : null;
}

/**
 * A write's result as its response: 200, 400, 403, 404 or 409. A Google connection that
 * needs the user answers 403 { error: 'reconnect', reason }; a Google failure (already
 * logged) 500, as any server failure. A cross-source move: 429 busy while another move of
 * the series runs, 500 move_failed when it was taken back, 200 with leftIn when the
 * original is still there beside its copy.
 */
export function writeResponse(result: WriteResult): NextResponse {
  const { body, status } = writeAnswer(result);
  return json(body, status);
}

/** A write's result as its answer's body and status (writeResponse, and each item of "Add all"). */
export function writeAnswer(result: WriteResult): { body: WriteResponse; status: number } {
  switch (result.status) {
    case 'ok':
      return { body: { status: 'ok', ...(result.key ? { key: result.key } : {}), ...(result.leftIn !== undefined ? { leftIn: result.leftIn } : {}) }, status: 200 };
    case 'invalid': return { body: { error: 'invalid', field: result.field, ...(result.reason ? { reason: result.reason } : {}) }, status: 400 };
    case 'not_allowed': return { body: { error: 'not_allowed' }, status: 403 };
    case 'not_found': return { body: { error: 'not_found' }, status: 404 };
    case 'changed': return { body: { error: 'changed' }, status: 409 };
    case 'reconnect': return { body: { error: 'reconnect', reason: result.reason }, status: 403 };
    case 'busy': return { body: { error: 'busy' }, status: 429 };
    case 'move_failed': return { body: { error: 'move_failed' }, status: 500 };
    case 'failed': return { body: { error: 'internal_error' }, status: 500 };
  }
}
