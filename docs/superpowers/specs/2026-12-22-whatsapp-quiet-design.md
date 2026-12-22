# WhatsApp: no setup nudges, one reconnect notice per outage

Owner, 2026-12-22. A person can block or report the business number, which lowers Meta's quality rating for it, and there is no spare number. So the WhatsApp messages nobody asked for are cut down. Telegram is unchanged.

## Decisions (owner's answers to the inventory of unasked WhatsApp sends)

1. **Setup nudges stop on WhatsApp.** These are the 10:00 Israel pass's location, choose-calendars and reconnect-Google nudges (`handleSetupReminders`, `src/cron/handlers.ts`).
   - A WhatsApp-only account gets none of them. The pass logs one line with how many it left out, and marks nothing as sent.
   - The admin panel's "Send reminder" (`app/api/admin/send-reminder`) refuses a WhatsApp-only account and says why. The panel shows that reason instead of the button.
   - The admin resets (`reset-reminders`, `switch-platform`) send nothing themselves. Their WhatsApp comments are corrected.
   - The panel's Setup section shows a WhatsApp-only person no overdue count, no due segment in the bars and no Reset row: nothing is ever sent to them, so nothing is overdue and a reset promises nothing.
   - People with Telegram keep their nudges on Telegram.
2. **The Google reconnect notice after a summary goes out once per outage on WhatsApp.** That notice is `sendReconnectNotice` in `src/services/telegram/summary.ts`, which sends the `famcal_notify_<lang>` template. Until now it went out after every scheduled summary that hit a dead or under-scoped Google token, up to twice a day.
   - Now it goes out once, then not again until a new Google token is saved and the connection breaks again. This works like the Copy to Google message, which uses `googleSyncNotifiedAt`.
   - The mark is a nullable timestamp on `User`, with its own migration. It is set when the WhatsApp notice is sent and cleared by every write that saves a new Google token.
   - The summary pass reads it from the user row it already loads, so it adds no query.
   - A WhatsApp-only person whose 24-hour window is open gets the summary itself from the scheduled pass (the code a tap runs), and that code answers a dead token with its text: the scheduled call (`{ scheduled: true }`) sends that text once per outage under the same mark, and a tap, the person's own action, answers every time.
   - Telegram's notice and the admin warning are unchanged.
3. **Unchanged:**
   - plan renewal reminders
   - the Copy to Google reconnect message
   - the partner-accepted notice
   - the summaries and weather-only summary a person set up
   - the sign-in-way security notice

## Copy

Any bot or onboarding text that promises a WhatsApp user setup reminders is corrected in en, he and ru. Every WhatsApp message keeps promoting Telegram.

## Tests

- **Setup nudges:** a WhatsApp-only account gets no nudge from the pass or from the admin route, and a Telegram account still does.
- **Reconnect notice:** it is sent once across two failing passes, and again after a token save followed by a new failure. Telegram's notice still goes out every pass. This holds for a WhatsApp-only person with the window open too, and a tap still answers every time.
- **The mark:** a scan finds every write that saves a Google token and fails on one that does not clear the mark.
- **Pause classification:** `scripts/smoke-pause.ts` stays green, with any new sender classified.
