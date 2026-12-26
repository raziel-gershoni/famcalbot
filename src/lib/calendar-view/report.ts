/**
 * The calendar home's and the visitor's zmanim screen's report of something that went wrong in the browser: error-capture's one
 * console line and Sentry, loaded on the first report so neither screen's graph holds a server module (@sentry/nextjs reaches
 * OpenTelemetry and Prisma's instrumentation). Client-safe.
 */
export function reportToSentry(error: unknown, context: string, extra: Record<string, unknown>): void {
  import('@/src/lib/error-capture')
    .then((m) => m.captureError(error, context, extra, 'warning'))
    .catch((err: unknown) => console.error(`[${context}] The report could not be sent:`, err, error, extra));
}
