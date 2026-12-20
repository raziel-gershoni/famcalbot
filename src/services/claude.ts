import { Locale, gematriya } from '@hebcal/core';
import '@hebcal/locales';
import { CalendarEvent, CalendarAssignment, UserConfig } from '../types';
import { TIMEZONE } from '../config/constants';
import { buildCalendarSummaryPrompt, SummaryPromptData } from '../prompts/calendar-summary';
import { buildWeekLookaheadPrompt, WeekLookaheadPromptData, LookaheadDayData, LookaheadEventData } from '../prompts/week-lookahead';
import { formatEventList, hasAnniversaryMarker, hasInvitationMarker, invitationNote, isReminderEvent, reminderAttribution } from '../utils/event-formatter';
import { localDate, startOfLocalDay } from '../utils/day-events';
import { localHour, timeOfDayGreeting } from '../utils/greeting';
import { generateAICompletion, streamAICompletion } from './ai-provider';
import { captureError } from '../lib/error-capture';
import { formatAdminFooter } from '../utils/ai-footer';
import { getHolidaysForDate, weekParashaFor } from './hebrew-holidays';
import { hebrewDateAt } from './hebrew-date-resolve';
import type { WeekLookahead, LookaheadEvent } from './week-lookahead';
import { liveGoogleChoices } from '../lib/google-state';

/**
 * Format date header for voice-only delivery
 * Supports locale (he/en/ru) and culture (jewish/default)
 * Uses gematriya for Hebrew locale
 */
export function formatDateHeader(
  date: Date,
  language: string = 'en',
  culture?: string,
  timezone: string = TIMEZONE
): string {
  const currentHour = localHour(new Date(), timezone);
  const greeting = `${timeOfDayGreeting(currentHour, language)}!`;

  // Format gregorian date based on locale
  const intlLocale = language === 'he' ? 'he-IL' : language === 'ru' ? 'ru-RU' : 'en-US';
  const gregorianDate = date.toLocaleDateString(intlLocale, {
    timeZone: timezone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });

  let dateHeader = `<b>${greeting}</b>\n\n<b>${gregorianDate}</b>`;

  // Add Hebrew date for Jewish culture
  if (culture === 'jewish') {
    const hdate = hebrewDateAt(date, timezone);
    const hebDay = language === 'he' ? gematriya(hdate.getDate()) : hdate.getDate();
    const hebMonth = Locale.lookupTranslation(hdate.getMonthName(), language) || hdate.getMonthName();
    const hebrewDate = `${hebDay} ${hebMonth}`;
    dateHeader = `<b>${greeting}</b>\n\n<b>${gregorianDate} • ${hebrewDate}</b>`;
  }

  return dateHeader;
}

/**
 * User context for summary generation
 */
export interface SummaryUserContext {
  culture?: string;
  globalRules?: string[];
  calendarAssignments?: CalendarAssignment[];
  /** Open reminders past the digest's cap, left out of the event lists. */
  openRemindersMore?: number;
  /**
   * Google Calendar couldn't be reached when the summary was sent, so the lists hold
   * only what loaded (the scheduled outage run, spec §3.1 step 6). Adds one guideline
   * line; unset or false, the prompt is unchanged.
   */
  googleUnavailable?: boolean;
  /**
   * This is the daily summary (the user's today), not the tomorrow summary: set by the caller that
   * knows, so a retry past midnight keeps its kind. Only the daily one names this week's parasha.
   */
  daily?: boolean;
  /**
   * The fast's times in the bot's words (spec 2026-12-20-fast-times, summary.ts): set only on a fast day with a place to
   * count from; the holidays line then carries them beside the fast's name. Unset, the prompt is unchanged.
   */
  fastNote?: string;
}

/**
 * Get Hebrew date information
 */
function getHebrewDateInfo(date: Date = new Date(), timezone: string = TIMEZONE): { hebrewDate: string; hebrewDateFormatted: string } {
  // The day in the user's timezone gives the Hebrew date, whatever zone the server runs in
  const hdate = hebrewDateAt(date, timezone);

  const day = hdate.getDate();
  const monthName = Locale.lookupTranslation(hdate.getMonthName(), 'he') || hdate.getMonthName();
  const year = hdate.getFullYear();

  const hebrewDate = `${day} ${monthName} ${year}`;
  const hebrewDateFormatted = `${day} ב${monthName} ${year}`;

  return { hebrewDate, hebrewDateFormatted };
}

/**
 * Build prompt data from events and user information
 */
function buildPromptData(
  userEvents: CalendarEvent[],
  spouseEvents: CalendarEvent[],
  otherEvents: CalendarEvent[],
  userName: string,
  userEnglishName: string,
  userGender: 'male' | 'female',
  spouseName: string | undefined,
  spouseEnglishName: string | undefined,
  spouseGender: 'male' | 'female' | undefined,
  date: Date,
  timezone: string = TIMEZONE,
  weatherSummary?: string,
  language?: string,
  userContext?: SummaryUserContext,
  weekLookahead?: string,
  holidays?: string[],
  parasha?: string
): SummaryPromptData {
  // Get current date (today) for comparison
  const currentDate = new Date();
  const currentGregorianDate = currentDate.toLocaleDateString('en-US', {
    timeZone: timezone,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  // Determine greeting based on current time and user's language
  const currentHour = localHour(currentDate, timezone);
  const greeting = `${timeOfDayGreeting(currentHour, language)}!`;

  // Get summary date and Hebrew date information
  const { hebrewDateFormatted } = getHebrewDateInfo(date, timezone);
  const gregorianDate = date.toLocaleDateString('en-US', {
    timeZone: timezone,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  // Format event lists. The summary day lets an event carried over from last night
  // say "started yesterday".
  const day = localDate(date, timezone);
  const userEventsText = formatEventList(userEvents, timezone, day);
  const spouseEventsText = formatEventList(spouseEvents, timezone, day);
  const otherEventsText = formatEventList(otherEvents, timezone, day);

  // Extract calendar rules from assignments
  const calendarRules = userContext?.calendarAssignments
    ?.filter(a => a.rules && a.rules.length > 0)
    .map(a => ({ calendarName: a.name, rule: a.rules![0] })) || [];

  // Check if user has kids calendars
  const hasKidsCalendars = userContext?.calendarAssignments?.some(a => a.labels.includes('kids')) ?? false;

  return {
    userName,
    userEnglishName,
    userGender,
    hasSpouseCalendar: spouseEvents.length > 0,
    spouseName,
    spouseEnglishName,
    spouseGender,
    currentGregorianDate,
    summaryGregorianDate: gregorianDate,
    summaryHebrewDate: hebrewDateFormatted,
    holidays,
    parasha,
    greeting,
    userEventsText,
    spouseEventsText,
    otherEventsText,
    weatherSummary,
    weekLookahead,
    language,
    // New fields
    culture: userContext?.culture,
    globalRules: userContext?.globalRules,
    calendarRules,
    hasKidsCalendars,
    hasReminders: [userEvents, spouseEvents, otherEvents].some(list => list.some(isReminderEvent)),
    // The day's own items, or the lookahead block (tomorrow's summary lists the days after with the marker too).
    hasAnniversaries: [userEvents, spouseEvents, otherEvents].some(list => list.some(e => !!e.anniversary)) || hasAnniversaryMarker(weekLookahead),
    hasInvitations: [userEvents, spouseEvents, otherEvents].some(list => list.some(e => !!e.invitation)) || hasInvitationMarker(weekLookahead),
    openRemindersMore: userContext?.openRemindersMore,
    googleUnavailable: userContext?.googleUnavailable,
  };
}

/**
 * Optional streaming callback. When set, callAI uses streamAICompletion and
 * invokes the callback as token deltas arrive. On stream failure the function
 * falls back to a single buffered retry so the user still gets a response.
 */
type AITextDelta = (delta: string, accumulated: string) => void | Promise<void>;

/**
 * Call AI provider (retried by src/services/gemini-retry.ts). Throws once it gives up: no
 * apology text stands in for a summary.
 * @param prompt - The prompt to send to AI
 * @param includeModelInfo - Whether to append model info footer (for admin only)
 * @param modelId - Optional model ID to override default model
 * @param onTextDelta - Optional streaming callback (used by miniapp-invoked summaries)
 */
async function callAI(
  prompt: string,
  includeModelInfo: boolean = false,
  modelId?: string,
  onTextDelta?: AITextDelta
): Promise<string> {
  try {
    if (onTextDelta) {
      try {
        const result = await streamAICompletion({ prompt, modelId, onTextDelta });
        return result.text + formatAdminFooter(result, includeModelInfo);
      } catch (streamError) {
        console.warn('AI stream failed, falling back to buffered:', streamError);
        captureError(streamError, 'claude-ai-stream-fallback', undefined, 'warning');
        // fall through to buffered path below
      }
    }
    const result = await generateAICompletion(prompt, modelId);
    return result.text + formatAdminFooter(result, includeModelInfo);
  } catch (error) {
    // Logged and reported here; the caller decides what the person is told.
    console.error('Error generating summary with AI:', error);
    captureError(error, 'claude-ai-summary');
    throw error;
  }
}

/**
 * Generate a natural language summary of calendar events using Claude
 */
export async function generateSummary(
  userEvents: CalendarEvent[],
  spouseEvents: CalendarEvent[],
  otherEvents: CalendarEvent[],
  userName: string,
  userEnglishName: string,
  userGender: 'male' | 'female',
  spouseName: string | undefined,
  spouseEnglishName: string | undefined,
  spouseGender: 'male' | 'female' | undefined,
  primaryCalendar: string,
  date: Date = new Date(),
  includeModelInfo: boolean = false,
  modelId?: string,
  location?: string,
  language?: string,
  userContext?: SummaryUserContext,
  weatherEnabled: boolean = true,
  weekLookahead?: string,
  userTimezone?: string,
  onTextDelta?: AITextDelta,
  onStageChange?: (stage: 'composing') => void
): Promise<string> {
  const t0 = Date.now();

  // Get timezone from location for weather (or use default)
  let weatherTimezone = TIMEZONE;
  let weatherSummary: string | undefined;

  const tWeather = Date.now();
  if (location && weatherEnabled) {
    try {
      const { getTimezone } = await import('./weather/geocoding');
      const { fetchWeather, getWeatherDescription, getWindDirectionLabel } = await import('./weather/forecast');
      const { rainForModel } = await import('./weather/rain');
      const { detectSharav } = await import('./weather/sharav');
      const { fetchAirQuality } = await import('./weather/air-quality');
      const { detectDustStorm } = await import('./weather/dust-storm');

      // Get timezone for the location (used for weather data)
      weatherTimezone = await getTimezone(location);

      // Fetch weather and air quality data in parallel
      const [weatherData, airQualityData] = await Promise.all([
        fetchWeather(location, weatherTimezone),
        fetchAirQuality(location, weatherTimezone),
      ]);

      // Build weather summary for prompt
      const currentWind = weatherData.current.windSpeed > 20
        ? `\nWind: ${getWindDirectionLabel(weatherData.current.windDirection)} ${weatherData.current.windSpeed} km/h`
        : '';
      weatherSummary = `Current: ${weatherData.current.temperature}°C (feels like ${weatherData.current.feelsLike}°C), ${getWeatherDescription(weatherData.current.weatherCode)}${currentWind}
Today: High ${weatherData.today.tempMax}°C, Low ${weatherData.today.tempMin}°C, ${rainForModel(weatherData.today)}
${weatherData.tomorrow ? `Tomorrow: High ${weatherData.tomorrow.tempMax}°C, Low ${weatherData.tomorrow.tempMin}°C, ${rainForModel(weatherData.tomorrow)}` : ''}`;

      // Add sharav warning if detected for today or tomorrow
      const sharavDays = detectSharav(weatherData);
      const nearSharav = sharavDays.filter(s => s.dayIndex <= 1);
      if (nearSharav.length > 0) {
        const sharavWarnings = nearSharav.map(s => {
          const dayLabel = s.dayIndex === 0 ? 'Today' : 'Tomorrow';
          return `${dayLabel}: ${s.severity} sharav (${s.tempMax}°C, humidity ${s.avgHumidity}%, wind ${s.windDirectionLabel})`;
        }).join('; ');
        weatherSummary += `\n⚠️ Sharav warning: ${sharavWarnings}`;
      }

      // Add dust storm warning if detected for today or tomorrow
      const dustDays = detectDustStorm(airQualityData);
      const nearDust = dustDays.filter(d => d.dayIndex <= 1);
      if (nearDust.length > 0) {
        const dustWarnings = nearDust.map(d => {
          const dayLabel = d.dayIndex === 0 ? 'Today' : 'Tomorrow';
          return `${dayLabel}: ${d.severity} dust storm (PM10 ${d.peakPM10} μg/m³)`;
        }).join('; ');
        weatherSummary += `\n🌫️ Dust storm warning: ${dustWarnings}`;
      }
    } catch (error) {
      console.error('Failed to fetch weather/timezone for summary:', error);
      captureError(error, 'claude-weather-fetch', undefined, 'warning');
      // Continue with defaults if it fails
    }
  }
  const weatherMs = Date.now() - tWeather;

  // Weather is done — caller-driven placeholder can now reflect that the
  // bot is composing prose. The first streamed token will replace this.
  onStageChange?.('composing');

  // Use explicit user timezone for event formatting, fall back to weather/geocoding timezone
  const timezone = userTimezone || weatherTimezone;

  // Fetch holidays for the summary date (Jewish culture only)
  let holidays: string[] | undefined;
  // This week's parasha: only the daily summary (not tomorrow's), and never on Saturday
  // (weekParashaFor says null there).
  let parasha: string | undefined;
  if (userContext?.culture === 'jewish') {
    holidays = await getHolidaysForDate(date, language || 'en', timezone, userContext.fastNote);
    if (userContext.daily) {
      parasha = weekParashaFor(date, language || 'en', timezone) ?? undefined;
    }
  }

  // Build prompt data
  const tPrompt = Date.now();
  const promptData = buildPromptData(
    userEvents,
    spouseEvents,
    otherEvents,
    userName,
    userEnglishName,
    userGender,
    spouseName,
    spouseEnglishName,
    spouseGender,
    date,
    timezone,
    weatherSummary,
    language,
    userContext,
    weekLookahead,
    holidays,
    parasha
  );

  // Build the prompt
  const prompt = buildCalendarSummaryPrompt(promptData);
  const promptMs = Date.now() - tPrompt;

  // Call AI provider with retry logic, including model info if requested
  const tAICall = Date.now();
  // A summary the model could not write (callAI logged why) is empty: deliverSummary answers it with the person's own
  // "could not generate" line, and no voice note is made from it.
  const result = await callAI(prompt, includeModelInfo, modelId, onTextDelta).catch(() => '');
  const aiCallMs = Date.now() - tAICall;

  console.log(`[AI Summary Timing] total=${Date.now() - t0}ms weather=${weatherMs}ms prompt=${promptMs}ms aiCall=${aiCallMs}ms`);

  return result;
}

/**
 * Localized relative day labels. "In N days" is one text, or one text per plural form where the language counts days
 * in forms (Russian: 2 дня, 5 дней, 21 день), picked with Intl.PluralRules.
 */
const RELATIVE_LABELS: Record<string, { today: string; tomorrow: string; inDays: string | Partial<Record<Intl.LDMLPluralRule, string>> }> = {
  en: { today: 'Today', tomorrow: 'Tomorrow', inDays: 'In {n} days' },
  he: { today: 'היום', tomorrow: 'מחר', inDays: 'בעוד {n} ימים' },
  ru: { today: 'Сегодня', tomorrow: 'Завтра', inDays: { one: 'Через {n} день', few: 'Через {n} дня', many: 'Через {n} дней', other: 'Через {n} дня' } },
};

/**
 * Get relative day label based on days from now
 */
export function getRelativeLabel(daysFromNow: number, language: string): string {
  const lang = RELATIVE_LABELS[language] ? language : 'en';
  const labels = RELATIVE_LABELS[lang];
  if (daysFromNow === 0) return labels.today;
  if (daysFromNow === 1) return labels.tomorrow;
  const inDays = typeof labels.inDays === 'string'
    ? labels.inDays
    : labels.inDays[new Intl.PluralRules(lang).select(daysFromNow)] ?? labels.inDays.other ?? '';
  return inDays.replace('{n}', String(daysFromNow));
}

/**
 * Format date for week lookahead display
 */
function formatLookaheadDate(
  date: Date,
  language: string,
  timezone: string = TIMEZONE
): string {
  const intlLocale = language === 'he' ? 'he-IL' : language === 'ru' ? 'ru-RU' : 'en-US';
  return date.toLocaleDateString(intlLocale, {
    timeZone: timezone,
    weekday: 'long',
    day: 'numeric',
    month: 'short',
  });
}

/**
 * Get Hebrew date string for a given date
 */
function getHebrewDateString(date: Date, language: string, timezone: string = TIMEZONE): string {
  const hdate = hebrewDateAt(date, timezone);
  const hebDay = language === 'he' ? gematriya(hdate.getDate()) : hdate.getDate();
  const hebMonth = Locale.lookupTranslation(hdate.getMonthName(), language) || hdate.getMonthName();
  return `${hebDay} ${hebMonth}`;
}

/**
 * The family a week prompt names, from the user's calendars: whether a spouse and kids
 * calendar exist, the spouse's name, and each kids calendar's child for the "Child:" prefix.
 */
function weekFamilyContext(calendars: CalendarAssignment[]) {
  const spouseCalendar = calendars.find(c => c.labels.includes('spouse'));
  const kidsCalendarIdMap = new Map<string, string>();
  for (const ca of calendars) {
    if (ca.labels.includes('kids') && ca.personName) {
      kidsCalendarIdMap.set(ca.calendarId, ca.personName);
    }
  }
  return {
    hasSpouseCalendar: !!spouseCalendar,
    hasKidsCalendars: calendars.some(c => c.labels.includes('kids')),
    spouseName: spouseCalendar?.personName,
    kidsCalendarIdMap,
  };
}

/**
 * Build week lookahead prompt data from lookahead events and user info
 * @param calendars - The user's calendars, the union (getCalendarAssignmentsForUser); without them, the Google choices that count (liveGoogleChoices)
 */
function buildWeekLookaheadPromptData(
  lookahead: WeekLookahead,
  user: UserConfig,
  language: string,
  calendars: CalendarAssignment[] = liveGoogleChoices(user)
): WeekLookaheadPromptData {
  // The lookahead's days are the user's, so everything formats in their timezone
  const { events, dateRange, timezone } = lookahead;

  // Format today's date
  const today = new Date();
  const todayGregorian = formatLookaheadDate(today, language, timezone);

  // The range ends at the last instant of its last day in the user's timezone
  const weekEndGregorian = formatLookaheadDate(dateRange.end, language, timezone);

  // Hebrew dates if Jewish culture
  const todayHebrew = user.culture === 'jewish' ? getHebrewDateString(today, language, timezone) : undefined;
  const weekEndHebrew = user.culture === 'jewish' ? getHebrewDateString(dateRange.end, language, timezone) : undefined;

  // Spouse and kids calendars, and the kids calendar ID → personName map for Child: prefix annotation
  const { hasSpouseCalendar, hasKidsCalendars, spouseName, kidsCalendarIdMap } = weekFamilyContext(calendars);

  // Group events by the user's day each is listed on (not the server's date of its start)
  const eventsByDayMap = new Map<string, LookaheadEvent[]>();
  for (const event of events) {
    const dayKey = event.day;
    if (!eventsByDayMap.has(dayKey)) {
      eventsByDayMap.set(dayKey, []);
    }
    eventsByDayMap.get(dayKey)!.push(event);
  }

  // Format events by day
  const intlLocale = language === 'he' ? 'he-IL' : language === 'ru' ? 'ru-RU' : 'en-US';
  const allDayLabel = language === 'he' ? 'כל היום' : language === 'ru' ? 'Весь день' : 'All day';

  const eventsByDay: LookaheadDayData[] = [];
  for (const [dayKey, dayEvents] of eventsByDayMap) {
    const date = startOfLocalDay(dayKey, timezone);
    const daysFromNow = dayEvents[0].daysFromNow;

    const dayLabel = formatLookaheadDate(date, language, timezone);
    const hebrewDate = user.culture === 'jewish' ? getHebrewDateString(date, language, timezone) : undefined;
    const relativeLabel = getRelativeLabel(daysFromNow, language);

    const birthdayLabel = language === 'he' ? 'יום הולדת' : language === 'ru' ? 'День рождения' : 'Birthday';
    const reminderLabel = language === 'he' ? 'תזכורת' : language === 'ru' ? 'Напоминание' : 'Reminder';

    const formattedEvents: LookaheadEventData[] = dayEvents.map(event => {
      let timeLabel: string;
      if (event.isBirthday) {
        timeLabel = birthdayLabel;
      } else if (event.runningLabel) {
        // Already running on the first day: its start time is not that day's
        timeLabel = event.runningLabel;
      } else if (event.isAllDay) {
        // A date-only reminder has no time to show
        timeLabel = event.reminder ? reminderLabel : allDayLabel;
      } else {
        timeLabel = event.start.toLocaleTimeString(intlLocale, {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
          timeZone: timezone,
        });
        // A reminder is one moment: "Reminder 10:00", never a range
        if (event.reminder) timeLabel = `${reminderLabel} ${timeLabel}`;
      }

      const kidName = kidsCalendarIdMap.get(event.calendarId);
      return {
        time: timeLabel,
        summary: event.summary,
        calendarName: kidName ? `Child: ${kidName}` : event.calendarName,
        calendarLabel: event.calendarLabel as 'yours' | 'spouse' | 'kids' | 'birthdays',
        isRecurring: event.recurrenceType !== 'single',
        recurrenceType: event.recurrenceType !== 'single' ? event.recurrenceType as 'weekly' | 'monthly' | 'yearly' : undefined,
        isBirthday: event.isBirthday || undefined,
        ...(event.anniversary ? { anniversary: event.anniversary } : {}),
        ...(event.reminder ? { isReminder: true, reminderNote: reminderAttribution(event) } : {}),
        ...(event.invitation ? { invitationNote: invitationNote(event) } : {}),
      };
    });

    eventsByDay.push({
      dayLabel,
      hebrewDate,
      daysFromNow,
      relativeLabel,
      events: formattedEvents,
    });
  }

  // Count unique days with events
  const totalDays = eventsByDay.length;

  return {
    userName: user.name,
    userEnglishName: user.englishName,
    userGender: user.gender as 'male' | 'female' | undefined,
    hasSpouseCalendar,
    spouseName,
    culture: user.culture,
    language,
    todayGregorian,
    todayHebrew,
    weekEndGregorian,
    weekEndHebrew,
    eventsByDay,
    globalRules: user.globalRules,
    hasKidsCalendars,
    totalEvents: events.length,
    totalDays,
  };
}

/**
 * Generate AI-rendered week lookahead
 */
export async function generateWeekLookahead(
  lookahead: WeekLookahead,
  user: UserConfig,
  language: string,
  modelId?: string,
  isAdmin: boolean = false,
  onTextDelta?: AITextDelta,
  calendars?: CalendarAssignment[]
): Promise<string> {
  // Build prompt data
  const promptData = buildWeekLookaheadPromptData(lookahead, user, language, calendars);

  // Handle empty lookahead
  if (lookahead.events.length === 0) {
    const noEventsMsg = {
      en: `<b>Week Ahead</b>\n<b>${promptData.todayGregorian} - ${promptData.weekEndGregorian}</b>${promptData.culture === 'jewish' ? `\n<i>${promptData.todayHebrew} - ${promptData.weekEndHebrew}</i>` : ''}\n\nNo notable events for the upcoming week. Enjoy the clear schedule!`,
      he: `<b>מבט לשבוע הקרוב</b>\n<b>${promptData.todayGregorian} - ${promptData.weekEndGregorian}</b>${promptData.culture === 'jewish' ? `\n<i>${promptData.todayHebrew} - ${promptData.weekEndHebrew}</i>` : ''}\n\nאין אירועים מיוחדים לשבוע הקרוב. תיהנו מהשבוע הפנוי!`,
      ru: `<b>Неделя вперёд</b>\n<b>${promptData.todayGregorian} - ${promptData.weekEndGregorian}</b>${promptData.culture === 'jewish' ? `\n<i>${promptData.todayHebrew} - ${promptData.weekEndHebrew}</i>` : ''}\n\nНет примечательных событий на ближайшую неделю. Наслаждайтесь свободным расписанием!`,
    };
    return noEventsMsg[language as keyof typeof noEventsMsg] || noEventsMsg.en;
  }

  // Build the prompt
  const prompt = buildWeekLookaheadPrompt(promptData);

  // Call AI provider (streamed when onTextDelta is set)
  return callAI(prompt, isAdmin, modelId, onTextDelta);
}

/**
 * Build prompt data for next week summary
 * @param calendars - The user's calendars, the union (getCalendarAssignmentsForUser); without them, the Google choices that count (liveGoogleChoices)
 */
function buildNextWeekPromptData(
  lookahead: WeekLookahead,
  user: UserConfig,
  language: string,
  calendars: CalendarAssignment[] = liveGoogleChoices(user)
): WeekLookaheadPromptData {
  // The lookahead's days are the user's, so everything formats in their timezone
  const { events, dateRange, timezone } = lookahead;

  // Format actual today's date (so AI knows when "now" is)
  const today = new Date();
  const todayGregorian = formatLookaheadDate(today, language, timezone);
  const todayHebrew = user.culture === 'jewish' ? getHebrewDateString(today, language, timezone) : undefined;

  // Format week start and end dates (next week has explicit start/end): the user's
  // midnight on the first day and the last instant of the last
  const weekStartGregorian = formatLookaheadDate(dateRange.start, language, timezone);
  const weekEndGregorian = formatLookaheadDate(dateRange.end, language, timezone);

  // Hebrew dates if Jewish culture
  const weekStartHebrew = user.culture === 'jewish' ? getHebrewDateString(dateRange.start, language, timezone) : undefined;
  const weekEndHebrew = user.culture === 'jewish' ? getHebrewDateString(dateRange.end, language, timezone) : undefined;

  // Spouse and kids calendars, and the kids calendar ID → personName map for Child: prefix annotation
  const { hasSpouseCalendar, hasKidsCalendars, spouseName, kidsCalendarIdMap } = weekFamilyContext(calendars);

  // Group events by the user's day each is listed on (not the server's date of its start)
  const eventsByDayMap = new Map<string, LookaheadEvent[]>();
  for (const event of events) {
    const dayKey = event.day;
    if (!eventsByDayMap.has(dayKey)) {
      eventsByDayMap.set(dayKey, []);
    }
    eventsByDayMap.get(dayKey)!.push(event);
  }

  // Format events by day
  const intlLocale = language === 'he' ? 'he-IL' : language === 'ru' ? 'ru-RU' : 'en-US';
  const allDayLabel = language === 'he' ? 'כל היום' : language === 'ru' ? 'Весь день' : 'All day';

  const eventsByDay: LookaheadDayData[] = [];
  for (const [dayKey, dayEvents] of eventsByDayMap) {
    const date = startOfLocalDay(dayKey, timezone);
    const daysFromNow = dayEvents[0].daysFromNow;

    const dayLabel = formatLookaheadDate(date, language, timezone);
    const hebrewDate = user.culture === 'jewish' ? getHebrewDateString(date, language, timezone) : undefined;
    const relativeLabel = getRelativeLabel(daysFromNow, language);

    const birthdayLabel = language === 'he' ? 'יום הולדת' : language === 'ru' ? 'День рождения' : 'Birthday';
    const reminderLabel = language === 'he' ? 'תזכורת' : language === 'ru' ? 'Напоминание' : 'Reminder';

    const formattedEvents: LookaheadEventData[] = dayEvents.map(event => {
      let timeLabel: string;
      if (event.isBirthday) {
        timeLabel = birthdayLabel;
      } else if (event.runningLabel) {
        // Already running on the first day: its start time is not that day's
        timeLabel = event.runningLabel;
      } else if (event.isAllDay) {
        // A date-only reminder has no time to show
        timeLabel = event.reminder ? reminderLabel : allDayLabel;
      } else {
        timeLabel = event.start.toLocaleTimeString(intlLocale, {
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
          timeZone: timezone,
        });
        // A reminder is one moment: "Reminder 10:00", never a range
        if (event.reminder) timeLabel = `${reminderLabel} ${timeLabel}`;
      }

      const kidName = kidsCalendarIdMap.get(event.calendarId);
      return {
        time: timeLabel,
        summary: event.summary,
        calendarName: kidName ? `Child: ${kidName}` : event.calendarName,
        calendarLabel: event.calendarLabel as 'yours' | 'spouse' | 'kids' | 'birthdays',
        isRecurring: event.recurrenceType !== 'single',
        recurrenceType: event.recurrenceType !== 'single' ? event.recurrenceType as 'weekly' | 'monthly' | 'yearly' : undefined,
        isBirthday: event.isBirthday || undefined,
        ...(event.anniversary ? { anniversary: event.anniversary } : {}),
        ...(event.reminder ? { isReminder: true, reminderNote: reminderAttribution(event) } : {}),
        ...(event.invitation ? { invitationNote: invitationNote(event) } : {}),
      };
    });

    eventsByDay.push({
      dayLabel,
      hebrewDate,
      daysFromNow,
      relativeLabel,
      events: formattedEvents,
    });
  }

  // Count unique days with events
  const totalDays = eventsByDay.length;

  return {
    userName: user.name,
    userEnglishName: user.englishName,
    userGender: user.gender as 'male' | 'female' | undefined,
    hasSpouseCalendar,
    spouseName,
    culture: user.culture,
    language,
    todayGregorian,           // Actual today's date
    todayHebrew,              // Actual today's Hebrew date
    weekStartGregorian,       // Next week's start date
    weekStartHebrew,          // Next week's start Hebrew date
    weekEndGregorian,
    weekEndHebrew,
    eventsByDay,
    globalRules: user.globalRules,
    hasKidsCalendars,
    totalEvents: events.length,
    totalDays,
  };
}

/**
 * Generate AI-rendered next week summary
 */
export async function generateNextWeekSummary(
  lookahead: WeekLookahead,
  user: UserConfig,
  language: string,
  modelId?: string,
  isAdmin: boolean = false,
  onTextDelta?: AITextDelta,
  calendars?: CalendarAssignment[]
): Promise<string> {
  // Build prompt data
  const promptData = buildNextWeekPromptData(lookahead, user, language, calendars);

  // Handle empty lookahead
  if (lookahead.events.length === 0) {
    const noEventsMsg = {
      en: `<b>Next Week</b>\n<b>${promptData.todayGregorian} - ${promptData.weekEndGregorian}</b>${promptData.culture === 'jewish' ? `\n<i>${promptData.todayHebrew} - ${promptData.weekEndHebrew}</i>` : ''}\n\nNo notable events for next week. Enjoy the clear schedule!`,
      he: `<b>השבוע הבא</b>\n<b>${promptData.todayGregorian} - ${promptData.weekEndGregorian}</b>${promptData.culture === 'jewish' ? `\n<i>${promptData.todayHebrew} - ${promptData.weekEndHebrew}</i>` : ''}\n\nאין אירועים מיוחדים לשבוע הבא. תיהנו מהשבוע הפנוי!`,
      ru: `<b>Следующая неделя</b>\n<b>${promptData.todayGregorian} - ${promptData.weekEndGregorian}</b>${promptData.culture === 'jewish' ? `\n<i>${promptData.todayHebrew} - ${promptData.weekEndHebrew}</i>` : ''}\n\nНет примечательных событий на следующую неделю. Наслаждайтесь свободным расписанием!`,
    };
    return noEventsMsg[language as keyof typeof noEventsMsg] || noEventsMsg.en;
  }

  // Build the prompt with "Next Week" context
  const prompt = buildNextWeekPrompt(promptData, language);

  // Call AI provider (streamed when onTextDelta is set)
  return callAI(prompt, isAdmin, modelId, onTextDelta);
}

/**
 * Build prompt for next week summary (modifies the standard prompt)
 */
function buildNextWeekPrompt(data: WeekLookaheadPromptData, language: string): string {
  // Get the base prompt
  const basePrompt = buildWeekLookaheadPrompt(data);

  // Replace "Week Ahead" / "end of week" with "Next Week" terminology
  const replacements: Record<string, { from: RegExp; to: string }[]> = {
    en: [
      { from: /Week Ahead/g, to: 'Next Week' },
      { from: /until end of week/g, to: `(${data.todayGregorian} - ${data.weekEndGregorian})` },
      { from: /End of Week/g, to: data.weekEndGregorian || 'End of Week' },
    ],
    he: [
      { from: /מבט לשבוע הקרוב/g, to: 'השבוע הבא' },
      { from: /עד סוף השבוע/g, to: `(${data.todayGregorian} - ${data.weekEndGregorian})` },
      { from: /סוף השבוע/g, to: data.weekEndGregorian || 'סוף השבוע' },
    ],
    ru: [
      { from: /Неделя вперёд/g, to: 'Следующая неделя' },
      { from: /до конца недели/g, to: `(${data.todayGregorian} - ${data.weekEndGregorian})` },
      { from: /Конец недели/g, to: data.weekEndGregorian || 'Конец недели' },
    ],
  };

  let prompt = basePrompt;
  const langReplacements = replacements[language] || replacements.en;
  for (const { from, to } of langReplacements) {
    prompt = prompt.replace(from, to);
  }

  return prompt;
}
