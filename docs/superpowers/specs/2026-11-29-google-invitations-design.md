# Google invitations in the summaries

Status: approved by the owner 2026-11-29 ("go with A definitely"). Built the same day.

## Why

The owner's sister sent her flight as a Google Calendar invitation to the owner and his wife. It sat on both spouses' calendars, so the summary saw the same event in "your events" and in the spouse's events. It read that as the couple's own plan: "you and your wife have a nice flight".

Google already tells the reader, on every copy of an event, whether the calendar the copy sits on organized it and that calendar's answer. The reader fetched both (`organizer(self)`, `attendees(self,responseStatus)`) but used them only for `editableInHome`. Nothing reached the summaries.

## What it does

- **The read** (`src/services/calendar-read/google.ts`) asks Google for `organizer(self,email,displayName)` as well.
- **The mapping.** `invitationOf` (`google-map.ts`) marks a copy as an invitation when three things hold:
  - Google says this calendar is not the organizer;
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
  - it is the organizer's event, so say whose it is;
  - "accepted" means the person said they will take part;
  - "maybe" or "not answered" means they haven't: never present it as their own plan, and never wish them a good time at it;
  - the same invitation in both partners' lists is still the organizer's, not the couple's: mention it once.
- **The voice notes** are written from the text summary, so they follow. The show's own prompts (the golden) are unchanged.

## Decisions (owner, 2026-11-29)

1. **A:** every invitation from outside the person's chosen calendars gets the note, accepted ones included, with the answer. An accepted invitation (a work meeting) still reads as the person's plan, but the summary knows who organized it. Not taken: B, only unaccepted invitations.
2. With no name from Google, the note says "someone else". An address is never used.
3. An event a chosen calendar organized, such as the partner's, is the couple's own. Only an outside organizer makes an invitation.

## Limit

Google can't tell "FYI, my flight" from "come with me". An invitation the person accepted reads as one they take part in.

## Unchanged

- The calendar home and its DTO. The cached Google items carry the field, but the home never shows it.
- Event alerts: Google alerts guests too.
- Ask FamCal busy times: Google counts an invitation as busy too.
- The voice show's prompts.
- FamCal's own events, which are never invitations.
