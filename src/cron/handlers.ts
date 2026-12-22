/**
 * Cron job handler functions
 * Called both from the scheduler (node-cron) and from API routes
 */

import { prisma } from '../utils/prisma';
import { captureError } from '../lib/error-capture';
import { isPaused, type PauseUser } from '../services/zmanim/pause';
import type { SetupTrack } from '../services/setup-tracks';

export interface CronResult {
  success: boolean;
  message: string;
  [key: string]: unknown;
}

/**
 * Daily summary handler
 * Sends daily summaries, syncs reminder cache, and cleans up expired OAuth tokens
 */
export async function handleDailySummary(): Promise<CronResult> {
  const { sendDailySummaryToAll } = await import('../services/telegram');
  // The reminder-cache sync and the OAuth clean-up run beside the summaries, not after
  // them: a scheduled batch can wait about 30 s and then retry the users whose Google read
  // failed (calendar home spec §3.1 step 6), and the alert pass must not wait for that.
  const housekeeping = syncRemindersAndCleanUp();
  const summaryResult = await sendDailySummaryToAll({ filterByHour: true });
  await housekeeping;

  return {
    success: true,
    message: 'Daily summaries sent successfully',
    processed: summaryResult.processed,
    skippedHour: summaryResult.skippedHour,
    skippedDay: summaryResult.skippedDay,
    skippedDedup: summaryResult.skippedDedup,
    skippedPause: summaryResult.skippedPause,
  };
}

/**
 * Rebuilds the reminder cache (reminders:users:v2) from the database: every user the
 * 5-minute run alerts. Each Google token is copied as stored and sealed (toEntry), never
 * decrypted here, so a row that no key opens can't stop the sync; the run opens each token
 * per user. Used by the hourly run, the boot step and the key sweep. A database failure
 * throws to the caller; a Redis write failure is logged and captured by syncReminderCache.
 * Returns the number of users synced.
 */
export async function rebuildReminderCache(): Promise<number> {
  const { syncReminderCache, toEntry, alertChannelOf } = await import('../services/reminder-cache');
  const { PUSH_DEVICE_COUNT, pushDeviceCountOf } = await import('../services/web-push/reach');
  const { pushConfigured } = await import('../services/web-push/config');
  // While browser notifications are off (no VAPID keys) nobody is alerted by push, so the read stays the Telegram accounts
  // alone and counts no devices: a no-chat account is read, and its devices counted, only once push is set up.
  const pushOn = pushConfigured();

  const users = await prisma.user.findMany({
    where: {
      remindersEnabled: true,
      // Everyone has FamCal ("Google as a connection"), so a missing Google token
      // keeps nobody out: their FamCal events alert too.
      // A Telegram chat, or (push on) no chat at all: such an account is alerted by notification once a device is on
      // (alertChannelOf below decides; this only narrows the read).
      ...(pushOn
        ? { OR: [{ telegramId: { not: null } }, { whatsappPhone: null, whatsappBsuid: null }] }
        : { telegramId: { not: null } }),
      suspendedAt: null,
      // Telegram refuses delivery to these chats; reminders would 403 every 5 minutes.
      unreachableSince: null,
    },
    select: {
      id: true,
      telegramId: true,
      whatsappPhone: true,
      whatsappBsuid: true,
      ...(pushOn ? PUSH_DEVICE_COUNT : {}),
      googleRefreshToken: true,
      calendarAssignments: true,
      calendarSource: true,
      pairingId: true,
      defaultReminderMinutes: true,
      pickupRemindersEnabled: true,
      language: true,
      name: true,
      location: true,
      pauseOnShabbat: true,
      zmanimCommunity: true,
      latitude: true,
      longitude: true,
      elevationM: true,
    }
  });

  // The where clause has held remindersEnabled, suspendedAt and unreachableSince; the one admission rule decides the rest.
  const entries = users.flatMap(u => {
    const channel = alertChannelOf({ ...u, remindersEnabled: true }, pushDeviceCountOf(u));
    return channel ? [{ u, channel }] : [];
  }).map(({ u, channel }) => toEntry({
    id: u.id,
    telegramId: u.telegramId?.toString() ?? '',
    googleRefreshToken: u.googleRefreshToken, // As stored; toEntry seals it
    calendarAssignments: u.calendarAssignments,
    calendarSource: u.calendarSource,
    pairingId: u.pairingId,
    defaultReminderMinutes: u.defaultReminderMinutes,
    language: u.language,
    name: u.name,
    pickupRemindersEnabled: u.pickupRemindersEnabled ?? true,
    location: u.location,
    pauseOnShabbat: u.pauseOnShabbat,
    zmanimCommunity: u.zmanimCommunity,
    latitude: u.latitude,
    longitude: u.longitude,
    elevationM: u.elevationM,
    ...(channel === 'push' ? { pushDevice: true } : {}),
  }));

  await syncReminderCache(entries);
  return entries.length;
}

/**
 * The reminder cache's boot step (startScheduler): the legacy plaintext key goes, then v2
 * is built at once. An empty v2 reads as "No cached users" to the 5-minute run, so without
 * this, reminders would wait up to an hour after a deploy. One DB query per deploy. Never
 * throws: a failure is logged and captured, and the hourly sync tries again.
 */
export async function bootReminderCache(): Promise<void> {
  try {
    const { purgeLegacyReminderCache } = await import('../services/reminder-cache');
    await purgeLegacyReminderCache();
    const synced = await rebuildReminderCache();
    console.log(`[Reminder Cache] Rebuilt at boot: ${synced} users`);
  } catch (error) {
    console.error('[Reminder Cache] Boot rebuild failed:', error);
    captureError(error, 'boot-reminder-cache');
  }
}

/**
 * The daily run's housekeeping: the reminder-cache sync and, at 04:00 UTC, the clean-up of
 * expired OAuth state tokens. Each step catches its own failure, so this never rejects.
 */
async function syncRemindersAndCleanUp(): Promise<void> {
  // Sync reminder cache from DB (piggyback on existing run), and drop the legacy plaintext key
  try {
    const { setGlobalRemindersEnabled, purgeLegacyReminderCache } = await import('../services/reminder-cache');

    await rebuildReminderCache();
    await purgeLegacyReminderCache();

    const adminSettings = await prisma.adminSettings.findUnique({
      where: { id: 'global' }
    }).catch(() => null);

    await setGlobalRemindersEnabled(adminSettings?.remindersEnabled ?? false);
  } catch (syncError) {
    console.error('[Daily Summary] Failed to sync reminder cache:', syncError);
    captureError(syncError, 'cron-daily-summary-cache-sync', undefined, 'warning');
  }

  // Clean up expired OAuth state tokens — only at UTC hour 4
  const utcHour = new Date().getUTCHours();
  if (utcHour === 4) {
    try {
      const deleted = await prisma.oAuthState.deleteMany({
        where: { expiresAt: { lt: new Date() } }
      });
      console.log(`[Daily Summary] Cleaned up ${deleted.count} expired OAuth state tokens`);
    } catch (cleanupError) {
      console.error('[Daily Summary] Failed to clean up OAuth state tokens:', cleanupError);
      captureError(cleanupError, 'cron-daily-summary-oauth-cleanup', undefined, 'warning');
    }
  }
}

/**
 * Tomorrow summary handler
 */
export async function handleTomorrowSummary(): Promise<CronResult> {
  const { sendTomorrowSummaryToAll } = await import('../services/telegram');
  const summaryResult = await sendTomorrowSummaryToAll({ filterByHour: true });
  return {
    success: true,
    message: "Tomorrow's summaries sent successfully",
    processed: summaryResult.processed,
    skippedHour: summaryResult.skippedHour,
    skippedDay: summaryResult.skippedDay,
    skippedDedup: summaryResult.skippedDedup,
    skippedPause: summaryResult.skippedPause,
  };
}

/**
 * Event reminders handler: the 5-minute pass, run by the scheduler and by POST /api/reminders.
 * The users come from the Redis cache. Google is read for its users on every pass (network, no
 * database); the FamCal half reads the database only while the event alerts gate is open
 * (src/services/event-alerts-gate.ts), so an idle pass makes no database query and Neon can
 * sleep. A pass that read FamCal for every user without a failure closes the gate until the
 * tick whose window holds the next FamCal alert, or the next whole UTC hour; a failed FamCal
 * read or a user who threw leaves it open, so the next tick reads again: for 15 minutes for a
 * user who keeps failing while others read cleanly, and, when nobody reads cleanly, for an hour
 * from the first such pass, after which a failing pass closes it to the next :00
 * (settleFamcalFailures). Only the latest pass that read FamCal settles the failures.
 */
export async function handleReminders(windowMinutes: number = 5): Promise<CronResult> {
  // The pass's minute, on the epoch as getDueReminders takes its window's start.
  const tick = new Date(Math.floor(Date.now() / 60_000) * 60_000);
  const { getCachedReminderUsers, getGlobalRemindersEnabled } = await import('../services/reminder-cache');
  const { shouldReadFamcal, startFamcalPass, setNextFamcalAlert, settleFamcalFailures, holdReportDue, isLatestFamcalPass, FAMCAL_FAILURE_HOLD_MS, FAMCAL_FAILURE_MAX_HOLD_MS } = await import('../services/event-alerts-gate');

  const remindersEnabled = await getGlobalRemindersEnabled();
  if (!remindersEnabled) {
    return {
      success: true,
      message: 'Reminders globally disabled',
      usersProcessed: 0,
      remindersSent: 0,
    };
  }

  // Taken once per pass, before the cached users are read: a cache write after this (a settings
  // save) opens the gate again, so this pass cannot close it over an entry it read stale. The
  // early return below leaves the gate open.
  const famcal = shouldReadFamcal(tick);
  const famcalToken = famcal ? startFamcalPass() : 0;

  const cachedUsers = await getCachedReminderUsers();
  if (!cachedUsers || cachedUsers.length === 0) {
    return {
      success: true,
      message: 'No cached users - waiting for daily sync',
      usersProcessed: 0,
      remindersSent: 0,
    };
  }

  const { processUserReminders } = await import('../services/reminders');
  const { openSecret, reportUndecryptable, UndecryptableError, keyFingerprint } = await import('../utils/encryption');

  let nextFamcalAt: number | null = null;
  /** The users whose FamCal read failed this pass, or whose pass threw, and those whose FamCal read succeeded. */
  const famcalFailed: number[] = [];
  const famcalRead: number[] = [];

  let totalRemindersSent = 0;
  let usersProcessed = 0;
  const errors: string[] = [];
  const openCachedToken = (cachedUser: { id: number; googleToken: string }): string => {
    try {
      return openSecret(cachedUser.googleToken);
    } catch (error) {
      // An unusable current key is a configuration fault, not a bad entry: degrade the same way
      if (!(error instanceof UndecryptableError) && keyFingerprint('current') !== null) throw error;
      reportUndecryptable(error, { userId: cachedUser.id, column: 'reminders-cache' });
      return '';
    }
  };

  for (const cachedUser of cachedUsers) {
    try {
      const user = {
        id: cachedUser.id,
        // A push entry (no chat: reminder-cache's alertChannelOf) has no Telegram id; sendReminder sends it a notification.
        telegramId: cachedUser.telegramId ? parseInt(cachedUser.telegramId, 10) : null,
        name: cachedUser.name,
        language: cachedUser.language,
        // Sealed in the cache (toEntry) and opened here. An entry that no key opens, or a
        // missing or invalid ENCRYPTION_KEY (named at startup), counts as "not connected":
        // the user keeps every FamCal reminder, has no Google events, and is
        // reported once per process. Any other error fails this user ('cron-reminders-process-user').
        googleRefreshToken: openCachedToken(cachedUser),
        calendarAssignments: cachedUser.calendarAssignments,
        // Legacy: the providers are chosen by calendar id ("Google as a connection"); read only
        // as liveGoogleChoices' marker for the stored Google choices of a user with no token.
        calendarSource: cachedUser.calendarSource ?? 'GOOGLE',
        pairingId: cachedUser.pairingId ?? null,
        defaultReminderMinutes: cachedUser.defaultReminderMinutes ?? undefined,
        // Without it a user who turned pickup reminders off still got them.
        pickupRemindersEnabled: cachedUser.pickupRemindersEnabled,
        // resolveUserTimezone geocodes this before falling back to Israel.
        location: cachedUser.location ?? '',
        // The pause reads these; an entry from before they existed has none, which reads as off.
        pauseOnShabbat: cachedUser.pauseOnShabbat,
        zmanimCommunity: cachedUser.zmanimCommunity,
        latitude: cachedUser.latitude,
        longitude: cachedUser.longitude,
        elevationM: cachedUser.elevationM,
        remindersEnabled: true,
        // No messagingPlatform on purpose: reminders go to Telegram only (or, with no chat, as a notification).
      } as import('../types').UserConfig;
      const result = await processUserReminders(user, windowMinutes, { famcal });
      totalRemindersSent += result.sent;
      if (result.famcalFailed) famcalFailed.push(cachedUser.id);
      else if (result.famcalRead) famcalRead.push(cachedUser.id);
      if (result.nextFamcalAt && (nextFamcalAt === null || result.nextFamcalAt.getTime() < nextFamcalAt)) nextFamcalAt = result.nextFamcalAt.getTime();
      usersProcessed++;
    } catch (error) {
      const errorMsg = `User ${cachedUser.telegramId || `#${cachedUser.id}`}: ${error instanceof Error ? error.message : 'Unknown error'}`;
      console.error(`[Event Reminders] Error processing user:`, errorMsg);
      captureError(error, 'cron-reminders-process-user', { telegramId: cachedUser.telegramId, user_id: cachedUser.id });
      errors.push(errorMsg);
      famcalFailed.push(cachedUser.id);
    }
  }

  if (famcal && !isLatestFamcalPass(famcalToken)) {
    // A pass that started later read FamCal too: its view is newer, so this one leaves the gate,
    // the failure clocks and the reports to it.
    console.log('[Event Reminders] A newer pass read FamCal meanwhile: this pass leaves the alerts gate to it');
  } else if (famcal) {
    // Each failure was logged and captured where it happened. A failing user holds the gate open
    // (the next pass reads again), but not for good: see settleFamcalFailures.
    const { held, dropped, oldestFailingMs, stopsHoldingAt, incidentSince } = settleFamcalFailures({ failed: famcalFailed, ok: famcalRead }, tick);
    if (dropped.length > 0) {
      const why = famcalRead.length > 0
        ? `they have failed for ${FAMCAL_FAILURE_HOLD_MS / 60_000}+ minutes while others read cleanly`
        : `nobody has read cleanly for ${FAMCAL_FAILURE_MAX_HOLD_MS / 60_000}+ minutes (since ${incidentSince?.toISOString()}): the next :00 pass retries`;
      console.warn(`[Event Reminders] The FamCal alerts gate no longer waits for users ${dropped.join(', ')}: ${why}`);
      if (holdReportDue('dropped', tick)) {
        captureError(new Error('Event alerts gate no longer held open by users who keep failing'), 'event-alerts-gate-hold-dropped', { users: dropped.slice(0, 20), count: dropped.length, oldestFailingMinutes: Math.round(oldestFailingMs / 60_000), why }, 'warning');
      }
    }
    if (held.length === 0) {
      // Open on the first tick after the next FamCal alert minus the window: the tick whose window
      // holds it (the tick at exactly that time covers the window before, and would read for nothing).
      setNextFamcalAlert(nextFamcalAt === null ? null : new Date(nextFamcalAt - windowMinutes * 60 * 1000 + 1), tick, famcalToken);
    } else {
      const until = stopsHoldingAt?.toISOString();
      console.warn(`[Event Reminders] The FamCal alerts gate stays open (the next pass reads again): users ${held.join(', ')} failed, the oldest for ${Math.round(oldestFailingMs / 60_000)} min; it stops holding for them at ${until} if they keep failing`);
      if (holdReportDue('held', tick)) {
        captureError(new Error('Event alerts gate held open: a user\'s FamCal read failed or their pass threw (for an hour at most)'), 'event-alerts-gate-held', { users: held.slice(0, 20), count: held.length, oldestFailingMinutes: Math.round(oldestFailingMs / 60_000), stopsHoldingAt: until }, 'warning');
      }
    }
  }

  console.log(`[Event Reminders] Processed ${usersProcessed} users, sent ${totalRemindersSent} reminders (window: ${windowMinutes}min, FamCal ${famcal ? 'read' : 'skipped: gate closed'})`);

  return {
    success: true,
    message: 'Reminders processed',
    usersProcessed,
    remindersSent: totalRemindersSent,
    windowMinutes,
    famcalRead: famcal,
    errors: errors.length > 0 ? errors : undefined,
  };
}

// The native reminder pass ticks every minute, so a tick that finds the last one still
// running skips, and a failing pass tells the admin at most once an hour. Both live on
// globalThis, like the due gate's memo: the scheduler (instrumentation.ts) and the
// manual route (app/api/native-reminders) load this file in separate bundles, and a
// module-level flag would let a manual run overlap a scheduled one.
const NATIVE_REMINDERS_ALERT_INTERVAL_MS = 60 * 60 * 1000;
// A pass still running after this is taken for dead. The Bot API client is built with no
// request timeout (TELEGRAM_API_OPTIONS), so one hung send would otherwise hold every ping until TCP gives up.
const NATIVE_REMINDERS_STUCK_MS = 5 * 60 * 1000;
type NativeRemindersCronState = { running: boolean; startedAt: number; alertedAt: number };
const nativeRemindersCron = ((globalThis as { __nativeRemindersCron?: NativeRemindersCronState }).__nativeRemindersCron ??= {
  running: false,
  startedAt: 0,
  alertedAt: 0,
});

/**
 * Native reminders handler (built-in calendar reminders, not event alerts)
 * Pings the reminder occurrences due now. The database is read only when the in-process
 * due gate says something may be due; a pass that fails leaves the gate open, so the
 * next tick tries again.
 */
export async function handleNativeReminders(): Promise<void> {
  const now = new Date();
  // The running flag first: shouldRunPass marks the start of a pass (due-gate.ts).
  if (nativeRemindersCron.running) {
    if (now.getTime() - nativeRemindersCron.startedAt <= NATIVE_REMINDERS_STUCK_MS) return;
    captureError(new Error('native reminders pass stuck >5m'), 'native-reminders-stuck', {}, 'warning');
    nativeRemindersCron.running = false;
  }
  const startedAt = now.getTime();
  nativeRemindersCron.running = true;
  nativeRemindersCron.startedAt = startedAt;
  try {
    const { shouldRunPass, setNextDue } = await import('../services/native-reminders/due-gate');
    if (!shouldRunPass(now)) return;
    const { runNativeReminderPass } = await import('../services/native-reminders/pass');
    const result = await runNativeReminderPass(now);
    // Only after a pass that succeeded, and not from one taken for dead: its view is older than its replacement's
    if (nativeRemindersCron.startedAt === startedAt) setNextDue(result.nextDue, now);
    if (result.sent || result.skipped || result.failed) {
      console.log(`[NativeReminders] Sent ${result.sent}, skipped ${result.skipped}, failed ${result.failed}`);
    }
  } catch (error) {
    captureError(error, 'cron-native-reminders');
    if (now.getTime() - nativeRemindersCron.alertedAt >= NATIVE_REMINDERS_ALERT_INTERVAL_MS) {
      nativeRemindersCron.alertedAt = now.getTime();
      try {
        const { notifyAdminError } = await import('../utils/error-notifier');
        await notifyAdminError('Cron Job', error, 'Job: Native Reminders');
      } catch (notifyError) {
        captureError(notifyError, 'cron-admin-notify', { job: 'Native Reminders' }, 'warning');
      }
    }
  } finally {
    // A pass taken for dead may still finish: it leaves the flag of the pass that replaced it
    if (nativeRemindersCron.startedAt === startedAt) nativeRemindersCron.running = false;
  }
}

// The copy-to-Google worker (google-sync spec §4) ticks every minute too, with the same
// guards as the native reminder pass, on its own globalThis state: a tick that finds the last
// pass still running skips (one taken for dead after GOOGLE_SYNC_STUCK_MS is replaced; the
// per-user Redis locks keep two passes off one user), and a failing pass tells the admin at
// most once an hour.
const GOOGLE_SYNC_ALERT_INTERVAL_MS = 60 * 60 * 1000;
const GOOGLE_SYNC_STUCK_MS = 15 * 60 * 1000;
const googleSyncCron = ((globalThis as { __googleSyncCron?: NativeRemindersCronState }).__googleSyncCron ??= {
  running: false,
  startedAt: 0,
  alertedAt: 0,
});

/**
 * Copy-to-Google handler: one worker pass, run only while the sync gate is open (a FamCal
 * write marked something, an earlier pass left a retry due, or the hour's ceiling came). A
 * pass that fails leaves the gate open, so the next tick tries again.
 */
export async function handleGoogleSync(): Promise<void> {
  const now = new Date();
  if (googleSyncCron.running) {
    if (now.getTime() - googleSyncCron.startedAt <= GOOGLE_SYNC_STUCK_MS) return;
    captureError(new Error('google sync pass stuck >15m'), 'google-sync-stuck', {}, 'warning');
    googleSyncCron.running = false;
  }
  const startedAt = now.getTime();
  googleSyncCron.running = true;
  googleSyncCron.startedAt = startedAt;
  try {
    const { shouldRunSync, setNextSync } = await import('../services/google-sync/gate');
    if (!shouldRunSync(now)) return;
    const { runGoogleSyncPass } = await import('../services/google-sync/worker');
    const result = await runGoogleSyncPass(now);
    if (googleSyncCron.startedAt === startedAt) setNextSync(result.next, now);
    if (result.users || result.pushed || result.failed) {
      console.log(`[GoogleSync] ${result.users} users, ${result.pushed} pushed, ${result.failed} failed`);
    }
  } catch (error) {
    captureError(error, 'cron-google-sync');
    if (now.getTime() - googleSyncCron.alertedAt >= GOOGLE_SYNC_ALERT_INTERVAL_MS) {
      googleSyncCron.alertedAt = now.getTime();
      try {
        const { notifyAdminError } = await import('../utils/error-notifier');
        await notifyAdminError('Cron Job', error, 'Job: Google Sync');
      } catch (notifyError) {
        captureError(notifyError, 'cron-admin-notify', { job: 'Google Sync' }, 'warning');
      }
    }
  } finally {
    if (googleSyncCron.startedAt === startedAt) googleSyncCron.running = false;
  }
}

/**
 * Setup reminders handler ("Google as a connection" spec §2): the location nudge for
 * anyone without one (from signup), and the Google nudges by the user's Google state at
 * any account age (choose calendars; reconnect a cleared token). Connecting Google is
 * optional, so nobody is asked to. Days and starts come from setup-tracks.ts.
 *
 * Telegram only (WhatsApp-quiet spec, docs/superpowers/specs/2026-12-22-whatsapp-quiet-design.md): a person who can
 * block or report the business number lowers its quality rating, and there is no spare number, so an account with
 * WhatsApp and no Telegram gets none of these nudges. Such a row is left out in the loops below, before the track's
 * start is written or an attempt is marked, and the run logs how many it left out.
 */
export async function handleSetupReminders(): Promise<CronResult> {
  const { buildUrl } = await import('../config/urls');
  const { redis } = await import('../utils/redis');
  const { REDIS_KEYS } = await import('../config/redis-keys');
  const { googleStateOf } = await import('../lib/google-state');
  const tracks = await import('../services/setup-tracks');
  const { SETUP_SCHEDULES } = tracks;

  const MAX_DAYS = 14;                      // The location track looks this far back from signup

  interface ReminderResult {
    type: SetupTrack;
    userId: number;
    name: string;
    attempt: number;
    success: boolean;
    error?: string;
  }

  async function getBotCopy(language: string) {
    const { default: messages } = await import(`@/messages/${language}.json`);
    return messages.bot;
  }

  // Pick the right message body based on attempt number
  function pickBody(messages: { body: string; bodyReminder?: string; bodyFinal?: string }, attempt: number, maxAttempts: number): string {
    if (attempt >= maxAttempts - 1 && messages.bodyFinal) return messages.bodyFinal;
    if (attempt > 0 && messages.bodyReminder) return messages.bodyReminder;
    return messages.body;
  }

  const results: ReminderResult[] = [];
  // Accounts with WhatsApp and no Telegram, left out of this run (counted once each, whatever tracks they were in)
  const leftOutWhatsAppOnly = new Set<number>();
  const { getMessagingService } = await import('../services/telegram');
  const { MessageFormat } = await import('../services/messaging/types');
  const tgService = getMessagingService();

  // Helper: send a setup reminder on Telegram
  async function sendSetupReminder(
    user: { id: number; telegramId: bigint | null; whatsappPhone: string | null; whatsappBsuid: string | null; language: string; name: string } & PauseUser,
    title: string, body: string, buttonText: string, url: string,
    type: ReminderResult['type'], attempt: number, ttlSeconds: number
  ): Promise<void> {
    // Shabbat and Yom Tov (the pause): no nudge now, and none marked sent, so the next run sends the attempt that is
    // still due. The stored Google token is ciphertext here; the pause is not given it (a zone from the place only).
    if (await isPaused({ ...user, googleRefreshToken: undefined }, new Date(), `${type} setup nudge`)) return;
    const message = `${title}\n\n${body}`;

    // Telegram only: the loops leave a WhatsApp-only account out before they get here, and one that still did would
    // be marked sent below with nothing sent.
    if (!user.telegramId) throw new Error(`setup nudge for user ${user.id}: no Telegram chat`);
    await tgService.sendMessage(Number(user.telegramId), message, {
      format: MessageFormat.HTML,
      replyMarkup: { inline_keyboard: [[{ text: buttonText, web_app: { url } }]] },
    });

    // Mark this attempt as sent in Redis
    await redis.set(REDIS_KEYS.setupReminder(user.id, type, attempt), '1', { ex: ttlSeconds });
    results.push({ type, userId: user.id, name: user.name, attempt, success: true });
  }

  const userSelect = {
    id: true, telegramId: true, whatsappPhone: true, whatsappBsuid: true, language: true, name: true,
    // The pause (isPaused): the switch, and the place and community its windows are counted at
    location: true, pauseOnShabbat: true, zmanimCommunity: true, latitude: true, longitude: true, elevationM: true,
  } as const;
  const dateSelect = { ...userSelect, createdAt: true, reminderStartAt: true } as const;

  const cutoffDate = new Date(Date.now() - MAX_DAYS * 24 * 60 * 60 * 1000);

  const hasMessagingPlatform = {
    OR: [{ telegramId: { not: null } }, { whatsappPhone: { not: null } }, { whatsappBsuid: { not: null } }],
  };

  // Use reminderStartAt if set (admin reset), otherwise createdAt
  const isWithinWindow = {
    OR: [
      { reminderStartAt: { gte: cutoffDate } },
      { reminderStartAt: null, createdAt: { gte: cutoffDate } },
    ],
  };

  function getReminderStart(user: { reminderStartAt: Date | null; createdAt: Date }): Date {
    return user.reminderStartAt ?? user.createdAt;
  }

  // 1. The Google tracks, at any account age: a token with no chosen calendars (choose
  // calendars), or a legacy Google user with no token while calendars are stored (reconnect;
  // a FamCal user's stale choices with no token are none, liveGoogleChoices). Their days count
  // from the day this run first sees the state. The token is read only for being set.
  // Like the summary and reminder runs, skip a user who blocked the bot: a failed send records
  // no attempt, so it would be tried (and fail) again every day.
  const googleTrackUsers = await prisma.user.findMany({
    where: {
      suspendedAt: null,
      unreachableSince: null,
      AND: [hasMessagingPlatform, { OR: tracks.GOOGLE_NUDGE_WHERE }],
    },
    select: { ...userSelect, googleRefreshToken: true, calendarSource: true, calendarAssignments: true, googleNudgeStartedAt: true },
  });

  for (const user of googleTrackUsers) {
    const track = tracks.googleTrackOf(googleStateOf(user));
    if (!track) continue;
    // Before googleTrackStart, which writes the start on first sight
    if (!user.telegramId) {
      leftOutWhatsAppOnly.add(user.id);
      continue;
    }
    try {
      const start = await tracks.googleTrackStart(user);
      const attempt = tracks.dueGoogleAttempt(tracks.daysSince(start), track);
      if (attempt === null) continue;

      const alreadySent = await redis.get(REDIS_KEYS.setupReminder(user.id, track, attempt));
      if (alreadySent) continue;

      const t = await getBotCopy(user.language || 'en');
      const userParam = `user_id=${user.telegramId ?? user.id}`;
      if (track === 'calendars') {
        const copy = t.setupReminders.calendars;
        const body = pickBody(copy, attempt, SETUP_SCHEDULES.calendars.length);
        const calendarsUrl = buildUrl(`/${user.language || 'en'}/select-calendars?${userParam}`);
        await sendSetupReminder(user, copy.title, body, copy.button, calendarsUrl, track, attempt, tracks.SETUP_ATTEMPT_TTL_SECONDS);
      } else {
        // The summary's token copy and refresh button: /refresh-token picks the language itself
        const refreshUrl = buildUrl(`/refresh-token?${userParam}`);
        await sendSetupReminder(user, t.tokenExpired.title, t.tokenExpired.message, t.buttons.refreshGoogle, refreshUrl, track, attempt, tracks.SETUP_ATTEMPT_TTL_SECONDS);
      }
    } catch (error) {
      captureError(error, 'cron-setup-reminders', { user_id: user.id, track }, 'warning');
      results.push({
        type: track, userId: user.id, name: user.name, attempt: -1,
        success: false, error: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  }

  // 2. Location reminders, from signup, for everyone without one (FamCal is everyone's).
  const needsLocationUsers = await prisma.user.findMany({
    where: {
      ...isWithinWindow,
      location: '',
      suspendedAt: null,
      unreachableSince: null,
      AND: hasMessagingPlatform,
    },
    select: dateSelect,
  });

  for (const user of needsLocationUsers) {
    if (!user.telegramId) {
      leftOutWhatsAppOnly.add(user.id);
      continue;
    }
    try {
      const daysSinceSignup = tracks.daysSince(getReminderStart(user));
      const attempt = tracks.dueAttempt(daysSinceSignup, SETUP_SCHEDULES.location);
      if (attempt === null) continue;

      const alreadySent = await redis.get(REDIS_KEYS.setupReminder(user.id, 'location', attempt));
      if (alreadySent) continue;

      const t = (await getBotCopy(user.language || 'en')).setupReminders;
      const settingsUrl = buildUrl(`/${user.language || 'en'}/settings?user_id=${user.telegramId ?? user.id}`);
      await sendSetupReminder(user, t.location.title, t.location.body, t.location.button, settingsUrl, 'location', attempt, tracks.SETUP_ATTEMPT_TTL_SECONDS);
    } catch (error) {
      captureError(error, 'cron-setup-reminders', { user_id: user.id, track: 'location' }, 'warning');
      results.push({
        type: 'location', userId: user.id, name: user.name, attempt: -1,
        success: false, error: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  }

  const successCount = results.filter(r => r.success).length;
  const failCount = results.filter(r => !r.success).length;

  console.log(`[Setup Reminders] Sent ${successCount} reminders (${failCount} failed)`);
  if (leftOutWhatsAppOnly.size > 0) {
    console.log(`[Setup Reminders] left out ${leftOutWhatsAppOnly.size} WhatsApp-only account(s): no setup nudges on WhatsApp`);
  }

  if (successCount > 0) {
    try {
      const { notifyAdminWarning } = await import('../utils/error-notifier');
      const { escapeHtml } = await import('../utils/html');
      // Sentry gets the counts; who they went to, by id and name, is for the admins' chat only (chatOnly)
      const sent = (type: ReminderResult['type']) => results.filter(r => r.type === type && r.success);
      const TYPES = ['calendars', 'reconnect', 'location'] as const;
      const details = TYPES.filter(type => sent(type).length > 0)
        .map(type => `${type.charAt(0).toUpperCase() + type.slice(1)} (${sent(type).length}):\n${sent(type).map(r => `• user ${r.userId} ${escapeHtml(r.name)} (attempt ${r.attempt + 1})`).join('\n')}`)
        .join('\n\n');
      await notifyAdminWarning(
        'Setup Reminders Sent',
        `Sent ${successCount} setup reminder(s) to incomplete users: ${TYPES.map(type => `${type} ${sent(type).length}`).join(', ')}.`,
        undefined,
        details
      );
    } catch (notifyError) {
      console.error('[Setup Reminders] Failed to notify admin:', notifyError);
      captureError(notifyError, 'cron-setup-reminders-notify', undefined, 'warning');
    }
  }

  return {
    success: true,
    message: `Sent ${successCount} setup reminders`,
    remindersSent: successCount,
    remindersFailed: failCount,
    details: {
      calendars: results.filter(r => r.type === 'calendars').length,
      reconnect: results.filter(r => r.type === 'reconnect').length,
      location: results.filter(r => r.type === 'location').length,
    },
  };
}

/**
 * Daily purge of UserActivity rows older than the retention (90 days). Logs how many it deleted.
 */
export async function handleActivityPurge(): Promise<CronResult> {
  const { purgeOldActivity, ACTIVITY_RETENTION_DAYS } = await import('../services/analytics-service');
  const deleted = await purgeOldActivity();
  console.log(`[ActivityPurge] Deleted ${deleted} activity rows older than ${ACTIVITY_RETENTION_DAYS} days`);
  return { success: true, message: `deleted ${deleted}`, deleted };
}

/**
 * The daily health job (03:00 UTC, scheduler.ts): checks the database connection and processes
 * the subscription reminders. Only the scheduler calls it: the /api/health route, which Railway
 * calls every 30 seconds, is a liveness check that touches no database.
 */
export async function handleHealth(): Promise<CronResult> {
  const checks: Record<string, 'ok' | 'error'> = {};
  let healthy = true;

  try {
    await prisma.$queryRaw`SELECT 1`;
    checks.database = 'ok';
  } catch {
    checks.database = 'error';
    healthy = false;
  }

  const requiredEnvVars = [
    'TELEGRAM_BOT_TOKEN',
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
    'DATABASE_URL',
  ];

  const missingEnvVars = requiredEnvVars.filter(v => !process.env[v]);
  if (missingEnvVars.length > 0) {
    checks.environment = 'error';
    healthy = false;
  } else {
    checks.environment = 'ok';
  }

  // Process subscription reminders
  const { processSubscriptionReminders } = await import('../services/subscription-reminders');
  processSubscriptionReminders().catch(err => {
    console.error('[Health] Subscription reminder error:', err);
    captureError(err, 'cron-health-subscription-reminders', undefined, 'warning');
  });

  return {
    success: healthy,
    message: healthy ? 'healthy' : 'unhealthy',
    status: healthy ? 'healthy' : 'unhealthy',
    checks,
  };
}
