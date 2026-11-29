'use client';

// One Agenda row (spec §7.3): the time or "All day", the title, and a meta line (the
// span, the reminder's kind and state, the location or note, the person chip, and
// "Google · <calendar>" for Google items). A tap opens the item sheet.
//
// - Times are in the route's tz, 24-hour, and set dir="ltr"; titles and names are
//   isolated (dir="auto" / <bdi>), so Hebrew and English mix cleanly.
// - A reminder by zman (a date-only reminder due at a halachic time) shows that time in the time column, LTR, and its
//   rule in the meta line ("10 min before the latest time for Shema (GRA)"), which wraps rather than cuts the opinion
//   off; with no time that day it reads "All day".
// - Reminder state is an icon plus text, never colour alone: an open circle and "Open";
//   a check, the title struck through and "done"; an open circle and an "until <time>"
//   badge while snoozed; a bell for later ones.
// - The person chip carries the partner's name (Ruling R7): "From Noa", "For Noa", or
//   the bare name on a partner's event. Calendar ids never reach the markup.
// - On a "remind us both" reminder where each marks their own Done, the "For both of you" chip gives
//   way to the partner's status: the open circle or the check-circle (small, decorative) and
//   "Dana: not yet" / "Dana: done", the name isolated and the chip following the page's direction.
// - A stripe at the row's start in the calendar's colour (spec 2026-10-19 §3.3): solid
//   for the viewer's item, hollow for the partner's, so whose it is never rests on
//   colour alone. No usable colour keeps today's tones (the accent, or orange).
// - The "Google · <calendar>" chip in the same colour, as a Month chip: filled for the
//   viewer's calendar, outlined for the partner's; no usable colour keeps the grey outline.
//   The same Google event on several chosen calendars is one row, and the chip names them all,
//   the shown copy's first ("Google · Family, Noa"; same-event spec 2026-11-29).
// - An invitation (someone outside the chosen calendars organized it) gets a chip, "Invitation
//   from Shira" with the name isolated, or "Invitation" when Google gave no name.

import { Fragment, type CSSProperties } from 'react';
import { Cake } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import type { AgendaRow, ReminderMark, Whose } from '@/src/lib/calendar-view/agenda';
import type { DayKey, ItemDTO } from '@/src/lib/calendar-view/types';
import { calendarVars } from '@/src/lib/calendar-view/colours';
import type { ItemDrag } from './DragSurface';
import { allDayLastDay, formatDayShort, formatTime, formatWeekdayTime, instantDay } from '@/src/lib/calendar-view/format';
import { zmanRuleWords } from '@/src/lib/calendar-view/zman-words';
import { isolate } from '@/src/lib/isolate';
import { joinTitles } from '@/src/lib/join-titles';

export interface ItemRowProps {
  row: AgendaRow;
  /** The day the row is listed on (its span and times are read for this day). */
  day: DayKey;
  tz: string;
  onOpen: (row: AgendaRow) => void;
  /** Drag to move: what the Month's list hands a row (DayPanel's LiftableRow); absent in the Agenda, which has no drag and loads none of the library. */
  lift?: ItemDrag;
}

/**
 * A coloured mark's class suffix and style: ' has-cal' and the calendar's tones as
 * custom properties (calendarVars), or nothing when the colour isn't usable.
 */
export function calendarMark(color: string | null): { className: string; style: CSSProperties | undefined } {
  const vars = calendarVars(color);
  return vars ? { className: ' has-cal', style: vars as CSSProperties } : { className: '', style: undefined };
}

/** The row's stripe in its calendar's colour: solid for the viewer's item, hollow for the partner's. Decorative. */
export function CalendarStripe({ color, mine }: { color: string | null; mine: boolean }) {
  const cal = calendarMark(color);
  return <span className={`ch-stripe${mine ? '' : ' is-partner'}${cal.className}`} style={cal.style} aria-hidden="true" />;
}

/**
 * The calendars a Google item is on, the shown copy's (`first`) first: "Family, Noa", joined as the
 * home joins titles. Several names are each isolated, so a Hebrew name beside a Latin one, or one that
 * starts with a digit, keeps its own order; one name (most items) stays as it is.
 */
export function googleCalendarNames(first: string, item: Pick<ItemDTO, 'alsoOn'>): string {
  const names = [first, ...(item.alsoOn ?? [])];
  return names.length > 1 ? joinTitles(names.map(isolate)) : first;
}

/** "Google · <calendars>" in the shown calendar's colour: filled for the viewer's calendar, outlined for the partner's. */
function GoogleChip({ item, mine }: { item: ItemDTO; mine: boolean }) {
  const t = useTranslations('calendarHome');
  const cal = calendarMark(item.calendar.color);
  return (
    <span className={`ch-chip ch-chip-outline ch-cal-chip${mine ? '' : ' is-partner'}${cal.className}`} style={cal.style} dir="auto">
      {t('row.googleCalendar', { calendar: googleCalendarNames(item.calendar.name, item) })}
    </span>
  );
}

/**
 * Someone outside the chosen calendars organized this Google event: "Invitation from Shira", or "Invitation"
 * with no name. The name is isolated and the chip follows the page's direction, as the partner chip does.
 */
export function InvitationChip({ item }: { item: ItemDTO }) {
  const t = useTranslations('calendarHome');
  const invitation = item.invitation;
  if (!invitation) return null;
  return <span className="ch-chip">{invitation.from ? t('row.invitationFrom', { name: isolate(invitation.from) }) : t('row.invitation')}</span>;
}

/** The reminder's icon (decorative: the state is also in text beside it). */
export function ReminderIcon({ mark }: { mark: ReminderMark }) {
  if (mark === 'done') {
    return (
      <svg className="ch-icon ch-icon-done" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <circle cx="12" cy="12" r="9" />
        <path d="M8 12.5l2.5 2.5L16 9.5" />
      </svg>
    );
  }
  if (mark === 'later') {
    return (
      <svg className="ch-icon ch-icon-later" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="M6 9a6 6 0 1 1 12 0c0 5 2 6.5 2 6.5H4S6 14 6 9" />
        <path d="M10 19a2 2 0 0 0 4 0" />
      </svg>
    );
  }
  // open and snoozed: an open circle (a snoozed one adds its "until" badge in the meta line)
  return (
    <svg className="ch-icon ch-icon-open" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9" />
    </svg>
  );
}

/** A birthday's cake (birthday spec), before the title; decorative: the row gives readers the word, the sheet its tag. */
export function BirthdayIcon() {
  return <Cake className="ch-icon ch-icon-birthday" aria-hidden="true" focusable="false" />;
}

/** The person chip's text, or null for the viewer's own item. */
export function usePersonText(whose: Whose): string | null {
  const t = useTranslations('calendarHome');
  if (whose.relation === 'both') return t('person.both');
  if (!whose.person) return null;
  if (whose.relation === 'from') return t('person.from', { name: whose.person });
  if (whose.relation === 'for') return t('person.for', { name: whose.person });
  return whose.person;
}

/**
 * The partner's Done on a reminder where each marks their own (the "Each of us marks it done" switch):
 * their name and whether they are done. Null for any other row, and for one without the partner's name.
 */
export function partnerStatusOf(item: ItemDTO, whose: Whose): { name: string; done: boolean } | null {
  const r = item.reminder;
  if (whose.relation !== 'both' || !r?.eachMarksDone || !r.partnerName) return null;
  return { name: r.partnerName, done: r.partnerDone === true };
}

/**
 * The partner's status as a chip: the viewer's own state's icon shapes (a check-circle when they are done, an open
 * circle when not; small, decorative) and "Dana: done" / "Dana: not yet". The name is isolated and the chip follows the
 * page's direction (no dir="auto"), so a Latin name in a Hebrew row reads right to left.
 */
function PartnerStatusChip({ name, done }: { name: string; done: boolean }) {
  const t = useTranslations('calendarHome');
  return (
    <span className={`ch-chip ch-chip-partner${done ? ' ch-chip-partner-done' : ''}`}>
      <ReminderIcon mark={done ? 'done' : 'open'} />
      <span className="ch-chip-label">{t(done ? 'row.partnerDone' : 'row.partnerNotYet', { name: isolate(name) })}</span>
    </span>
  );
}

/**
 * The person chip. With the item given (the Agenda and Month rows, the Still open card), a reminder where each
 * marks their own Done shows the partner's status in place of "For both of you".
 */
export function PersonChip({ whose, item }: { whose: Whose; item?: ItemDTO }) {
  const text = usePersonText(whose);
  const partner = item ? partnerStatusOf(item, whose) : null;
  if (partner) return <PartnerStatusChip name={partner.name} done={partner.done} />;
  if (!text) return null;
  return (
    <span className="ch-chip" dir="auto">
      {text}
    </span>
  );
}

/** The item's title, or "(No title)". */
export function useItemTitle(item: ItemDTO): string {
  const t = useTranslations('calendarHome');
  return item.title && item.title.trim() !== '' ? item.title : t('row.noTitle');
}

/**
 * The Hebrew anniversary count (N >= 1) as a small muted pill, inline right after the title so it
 * sits at the title's logical end in both directions. Digits only, in tabular figures; the number
 * is hidden from readers, who get "36 years" from the visually hidden text.
 */
export function AnniversaryCount({ n }: { n: number | undefined }) {
  const t = useTranslations('calendarHome');
  if (!n || n < 1) return null;
  return (
    <>
      <span className="ch-count" aria-hidden="true">
        {n}
      </span>
      <span className="ch-visually-hidden"> {t('row.anniversary', { n })}</span>
    </>
  );
}

/** The first non-empty line of a plain-text description. */
function firstLine(text: string | null): string | null {
  if (!text) return null;
  const line = text.split('\n').find((l) => l.trim() !== '');
  return line ? line.trim() : null;
}

/** A snooze or an end shown on `day`: its time, or its weekday and time when it falls on another day. */
function timeOn(value: string | null, day: DayKey, tz: string, locale: string): string {
  return instantDay(value, tz) === day ? formatTime(value, tz, locale) : formatWeekdayTime(value, tz, locale);
}

export function ItemRow({ row, day, tz, onOpen, lift: liftIn }: ItemRowProps) {
  const t = useTranslations('calendarHome');
  const locale = useLocale();
  const { item, whose, mark } = row;
  const title = useItemTitle(item);
  const lift: ItemDrag = liftIn ?? { props: {}, className: '', suppressClick: () => false };

  // The time column: what happens on this day.
  let main: string;
  let mainIsTime = false;
  let sub: string | null = null;
  const zman = item.reminder?.zman;
  if (item.allDay && zman?.at) {
    // Due at a zman: its time at the viewer's place, where an all-day row says "All day".
    main = formatTime(zman.at, tz, locale);
    mainIsTime = true;
  } else if (item.allDay || item.span === 'spansDay') {
    main = t('row.allDay');
  } else if (item.span === 'continues') {
    main = t('row.until', { when: formatTime(item.end, tz, locale) });
  } else {
    main = formatTime(item.start, tz, locale);
    mainIsTime = true;
    if (item.span !== 'endsLater' && Date.parse(item.end) > Date.parse(item.start)) sub = formatTime(item.end, tz, locale);
  }

  // The meta line's text, joined with " · ".
  const segments: { text: string; user?: boolean }[] = [];
  if (item.span === 'endsLater') {
    const when = item.allDay ? formatDayShort(allDayLastDay(item), locale) : timeOn(item.end, day, tz, locale);
    segments.push({ text: t('row.until', { when }) });
  } else if (item.span === 'spansDay') {
    segments.push({ text: t('row.continues') });
  }
  if (item.kind === 'reminder') {
    segments.push({ text: t('row.reminder') });
    if (mark === 'done') segments.push({ text: t('row.done') });
    if (item.repeatsDaily) segments.push({ text: t('row.everyDay') });
    else if (item.recurring) segments.push({ text: t('row.repeats') });
  }
  const note = item.location && item.location.trim() !== '' ? item.location.trim() : firstLine(item.description);
  if (note) segments.push({ text: note, user: true });

  const snoozeTime = mark === 'snoozed' ? timeOn(item.reminder?.snoozedUntil ?? null, day, tz, locale) : '';
  const hasMeta = mark === 'open' || segments.length > 0 || !!snoozeTime || !!whose.person || whose.relation === 'both' || item.source === 'google';

  return (
    <li className="ch-row-li">
      <button
        type="button"
        className={`ch-row ch-tap${mark === 'done' ? ' is-done' : ''}${lift.className}`}
        {...lift.props}
        onClick={() => {
          if (!lift.suppressClick()) onOpen(row);
        }}
      >
        <CalendarStripe color={item.calendar.color} mine={whose.mine} />
        <span className="ch-time">
          <span className="ch-time-main" dir={mainIsTime ? 'ltr' : undefined}>
            {main}
          </span>
          {sub ? (
            <span className="ch-time-sub" dir="ltr">
              {sub}
            </span>
          ) : null}
        </span>
        <span className="ch-body">
          <span className="ch-title-line">
            {mark ? <ReminderIcon mark={mark} /> : null}
            {item.birthday ? <BirthdayIcon /> : null}
            {/* Outside the title, whose dir="auto" is read from its own first letter. */}
            {item.birthday ? <span className="ch-visually-hidden">{t('row.birthday')} </span> : null}
            <span className="ch-title" dir="auto">
              {title}
              <AnniversaryCount n={item.anniversary} />
            </span>
          </span>
          {hasMeta ? (
            <span className={`ch-meta${mark || item.birthday ? ' ch-indent' : ''}`}>
              {mark === 'open' ? <span className="ch-open">{t('row.open')}</span> : null}
              {segments.length > 0 ? (
                <span className="ch-meta-text">
                  {segments.map((s, i) => (
                    <Fragment key={i}>
                      {i > 0 ? ' · ' : null}
                      {s.user ? <bdi>{s.text}</bdi> : s.text}
                    </Fragment>
                  ))}
                </span>
              ) : null}
              {zman ? (
                <span className="ch-meta-rule" dir="auto">
                  {zmanRuleWords(t, zman.spec, zman.opinion)}
                </span>
              ) : null}
              {snoozeTime ? (
                <>
                  <span className="ch-badge" aria-hidden="true">
                    {t('row.snoozedUntil', { time: snoozeTime })}
                  </span>
                  <span className="ch-visually-hidden">{t('row.snoozedLabel', { time: snoozeTime })}</span>
                </>
              ) : null}
              <PersonChip whose={whose} item={item} />
              <InvitationChip item={item} />
              {item.source === 'google' ? <GoogleChip item={item} mine={whose.mine} /> : null}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  );
}
