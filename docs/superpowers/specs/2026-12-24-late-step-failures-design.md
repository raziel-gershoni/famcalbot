# A later step's failure is its own

Found while fixing the voice note that reached the person and was then reported as failed
(`2026-12-24-telegram-connect-reset-design.md` §2). An audit of the bot found 43 more places (0 to 42
below) where a step that follows something already delivered or already written shares its `try`, or its webhook run, with it.
What goes wrong: a false "it failed" (the person repeats it and gets a duplicate), the same message sent again, a mark or a
count lost, or a wrong admin report.

## The rule

1. Once a message was delivered or a write was made, nothing after it may throw into the code that reports, retries or
   records that delivery or write.
2. The record of what happened (the dedup mark, the use, the activity row, the recent-events entry) comes right after it,
   before any optional step.
3. A later step has its own `try`: `captureError(error, '<its own context>', { user_id, ... }, 'warning')`. It never tells the
   person that the finished part failed. When the later step is the confirmation itself, it falls back to a plainer one.
4. A webhook handler does not throw after its work is done: a throw makes Telegram or Meta deliver it again, and the second
   run finds the pending card gone and says "expired".
5. What is claimed before a send is given back when nothing was sent.
6. No new message to anyone, no new retry loop, no change to what is said when the thing itself did fail.

Plain `try`/`catch` in place; no helper, no restructuring around it.

## The places

Voice cards (`src/services/voice/`)
- 1 `callbacks.ts` create: the spinner's answer and "Creating..." are best effort; after the create, nothing throws, and the
  card falls back to the plain "created" line.
- 2 edit, 3 delete, 4 undo: the spinner's answer and the progress edit before the write are best effort (the card is already
  taken); the card's edit after it is on its own; recent events and moved pings are updated whatever it does. An undo's token
  stays for a day once the event is removed, and an event already gone counts as removed, so a second tap says the same.
- 5 "Confirm all": the summary is on its own (edit, else a new message). 6 `bulk-confirmations.ts`: a throw for one item is
  that item's failure, and the loop goes on. A card of the same message that can't be shown after the list was: the others go
  on, and one line names what was not shown (not a card whose answer was lost: it may be on the screen).
- 7 "Editing #N only": best effort, and the single card is always sent.
- 8 `auto-create.ts`: nothing throws after the create. 9: the event is taken back only when Telegram refused its message or
  the connection never got ready (`connectionNeverOpened`); with no answer it stays and counts as shown; a take-back that
  failed never leads to a second card.

Questions after a card
- 10 voice, 11 forwarded, 12 typed: `sendAnchorQuestions` handles its own failure when it follows something shown; where the
  question is all the person gets, its failure is still a failure.
- 13 `confirmations.ts`: the reply-to-correct mapping is best effort.

Scheduled sends
- 0 `subscription-reminders.ts`: each channel on its own; marked and recorded once either took it.
- 28 `reminders.ts` upgrade notice: the mark is claimed before the send and given back when nothing can have arrived (a refusal,
  a connection that never got ready); after a lost answer it stays.
- 29 `cron/handlers.ts` setup nudge: counted as sent right after the send; the mark on its own.
- 30 `native-reminders/pass.ts`: a throw between the claim and the send gives the claim back.
- 36 `google-sync/worker.ts`: the stamp is on its own.

WhatsApp
- 14, 15, 16 `webhook-handlers.ts`: after a create, the activity, the use and the recent event come first; the created line and
  the follow-up questions are on their own; one item of a batch that throws is that item's failure.
- 31 the welcome: the link prompt is on its own; a new person whose onboarding did not start is asked for the language next time.
- 32 `whatsapp-onboarding.ts`: each message is on its own, and "Address me as" is asked whatever the setup link did.
- 34 `whatsapp-adapter.ts`: Meta's 2xx is a sent message even when its body cannot be read (a warning and an empty id).
- 37 `address-choice.ts`: the confirmation is on its own. The two address buttons are read before the onboarding step.

Summaries and commands (`src/services/telegram/`)
- 22 `summary.ts`, 23 `commands.ts`: the Google reconnect text after a delivered summary is on its own; the weekly voice goes on.
- 24 the voice plan check after the text: as in `sendWeeklyVoiceMessage` (reported, no voice, the summary counts).
- 25 weather-only: the WhatsApp half goes through `failedWhatsAppSend`; what Telegram took counts.
- 26 the Share button's edit is on its own. 27 the "sent today" mark is on its own, with a report that says the mark failed.
- 21 feedback: the thank-you is on its own. 35 `/start`: a new person whose first run failed after the account was made is
  still asked "Address me as" (the note `tg:new:<user.id>`, a day), and so is one whose first message was "accept <token>".

Accounts and the app
- 17 `calendar-write/write.ts`: `clearCaches` never throws and the calendar's re-read sits inside that guard.
- 18 `account-linking.ts`: the cleanup and the re-read after a finished link are best effort; the answer is success.
- 19 `pair-handler.ts`, 20 `pair/accept`: names are best effort, the inviter is told whatever the reply does.
- 33 `kid-name-callbacks.ts`: the pending key is taken (GETDEL) before the write; the toast and the edit are best effort.
- 38 gift: the plan and the counters in one transaction, then the cache. 39 trial end: the early-adopter check is inside the
  notice's `try`.
- 40 sign-in ways (confirm, join, remove, Turn on): the list for the answer is best effort (null, and Settings reads it again);
  the session cookie is issued before it; the Join notice goes out whatever the read does.
- 41 a primary calendar (a new one, an edited one, the Google choices): saved and the others cleared in one transaction, because a
  repeated save would find nothing to clear. 42 `switch-platform`: the keys' cleanup is on its own.

## Known and left

- WhatsApp's edit and delete cards (`edit_confirm`, `delete_confirm`) have the same shape, but nothing sends such a card.
- A process killed between a claim and its write loses that one tap ("expired"), as before.
- A setup nudge whose mark can't be written goes out again the next day.
- When Redis fails exactly as the "new person" note is taken, "Address me as" can be asked a second time within the day.
