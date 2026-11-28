/**
 * Shared types for Week Lookahead Prompts
 */

export interface LookaheadEventData {
  time: string;             // "14:30", "All day", "Birthday", or for one already running "until 10:00 (started Sat 22:00)"
  summary: string;
  calendarName: string;
  calendarLabel: 'yours' | 'spouse' | 'kids' | 'birthdays';
  isRecurring: boolean;
  recurrenceType?: 'weekly' | 'monthly' | 'yearly';
  isBirthday?: boolean;
  anniversary?: number;      // A Hebrew yearly event's or a civil-date birthday's years since its original date (>= 1); adds the marker and the year-counts guideline
  isReminder?: boolean;      // A built-in calendar reminder: one moment; its time reads "Reminder 10:00"
  reminderNote?: string;     // Whose reminder, in English like the daily markers: "from Dana", "for Dana, you asked"
  invitationNote?: string;   // A Google invitation someone else organized, like the daily marker: "invitation from Dana, not answered"; adds the invitations guideline
}

export interface LookaheadDayData {
  dayLabel: string;           // "Thursday, Jan 2" or "יום ה׳, 2 בינואר"
  hebrewDate?: string;        // Optional Hebrew date for this day
  daysFromNow: number;
  relativeLabel: string;      // "Today", "Tomorrow", "In 3 days"
  events: LookaheadEventData[];
}

export interface WeekLookaheadPromptData {
  userName: string;
  userEnglishName?: string;
  userGender?: 'male' | 'female';
  hasSpouseCalendar: boolean;
  spouseName?: string;
  culture?: string;  // 'jewish' | 'default'
  language: string;  // 'en' | 'he' | 'ru'

  // Date context
  todayGregorian: string;     // "Wednesday, January 1, 2026" (actual today)
  todayHebrew?: string;       // "כ״ח בכסלו תשפ״ה" (actual today)
  weekStartGregorian?: string; // For next week: "Sunday, January 5, 2026"
  weekStartHebrew?: string;    // For next week: Hebrew date
  weekEndGregorian: string;   // "Sunday, January 5, 2026"
  weekEndHebrew?: string;

  // Events grouped by day
  eventsByDay: LookaheadDayData[];

  // User context
  globalRules?: string[];
  hasKidsCalendars: boolean;

  // Totals for quick reference
  totalEvents: number;
  totalDays: number;
}
