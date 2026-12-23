import * as Sentry from '@sentry/nextjs';

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    await import('./sentry.server.config');

    // No secret value reaches the logs (a Telegram error prints the bot token in its request path): every console line is scrubbed
    // (guarded: startup never throws, see below)
    try {
      const { installConsoleScrub } = await import('./src/lib/console-scrub');
      installConsoleScrub();
    } catch (err) {
      console.error('[startup] the console scrub could not be installed; secrets may reach the logs', err);
      Sentry.captureException(err);
    }

    // Start in-process cron scheduler (replaces QStash)
    const { startScheduler } = await import('./src/cron/scheduler');
    startScheduler();

    const { captureError } = await import('./src/lib/error-capture');
    const { callerForLog } = await import('./src/lib/log-safe');
    const { MessagingPlatform } = await import('./src/services/messaging/types');

    // The Google account a calendar is connected from signs in on the web only after its owner presses Turn on in Settings
    // (web sign-in spec §2.17): nothing keys a connection at boot and nothing asks Google about connections in bulk.

    // Startup never throws: a crash-looping container would take the bot down for everyone
    let missing: string[] = [];
    try {
      // The server's zone and whether it observes summer/winter time (cron jobs without a zone follow it)
      const { processZoneLine } = await import('./src/lib/startup-checks');
      console.info(`[startup] ${processZoneLine()}`);

      // Which encryption keys this process holds, by fingerprint only (every environment)
      const { describeKeys } = await import('./src/utils/encryption');
      console.log(describeKeys());

      // Name a missing or reused secret (production only), never its value
      if (process.env.NODE_ENV === 'production') {
        const { startupSecretProblems, signInSetupWarnings, pushSetupWarnings } = await import('./src/lib/startup-checks');
        const problems = startupSecretProblems(process.env);
        for (const problem of problems) {
          console.error(`[startup] ${problem.message}`);
          captureError(new Error(problem.message), 'startup-secret', { variable: problem.name });
        }
        missing = problems.filter(p => p.missing).map(p => p.name);
        // A web sign-in way without its variables stays hidden: a warning in the log, never an error, a capture or "missing"
        for (const warning of signInSetupWarnings(process.env)) console.warn(`[startup] ${warning}`);
        // Browser notifications without their keys stay off, the same way
        for (const warning of pushSetupWarnings(process.env)) console.warn(`[startup] ${warning}`);
      }
    } catch (err) {
      captureError(err, 'startup-checks');
    }

    // Notify admins of deploy (production only), naming any missing secret
    if (process.env.NODE_ENV === 'production' && process.env.RAILWAY_GIT_COMMIT_SHA) {
      const commitSha = process.env.RAILWAY_GIT_COMMIT_SHA.slice(0, 7);
      const missingLine = missing.length ? `\nmissing: ${missing.join(', ')}` : '';
      import('./src/utils/error-notifier').then(({ getAdminUserIds }) =>
        import('./src/services/telegram/bot').then(({ getBot }) =>
          getAdminUserIds().then(adminIds => {
            const bot = getBot();
            for (const adminTelegramId of adminIds) {
              bot.sendMessage({ chat_id: adminTelegramId, text: `🚀 FamCal <code>${commitSha}</code> deployed on Node ${process.version}${missingLine}`, parse_mode: 'HTML' })
                .catch(err => captureError(err, 'deploy-notify-send', { admin_telegram_id: callerForLog(adminTelegramId, MessagingPlatform.TELEGRAM) }));
            }
          })
        )
      ).catch(err => captureError(err, 'deploy-notify'));
    }
  }

  if (process.env.NEXT_RUNTIME === 'edge') {
    await import('./sentry.edge.config');
  }
}

export const onRequestError = Sentry.captureRequestError;
