# Cleanup batch: places, WhatsApp refusals, Sentry gap, Telegram connects

Owner approved the list on 2026-12-23. It comes from the read-only investigation of 2026-12-22 (Sentry, a week of Railway logs, the code).

## Decisions

### 1. One place search
"Dnipro" and "Днепр" give the river, because Nominatim ranks it first and all four lookups take the first hit: `resolveLocation` (`src/lib/timezone.ts`), `geocodeLocation` and `getLocalizedLocationName` (`src/services/weather/geocoding.ts`), and `app/api/location/check/route.ts`.
- One shared search serves all four. It asks for several hits and picks with one pure function.
- The first hit stands, as today, unless it is a physical feature (a river, a lake, a mountain and the like) and a settlement is among the hits: then the settlement is taken. Places that resolve well today must not move, street addresses and neighbourhoods included.
- It runs through `src/utils/fetch-retry.ts` with no time limit and no retry loop of our own. The 3 s and 5 s limits, the home-made loop and the fixed sleep around it go.
- The User-Agent is the brand's (`src/config/brand.ts`), not `FamilyCalendarBot/1.0`.
- A failure is logged by its kind, never swallowed, and no log holds a place's name or coordinates.
- The lazy fills keep their pace (one at a time, 1.1 s apart).

### 2. No event alerts on WhatsApp
`sendReminder` (`src/services/reminders.ts`) has a WhatsApp branch that nothing can reach. It is deleted, and a test keeps alerts off WhatsApp.

### 3. The sign-in-way notice
For a WhatsApp-only account, `sendSignInNotice` (`src/services/web-signin/notice.ts`) sends free text with no window check, and Meta refuses that outside the 24 hours.
- Inside the window it goes on WhatsApp. Outside it, or when WhatsApp refuses, it goes by email. It is never a template.
- The email goes to a sign-in address the account had before this change, never only to the address just added: a notice sent to a stranger's own address warns nobody. With no such address, nothing is sent and one line says so.

### 4. A country Meta blocks (130497)
- When the status webhook reports 130497, scheduled WhatsApp sends to that person stop for 7 days. The next one after that goes out as the retry, and a new refusal starts another 7 days.
- The mark is its own, not `unreachableSince`, which would take the person out of everything. A Redis key with a 7-day life is enough: losing it costs one refused send.
- It covers every scheduled WhatsApp send and is checked before any model call. Telegram copies and replies to the person's own messages are untouched.
- 131049 (the marketing cap) and 130472 (Meta's experiment) are not marked: those people can be reached.

### 5. Reports that never reach Sentry
`whatsapp-status-failed` is captured on every refusal, and none is in Sentry. Find what drops it, fix the cause, and check whether the same thing silences the `telegram-sdk` and `telegram-fullscreen` reporters. After the deploy, one test report from each reporter proves it.

### 6. Noise
- "Sent N setup reminder(s)" is a log line, not a Sentry event.
- "No timezone source configured; using default" (533 events since 2026-11-22): trace who and why. If a person's zone is wrongly defaulted, fix it. If the default is expected there, make it quiet. A change to which zone a person gets is the owner's call.

### 7. User ids in logs
The voice handler, the voice webhook line, the voice lock's log line and `[Summary Timing]` log `user.id`, not the Telegram id. The personal-logs smoke covers it, and the whole app is checked for the same.

### 8. Summaries that are never delivered (report only)
Find who WhatsApp accepts summaries for but never reports as delivered. Nothing changes before the owner sees the answer.

### 9. Telegram: retry only a connection that never opened
A request whose connection was never opened (DNS, or a failure in `connect`) never reached Telegram, so asking again cannot send twice. Only those are retried, through `retryWithBackoff`. A reset or any failure after the connection opened stays as it is today: not retried.

## Second round (owner, 2026-12-23, "yes to all")

### 10. Summaries that are never delivered: pause them
Item 8 found 8 of 14 people whose summaries WhatsApp accepts and never delivers. Meta keeps such messages for up to 30 days, so a person who comes back would get dozens at once, which invites a block.
- A person's scheduled WhatsApp summaries (daily, tomorrow, weather-only) pause when nothing was delivered to them for 3 days and at least 3 summaries were sent in that time. The count keeps one missed message from pausing somebody who gets a summary once a week.
- While paused, one summary a week goes out as the retry.
- They resume with the next summary as soon as any message to them is delivered or read, or they write to us on WhatsApp: text, a tap, a voice note, a photo or any other message, a reaction included.
- A send Meta refused is not counted: refusals have their own handling (§4). Other WhatsApp sends, Telegram copies and replies to the person's own messages are untouched.
- A paused summary is left out before any model call, logs one line, and is never marked as sent.
- It lives in Redis only, for 30 days at most, as the Privacy Policy promises: whose message an id is, and each undelivered summary, end 30 days after their own send, whatever is sent later. The undelivered summaries are the fields of one hash a person, each with its own expiry (`HEXPIRE`). One life for the whole set can't do it: the pause needs the last 3 sends, and a Shabbat or Yom Tov puts a retry off by up to 5 days, so any split of the 30 days (21 to count and 9 after the last send was tried) lets extra summaries out. It is kept with no phone number and no raw message id in a key or a value. It adds no database query to the status webhook. With Redis down the summary goes out.

### 11. Privacy Policy
The sign-in notice goes "in your chat, or by email" (he: "בצ׳אט או במייל", ru: "в вашем чате или по электронной почте"), in all three languages with a new `LEGAL_UPDATED`. Nothing else in the text changes.

### 12. The pause in the person's own zone
The setup nudges, the renewal reminders, the expiry notice and the trial-ended notice ask the Shabbat and Yom Tov pause without the person's Google connection. Someone with Google connected and no saved place can then get Israel's zone for up to a day. They ask it as the other senders do, and a check fails on a caller that leaves a zone source out.

## Not in this batch
- The Google reader's deadlines and the Redis cut-offs.
- Asking Meta to lift the Brazil restriction (the owner's step).
- Changing places already saved. A read-only check for saved river points needs the owner's database file.
