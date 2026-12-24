/**
 * Error Notification Utility
 * Sends critical errors to admin users via Telegram AND Sentry
 */

import * as Sentry from '@sentry/nextjs';
import { getBot } from '../services/telegram';
import { prisma } from './prisma';
import { escapeHtml } from './html';

/**
 * Get all admin user Telegram IDs, a suspended admin's left out: they are sent nothing
 */
export async function getAdminUserIds(): Promise<number[]> {
  try {
    const admins = await prisma.user.findMany({
      where: { isAdmin: true, suspendedAt: null },
      select: { telegramId: true }
    });
    return admins.map(a => Number(a.telegramId));
  } catch (error) {
    console.error('Failed to fetch admin users:', error);
    return [];
  }
}

/**
 * Notify admin of a critical error via Telegram and Sentry
 * @param context - Where the error occurred (e.g., "Webhook Handler", "Daily Summary Cron")
 * @param error - The error object or message
 * @param additionalInfo - Optional additional context
 */
export async function notifyAdminError(
  context: string,
  error: unknown,
  additionalInfo?: string
): Promise<void> {
  // Always capture to Sentry first
  Sentry.withScope(scope => {
    scope.setTag('context', context);
    scope.setLevel('error');
    scope.setTag('notified_admin', 'true');
    if (additionalInfo) scope.setExtra('additionalInfo', additionalInfo);
    Sentry.captureException(error);
  });

  // Then notify via Telegram
  try {
    const bot = getBot();
    const errorMessage = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? error.stack : undefined;

    let message = `🚨 <b>Error in ${context}</b>\n\n`;
    message += `<b>Error:</b> ${errorMessage}\n`;

    if (additionalInfo) {
      message += `\n<b>Context:</b> ${additionalInfo}\n`;
    }

    if (stack) {
      // Only include first 3 lines of stack trace to avoid message length issues
      const stackLines = stack.split('\n').slice(0, 3).join('\n');
      message += `\n<code>${stackLines}</code>`;
    }

    message += `\n\n<i>Time: ${new Date().toISOString()}</i>`;

    const adminIds = await getAdminUserIds();
    await Promise.all(adminIds.map(id => bot.sendMessage({ chat_id: id, text: message, parse_mode: 'HTML' })));
  } catch (notificationError) {
    // If Telegram notification fails, capture that too
    console.error('Failed to send error notification to admin:', notificationError);
    console.error('Original error:', error);
    Sentry.captureException(notificationError, {
      tags: { context: 'admin_notification_failed' }
    });
  }
}

/**
 * Notify admin of a warning (non-critical). Sentry gets the context, the message and the user id; a person's name
 * (the subject's, and `chatOnly`'s lines) goes only to the admins' own Telegram chat, never to Sentry or a log line.
 * `message` therefore names no one: who it is about goes in `subject` or `chatOnly`.
 */
export async function notifyAdminWarning(
  context: string,
  message: string,
  // Who the warning is about. Without this a warning names a failure but not its
  // subject, which makes it undiagnosable - you get an error string and no way to
  // tell which user it concerns, or whether it is one user or twenty.
  subject?: { userId?: number; name?: string | null },
  /** Lines for the admins' chat only, HTML-escaped by the caller (e.g. the names of the users a pass reached) */
  chatOnly?: string
): Promise<void> {
  const subjectLine = subject?.userId
    ? `User ${subject.userId}${subject.name ? ` (${escapeHtml(subject.name)})` : ''}`
    : null;

  // Capture warning to Sentry
  Sentry.withScope(scope => {
    scope.setTag('context', context);
    scope.setLevel('warning');
    scope.setTag('notified_admin', 'true');
    if (subject?.userId) {
      scope.setUser({ id: String(subject.userId) });
      scope.setTag('user_id', String(subject.userId));
    }
    Sentry.captureMessage(message);
  });

  await warnAdminsInChat(context, message, subjectLine, chatOnly);
}

/**
 * Tell the admins of a routine event, in their Telegram chat only: nothing goes to Sentry, which is for what went wrong.
 * The caller logs its own line. The text is a warning's.
 */
export async function notifyAdminNotice(context: string, message: string, chatOnly?: string): Promise<void> {
  await warnAdminsInChat(context, message, null, chatOnly);
}

/** The one text a warning and a notice have in the admins' chat. Never throws: a failed send is logged and captured. */
async function warnAdminsInChat(context: string, message: string, subjectLine: string | null, chatOnly?: string): Promise<void> {
  try {
    const bot = getBot();
    const text = chatOnly ? `${message}\n\n${chatOnly}` : message;
    const body = subjectLine ? `${subjectLine}\n\n${text}` : text;
    const warningMessage = `⚠️ <b>Warning: ${context}</b>\n\n${body}\n\n<i>Time: ${new Date().toISOString()}</i>`;

    const adminIds = await getAdminUserIds();
    await Promise.all(adminIds.map(id => bot.sendMessage({ chat_id: id, text: warningMessage, parse_mode: 'HTML' })));
  } catch (error) {
    console.error('Failed to send warning notification:', error);
    Sentry.captureException(error, {
      tags: { context: 'admin_warning_notification_failed' }
    });
  }
}

/**
 * Notify admin of new user feedback via Telegram
 * @param sender - Who sent it: their FamCal id and name, and their Telegram id when they have one (an account made on
 *   famcal.bot or on WhatsApp has none, so the FamCal id is the one every sender has)
 * @param feedbackText - The feedback text
 * @param source - Where the feedback was submitted from ('telegram', 'whatsapp', 'dashboard', or 'paysupport' for a payment question)
 * @param facts - Lines of facts under the sender (a payment question carries the subscription's, so a refund can be made by hand)
 */
export async function notifyAdminFeedback(
  sender: { id: number; name: string; telegramId: bigint | number | null },
  feedbackText: string,
  source: 'telegram' | 'dashboard' | 'whatsapp' | 'paysupport',
  facts?: Record<string, string>
): Promise<void> {
  try {
    const bot = getBot();
    const adminIds = await getAdminUserIds();

    // The sender's words are text, not markup: a "<" in them must not make Telegram refuse the whole note
    const factLines = Object.entries(facts ?? {}).map(([label, value]) => `${label}: ${escapeHtml(value)}\n`).join('');
    const note = `${source === 'paysupport' ? '💳 <b>Payment question</b>' : '📨 <b>New Feedback</b>'}
From: ${escapeHtml(sender.name)}
FamCal id: ${sender.id}
${sender.telegramId != null ? `Telegram id: ${sender.telegramId}\n` : ''}Source: ${source}
${factLines}───────────
${escapeHtml(feedbackText)}`;

    await Promise.all(adminIds.map(id =>
      bot.sendMessage({ chat_id: id, text: note, parse_mode: 'HTML' })
    ));
  } catch (error) {
    console.error('Failed to send feedback notification to admin:', error);
    Sentry.captureException(error, {
      tags: { context: 'admin_feedback_notification_failed' }
    });
  }
}
