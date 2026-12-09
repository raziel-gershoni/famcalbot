'use client';

// The editor (home editing spec §2, §4; the mockups' NewEvent, NewReminder and Edit): a
// full-height sheet with Cancel and the title in a header, a scrolling body of grouped
// cards, and a sticky Save bar. One form for a new item and for an edit.
//
// - New: an Event | Reminder switch when both kinds apply; an event has title, location,
//   all day, starts, ends (moving the start keeps the duration), repeat, calendar and
//   notes; a reminder has title, when (a date, and a time with "At a set time"), repeat,
//   and For when the partner can be pinged.
// - Edit: the same fields prefilled from the item's edit info, with the Repeat row (its value
//   is the repeat in words; it opens the Repeat sheet, RepeatSheet.tsx, whose Done applies a
//   draft: the stored rule is selected, a rule the sheet can't say is a first choice "Current:
//   <words>", an end is kept; with the home's Hebrew dates on and a FamCal calendar, also "every
//   year on the Hebrew date", worded from the stored anchor or the form's start day), the
//   Calendar row (the item's move targets) and, for a reminder's
//   creator, the For row. Where the info doesn't allow a row, its value stays text. What a
//   Save applies to is editor-model's scopePlan: a repeat change is from this occurrence on
//   with no question, a calendar or recipient change on a series asks 'this one and the
//   ones after' or 'all', a day move on a set-weekdays series is this one's, or, when its
//   rule is one the sheet can say, from this one on with the shown spec sent again (restatedRepeat).
//   A Calendar row pick of the other kind (FamCal and Google) is the cross-source move
//   ("Google as a connection" §5): its row says that alerts and colour follow the new calendar
//   (and that the partner will see it there), Save refuses it beside any other change ("Save
//   the move on its own first."), and a series asks only "All of them". An item that can't
//   cross says why under the row.
// - A reminder's When card offers "By zman" under "At a set time" (a Notice says when no location is saved, and the
//   switch is off then): the card gains the zman (a ValueRow of the community's zmanim, named with their opinion, and
//   "halachic hours after sunrise"), its hours (a StepperRow), the offset (a StepperRow in steps of 5, with Before | After
//   once it is not 0) and a line with today's time at the person's place (LTR). The times come in the editor info: the
//   client only adds the offset. A reminder by zman is date-only, so the time pill and "At a set time" go while it is on.
// - Cancel asks "Discard your changes?" only when something changed. The container's
//   BackButton calls the same thing through `cancelRef`: it closes a sheet on top first,
//   then cancels.
// - The container owns the request (`onSave`): this sheet validates first (the inline
//   errors, which stay live after the first tap on Save), and shows what the request came
//   to: an error above Save, or nothing, because on success the container closes it. Save
//   is disabled while a request is in flight.
// - Nothing is sent when an edit changed nothing: Save just closes.

import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { DEFAULT_REMINDER_TIME } from '@/src/lib/reminder-time';
import { HOURS_PICK, ZMAN_HOURS_MAX, ZMAN_HOURS_MIN, ZMAN_OFFSET_MAX_MIN, ZMAN_OFFSET_STEP_MIN, type ZmanimInfo } from '@/src/lib/calendar-view/zman-spec';
import {
  allOfThem,
  checkForm,
  clockIn,
  effectiveAllDay,
  isByZman,
  pickZman,
  setTimeMode,
  zmanPreviewMs,
  crossesKinds,
  repeatDayOf,
  hebrewAnchorOf,
  isDirty,
  isHebrewRepeat,
  isNativeCalendar,
  isRealDay,
  moveStart,
  movesDay,
  repeatWords,
  scopePlan,
  setAllDay,
  showsBirthday,
  setKind,
  spanOf,
  storedChoice,
  updateBody,
  type EditorForm,
  type FieldErrors,
  type FieldName,
  type ScopePlan,
} from '@/src/lib/calendar-view/editor-model';
import { minYearFor, MIN_YEAR_BIRTH } from '@/src/lib/calendar-view/year-limits';
import { type CustomSeed, sameRepeat, toGregorian } from '@/src/lib/calendar-view/repeat-model';
import type { WeekStart } from '@/src/lib/calendar-view/types';
import type { EditScope, EditorCalendar, ForWho, ItemEditInfoResponse, ItemKind, RuleChoice } from '@/src/lib/calendar-view/editor-types';
import { formatDayMonth } from '@/src/lib/calendar-view/format';
import { ALERT_LEADS, leadParts } from '@/src/lib/calendar-view/alert-leads';
import { BottomSheet } from '@/components/app-ui/BottomSheet';
import { Notice } from '@/components/app-ui/Notice';
import { RepeatSheet } from './RepeatSheet';
import { zmanName } from '@/src/lib/calendar-view/zman-words';
import { endOfInfo, infoText, repeatFormText, withEndText, type WordsContext } from './repeat-words';
import { ButtonRow, Chevron, FORM_CSS, FormCard, FormRow, RadioPair, SaveBar, Segmented, StepperRow, SwitchRow, TextField, ValueRow, type SelectOption } from '@/components/app-ui/form-kit';
import { ClipboardPaste } from 'lucide-react';
import { EDITOR_FORM_CSS, PillRow, preloadPickers } from './form-kit';
import { ConfirmSheet, ScopeSheet, useErrorText, type SubmitError } from './ScopeSheet';

/** What the container's request came to. On `ok` the container closes the editor. */
export type SaveOutcome =
  | { kind: 'ok' }
  | { kind: 'error'; error: SubmitError; field?: FieldName; move?: MoveNote; fieldError?: 'errSeriesYear' };

/** A move to the other kind of calendar the server refused: saved with other changes, or what can't cross ("Google as a connection" §5). */
export type MoveNote = 'moveAlone' | 'moveMeet' | 'moveHebrew' | 'moveRepeat';

export interface EditorSheetProps {
  mode: 'create' | 'edit';
  initial: EditorForm;
  /** The kinds that apply (new), the writable calendars (new, and the names of an edit's move targets) and the partner. */
  kinds?: { event: boolean; reminder: boolean };
  calendars?: EditorCalendar[];
  partner?: { name: string; canRemind: boolean; alertsOn?: boolean } | null;
  /** The home shows Hebrew dates: with a FamCal calendar, the Repeat row offers the Hebrew choice (hebrew-repeats spec §4). */
  hebrewDates?: boolean;
  /** The user's reminder time (HH:mm), which a date-only reminder pings at; 09:00 until the editor info arrives. */
  reminderTime?: string;
  /** An alert can reach the user (EditorInfoResponse.alertsOn): the Alert row shows only then. */
  alertsOn?: boolean;
  /** The user's default lead in minutes, which the Alert row's "Default" names. */
  defaultLead?: number;
  /** What a reminder by zman needs (EditorInfoResponse.zmanim): the community's zmanim, and today's time of each at the person's place. */
  zmanim?: ZmanimInfo;
  /** The user's zone, in which the zman preview's time is read (an edit's info carries its own). */
  tz?: string;
  /** The Notice about the location links to Settings. */
  onOpenSettings?: () => void;
  /** The server's today and the week's first day, for the date sheet. */
  today?: string;
  weekStart?: WeekStart;
  /** A date or time sheet opened or closed: the container locks Telegram's vertical swipes while one is open. */
  onPickerChange?: (open: boolean) => void;
  /** Edit: the item's edit info and key. */
  info?: ItemEditInfoResponse;
  itemKey?: string;
  /**
   * The form to begin with when it isn't `initial` (Fill from text: a new item the reader found, or an edit with the
   * change filled in). `initial` stays what Cancel compares with and what an edit's save diffs against.
   */
  prefill?: EditorForm;
  /** A new item's "Fill from text" row (fill-from-text spec, decision 1): shown when given. */
  onFill?: () => void;
  onSave: (form: EditorForm, scope: EditScope) => Promise<SaveOutcome>;
  /** Closes the editor, with no save. */
  onClose: () => void;
  /** The container's BackButton asks the editor to cancel through this. */
  cancelRef: MutableRefObject<(() => void) | null>;
}

/** The copy of each inline note under the Save button. */
const INLINE_NOTE_KEY = {
  dayMove: 'scope.dayMoveNote',
  dayMoveAlone: 'editor.dayMoveAlone',
  moveAlone: 'editor.moveAlone',
  moveMeet: 'editor.move.reasons.meet',
  moveHebrew: 'editor.move.reasons.hebrew',
  moveRepeat: 'editor.move.reasons.repeat',
} as const;
type InlineNote = keyof typeof INLINE_NOTE_KEY;

export function EditorSheet({ mode, initial, kinds, calendars = [], partner, hebrewDates = false, reminderTime = DEFAULT_REMINDER_TIME, alertsOn = false, defaultLead = 0, zmanim, tz: userTz, onOpenSettings, today = '', weekStart = 0, onPickerChange, info, itemKey, prefill, onFill, onSave, onClose, cancelRef }: EditorSheetProps) {
  const t = useTranslations('calendarHome');
  const locale = useLocale();
  const [start] = useState(initial);
  const [form, setForm] = useState<EditorForm>(prefill ?? initial);
  const [showErrors, setShowErrors] = useState(false);
  /** A field the server refused, and what its row says (errField unless the server named why). */
  const [serverField, setServerField] = useState<{ field: FieldName; key: 'errField' | 'errSeriesYear' | 'errRepeat' } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SubmitError | null>(null);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  /** The date or time sheet that is open, and for which row: it closes before the scope sheet and the editor do. */
  const [picker, setPicker] = useState<{ row: 'start' | 'end' | 'repeatEnd'; which: 'date' | 'time' } | null>(null);
  /** The Repeat sheet is open. It counts as an open picker (the container locks Telegram's swipes), and closes first on Back. */
  const [repeatOpen, setRepeatOpen] = useState(false);
  const pickerIsOpen = picker !== null || repeatOpen;
  // The first tap on a pill finds the sheets already loaded.
  useEffect(() => {
    preloadPickers();
  }, []);
  useEffect(() => {
    onPickerChange?.(pickerIsOpen);
    return () => onPickerChange?.(false);
  }, [pickerIsOpen, onPickerChange]);
  /** The inline line Save shows when it can't save as it is (a day move beside a calendar or recipient change). */
  const [inlineNote, setInlineNote] = useState<InlineNote | null>(null);
  const errorText = useErrorText(error);
  /** The last real start day: the repeat choices keep their words while a date is being typed. */
  const [lastDay, setLastDay] = useState(isRealDay((prefill ?? initial).startDay, MIN_YEAR_BIRTH) ? (prefill ?? initial).startDay : '');
  if (isRealDay(form.startDay, MIN_YEAR_BIRTH) && form.startDay !== lastDay) setLastDay(form.startDay);
  /** The last real length: what a start typed through years that aren't real moves the end by. */
  const [heldSpan, setHeldSpan] = useState(() => spanOf(prefill ?? initial));
  const span = spanOf(form);
  if (span && (span.allDay !== heldSpan?.allDay || span.size !== heldSpan.size)) setHeldSpan(span);

  const edit = mode === 'edit';
  const reminder = form.kind === 'reminder';
  const errors: FieldErrors = showErrors ? checkForm(form, info) : {};
  if (serverField && !errors[serverField.field]) errors[serverField.field] = serverField.key;
  const errorOf = (field: FieldName): string | null => {
    const key = errors[field];
    return key ? t(`editor.errors.${key}`, { max: field === 'title' ? 200 : field === 'location' ? 200 : 2000 }) : null;
  };

  const change = (next: EditorForm) => {
    setForm(next);
    setError(null);
    setServerField(null);
    setInlineNote(null);
  };

  // Cancel: a sheet on top closes first, then the editor, asking only when something changed.
  const cancel = () => {
    if (saving) return;
    if (picker) setPicker(null);
    else if (repeatOpen) setRepeatOpen(false);
    else if (scopeOpen) setScopeOpen(false);
    else if (discardOpen) setDiscardOpen(false);
    else if (isDirty(form, start, info)) setDiscardOpen(true);
    else onClose();
  };
  const cancelNow = useRef(cancel);
  useEffect(() => {
    cancelNow.current = cancel;
  });
  useEffect(() => {
    const ref = cancelRef;
    ref.current = () => cancelNow.current();
    return () => {
      ref.current = null;
    };
  }, [cancelRef]);

  const run = async (scope: EditScope) => {
    setSaving(true);
    setError(null);
    const outcome = await onSave(form, scope);
    setSaving(false);
    if (outcome.kind === 'error') {
      setScopeOpen(false);
      // The series would start outside its years: the start row says so (no day note, no "Couldn't save").
      if (outcome.fieldError) {
        setServerField({ field: outcome.field ?? 'start', key: outcome.fieldError });
        return;
      }
      // The repeat the server refused (a limit, a "last" the start can't hold): said under the Repeat row, with no line above Save.
      if (outcome.field === 'repeat') {
        setServerField({ field: 'repeat', key: 'errRepeat' });
        return;
      }
      // A refused day move for more than this one: the rule fixes the days (it changed after
      // the sheet opened, so the choices offered it), and retrying would fail the same way.
      if (edit && info && outcome.field === 'start' && scope !== 'single' && movesDay(form, start, info.tz, info.series.zone)) setInlineNote('dayMove');
      else if (outcome.move) setInlineNote(outcome.move);
      else setError(outcome.error);
      if (outcome.field) setServerField({ field: outcome.field, key: 'errField' });
    }
  };
  const save = () => {
    if (saving) return;
    setShowErrors(true);
    if (Object.keys(checkForm(form, info)).length > 0) return;
    if (!edit) {
      void run('single');
      return;
    }
    if (!itemKey || !info || updateBody(form, start, itemKey, 'single', info) === null) {
      onClose();
      return;
    }
    const decided: ScopePlan = scopePlan(form, start, info);
    if (decided.kind === 'refuse') setInlineNote(decided.note);
    else if (decided.kind === 'sheet') setScopeOpen(true);
    else void run(decided.kind === 'following' ? 'following' : 'single');
  };
  const plan: ScopePlan | null = edit && info ? scopePlan(form, start, info) : null;

  // The Repeat row (editor upgrades spec §3): its value is the repeat in words, and it opens the
  // Repeat sheet. A stored rule the sheet can't say ('custom') is worded from the server's rule
  // info and offered there as the first choice, "Current: <words>", kept unless another is made.
  const day = lastDay;
  const stored: RuleChoice = edit && info ? storedChoice(info) : 'none';
  // The Hebrew choice (hebrew-repeats spec §4): offered with Hebrew dates and a FamCal calendar
  // (a reminder is always FamCal's); an item that already has one shows its words to anyone.
  const famcalTarget = edit ? info?.source !== 'google' : reminder || isNativeCalendar(form.calendarId);
  const hebrewOffered = hebrewDates && famcalTarget;
  /** Where a new part would be anchored: the form's start day, in the series' zone on an edit. */
  const startDayInZone = repeatDayOf({ startDay: day, startTime: form.startTime, allDay: form.allDay }, edit ? info : undefined);
  const storedAnchor = edit && info ? hebrewAnchorOf(info) : null;
  const dayMoved = edit && info ? movesDay(form, start, info.tz, info.series.zone) : false;
  /** A Hebrew repeat's date: the stored anchor's (never the opened occurrence's, which may be a rolled day) unless the start moved, else the start's. */
  const anchorDay = storedAnchor && (isHebrewRepeat(start.repeat) || stored === 'hebrew' || !dayMoved) ? storedAnchor : startDayInZone;
  const wordsCtx: WordsContext = { startDay: startDayInZone, weekStart, anchorDay };
  const customOwn = start.repeat === 'custom' && info ? (info.series.rule?.words ?? infoText(t, locale, repeatWords(info.series.repeat, info.series.start), weekStart)) : null;
  const customEnded = customOwn === null ? null : withEndText(t, locale, customOwn, endOfInfo(info?.series.repeat ?? null, info?.series.rule?.until));
  const custom = start.repeat === 'custom' ? { choice: customEnded === null ? t('editor.repeat.currentPlain') : t('editor.repeat.current', { words: customEnded }), summary: customEnded ?? t('editor.repeat.currentPlain') } : null;
  /** What leaving a rule the sheet can't say carries into the spec that replaces it: its end (a count stays a count), and its interval for the same frequency. */
  const customSeed: CustomSeed | undefined =
    start.repeat === 'custom' && info
      ? { ...(info.series.repeat ? { freq: info.series.repeat.hebrew ? ('hebrew' as const) : info.series.repeat.freq, interval: info.series.repeat.interval } : {}), ...(info.series.repeat?.count !== undefined ? { count: info.series.repeat.count } : endOfInfo(info.series.repeat, info.series.rule?.until)) }
      : undefined;
  const repeatValue = form.repeat === 'custom' ? (custom?.summary ?? t('editor.repeat.currentPlain')) : repeatFormText(t, locale, form.repeat, wordsCtx);
  /** Under the Repeat row, once the rule is changed from a later occurrence: the earlier ones keep theirs. */
  const fromHereHint =
    edit && info && info.series.recurring && info.series.first === false && form.repeat !== 'custom' && !sameRepeat(form.repeat, start.repeat, startDayInZone)
      ? t('editor.repeat.fromHere', { date: formatDayMonth(info.occurrence.start.slice(0, 10), locale) })
      : undefined;
  /** Under the Hebrew yearly choice: the count of years starts from the date entered, so it should be the original one. */
  const countHint = isHebrewRepeat(form.repeat) ? t('editor.repeat.hebrewCountHint') : undefined;
  const repeatHint = [fromHereHint, countHint].filter(Boolean).join(' ') || undefined;

  const toOption = (c: EditorCalendar): SelectOption => ({
    value: c.id,
    text: c.mine || !c.ownerName ? c.name : t('editor.partnerCalendar', { calendar: c.name, name: c.ownerName }),
    color: c.color,
  });
  const calendarOptions: SelectOption[] = calendars.map(toOption);
  /** An edit's Calendar row: the calendars the item may be on, its own included; fewer than two and it stays text. */
  const moveOptions: SelectOption[] =
    edit && info?.canMoveCalendar && info.moveTargets
      ? info.moveTargets.flatMap((id) => {
          const c = calendars.find((x) => x.id === id);
          return c ? [toOption(c)] : [];
        })
      : [];

  const kindOptions: { value: ItemKind; text: string }[] = [
    { value: 'event', text: t('editor.kind.event') },
    { value: 'reminder', text: t('editor.kind.reminder') },
  ];
  const showKindSwitch = !edit && !!kinds && kinds.event && kinds.reminder;
  const canPartner = !edit && reminder && !!partner && partner.canRemind;
  /** An edit's For row, for the reminder's creator: Me | the partner (by the name the info or the editor gave). */
  const partnerName = edit && reminder && info?.canChangeRecipient ? (info.forName ?? partner?.name ?? null) : null;
  /** The For row's partner choice, on create or edit: its name, or null when there is no row. */
  const forPartnerName = canPartner && partner ? partner.name : partnerName;
  const showCalendarRow = !reminder && (edit ? moveOptions.length > 1 : calendarOptions.length > 0);
  // The move to the other kind of calendar ("Google as a connection" §5): picked, its row says
  // what follows the new calendar (and that the partner will see it, on a calendar they see);
  // not possible, it says why.
  const crossPicked = edit && crossesKinds(form, start);
  const moveReasonText = edit && info?.moveReason ? t(`editor.move.reasons.${info.moveReason}`) : null;
  const calendarHint = crossPicked
    ? [form.calendarId && info?.sharedTargets?.includes(form.calendarId) ? t('editor.move.partnerSees') : null, t('editor.move.alertsFollow')].filter(Boolean).join(' · ')
    : (moveReasonText ?? undefined);
  // The Alert row (editor upgrades spec §2): a timed event, when an alert can reach the user. A Google
  // event's own alert, or a new event on a Google calendar (it gets the default), is shown and not edited.
  const leadWords = (minutes: number, inline: boolean): string =>
    minutes === 0 ? t(inline ? 'editor.alert.atStartInline' : 'editor.alert.atStart') : t('editor.alert.before', leadParts(minutes));
  const alertOptions: SelectOption[] = [
    { value: 'default', text: t('editor.alert.default', { lead: leadWords(defaultLead, true) }) },
    { value: 'none', text: t('editor.alert.none') },
    // A lead stored off the list (a migrated one) is its own option, in order, for as long as the sheet is open.
    ...[...new Set([...ALERT_LEADS, ...(typeof start.alert === 'number' ? [start.alert] : [])])].sort((a, b) => a - b).map((m) => ({ value: String(m), text: leadWords(m, false) })),
  ];
  // The Birthday switch (birthday spec), under Repeat: an all-day FamCal event repeating every year. On a civil-date
  // birthday the count hint sits under it; the Hebrew repeat already says it under Repeat.
  const birthdayRow = showsBirthday(form) ? (
    <SwitchRow
      label={t('row.birthday')}
      hint={form.birthday && !isHebrewRepeat(form.repeat) ? t('editor.repeat.hebrewCountHint') : undefined}
      checked={form.birthday}
      onChange={(birthday) => change({ ...form, birthday })}
    />
  ) : null;
  const showAlertRow = alertsOn && !form.allDay; // the row sits in the event's card: a reminder has none
  // A move to the other kind of calendar drops the alert (Google) or lands on the default (FamCal): shown as that.
  const alertReadOnly = edit ? info?.alertReadOnly === true || crossPicked : !isNativeCalendar(form.calendarId);
  const readOnlyAlertText =
    edit && !crossPicked && typeof form.alert === 'number'
      ? t('editor.alert.fromGoogle', { lead: leadWords(form.alert, true) })
      : t('editor.alert.default', { lead: leadWords(defaultLead, true) });
  // An alert on an event on the partner's FamCal calendar that can't reach them (their Settings → Event alerts, or no way
  // to reach them): the row says only the user gets it (partner calendar notes spec, decision 1). Not on a Google
  // calendar: Google tells the partner itself.
  const onPartnersCalendar = isNativeCalendar(form.calendarId) && calendars.find((c) => c.id === form.calendarId)?.mine === false;
  const alertHint = onPartnersCalendar && partner?.alertsOn === false && form.alert !== 'none' ? t('editor.alert.partnerOff', { name: partner.name }) : undefined;
  const alertRow = !showAlertRow ? null : alertReadOnly ? (
    <FormRow label={t('editor.alert.label')} hint={alertHint}>
      <span className="ch-form-value">
        <span className="ch-form-value-text" dir="auto">
          {readOnlyAlertText}
        </span>
      </span>
    </FormRow>
  ) : (
    <ValueRow
      label={t('editor.alert.label')}
      hint={alertHint}
      value={String(form.alert)}
      options={alertOptions}
      onChange={(v) => change({ ...form, alert: v === 'default' || v === 'none' ? v : Number(v) })}
      error={errorOf('alert')}
    />
  );
  const repeatRow = <ButtonRow label={t('editor.repeat.label')} hint={repeatHint} value={repeatValue} error={errorOf('repeat')} onClick={() => setRepeatOpen(true)} />;

  // A reminder by zman: the switch (where the editor info offers zmanim, and on an item already by zman, so it can go
  // off), the rows under it, and the Notice about the location.
  const byZman = isByZman(form);
  const zmanOffered = reminder && (!!zmanim || byZman);
  const noPlace = zmanim?.place === 'none';
  const zmanOptions: SelectOption[] = [
    // None picked yet (Fill from text leaves one of several opinions to the person): the row says to choose.
    ...(form.zmanPick === '' ? [{ value: '', text: t('editor.zmanChoose') }] : []),
    ...(zmanim?.zmanim ?? []).map((z) => ({ value: z.key, text: zmanName(t, z.key, z.opinion) })),
    { value: HOURS_PICK, text: t('zmanim.hoursName') },
  ];
  // A zman the person's set does not offer (a reminder set under another community) keeps its place in the list.
  if (form.zmanPick !== '' && !zmanOptions.some((o) => o.value === form.zmanPick)) zmanOptions.unshift({ value: form.zmanPick, text: zmanName(t, form.zmanPick, null) });
  const previewMs = byZman ? zmanPreviewMs(form, zmanim) : null;
  const zmanRows = byZman ? (
    <>
      <ValueRow label={t('editor.zmanLabel')} value={form.zmanPick} options={zmanOptions} onChange={(zmanPick) => change(pickZman(form, zmanPick))} error={errorOf('zman')} />
      {form.zmanPick === HOURS_PICK ? (
        <StepperRow
          label={t('editor.zmanHoursLabel')}
          unit={t('editor.zmanHoursUnit', { count: form.zmanHours })}
          value={form.zmanHours}
          min={ZMAN_HOURS_MIN}
          max={ZMAN_HOURS_MAX}
          decLabel={t('editor.zmanHoursLess')}
          incLabel={t('editor.zmanHoursMore')}
          onChange={(zmanHours) => change({ ...form, zmanHours })}
        />
      ) : null}
      <StepperRow
        label={t('editor.zmanOffsetLabel')}
        unit={t('editor.zmanOffsetUnit', { count: form.zmanMinutes })}
        value={form.zmanMinutes}
        min={0}
        max={ZMAN_OFFSET_MAX_MIN}
        step={ZMAN_OFFSET_STEP_MIN}
        decLabel={t('editor.zmanOffsetLess')}
        incLabel={t('editor.zmanOffsetMore')}
        onChange={(zmanMinutes) => change({ ...form, zmanMinutes })}
      />
      {/* Before or after means something only with an offset. */}
      {form.zmanMinutes > 0 ? (
        <ValueRow
          label={t('editor.zmanDirection')}
          value={form.zmanBefore ? 'before' : 'after'}
          options={[
            { value: 'before', text: t('editor.zmanBefore') },
            { value: 'after', text: t('editor.zmanAfter') },
          ]}
          onChange={(value) => change({ ...form, zmanBefore: value === 'before' })}
        />
      ) : null}
      <FormRow label={t('editor.zmanToday')}>
        <span className="ch-form-value">
          <span className="ch-form-value-text">{previewMs === null ? t('editor.zmanNoneToday') : <bdi dir="ltr">{clockIn(previewMs, info?.tz ?? userTz ?? 'UTC').time}</bdi>}</span>
        </span>
      </FormRow>
    </>
  ) : null;
  // No saved location: the Notice says so (with the way to Settings) once by zman is on, or at once when nothing can be counted at all.
  const zmanNotice =
    reminder && zmanim && zmanim.place !== 'saved' && (byZman || noPlace) ? (
      <Notice action={onOpenSettings ? { label: t('editor.zmanOpenSettings'), onClick: onOpenSettings } : undefined}>{t(noPlace ? 'editor.zmanNoPlace' : 'editor.zmanZoneOnly')}</Notice>
    ) : null;
  const heading = edit ? t('editor.titleEdit') : t('editor.titleNew');
  /** What a PillRow needs of the date sheet; a Hebrew yearly repeat opens it in Hebrew. */
  const pickerProps = {
    mode: isHebrewRepeat(form.repeat) ? ('hebrew' as const) : ('gregorian' as const),
    minYear: minYearFor(form.repeat),
    hebrewDates,
    today,
    weekStart,
  };
  const rowPicker = (row: 'start' | 'end' | 'repeatEnd') => ({
    open: picker?.row === row ? picker.which : null,
    onOpen: (which: 'date' | 'time' | null) => setPicker(which ? { row, which } : null),
  });

  return (
    <>
      <BottomSheet label={heading} closeLabel={t('editor.cancel')} onClose={cancel} variant="full" card>
        <style>{FORM_CSS}</style>
        <style>{EDITOR_FORM_CSS}</style>
        <header className="ch-editor-head">
          <button type="button" className="ch-editor-cancel" onClick={cancel}>
            {t('editor.cancel')}
          </button>
          <h1 className="ch-editor-title">{heading}</h1>
          <span aria-hidden="true" />
        </header>
        <div className="ch-editor-body">
          <div className="ch-form-page">
            {!edit && onFill ? (
              <FormCard>
                <button type="button" className="ch-form-row ch-fill-row" aria-haspopup="dialog" onClick={onFill}>
                  <ClipboardPaste className="ch-fill-row-icon" size={20} aria-hidden="true" />
                  <span className="ch-form-label">
                    <span>{t('fill.row')}</span>
                    <span className="ch-form-hint">{t('fill.rowHint')}</span>
                  </span>
                  <Chevron />
                </button>
              </FormCard>
            ) : null}
            {showKindSwitch ? <Segmented label={t('editor.kind.label')} value={form.kind} options={kindOptions} onChange={(kind) => change(setKind(form, kind))} /> : null}

            <FormCard>
              <TextField label={t('editor.fields.title')} value={form.title} large onChange={(title) => change({ ...form, title })} error={errorOf('title')} />
              {reminder ? null : <TextField label={t('editor.fields.location')} placeholder={t('editor.fields.location')} value={form.location} onChange={(location) => change({ ...form, location })} error={errorOf('location')} />}
            </FormCard>

            {reminder ? (
              <>
              <FormCard>
                <PillRow
                  label={t('editor.when')}
                  dateLabel={t('editor.whenDate')}
                  timeLabel={t('editor.whenTime')}
                  day={form.startDay}
                  time={form.startTime}
                  showTime={!effectiveAllDay(form)}
                  onDay={(startDay) => change(moveStart(form, { startDay }, heldSpan))}
                  onTime={(startTime) => change(moveStart(form, { startTime }, heldSpan))}
                  error={errorOf('start')}
                  {...pickerProps}
                  {...rowPicker('start')}
                />
                {byZman ? null : <SwitchRow label={t('editor.atTime')} hint={t('editor.atTimeHint', { time: reminderTime })} checked={!form.allDay} onChange={(on) => change(setAllDay(form, !on))} />}
                {zmanOffered ? (
                  <SwitchRow label={t('editor.byZman')} hint={t('editor.byZmanHint')} checked={byZman} disabled={noPlace && !byZman} onChange={(on) => change(setTimeMode(form, on ? 'zman' : 'time', zmanim))} />
                ) : null}
                {zmanRows}
                {repeatRow}
              </FormCard>
              {zmanNotice}
              </>
            ) : (
              <FormCard>
                <SwitchRow label={t('editor.allDay')} checked={form.allDay} onChange={(on) => change(setAllDay(form, on))} />
                <PillRow
                  label={t('editor.starts')}
                  dateLabel={t('editor.startsDate')}
                  timeLabel={t('editor.startsTime')}
                  day={form.startDay}
                  time={form.startTime}
                  showTime={!form.allDay}
                  onDay={(startDay) => change(moveStart(form, { startDay }, heldSpan))}
                  onTime={(startTime) => change(moveStart(form, { startTime }, heldSpan))}
                  error={errorOf('start')}
                  {...pickerProps}
                  {...rowPicker('start')}
                />
                <PillRow
                  label={t('editor.ends')}
                  dateLabel={t('editor.endsDate')}
                  timeLabel={t('editor.endsTime')}
                  day={form.endDay}
                  time={form.endTime}
                  showTime={!form.allDay}
                  onDay={(endDay) => change({ ...form, endDay })}
                  onTime={(endTime) => change({ ...form, endTime })}
                  error={errorOf('end')}
                  {...pickerProps}
                  // An end is never before its start.
                  min={form.startDay}
                  {...rowPicker('end')}
                />
                {repeatRow}
                {birthdayRow}
                {alertRow}
              </FormCard>
            )}

            {showCalendarRow ? (
              <FormCard>
                <ValueRow
                  label={t('editor.calendar')}
                  hint={calendarHint}
                  value={form.calendarId ?? (edit ? moveOptions : calendarOptions)[0].value}
                  options={edit ? moveOptions : calendarOptions}
                  onChange={(calendarId) => {
                    // A Google calendar can't hold a Hebrew-date repeat: the pick falls back to the Gregorian yearly one.
                    const next = { ...form, calendarId, repeat: isHebrewRepeat(form.repeat) && !calendarId.startsWith('native:') ? toGregorian(form.repeat, form.startDay) : form.repeat };
                    // An alert doesn't cross kinds (the row turns read-only): an edited one goes back, so the move can still be saved alone.
                    change(edit && crossesKinds(next, start) ? { ...next, alert: start.alert } : next);
                  }}
                />
              </FormCard>
            ) : null}

            {forPartnerName !== null ? (
              <RadioPair<ForWho>
                label={t('editor.forLabel')}
                value={form.forWho}
                options={[
                  { value: 'me', text: t('editor.forMe') },
                  { value: 'partner', text: forPartnerName },
                  { value: 'both', text: t('editor.forBoth') },
                ]}
                onChange={(forWho) => change({ ...form, forWho })}
              />
            ) : null}
            {/* Under the For row, only while it reads "Both of us": the switch means nothing for one person. */}
            {forPartnerName !== null && form.forWho === 'both' ? (
              <FormCard>
                <SwitchRow
                  label={t('editor.eachMarksDone')}
                  hint={t('editor.eachMarksDoneHint')}
                  checked={form.eachMarksDone}
                  onChange={(eachMarksDone) => change({ ...form, eachMarksDone })}
                />
              </FormCard>
            ) : null}

            {reminder ? null : (
              <FormCard>
                <TextField label={t('editor.fields.notes')} placeholder={t('editor.fields.notes')} value={form.notes} multiline onChange={(notes) => change({ ...form, notes })} error={errorOf('notes')} />
              </FormCard>
            )}

            {edit && info && info.calendar.name && !reminder && !showCalendarRow ? (
              <p className="ch-form-fixed" dir="auto">
                {info.calendar.name}
              </p>
            ) : null}
            {moveReasonText && !reminder && !showCalendarRow ? <p className="ch-form-fixed">{moveReasonText}</p> : null}
            {edit && info?.forName && forPartnerName === null ? <p className="ch-form-fixed">{t('editor.forName', { name: info.forName })}</p> : null}
          </div>
        </div>
        <SaveBar label={t('editor.save')} busy={saving} error={errorText ?? (inlineNote ? t(INLINE_NOTE_KEY[inlineNote]) : null)} onSave={save} />
      </BottomSheet>
      {repeatOpen ? (
        <RepeatSheet
          value={form.repeat}
          startDay={startDayInZone}
          weekStart={weekStart}
          hebrewOffered={hebrewOffered || isHebrewRepeat(start.repeat)}
          customSeed={customSeed}
          custom={custom}
          words={wordsCtx}
          picker={picker?.row === 'repeatEnd' ? picker.which : null}
          onPicker={(which) => rowPicker('repeatEnd').onOpen(which)}
          pickerProps={{ mode: pickerProps.mode, minYear: pickerProps.minYear, hebrewDates, today, weekStart }}
          onApply={(repeat) => {
            change({ ...form, repeat });
            setPicker(null);
            setRepeatOpen(false);
          }}
          onClose={() => {
            setPicker(null);
            setRepeatOpen(false);
          }}
        />
      ) : null}
      {scopeOpen && info && itemKey ? (
        <ScopeSheet
          kind={info.kind}
          mode="save"
          title={form.title.trim() || info.occurrence.title}
          day={info.occurrence.start.slice(0, 10)}
          all={allOfThem(info.series.repeat, info.series.start, info.series.spec)}
          weekStart={weekStart}
          {...(plan?.kind === 'sheet' ? { choices: plan.choices, ...(plan.note ? { note: plan.note } : {}) } : {})}
          busy={saving}
          error={error}
          onPick={(scope) => void run(scope)}
          onClose={() => setScopeOpen(false)}
        />
      ) : null}
      {discardOpen ? (
        <ConfirmSheet
          heading={t('editor.discard.title')}
          confirmLabel={t('editor.discard.confirm')}
          cancelLabel={t('editor.discard.keep')}
          danger
          busy={false}
          error={null}
          onConfirm={onClose}
          onClose={() => setDiscardOpen(false)}
        />
      ) : null}
    </>
  );
}
