/**
 * A calendar id as a console line or a Sentry field may show it. A person's Google calendar is named by their email
 * address (the primary calendar is the account's address, and a calendar someone shares is named by theirs), so such an
 * id is shown as `<address>`. FamCal's own ids and Google's other calendars (…@group.calendar.google.com, a holiday or
 * an imported one: random letters, no one's address) are shown as they are, so a log still tells them apart.
 * scripts/smoke-no-personal-logs.ts fails on a calendar id logged without it.
 */
export function calendarIdForLog(id: string | null | undefined): string {
  if (!id) return String(id);
  return id.includes('@') && !/\.calendar\.google\.com$/i.test(id) ? '<address>' : id;
}
