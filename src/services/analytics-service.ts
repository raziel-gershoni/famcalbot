/**
 * Analytics Service
 * Tracks user activity for usage analytics and business insights
 */

import { prisma } from '../utils/prisma';
import * as Sentry from '@sentry/nextjs';

// Action types for tracking
export type ActivityAction =
  // Bot lifecycle
  | 'bot_start'
  // Message lifecycle (NEW)
  | 'message_received'
  | 'command_started'
  | 'command_completed'
  | 'callback_received'
  // Summary actions
  | 'text_summary_requested'
  | 'text_summary_generated'
  | 'voice_summary_requested'
  | 'voice_summary_generated'
  // Voice event actions
  | 'voice_event_started'
  | 'voice_event_created'
  | 'voice_event_failed'
  // The addressed check said NO (TV, radio, a forwarded note): the parse is held for a tap
  | 'voice_not_addressed'
  // Forward event actions
  | 'forward_event_started'
  | 'forward_event_created'
  | 'forward_event_failed'
  // Image event actions
  | 'image_event_started'
  | 'image_event_failed'
  // Event correction actions
  | 'event_correction_applied'
  // Reminder actions
  | 'reminder_sent'
  // Native reminders (built-in calendar): reminder_sent above is event alerts
  | 'native_reminder_created'
  | 'native_reminder_pinged'
  | 'native_reminder_done'
  | 'native_reminder_snoozed'
  | 'native_reminder_undone'
  // The calendar home's editor (metadata: kind, scope, source 'app'); its creates are voice_event_created
  | 'calendar_item_edited'
  | 'calendar_item_deleted'
  // A cross-source move ("Google as a connection" §5; metadata: from, to, recurring, source 'app')
  | 'calendar_item_moved'
  // The calendar home's Fill from text (metadata: files, outcome, items, source 'app'); its saves are the editor's
  | 'calendar_fill_read'
  // Settings & config
  | 'settings_changed'
  | 'calendar_connected'
  // Settings' Disconnect Google (metadata: provider, copies_deleted, copies_left, revoked)
  | 'calendar_disconnected'
  // App interactions (NEW)
  | 'webapp_opened'
  | 'settings_viewed'
  | 'subscription_page_viewed'
  // Calendar operations (NEW)
  | 'calendar_sync_started'
  | 'calendar_sync_completed'
  // Subscription actions
  | 'subscription_started'
  | 'subscription_upgraded'
  | 'subscription_downgraded'
  | 'subscription_canceled'
  | 'subscription_renewed'
  | 'subscription_expired'
  | 'subscription_reminder_sent'
  // Feature gating
  | 'feature_blocked'
  // Admin actions (attributed to the target user; the acting admin is in metadata)
  | 'admin_granted_premium'
  | 'admin_revoked_premium'
  // An admin refunded the person's last payment at Telegram and ended the paid plan (metadata: admin_id, plan)
  | 'subscription_refunded'
  // Delivery reachability
  | 'user_unreachable'
  | 'user_reachable_again'
  // Error tracking (NEW)
  | 'user_error_shown'
  // Feedback
  | 'feedback_submitted'
  // An account made on famcal.bot (createAccount; metadata: language, way 'google' | 'email', never the address)
  | 'web_signup'
  // Other
  | 'weather_requested'
  | 'lookahead_requested';

export interface ActivityMetadata {
  // Common
  language?: string;
  platform?: string;

  // Summary specific
  summary_type?: 'today' | 'tomorrow' | 'lookahead' | 'nextweek';
  calendar_count?: number;
  word_count?: number;
  event_count?: number;

  // Voice specific
  duration_seconds?: number;
  error_type?: string;

  // Reminder specific
  minutes_before?: number;
  reminder_type?: 'start' | 'pickup';

  // Settings specific
  changed_fields?: string[];

  // Subscription specific
  plan?: string;
  is_trial?: boolean;
  from_plan?: string;
  to_plan?: string;
  days_active?: number;

  // Feature gating
  feature?: string;
  current_usage?: number;
  limit?: number;

  // Feedback
  source?: 'telegram' | 'dashboard' | 'ping' | 'app' | 'whatsapp' | 'paysupport';
  text_length?: number;

  // Admin actions
  admin_id?: number;
  reason?: string | null;

  // Generic
  [key: string]: unknown;
}

// ============================================
// SENTRY HELPERS (FREE - no quota)
// ============================================

/**
 * Set user context for all Sentry events in this request
 * This associates all errors and breadcrumbs with a specific user: by the id only, never a name
 */
export function setUserContext(userId: number): void {
  Sentry.setUser({ id: String(userId) });
}

/**
 * Add a Sentry breadcrumb (FREE - no quota impact)
 * Breadcrumbs are only visible when viewing an error in Sentry
 * Use this liberally to track user actions for debugging
 */
export function addBreadcrumb(
  action: string,
  data?: Record<string, unknown>,
  category: string = 'user_action'
): void {
  Sentry.addBreadcrumb({
    category,
    message: action,
    data,
    level: 'info',
  });
}

/**
 * Track a user activity
 * Logs to both database (for detailed queries) and Sentry (for real-time monitoring)
 */
export async function trackActivity(
  userId: number,
  action: ActivityAction,
  metadata?: ActivityMetadata
): Promise<void> {
  try {
    // 1. Log to database for detailed queries
    await prisma.userActivity.create({
      data: {
        userId,
        action,
        metadata: metadata as import('@prisma/client').Prisma.InputJsonValue | undefined,
      },
    });

    // 2. Also add to Sentry breadcrumbs for real-time monitoring
    Sentry.addBreadcrumb({
      category: 'user_activity',
      message: action,
      data: { userId, ...metadata },
      level: 'info',
    });

    // 3. For important actions, also send as Sentry event for easier querying
    const importantActions: ActivityAction[] = [
      'subscription_started',
      'subscription_upgraded',
      'subscription_canceled',
      'subscription_expired',
      'feature_blocked',
    ];

    if (importantActions.includes(action)) {
      Sentry.captureMessage(`User Activity: ${action}`, {
        level: 'info',
        tags: { action, userId: String(userId) },
        extra: { userId, ...metadata },
      });
    }
  } catch (error) {
    // Don't throw - analytics should never break the main flow
    console.error('[Analytics] Failed to track activity:', error);
    Sentry.captureException(error, {
      tags: { service: 'analytics' },
      extra: { userId, action, metadata },
    });
  }
}

/**
 * Track activity without awaiting (fire and forget)
 * Use this when you don't want to block the main flow
 */
export function trackActivityAsync(
  userId: number,
  action: ActivityAction,
  metadata?: ActivityMetadata
): void {
  trackActivity(userId, action, metadata).catch(() => {
    // Silently fail - tracked in main function
  });
}

// ============================================
// RETENTION
// ============================================

/** UserActivity rows older than this are deleted by the daily purge. */
export const ACTIVITY_RETENTION_DAYS = 90;
/** Rows deleted per statement, so one purge never holds a long lock on a big table. */
export const ACTIVITY_PURGE_BATCH = 5000;

/**
 * Delete UserActivity rows older than ACTIVITY_RETENTION_DAYS, in batches of
 * ACTIVITY_PURGE_BATCH (ids are read through the createdAt index, then deleted by id).
 * Resolves to how many it deleted. Throws on a database error, for the caller to report.
 */
export async function purgeOldActivity(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - ACTIVITY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  let deleted = 0;
  for (;;) {
    const batch = await prisma.userActivity.findMany({
      where: { createdAt: { lt: cutoff } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: ACTIVITY_PURGE_BATCH,
    });
    if (batch.length === 0) return deleted;
    const { count } = await prisma.userActivity.deleteMany({ where: { id: { in: batch.map((row) => row.id) } } });
    deleted += count;
    // A batch that deleted nothing (rows gone under us) must not spin; a short one was the last.
    if (count === 0 || batch.length < ACTIVITY_PURGE_BATCH) return deleted;
  }
}

// ============================================
// QUERY HELPERS (for admin panel)
// ============================================

/**
 * Get activity statistics grouped by action
 */
export async function getActivityStats(days: number = 30) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  return prisma.userActivity.groupBy({
    by: ['action'],
    where: { createdAt: { gte: since } },
    _count: { action: true },
    orderBy: { _count: { action: 'desc' } },
  });
}

/**
 * Get daily activity counts for a specific action
 */
export async function getDailyActivityCounts(
  action: ActivityAction,
  days: number = 30
) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const activities = await prisma.userActivity.findMany({
    where: {
      action,
      createdAt: { gte: since },
    },
    select: { createdAt: true },
    orderBy: { createdAt: 'asc' },
  });

  // Group by date
  const countsByDate: Record<string, number> = {};
  for (const activity of activities) {
    const date = activity.createdAt.toISOString().split('T')[0];
    countsByDate[date] = (countsByDate[date] || 0) + 1;
  }

  return countsByDate;
}

/**
 * Get user's activity journey
 */
export async function getUserJourney(userId: number, limit: number = 100) {
  return prisma.userActivity.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
}

/**
 * Get recent activities for a user
 */
export async function getRecentUserActivities(userId: number, limit: number = 20) {
  return prisma.userActivity.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
}

/**
 * Get unique active users in a time period
 */
export async function getActiveUserCount(days: number = 30): Promise<number> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const result = await prisma.userActivity.findMany({
    where: { createdAt: { gte: since } },
    select: { userId: true },
    distinct: ['userId'],
  });

  return result.length;
}

/**
 * Get conversion funnel data (trial -> paid)
 */
export async function getConversionFunnel(days: number = 90) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const [starts, upgrades, cancellations] = await Promise.all([
    prisma.userActivity.count({
      where: {
        action: 'subscription_started',
        createdAt: { gte: since },
      },
    }),
    prisma.userActivity.count({
      where: {
        action: 'subscription_upgraded',
        createdAt: { gte: since },
      },
    }),
    prisma.userActivity.count({
      where: {
        action: 'subscription_canceled',
        createdAt: { gte: since },
      },
    }),
  ]);

  return {
    trialStarts: starts,
    conversions: upgrades,
    cancellations,
    conversionRate: starts > 0 ? (upgrades / starts) * 100 : 0,
    churnRate: (starts + upgrades) > 0 ? (cancellations / (starts + upgrades)) * 100 : 0,
  };
}

/**
 * Get feature usage breakdown
 */
export async function getFeatureUsageBreakdown(days: number = 30) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const featureActions: ActivityAction[] = [
    'text_summary_generated',
    'voice_summary_generated',
    'voice_event_created',
    'reminder_sent',
    'weather_requested',
    'lookahead_requested',
  ];

  const results = await prisma.userActivity.groupBy({
    by: ['action'],
    where: {
      action: { in: featureActions },
      createdAt: { gte: since },
    },
    _count: { action: true },
  });

  return results.reduce((acc, r) => {
    acc[r.action] = r._count.action;
    return acc;
  }, {} as Record<string, number>);
}
