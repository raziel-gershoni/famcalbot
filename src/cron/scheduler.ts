/**
 * In-process cron scheduler using node-cron
 * Replaces QStash HTTP-based scheduling with direct function calls
 *
 * Times are UTC (the server's zone). Israel is UTC+2 (winter) / UTC+3 (summer), so a UTC job lands an
 * hour earlier on Israel's clock in winter. node-cron follows the server process's own zone, which is
 * UTC on Railway (instrumentation.ts logs it at startup). A job that must keep Israel's clock is an
 * hourly UTC job that acts only at its Israel hour (the setup reminders below), never node-cron's own
 * `timezone` option: in 4.2.1 its next-run walk skips the day the clocks spring forward.
 */

import cron from 'node-cron';
import { captureError } from '../lib/error-capture';
import { TIMEZONE } from '../config/constants';
import { instantToWallTime } from '../utils/wall-time';

/** The Israel hour the setup reminders go out at. */
const SETUP_REMINDER_HOUR = 10;

export function startScheduler(): void {
  console.log('[Scheduler] Starting in-process cron scheduler...');

  // The reminder cache's boot step: the legacy plaintext key goes and v2 is built now, not
  // at the next hourly sync. Fire-and-forget; bootReminderCache never throws, so this catch
  // only covers loading the module.
  import('./handlers')
    .then(({ bootReminderCache }) => bootReminderCache())
    .catch(error => {
      console.error('[Scheduler] Reminder cache boot step failed:', error);
      captureError(error, 'boot-reminder-cache');
    });

  // Event reminders — every 5 minutes. Google is read for its users on every run (network, no
  // database); the FamCal half reads the database only while the event alerts gate is open (a
  // FamCal write, the next FamCal alert's tick, or the hour's :00), so an idle run lets Neon sleep.
  cron.schedule('*/5 * * * *', async () => {
    try {
      const { handleReminders } = await import('./handlers');
      const result = await handleReminders(5);
      console.log(`[Scheduler] Reminders: ${result.message} (${result.remindersSent} sent)`);
    } catch (error) {
      console.error('[Scheduler] Reminders failed:', error);
      captureError(error, 'cron-reminders');
      notifyAdmin('Event Reminders', error);
    }
  });

  // Native reminder pings — every minute. Separate from the event alerts above, which
  // return early when alerts are off; the pass reads the database only when its
  // in-process gate says something may be due, and handles its own errors.
  cron.schedule('* * * * *', async () => {
    try {
      const { handleNativeReminders } = await import('./handlers');
      await handleNativeReminders();
    } catch (error) {
      console.error('[Scheduler] Native reminders failed:', error);
      captureError(error, 'cron-native-reminders');
      notifyAdmin('Native Reminders', error);
    }
  });

  // Copy to Google — every minute. The pass reads the database only while the sync gate is
  // open (a FamCal write marked a copy, a retry is due, or the hour's ceiling), and handles
  // its own errors.
  cron.schedule('* * * * *', async () => {
    try {
      const { handleGoogleSync } = await import('./handlers');
      await handleGoogleSync();
    } catch (error) {
      console.error('[Scheduler] Google sync failed:', error);
      captureError(error, 'cron-google-sync');
      notifyAdmin('Google Sync', error);
    }
  });

  // Daily summary — every hour (filters by user preferred hour)
  cron.schedule('0 * * * *', async () => {
    try {
      const { handleDailySummary } = await import('./handlers');
      const result = await handleDailySummary();
      console.log(`[Scheduler] Daily summary: ${result.processed} processed, ${result.skippedHour} skipped (hour), ${result.skippedDay} skipped (day), ${result.skippedDedup} skipped (dedup), ${result.skippedPause} skipped (pause)`);
    } catch (error) {
      console.error('[Scheduler] Daily summary failed:', error);
      captureError(error, 'cron-daily-summary');
      notifyAdmin('Daily Summary', error);
    }
  });

  // Tomorrow summary — every hour (filters by user preferred hour)
  cron.schedule('0 * * * *', async () => {
    try {
      const { handleTomorrowSummary } = await import('./handlers');
      const result = await handleTomorrowSummary();
      console.log(`[Scheduler] Tomorrow summary: ${result.processed} processed, ${result.skippedHour} skipped (hour), ${result.skippedDay} skipped (day), ${result.skippedDedup} skipped (dedup), ${result.skippedPause} skipped (pause)`);
    } catch (error) {
      console.error('[Scheduler] Tomorrow summary failed:', error);
      captureError(error, 'cron-tomorrow-summary');
      notifyAdmin('Tomorrow Summary', error);
    }
  });

  // Setup reminders — once a day at 10:00 Israel time, summer and winter: a nudge to a person, so it
  // keeps the person's clock (a UTC job would land at 09:00 in winter). Hourly in UTC, acting only when
  // Israel's hour is 10, as the summaries pick their users' hours; Israel's offset is whole hours, so
  // the tick is at :00 there too. The hour reads the clock by instant, whatever zone the server is in.
  cron.schedule('0 * * * *', async () => {
    if (Number(instantToWallTime(new Date(), TIMEZONE).slice(11, 13)) !== SETUP_REMINDER_HOUR) return;
    try {
      const { handleSetupReminders } = await import('./handlers');
      const result = await handleSetupReminders();
      console.log(`[Scheduler] Setup reminders: ${result.message}`);
    } catch (error) {
      console.error('[Scheduler] Setup reminders failed:', error);
      captureError(error, 'cron-setup-reminders');
      notifyAdmin('Setup Reminders', error);
    }
  });

  // Health check + subscription reminders — daily at UTC 03:00 (Israel 06:00 in summer, 05:00 in winter)
  cron.schedule('0 3 * * *', async () => {
    try {
      const { handleHealth } = await import('./handlers');
      const result = await handleHealth();
      console.log(`[Scheduler] Health: ${result.status}`);
    } catch (error) {
      console.error('[Scheduler] Health check failed:', error);
      captureError(error, 'cron-health-check');
      notifyAdmin('Health Check', error);
    }
  });

  // Activity purge — daily at UTC 03:30 (Israel 06:30 in summer, 05:30 in winter): UserActivity rows older than 90 days
  cron.schedule('30 3 * * *', async () => {
    try {
      const { handleActivityPurge } = await import('./handlers');
      await handleActivityPurge();
    } catch (error) {
      console.error('[Scheduler] Activity purge failed:', error);
      captureError(error, 'cron-activity-purge');
      notifyAdmin('Activity Purge', error);
    }
  });

  // Key sweep — every 10 minutes. After an ENCRYPTION_KEY rotation it re-encrypts the stored
  // Google tokens under the new key and says SAFE once ENCRYPTION_KEY_PREVIOUS can go. Idle for
  // the first 10 minutes of uptime and once nothing is left to do (src/services/key-rotation.ts).
  cron.schedule('*/10 * * * *', async () => {
    try {
      const { runKeySweep } = await import('../services/key-rotation');
      await runKeySweep();
    } catch (error) {
      console.error('[Scheduler] Key sweep failed:', error);
      captureError(error, 'cron-key-sweep');
      notifyAdmin('Key Sweep', error);
    }
  });

  // The rebrand's rollout — every 10 minutes until done: each Telegram user's menu button to the new address and the
  // rename notice once (it waits out Shabbat and Yom Tov). Idle for the first 10 minutes of uptime, and with no Redis or
  // database call once done (src/services/rebrand/rollout.ts).
  cron.schedule('*/10 * * * *', async () => {
    try {
      const { runRebrandRollout } = await import('../services/rebrand/rollout');
      await runRebrandRollout();
    } catch (error) {
      console.error('[Scheduler] Rebrand rollout failed:', error);
      captureError(error, 'cron-rebrand-rollout');
      notifyAdmin('Rebrand Rollout', error);
    }
  });

  // The bot's name and descriptions per language from the catalogue, once per start in production (src/services/telegram/
  // profile.ts: each field is read and set only when it differs; it never throws, so this catch only covers loading the
  // module). Not in development: a local run uses the dev bot, which keeps its own name, and the smokes reach no Telegram.
  if (process.env.NODE_ENV === 'production') {
    import('../services/telegram/profile')
      .then(({ syncBotProfile }) => syncBotProfile())
      .catch(error => {
        console.error('[Scheduler] Bot profile sync failed:', error);
        captureError(error, 'bot-profile-sync');
      });
  }

  // Memory line — every 15 minutes, to find what fills the heap (src/services/memory-log.ts). No database or network.
  import('../services/memory-log')
    .then(({ installMemoryWatch, logMemory }) => {
      installMemoryWatch();
      cron.schedule('*/15 * * * *', logMemory);
    })
    .catch(error => {
      console.error('[Scheduler] Memory line failed to start:', error);
      captureError(error, 'memory-log-start');
    });

  console.log('[Scheduler] Cron jobs registered:');
  console.log('  */5 * * * *  Event reminders (FamCal gated: reads the DB only when an alert may be due or after a write)');
  console.log('  * * * * *    Native reminders (gated: reads the DB only when one may be due)');
  console.log('  * * * * *    Copy to Google (gated: reads the DB only while a copy may have work)');
  console.log('  0 * * * *    Daily summary (hourly, filters by user preferred hour)');
  console.log('  0 * * * *    Tomorrow summary (hourly, filters by user preferred hour)');
  console.log(`  0 * * * *    Setup reminders (hourly in UTC, acts at ${SETUP_REMINDER_HOUR}:00 ${TIMEZONE} time, summer and winter)`);
  console.log('  0 3 * * *    Health check (UTC 3:00 = Israel 6:00 in summer, 5:00 in winter)');
  console.log('  30 3 * * *   Activity purge (UserActivity rows older than 90 days, in batches)');
  console.log('  */10 * * * * Key sweep (re-encrypts stored Google tokens after a key rotation; idle in the first 10 min)');
  console.log('  */15 * * * * Memory line (heap after full GCs, heap spaces, handles, cache sizes; no DB)');
}

/**
 * Notify admin of cron job failures (fire and forget)
 */
function notifyAdmin(jobName: string, error: unknown): void {
  import('../utils/error-notifier').then(({ notifyAdminError }) =>
    notifyAdminError('Cron Job', error, `Job: ${jobName}`)
  ).catch(notifyError =>
    { console.error(`[Scheduler] Failed to notify admin about ${jobName}:`, notifyError); captureError(notifyError, 'cron-admin-notify', { job: jobName }, 'warning'); }
  );
}
