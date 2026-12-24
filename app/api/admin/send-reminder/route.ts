/**
 * Admin Send Reminder API
 * POST: Send a registration reminder to a specific user, on Telegram. A WhatsApp-only account is refused (409): a person
 * who blocks or reports the business number lowers its quality rating and there is no spare number, so setup reminders
 * never go out on WhatsApp (docs/superpowers/specs/2026-12-22-whatsapp-quiet-design.md). The panel shows that reason in
 * place of the button (profile Setup section). So is a suspended person (409): they are sent nothing
 * (docs/superpowers/specs/2026-12-24-block-suspends-design.md §2.4).
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/src/utils/prisma';
import { verifyAdminAccess } from '@/src/lib/admin-auth';
import { captureError } from '@/src/lib/error-capture';
import { getMessagingService } from '@/src/services/telegram';
import { getBotMessages } from '@/src/lib/bot-messages';
import { MessageFormat } from '@/src/services/messaging';
import { buildUrl } from '@/src/config/urls';
import type { SetupTrack } from '@/src/services/setup-tracks';

export const dynamic = 'force-dynamic';

type ReminderType = SetupTrack;

/**
 * Get the reminder message content based on type
 */
function getReminderContent(
  messages: Awaited<ReturnType<typeof getBotMessages>>,
  reminderType: ReminderType,
  locale: string,
  telegramId: number
): { title: string; body: string; button: string; url: string } {
  const setupReminders = messages.setupReminders;

  switch (reminderType) {
    case 'reconnect':
      // The summary's token copy and refresh button: /refresh-token picks the language itself
      return {
        title: messages.tokenExpired.title,
        body: messages.tokenExpired.message,
        button: messages.buttons.refreshGoogle,
        url: buildUrl(`/refresh-token?user_id=${telegramId}`),
      };
    case 'calendars':
      return {
        title: setupReminders.calendars.title,
        body: setupReminders.calendars.body,
        button: setupReminders.calendars.button,
        url: buildUrl(`/${locale}/select-calendars?user_id=${telegramId}`),
      };
    case 'location':
      return {
        title: setupReminders.location.title,
        body: setupReminders.location.body,
        button: setupReminders.location.button,
        url: buildUrl(`/${locale}/settings?user_id=${telegramId}`),
      };
  }
}

// POST: Send a reminder to a specific user
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { initData, user_id, reminder_type } = body;

    // Verify admin access
    const auth = await verifyAdminAccess(initData);
    if (!auth.authorized) {
      return NextResponse.json(
        { error: auth.error },
        { status: auth.error === 'Admin access required' ? 403 : 401 }
      );
    }

    // Validate user_id
    if (!user_id || typeof user_id !== 'number') {
      return NextResponse.json(
        { error: 'user_id is required and must be a number' },
        { status: 400 }
      );
    }

    // Validate reminder_type
    // Connecting Google is optional, so there is no OAuth nudge ("Google as a connection")
    const validTypes: ReminderType[] = ['calendars', 'reconnect', 'location'];
    if (!reminder_type || !validTypes.includes(reminder_type)) {
      return NextResponse.json(
        { error: 'reminder_type must be one of: calendars, reconnect, location' },
        { status: 400 }
      );
    }

    // Get target user
    const user = await prisma.user.findUnique({
      where: { id: user_id },
      select: {
        id: true,
        telegramId: true,
        whatsappPhone: true,
        whatsappBsuid: true,
        language: true,
        name: true,
        suspendedAt: true,
      },
    });

    if (!user) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 404 }
      );
    }

    const waChatId = user.whatsappPhone || user.whatsappBsuid;

    if (!user.telegramId && !waChatId) {
      return NextResponse.json(
        { error: 'User has no messaging platform' },
        { status: 400 }
      );
    }

    // WhatsApp and no Telegram: nothing is sent, and the reason says so
    if (!user.telegramId) {
      console.log(`[send-reminder] Admin ${auth.adminId} asked for a ${reminder_type} reminder for user ${user_id}: refused, WhatsApp-only account`);
      return NextResponse.json(
        { error: 'WhatsApp-only account: setup reminders go out on Telegram only, so nothing was sent' },
        { status: 409 }
      );
    }

    if (user.suspendedAt) {
      console.log(`[send-reminder] Admin ${auth.adminId} asked for a ${reminder_type} reminder for user ${user_id}: refused, suspended`);
      return NextResponse.json(
        { error: 'The person is suspended, so nothing was sent' },
        { status: 409 }
      );
    }

    const locale = user.language || 'en';
    const messages = await getBotMessages(locale);
    const reminderContent = getReminderContent(messages, reminder_type, locale, Number(user.telegramId));
    const messageText = `${reminderContent.title}\n\n${reminderContent.body}`;

    const messagingService = getMessagingService();
    await messagingService.sendMessage(
      Number(user.telegramId),
      messageText,
      {
        format: MessageFormat.HTML,
        replyMarkup: {
          inline_keyboard: [
            [{ text: reminderContent.button, web_app: { url: reminderContent.url } }]
          ]
        }
      }
    );

    console.log(`[send-reminder] Admin ${auth.adminId} sent ${reminder_type} reminder to user ${user_id} via TG`);

    return NextResponse.json({
      success: true,
      message: `Reminder sent to ${user.name}`,
    });
  } catch (error) {
    captureError(error, 'send-reminder-post', { api_route: '/api/admin/send-reminder' });
    console.error('[send-reminder] Error:', error);
    return NextResponse.json(
      { error: 'Failed to send reminder' },
      { status: 500 }
    );
  }
}
