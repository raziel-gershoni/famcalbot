# WhatsApp: send directly while the chat is open

Owner-approved 2026-12-20 ("go", then "yes" to the summary templates).

## Why

WhatsApp lets a business send a free-form message only within 24 hours of the person's last message or tap (the
"customer service window"). Outside it only a template may go out. Until now every scheduled WhatsApp send was a template with a
"View" button, and the tap made the summary. A template costs money; a free-form message inside the window is free for the
first 1,000 a month and cheap after. Meta also moved the `famcal_notify_*` templates to Marketing on 2026-12-16 (their
Telegram footer), 6.7 times the Utility price. Research: the "WhatsApp message types and prices" doc (claude.ai artifact
6haj4P7UEFLCmZnAppJDW1).

## What

1. **The window.** Every inbound WhatsApp message or tap from a known person (the text, button and list path and the voice
   path of `handleWhatsAppWebhook`, and a Google-connect claim) stores "open until" = Meta's message `timestamp` + 24 h
   in Redis, one key per user (`wa:window:<userId>`), expiring by itself. No database query. A timestamp in the future
   counts from the receipt, and a message handled late never shortens a window a newer one opened. A photo, sticker or other kind of message the bot does
   not read is not recorded (a template goes out then, as before).
2. **Direct or template.** A scheduled send asks the window: open with at least 10 minutes left (covers the time it takes
   to write a summary) means direct, otherwise the template as today. One log line per decision:
   `[wa-window] user <id>: <kind> direct|template`.
   - The daily and tomorrow summary. A person on WhatsApp alone gets what a tap runs (`sendDailySummaryToUser` /
     `sendTomorrowSummaryToUser` on WhatsApp: the summary, its voice note, the Telegram button). A person on both apps
     gets the text already made for Telegram on WhatsApp too, with the Telegram button (`deliverSummary`'s `waDirect`);
     the voice note stays on Telegram, so the show is made and counted once. With the text off, such a person gets
     nothing on WhatsApp on days the window is open (the voice is on Telegram), and the template on days it is closed.
   - The weather-only summary: on WhatsApp alone, what a tap on its `weather` button runs (`handleWeatherCommand`); on
     both apps, the forecast text Telegram got.
   - The settings notices (a partner accepted, Copy to Google needs reconnecting, the setup reminder, and the admin's
     manual setup reminder): the notice's own words (the Telegram text) with a Settings reply button whose tap sends
     the settings link, as the template's button does (`sendWhatsAppSettingsNotice`). The link is made at the tap: a
     sign-in link lasts minutes and works once, so it never goes out in a notice that is read later.
   - The subscription reminder and the Google-token notice stay templates (their buttons carry no action).
3. **No second try.** A direct send WhatsApp refuses is logged like any failed send; no template follows it. The 10-minute
   spare makes a refusal unlikely, since the window uses Meta's own clock.
4. **Summary templates.** Once Meta approves `zehayom_summary_en` and `zehayom_summary_he` (Utility, no footer, body
   "Your calendar summary for {{1}} is ready. Tap View to see it." / "סיכום היומן שלכם ל{{1}} מוכן. אפשר ללחוץ על
   ״צפייה״ כדי לראות אותו."), the summary template uses them with {{1}} = the day in the person's language and zone
   (e.g. "Monday, December 21", "יום שני, 21 בדצמבר"). Russian's first Utility text failed Meta's pre-check; the
   owner's second wording, `zehayom_summary_ru` («…сводка событий на {{1}} готова…», the weekday in the accusative:
   "среду, 23 декабря"), was approved with the other two on 2026-12-21, so all three languages use it. The button carries the day it
   names ("summary 2026-12-22"): a tap makes tomorrow's summary when that day is the tap's tomorrow, today's when it
   is today or already past, so "for Tuesday" sent Monday evening and tapped Tuesday morning opens Tuesday. Every other notice keeps `famcal_notify_*`. The Telegram button stays on the summary sent after the tap.

## Not doing

No database column, no admin switch, no change on Telegram, no retry with a template after a refused direct send.
