/**
 * Subscription Reminders Service
 * Sends renewal reminders and handles subscription expiration at month end
 */

import { redis } from '../utils/redis';
import { prisma } from '../utils/prisma';
import { getBot } from './telegram';
import { getTelegramService } from './messaging/factory';
import { MessageFormat } from './messaging/types';
import { PLAN_CONFIGS, PlanId } from '../config/plans';
import { trackActivity } from './analytics-service';
import { buildUrl } from '../config/urls';
import { captureError } from '../lib/error-capture';
import { markUnreachableAfterSendFailure } from '../lib/user-reachability';
import { getEarlyAdoptionMode } from './reminder-cache';
import { invalidateFeatureAccessCache } from './subscription-service';
import { REDIS_KEYS, SUBSCRIPTION_REMINDER_TYPES, subscriptionReminderDay } from '../config/redis-keys';
import { isPaused } from './zmanim/pause';
import { whatsAppCountryBlocked } from './messaging/whatsapp-country-block';
import { noteWhatsAppSent } from './messaging/whatsapp-undelivered';
import { createTranslator } from 'next-intl';


/**
 * How long a reminder is remembered as sent: the Privacy Policy's longest cache copy (30 days). A key names one month by
 * its end, and is read only around that end (the 3-day reminder looks 4 days ahead, the last-day one 1, the expiry notice
 * runs once the month ended and the row is EXPIRED after it), so 30 days outlives every window it guards.
 */
export const SUBSCRIPTION_REMINDER_TTL_SECONDS = 30 * 24 * 60 * 60;

type ReminderType = (typeof SUBSCRIPTION_REMINDER_TYPES)[number];

/**
 * Generate Redis key for subscription reminder tracking
 * Uses the subscription period end date for dedup (each billing period gets its own set of reminders)
 */
function getReminderKey(telegramId: bigint | string, periodEnd: Date, type: ReminderType): string {
  return REDIS_KEYS.subscriptionReminder(telegramId, subscriptionReminderDay(periodEnd), type);
}

/**
 * Check if a reminder has already been sent for this billing period
 */
async function hasReminderBeenSent(userId: number, telegramId: bigint | string, periodEnd: Date, type: ReminderType): Promise<boolean> {
  const key = getReminderKey(telegramId, periodEnd, type);
  try {
    const exists = await redis.exists(key);
    return exists === 1;
  } catch (error) {
    console.error('[Subscription Reminders] Error checking reminder status:', error);
    captureError(error, 'subscription-reminder-check-status', { user_id: userId }, 'warning');
    return false; // On error, allow sending (better to duplicate than miss)
  }
}

/**
 * Mark a reminder as sent for this billing period
 */
async function markReminderSent(userId: number, telegramId: bigint | string, periodEnd: Date, type: ReminderType): Promise<void> {
  const key = getReminderKey(telegramId, periodEnd, type);
  try {
    await redis.set(key, '1', { ex: SUBSCRIPTION_REMINDER_TTL_SECONDS });
  } catch (error) {
    console.error('[Subscription Reminders] Error marking reminder as sent:', error);
    captureError(error, 'subscription-reminder-mark-sent', { user_id: userId }, 'warning');
  }
}

/**
 * Load localized messages for subscription reminders
 */
async function getSubscriptionMessages(locale: string) {
  const messages = await import(`../../messages/${locale === 'he' || locale === 'ru' ? locale : 'en'}.json`);
  return messages.default.subscription;
}

/** The plan's name in the person's language (payment-handler names it the same way), the English name when the language has none. */
function localizedPlanName(t: Awaited<ReturnType<typeof getSubscriptionMessages>>, plan: string, englishName: string): string {
  return t.plans?.[plan.toLowerCase()]?.name || englishName;
}

/**
 * Send expiring subscription reminders
 * @param daysLeft - Days until subscription expires (3 = 3-day warning, 0 = last day)
 */
async function sendExpiringReminders(daysLeft: number): Promise<void> {
  const reminderType: ReminderType = daysLeft === 0 ? 'lastday' : '3day';
  console.log(`[Subscription Reminders] Sending ${reminderType} reminders...`);

  const now = new Date();
  // daysLeft + 1 days of real time ahead (setDate would count the server's calendar days)
  const windowEnd = new Date(now.getTime() + (daysLeft + 1) * 24 * 60 * 60 * 1000);

  // Find subscriptions expiring within the window
  const subscriptions = await prisma.subscription.findMany({
    where: {
      status: { in: ['ACTIVE', 'CANCELED'] },
      plan: { not: 'FREE' },
      currentPeriodEnd: {
        gt: now,
        lte: windowEnd,
      },
    },
    include: {
      user: {
        select: {
          telegramId: true,
          whatsappPhone: true,
          whatsappBsuid: true,
          messagingPlatform: true,
          language: true,
          name: true,
          // A suspended person is sent nothing (block-suspends spec §2.4)
          suspendedAt: true,
          // The Shabbat and Yom Tov pause (isPaused): the switch, the place and community its windows are counted at,
          // and with no place the Google token (the zone)
          location: true,
          pauseOnShabbat: true,
          zmanimCommunity: true,
          latitude: true,
          longitude: true,
          elevationM: true,
          googleRefreshToken: true,
        },
      },
    },
  });

  console.log(`[Subscription Reminders] Found ${subscriptions.length} subscriptions expiring within ${daysLeft + 1} days`);

  // Get usage stats for all users at once
  const userIds = subscriptions.map(s => s.userId);
  const usageCounters = await prisma.usageCounter.findMany({
    where: { userId: { in: userIds } },
  });

  const usageMap = new Map(usageCounters.map(u => [u.userId, u]));

  const bot = getBot();
  const service = getTelegramService(bot);

  for (const sub of subscriptions) {
    const telegramId = sub.user.telegramId;
    const whatsappPhone = sub.user.whatsappPhone;

    // Skip users without any messaging channel
    if (!telegramId && !whatsappPhone) {
      console.log(`[Subscription Reminders] Skipping user ${sub.userId} - no messaging channel`);
      continue;
    }

    // A suspended person is sent no notice about a plan (block-suspends spec §2.4): not sent and not marked sent, so a
    // 3-day reminder is still due on the first run after the suspension is lifted (the last-day one has one run only)
    if (sub.user.suspendedAt) {
      console.log(`[${reminderType} subscription reminder] skipped user ${sub.userId}: suspended`);
      continue;
    }

    // Skip if already sent for this billing period (use userId for dedup)
    if (await hasReminderBeenSent(sub.userId, telegramId || String(sub.userId), sub.currentPeriodEnd!, reminderType)) {
      continue;
    }

    // Shabbat and Yom Tov (the pause): not sent and not marked sent. The 3-day reminder is sent by the next daily run after
    // the window (its search reaches four days ahead, so the period is still open). The last-day reminder has one run only,
    // the one in the 24 hours before the period ends: paused, it is dropped, and a "tomorrow you switch to the Free plan"
    // sent after the period has ended would be false, so it is not sent late. The person hears of it from the expiry notice
    // below, when that run is outside the window.
    if (await isPaused({ ...sub.user, id: sub.userId }, new Date(), `${reminderType} subscription reminder`)) continue;

    // Prefer phone (Meta-reliable) over BSUID until June 2026 transition; see getWhatsAppChatId.
    const waChatId = whatsappPhone || sub.user.whatsappBsuid;
    const wantsWhatsApp = Boolean(waChatId) && (!telegramId || sub.user.messagingPlatform === 'whatsapp' || sub.user.messagingPlatform === 'all');
    // A country Meta refuses: Telegram's copy alone; with none, not sent and not marked sent, so the next daily run asks again
    const onWhatsApp = wantsWhatsApp && !(await whatsAppCountryBlocked(sub.userId, `${reminderType} subscription reminder`));
    if (!telegramId && !onWhatsApp) continue;

    const locale = sub.user.language || 'en';
    const t = await getSubscriptionMessages(locale);
    const planConfig = PLAN_CONFIGS[sub.plan as PlanId];
    const usage = usageMap.get(sub.userId);
    const subscriptionUrl = buildUrl(`/${locale}/subscription?user_id=${sub.user.telegramId ?? sub.userId}`);

    // Compute per-user days left
    const userDaysLeft = Math.max(0, Math.ceil(
      (sub.currentPeriodEnd!.getTime() - now.getTime()) / 86400000
    ));

    let message: string;

    if (daysLeft > 0) {
      // 3-day reminder with usage stats. The day count and the usage counts take their language's plural forms (ICU,
      // through next-intl's translator, as zman-view does), so there is no "1 days" or "через 1 дня".
      const soon = createTranslator({ locale: locale === 'he' || locale === 'ru' ? locale : 'en', messages: { reminders: t.reminders }, namespace: 'reminders.expiringSoon' });
      const usageStats = [
        soon('textUsage', { count: usage?.textSummariesUsed ?? 0 }),
        soon('voiceUsage', { count: usage?.voiceSummariesUsed ?? 0 }),
        soon('eventUsage', { count: usage?.voiceEventsCreated ?? 0 }),
      ].map(s => `  \u2022 ${s}`).join('\n');

      message = [
        soon('title', { plan: localizedPlanName(t, sub.plan, planConfig.name), days: userDaysLeft }),
        '',
        t.reminders?.expiringSoon?.usage || 'Your family has used:',
        usageStats,
        '',
        (t.reminders?.expiringSoon?.cta || 'Keep the magic going for just \u2B50{price}/month')
          .replace('{price}', String(planConfig.priceStars)),
      ].join('\n');
    } else {
      // Last day reminder
      const freeLimits = PLAN_CONFIGS.FREE.limits;
      message = [
        t.reminders?.lastDay?.title || '\u23F0 Last day to renew your ZeHayom subscription!',
        '',
        t.reminders?.lastDay?.warning || "Tomorrow you'll switch to the Free plan:",
        `  \u2022 ${(t.reminders?.lastDay?.limitedText || '{limit} text summaries (was unlimited)').replace('{limit}', String(freeLimits.textSummaries))}`,
        `  \u2022 ${(t.reminders?.lastDay?.limitedVoice || '{limit} voice messages (was unlimited)').replace('{limit}', String(freeLimits.voiceSummaries))}`,
        `  \u2022 ${t.reminders?.lastDay?.noVoiceEvents || 'No voice event creation'}`,
        '',
        t.reminders?.lastDay?.cta || 'Stay organized - renew now:',
      ].join('\n');
    }

    const buttonText = daysLeft > 0
      ? (t.reminders?.expiringSoon?.button || '\uD83D\uDCAB Renew Subscription')
      : (t.reminders?.lastDay?.button || '\uD83D\uDCAB Renew for \u2B50{price}').replace('{price}', String(planConfig.priceStars));

    // Each channel on its own: the reminder is marked and recorded once either took it, so one that keeps refusing
    // doesn't send the other's copy again on every daily run.
    let delivered = false;
    // Send to Telegram if available
    if (telegramId) {
      try {
        await service.sendMessage(String(telegramId), message, {
          format: MessageFormat.HTML,
          replyMarkup: {
            inline_keyboard: [[
              { text: buttonText, web_app: { url: subscriptionUrl } },
            ]],
          },
        });
        delivered = true;
      } catch (error) {
        captureError(error, 'subscription-reminder-send', {
          user_id: sub.userId,
          type: reminderType,
        });
      }
    }

    // Send to WhatsApp if available — template notification only (no free-form).
    if (waChatId && onWhatsApp) {
      try {
        const { getWhatsAppService } = await import('./messaging/factory');
        const { buildWhatsAppTemplate } = await import('./messaging/whatsapp-template');
        const template = buildWhatsAppTemplate(sub.user.language || 'en');
        const waService = getWhatsAppService();
        const messageId = await waService.sendMessage(waChatId, '', { whatsappTemplate: template });
        delivered = true;
        await noteWhatsAppSent(sub.userId, messageId);
      } catch (error) {
        captureError(error, 'subscription-reminder-whatsapp', { user_id: sub.userId, type: reminderType }, delivered ? 'warning' : 'error');
        // Flags only a person whom WhatsApp alone reaches
        await markUnreachableAfterSendFailure({ id: sub.userId, telegramId }, error);
      }
    }
    if (!delivered) continue;

    await markReminderSent(sub.userId, telegramId || String(sub.userId), sub.currentPeriodEnd!, reminderType);
    await trackActivity(sub.userId, 'subscription_reminder_sent', {
      type: reminderType,
      plan: sub.plan,
      days_left: userDaysLeft,
    });

    console.log(`[Subscription Reminders] Sent ${reminderType} reminder to user ${sub.userId}`);
  }
}

/**
 * Expire subscriptions past their period end date
 * Downgrade to FREE and send notification
 */
async function expireSubscriptions(): Promise<void> {
  console.log('[Subscription Reminders] Processing subscription expirations...');

  const now = new Date();

  // Find subscriptions that have expired (currentPeriodEnd is in the past)
  const expiredSubscriptions = await prisma.subscription.findMany({
    where: {
      status: { in: ['ACTIVE', 'CANCELED'] },
      plan: { not: 'FREE' },
      // Comped subscriptions never expire - only an admin revoke ends them.
      compedBy: null,
      currentPeriodEnd: {
        lt: now,
      },
    },
    include: {
      user: {
        select: {
          telegramId: true,
          whatsappPhone: true,
          whatsappBsuid: true,
          messagingPlatform: true,
          language: true,
          name: true,
          // A suspended person is sent nothing (block-suspends spec §2.4)
          suspendedAt: true,
          // The Shabbat and Yom Tov pause (isPaused): the switch, the place and community its windows are counted at,
          // and with no place the Google token (the zone)
          location: true,
          pauseOnShabbat: true,
          zmanimCommunity: true,
          latitude: true,
          longitude: true,
          elevationM: true,
          googleRefreshToken: true,
        },
      },
    },
  });

  console.log(`[Subscription Reminders] Found ${expiredSubscriptions.length} expired subscriptions`);

  const bot = getBot();
  const service = getTelegramService(bot);

  for (const sub of expiredSubscriptions) {
    const telegramId = sub.user.telegramId;
    const previousPlan = sub.plan;

    // Skip users without Telegram ID
    if (!telegramId) {
      console.log(`[Subscription Reminders] Skipping expired user ${sub.userId} - no Telegram ID`);
      continue;
    }

    // Skip if already sent for this billing period
    if (await hasReminderBeenSent(sub.userId, telegramId, sub.currentPeriodEnd!, 'expired')) {
      continue;
    }

    // Downgrade to FREE
    await prisma.subscription.update({
      where: { userId: sub.userId },
      data: {
        status: 'EXPIRED',
        plan: 'FREE',
      },
    });

    // The feature-access cache (up to a day: featureAccessTtlSeconds) would otherwise keep
    // serving paid access after the downgrade.
    await invalidateFeatureAccessCache(sub.userId);

    // A suspended person is downgraded on time too, and told nothing (block-suspends spec §2.4): the subscription is
    // EXPIRED now, so no later run finds it, and nothing is marked sent.
    if (sub.user.suspendedAt) {
      console.log(`[subscription expiry notice] skipped user ${sub.userId}: suspended`);
      continue;
    }

    // Shabbat and Yom Tov (the pause): the plan is downgraded on time whatever the day, but the notice is not sent
    // (the subscription is EXPIRED now, so no later run finds it to tell the person).
    if (await isPaused({ ...sub.user, id: sub.userId }, new Date(), 'subscription expiry notice')) continue;

    // Send notification
    const locale = sub.user.language || 'en';
    const t = await getSubscriptionMessages(locale);
    const planConfig = PLAN_CONFIGS[previousPlan as PlanId];
    const subscriptionUrl = buildUrl(`/${locale}/subscription?user_id=${sub.user.telegramId ?? sub.userId}`);

    const message = [
      t.reminders?.expired?.title || '\uD83D\uDCC5 Your ZeHayom subscription has ended',
      '',
      t.reminders?.expired?.body || "You're now on the Free plan. No worries - your calendars and settings are safe!",
      '',
      t.reminders?.expired?.cta || 'Miss the unlimited features? Resubscribe anytime:',
    ].join('\n');

    const buttonText = (t.reminders?.expired?.button || '\uD83D\uDCAB Get {plan} - \u2B50{price}/month')
      .replace('{plan}', localizedPlanName(t, previousPlan, planConfig.name))
      .replace('{price}', String(planConfig.priceStars));

    try {
      const chatId = String(telegramId);
      await service.sendMessage(chatId, message, {
        format: MessageFormat.HTML,
        replyMarkup: {
          inline_keyboard: [[
            { text: buttonText, web_app: { url: subscriptionUrl } },
          ]],
        },
      });

      await markReminderSent(sub.userId, telegramId, sub.currentPeriodEnd!, 'expired');
      await trackActivity(sub.userId, 'subscription_expired', {
        plan: previousPlan,
      });

      console.log(`[Subscription Reminders] Expired subscription for user ${sub.userId}, sent notification`);
    } catch (error) {
      captureError(error, 'subscription-expiration-notify', {
        user_id: sub.userId,
      });
    }
  }
}

/**
 * Main entry point - process subscription reminders daily
 * Called once a day by the daily health job (handleHealth, 03:00 UTC)
 * Runs all checks every day since subscriptions can expire on any date
 */
export async function processSubscriptionReminders(): Promise<void> {
  const earlyMode = await getEarlyAdoptionMode();
  if (earlyMode) {
    console.log('[Subscription Reminders] Skipped - early adoption mode is ON');
    return;
  }

  console.log('[Subscription Reminders] Processing daily subscription checks...');

  await sendExpiringReminders(3);   // 3-day warnings
  await sendExpiringReminders(0);   // last-day warnings
  await expireSubscriptions();       // expire past-due

  console.log('[Subscription Reminders] Processing complete');
}
