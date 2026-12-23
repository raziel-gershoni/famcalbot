import { createHash } from 'node:crypto';
import { MessagingPlatform } from '../services/messaging/types';

/**
 * Who a line is about, before their account is read (or when they have none): their Telegram id, or only "whatsapp" (a
 * WhatsApp chat's id is the person's phone number or BSUID). Once the account is read, a line names its `user.id`.
 * scripts/smoke-no-personal-logs.ts fails on a Telegram or chat id logged without it, and on an account's own
 * (`user.telegramId`, an admin's) given to it.
 */
export function callerForLog(caller: number | string, platform: MessagingPlatform): number | string {
  return platform === MessagingPlatform.TELEGRAM ? caller : 'whatsapp';
}

/**
 * A key of ours as a console line or a Sentry field may show it: a pending card's id or a lock's name can hold a chat id
 * (`<chat>:<time>`, `ask:<chat>:<message>`) or a WhatsApp number (`wa:+972…:<time>`). `#` and the first 8 hex characters
 * of its SHA-256, the same for the same key, so its lines still match each other. The key itself is never changed.
 */
export function keyForLog(key: string): string {
  return `#${createHash('sha256').update(key).digest('hex').slice(0, 8)}`;
}

/**
 * An error's kind for a log line: its class name, and its status or code when it is an HTTP status (three digits) or a
 * library's code (a short word with a letter: P2002, ECONNRESET). Never its message, and never a longer number or an
 * address, either of which can be a person's data.
 */
export function errorKindForLog(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const { status, code } = error as { status?: unknown; code?: unknown };
  const tag = [status, code].find(
    v => (typeof v === 'number' && Number.isInteger(v) && v >= 100 && v <= 599) || (typeof v === 'string' && (/^[1-5]\d\d$/.test(v) || /^[A-Z][A-Z0-9_]{1,39}$/.test(v))),
  );
  return tag === undefined ? error.name : `${error.name} ${String(tag)}`;
}

/**
 * A calendar id as a console line or a Sentry field may show it. A person's Google calendar is named by their email
 * address (the primary calendar is the account's address, and a calendar someone shares is named by theirs), so such an
 * id is shown as `<address>`. FamCal's own ids and Google's other calendars (…@group.calendar.google.com, a holiday or
 * an imported one: random letters, no one's address) are shown as they are, so a log still tells them apart. An address
 * written for a URL (%40) is one too.
 * scripts/smoke-no-personal-logs.ts fails on a calendar id logged without it.
 */
export function calendarIdForLog(id: string | null | undefined): string {
  if (!id) return String(id);
  return /@|%40/i.test(id) && !/\.calendar\.google\.com$/i.test(id) ? '<address>' : id;
}

/**
 * A WhatsApp message id (a wamid, from a send's answer or a webhook's status or message) as a console line or a Sentry
 * field may show it. The id is `wamid.` and a base64 protobuf whose first field is the recipient's phone number, so it is
 * never logged as it is: `#` and the first 8 hex characters of its SHA-256, which still matches a send to its later
 * statuses. `#none` when there is no id. A send's answer is typed string | number (the Telegram adapter's is a number),
 * so both are taken. Never use it for a bare phone number: a short hash of one is easy to brute-force.
 * scripts/smoke-no-personal-logs.ts fails on such an id logged without it, and the console and Sentry scrubs
 * (src/lib/sentry-scrub.ts) remove any wamid that still gets through.
 */
export function waMessageForLog(id: string | number | null | undefined): string {
  return id ? keyForLog(String(id)) : '#none';
}
