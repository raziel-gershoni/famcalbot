/**
 * Shared admin authentication helper
 * Verifies Telegram initData and checks admin privileges
 */

import { verifyUserAccess, extractUserId } from './telegram-auth';
import { getUserByTelegramId } from '../services/user-service';
import { callerForLog } from './log-safe';
import { MessagingPlatform } from '../services/messaging/types';

interface AdminAuthResult {
  authorized: boolean;
  adminId?: number;
  error?: string;
}

/**
 * Verify admin access from Telegram initData. A suspended admin is no admin (block-suspends spec §2.4a): they could lift
 * their own block here. They get a non-admin's answer.
 * Used by all admin API routes
 */
export async function verifyAdminAccess(initData: string | undefined): Promise<AdminAuthResult> {
  if (!initData) {
    return { authorized: false, error: 'Missing initData' };
  }

  const telegramId = extractUserId(initData);
  if (telegramId === null) {
    return { authorized: false, error: 'Invalid initData' };
  }

  // Verify Telegram authentication
  if (!verifyUserAccess(initData, telegramId)) {
    console.warn(`[admin-auth] Unauthorized access attempt for user ${callerForLog(telegramId, MessagingPlatform.TELEGRAM)}`);
    return { authorized: false, error: 'Unauthorized' };
  }

  // Check if user is admin
  const user = await getUserByTelegramId(telegramId);
  if (!user?.isAdmin) {
    console.warn(`[admin-auth] Non-admin user ${user?.id ?? callerForLog(telegramId, MessagingPlatform.TELEGRAM)} attempted admin access`);
    return { authorized: false, error: 'Admin access required' };
  }

  if (user.suspendedAt) {
    console.warn(`[admin-auth] Suspended admin user ${user.id} attempted admin access`);
    return { authorized: false, error: 'Admin access required' };
  }

  return { authorized: true, adminId: user.id };
}
