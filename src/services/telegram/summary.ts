/**
 * Telegram summary generation and delivery functions
 */

import { getUserByIdentifier, getAllUsers, getWhatsAppChatId, whatsAppAddressKind } from '../user-service';
import { getCalendarAssignmentsForUser } from '../calendar-provider';
import { DEFAULT_ON_DEMAND_READ, googleGapError, readDigestDay, type DigestEvents, type DigestRead } from '../calendar-read/digest';
import type { DayKey, SourceName } from '../calendar-read/types';

/**
 * How a summary reads its day: the user, their resolved calendar ids, their timezone,
 * the summary day (prepareSummaryForUser decides it), the run's mode and deadline, and the
 * sources to read (the outage run: FamCal only; unset: every one that applies).
 */
export type SummaryFetch = (
  user: UserConfig,
  calendarIds: string[],
  timezone: string,
  day: DayKey,
  read?: DigestRead,
  sources?: readonly SourceName[]
) => Promise<DigestEvents>;

/** The outage run's sources: Google failed this summary twice, FamCal is still read. */
const FAMCAL_ONLY: readonly SourceName[] = Object.freeze(['famcal']);

// The summaries' day read (calendar home spec §3.1): the summary day through the shared
// reader, with the run's mode and deadline (on demand unless the caller says otherwise).
// Its Google failures come back as GOOGLE_TOKEN_EXPIRED, GOOGLE_INSUFFICIENT_SCOPES or
// GOOGLE_FETCH_FAILED. One read serves today and tomorrow, on demand and scheduled alike:
// the day comes with `day`, the mode with `read`.
export const readSummaryDay: SummaryFetch = (user, calendarIds, tz, day, read = DEFAULT_ON_DEMAND_READ, sources) =>
  readDigestDay(user, day, tz, calendarIds, read, sources);
import { generateSummary, SummaryUserContext, formatDateHeader } from '../claude';
import { CalendarEvent, UserConfig, CalendarAssignment } from '../../types';
import { getMessagingService as getMessagingServiceByPlatform, MessagingPlatform, MessageFormat } from '../messaging';
import type { StreamMessageHandle } from '../messaging/types';
import { getCalendarsByLabel, getPrimaryCalendar, getSpouseInfo } from '../../utils/calendar-helpers';
import { isReminderEvent } from '../../utils/event-formatter';
import { addDigestReminders } from '../native-reminders/open-reminders';
import { buildUrl } from '../../config/urls';
import { SHARE_STORY_LABELS, TELEGRAM_CTA_LABELS, getLabel } from '../../config/labels';
import { REDIS_KEYS } from '../../config/redis-keys';
import { executeCommand } from './command-pipeline';
import { getBotMessage, getBotMessages } from '../../lib/bot-messages';
import { answerGoogleReadError } from './google-read-errors';
import { trackActivityAsync } from '../analytics-service';
import { checkFeatureAccess, incrementUsage } from '../subscription-service';
import { SCHEDULED_READ, SCHEDULED_RETRY_READ } from '../calendar-read/digest';
import { captureError, captureWarning } from '../../lib/error-capture';
import { callerForLog, waMessageForLog } from '../../lib/log-safe';
import { getMessagingService } from './bot';
import { whatsAppDirect } from '../messaging/whatsapp-window';
import { whatsAppCountryBlocked } from '../messaging/whatsapp-country-block';
import { noteWhatsAppSent, noteWhatsAppSummarySent, whatsAppSummariesPaused } from '../messaging/whatsapp-undelivered';
import { sendVoiceMessage, type VoiceMessageOptions } from './voice';
import { isPaused } from '../zmanim/pause';
import { fastTimesFor } from '../zmanim/reminder-clock';
import { fastNoteOf } from '../zmanim/fast-note';
import { denyOverTextLimit } from './text-limit';
import { liveGoogleChoices } from '../../lib/google-state';
import { deliveryPlatformFor, type DeliveryPlatform } from '../../lib/delivery-platform';
import { canReachByPush } from '../web-push/reach';
import { buildBriefingBody } from '../web-push/briefing-line';
import { appPageUrl } from '../../lib/web-session';
import { normalizeLocale } from '../../utils/locale';

/**
 * Categorize events by ownership for a specific user
 */
export function categorizeEvents(
  events: CalendarEvent[],
  user: UserConfig,
  // Resolved assignments. Defaults to the user's Google choices (liveGoogleChoices) for
  // backwards compatibility; callers must pass the result of getCalendarAssignmentsForUser(),
  // or every FamCal event lands in `otherEvents`.
  assignments?: CalendarAssignment[]
) {
  const resolved = assignments ?? liveGoogleChoices(user);
  const ownCalendars = getCalendarsByLabel(resolved, 'yours');
  const spouseCalendars = getCalendarsByLabel(resolved, 'spouse');

  // A reminder goes by whose it is, not by its calendar: the viewer's own (set by them
  // or for them) are theirs, the partner's go to the partner. Never to otherEvents,
  // which feeds the kid-name follow-up.
  const isOwn = (e: CalendarEvent) =>
    isReminderEvent(e) ? e.reminder?.ownerIsViewer !== false : ownCalendars.includes(e.calendarId);
  const isSpouse = (e: CalendarEvent) =>
    isReminderEvent(e) ? e.reminder?.ownerIsViewer === false : spouseCalendars.includes(e.calendarId);

  return {
    userEvents: events.filter(isOwn),
    spouseEvents: events.filter(isSpouse),
    otherEvents: events.filter(e => !isOwn(e) && !isSpouse(e)),
  };
}

/**
 * Shared summary preparation logic - used by both user-invoked and scheduled flows
 */
interface PreparedSummary {
  summary: string;
  dateHeader: string;
  otherEvents: CalendarEvent[];
  /** Google needs reconnecting and the summary kept FamCal's events: the caller adds the reconnect line. */
  googleReconnect?: 'token' | 'scopes';
}

/**
 * Stages the streaming draft can be in. Caller wires this to localized
 * placeholder text and pushes via streamHandle.pushDelta.
 */
type StreamStage = 'fetchingCalendar' | 'lookingAhead' | 'fetchingWeather' | 'composing';

/**
 * One user's summary day, read: the day (the caller's, else the user's local date, plus one calendar day for tomorrow),
 * the day through `fetchFunction` (FamCal only in the outage run), shaped to the day, with the built-in calendar's
 * reminders added: done ones leave the day, past-due ones are marked open, and older open ones join after the day's own
 * (shaping would drop them). Anyone else's events pass through as they are. The AI summary (prepareSummaryForUser) and
 * the browser notification's line (sendBriefingPush) both read their day here, so the two never disagree about what is
 * on it. `gap` is the Google half the read lacks (unreachable on demand, or a reconnect), unset in the outage run.
 */
async function readSummaryEvents(
  user: UserConfig,
  fetchFunction: SummaryFetch,
  summaryDate: Date | undefined,
  opts: { day?: DayKey; read?: DigestRead; googleUnavailable?: boolean } | undefined,
  userTimezone: string,
  calendarIds: string[]
): Promise<{ day: DayKey; googleOut: boolean; gap: DigestEvents['googleGap']; events: CalendarEvent[]; openRemindersMore: number }> {
  const { localDate, nextDate, shapeEventsForDay } = await import('../../utils/day-events');
  const today = localDate(new Date(), userTimezone);
  const day = opts?.day ?? (summaryDate ? nextDate(today) : today);
  // The outage run: Google failed this summary twice, so the day is read from FamCal only. Only
  // a user with a Google token reads Google (sourcesFor), so no other user is affected.
  const googleOut = opts?.googleUnavailable === true && !!user.googleRefreshToken;
  const fetched = await fetchFunction(user, calendarIds, userTimezone, day, opts?.read, googleOut ? FAMCAL_ONLY : undefined);
  // The read kept FamCal without Google's half: unreachable on demand, or a reconnect
  const gap = googleOut ? undefined : fetched.googleGap;
  const dayEvents = shapeEventsForDay(fetched, day, userTimezone);
  const { events, moreCount: openRemindersMore } = await addDigestReminders(user, dayEvents, day, userTimezone);
  return { day, googleOut, gap, events, openRemindersMore };
}

/**
 * The fast's times for the summary of `day` (spec 2026-12-20-fast-times): the person's clock (fastTimesFor), the bot's words
 * (bot.fastTimes, fast-note.ts). `{}` on a day with no fast or no place (fastTimesFor logs which), so the context is as before.
 */
async function fastNoteFor(user: Parameters<typeof fastTimesFor>[0] & { language?: string | null }, zone: string, day: string, daily: boolean): Promise<Pick<SummaryUserContext, 'fastNote'>> {
  const fast = await fastTimesFor(user, zone, day);
  const note = fast ? fastNoteOf(fast, zone, daily) : null;
  if (!note) return {};
  console.log(`[fast-times] user ${user.id}: ${fast?.kind} ${note.key} in the ${daily ? 'daily' : 'tomorrow'} summary`);
  return { fastNote: await getBotMessage(user.language || 'en', `fastTimes.${note.key}`, note.params) };
}

/**
 * Builds one user's summary. `summaryDate` is the tomorrow flag (set: tomorrow). `opts`
 * comes from the callers (calendar home spec §3.1):
 * - `day`: the summary day. Unset, it is today's rule: the user's local date, plus one
 *   calendar day for tomorrow. The scheduled retry passes the first attempt's day, so a
 *   retry that crosses midnight still reads, shapes and dates that day (A-7).
 * - `read`: the run's mode and deadline, handed to the read.
 * - `googleUnavailable`: the outage run, after Google failed the first attempt and the
 *   retry. The day and the week block are read from FamCal only ("Google as a connection"
 *   spec §4); the prompt is told why, and the outage line goes under the summary. A user
 *   without a Google token never gets here, and is left as is.
 * An on-demand read that kept FamCal while Google was unreachable is told and noted the same
 * way; one that kept FamCal while Google needs reconnecting returns googleReconnect.
 */
export async function prepareSummaryForUser(
  user: UserConfig,
  fetchFunction: SummaryFetch,
  summaryDate: Date | undefined,
  modelId?: string,
  onTextDelta?: (delta: string, accumulated: string) => void | Promise<void>,
  onStageChange?: (stage: StreamStage) => void,
  opts?: { day?: DayKey; read?: DigestRead; googleUnavailable?: boolean }
): Promise<PreparedSummary> {
  const t0 = Date.now();

  // Resolve user's timezone early for consistent use throughout
  const tTimezone = Date.now();
  const { resolveUserTimezone } = await import('../../lib/timezone');
  const userTimezone = await resolveUserTimezone(user);
  const timezoneMs = Date.now() - tTimezone;

  // Resolve the user's calendars through the provider. Reading
  // user.calendarAssignments directly would hand a NATIVE user an empty list -
  // that column is the Google-only JSON and is never populated for them - and
  // the native provider short-circuits to [] on an empty calendar list, so the
  // whole summary would come back with no events.
  const assignments = await getCalendarAssignmentsForUser(user);
  const allCalendarIds = assignments.map(a => a.calendarId);

  // Fetch calendar events with user's timezone. Google returns every event that
  // overlaps the day, so keep only what belongs to it: last night's 22:00-02:00 party
  // is dropped, and an event crossing the day's edges is marked for the prompt.
  //
  // The summary day is decided once, before the read: the user's local date, plus one
  // calendar day for tomorrow (not 24 hours, which lands on the wrong day around a DST
  // change). The prompt and the date header get noon of that day.
  onStageChange?.('fetchingCalendar');
  const tCalendar = Date.now();
  const { wallTimeToInstant } = await import('../../utils/wall-time');
  const { day, googleOut, gap, events, openRemindersMore } = await readSummaryEvents(user, fetchFunction, summaryDate, opts, userTimezone, allCalendarIds);
  const dayNoon = wallTimeToInstant(`${day}T12:00`, userTimezone);
  const googleMissing = googleOut || gap === 'unavailable';
  const googleReconnect = gap === 'token' || gap === 'scopes' ? gap : undefined;
  const calendarMs = Date.now() - tCalendar;

  // Categorize events by ownership
  const tCategorize = Date.now();
  const categorized = categorizeEvents(events, user, assignments);
  const categorizeMs = Date.now() - tCategorize;

  // Extract primary calendar ID
  const primaryCalendar = getPrimaryCalendar(assignments) || '';

  // Get spouse info from the resolved calendars: a NATIVE user's partner is named there
  const spouseInfo = getSpouseInfo(user, assignments);

  // Build user context for summary generation
  const userContext: SummaryUserContext = {
    culture: user.culture,
    globalRules: user.globalRules,
    calendarAssignments: assignments,
    openRemindersMore,
    // The daily summary (not tomorrow's) names this week's parasha.
    daily: !summaryDate,
    // Only when Google's events are missing, so every other prompt stays as it is (A-19).
    ...(googleMissing ? { googleUnavailable: true } : {}),
    // A fast day's times beside the fast's name (spec 2026-12-20-fast-times); only then, so every other prompt is unchanged.
    ...(user.culture === 'jewish' ? await fastNoteFor(user, userTimezone, day, !summaryDate) : {}),
  };

  // Fetch week lookahead if enabled for tomorrow summary. The outage run reads its FamCal
  // half only, as the day.
  let weekLookaheadText: string | undefined;
  let lookaheadMs = 0;
  let weekAheadFailed = false;
  if (summaryDate && user.includeLookaheadInTomorrow) {
    onStageChange?.('lookingAhead');
    const tLookahead = Date.now();
    try {
      const { getWeekLookahead, formatTomorrowLookahead } = await import('../week-lookahead');
      // From the same summary day, not now+24h, which is a day off on a DST eve.
      const lookahead = await getWeekLookahead(user, assignments, dayNoon, opts?.read, googleOut ? { sources: FAMCAL_ONLY } : undefined);

      if (lookahead.events.length > 0) {
        weekLookaheadText = formatTomorrowLookahead(lookahead);
      }
    } catch (error) {
      console.error('Failed to fetch week lookahead:', error);
      captureError(error, 'summary-week-lookahead', { user_id: user.id }, 'warning');
      weekAheadFailed = true;
    }
    lookaheadMs = Date.now() - tLookahead;
  }

  // generateSummary internally does (1) weather fetch, then (2) prompt build,
  // then (3) AI streaming. Show 'fetchingWeather' before entering; pass the
  // stage callback through so generateSummary can flip to 'composing' as soon
  // as weather lands. The first streamed token then replaces the placeholder.
  if (user.weatherEnabled && user.location) {
    onStageChange?.('fetchingWeather');
  } else {
    onStageChange?.('composing');
  }
  const tAI = Date.now();
  const generated = await generateSummary(
    categorized.userEvents,
    categorized.spouseEvents,
    categorized.otherEvents,
    user.name,
    user.englishName,
    user.gender,
    spouseInfo?.name,
    spouseInfo?.englishName,
    spouseInfo?.gender,
    primaryCalendar,
    dayNoon,
    user.isAdmin,
    modelId,
    user.location,
    user.language,
    userContext,
    user.weatherEnabled,
    weekLookaheadText,
    userTimezone,
    onTextDelta,
    onStageChange ? () => onStageChange('composing') : undefined
  );
  const aiMs = Date.now() - tAI;

  // A summary without Google's events says so under it. deliverSummary sends this text and
  // voices it, so the line reaches both (A-32). An empty answer stays empty, so
  // deliverSummary still answers it with "could not generate".
  // A failed week block is told the same way: a short note under the text, never a silent gap.
  let summary = generated;
  if ((googleMissing || weekAheadFailed) && generated.trim() !== '') {
    const t = await getBotMessages(user.language || 'en');
    if (googleMissing) summary = `${summary}\n\n<i>${t.errors.googleOutageNote}</i>`;
    if (weekAheadFailed) summary = `${summary}\n\n<i>${t.errors.weekAheadNote}</i>`;
  }

  // Generate date header for voice-only delivery
  const dateHeader = formatDateHeader(
    dayNoon,
    user.language,
    user.culture,
    userTimezone
  );

  const totalMs = Date.now() - t0;
  console.log(`[Summary Timing] user=${user.id} type=${summaryDate ? 'tomorrow' : 'today'} total=${totalMs}ms timezone=${timezoneMs}ms calendar=${calendarMs}ms categorize=${categorizeMs}ms lookahead=${lookaheadMs}ms ai=${aiMs}ms`);

  return { summary, dateHeader, otherEvents: categorized.otherEvents, ...(googleReconnect ? { googleReconnect } : {}) };
}

/**
 * Generic function to send summary to a specific user
 * Supports both Telegram (progress messages, inline keyboards) and WhatsApp (simple text)
 */
export async function sendSummaryToUser(
  chatId: number | string,
  fetchFunction: SummaryFetch,
  summaryDate: Date | undefined,
  errorKey: string,
  modelId?: string,
  platform: MessagingPlatform = MessagingPlatform.TELEGRAM,
  streamHandle?: StreamMessageHandle,
  /**
   * `scheduled`: the cron pass runs this for a WhatsApp-only person whose window is open, in place of the template. Unlike
   * a tap (the person's own action, answered every time), its Google reconnect text goes once per outage on WhatsApp
   * (User.googleReconnectWaNotifiedAt, as sendReconnectNotice's template does), and its summary is counted until it is
   * delivered (whatsapp-undelivered.ts).
   */
  options: { scheduled?: boolean } = {}
): Promise<boolean> {
  // Platform-agnostic user lookup
  const user = await getUserByIdentifier(chatId);
  if (!user) {
    console.error(`User not found for ${typeof chatId === 'number' ? `Telegram chat ${callerForLog(chatId, MessagingPlatform.TELEGRAM)}` : 'a WhatsApp chat'}`);
    return false;
  }

  // Get the correct messaging service for this platform
  const messagingService = platform === MessagingPlatform.TELEGRAM
    ? getMessagingService()
    : getMessagingServiceByPlatform(platform);

  const userLanguage = user.language || 'en';

  trackActivityAsync(user.id, 'text_summary_requested', {
    summary_type: summaryDate ? 'tomorrow' : 'today',
    language: userLanguage,
    calendar_count: liveGoogleChoices(user).length,
  });

  // Check feature access for text summaries
  if (await denyOverTextLimit(user, chatId, messagingService, userLanguage, streamHandle)) return false;

  // The answer to Google's failure: for a scheduled WhatsApp send, the dead-token and missing-permissions texts go once per
  // outage (the admin warning and the log line go every time). The mark is set only after the text went out.
  const answerGoogleError = async (error: Error, withDraft?: StreamMessageHandle): Promise<boolean> => {
    const reconnect = error.message === 'GOOGLE_TOKEN_EXPIRED' || error.message === 'GOOGLE_INSUFFICIENT_SCOPES';
    if (!(options.scheduled && platform === MessagingPlatform.WHATSAPP && reconnect)) {
      return answerGoogleReadError(error, { chatId, user, userLanguage, messagingService, streamHandle: withDraft });
    }
    const already = Boolean(user.googleReconnectWaNotifiedAt);
    if (already) console.log(`[Summary] user ${user.id}: Google reconnect text already sent on WhatsApp for this outage; not sent again`);
    const answered = await answerGoogleReadError(error, { chatId, user, userLanguage, messagingService, streamHandle: withDraft, skipReconnectText: already });
    if (!already) await markWhatsAppReconnectNoticeSent(user);
    return answered;
  };

  // False when the model's summary was empty and the user got the "could not generate" reply instead, or no chat took it.
  let delivered = true;
  const ran = await executeCommand({
    chatId,
    language: userLanguage,
    messagingService,
    errorKey,
    userId: user.id,
    commandName: 'Summary Generation',
    // The account's id, never the chat id: a WhatsApp chat's id is the person's number, and this goes to Sentry and the admin
    context: `User: ${user.id}, Date: ${summaryDate ? summaryDate.toISOString() : 'today'}`,
    streamHandle,
    operation: async () => {
      const onTextDelta = streamHandle
        ? (_delta: string, accumulated: string) => streamHandle.pushDelta(accumulated)
        : undefined;
      let onStageChange: ((stage: StreamStage) => void) | undefined;
      if (streamHandle) {
        const stageMessages = await getBotMessages(userLanguage);
        onStageChange = (stage: StreamStage) => {
          const text = stageMessages.streaming?.[stage];
          if (text) streamHandle.pushStage(text);
        };
      }
      return prepareSummaryForUser(user, fetchFunction, summaryDate, modelId, onTextDelta, onStageChange, {
        read: DEFAULT_ON_DEMAND_READ,
      });
    },
    onSuccess: async (result) => {
      delivered = await deliverSummary({
        chatId,
        summary: result.summary,
        user,
        platform: platform === MessagingPlatform.TELEGRAM ? 'telegram' : 'whatsapp',
        dateHeader: result.dateHeader,
        otherEvents: result.otherEvents,
        streamHandle,
        summaryDate,
        scheduled: options.scheduled,
      });
      // The summary kept FamCal while Google needs reconnecting: then the reconnect text. On its own: the summary is out
      if (result.googleReconnect) {
        try {
          await answerGoogleError(googleGapError(result.googleReconnect));
        } catch (error) {
          console.error(`[Summary] user ${user.id}: the reconnect text after the summary failed:`, error);
          captureError(error, 'summary-reconnect-text', { user_id: user.id }, 'warning');
        }
      }
    },
    onError: error => answerGoogleError(error, streamHandle),
  });
  return ran && delivered;
}

/** prepareSummaryForUser's last argument (spec §3.1): the summary day, the read, the outage flag. */
type SummaryRunOptions = NonNullable<Parameters<typeof prepareSummaryForUser>[6]>;

/** The digest adapters' outage error (spec §3.1): Google couldn't be read for `day`, the read's first day. */
function isGoogleFetchFailed(error: unknown): error is Error & { day?: SummaryRunOptions['day'] } {
  return error instanceof Error && error.message === 'GOOGLE_FETCH_FAILED';
}

/** C5: the scheduled retry runs this long after the batch's first Google failure. */
const SCHEDULED_RETRY_AFTER_MS = 30_000;

const realSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
let scheduledRetrySleep: (ms: number) => Promise<void> = realSleep;

/** Smoke scripts only: replaces the wait before the scheduled retry; null puts the real one back. */
export function __setScheduledRetrySleepForTests(sleep: ((ms: number) => Promise<void>) | null): void {
  scheduledRetrySleep = sleep ?? realSleep;
}

/** How many users a batch handles at once (Telegram, Anthropic and Neon take this easily). */
const SUMMARY_CONCURRENCY = 4;
let summaryConcurrency = SUMMARY_CONCURRENCY;

/** Smoke scripts only: a timeline check that reads one user after another sets 1; null puts the real limit back. */
export function __setSummaryConcurrencyForTests(limit: number | null): void {
  summaryConcurrency = limit ?? SUMMARY_CONCURRENCY;
}

/**
 * Runs fn over items, `limit` at a time, starting them in order. One that throws does not
 * stop the rest; the first error is thrown once all are done, as the sequential loop's
 * throw reached the batch's own catch.
 */
async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | null = null;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      try {
        await fn(item);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure) throw (failure as { error: unknown }).error;
}

/** Result counts from batch summary delivery */
export interface SummaryBatchResult {
  processed: number;
  skippedHour: number;
  skippedDay: number;
  skippedDedup: number;
  /** Left out because the person's Shabbat and Yom Tov pause holds now (zmanim/pause.ts). */
  skippedPause: number;
}

/**
 * The once-per-outage mark (User.googleReconnectWaNotifiedAt): this run's copy of the row, so the same user's retry in this
 * run sends nothing more, and the database. A failed write is logged and reported and never hides the admin warning.
 */
async function markWhatsAppReconnectNoticeSent(user: UserConfig): Promise<void> {
  const at = new Date();
  user.googleReconnectWaNotifiedAt = at;
  try {
    const { markReconnectNoticeSentOnWhatsApp } = await import('../google-reconnect-mark');
    await markReconnectNoticeSentOnWhatsApp(user.id, at);
  } catch (markError) {
    console.error(`Failed to mark the WhatsApp reconnect notice sent for user ${user.id}:`, markError);
    captureError(markError, 'summary-reconnect-mark', { user_id: user.id }, 'warning');
  }
}

/**
 * The token text, or the missing-permissions text for 'scopes', with the refresh button
 * (Telegram), or the reconnect template (WhatsApp, once per outage),
 * and an admin warning: after a scheduled summary that failed on a dead token, or one that
 * went out with FamCal's events while Google needs reconnecting ("Google as a connection"
 * spec §4 Summaries). A failed send is logged and reported; it never fails the batch.
 */
async function sendReconnectNotice(user: UserConfig, platform: DeliveryPlatform, reason: 'token' | 'scopes'): Promise<void> {
  const messagingService = getMessagingService();
  const t = await getBotMessages(user.language || 'en');
  const refreshUrl = buildUrl(`/refresh-token?user_id=${user.telegramId ?? user.id}`);
  // The same texts as on demand (answerGoogleReadError): missing permissions are not a dead token.
  const copy = reason === 'scopes' ? t.insufficientScopes : t.tokenExpired;
  const noticeMessage = `${copy.title}\n\n${copy.message}`;

  try {
    if ((platform === 'telegram' || platform === 'all') && user.telegramId) {
      await messagingService.sendMessage(user.telegramId, noticeMessage, {
        format: MessageFormat.HTML,
        replyMarkup: {
          inline_keyboard: [[
            { text: t.buttons.refreshGoogle, web_app: { url: refreshUrl } }
          ]]
        }
      });
    }
    // WhatsApp hears once per outage: a person who blocks or reports the business number lowers its quality rating
    // (User.googleReconnectWaNotifiedAt, set after the send below, cleared by every write that saves a Google token).
    // The mark is read from the row the pass already loaded. It is set only when the send went out: a failure above or
    // here leaves it unset, so the next pass tries again.
    const waChatId = (platform === 'whatsapp' || platform === 'all') ? getWhatsAppChatId(user) : null;
    if (waChatId) {
      if (user.googleReconnectWaNotifiedAt) {
        console.log(`[Summary] user ${user.id}: Google reconnect notice already sent on WhatsApp for this outage; not sent again`);
      } else {
        const whatsappService = getMessagingServiceByPlatform(MessagingPlatform.WHATSAPP);
        const { buildWhatsAppTemplate } = await import('../messaging/whatsapp-template');
        const template = buildWhatsAppTemplate(user.language || 'en');
        await noteWhatsAppSent(user.id, await whatsappService.sendMessage(waChatId, '', { whatsappTemplate: template }));
        await markWhatsAppReconnectNoticeSent(user);
      }
    }
  } catch (msgError) {
    console.error(`Failed to send token expired message to user ${user.id}:`, msgError);
    captureError(msgError, 'summary-token-expired-notify', { user_id: user.id }, 'warning');
  }

  const { notifyAdminWarning } = await import('../../utils/error-notifier');
  await notifyAdminWarning(
    reason === 'scopes' ? 'Insufficient Scopes' : 'Token Expired',
    reason === 'scopes'
      ? 'Has a Google token with insufficient scopes; their summary went out with FamCal only'
      : 'Needs to refresh their Google Calendar token',
    { userId: user.id, name: user.name }
  );
}

/** Where a scheduled summary goes: a chat (deliveryPlatformFor), or, for an account with no chat, its browsers. */
type BatchPlatform = DeliveryPlatform | 'push';

/**
 * What one account's browser briefing came to: 'sent' (a device took it), 'empty' (nothing on the day, so nothing sent),
 * 'off' (the person turned text summaries off), 'none' (no device took it and none is worth retrying: they are gone or
 * refused), 'retry' (no device took it and a push service said to try again).
 */
type BriefingOutcome = 'sent' | 'empty' | 'off' | 'none' | 'retry';

/**
 * A no-chat account's briefing as a notification in its browsers (web push spec §3.5). The caller has already asked the
 * pause and the hour/days/dedup filters, as for a chat. It reads the day through readSummaryEvents, as the AI summary
 * does, and sends one short line built from it (buildBriefingBody): no model call, no usage counted against the plan,
 * no voice. A day with nothing on it sends nothing and says so in one log line. Google's half missing from the read is
 * logged and the line is FamCal's items; the dead-token notice is not pushed (the copy-to-Google message and the home's
 * banner tell the person). A failed read throws, for the caller's Google retry and failure handling, as for a chat.
 */
async function sendBriefingPush(
  user: UserConfig,
  fetchFunction: SummaryFetch,
  summaryDate: Date | undefined,
  runOptions: SummaryRunOptions
): Promise<BriefingOutcome> {
  const which = summaryDate ? 'tomorrow' : 'today';
  if (user.textSummaryEnabled === false) {
    console.log(`[push-briefing] skipped user ${user.id}: text summaries are off`);
    return 'off';
  }
  const { resolveUserTimezone } = await import('../../lib/timezone');
  const timezone = await resolveUserTimezone(user);
  const assignments = await getCalendarAssignmentsForUser(user);
  const { events, googleOut, gap } = await readSummaryEvents(user, fetchFunction, summaryDate, runOptions, timezone, assignments.map(a => a.calendarId));
  if (googleOut || gap) console.log(`[push-briefing] user ${user.id}: Google's events are missing from the ${which} read (${googleOut ? 'outage' : gap}); the line has FamCal's items`);

  const line = await buildBriefingBody(events, timezone, user.language);
  if (!line) {
    console.log(`[push-briefing] skipped user ${user.id}: nothing on ${which}`);
    return 'empty';
  }
  const language = normalizeLocale(user.language);
  const { sendWebPush } = await import('../web-push/send');
  const result = await sendWebPush(user, {
    kind: 'briefing',
    title: await getBotMessage(language, summaryDate ? 'push.briefingTomorrow' : 'push.briefingToday'),
    body: line.body,
    url: appPageUrl(language, 'dashboard', user.id),
    // The next briefing of the same day replaces a waiting one on the device
    tag: summaryDate ? 'briefing-tomorrow' : 'briefing-today',
    lang: language,
  });
  if (result.sent > 0) return 'sent';
  if (result.retriable) {
    console.log(`[push-briefing] user ${user.id}: no device took the ${which} briefing and a push service asked to try again; not marked sent`);
    return 'retry';
  }
  return 'none';
}

/**
 * Generic function to send summary to all users
 */
async function sendSummaryToAll(
  fetchFunction: SummaryFetch,
  summaryDate: Date | undefined,
  options?: { filterByHour?: boolean }
): Promise<SummaryBatchResult> {
  const result: SummaryBatchResult = { processed: 0, skippedHour: 0, skippedDay: 0, skippedDedup: 0, skippedPause: 0 };
  // When the batch chose its users. The scheduled retry's summaries are marked sent under
  // this local date, the date the batch chose them for, also when they go out past midnight.
  const batchStartedAt = new Date();

  try {
    // Skip users Telegram refuses to deliver to. Without this a blocked user is
    // retried on every run forever, failing three sends and paging an admin each time.
    const allUsers = (await getAllUsers()).filter(u => !u.suspendedAt && !u.unreachableSince);
    if (allUsers.length === 0) {
      console.error('No users configured');
      return result;
    }

    // One-line WA cohort visibility — useful when only some users seem to receive WA.
    // Lists every user whose platform is whatsapp/all and the kind of address they'd be sent to (never the number).
    const waCohort = allUsers.filter(u => {
      const p = deliveryPlatformFor(u);
      return p === 'whatsapp' || p === 'all';
    });
    const waCohortSummary = waCohort.map(u => `${u.id}:${deliveryPlatformFor(u)}:${whatsAppAddressKind(u)}`).join(', ');
    console.log(`[Summary] WA cohort (${waCohort.length}/${allUsers.length} users): ${waCohortSummary || '<empty>'}`);

    // Filter by preferred hour if requested (hourly cron mode)
    let users = allUsers;
    if (options?.filterByHour) {
      const { filterUsersForSummary } = await import('../../lib/summary-scheduling');
      const summaryType = summaryDate ? 'tomorrow' : 'daily';
      const filtered = await filterUsersForSummary(allUsers, summaryType);
      users = filtered.eligible;
      result.skippedHour = filtered.skippedHour;
      result.skippedDay = filtered.skippedDay;
      result.skippedDedup = filtered.skippedDedup;

      console.log(`[Summary] Hourly filter: ${users.length} eligible, ${filtered.skippedHour} skipped (hour), ${filtered.skippedDay} skipped (day), ${filtered.skippedDedup} skipped (dedup)`);
    }

    // C5 (spec §3.1 step 6): a user whose Google read fails is set aside here and retried
    // after the loop, so the rest of the batch never waits on Google.
    const googleRetries: { user: UserConfig; platform: BatchPlatform; day: SummaryRunOptions['day'] }[] = [];
    let firstGoogleFailureAt = 0;

    // One user's summary, prepared and delivered, then counted and marked sent: the same
    // on the first attempt, the retry and the outage run. `markedFor` dates the dedup mark
    // (the retry passes the batch's start); unset, it is the time of the mark, as before.
    const deliverToUser = async (user: UserConfig, platform: BatchPlatform, runOptions: SummaryRunOptions, markedFor?: Date) => {
      const tUser = Date.now();
      const waButtonPayload = summaryDate ? 'summary tmrw' : 'summary';
      // Counted as processed, and given the dedup mark: every delivery, except that a browser briefing counts only when a
      // device took it, and is left unmarked when none did and a push service said to try again (as a failed chat send is);
      // a summary nobody would get is marked and not counted
      let delivered = true;
      let marked = true;
      if (platform === 'push') {
        const outcome = await sendBriefingPush(user, fetchFunction, summaryDate, runOptions);
        delivered = outcome === 'sent';
        marked = outcome !== 'retry';
      } else if (isWhatsAppOnlyDelivery(user, platform)) {
        // While the person's 24-hour window is open, what a tap on the template's button runs: the summary itself, its
        // voice note and the Telegram button (made and counted there). Otherwise only the tap-to-open template goes out,
        // and the tap makes the summary (and counts it): making it here as well would be paid for twice. The tap also
        // tells of a Google connection to renew.
        const waChatId = getWhatsAppChatId(user);
        if (!(await wantsSummary(user))) {
          console.log(`[Summary] WA template skipped for user ${user.id}: the text summary is off and the voice summary is off or not in the plan`);
          delivered = false;
        } else if (waChatId && (await whatsAppDirect(user.id, waButtonPayload))) {
          delivered = await (summaryDate ? sendTomorrowSummaryToUser : sendDailySummaryToUser)(waChatId, MessagingPlatform.WHATSAPP, undefined, { scheduled: true });
        } else {
          await sendWhatsAppSummaryTemplate(user, waButtonPayload);
        }
      } else if (!(await mayWantSummary(user))) {
        // Nothing of it would go out, so the model writes none. A dead Google connection is still told: this pass is what
        // tells it in the chat, so the day is read for a person with Google calendars (a failed read throws, as below).
        console.log(`[Summary] user ${user.id}: the text summary is off and the voice summary is off or not in the plan; none is written`);
        delivered = false;
        if (liveGoogleChoices(user).length > 0) {
          const { resolveUserTimezone } = await import('../../lib/timezone');
          const assignments = await getCalendarAssignmentsForUser(user);
          const { gap } = await readSummaryEvents(user, fetchFunction, summaryDate, runOptions, await resolveUserTimezone(user), assignments.map(a => a.calendarId));
          if (gap === 'token' || gap === 'scopes') await sendReconnectNotice(user, platform, gap);
        }
      } else {
        const { summary, dateHeader, otherEvents, googleReconnect } = await prepareSummaryForUser(
          user, fetchFunction, summaryDate, undefined, undefined, undefined, runOptions
        );

        // Use telegramId for TG delivery, whatsappPhone for WA, or user.id as fallback
        const deliveryChatId = user.telegramId ?? getWhatsAppChatId(user) ?? user.id;
        // On both apps, WhatsApp gets the summary's text itself while the person's window is open, not the template
        const waDirect = platform === 'all' && (await whatsAppDirect(user.id, waButtonPayload));
        await deliverSummary({
          chatId: deliveryChatId,
          summary,
          user,
          platform,
          dateHeader,
          waButtonPayload: waDirect ? undefined : waButtonPayload,
          waDirect,
          otherEvents,
          summaryDate,
          scheduled: true,
        });
        // The summary kept FamCal while Google needs reconnecting: the reconnect line and button follow
        if (googleReconnect) await sendReconnectNotice(user, platform, googleReconnect);
      }

      console.log(`[Batch Summary] user=${user.id} platform=${platform} total=${Date.now() - tUser}ms`);
      if (delivered) result.processed++;

      // Mark as sent for dedup. On its own: a mark that failed is not a summary that failed
      if (marked && options?.filterByHour) {
        try {
          const { markSummarySent } = await import('../../lib/summary-scheduling');
          const { resolveUserTimezone } = await import('../../lib/timezone');
          const tz = await resolveUserTimezone(user);
          await markSummarySent(user.id, summaryDate ? 'tomorrow' : 'daily', tz, markedFor);
        } catch (error) {
          console.error(`[Summary] user ${user.id}: the "sent today" mark could not be written; the summary itself did not fail:`, error);
          captureError(error, 'summary-sent-mark', { user_id: user.id }, 'warning');
        }
      }
    };

    // A failed summary: logged, and a dead token gets the token text with the refresh
    // button. No dedup mark.
    const reportFailure = async (user: UserConfig, platform: BatchPlatform, error: unknown) => {
      console.error(`Failed to send summary to user ${user.id}:`, error);
      captureError(error, 'summary-batch-user', { user_id: user.id });

      if (error instanceof Error && error.message === 'GOOGLE_TOKEN_EXPIRED') {
        // A browser briefing has no refresh button to send: the copy-to-Google message and the home's banner tell the person
        if (platform === 'push') console.log(`[Summary] user ${user.id}: Google token expired; no reconnect notice for a browser briefing`);
        else await sendReconnectNotice(user, platform, 'token');
      }
    };

    // The one retry: on the first attempt's day, with the retry's deadline for the day
    // read and the week block. Only a second outage sends the summary without Google,
    // with the outage guideline and line; it counts as sent. Anything else it throws is
    // the caller's to report. Every summary it sends is marked for the batch's date.
    const retryOnce = async (user: UserConfig, platform: BatchPlatform, day: SummaryRunOptions['day']) => {
      const retry: SummaryRunOptions = { day, read: SCHEDULED_RETRY_READ };
      try {
        await deliverToUser(user, platform, retry, batchStartedAt);
      } catch (error) {
        if (!isGoogleFetchFailed(error)) throw error;
        captureError(error, 'summary-google-outage', { user_id: user.id }, 'warning');
        await deliverToUser(user, platform, { ...retry, googleUnavailable: true }, batchStartedAt);
      }
    };

    // Shabbat and Yom Tov (the pause): nothing is made or sent to this person now, in text, voice or weather. No
    // dedup mark is written, and the summary is not sent later: the next hourly run is for the next preferred hour.
    const paused = async (user: UserConfig): Promise<boolean> => {
      if (!(await isPaused(user, new Date(), `${summaryDate ? 'tomorrow' : 'daily'} summary`))) return false;
      result.skippedPause++;
      return true;
    };

    // One user's pass: skipped, weather-only, or delivered; a Google outage sets them aside.
    const processUser = async (user: UserConfig) => {
      if (await paused(user)) return;
      // The saved choice narrowed to the channels the person has (a saved platform that names one they lack still delivers);
      // an account with no chat and a browser with notifications on gets the briefing there (web push spec §3.5)
      let platform: BatchPlatform | null = deliveryPlatformFor(user) ?? (canReachByPush({ ...user, pushDeviceCount: user.pushDeviceCount ?? 0 }) ? 'push' : null);
      if (!platform) {
        console.log(`[Summary] Skipping user ${user.id}: no Telegram and no WhatsApp to deliver to`);
        return;
      }

      // Diagnostic: log WA delivery details for dual-platform users
      if (platform === 'whatsapp' || platform === 'all') {
        console.log(`[Summary] User ${user.id}: platform=${platform} sends to ${whatsAppAddressKind(user)} waBsuid=${user.whatsappBsuid ? 'set' : 'none'}`);
      }

      // Everyone has FamCal ("Google as a connection"), so no Google token skips nobody:
      // the calendars are the union, FamCal's then the Google choices.
      const assignments = await getCalendarAssignmentsForUser(user);
      const hasCalendars = assignments.length > 0;
      const hasLocation = !!user.location;

      if (!hasCalendars && !hasLocation) {
        console.log(`[Summary] Skipping user ${user.id}: No calendars or location`);
        return;
      }

      // A country Meta refuses, or summaries that never arrive (one a week still goes out): nothing goes to WhatsApp, the
      // reconnect notice of this summary included. Telegram's copy goes on; with none, nothing is made, counted or marked
      // sent (the next run that chooses them is the next day's). The country is asked first, so it can't use the week's try.
      if (platform === 'whatsapp' || platform === 'all') {
        const kind = `${summaryDate ? 'tomorrow' : 'daily'} summary`;
        if ((await whatsAppCountryBlocked(user.id, kind)) || (await whatsAppSummariesPaused(user.id, kind))) {
          if (platform === 'whatsapp') return;
          platform = 'telegram';
        }
      }

      // (the weather-only message is a chat message; a browser briefing has no weather)
      if (!hasCalendars && hasLocation && user.weatherEnabled && platform !== 'push') {
        try {
          await sendWeatherOnlyToUser(user, summaryDate, platform);
          result.processed++;
        } catch (error) {
          console.error(`[Summary] Failed to send weather-only to user ${user.id}:`, error);
          captureError(error, 'summary-weather-only', { user_id: user.id }, 'warning');
          return;
        }
        if (options?.filterByHour) {
          try {
            const { markSummarySent } = await import('../../lib/summary-scheduling');
            const { resolveUserTimezone } = await import('../../lib/timezone');
            const tz = await resolveUserTimezone(user);
            await markSummarySent(user.id, summaryDate ? 'tomorrow' : 'daily', tz);
          } catch (error) {
            console.error(`[Summary] user ${user.id}: the "sent today" mark could not be written; the weather-only message itself did not fail:`, error);
            captureError(error, 'summary-sent-mark', { user_id: user.id }, 'warning');
          }
        }
        return;
      }

      if (!hasCalendars) {
        console.log(`[Summary] Skipping user ${user.id}: ${platform === 'push' ? 'No calendars' : 'No calendars, weather disabled'}`);
        return;
      }

      try {
        await deliverToUser(user, platform, { read: SCHEDULED_READ });
      } catch (error) {
        if (isGoogleFetchFailed(error)) {
          console.warn(`[Summary] Google unreachable for user ${user.id}; retrying after the batch`);
          if (googleRetries.length === 0) firstGoogleFailureAt = Date.now();
          googleRetries.push({ user, platform, day: error.day });
        } else {
          await reportFailure(user, platform, error);
        }
      }
    };

    // A few users at once: a Google stall (30 s a read, up to 60 s a user) would otherwise
    // cost the batch N times that, past every later user's hour. Counters, the retry list and
    // firstGoogleFailureAt are only touched between awaits, so they need no lock.
    await runPool(users, summaryConcurrency, processUser);

    // C5: 30 s after the first failure, each set-aside user gets one retry, SUMMARY_CONCURRENCY at a time.
    if (googleRetries.length > 0) {
      // Said once per batch, before the wait: if the process stops during it (a deploy),
      // these users get no summary and no dedup mark this hour, and Sentry has the count.
      captureWarning(`${googleRetries.length} scheduled summaries set aside for a Google retry`, 'summary-google-retry', {
        set_aside: googleRetries.length,
        summary_type: summaryDate ? 'tomorrow' : 'daily',
      });
      const waitMs = firstGoogleFailureAt + SCHEDULED_RETRY_AFTER_MS - Date.now();
      if (waitMs > 0) await scheduledRetrySleep(waitMs);
      await runPool(googleRetries, summaryConcurrency, async ({ user, platform, day }) => {
        // The wait may have carried the retry into a window
        if (await paused(user)) return;
        try {
          await retryOnce(user, platform, day);
        } catch (error) {
          await reportFailure(user, platform, error);
        }
      });
    }

    console.log(`[Batch Summary] ${summaryDate ? 'tomorrow' : 'daily'} done: processed=${result.processed} set aside=${googleRetries.length} total=${Date.now() - batchStartedAt.getTime()}ms`);
  } catch (error) {
    console.error('Failed to generate summary for all users:', error);
    captureError(error, 'summary-batch-all');

    const { notifyAdminError } = await import('../../utils/error-notifier');
    await notifyAdminError(
      'Batch Summary Generation',
      error,
      `Date: ${summaryDate ? summaryDate.toISOString() : 'today'}`
    );
  }

  return result;
}

/**
 * Send daily summary to a specific user
 */
export async function sendDailySummaryToUser(
  chatId: number | string,
  platform: MessagingPlatform = MessagingPlatform.TELEGRAM,
  streamHandle?: StreamMessageHandle,
  options?: { scheduled?: boolean }
): Promise<boolean> {
  return sendSummaryToUser(
    chatId,
    readSummaryDay,
    undefined,
    'calendarFetch',
    undefined,
    platform,
    streamHandle,
    options
  );
}

/**
 * Send weather-only message to a user
 * Used when user has location set but no calendars configured
 */
async function sendWeatherOnlyToUser(
  user: UserConfig,
  summaryDate: Date | undefined,
  platform: string
): Promise<void> {
  const messagingService = getMessagingService();

  const { getTimezone } = await import('../weather/geocoding');
  const { fetchWeather, describeWeather, getWindDirectionLabel } = await import('../weather/forecast');
  const { rainPhrase } = await import('../weather/rain');
  const { detectSharav } = await import('../weather/sharav');
  const { fetchAirQuality } = await import('../weather/air-quality');
  const { detectDustStorm } = await import('../weather/dust-storm');

  const timezone = await getTimezone(user.location);
  const [weatherData, airQualityData] = await Promise.all([
    fetchWeather(user.location, timezone),
    fetchAirQuality(user.location, timezone),
  ]);

  const t = await getBotMessages(user.language || 'en');

  // The message's day, picked the way prepareSummaryForUser picks the summary day: the
  // local date, plus one calendar day for tomorrow. summaryDate is now+24h on the UTC
  // server, which on a spring-forward eve is the day after tomorrow.
  const { localDate, nextDate } = await import('../../utils/day-events');
  const { wallTimeToInstant } = await import('../../utils/wall-time');
  const today = localDate(new Date(), timezone);
  const targetDate = wallTimeToInstant(`${summaryDate ? nextDate(today) : today}T12:00`, timezone);

  const dateStr = targetDate.toLocaleDateString(user.language === 'he' ? 'he-IL' : user.language === 'ru' ? 'ru-RU' : 'en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone: timezone
  });

  // Wind line when significant
  const windLine = weatherData.current.windSpeed > 20
    ? `\n💨 ${getWindDirectionLabel(weatherData.current.windDirection, user.language)} ${weatherData.current.windSpeed} ${t.weatherOnly?.windSpeed || 'km/h'}`
    : '';

  // Sharav warning for today/tomorrow
  const sharavDays = detectSharav(weatherData);
  const nearSharav = sharavDays.filter(s => s.dayIndex <= 1);
  let sharavLine = '';
  if (nearSharav.length > 0) {
    const severityKeys: Record<string, string> = {
      mild: t.weatherOnly?.severityMild || 'mild',
      moderate: t.weatherOnly?.severityModerate || 'moderate',
      severe: t.weatherOnly?.severitySevere || 'severe',
    };
    const warnings = nearSharav.map(s => {
      const dayLabel = s.dayIndex === 0
        ? (t.weatherOnly?.today || 'Today')
        : (t.weatherOnly?.tomorrow || 'Tomorrow');
      return `${dayLabel}: ${severityKeys[s.severity]} (${s.tempMax}°C)`;
    }).join(', ');
    sharavLine = `\n\n⚠️ <b>${t.weatherOnly?.sharav || 'Sharav'}:</b> ${warnings}`;
  }

  // Dust storm warning for today/tomorrow
  const dustDays = detectDustStorm(airQualityData);
  const nearDust = dustDays.filter(d => d.dayIndex <= 1);
  let dustLine = '';
  if (nearDust.length > 0) {
    const severityKeys: Record<string, string> = {
      mild: t.weatherOnly?.severityMild || 'mild',
      moderate: t.weatherOnly?.severityModerate || 'moderate',
      severe: t.weatherOnly?.severitySevere || 'severe',
    };
    const warnings = nearDust.map(d => {
      const dayLabel = d.dayIndex === 0
        ? (t.weatherOnly?.today || 'Today')
        : (t.weatherOnly?.tomorrow || 'Tomorrow');
      return `${dayLabel}: ${severityKeys[d.severity]}`;
    }).join(', ');
    dustLine = `\n\n🌫️ <b>${t.weatherOnly?.dustStorm || 'Dust Storm'}:</b> ${warnings}`;
  }

  const weatherMessage = `🌤️ <b>${t.weatherOnly?.title || 'Weather'} - ${dateStr}</b>

<b>${t.weatherOnly?.current || 'Current'}:</b> ${weatherData.current.temperature}°C (${t.weatherOnly?.feelsLike || 'feels like'} ${weatherData.current.feelsLike}°C), ${describeWeather(weatherData.current.weatherCode, t)}${windLine}

<b>${t.weatherOnly?.today || 'Today'}:</b> ${t.weatherOnly?.high || 'High'} ${weatherData.today.tempMax}°C, ${t.weatherOnly?.low || 'Low'} ${weatherData.today.tempMin}°C, ${rainPhrase(weatherData.today, t, user.language || 'en')}
${weatherData.tomorrow ? `<b>${t.weatherOnly?.tomorrow || 'Tomorrow'}:</b> ${t.weatherOnly?.high || 'High'} ${weatherData.tomorrow.tempMax}°C, ${t.weatherOnly?.low || 'Low'} ${weatherData.tomorrow.tempMin}°C, ${rainPhrase(weatherData.tomorrow, t, user.language || 'en')}` : ''}${sharavLine}${dustLine}`;

  let telegramTookIt = false;
  if ((platform === 'telegram' || platform === 'all') && user.telegramId) {
    await messagingService.sendMessage(user.telegramId, weatherMessage, {
      format: MessageFormat.HTML
    });
    telegramTookIt = true;
  }

  if ((platform === 'whatsapp' || platform === 'all') && !getWhatsAppChatId(user)) {
    console.warn(`[Delivery] WA weather skipped for user ${user.id}: no WhatsApp phone/BSUID`);
  }
  if ((platform === 'whatsapp' || platform === 'all') && getWhatsAppChatId(user)) {
    const waChatId = getWhatsAppChatId(user)!;
    if (await whatsAppDirect(user.id, 'weather')) {
      if (platform === 'all') {
        // On both apps: the forecast Telegram just got, as text with the Telegram button (no second forecast or voice)
        await routeTextMessage(waChatId, weatherMessage, user, 'whatsapp', false, undefined, undefined, true);
      } else {
        // The person's window is open: what a tap on the template's Weather button runs
        const { handleWeatherCommand } = await import('./commands');
        await handleWeatherCommand(waChatId, waChatId, MessagingPlatform.WHATSAPP, undefined, (messageId) => noteWhatsAppSummarySent(user.id, messageId));
      }
    } else {
      try {
        const whatsappService = getMessagingServiceByPlatform(MessagingPlatform.WHATSAPP);
        const { buildWhatsAppTemplate } = await import('../messaging/whatsapp-template');
        const template = buildWhatsAppTemplate(user.language || 'en', 'weather');
        await noteWhatsAppSummarySent(user.id, await whatsappService.sendMessage(waChatId, '', { whatsappTemplate: template }));
      } catch (error) {
        // On WhatsApp alone nothing was delivered: the caller's failure. After Telegram's copy it is WhatsApp's own
        if (!telegramTookIt) throw error;
        await failedWhatsAppSend(user, 'weather template', error);
      }
    }
  }

  console.log(`[Summary] Sent weather-only to user ${user.id}`);
}

/**
 * Send daily summary to all users
 */
export async function sendDailySummaryToAll(options?: { filterByHour?: boolean }): Promise<SummaryBatchResult> {
  return sendSummaryToAll(readSummaryDay, undefined, options);
}

/**
 * The tomorrow flag the summary senders hand down (`summaryDate`): a moment a day of real time ahead.
 * Only whether it is set matters (the summary day itself is the user's local date plus one calendar day,
 * prepareSummaryForUser), and its ISO string in a log line, so it is epoch arithmetic, not setDate, which
 * counts the server's own calendar days.
 */
export function tomorrowMarker(): Date {
  return new Date(Date.now() + 24 * 60 * 60 * 1000);
}

/**
 * Send tomorrow's summary to a specific user
 */
export async function sendTomorrowSummaryToUser(
  chatId: number | string,
  platform: MessagingPlatform = MessagingPlatform.TELEGRAM,
  streamHandle?: StreamMessageHandle,
  options?: { scheduled?: boolean }
): Promise<boolean> {
  return sendSummaryToUser(
    chatId,
    readSummaryDay,
    tomorrowMarker(),
    'tomorrowFetch',
    undefined,
    platform,
    streamHandle,
    options
  );
}

/**
 * Send tomorrow's summary to all users
 */
export async function sendTomorrowSummaryToAll(options?: { filterByHour?: boolean }): Promise<SummaryBatchResult> {
  return sendSummaryToAll(readSummaryDay, tomorrowMarker(), options);
}

/**
 * A scheduled delivery that carries no Telegram text: the person is on WhatsApp (alone, or Telegram is not set up for
 * them). deliverToUser makes no batch summary for it: it sends what a tap runs while the person's window is open, else
 * the template. Read through the one rule that narrows a platform to the channels the person has (deliveryPlatformFor),
 * so it agrees with where routeTextMessage sends.
 */
function isWhatsAppOnlyDelivery(user: UserConfig, platform: DeliveryPlatform): boolean {
  return deliveryPlatformFor({ ...user, messagingPlatform: platform }) === 'whatsapp';
}

/**
 * Whether anything of a scheduled summary would go out to a person in a chat, by the rules deliverSummary applies to it:
 * with the text summary on, the text (on WhatsApp alone, its template); with it off, the voice summary (there, the date
 * header as the template) when the plan has voice summaries; with both off, nothing. Asked before the model writes one.
 * For a summary someone asked for, deliverSummary asks it when the text is off: then it says whether a voice note is coming.
 */
async function wantsSummary(user: UserConfig): Promise<boolean> {
  if (user.textSummaryEnabled !== false) return true;
  if (user.voiceSummaryEnabled === false) return false;
  return (await checkFeatureAccess(user.id, 'voice_summary')).allowed;
}

/**
 * wantsSummary for a delivery made here, where a plan that could not be read counts as wanted: the day is still read, so
 * a dead Google connection is told and an outage retried, and deliverSummary asks the plan again (and reports a failure).
 */
async function mayWantSummary(user: UserConfig): Promise<boolean> {
  try {
    return await wantsSummary(user);
  } catch (error) {
    console.error(`[Summary] user ${user.id}: the voice plan check failed before the summary; it is asked again at delivery:`, error);
    return true;
  }
}

/**
 * A WhatsApp send that failed: logged, sent to Sentry, and when Meta says this recipient can never receive, the
 * person is flagged unreachable so the scheduled passes stop retrying them (as for a blocked Telegram chat).
 * True when they were flagged.
 */
async function failedWhatsAppSend(user: UserConfig, what: string, error: unknown): Promise<boolean> {
  console.error(`[Delivery] WA ${what} failed for user ${user.id} (${whatsAppAddressKind(user)}):`, error);
  captureError(error, 'whatsapp-delivery', { user_id: user.id, service: 'sendMessage' });
  const { markUnreachableAfterSendFailure } = await import('../../lib/user-reachability');
  return markUnreachableAfterSendFailure(user, error);
}

/**
 * A proactive WhatsApp summary: the tap-to-open template (`zehayom_summary_<lang>`, naming the day the summary is for,
 * on the person's zone's clock), outside the 24-hour window where only a template may be sent. The person's tap on its
 * button opens the window and makes the summary then: `payload` ("summary" or "summary tmrw") picks the day, and the
 * button carries that day, so a tap on a later day still makes it.
 * The one place the template is sent, for a person on both platforms (routeTextMessage) and on WhatsApp alone
 * (deliverToUser). A refused send is logged and handled, never thrown; a zone that could not be read names the day on
 * the default zone's clock (logged), and the template still goes. True when it was sent.
 */
async function sendWhatsAppSummaryTemplate(user: UserConfig, payload: string): Promise<boolean> {
  const waChatId = getWhatsAppChatId(user);
  if (!waChatId) {
    console.warn(`[Delivery] WA template skipped for user ${user.id}: no WhatsApp phone/BSUID`);
    return false;
  }
  const { buildWhatsAppSummaryTemplate, summaryTemplateDay, summaryZone } = await import('../messaging/whatsapp-template');
  const zone = await summaryZone(user);
  try {
    const whatsappService = getMessagingServiceByPlatform(MessagingPlatform.WHATSAPP);
    const template = await buildWhatsAppSummaryTemplate(user.language || 'en', summaryTemplateDay(payload, new Date(), zone));
    console.log(`[Delivery] Sending WA template to user ${user.id} (${whatsAppAddressKind(user)}) tpl=${template.name} payload=${payload || 'none'}`);
    const tplId = await whatsappService.sendMessage(waChatId, '', { whatsappTemplate: template });
    console.log(`[Delivery] WA template sent user=${user.id} msg=${waMessageForLog(tplId)}`);
    await noteWhatsAppSummarySent(user.id, tplId);
    return true;
  } catch (e) {
    await failedWhatsAppSend(user, 'template', e);
    return false;
  }
}

/** The voice note left out because routeTextMessage said the chat refused the text for good. */
export function logNoVoiceForRefusedChat(userId: number): void {
  console.log(`[Delivery] user ${userId}: the chat refused the message for good; no voice note is made`);
}

/**
 * Route text message to appropriate platform(s). `scheduledSummary`: a WhatsApp text here is a scheduled summary's, sent
 * in an open window, and is counted until it is delivered (whatsapp-undelivered.ts), as the template always is.
 * `refused`: the chat refused the text for good and the person was flagged unreachable, so the caller makes no voice note.
 * `delivered`: a chat took it (WhatsApp's template counts), so it may be counted as a use.
 */
export async function routeTextMessage(
  chatId: number | string,
  text: string,
  user: UserConfig,
  platform?: DeliveryPlatform,
  isProactive = false,
  waButtonPayload?: string,
  streamHandle?: StreamMessageHandle,
  scheduledSummary = false
): Promise<{ refused: boolean; delivered: boolean }> {
  if (!text || text.trim() === '') {
    captureError(
      new Error('Attempted to send empty message'),
      'telegram-delivery',
      { user_id: user.id, service: 'routeTextMessage' }
    );
    return { refused: false, delivered: false };
  }

  let refused = false;
  let delivered = false;
  const targetPlatform = platform || deliveryPlatformFor(user) || 'telegram';
  const msgService = getMessagingService();

  if ((targetPlatform === 'telegram' || targetPlatform === 'all') && user.telegramId) {
    try {
      const lang = user.language || 'en';
      const { buildUrl } = await import('../../config/urls');
      const { redis } = await import('../../utils/redis');
      const shareLabel = getLabel(SHARE_STORY_LABELS, lang);

      // Send message first to get message ID, then stash text keyed by it.
      // When a streamHandle is present (miniapp-invoked path), finalize the
      // animated draft into the persisted message instead of opening a fresh
      // sendMessage — the draft was already showing the prose live.
      const initialMsgId = streamHandle
        ? await streamHandle.finalize(text, { format: MessageFormat.HTML })
        : await msgService.sendMessage(user.telegramId, text, { format: MessageFormat.HTML });
      delivered = true;
      const msgId = typeof initialMsgId === 'number' ? initialMsgId : Number(initialMsgId);

      // Stash text keyed by message ID for per-message story sharing
      redis.set(REDIS_KEYS.storyText(user.id, msgId), text, { ex: 86400 }).catch(() => {});

      // Edit message to add share button with message-specific URL. On its own: the text is delivered already
      try {
        const shareUrl = buildUrl(`/${lang}/share-story?user_id=${user.id}&source=summary&msg=${msgId}`);
        await msgService.updateMessage(user.telegramId, msgId, text, {
          format: MessageFormat.HTML,
          replyMarkup: {
            inline_keyboard: [[
              { text: shareLabel, web_app: { url: shareUrl } }
            ]]
          }
        });
      } catch (editError) {
        console.error(`[Delivery] user ${user.id}: the text went out, its Share button could not be added:`, editError);
        captureError(editError, 'summary-share-button', { user_id: user.id }, 'warning');
      }
    } catch (e) {
      console.error(`[Delivery] TG text failed for user ${user.id}:`, e);
      captureError(e, 'telegram-delivery', { user_id: user.id, service: 'sendMessage' });

      // This is where a blocked user first shows up - the text send 403s before the
      // voice one would. Marking here is what stops the retries, and the answer below
      // is what keeps a voice note from being made for a chat that takes nothing.
      const { markUnreachableAfterSendFailure } = await import('../../lib/user-reachability');
      refused = await markUnreachableAfterSendFailure(user, e);
    }
  }

  if ((targetPlatform === 'whatsapp' || targetPlatform === 'all') && !getWhatsAppChatId(user)) {
    console.warn(`[Delivery] WA text skipped for user ${user.id}: no WhatsApp phone/BSUID (platform=${targetPlatform})`);
  }

  if ((targetPlatform === 'whatsapp' || targetPlatform === 'all') && getWhatsAppChatId(user)) {
    if (isProactive) {
      // Send template with quick reply button — user taps to get content (the callers make a send proactive by its payload)
      delivered = (await sendWhatsAppSummaryTemplate(user, waButtonPayload ?? 'summary')) || delivered;
    } else {
      const waChatId = getWhatsAppChatId(user)!;
      try {
        const whatsappService = getMessagingServiceByPlatform(MessagingPlatform.WHATSAPP);
        console.log(`[Delivery] Sending WA text to user ${user.id} (${whatsAppAddressKind(user)})`);
        const telegramCta = getLabel(TELEGRAM_CTA_LABELS, user.language || 'en');
        const messageId = await whatsappService.sendMessage(waChatId, text, { format: MessageFormat.HTML, telegramCta });
        delivered = true;
        if (scheduledSummary) await noteWhatsAppSummarySent(user.id, messageId);
      } catch (e) {
        refused = (await failedWhatsAppSend(user, 'text', e)) || refused;
      }
    }
  }
  return { refused, delivered };
}

/**
 * Delivery options for unified summary delivery
 */
interface DeliveryOptions {
  chatId: number | string;
  summary: string;
  user: UserConfig;
  platform?: DeliveryPlatform;
  dateHeader?: string;
  waButtonPayload?: string;
  /**
   * A scheduled summary to a person on both apps whose WhatsApp window is open (whatsapp-window.ts): WhatsApp gets the
   * text instead of the template, and the voice note stays on Telegram, so it is made and counted once.
   */
  waDirect?: boolean;
  otherEvents?: CalendarEvent[];
  /** When set, the TG text (or the date header of a voice-only summary) finalizes this draft handle instead of opening a fresh sendMessage. WA delivery ignores it. */
  streamHandle?: StreamMessageHandle;
  /** Set for the tomorrow summary, unset for today's: the voice show must know which day it covers. */
  summaryDate?: Date;
  /**
   * Sent by the cron pass, not asked for: its WhatsApp message is counted until it is delivered (routeTextMessage), and
   * nothing goes to a person who turned everything off. Unset, someone asked, and always gets an answer: the text, also in
   * place of a voice note that failed.
   */
  scheduled?: boolean;
}

/**
 * Unified summary delivery pipeline
 * Handles both user-invoked and scheduled summary delivery
 * Respects user text/voice preferences, except that a summary someone asked for goes out as text when they leave nothing
 * to send
 * True when something went out, or its voice note is on its way
 */
async function deliverSummary(options: DeliveryOptions): Promise<boolean> {
  const t0 = Date.now();
  const {
    chatId,
    summary,
    user,
    platform,
    dateHeader,
    waButtonPayload,
    waDirect,
    streamHandle,
    summaryDate,
    scheduled
  } = options;

  // Use correct messaging service based on delivery platform
  const targetPlatform = platform || deliveryPlatformFor(user) || 'telegram';
  const msgService = (targetPlatform === 'whatsapp' && getWhatsAppChatId(user))
    ? getMessagingServiceByPlatform(MessagingPlatform.WHATSAPP)
    : getMessagingService();

  // Check for empty summary
  if (!summary || summary.trim() === '') {
    captureError(
      new Error('AI returned empty summary'),
      'summary-generation',
      { user_id: user.id, service: 'deliverSummary' }
    );
    const t = await getBotMessages(user.language || 'en');
    const errorText = t.errors?.summaryGenerationFailed || 'Sorry, could not generate summary. Please try again.';
    if (streamHandle) {
      await streamHandle.cancel(errorText, { format: MessageFormat.HTML });
    } else {
      await msgService.sendMessage(chatId, errorText, { format: MessageFormat.HTML });
    }
    trackActivityAsync(user.id, 'user_error_shown', { error_type: 'empty_summary' });
    return false;
  }

  let sendText = user.textSummaryEnabled !== false;
  const sendVoiceEnabled = user.voiceSummaryEnabled !== false;
  // Whether the plan has a voice summary for them, once asked; undefined: ask at the voice step
  let voiceAllowed: boolean | undefined;

  // A person who asked always gets an answer: with the text off, the text goes out unless a voice note will
  if (!sendText && !scheduled) {
    try {
      voiceAllowed = await wantsSummary(user);
    } catch (error) {
      console.error(`[Delivery] user ${user.id}: the voice plan check failed before anything went out; no voice this time:`, error);
      captureError(error, 'summary-voice-access', { user_id: user.id }, 'warning');
      voiceAllowed = false;
    }
    if (!voiceAllowed) {
      console.log(`[Delivery] user ${user.id}: asked for a summary with the text off and no voice note to come; the text goes out`);
      sendText = true;
    }
  }

  // Only a scheduled summary: both switches were turned off after the pass read its people
  if (!sendText && !sendVoiceEnabled) {
    return true;
  }

  // Check near-limit warning for text summaries
  const tFeatureCheck = Date.now();
  let summaryWithWarning = summary;
  try {
    const textAccess = await checkFeatureAccess(user.id, 'text_summary');
    if (textAccess.limit && textAccess.limit !== Infinity && textAccess.currentUsage !== undefined) {
      const usageRatio = textAccess.currentUsage / textAccess.limit;
      if (usageRatio >= 0.7 && textAccess.remaining !== undefined && textAccess.remaining > 0) {
        const t = await getBotMessages(user.language || 'en');
        const warningText = (t.subscription?.nearLimit?.text || '({remaining} of {limit} summaries remaining this month)')
          .replace('{remaining}', String(textAccess.remaining))
          .replace('{limit}', String(textAccess.limit));
        summaryWithWarning = `${summary}\n\n<i>${warningText}</i>`;
      }
    }
  } catch {
    // Non-critical, continue without warning
  }
  const featureCheckMs = Date.now() - tFeatureCheck;

  // The summary's text, counted as one when a chat took it: the text delivery, or what goes out in place of a voice note
  // that failed
  const sendSummaryText = async (to: DeliveryPlatform | undefined, draft?: StreamMessageHandle) => {
    const sent = await routeTextMessage(chatId, summaryWithWarning, user, to, !!waButtonPayload, waButtonPayload, draft, scheduled);
    if (!sent.delivered) return sent;

    trackActivityAsync(user.id, 'text_summary_generated', {
      word_count: summary.split(/\s+/).length,
    });
    incrementUsage(user.id, 'textSummaries').catch(err => {
      console.error('[Subscription] Failed to increment text usage:', err);
      captureError(err, 'summary-increment-text-usage', { user_id: user.id }, 'warning');
    });
    return sent;
  };

  // Handle text delivery
  const tTextDelivery = Date.now();
  let refused = false;
  let delivered = false;
  if (sendText) ({ refused, delivered } = await sendSummaryText(platform, streamHandle));
  const textDeliveryMs = Date.now() - tTextDelivery;

  // Handle voice delivery
  let voiceDispatchMs = 0;
  if (sendVoiceEnabled && !refused) {
    try {
      voiceAllowed ??= (await checkFeatureAccess(user.id, 'voice_summary')).allowed;
    } catch (error) {
      // A scheduled summary with the text off: nothing has gone out yet, so it did fail
      if (!sendText) throw error;
      console.error(`[Delivery] user ${user.id}: the voice plan check failed after the text; no voice this time:`, error);
      captureError(error, 'summary-voice-access', { user_id: user.id }, 'warning');
    }
    if (!voiceAllowed) {
      console.log(`[Delivery Timing] user=${user.id} total=${Date.now() - t0}ms featureCheck=${featureCheckMs}ms textDelivery=${textDeliveryMs}ms voiceDispatch=0ms`);
      return delivered;
    }

    trackActivityAsync(user.id, 'voice_summary_requested', {
      language: user.language,
    });

    if (!sendText && dateHeader) {
      // The header announces the voice note: on Telegram only when the voice stays there (waDirect). It ends an open draft,
      // whose safety timer would otherwise send the raw text as a message
      ({ refused } = await routeTextMessage(chatId, dateHeader, user, waDirect ? 'telegram' : platform, !!waButtonPayload, waButtonPayload, streamHandle, scheduled));
    }
    // The note is on its way, and what fails in it is answered there
    if (!refused) delivered = true;

    const tVoice = Date.now();
    const voiceKind = summaryDate ? 'tomorrow' : 'daily';
    // A note that fails with no text above it: one who asked gets the text in the same chat (a message of its own, the
    // header has ended any draft), a scheduled summary says only that there is no voice message this time
    const ifNoteFails = (to: 'telegram' | 'whatsapp'): VoiceMessageOptions => {
      if (sendText) return {};
      return { onFailure: scheduled ? 'say-unavailable' : async () => { await sendSummaryText(to); } };
    };
    // Send voice to Telegram if applicable
    if (!refused && (targetPlatform === 'telegram' || targetPlatform === 'all') && user.telegramId) {
      sendVoiceMessage(user.telegramId, summary, user, undefined, true, MessagingPlatform.TELEGRAM, undefined, voiceKind, ifNoteFails('telegram')).catch(err => {
        console.error(`[Delivery] Voice generation failed for TG user ${user.id}:`, err);
        captureError(err, 'summary-voice-telegram', { user_id: user.id }, 'warning');
      });
    }
    // Send voice to WhatsApp only for user-invoked sends (within 24h window), never a second copy of Telegram's (waDirect)
    if (!refused && !waButtonPayload && !waDirect && (targetPlatform === 'whatsapp' || targetPlatform === 'all') && getWhatsAppChatId(user)) {
      sendVoiceMessage(getWhatsAppChatId(user)!, summary, user, undefined, true, MessagingPlatform.WHATSAPP, undefined, voiceKind, ifNoteFails('whatsapp')).catch(err => {
        console.error(`[Delivery] Voice generation failed for WA user ${user.id}:`, err);
        captureError(err, 'summary-voice-whatsapp', { user_id: user.id }, 'warning');
      });
    }
    voiceDispatchMs = Date.now() - tVoice;
  }
  if (sendVoiceEnabled && refused) logNoVoiceForRefusedChat(user.id);

  console.log(`[Delivery Timing] user=${user.id} total=${Date.now() - t0}ms featureCheck=${featureCheckMs}ms textDelivery=${textDeliveryMs}ms voiceDispatch=${voiceDispatchMs}ms`);

  // Kid name detection follow-up (non-blocking, TG only)
  if ((targetPlatform === 'telegram' || targetPlatform === 'all') && user.telegramId && options.otherEvents?.length) {
    import('../kid-name-detection').then(({ sendKidNameFollowUp }) =>
      sendKidNameFollowUp(user.telegramId!, user, options.otherEvents!)
    ).catch(err => {
      console.error(`[KidName] Follow-up failed for user ${user.id}:`, err);
    });
  }
  return delivered;
}
