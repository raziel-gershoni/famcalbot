# Typed events in the bot's chat (Telegram)

Owner 2026-12-25, after a typed event got no answer: "sure, text should work as voice and files". This lifts the "typed new events" non-goal of `2026-12-19-calendar-aware-reader-design.md` (§2.5, §5) and R4's "typed creates are always reminders" for text without a reminder word.

## 1. What was wrong

Typed text in a private Telegram chat that is no question and has no reminder word is already read by the extraction reader (the typed change step). It acted on an edit or a delete only and dropped a new event without a word. Two people met it on 2026-12-25, one of them with their first message. The bot itself says "or type your event instead" when a voice note fails.

The step's log line could not tell a dropped event from ordinary chat: the parser gives "nothing found" as `intent: 'create'` with `error: 'no_event_found'`, so both read "read create, nothing to change".

## 2. What changes

The typed change step (`handleTypedChange`, `src/services/native-reminders/typed-route.ts`) acts on everything the reader finds, as voice does:

- **One new event or reminder:** the confirmation card (`showEventConfirmation`, modality `text`). Nothing is saved before a tap: typed text never auto-creates, whatever the admin's auto-create switch says.
- **Several:** the bulk card (`showBulkConfirmation`, modality `text`).
- **Kinds stay as read.** An event stays an event; a reminder read without a reminder word stays a reminder and is resolved like a voice one (`resolveReminderIntents`, not `selfOnly`: these are the person's own words). `asTypedReminder` stays for the reminder-word route only.
- **A reminder that can't be placed** gets its question (`sendAnchorQuestions`), a zman the parser refused gets its one line (`zmanParseQuestion`), as in voice.
- **An edit or a delete** works as today (the first one, with the calendar list). When one message has both, the card for what is new goes first, then the change; one failing does not stop the other.
- **Something new that can't be read** (the reader meant a create, but a day or a time is missing or unreadable) is answered with one line, `nativeReminders.typed.eventUnclear`: en "Looks like an event, but I couldn't tell when it is. Try: “Meeting with David tomorrow at 3pm”."; he "נראה שזה אירוע, אבל לא הצלחתי להבין מתי. אפשר לנסות למשל: "פגישה עם דוד מחר ב-15:00"."; ru "Похоже, это событие, но неясно, когда оно. Попробуйте так: «встреча с Давидом завтра в 15:00»." It is sent only when nothing else in the message got an answer.
- **Ordinary chat** (the reader's `none`) is told apart by a field the parser sets, never by the error's words (the model can write its own), and still gets no answer, no "On it…" and no card.
- **Who:** as before: a private chat, `voice_events` on the plan, a usable calendar. A person without Pro gets the Pro line from the question step as before. Not gated on "Voice input".
- **The log line** says what was found without any text: `[typed-change] user <id>: read event=1 reminder=0 edit=0 delete=0 unreadable=0` (or `nothing`), then what was sent.

No extra model call: the same read as today. No change to groups, forwarded messages, voice, files or WhatsApp.

## 3. Words

- **Calendar home, empty day hint** (`calendarHome.empty.hintEvents`): typing is added to the ways.
- **Legal** (owner approved 2026-12-25; both pages dated 2026-12-25; the three languages together; no-break spaces in Russian as in the rest):
  - Privacy, use and Gemini lines: "typed reminders, changes and questions" → "typed events, reminders, changes and questions"; he "אירועים, תזכורות, שינויים ושאלות שמקלידים" and "והאירועים, התזכורות, השינויים והשאלות שאתם מקלידים"; ru "события, напоминания, изменения и вопросы, введённые текстом".
  - Terms, service: "adding events from typed messages, photos, PDFs and forwarded messages;" he "הוספת אירועים מהודעות מוקלדות, מתמונות, מקובצי PDF ומהודעות מועברות;" ru "добавление событий по текстовым сообщениям, фото, PDF и пересланным сообщениям;"
  - Terms, plans (three lines): "(no) adding events by voice, typed message, photo, PDF or forwarded message;" he "(בלי) הוספת אירועים בקול, בהודעה מוקלדת, מתמונה, מ־PDF או מהודעה מועברת;" ru "без добавления / добавление событий голосом, текстовым сообщением, по фото, PDF или пересланному сообщению;". "Message" and not "text", because writing an event by hand in the app's editor is in every plan.

## 4. Not in this release

WhatsApp: typed text there that is no question still gets the menu. Explained to the owner 2026-12-25; its own decision. Made the same day: `2026-12-25-whatsapp-typed-events-design.md`.
