# Google invitations in the summaries

Status: approved by the owner 2026-11-29 ("go with A definitely"). Built the same day.

## Why

The owner's sister sent her flight as a Google Calendar invitation to the owner and his wife. It sat on both spouses' calendars, so the summary saw the same event in "your events" and in the spouse's events. It read that as the couple's own plan: "you and your wife have a nice flight".

Google already tells the reader, on every copy of an event, whether the calendar the copy sits on organized it and that calendar's answer. The reader fetched both (`organizer(self)`, `attendees(self,responseStatus)`) but used them only for `editableInHome`. Nothing reached the summaries.

## What it does

- **The read** (`src/services/calendar-read/google.ts`) asks Google for `organizer(self,email,displayName)` as well.
- **The mapping.** `invitationOf` (`google-map.ts`) marks a copy as an invitation when three things hold:
  - Google names an organizer and says it is not this calendar (a copy with no organizer at all says nothing, so it is no invitation);
  - this calendar is a guest (`self`; `maxAttendees: 1` keeps that guest);
  - the organizer is none of the person's chosen Google calendars. These are all of them, not only the summary's subset, compared in lower case.
  
  `mapGoogleEvent` puts the result on `CalendarEvent.invitation` as `{ from, answer }`:
  - `from` is the organizer's Google display name, trimmed. It is null when Google gives none or the name holds an `@`. The organizer's address is never kept, cached or logged.
  - `answer` is `accepted`, `tentative` or `needsAction`. Anything unknown reads as `needsAction`. A declined copy is dropped before this (Ruling R2).
- **The event lines.** `invitationNote` (`src/utils/event-formatter.ts`) writes "invitation from Dana, not answered" (or "accepted", "maybe"; "someone else" when there is no name). It appears on:
  - the daily and tomorrow event lines (`formatEventForPrompt`);
  - the tomorrow summary's lookahead lines (`formatTomorrowLookahead`, through `LookaheadEvent.invitation`);
  - the /week and /nextweek lines (`invitationNote` on `LookaheadEventData`).
- **The prompts.** The six prompts (`calendar-summary/{en,he,ru}.ts`, `week-lookahead/{en,he,ru}.ts`) gain one "Invitations" guideline, only when an invitation is present. Every other prompt is unchanged byte for byte (`scripts/smoke-summary-prompt-parity.ts`). The guideline says:
  - "accepted" means the person said they will take part: present it as their own plan, naming the organizer only when it helps;
  - "maybe" or "not answered" means they haven't: it is the organizer's event, so say whose it is, never present it as their own plan, and never wish them a good time at it;
  - the same invitation in both partners' lists is one event: mention it once, and as the couple's plan only when both accepted.
- **The voice notes** are written from the text summary, so they follow. The show's own prompts (the golden) are unchanged.

## Decisions (owner, 2026-11-29)

1. **A:** every invitation from outside the person's chosen calendars gets the note, accepted ones included, with the answer. An accepted invitation (a work meeting) still reads as the person's plan, but the summary knows who organized it. Not taken: B, only unaccepted invitations.
2. With no name from Google, the note says "someone else". An address is never used.
3. An event a chosen calendar organized, such as the partner's, is the couple's own. Only an outside organizer makes an invitation.

## Limits

- Google can't tell "FYI, my flight" from "come with me". An invitation the person accepted reads as one they take part in.
- Only the person's own chosen Google calendars count as family. Take a FamCal partner whose Google calendar the person did not choose: an event the partner sends from it reads "invitation from <partner>". That is true, and the guideline words an accepted one as the person's plan. Knowing the partner's Google calendars would mean another database read on every summary (Neon budget). Not done (final review, 2026-11-29).
- The tomorrow summary's lookahead block reaches the prompt as text, so an event title that itself reads "(invitation from X, accepted)" turns the guideline on. That adds one line and changes nothing else, the same as the year-count marker (`hasAnniversaryMarker`).

## Unchanged

- The calendar home, at first. The cached Google items carried the field, but the home did not show it. Since the same day, the home shows an invitation's organizer and lists one event on several calendars once (`2026-11-29-calendar-same-event-design.md`).
- Event alerts: Google alerts guests too.
- Ask FamCal busy times: Google counts an invitation as busy too.
- The voice show's prompts.
- FamCal's own events, which are never invitations.
