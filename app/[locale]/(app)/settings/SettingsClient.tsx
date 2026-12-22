'use client';

// The Settings screen, in the home's design (spec 2026-10-19 §4, §5; plan W1a): an AppScreen on the
// grouped ground, a header with its back, the sections of cards (language and place, summaries, when
// summaries arrive, events and reminders, and Sign in on the web: SignInMethods, spec 2026-11-02-web-sign-in §4,
// which saves each change itself), and a Save bar that stays at the bottom. Disconnect Google is not here: it sits in the
// Google calendars screen's Google account section (menu revamp, spec 2026-11-24 §4).
// - An account with no chat (made on famcal.bot; spec 2026-11-03-web-sign-up §4) has nothing that sets up chat messages: no
//   Summaries, no Timing, no Shabbat pause, voice input or alerts, no Pro notice. In their place the Telegram note
//   ("Briefings and reminders come in Telegram"; with push set up, "Turn on notifications, or connect Telegram, ...") with
//   Connect Telegram (telegram-connect-client.ts); no Events section either. After Telegram connects, everything shows on the
//   next load.
// - With notifications on in at least one browser (6c-2 §2.3; page-data's push.devices, then each turn on or off in the card)
//   such an account gets back what a notification can honour: the summary switch (its push hint, no count: not counted),
//   the hours and days, the alerts with the default alert and pickups, the reminder time (where page-data's
//   nativeRemindersSupported says so) and the pause; the note card goes. Voice, weather, the week ahead, 7 days, voice input
//   and the platform stay hidden.
// - "Notifications on this device" (PushCard), right above Sign in on the web, for an account with no chat while push is set
//   up (push.key); it saves itself, as Sign in on the web does.
//
// - Save stays on the page: the bar says "Saved" or what failed, and what was just saved becomes the
//   baseline the page compares against, so Save is on only while something differs. A save that changes the
//   language reloads this page in the new one. The request is /api/settings, as it has always been
//   (settings-body.ts).
// - The "Address me as" row (male or female) sits under the language: the voice show, the summaries and a partner's
//   calendar speak of the person in that gender.
// - The "Voice style" row (the two-host radio show or one calm voice) sits right under the Voice summary switch, only
//   while the switch is on; the voice notes of every kind follow it.
// - The community row ("Zmanim": Sephardi, Ashkenazi or Chabad) sits under the location: the zmanim a reminder can be set
//   to and the Shabbat and Yom Tov windows are counted at that place, by that community's set.
// - The pause switch ("Pause messages on Shabbat and Yom Tov") sits in the first card under the calendar: choosing a
//   calendar sets it as it sets the day chips (Jewish on, General off), and it is the person's to change after.
// - The Daf Yomi switch sits right under the pause, only while the Jewish calendar is picked, for every account; General hides
//   it and the stored value stays (the home's line, release 1 of spec 2026-11-19-responsive-home §6).
// - The location is a sheet (LocationSheet): a changed place is checked after the sheet closes, and Save
//   waits for the check and refuses a place that is not one.
// - What the alerts rows show follows the saved platform, not the one picked in the list: the list
//   changes the section only once it is saved.
// - Back has one owner, AppScreen (Telegram's BackButton, and the header's own back in a browser). It
//   closes the sheet that is open, else returns to the calendar in the saved language.

import { useId, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { REMINDER_TIME_STEP_MINUTES } from '@/src/lib/reminder-time';
import { weekdayOrder } from '@/src/lib/calendar-view/grid';
import { WEEKDAY_IDS_BY_INDEX } from '@/src/lib/calendar-view/repeat-model';
import type { WeekStart } from '@/src/lib/calendar-view/types';
import type { PlanStatus } from '@/src/lib/plan-glance';
import { planStatusWords } from '@/src/lib/plan-status-words';
import type { PlanId } from '@/src/config/plans';
import { readInitData } from '@/src/lib/read-init-data';
import { moveInApp } from '@/src/lib/locale-move';
import type { PushPageProps } from '@/src/lib/web-push-props';
import { connectButtonKey, connectLineKey, useTelegramConnect } from '@/src/lib/telegram-connect-client';
import { AppScreen } from '@/components/app-ui/AppScreen';
import { DayChips, type DayChip } from '@/components/app-ui/DayChips';
import { FORM_CSS, FormCard, FormRow, SaveBar, SwitchRow, ButtonRow, ValueRow, Chevron } from '@/components/app-ui/form-kit';
import { ListRow } from '@/components/app-ui/ListRow';
import { Notice } from '@/components/app-ui/Notice';
import { ScreenHeader, SectionLabel } from '@/components/app-ui/ScreenHeader';
import { TimePickerSheet } from '../dashboard/TimePickerSheet';
import SignInMethods from './SignInMethods';
import PushCard from './PushCard';
import AccountDelete from './AccountDelete';
import { LocationSheet, type LocationProblem } from './LocationSheet';
import { validateLocation } from './location-lookup';
import { refreshSkyTimes } from '@/src/lib/sky/sky-times';
import { buildSettingsBody, defaultsForCulture, sameSettings, toggleSummaryDay, valuesOf, type Gender, type SettingsValues } from './settings-body';

interface SubscriptionInfo {
  effectivePlan: string;
  textSummariesUsed: number;
  textSummariesLimit: number; // -1 means unlimited
  voiceSummariesUsed: number;
  voiceSummariesLimit: number; // -1 means unlimited
  remindersAllowed: boolean;
  isTrialing: boolean;
}

interface SettingsClientProps {
  userId: number;
  currentSettings: {
    language: string;
    gender: Gender;
    location: string;
    messagingPlatform: string;
    culture: string;
    textSummaryEnabled: boolean;
    voiceSummaryEnabled: boolean;
    /** "Voice style": the two-host show or one calm presenter (User.voiceFormat). */
    voiceFormat: SettingsValues['voiceFormat'];
    weatherEnabled: boolean;
    includeLookaheadInTomorrow: boolean;
    lookaheadAlways7Days: boolean;
    preferredMorningHour: number;
    preferredEveningHour: number;
    dailySummaryDays: number[];
    tomorrowSummaryDays: number[];
    remindersEnabled: boolean;
    defaultReminderMinutes: number | null;
    reminderTime: string; // HH:mm
    pickupRemindersEnabled: boolean;
    voiceInputEnabled: boolean;
    pauseOnShabbat: boolean;
    zmanimCommunity: string;
    dafYomi: boolean;
  };
  /**
   * Where the person's week starts (0 = Sunday ... 6 = Saturday), worked out on the server: the day chips
   * start there, as the calendar home does. Display order only; the saved days stay numbered from Sunday.
   */
  weekStart: WeekStart;
  remindersGloballyEnabled: boolean;
  /** FamCal reminders can be used (the native switch, Telegram, the plan): the reminder time applies. */
  nativeRemindersSupported: boolean;
  subscriptionInfo: SubscriptionInfo;
  /** The Plan row at the top: the plan's name (its effective plan, as the Subscription screen names it) and its one status line (src/lib/plan-glance.ts); null when the plan could not be read, and then the card is left out. */
  plan: { effectivePlan: PlanId; status: PlanStatus } | null;
  /** The person has Telegram and WhatsApp both: the platform choice shows only then (with one channel there is nothing to choose). */
  bothChannels: boolean;
  /** false: no chat at all (no Telegram, no WhatsApp): the chat-only cards and rows give way to the Telegram note. Absent: as before. */
  hasChat?: boolean;
  /** Notifications in this browser (web push spec §3.2): null inside Telegram and for an account with a chat, absent as before. */
  push?: PushPageProps | null;
  /** Delete account (spec 2026-11-07-b-features §B3): the row and its sheet; null for an admin account, absent as before (no row). */
  accountDelete?: { paidMonthRunning: boolean } | null;
}

/** The language names are each language's own, whatever language the page is in. */
const LANGUAGES = [
  { value: 'he', text: 'עברית' },
  { value: 'en', text: 'English' },
  { value: 'ru', text: 'Русский' },
];

const HOURS = Array.from({ length: 24 }, (_, hour) => ({ value: String(hour), text: `${String(hour).padStart(2, '0')}:00` }));

const ALERT_LEADS = [5, 10, 15, 30, 60];

/** One summary's days: the chips under its time, and the line that says why the last one cannot go. */
function SummaryDays({ label, days, weekStart, onToggle }: { label: string; days: number[]; weekStart: WeekStart; onToggle: (day: number) => void }) {
  const t = useTranslations('settings');
  const names = useTranslations('calendarHome');
  const hintId = useId();
  const last = days.length === 1;
  // The row starts on the person's week start, as the home's grid does; in Hebrew it starts on the right. The
  // days stay numbered from Sunday (0 = Sunday): each chip's id and what is saved are that number.
  const chips: DayChip[] = weekdayOrder(weekStart).map((index) => ({
    id: String(index),
    short: names('editor.repeat.dayShort', { weekday: WEEKDAY_IDS_BY_INDEX[index] }),
    full: names('editor.repeat.dayLong', { weekday: WEEKDAY_IDS_BY_INDEX[index] }),
    on: days.includes(index),
    pinned: last && days.includes(index),
  }));
  return (
    <div className="ch-form-chips">
      <span className="ch-form-hint">{label}</span>
      <DayChips label={label} days={chips} describedBy={hintId} onToggle={(id) => onToggle(Number(id))} />
      {last ? (
        <p id={hintId} className="ch-form-fixed">
          {t('oneDayStays')}
        </p>
      ) : null}
    </div>
  );
}

/** pushOffered: push is set up (page-data's push.key), so the note names the notifications too (6c-2 §2.3). */
function TelegramNote({ userId, locale, pushOffered }: { userId: number; locale: string; pushOffered: boolean }) {
  const t = useTranslations('settings');
  const c = useTranslations('telegramConnect');
  const connect = useTelegramConnect(userId, locale);
  const working = connect.phase === 'busy' || connect.phase === 'leaving';
  const line = connectLineKey(connect.phase);
  return (
    <>
      <FormCard>
        <FormRow label={pushOffered ? t('push.noteTitle') : t('noChat.title')} hint={pushOffered ? t('push.noteBody') : t('noChat.body')} />
        <button type="button" className="ch-form-row ch-action-row" disabled={working} aria-busy={working || undefined} onClick={connect.press}>
          {working ? <Loader2 size={16} className="ch-spin" aria-hidden="true" /> : null}
          {c(connectButtonKey(connect.phase))}
        </button>
      </FormCard>
      {line ? <Notice tone={line.problem ? 'error' : 'info'}>{c(line.key)}</Notice> : null}
    </>
  );
}

export default function SettingsClient({ userId, currentSettings, weekStart, remindersGloballyEnabled, nativeRemindersSupported, subscriptionInfo, plan, bothChannels, hasChat, push, accountDelete }: SettingsClientProps) {
  const t = useTranslations('settings');
  // The Plan row's words: the plan's name, and the Subscription screen's status phrases (the trial's days are the home's own banner line)
  const planNames = useTranslations('subscription.plans');
  const planScreen = useTranslations('subscription.screen');
  const banner = useTranslations('calendarHome.banner');
  const ui = useTranslations('ui');
  const router = useRouter();
  // The page's own language (the URL's): a move to another one is a full page load (moveInApp)
  const locale = useLocale();

  // What the page shows, and what was last saved (the server's values, then each save's).
  const [form, setForm] = useState<SettingsValues>(() => valuesOf(currentSettings));
  const [saved, setSaved] = useState<SettingsValues>(() => valuesOf(currentSettings));
  const [busy, setBusy] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  // The account's devices with notifications on (6c-2): the page's count, then each turn on or off in the card
  const [pushDevices, setPushDevices] = useState(push?.devices ?? 0);

  // The sheets: one is open at a time, and Back closes it. The sign-in and delete sections report their own.
  const [timeOpen, setTimeOpen] = useState(false);
  const [locationOpen, setLocationOpen] = useState(false);
  const [locationDraft, setLocationDraft] = useState('');
  const [signInClose, setSignInClose] = useState<(() => void) | null>(null);
  const [deleteClose, setDeleteClose] = useState<(() => void) | null>(null);

  // The check of a changed place. Save waits for it; a later edit makes an earlier answer stale.
  const [locationChecking, setLocationChecking] = useState(false);
  const [locationProblem, setLocationProblem] = useState<LocationProblem | null>(null);
  const lastCheck = useRef(0);

  const set = <K extends keyof SettingsValues>(key: K, value: SettingsValues[K]) => setForm((f) => ({ ...f, [key]: value }));

  const dirty = !sameSettings(form, saved);

  const openLocation = () => {
    setLocationDraft(form.location);
    setLocationOpen(true);
  };

  /**
   * Closing the sheet: a changed place is shown at once and checked; the check may normalize it. A place that
   * carries a problem is checked again even when it is unchanged (a check that could not be made is retried by
   * closing the sheet again, and the same bad name typed again is not let through). Save never turns on for a
   * place that failed its check: the problem stays until a check clears it.
   */
  const closeLocation = async () => {
    setLocationOpen(false);
    const place = locationDraft;
    if (place === form.location && locationProblem === null) return;
    set('location', place);
    const check = ++lastCheck.current;
    setLocationProblem(null);
    setLocationChecking(true);
    const result = await validateLocation(place, userId);
    if (check !== lastCheck.current) return;
    setLocationChecking(false);
    if (result.kind === 'valid') {
      if (result.normalized !== place) set('location', result.normalized);
    } else {
      setLocationProblem(result.kind);
    }
  };

  const backHandler = () => {
    if (timeOpen) setTimeOpen(false);
    else if (locationOpen) void closeLocation();
    else if (signInClose) signInClose();
    else if (deleteClose) deleteClose();
    else moveInApp(router, `/${saved.language}/dashboard?user_id=${userId}`, locale);
  };

  const save = async () => {
    if (busy || !dirty || locationChecking || locationProblem) return;
    const posting = form;
    setBusy(true);
    setSaveFailed(false);
    setJustSaved(false);
    try {
      const response = await fetch(`/api/settings?user_id=${userId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildSettingsBody(posting, nativeRemindersSupported, readInitData() || undefined)),
      });
      if (!response.ok) throw new Error(`Failed to save settings (${response.status})`);
      // A new place (and with it the zone) or another zmanim set moves the day's times: the sky asks for them again now
      // (spec 2026-12-21 §6.1), so it turns at the new place's sunrise today
      if (posting.location.trim() !== saved.location.trim() || posting.zmanimCommunity !== saved.zmanimCommunity) refreshSkyTimes(userId);
      setSaved(posting);
      setJustSaved(true);
      // The page is in the language it was opened in: a new one reloads it (a full page load, src/lib/locale-move.ts).
      if (posting.language !== saved.language) moveInApp(router, `/${posting.language}/settings?user_id=${userId}`, locale, 'replace');
    } catch (error) {
      console.error('[settings] save failed:', error);
      setSaveFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const alertsAllowed = remindersGloballyEnabled && subscriptionInfo.remindersAllowed;
  const alertsOn = form.remindersEnabled && alertsAllowed;
  // The alerts rows follow the saved platform: picking another one changes them once it is saved.
  const telegramReaches = saved.messagingPlatform !== 'whatsapp';
  // No chat at all (6c-1): nothing on this page may set up a chat message...
  const noChat = hasChat === false;
  // ...unless a browser of the account has notifications on (6c-2 §2.3): then the rows a notification can honour come back
  const byPush = noChat && Boolean(push?.key) && pushDevices > 0;
  const chatOnly = noChat && !byPush;
  const alertRows = byPush || (telegramReaches && !noChat);
  const usage = (used: number, limit: number) => (limit > 0 ? t('usage', { used, limit }) : undefined);

  return (
    <AppScreen ground="grouped" onBack={backHandler}>
      <style>{FORM_CSS}</style>
      <ScreenHeader title={t('title')} backLabel={ui('back')} onBack={backHandler} />
      <div className="ch-form-page ch-form-page-grouped">
        {/* The plan at a glance, first: its name and one status line; a tap opens the Subscription screen, which comes back here */}
        {plan ? (
          <>
            <SectionLabel>{planScreen('title')}</SectionLabel>
            <FormCard>
              <ListRow
                title={planNames(`${plan.effectivePlan.toLowerCase() as Lowercase<PlanId>}.name`)}
                meta={planStatusWords(plan.status, { earlyAccess: () => planScreen('earlyAccessNote'), trial: (days) => banner('trial', { count: days }), activeUntil: (date) => planScreen('activeUntil', { date }) }, saved.language)}
                onClick={() => moveInApp(router, `/${saved.language}/subscription?user_id=${userId}&from=settings`, locale)}
              />
            </FormCard>
          </>
        ) : null}

        <SectionLabel>{t('sections.place')}</SectionLabel>
        <FormCard>
          <ValueRow label={t('language.label')} hint={t('language.hint')} value={form.language} options={LANGUAGES} onChange={(value) => set('language', value)} />
          {/* How the voice show and the summaries address the person: a grammatical choice, so it sits beside the language. */}
          <ValueRow
            label={t('gender.label')}
            value={form.gender}
            options={[
              { value: 'male', text: t('gender.male') },
              { value: 'female', text: t('gender.female') },
            ]}
            onChange={(value) => set('gender', value === 'female' ? 'female' : 'male')}
          />
          <ButtonRow
            label={t('location.label')}
            hint={locationChecking ? t('location.checking') : t('location.hint')}
            value={form.location || t('location.notSet')}
            error={locationProblem ? t(locationProblem === 'notFound' ? 'location.notFound' : 'location.checkFailed') : null}
            onClick={openLocation}
          />
          {/* Whose zmanim: they are counted at the place above (a reminder by zman, the Shabbat and Yom Tov pause). */}
          <ValueRow
            label={t('zmanim.label')}
            hint={t('zmanim.hint')}
            value={form.zmanimCommunity}
            options={[
              { value: 'sephardi', text: t('zmanim.sephardi') },
              { value: 'ashkenazi', text: t('zmanim.ashkenazi') },
              { value: 'chabad', text: t('zmanim.chabad') },
            ]}
            onChange={(value) => set('zmanimCommunity', value)}
          />
          <ValueRow
            label={t('culture.label')}
            hint={t('culture.hint')}
            value={form.culture}
            options={[
              { value: 'default', text: t('culture.general') },
              { value: 'jewish', text: t('culture.jewish') },
            ]}
            onChange={(value) => setForm((f) => ({ ...f, culture: value, ...defaultsForCulture(value) }))}
          />
          {/* Under the calendar, whose choice sets it, and in the place card: the pause is counted at the place (sunset to nightfall). It pauses chat messages and notifications: none to pause with neither. */}
          {chatOnly ? null : <SwitchRow label={t('pause.label')} hint={t('pause.hint')} checked={form.pauseOnShabbat} onChange={(on) => set('pauseOnShabbat', on)} />}
          {/* The home's Daf Yomi line, not a message: every account sees it, while the Jewish calendar is picked. The stored value stays when General is picked. */}
          {form.culture === 'jewish' ? <SwitchRow label={t('dafYomi.label')} hint={t('dafYomi.hint')} checked={form.dafYomi} onChange={(on) => set('dafYomi', on)} /> : null}
          {bothChannels ? (
            <ValueRow
              label={t('platform.label')}
              value={form.messagingPlatform}
              options={[
                { value: 'telegram', text: 'Telegram' },
                { value: 'whatsapp', text: 'WhatsApp' },
                { value: 'all', text: t('platform.both') },
              ]}
              onChange={(value) => set('messagingPlatform', value)}
            />
          ) : null}
        </FormCard>

        {chatOnly ? (
          <TelegramNote userId={userId} locale={saved.language} pushOffered={Boolean(push?.key)} />
        ) : (
          <>
            <SectionLabel>{t('sections.summaries')}</SectionLabel>
            <FormCard>
              {/* As a notification (6c-2): the day's short list, no AI, so no count of the plan's summaries (spec decision 6) */}
              <SwitchRow
                label={t('text.label')}
                hint={byPush ? t('push.textHint') : t('text.hint')}
                note={byPush ? undefined : usage(subscriptionInfo.textSummariesUsed, subscriptionInfo.textSummariesLimit)}
                checked={form.textSummaryEnabled}
                onChange={(on) => set('textSummaryEnabled', on)}
              />
              {/* Voice, the weather and the week ahead need a chat: a notification can't carry them */}
              {noChat ? null : (
                <>
                  <SwitchRow
                    label={t('voice.label')}
                    hint={t('voice.hint')}
                    note={usage(subscriptionInfo.voiceSummariesUsed, subscriptionInfo.voiceSummariesLimit)}
                    checked={form.voiceSummaryEnabled}
                    onChange={(on) => set('voiceSummaryEnabled', on)}
                  />
                  {/* How the voice notes sound: only while there are voice notes. The show stays everyone's default. */}
                  {form.voiceSummaryEnabled ? (
                    <ValueRow
                      label={t('voiceFormat.label')}
                      value={form.voiceFormat}
                      options={[
                        { value: 'show', text: t('voiceFormat.show') },
                        { value: 'calm', text: t('voiceFormat.calm') },
                      ]}
                      onChange={(value) => set('voiceFormat', value === 'calm' ? 'calm' : 'show')}
                    />
                  ) : null}
                  <SwitchRow label={t('weather.label')} hint={t('weather.hint')} checked={form.weatherEnabled} onChange={(on) => set('weatherEnabled', on)} />
                  <SwitchRow label={t('weekAhead.label')} hint={t('weekAhead.hint')} checked={form.includeLookaheadInTomorrow} onChange={(on) => set('includeLookaheadInTomorrow', on)} />
                  <SwitchRow label={t('sevenDays.label')} hint={t('sevenDays.hint')} checked={form.lookaheadAlways7Days} onChange={(on) => set('lookaheadAlways7Days', on)} />
                </>
              )}
            </FormCard>

            <SectionLabel>{t('sections.timing')}</SectionLabel>
            <FormCard>
              <ValueRow label={t('morning.label')} value={String(form.preferredMorningHour)} options={HOURS} valueDir="ltr" onChange={(value) => set('preferredMorningHour', Number(value))} />
              <SummaryDays label={t('morning.days')} days={form.dailySummaryDays} weekStart={weekStart} onToggle={(day) => set('dailySummaryDays', toggleSummaryDay(form.dailySummaryDays, day))} />
              <ValueRow label={t('evening.label')} value={String(form.preferredEveningHour)} options={HOURS} valueDir="ltr" onChange={(value) => set('preferredEveningHour', Number(value))} />
              <SummaryDays label={t('evening.days')} days={form.tomorrowSummaryDays} weekStart={weekStart} onToggle={(day) => set('tomorrowSummaryDays', toggleSummaryDay(form.tomorrowSummaryDays, day))} />
            </FormCard>
          </>
        )}

        {/* Every row here needs a way to reach the person: a chat, or with no chat a browser with notifications on (the reminder time also needs FamCal reminders: nativeRemindersSupported). */}
        {chatOnly ? null : (
          <>
            <SectionLabel>{t('sections.events')}</SectionLabel>
            <FormCard>
              {noChat ? null : <SwitchRow label={t('voiceInput.label')} hint={t('voiceInput.hint')} checked={form.voiceInputEnabled} onChange={(on) => set('voiceInputEnabled', on)} />}
              {alertRows ? (
                <>
                  <SwitchRow
                    label={t('alerts.label')}
                    hint={!remindersGloballyEnabled ? t('alerts.comingSoon') : byPush ? t('push.alertsHint') : t('alerts.hint')}
                    checked={alertsOn}
                    disabled={!alertsAllowed}
                    onChange={(on) => set('remindersEnabled', on)}
                  />
                  {alertsOn ? (
                    <>
                      <ValueRow
                        label={t('defaultAlert.label')}
                        hint={t('defaultAlert.hint')}
                        value={String(form.defaultReminderMinutes)}
                        options={ALERT_LEADS.map((minutes) => ({ value: String(minutes), text: t('defaultAlert.option', { minutes }) }))}
                        onChange={(value) => set('defaultReminderMinutes', Number(value))}
                      />
                      <SwitchRow label={t('pickup.label')} hint={t('pickup.hint')} checked={form.pickupRemindersEnabled} onChange={(on) => set('pickupRemindersEnabled', on)} />
                    </>
                  ) : null}
                </>
              ) : null}
              {nativeRemindersSupported ? <ButtonRow label={t('reminderTime')} hint={t('reminderTimeHelp')} value={form.reminderTime} valueDir="ltr" onClick={() => setTimeOpen(true)} /> : null}
            </FormCard>
          </>
        )}
        {alertRows && remindersGloballyEnabled && !subscriptionInfo.remindersAllowed ? (
          <Notice action={{ label: t('alerts.seePlans'), onClick: () => moveInApp(router, `/${saved.language}/subscription?user_id=${userId}`, locale) }}>{t('alerts.proOnly')}</Notice>
        ) : null}

        {noChat && push?.key ? <PushCard userId={userId} push={push} onDevices={setPushDevices} /> : null}
        <SignInMethods userId={userId} onSheet={(close) => setSignInClose(() => close)} />
        {/* Send feedback: a navigation row (not a sheet), in its own card; the Feedback screen comes back here */}
        <FormCard>
          <button type="button" className="ch-form-row" onClick={() => moveInApp(router, `/${saved.language}/feedback?user_id=${userId}&from=settings`, locale)}>
            <span className="ch-form-label">
              <span>{t('feedbackRow')}</span>
            </span>
            <Chevron />
          </button>
        </FormCard>
        {accountDelete ? <AccountDelete userId={userId} paidMonthRunning={accountDelete.paidMonthRunning} onSheet={(close) => setDeleteClose(() => close)} /> : null}
      </div>

      <SaveBar
        sticky
        label={ui('save')}
        busy={busy}
        disabled={!dirty || locationChecking || locationProblem !== null}
        status={justSaved && !dirty ? ui('saved') : null}
        error={saveFailed ? t('saveFailed') : null}
        onSave={save}
      />

      {/* Not lazy: there is no error boundary on this page, so a chunk that failed to load would take the whole screen with it. */}
      {timeOpen ? (
        <TimePickerSheet
          label={t('reminderTime')}
          value={form.reminderTime}
          step={REMINDER_TIME_STEP_MINUTES}
          onPick={(time) => {
            setTimeOpen(false);
            set('reminderTime', time);
          }}
          onClose={() => setTimeOpen(false)}
        />
      ) : null}
      {locationOpen ? <LocationSheet draft={locationDraft} onDraft={setLocationDraft} checking={locationChecking} problem={locationProblem} onClose={() => void closeLocation()} /> : null}
    </AppScreen>
  );
}
