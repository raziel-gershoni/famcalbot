# The same Google event once on the calendar screen, and who invited you

Status: approved by the owner on 2026-11-29 ("go", taking every recommendation). Follows `2026-11-29-google-invitations-design.md`.

## Why

The owner's sister sent her flight as a Google invitation to the owner and his wife. The owner reads his wife's Google calendar too, and both calendars are among his FamCal choices, so the calendar screen listed the flight twice: once per calendar. Nothing on the screen said the flight was hers.

## What it does

The change covers the calendar screen only: the Agenda, the Month, its day list and the event sheet, on the web and in the Mini App. It does not touch the summaries.

- **One event, once.** When two or more of the person's chosen Google calendars hold the same Google event, the screen lists it once (`mergeSameGoogleEvents`, `src/services/calendar-read/same-event.ts`). The range route calls it between `readRange` and `toRangeDays`.
  - "The same event" is the same Google identity and the same occurrence at the same time. The identity is the event's `iCalUID`, which Google keeps on every calendar the event is on; the reader now fetches it. An entry cached before this change has no `iCalUID`, so it uses the Google event id instead. The occurrence is the instance's `originalStartTime`. The time is the start and the end, compared as instants (dates for an all-day event).
  - Only Google items are compared. A FamCal event is never merged, not even with its own copy in a Google calendar.
- **The copy that is shown** is picked in this order, so the choice never depends on the window that was asked for:
  1. the organizer's copy, when it sits on a chosen calendar (Google's `organizer.self` on it): an event the partner made and invited the person to shows as the partner's;
  2. otherwise the copy on the person's own calendar (one that is not spouse-labelled);
  3. otherwise the first copy in the reader's order: by start, then by the person's calendar order.

  The shown copy keeps its key, its colour, its stripe, its person chip and whether it can be changed. The other copies' calendars go on it as `alsoOn`.
- **"Open in Google"** opens the person's own copy when the shown one sits on another calendar (the partner's, as organizer). The person answers an invitation on their own copy. (My call after the final review; the owner's decision 1 named the shown copy only.)
- **Calendar names.** The row's Google chip and the sheet's Calendar line name every calendar the event is on, the shown copy's first: "Google · Family, Dan". The names are joined with `joinTitles`, a plain comma in every language. When there are several names, each one is isolated so it keeps its own direction. A name already listed is not repeated.
- **Who invited the person.** A Google event that `invitationOf` marks as an invitation (the organizer is not one of the person's chosen calendars) gets a chip in the row's meta line and in the sheet's tags line. The chip says "Invitation from Shira" (Hebrew "הזמנה מאת שירה", Russian "Приглашение: Шира"). With no name from Google it says "Invitation" ("הזמנה", "Приглашение"). The name is isolated, like the partner chip's. The DTO carries `invitation: { from }` only: the person's answer is not shown.

## Decisions (owner, 2026-11-29)

1. The shown copy is the organizer's copy first, then the person's own calendar's, then the first in calendar order. Not taken: always the person's own copy.
2. The row chip and the sheet name every calendar. Not taken: the row names only the shown copy's calendar.
3. The wording is the one given above, as a text chip like the reminder's "From Dana".
4. The person's answer (accepted, maybe, not answered) is not shown: the copies of a merged event may hold different answers.
5. The summaries are unchanged. They still get every copy, because they say whose an invitation is and whether both partners accepted it (the invitations spec).

## Limits

- A Google entry cached before the deploy has no `iCalUID`. An invitation that came from another calendar system can have a different event id on each calendar, so it may show twice until that cache entry refreshes. The screen refreshes it in the background when it opens.
- Two copies whose times differ are not merged. Google keeps the copies of an event in step, so this means they are not the same occurrence.
- The shown copy can differ between two answers when the input differs:
  - a partial read, where one calendar failed or hit its deadline;
  - an entry cached before the deploy, which has no `organizedHere`.

  The store replaces each day's Google items whole, so nothing shows twice. A multi-day event that crosses two answers' windows can briefly carry two keys and colours until the next full read.

## Unchanged

- The summaries, the event alerts and Ask FamCal busy times.
- The client store, which dedupes by key: a merged answer has one key per event.
- FamCal items.
