/**
 * An error's kind for a log line: its class name, and its status or code when it has a short one (a Prisma, Node or HTTP
 * code). Never its message, which can hold a person's data.
 */
export function errorKindForLog(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const { status, code } = error as { status?: unknown; code?: unknown };
  const tag = [status, code].find(v => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^[A-Za-z0-9_.-]{1,40}$/.test(v)));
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
