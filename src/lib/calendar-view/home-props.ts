// The calendar home's props: what the dashboard's page-data hands PageGate, and PageGate
// hands CalendarHome (Plan D). Type-only and
// client-safe: it imports only types, so page-data, PageGate and the home's client bundle
// can all read it.

import type { GoogleState } from '../google-state';
import type { SourceName } from './types';
import type { MonthMode } from './month-mode';
import type { PushProps } from '../web-push-client';

/**
 * Which ways of adding things this user can use, for the empty Agenda's hint (Ruling
 * R10). page-data computes them: `reminders` from getReminderSupport (a FamCal calendar,
 * Telegram and the native-reminders switch), `voiceEvents` from the voice_events feature.
 * `addByTap` and `whatsAppEvents` are the home's own (never on the wire): an account with no chat adds in the app only,
 * so the hint says to tap "+" and names no bot (6c-1), and one with WhatsApp and no Telegram is told what works there.
 */
export type HomeHints = { reminders: boolean; voiceEvents: boolean; addByTap?: boolean; whatsAppEvents?: boolean };

export type CalendarHomeProps = {
  user: { id: number; name: string; isAdmin: boolean };
  locale: string;
  /** The sources the home asks for (the server's sourcesFor): FamCal for everyone, Google with a token. */
  sources: readonly SourceName[];
  /** A Google token is stored: the location banner is not needed when Google can tell the zone. */
  googleConnected: boolean;
  /** Never connected, choosing calendars, reconnecting, or connected (spec §2). The banners and the menu follow it. */
  googleState: GoogleState;
  hints: HomeHints;
  /**
   * The account has a Telegram id. The "Open FamCal in Telegram" banner shows in a browser only when this is false (a
   * WhatsApp-only account). Absent means unknown: no banner.
   */
  hasTelegram?: boolean;
  /**
   * false: the account has no chat (no Telegram, no WhatsApp; made on famcal.bot): no Send to chat, the Connect Telegram
   * banner in a browser, and the empty state's "tap +" hint. Absent means it has one, as before.
   */
  hasChat?: boolean;
  /**
   * The trial's days left, for the home's trial banner (spec §7.2); null when there is no
   * trial (or the user is an early adopter). Absent means unknown: no banner.
   */
  trialDaysLeft?: number | null;
  /**
   * Whether a location is set, for "Set your location for the right times" (spec §7.2).
   * Absent means unknown: no banner.
   */
  hasLocation?: boolean;
  /**
   * The "always show 7 days" setting, for the Send sheet's This week dates (the bot's week
   * ends a day before the next one starts, or 7 days on with it). Absent means unknown:
   * no dates for This week.
   */
  lookahead7?: boolean;
  /**
   * The calendar setting is Jewish (culture 'jewish'): the header shows the sun button for today's zmanim. Absent or
   * false means no button. It is the setting itself, not hebrewDates (the Hebrew language or an Israeli zone also show
   * Hebrew dates).
   */
  jewish?: boolean;
  /**
   * Show the day's Daf Yomi page under each Agenda day and the Month's selected day. On only when the setting is on and
   * the calendar is Jewish (page-data decides); absent means off.
   */
  dafYomi?: boolean;
  /** The Month's months: 'hebrew' only for a Jewish calendar whose person chose it (page-data decides); absent means Gregorian. */
  monthMode?: MonthMode;
  /**
   * This browser's notifications (6c-2, page-data's push): the "Get reminders on this device" banner and the open's check.
   * Null inside Telegram and with a chat; absent: as before.
   */
  push?: PushProps | null;
};
