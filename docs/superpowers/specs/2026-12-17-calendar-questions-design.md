# Asking the bot about your calendar — design

Status: approved 2026-12-17, shipped (f1fb830a). Changed 2026-12-18: the model writes the answer (§14), approved by the owner the same day ("go").

## 1. Why

Owner, 2026-12-17: "why can't I talk to the bot and ask him when do I have what? sounds like a must today". A calendar bot that you can add to by voice but can't ask anything feels half-done.

## 2. How it works today

- **The reader.** Every voice note, forwarded message, photo, PDF and typed reminder goes through one AI reader (`src/services/voice/gemini-voice.ts`). It knows four kinds only: create, edit, delete, none. No question is ever answered.
- **Telegram, typed text.** A message that isn't a command, a forward or an `accept <token>` goes to `routeTypedReminderText` (`src/services/webhook-handlers.ts`). It reaches the reader only when it holds a reminder keyword (`hasReminderKeyword`). Anything else gets **no reply at all**.
- **WhatsApp, typed text.** A text that isn't a command or a button id gets the menu: Today / Tomorrow / This week / Next week / Weather / Settings.
- **Voice, both apps.** Voice goes to the reader after the `voice_events` gate (Pro). Telegram's flow is `handleVoiceMessage` (`src/services/voice/handler.ts`); WhatsApp's is its own copy, `handleWhatsAppVoice` in `webhook-handlers.ts`.
  - Voice mode's schema has only create, edit and delete (no `none`). A read that fails comes back as a `create` with no event, and the flow replies with "didn't understand".
- **Typed reminders.** A typed text holding a reminder keyword goes to the reminder reader. When that reader finds nothing it replies "didn't understand" (`nativeReminders.typed.notUnderstood`).
- **Ask in a chat** (Guest Mode, `src/services/ask-in-chat/`). This is the closest feature. A Pro-only gate runs before any model call. A small AI reader (`readAskWindow`, prompt `src/prompts/ask-in-chat.ts`) reads only the day, time and person. It uses a date table so the model never counts weekdays, accepts Hebrew dates, and has a 31-day back / 366-day ahead limit. The code then writes the answer: busy/free only, one line per person (`peopleOf`, `askedLines`).
- **Finding "the dentist".** Voice move and delete use `findIntentTarget` → `findMatchingEvent` (`src/services/voice/event-resolution.ts`). An AI matcher picks one event among candidates from 7 days back to 14 ahead, and reports `multiple_matches` when it can't pick.

## 3. What the owner decided (questionnaire, 2026-12-17; every answer was the recommended option)

1. **Where.** Telegram and WhatsApp, typed and voice, in the person's own chat with the bot.
2. **Plans.** Pro, like Ask in a chat: Pro, the trial, early adopters and the admin's grant. Everyone else gets the "comes with Pro" line.
3. **Answer.** An exact list written by code. The AI only reads the question (and, for "when is X", matches X). It never writes a time. *(Changed 2026-12-18, §14: the model words the answer and picks the list; code still writes every time and date.)*
4. **Calendars.** The same calendars as the person's summary, the partner's shared ones included. Each line says whose it is. A question that names a person narrows to that person, by Ask in a chat's people rule.
5. **How far.** A question with no date looks 1 year ahead and 3 months back. A question that names a date or range reads only that.
6. **What counts.** What the summary shows: events, open reminders, birthdays (with age) and holidays. Shabbat and zman times are a later, separate step.
7. **Voice.** A voice question's answer is spoken when the admin switch "Speak the result of voice commands" (`isTtsOutcomeEnabled`) is on, as for voice commands.

## 4. Questions it answers

- **A day or a range.** "What do I have Thursday?", "what's on next week?", "anything tomorrow evening?", "am I free Sunday at 5?", "what does Dana have this weekend?". It lists what is in that window, narrowed by time or part of day the way Ask in a chat narrows. An empty window gets one line saying nothing is on.
- **A thing.** "When is the dentist?", "when is Noa's birthday?", "when's the next parents' meeting?". It lists the next match. Where the question asks for more ("all the dentist appointments this year"), it lists every match in the window.
- **The last time.** "When was the last haircut?" gives the latest match in the 3 months back.
- **Yes/no forms** ("do I have the dentist this week?") are read as a thing plus a range: the matches are listed, or the answer says there are none.

The AI decides only what is asked: the window, the thing, the person, and next / last / all. The code reads the calendars and writes every date, time and title.

## 5. Approaches

- **A. A question reader of its own (chosen).**
  - **The reader.** A new small prompt, built on Ask in a chat's reader (the same date table, Hebrew dates, time, part of day and `who`). It adds `isQuestion`, `what` (the thing asked about, or null) and `direction` (`next` | `last` | `all`).
  - **Typed questions** go straight to it: one call.
  - **Voice questions.** The voice reader gets a 5th kind, `question`, in voice mode only. It carries just the transcription, and the same question reader takes it from there: two calls.
  - **"When is X"** uses the event finder's AI matcher in a mode that returns every match (one more call).
- **B. Everything in the big reader.** A voice question would take one call. But every typed question would pay for the big prompt. That prompt is shared with forwards, photos, PDFs, typed reminders and Fill from text, so changing it risks all of them, and the date and people rules would live twice.
- **C. A word match in code instead of the AI matcher.** It saves one call, but "dentist" never finds "teeth cleaning, Dr. Cohen".

The owner handed over the how. A it is: it reuses what Ask in a chat and the event finder already do, and it leaves the big reader's other modes alone.

## 6. The flow

One function answers a question, given the account, the question's text and the platform. Every entry point calls it.

1. **Entry points.**
   - **Telegram typed text** in a private chat that is not a command, a forward or an `accept` link. Reminder-keyword texts are included: the question is read first (step 2).
   - **WhatsApp typed text** from an existing account that matches no command, button id or `link`.
   - **Voice on both apps**, when the voice reader returns `question`. Both `handleVoiceMessage` and `handleWhatsAppVoice` call the one answering function.
   - **A reply to one of the bot's answers.** Answers store no `pendingReply`, so a reply to one is typed text like any other and goes through these routes.
   - Group chats and Guest Mode are untouched.
2. **The account, the gate and the order.**
   - **No account:** today's behaviour.
   - **Not allowed** (`checkFeatureAccess`): no model call, and today's routes run as now.
     - A reminder-keyword text keeps the reminder route.
     - Any other text on **Telegram** gets the Pro line with the plans button (Ask in a chat's `proOnly` pattern). We can't tell a question from other text without the AI, so a typed "hi" from Free or Basic gets it too, where today it gets silence. At most once every 6 hours a person (owner, 2026-12-17); other texts in that time get silence, as before.
     - On **WhatsApp**, any other text gets today's menu. Plans can't be bought on WhatsApp.
   - **Allowed:** the question reader runs first, on every typed text that reaches step 1, with no word or length filter in code. When it says the text is not a question, today's routes run exactly as now:
     - the reminder route for a reminder-keyword text;
     - otherwise silence on Telegram and the menu on WhatsApp.

     So "what reminders do I have tomorrow?" is answered, and "remind me to call mom at 5" still makes a reminder.
   - **Voice** is already behind `voice_events` (also Pro), and the answering function asks the same gate again.
3. **The zone** comes from the person's stored zone, as the summary gets it.
4. **The question reader.** One call with a JSON schema, validated and retried as `readAskWindow` does. Each part is checked against the date table; rejected answers are retried.
   - **Not a question:** typed text takes today's routes (step 2). For voice, the reader never gives `question` for it, so nothing changes.
   - **The voice reader's `question` kind** (voice mode only) carries `question`: the question's own words, as said. A note can hold actions and a question ("add the dentist Thursday, and when is Dana's recital?"). The actions go their usual way (the confirmation card or the bulk card), and the question is answered after them, from its own words only.
5. **Read.**
   - **Calendars:** the summary's calendars (`getCalendarsWithOwners`), narrowed to the asked person (`peopleOf`, `askedLines`).
   - **Events, open reminders and birthdays** come through the digest reader (`readLookaheadEvents`, `DEFAULT_ON_DEMAND_READ`, as an on-demand summary reads), over the window.
   - **Holidays** come from `holidaysInRange` (`src/services/hebrew-holidays.ts`), for Jewish culture only, as the summary adds them. They don't come from the calendar read.
   - **Google:** when Google misses the on-demand deadline, or fails, the answer says so, like the summaries (`googleGap`). The FamCal part is still answered.
   - **A window with no date:** 366 days ahead and 92 back for a thing. "Last" reads only the back part, "next" only the ahead part.
   - **Series.** One rule for every repeating item (events, reminders, birthdays, holidays):
     - Inside a named range, every occurrence counts.
     - In a window with no date, a series counts once: its next occurrence for "next" and "all", its last one for "last".
6. **Match** (a thing only). The event finder's matcher (`buildMatchPrompt`, `describeEventForMatching`, `src/services/voice/event-resolution.ts`), in a new "all matches" mode that returns the index of every candidate that is what the person asked about.
   - The candidates are the window's items after the series rule, holidays included.
   - At most 1,500 candidates go to the matcher: the ones nearest today. A cut is logged with its counts.
   - The move/delete finder keeps its 7-back / 14-ahead window and its single-match behaviour, unchanged.
7. **Write the answer** (code only, in the person's bot language).
   - **The heading:** the asked window or thing.
   - **Lines:** grouped by day, using the summaries' date header (`formatDateHeader`, with the person's calendar culture). Each line is time in 24 h, title, and whose it is when it isn't the asker's.
   - **Birthdays:** keep the summary's "(Birthday)" and age.
   - **All-day items:** no time.
   - **Cap:** at most 25 lines, then "and N more" with the Open button.
   - **Telegram:** an Open button to the first day in the Mini App (the partner notes' button pattern).
   - **WhatsApp:** the text plus the usual Telegram promotion line that every WhatsApp message carries.
8. **Voice.** When the switch is on, a spoken form is made from the same lines: the heading, the first 3 lines, then "and N more" when there are more. It goes through the existing spoken-result path (`speakOutcome`, widened to take a few lines). It is fire and forget, like today, and a failure is logged.
9. **Failures.**
   - **A calendar that couldn't be read:** say so, as the summaries do (`googleGap`).
   - **The model giving up:** a short "couldn't read the question" line.
   - Every caught error is logged and sent to Sentry. There is no silent drop.

## 7. Rules it keeps

- **Logs.** No console line or Sentry field holds the question, a transcript, a title, a name or the answer. Log `[ask-calendar] user <id>: kind=<day|thing> days=<n> found=<n> ai=<ms>` and the error kinds. `scripts/smoke-no-personal-logs.ts` covers the new files.
- **Pause.** An answer is a reply to the person's own message, so it is not paused. The new sender is added to `NOT_PAUSED` in `scripts/smoke-pause.ts` with that reason.
- **No timeouts or loops of our own.** Gemini calls go through `withGeminiRetry`, via the AI provider, as `readAskWindow`'s do.
- **Strings.** Every string goes in `messages/` (bot namespace), natively written in he, en and ru, Hebrew gender-neutral. No emoji; Lucide icons don't apply in chat.
- **Times.** Times are in the person's zone, 24 h. Wall times use the repo's resolvers only (`instantToWallTime` and friends), never local `Date` fields.
- **Gemini settings.** The admin settings' model and thinking level, unchanged.

## 8. Legal texts (the owner's word is needed; draft below, en)

The Terms and the Privacy Policy name exactly what goes to the AI and what each plan includes, so this feature needs these changes, in all three languages at once, with a new `LEGAL_UPDATED` for both. The Hebrew and Russian are written to the same meaning in natural language.

- **Terms, service list:** add "asking the bot what's on your calendar and when;" after "adding events from photos…".
- **Terms, plans.**
  - **Free and Basic:** the last item becomes "no asking the bot about your calendar, or when you're free from another chat."
  - **Pro:** the last item becomes "asking the bot about your calendar, and when you're free from another chat."
- **Terms, AI:** "understand voice notes, photos, PDFs and forwarded messages, the questions you ask the bot, and the day and the people you ask about in another chat;"
- **Privacy, use:** "…forwarded messages, typed reminders and questions, and the message you ask about…"
- **Privacy, Google Gemini receives.**
  - Item 1: "…forwarded messages, typed reminders and questions, and a message you ask about in another chat…"
  - Item 2: "your calendar names, your family members' names and your events (for a question, from three months back to a year ahead), so it can match what you ask;"
- `scripts/smoke-terms-plans.ts` keeps matching the plan lines (its `askInChat` flag now covers both).

## 9. Small calls made for the owner (correct any)

- **The gate.** It reuses `ask_in_chat` rather than a new feature key: one "asking ZeHayom" right, so no new admin override or plan-table key. Pro's line on the plan screen becomes "Ask ZeHayom about your calendar, here or from another chat".
- **The answer's language.** The person's bot language, like every other reply in their own chat. (Ask in a chat answers in the language of the message it replies to, because others read it there.)
- **Each question stands alone.** There is no chat history; "and Friday?" is read on its own, as a new question.
- **The welcome text.** The bot's welcome/help text gets one line saying you can ask about your calendar, typed or by voice. Otherwise nobody will find it.
- **No filter in code before the reader.** A word list in three languages would be a hardcoded rule that misses questions. The reader's short prompt costs a fraction of a cent.
- **Free and Basic on Telegram.** A typed text that isn't a reminder gets the Pro line, at most once every 6 hours, where today it gets silence (step 2). Early-adopter mode is off, so Free and Basic see it from release.
- **A voice note with actions and a question.** Both are handled: the actions first, then the answer.

## 10. Non-goals

- Shabbat and zman times (a later step).
- Adding events by typed text on Telegram. Typed text that is an event keeps today's silence.
- Follow-up questions and conversation memory.
- Questions in groups or through Guest Mode. Ask in a chat stays busy/free only and names no event.
- The Mini App, the website, and its feature list (marketing is paused).
- Changing the big reader's forwarded, photo, PDF, typed-reminder or Fill-from-text modes.

## 11. Anti-goals (a failure even if it works)

- A wrong date or time in an answer. The code writes every clock time and date, never the model (§14.5 checks the model's answer for one).
- Showing someone's events that their summary wouldn't show the asker.
- A typed "thanks" or "hi" answered with a calendar list, or with the Pro line from a Pro account.
- A Free account's every typed message costing a Gemini call.

## 12. Cost

- **Every typed text from an allowed account:** 1 Gemini call (the question reader, a short prompt), even when the text turns out not to be a question. A typed reminder therefore costs one call more than today.
- **Typed day question:** that 1 call.
- **Typed "when is X":** 2 calls. The matcher's prompt lists up to 1,500 candidates; series counted once, a busy family's year is usually a few hundred.
- **Voice question:** 1 more call (the voice reader). The spoken answer costs a Gemini speech call when the admin switch is on.
- **Neon:** each question wakes the database, as any reply to a person does. Nothing is added to a timer path.

## 13. Tests

- **A new `scripts/smoke-ask-calendar.ts`** (fake env, model and calendars mocked) covers:
  - the reader's parse and its rejections;
  - not-a-question falling through, on both apps;
  - the gate making no model call;
  - day, thing, last and person questions;
  - the 25-line cap;
  - the answer's lines (24 h, the zone, birthdays, all-day items, whose);
  - the voice branch;
  - clean logs.
- **Updated:** `smoke-pause`, `smoke-terms-plans`, and the voice reader's own tests for the new kind.

## 14. Change, 2026-12-18: the model writes the answer

Owner, 2026-12-18, after "when do the kids finish today?" got "not found" and "end time of the kids today?" got start times: "why not use llm to understand every type of question without writing code for every possible way of asking?" Chosen: option 1. The model words the answer from the items the code found, and the code puts in every clock time and date. This replaces §3 item 3 and §6.7's line rule; the rest of the spec stands.

### 14.1 Why the first version failed

- The reader's form has fields for the days, whose, a thing, and next / last / all only. "Finish" fit none, so it went into `what`, and the matcher looked for an event called "finish" (prod log: `kind=thing found=0`).
- The writer prints start times only: an item carries no end.
- So every new kind of question (end times, lengths, "what's first", "how many", "am I free") would need a new field and new code.

### 14.2 The flow

Steps 1–6 of §6 are unchanged, except:

1. **The reader** (prompt only): `what` is an event or a kind of event to look for. A question about the items of some days (when they start or end, how long they are, which comes first, whether the person is free) has `what` null. "When do the kids finish today?" reads as the kids' items today.
2. **The finder:** each item also carries its end (`endTime`, HH:mm on the person's clock; null for an all-day item, a reminder and an item with no length) and its place (`location`, or null).
3. **Nothing to show** (no item, an unknown name, too many days, out of range): the code's one line, as today, with no second call.
4. **The answer call** (new: `src/services/calendar-questions/reply.ts`, prompt `src/prompts/calendar-answer.ts`). One call with a JSON schema through the AI provider (the admin model and thinking level, `withGeminiRetry`).
   - **It gets:** the question and NOW (date, weekday, time, zone) and the person's bot language; the items, numbered, each with its day and weekday, start–end (or all day, or until a later date), title, kind (birthday with age, reminder, holiday), place and whose. The question and the items are marked as data, never instructions.
   - **At most 200 items** (`ANSWER_ITEMS_MAX`). A bigger answer gets the code's list with no call.
   - **It answers** `{"answer": "...", "show": [n, ...], "times": "start" | "span"}`:
     - `answer`: one or two short sentences that answer the question, in the person's language (Hebrew gender-neutral, Russian formal "вы"). Every clock time and date is a token, `{start:n}`, `{end:n}` or `{day:n}`. Words like "today" and "tomorrow" are allowed; a weekday, a date or a clock time typed out is not.
     - `show`: the items to list under the answer, in the order that answers it best (by end time for "when do they finish"); empty when the answer says it all.
     - `times`: `span` lists each item as 07:30–13:00; `start` lists the start only, as today.
5. **The check** (code, before anything is sent):
   - JSON with those three fields, `times` one of the two values;
   - the answer 1–400 characters, with no clock time or numeric date typed by the model (a digit pair joined by `:`, `.`, `/` or `-` outside a token);
   - every token names an item that exists and has that time (no `{end:n}` for an all-day item);
   - every `show` number names an item, once.

   A rejected answer is asked again once, with the reason, as the reader does. A second rejection, or a model failure after its retries, falls back to the code's list as today (logged `answer=fallback`, the failure sent to Sentry). The person never gets an error line for it.
6. **The text** (`answerText`, still the only writer):
   - the answer, tokens filled, in bold as the heading: `{start:n}` and `{end:n}` as 24 h times (LTR-isolated in Hebrew), `{day:n}` as Ask in a chat's "Thursday 17.12";
   - then the `show` items as today's lines, with a day line wherever the listed items change day when they fall on more than one day;
   - in span mode, an item that began on an earlier day shows "until 13:00" (the existing `until` key, whose words fit a time as well as a date in he/en/ru);
   - 25 lines, then "and N more"; the Google note as today.
7. **Voice:** the spoken form is the answer, then the first 3 listed lines and "and N more".
8. **The log line** gains `answer=model|fallback|none` and `ai2=<ms>`. It still holds no text, title or name.

What the reply to 2026-12-18's question looks like (made-up names):

```
The kids finish by 14:30 today; Noa is last.

07:30–13:00 Kindergarten (Avi)
08:00–13:30 School (Dana)
08:15–14:30 School (Noa)
```

### 14.3 Cost

One more Gemini call for every answered question that has items: a few seconds, and about half a US cent at the price table in `src/config/ai-models.ts`. A typed day question makes 2 calls, a "when is X" question 3 (reader, matcher, answer).

### 14.4 Privacy

The model already receives these events (titles, places, names) for the summaries, so the answer sends it nothing new. No log line or Sentry field holds the question, the answer, a title, a place or a name.

### 14.5 What stays exact, and the limit

The clock times and dates in a reply come from code: in the list, and in the answer through its tokens. The check refuses one the model types in digits, with am/pm or by a month's name (§14.8). The limit: a weekday word, a Hebrew date in words, a length ("about 5 hours"), a count ("3 times") and words like "tomorrow" are the model's own, held by its prompt only.

### 14.6 Legal texts (the owner's word is needed; en draft, he and ru to the same meaning, a new `LEGAL_UPDATED` for both)

- **Terms, AI:** "write your briefings, the voice show and the bot's answers to your questions;"
- **Privacy, Google Gemini receives, item 2:** "…so it can find what you ask about and write the answer;"

### 14.7 Tests

- **New `scripts/smoke-calendar-question-reply.ts`:** the prompt marks the question and the items as data; the check accepts a good answer and rejects each broken one (a typed time, a typed date, a token to a missing item or a missing time, a bad `show` number, a bad `times`); the second try; the fallback after two rejections and after a model failure; no call over 200 items.
- **`smoke-calendar-question-text.ts`:** tokens filled in he/en/ru, span lines, "until 13:00", day lines for items across days, the cap, the spoken form.
- **`smoke-calendar-question-find.ts`:** end times (timed, all-day, reminder, began on an earlier day, overnight) and the place.
- **`smoke-calendar-question-answer.ts`:** no answer call when there is nothing to show; the fallback path; the log fields; no personal data in the logs.
- **`smoke-calendar-question-read.ts`:** the prompt's new `what` rule.
- **A paid live check, with the owner's OK:** about 10 made-up questions in the three languages (the two from 2026-12-18 among them) on made-up events, through the real reader and answer prompts. About 20 calls, under 20 US cents.

### 14.8 After the final review (2026-12-18)

- **An item that runs past its day** (a conference Monday to Wednesday, a party past midnight): the model reads "09:00, ends Wednesday 2026-12-23 17:00"; `{end:N}` writes that day and time; a span line shows the start and "(until 23.12 17:00)".
- **The check** strips what the items themselves say (titles, places, the names of whose they are) before it looks, so "Herzl 12/3" or "Grade 3-4 meeting" can be quoted. It also refuses an am/pm hour, a month's name in en/he/ru (from `Intl`), and a link, web address or @name no item has. A rejection says what to write instead, never the answer.
- **Markers** are removed however they are spaced or cased, again until none is left; a `|` in the data becomes `/`, so a title can't fake a field.
- **Day lines:** with the model's answer, the day of what is listed shows unless one named day is the whole question.
- **The heading** is led inside the bold (an English answer that starts with a Hebrew title reads left to right) and starts with a capital (a Russian answer that starts with `{day:N}`).
- **The Google gap** is told to the model, so it never says the items are all there is. The rejection log line carries `user <id>`. The reader, the finder and the answer share one `now`.
- **The reader's rule:** a word asking about the items' end, length or order is never the thing; a name holding such a word is ("the end-of-year party", "מסיבת סוף השנה").
- **The one re-ask after a rejection** stays: the same pattern as the question reader, and it carries the rejection's reason, which `withGeminiRetry`'s generic re-ask can't.

### 14.9 One Google event once (owner 2026-12-29)

A Google event on several of the person's chosen calendars (an invitation on both partners' calendars, both chosen) was one item per calendar, so an answer could list it twice. Now it is one item:

- The questions' read asks for each event once (`DigestRead.oncePerEvent`, `src/services/calendar-read/digest.ts`), through the calendar screen's own merge (`mergeSameGoogleEvents`: Google's identity and the same start and end, never the title). The other calendars' ids come on the event (`alsoOnCalendarIds`).
- Whose it is: the asker's when any of its calendars is theirs, else everyone's whose calendars it is on ("Noa, Dan"). The model is also told who else has the asker's own event, so an answer about everyone's day can still say so (a question about one named person reads that person's calendars only, as before). The list under the answer names nobody on the asker's own event.
- A thing asked of a named person keeps a match that is on their calendar, even when another calendar's copy is the one shown.
- A copy whose words Google hides (a calendar shared as busy times only, a private event) takes the title, place and notes of a copy that has them (`withKnownWords`), so an event is never listed as "No title", or missed by a search, because the hidden copy is the one shown. The calendar screen and the event alerts had the same gap and use the same function.
- The summaries, Ask in a chat's busy times and the reader's calendar list are unchanged.
