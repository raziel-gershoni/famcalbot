/**
 * Admin User Overrides API
 * GET: List users with overrides, or get specific user's override
 * POST: Create/update override for a user
 * DELETE: Remove override (reverts to subscription-based access)
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/src/utils/prisma';
import { verifyAdminAccess } from '@/src/lib/admin-auth';
import { requestInitData } from '@/src/lib/request-init-data';
import { captureError } from '@/src/lib/error-capture';
import { calendarTotal, getSubscriptionWithUsage, invalidateFeatureAccessCache } from '@/src/services/subscription-service';
import { applicableSetupReminder, daysSince, googleTrackOf, SETUP_SCHEDULES, type GoogleTrack, type SetupTrack } from '@/src/services/setup-tracks';
import { googleStateOf, liveGoogleChoices } from '@/src/lib/google-state';
import { getPlanLimits } from '@/src/config/plans';
import { redis } from '@/src/utils/redis';
import { REDIS_KEYS } from '@/src/config/redis-keys';
import { refundWindowStart } from '@/src/lib/refund-eligibility';
import { hasChat } from '@/src/lib/has-chat';
import { accountBlock } from '@/src/lib/user-moderation';
import { PUSH_DEVICE_COUNT, pushDeviceCountOf, reachableForReminders } from '@/src/services/web-push/reach';

export const dynamic = 'force-dynamic';

/**
 * Each setup track's attempts, sent and due (setup-tracks.ts): location by days since
 * signup (or the admin reset), the Google track the user's state is in by days since the
 * cron first saw it (the row's googleNudgeStartedAt; none due before it has, and none for
 * the other Google track).
 */
async function getSetupReminderStatus(userId: number, createdAt: Date, reminderStartAt: Date | null, googleTrack: GoogleTrack | null, googleNudgeStartedAt: Date | null) {
  const startDate = reminderStartAt ?? createdAt;
  const daysSinceSignup = daysSince(startDate);

  async function getAttempts(type: SetupTrack, days: number | null) {
    return Promise.all(
      SETUP_SCHEDULES[type].map(async (day, i) => ({
        day,
        sent: !!(await redis.get(REDIS_KEYS.setupReminder(userId, type, i))),
        due: days !== null && days >= day,
      }))
    );
  }
  const googleDays = async (track: GoogleTrack) => (track === googleTrack && googleNudgeStartedAt ? daysSince(googleNudgeStartedAt) : null);

  return {
    daysSinceCreated: daysSince(createdAt),
    daysSinceStart: daysSinceSignup,
    wasReset: reminderStartAt !== null,
    calendars: await getAttempts('calendars', await googleDays('calendars')),
    reconnect: await getAttempts('reconnect', await googleDays('reconnect')),
    location: await getAttempts('location', daysSinceSignup),
  };
}

/**
 * Check which features are legitimately paid (cannot be disabled by admin)
 */
async function getPaidFeatures(userId: number): Promise<{
  unlimitedSummaries: boolean;
  remindersEnabled: boolean;
  voiceEventsEnabled: boolean;
  unlimitedCalendars: boolean;
}> {
  const subWithUsage = await getSubscriptionWithUsage(userId);
  if (!subWithUsage) {
    return {
      unlimitedSummaries: false,
      remindersEnabled: false,
      voiceEventsEnabled: false,
      unlimitedCalendars: false,
    };
  }

  const { subscription, effectivePlan } = subWithUsage;

  // During active trial, consider features as not "paid" (can be removed after trial)
  if (subscription.status === 'TRIALING') {
    return {
      unlimitedSummaries: false,
      remindersEnabled: false,
      voiceEventsEnabled: false,
      unlimitedCalendars: false,
    };
  }

  // Only ACTIVE paid subscriptions are protected
  if (subscription.status !== 'ACTIVE') {
    return {
      unlimitedSummaries: false,
      remindersEnabled: false,
      voiceEventsEnabled: false,
      unlimitedCalendars: false,
    };
  }

  const limits = getPlanLimits(effectivePlan);

  return {
    unlimitedSummaries: limits.textSummaries === Infinity,
    remindersEnabled: limits.reminders,
    voiceEventsEnabled: limits.voiceEvents,
    unlimitedCalendars: limits.calendars === Infinity,
  };
}

/**
 * Calculate remaining trial days from a trial end date
 */
function calculateTrialDaysRemaining(trialEndsAt: Date): number | null {
  const now = new Date();
  if (now >= trialEndsAt) return null;
  return Math.ceil((trialEndsAt.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));
}

/**
 * Map a user record (with subscription, override, usage) to a response object
 */
function mapUserToResponse(user: {
  id: number;
  telegramId: bigint | null;
  whatsappPhone: string | null;
  whatsappBsuid: string | null;
  name: string;
  suspendedAt: Date | null;
  unreachableSince: Date | null;
  subscription: { plan: string; status: string; trialEndsAt: Date | null; currentPeriodEnd: Date | null; compedBy: number | null } | null;
  featureOverride: { earlyAdopter: boolean } | null;
  usageCounter: { textSummariesUsed: number; voiceSummariesUsed: number; voiceEventsCreated: number } | null;
  googleRefreshToken: string;
  calendarSource: string;
  calendarAssignments: unknown;
}) {
  const trialDaysRemaining = user.subscription?.status === 'TRIALING' && user.subscription?.trialEndsAt
    ? calculateTrialDaysRemaining(user.subscription.trialEndsAt)
    : null;
  // The Google choices that count (liveGoogleChoices): a FamCal user's stale ones are none
  const calendarsCount = liveGoogleChoices(user).length;

  return {
    id: user.id,
    telegramId: user.telegramId ? Number(user.telegramId) : null,
    name: user.name,
    suspendedAt: user.suspendedAt ? user.suspendedAt.toISOString() : null,
    // Since when Telegram (or WhatsApp, for someone only there) refuses our messages: the list's Bot blocked tag (src/lib/user-reachability.ts)
    unreachableSince: user.unreachableSince ? user.unreachableSince.toISOString() : null,
    subscription: user.subscription ? {
      plan: user.subscription.plan,
      status: user.subscription.status,
      trialEndsAt: user.subscription.trialEndsAt,
      trialDaysRemaining,
      currentPeriodEnd: user.subscription.currentPeriodEnd,
      comped: user.subscription.compedBy != null,
    } : null,
    usage: user.usageCounter ? {
      textSummariesUsed: user.usageCounter.textSummariesUsed,
      voiceSummariesUsed: user.usageCounter.voiceSummariesUsed,
      voiceEventsCreated: user.usageCounter.voiceEventsCreated,
    } : null,
    calendarsCount,
    hasOverride: !!user.featureOverride,
    earlyAdopter: user.featureOverride?.earlyAdopter === true,
    // A chat is a Telegram id or a WhatsApp id (web sign-up spec §2.13); an account made on famcal.bot may have neither
    hasChat: hasChat(user),
  };
}

// GET: List users with overrides, or get specific user's override
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const initData = requestInitData(request);
    const targetUserId = searchParams.get('user_id');
    const searchQuery = searchParams.get('search');

    // Verify admin access
    const auth = await verifyAdminAccess(initData);
    if (!auth.authorized) {
      return NextResponse.json(
        { error: auth.error },
        { status: auth.error === 'Admin access required' ? 403 : 401 }
      );
    }

    // If specific user requested
    if (targetUserId) {
      const userId = parseInt(targetUserId, 10);
      if (isNaN(userId)) {
        return NextResponse.json(
          { error: 'Invalid user_id' },
          { status: 400 }
        );
      }

      // Get user info with usage
      const user = await prisma.user.findUnique({
        where: { id: userId },
        include: {
          subscription: true,
          featureOverride: true,
          usageCounter: true,
          // Whom reminders can reach: the devices counted in this read, never listed (6c-2 spec §5)
          ...PUSH_DEVICE_COUNT,
        },
      });

      if (!user) {
        return NextResponse.json(
          { error: 'User not found' },
          { status: 404 }
        );
      }

      // Get paid features (protected from being disabled)
      const paidFeatures = await getPaidFeatures(userId);

      // getPaidFeatures() -> getSubscriptionWithUsage() has write side effects: it
      // creates a 14-day TRIALING row for a user who has none, and flips a lapsed
      // trial to EXPIRED. Re-read afterwards, or the card reports the row as it was
      // a moment before this very request rewrote it. That is not cosmetic any more:
      // the comp block gates Grant on this status, and a stale `null` would offer
      // Grant for a user the server has just turned into a trialist and will refuse.
      const subscription = await prisma.subscription.findUnique({ where: { userId } });
      // The payments an admin may still refund: not refunded, within 14 days of being paid (refund-eligibility.ts), newest first
      const refundable = await prisma.payment.findMany({
        where: { userId, refundedAt: null, paidAt: { gte: refundWindowStart(new Date()) } },
        orderBy: { paidAt: 'desc' },
        select: { id: true, plan: true, amount: true, paidAt: true },
      });

      // Whether anything they sign in with is on the blocklist (since when, and why): the panel offers Unblock then
      const block = await accountBlock(userId);

      // Calculate trial days remaining
      const trialDaysRemaining = subscription?.status === 'TRIALING' && subscription?.trialEndsAt
        ? calculateTrialDaysRemaining(subscription.trialEndsAt)
        : null;

      // Get plan limits for usage display
      const effectivePlan = subscription?.status === 'TRIALING' && trialDaysRemaining ? 'PRO' : (subscription?.plan || 'FREE');
      const limits = getPlanLimits(effectivePlan as 'FREE' | 'BASIC' | 'PRO');

      // Both kinds, as the shared limit counts them: own FamCal calendars plus the Google
      // choices that count (liveGoogleChoices)
      const googleChoices = liveGoogleChoices(user).length;
      const ownFamcal = await prisma.nativeCalendar.count({ where: { ownerUserId: userId, isDeleted: false } });
      const calendarsCount = calendarTotal(ownFamcal, googleChoices);

      // Registration by the user's Google state (Google is optional): Google connected is a
      // token, and the nudge offered is the Google state's, else a missing location.
      const hasOAuth = user.googleRefreshToken !== '';
      const hasCalendars = googleChoices > 0;
      const hasLocation = user.location !== '';
      const applicableReminder = applicableSetupReminder(user);
      const googleState = googleStateOf(user);

      // Get setup reminder status from Redis
      const setupReminders = await getSetupReminderStatus(userId, user.createdAt, user.reminderStartAt, googleTrackOf(googleState), user.googleNudgeStartedAt);

      return NextResponse.json({
        success: true,
        user: {
          id: user.id,
          telegramId: user.telegramId ? Number(user.telegramId) : null,
          whatsappPhone: user.whatsappPhone || null,
          // Whether reminders can reach them (Telegram, or no chat and a browser device): the Reminders switch shows then
          remindable: reachableForReminders({ telegramId: user.telegramId, whatsappPhone: user.whatsappPhone, whatsappBsuid: user.whatsappBsuid, pushDeviceCount: pushDeviceCountOf(user) }),
          messagingPlatform: user.messagingPlatform || 'telegram',
          createdAt: user.createdAt.toISOString(),
          name: user.name,
          suspendedAt: user.suspendedAt ? user.suspendedAt.toISOString() : null,
          suspendedBy: user.suspendedBy ?? null,
          suspendedReason: user.suspendedReason ?? null,
          blocked: block ? { at: block.at.toISOString(), reason: block.reason } : null,
          subscription: subscription ? {
            plan: subscription.plan,
            status: subscription.status,
            trialEndsAt: subscription.trialEndsAt,
            trialDaysRemaining,
            currentPeriodEnd: subscription.currentPeriodEnd,
            comped: subscription.compedBy != null,
            compedAt: subscription.compedAt ? subscription.compedAt.toISOString() : null,
            compReason: subscription.compReason,
          } : null,
          // Each payment the panel offers to refund, by its own id (never the charge id)
          payments: refundable.map((p) => ({ id: p.id, plan: p.plan, amount: p.amount, paidAt: p.paidAt.toISOString() })),
          usage: user.usageCounter ? {
            textSummariesUsed: user.usageCounter.textSummariesUsed,
            voiceSummariesUsed: user.usageCounter.voiceSummariesUsed,
            voiceEventsCreated: user.usageCounter.voiceEventsCreated,
          } : {
            textSummariesUsed: 0,
            voiceSummariesUsed: 0,
            voiceEventsCreated: 0,
          },
          limits: {
            textSummaries: limits.textSummaries,
            voiceSummaries: limits.voiceSummaries,
            calendars: limits.calendars,
          },
          calendarsCount,
          override: user.featureOverride,
          paidFeatures,
          registrationStatus: {
            hasOAuth,
            hasCalendars,
            hasLocation,
            applicableReminder,
            googleState,
          },
          setupReminders,
        },
      });
    }

    // List all users (for admin user list view)
    const listAll = searchParams.get('list');
    if (listAll === 'all') {
      const users = await prisma.user.findMany({
        include: {
          subscription: true,
          featureOverride: true,
          usageCounter: true,
        },
        orderBy: { createdAt: 'desc' },
      });

      return NextResponse.json({
        success: true,
        users: users.map(mapUserToResponse),
      });
    }

    // Search for users by telegram ID or name
    if (searchQuery) {
      const telegramId = parseInt(searchQuery, 10);
      const isNumber = !isNaN(telegramId);

      const users = await prisma.user.findMany({
        where: {
          OR: [
            ...(isNumber ? [{ telegramId: BigInt(telegramId) }] : []),
            { name: { contains: searchQuery, mode: 'insensitive' as const } },
          ],
        },
        include: {
          subscription: true,
          featureOverride: true,
        },
        take: 10,
      });

      return NextResponse.json({
        success: true,
        users: users.map(user => ({
          id: user.id,
          telegramId: user.telegramId ? Number(user.telegramId) : null,
          name: user.name,
          subscription: user.subscription ? {
            plan: user.subscription.plan,
            status: user.subscription.status,
          } : null,
          hasOverride: !!user.featureOverride,
        })),
      });
    }

    // List all users with overrides
    const overrides = await prisma.userFeatureOverride.findMany({
      include: {
        user: {
          select: {
            id: true,
            telegramId: true,
            name: true,
            subscription: {
              select: {
                plan: true,
                status: true,
              },
            },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    return NextResponse.json({
      success: true,
      overrides: overrides.map(override => ({
        id: override.id,
        userId: override.userId,
        user: {
          id: override.user.id,
          telegramId: override.user.telegramId ? Number(override.user.telegramId) : null,
          name: override.user.name,
          subscription: override.user.subscription,
        },
        unlimitedSummaries: override.unlimitedSummaries,
        remindersEnabled: override.remindersEnabled,
        voiceEventsEnabled: override.voiceEventsEnabled,
        unlimitedCalendars: override.unlimitedCalendars,
        reason: override.reason,
        grantedAt: override.grantedAt,
        grantedBy: override.grantedBy,
      })),
    });
  } catch (error) {
    captureError(error, 'user-overrides-get', { api_route: '/api/admin/user-overrides' });
    return NextResponse.json(
      { error: 'Failed to fetch user overrides' },
      { status: 500 }
    );
  }
}

// POST: Create/update override for a user
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      initData,
      user_id,
      unlimitedSummaries,
      remindersEnabled,
      voiceEventsEnabled,
      unlimitedCalendars,
      earlyAdopter,
      reason,
    } = body;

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

    // Check if user exists
    const user = await prisma.user.findUnique({
      where: { id: user_id },
    });

    if (!user) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 404 }
      );
    }

    // Check which features are all false/null (no override needed)
    const hasAnyOverride =
      unlimitedSummaries === true ||
      remindersEnabled === true ||
      voiceEventsEnabled === true ||
      unlimitedCalendars === true ||
      earlyAdopter === true;

    if (!hasAnyOverride) {
      // If no overrides, delete existing override instead
      await prisma.userFeatureOverride.deleteMany({
        where: { userId: user_id },
      });

      // Without this the user keeps granted access for up to 24h on the cached
      // feature-access result.
      await invalidateFeatureAccessCache(user_id);

      console.log(`[user-overrides] Admin ${auth.adminId} removed override for user ${user_id}`);

      return NextResponse.json({
        success: true,
        message: 'Override removed (no features enabled)',
        override: null,
      });
    }

    // Upsert the override
    const override = await prisma.userFeatureOverride.upsert({
      where: { userId: user_id },
      update: {
        unlimitedSummaries: unlimitedSummaries ?? null,
        remindersEnabled: remindersEnabled ?? null,
        voiceEventsEnabled: voiceEventsEnabled ?? null,
        unlimitedCalendars: unlimitedCalendars ?? null,
        earlyAdopter: earlyAdopter === true,
        reason: reason ?? null,
        grantedBy: auth.adminId,
        grantedAt: new Date(),
      },
      create: {
        userId: user_id,
        unlimitedSummaries: unlimitedSummaries ?? null,
        remindersEnabled: remindersEnabled ?? null,
        voiceEventsEnabled: voiceEventsEnabled ?? null,
        unlimitedCalendars: unlimitedCalendars ?? null,
        earlyAdopter: earlyAdopter === true,
        reason: reason ?? null,
        grantedBy: auth.adminId,
        grantedAt: new Date(),
      },
    });

    // Invalidate feature access cache for the user
    await invalidateFeatureAccessCache(user_id);

    console.log(`[user-overrides] Admin ${auth.adminId} updated override for user ${user_id}:`, {
      unlimitedSummaries,
      remindersEnabled,
      voiceEventsEnabled,
      unlimitedCalendars,
      earlyAdopter,
      reason,
    });

    return NextResponse.json({
      success: true,
      override,
    });
  } catch (error) {
    captureError(error, 'user-overrides-post', { api_route: '/api/admin/user-overrides' });
    return NextResponse.json(
      { error: 'Failed to update user override' },
      { status: 500 }
    );
  }
}

// DELETE: Remove override for a user
export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const initData = requestInitData(request);
    const targetUserId = searchParams.get('user_id');

    // Verify admin access
    const auth = await verifyAdminAccess(initData);
    if (!auth.authorized) {
      return NextResponse.json(
        { error: auth.error },
        { status: auth.error === 'Admin access required' ? 403 : 401 }
      );
    }

    // Validate user_id
    if (!targetUserId) {
      return NextResponse.json(
        { error: 'user_id is required' },
        { status: 400 }
      );
    }

    const userId = parseInt(targetUserId, 10);
    if (isNaN(userId)) {
      return NextResponse.json(
        { error: 'Invalid user_id' },
        { status: 400 }
      );
    }

    // Delete the override
    const result = await prisma.userFeatureOverride.deleteMany({
      where: { userId },
    });

    if (result.count === 0) {
      return NextResponse.json(
        { error: 'No override found for this user' },
        { status: 404 }
      );
    }

    await invalidateFeatureAccessCache(userId);

    console.log(`[user-overrides] Admin ${auth.adminId} deleted override for user ${userId}`);

    return NextResponse.json({
      success: true,
      message: 'Override deleted successfully',
    });
  } catch (error) {
    captureError(error, 'user-overrides-delete', { api_route: '/api/admin/user-overrides' });
    return NextResponse.json(
      { error: 'Failed to delete user override' },
      { status: 500 }
    );
  }
}
