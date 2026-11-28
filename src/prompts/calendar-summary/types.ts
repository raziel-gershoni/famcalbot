/**
 * Shared types for Calendar Summary Prompts
 */

export interface SummaryPromptData {
  userName: string;
  userEnglishName: string;
  userGender: 'male' | 'female';
  hasSpouseCalendar: boolean; // True if spouse calendar exists (has events)
  spouseName?: string;        // Optional - use "Spouse" fallback if missing
  spouseEnglishName?: string; // Optional
  spouseGender?: 'male' | 'female'; // Optional
  currentGregorianDate: string;
  summaryGregorianDate: string;
  summaryHebrewDate: string;
  holidays?: string[];
  parasha?: string;  // This week's Torah portion (daily summary, Sunday to Friday, Jewish culture)
  greeting: string;
  userEventsText: string;
  spouseEventsText: string;
  otherEventsText: string;
  weatherSummary?: string;  // AI-generated weather summary with tips
  weekLookahead?: string;   // Pre-formatted week lookahead text (for tomorrow summaries)
  language?: string;  // Target language code (e.g., "he", "en", "ru")
  // Fields for public release
  culture?: string;  // 'jewish' | 'default'
  globalRules?: string[];  // User's global rules (max 3)
  calendarRules?: { calendarName: string; rule: string }[];  // Per-calendar rules
  hasKidsCalendars?: boolean;  // Whether user has kids calendars configured
  hasAnniversaries?: boolean;  // Some event carries a year count, Hebrew or a civil-date birthday's (adds the year-counts guideline)
  hasReminders?: boolean;      // Built-in calendar reminders are in the lists (adds the reminders guideline)
  hasInvitations?: boolean;    // Google invitations someone else organized are in the lists or the lookahead block (adds the invitations guideline)
  openRemindersMore?: number;  // Open reminders past the digest's cap, not in the lists
  googleUnavailable?: boolean; // Google Calendar couldn't be reached at send time (the scheduled outage run): adds the outage guideline
}
