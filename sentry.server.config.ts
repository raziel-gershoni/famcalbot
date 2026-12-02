import * as Sentry from '@sentry/nextjs';
import { serverIntegrations } from './src/lib/sentry-errors-only';
import { scrubServerBreadcrumb, scrubServerEvent, scrubServerTransaction } from './src/lib/sentry-scrub';

Sentry.init({
  dsn: process.env.SENTRY_DSN,

  // Only enable in production
  enabled: process.env.NODE_ENV === 'production',

  // Error reports only (src/lib/sentry-errors-only.ts; the Privacy Policy says error reports): no tracesSampleRate or
  // tracesSampler, no session (the SDK's defaults without ProcessSession, and the Http integration as @sentry/nextjs
  // sets it up, with request sessions off), no count-only client reports. No request body either (the SDK attaches up to
  // 10 kB by default): a webhook's body is a person's message, name and phone number, an editor's save an event's title
  integrations: serverIntegrations(Sentry.httpIntegration({ disableIncomingRequestSpans: true, trackIncomingRequestsAsSessions: false, maxIncomingRequestBodySize: 'none' })),
  sendClientReports: false,

  // Set environment
  environment: process.env.NODE_ENV || 'development',

  // No Telegram initData or WhatsApp session cookie in events (both are 24h credentials),
  // and no shared secret or bot token
  beforeSend: (event) => scrubServerEvent(event),
  // A transaction is scrubbed too, should tracing ever be turned back on
  beforeSendTransaction: (event) => scrubServerTransaction(event),
  // Outgoing request breadcrumbs: a Telegram Bot API URL carries the bot token in its path
  beforeBreadcrumb: (breadcrumb) => scrubServerBreadcrumb(breadcrumb),
});
