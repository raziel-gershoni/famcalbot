// The calendar reader's pure Google rules (spec §2.5): which error is which, which
// events are kept, and how a Google event becomes a ReadItem. No I/O and no Google
// client at run time (the calendar_v3 import is a type), so google.ts and the smokes
// share one copy of the rules.

import type { calendar_v3 } from '@googleapis/calendar';
import { htmlToText } from '../../utils/html';
import { isInsufficientScopesError } from '../../utils/errors';
import { NO_TITLE } from './same-event';
import type { ReadItem } from './types';
import type { EventInvitation, InvitationAnswer } from '../../types';
import { isSyncCopy } from '../google-sync/markers';

/**
 * - scopes: the user unticked a permission on Google's consent screen;
 * - token: the refresh token is dead (revoked, expired, blocked by an admin);
 * - config: Google rejects our OAuth client, which breaks every user;
 * - gone: the calendar was deleted or unshared, or is on another account;
 * - transient: rate limits, timeouts, Google's own failures, the network;
 * - forbidden: any other 403, Google refusing this one write or read (a read-only
 *   calendar, an event the user doesn't organize, an organizer that can't change);
 * - unknown: anything else.
 */
export type GoogleErrorClass = 'scopes' | 'token' | 'config' | 'gone' | 'transient' | 'forbidden' | 'unknown';

/** The 403 reasons that say "too fast": a wait of seconds clears them, so a retry is worth it (Calendar API errors guide, usageLimits). */
export const BRIEF_RATE_LIMIT_REASONS: ReadonlySet<string> = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);
/** The 403 reasons for a quota that a wait of seconds does not clear (a daily or per-project quota): never retried in-process. */
export const LONG_QUOTA_REASONS: ReadonlySet<string> = new Set(['quotaExceeded', 'dailyLimitExceeded']);
const RATE_LIMIT_REASONS: ReadonlySet<string> = new Set([...BRIEF_RATE_LIMIT_REASONS, ...LONG_QUOTA_REASONS]);

/** What the Google client's errors carry (gaxios GaxiosError, after google-auth-library's processError). */
interface GoogleErrorShape {
  name?: unknown;
  code?: unknown;
  status?: unknown;
  type?: unknown;
  errors?: unknown;
  response?: { status?: unknown; data?: unknown; headers?: unknown } | null;
  error?: { name?: unknown; type?: unknown } | null;
}

/** The token endpoint's OAuth error ('invalid_grant', ...), when the body carries one. */
function oauthError(data: unknown): string | undefined {
  const error = data && typeof data === 'object' ? (data as { error?: unknown }).error : undefined;
  return typeof error === 'string' ? error : undefined;
}

/** The HTTP status: the error's, else the response's, else a numeric code (an API error body's). */
function httpStatus(err: GoogleErrorShape): number | undefined {
  for (const s of [err.status, err.response?.status, err.code]) if (typeof s === 'number') return s;
  return undefined;
}

/**
 * The token endpoint's own words: 'invalid_grant: Token has been expired or revoked.' gaxios
 * makes the message the error string alone, and every reason for a dead token is invalid_grant.
 */
function oauthFacts(data: unknown): string | undefined {
  const error = oauthError(data);
  if (!error) return undefined;
  const description = (data as { error_description?: unknown }).error_description;
  return typeof description === 'string' && description !== '' ? `${error}: ${description}` : error;
}

/** Path segments that name an id: what follows each is masked (a calendar id can be an address). */
const ID_AFTER = new Set(['calendars', 'calendarList', 'events', 'acl']);

/**
 * Which request failed, as 'PATCH www.googleapis.com/calendar/v3/users/me/calendarList/:id':
 * the method, host and path, with no query (times, search text) and no ids but 'primary'.
 */
function requestFacts(err: { config?: unknown }): string | undefined {
  const config = err.config && typeof err.config === 'object' ? (err.config as { url?: unknown; method?: unknown }) : undefined;
  const parts = config?.url === undefined ? null : String(config.url).match(/^https?:\/\/([^/?#]+)([^?#]*)/);
  if (!config || !parts) return undefined;
  const segments = parts[2].split('/');
  const path = segments.map((s, i) => (i > 0 && ID_AFTER.has(segments[i - 1]) && s !== 'primary' ? ':id' : s)).join('/');
  const method = typeof config.method === 'string' ? config.method.toUpperCase() : 'GET';
  return `${method} ${parts[1]}${path}`;
}

/**
 * What a Google error says, for a log line: its HTTP status, the API's reasons, Google's own
 * message, the token endpoint's error with its description, and which request failed. Never
 * the request's body (a write's holds the title), query or ids.
 */
export function googleErrorFacts(e: unknown): { status?: number; reasons: string[]; message: string; oauth?: string; request?: string } {
  if (!e || typeof e !== 'object') return { reasons: [], message: String(e) };
  const err = e as GoogleErrorShape & { message?: unknown; config?: unknown };
  const oauth = oauthFacts(err.response?.data);
  const request = requestFacts(err);
  return {
    status: httpStatus(err),
    reasons: errorReasons(err),
    message: typeof err.message === 'string' ? err.message : '',
    ...(oauth ? { oauth } : {}),
    ...(request ? { request } : {}),
  };
}

/** Google's reasons for a token that lacks a scope (the 403 the grant-write flow fixes). */
const SCOPE_REASONS = new Set(['insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT']);

/** The Calendar API's error reasons ('rateLimitExceeded', ...). */
function errorReasons(err: GoogleErrorShape): string[] {
  const data = err.response?.data;
  const body = data && typeof data === 'object' ? (data as { error?: { errors?: unknown } }).error : undefined;
  const list = Array.isArray(err.errors) ? err.errors : body && typeof body === 'object' && Array.isArray(body.errors) ? body.errors : [];
  return list.map((x: unknown) => (x && typeof x === 'object' ? (x as { reason?: unknown }).reason : undefined)).filter((r): r is string => typeof r === 'string');
}

/**
 * Sorts a Google error into the class that decides the source's status (spec §2.5).
 * The OAuth strings come before the status: Google's token endpoint sends invalid_client,
 * and often unauthorized_client, with HTTP 401. The writes (calendar.ts, 3b spec §3.2)
 * map every class to a result; the reader treats 'forbidden' as 'unknown'. The status is
 * err.status ?? err.response?.status ?? err.code.
 */
export function classifyGoogleError(e: unknown): GoogleErrorClass {
  if (isInsufficientScopesError(e)) return 'scopes';
  if (!e || typeof e !== 'object') return 'unknown';
  const err = e as GoogleErrorShape;
  if (httpStatus(err) === 403 && errorReasons(err).some((r) => SCOPE_REASONS.has(r))) return 'scopes';
  const oauth = oauthError(err.response?.data);
  if (oauth === 'invalid_grant' || oauth === 'admin_policy_enforced') return 'token';
  if (oauth === 'invalid_client' || oauth === 'unauthorized_client') return 'config';
  const status = httpStatus(err);
  if (status === 401) return 'token';
  if (status === 404 || status === 410) return 'gone';
  if (status === 403 && errorReasons(err).some((r) => RATE_LIMIT_REASONS.has(r))) return 'transient';
  if (status === 408 || status === 429 || (status !== undefined && status >= 500)) return 'transient';
  // gaxios keeps the fetch error it wraps on `error`: node-fetch's request-timeout and AbortError.
  const cause = err.error && typeof err.error === 'object' ? err.error : undefined;
  if (!err.response && (typeof err.code === 'string' || err.type === 'request-timeout' || cause?.type === 'request-timeout')) return 'transient';
  if (err.name === 'AbortError' || cause?.name === 'AbortError') return 'transient';
  if (status === 403) return 'forbidden';
  return 'unknown';
}

/**
 * Whether a Google error is a rate limit or quota answer (Calendar API errors guide, the
 * usageLimits domain): 429, or 403 with rateLimitExceeded, userRateLimitExceeded,
 * quotaExceeded or dailyLimitExceeded. classifyGoogleError counts these as 'transient'; the
 * copy-to-Google worker pauses on them instead of counting an attempt (google-sync spec §4).
 */
export function isGoogleRateLimit(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const err = e as GoogleErrorShape;
  const status = httpStatus(err);
  return status === 429 || (status === 403 && errorReasons(err).some((r) => RATE_LIMIT_REASONS.has(r)));
}

/**
 * Which kind of rate limit a Google error is, or null when it is none: 'quota' when Google
 * names a quota that a wait of seconds does not clear (quotaExceeded, dailyLimitExceeded, on
 * a 403 or a 429), else 'brief' (a 429, or rateLimitExceeded / userRateLimitExceeded on a 403).
 */
export function googleRateLimitKind(e: unknown): 'brief' | 'quota' | null {
  if (!isGoogleRateLimit(e)) return null;
  return errorReasons(e as GoogleErrorShape).some((r) => LONG_QUOTA_REASONS.has(r)) ? 'quota' : 'brief';
}

/** The first value of a header from a plain object (any key case, as gaxios keeps them) or a Headers-like with get(). */
function headerValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  const get = (headers as { get?: unknown }).get;
  const raw: unknown =
    typeof get === 'function'
      ? (get as (n: string) => unknown).call(headers, name)
      : Object.entries(headers as Record<string, unknown>).find(([k]) => k.toLowerCase() === name)?.[1];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return typeof first === 'string' ? first.trim() : typeof first === 'number' ? String(first) : undefined;
}

/** An HTTP-date in the two forms with an explicit GMT (IMF-fixdate, RFC 850): the server's own zone never enters. asctime has no zone and is ignored. */
const HTTP_DATE = /^[A-Za-z]{3,9}, .+ GMT$/i;

/**
 * How long Google asked the caller to wait, in ms, from the Retry-After header of the error's
 * response: delta-seconds ('3'), or an HTTP-date ('Wed, 21 Oct 2026 07:28:00 GMT', counted from
 * `now`, never below 0). The header may be a plain lowercase-key object (gaxios) or a Headers
 * (fetch). Undefined when there is none or it is not one of those two (garbage is ignored).
 */
export function retryAfterMs(e: unknown, now: number = Date.now()): number | undefined {
  if (!e || typeof e !== 'object') return undefined;
  const raw = headerValue((e as GoogleErrorShape).response?.headers, 'retry-after');
  if (raw === undefined) return undefined;
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  if (!HTTP_DATE.test(raw)) return undefined;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/** The calendar roles that may change events (a calendarList entry's accessRole). */
export const WRITABLE_ROLES: ReadonlySet<string> = new Set(['owner', 'writer']);

/**
 * Whether the home may change a Google event (3b spec §2.4), read on the instance (which
 * carries its master's organizer and guests): a default event (no type, or 'default'), not
 * locked, no other guest (a room counts; guests Google left out count as unknown), and the
 * calendar it sits on organizes it, or it has no guests at all. The calendar's role is
 * checked apart.
 */
export function editableInHome(e: calendar_v3.Schema$Event): boolean {
  if (e.eventType && e.eventType !== 'default') return false;
  if (e.locked) return false;
  if (e.attendeesOmitted) return false;
  const attendees = e.attendees ?? [];
  if (attendees.some((a) => !a.self)) return false;
  return Boolean(e.organizer?.self) || attendees.length === 0;
}

/** Not events: Google's work-status blocks (Ruling R1). Every other type is kept, birthdays included. */
const DROPPED_EVENT_TYPES = new Set(['workingLocation', 'outOfOffice', 'focusTime']);

/**
 * Whether a listed Google event is shown. Drops cancelled ones, ones with no start, the
 * work-status types, invites the calendar's owner declined (Ruling R2: `self` is the
 * calendar this copy sits on, so on a spouse's calendar it is the spouse's decline), and
 * FamCal's own copies to Google (google-sync spec §2: their FamCal series is shown already).
 */
export function keepGoogleEvent(raw: calendar_v3.Schema$Event): boolean {
  if (raw.status === 'cancelled') return false;
  if (isSyncCopy(raw)) return false;
  if (!raw.start?.dateTime && !raw.start?.date) return false;
  if (raw.eventType && DROPPED_EVENT_TYPES.has(raw.eventType)) return false;
  if (raw.attendees?.some((a) => a.self && a.responseStatus === 'declined')) return false;
  return true;
}

/**
 * Whether the calendar this copy sits on was invited to someone else's event (the invitations
 * spec, 2026-11-29): Google names an organizer that is not this calendar (no organizer at all
 * says nothing, so it is no invitation), this calendar is a guest (`self`, on the instance, as
 * maxAttendees 1 keeps the guest that is this calendar), and the organizer is
 * none of `readIds` (the person's chosen Google calendars, lower case: an event the partner's
 * calendar organized is the couple's own). `from` is the organizer's Google name, trimmed, or
 * null when Google gives none or it holds an @ (an address is never kept); `answer` is this
 * calendar's, anything unknown read as not answered (a declined one is dropped before this).
 */
export function invitationOf(raw: calendar_v3.Schema$Event, readIds: ReadonlySet<string>): EventInvitation | undefined {
  if (!raw.organizer || raw.organizer.self) return undefined;
  const guest = raw.attendees?.find((a) => a.self);
  if (!guest) return undefined;
  const organizer = raw.organizer?.email?.toLowerCase();
  if (organizer && readIds.has(organizer)) return undefined;
  const name = raw.organizer?.displayName?.trim();
  const answer: InvitationAnswer = guest.responseStatus === 'accepted' || guest.responseStatus === 'tentative' ? guest.responseStatus : 'needsAction';
  return { from: name && !name.includes('@') ? name : null, answer };
}

/**
 * A Google event as the reader's item, without its calendar (google.ts joins that from
 * the assignment at read time). `event` is today's day mapper (calendar.ts fetchEvents)
 * plus the provider tag, without `reminders`, and with the description as plain text,
 * plus `invitation` when invitationOf finds one on `readIds` (the read's calendars, lower case).
 * `google.iCalUID` and `google.organizedHere` let the calendar screen show one event on several
 * calendars once (same-event.ts).
 */
export function mapGoogleEvent(
  raw: calendar_v3.Schema$Event,
  calendarId: string,
  calendarName: string,
  readIds: ReadonlySet<string> = new Set(),
): Omit<ReadItem, 'calendar'> {
  const invitation = invitationOf(raw, readIds);
  return {
    source: 'google',
    key: `google|${calendarId}|${raw.id ?? ''}`,
    event: {
      summary: raw.summary || NO_TITLE,
      start: raw.start?.dateTime || raw.start?.date || '',
      end: raw.end?.dateTime || raw.end?.date || '',
      description: htmlToText(raw.description) || undefined,
      location: raw.location || undefined,
      calendarName,
      calendarId,
      eventType: raw.eventType || undefined,
      recurringEventId: raw.recurringEventId || undefined,
      eventId: raw.id || undefined,
      provider: 'google',
      ...(invitation ? { invitation } : {}),
    },
    title: raw.summary ?? null,
    kind: 'event',
    seriesId: raw.recurringEventId ?? null,
    originalStart: raw.originalStartTime?.dateTime ?? raw.originalStartTime?.date ?? null,
    recurring: Boolean(raw.recurringEventId),
    rrule: null,
    hebrewRule: null,
    hebrewAnchor: null,
    google: {
      birthday: raw.eventType === 'birthday',
      htmlLink: raw.htmlLink ?? null,
      editable: editableInHome(raw),
      iCalUID: raw.iCalUID || null,
      ...(raw.organizer?.self ? { organizedHere: true } : {}),
    },
  };
}
