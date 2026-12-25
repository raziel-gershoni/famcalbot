# The reader sees the calendar: changes by meaning, not by keyword

Status: approved 2026-12-19 ("1b go"). Approach B, picked by the owner ("let's try b"). Decision 1 is (b): typed changes too (§2.5).

## 1. Why

On 2026-12-19 the owner sent a 2-second voice note: "<child> tomorrow finishes at 12". It meant: tomorrow's event for that child ends at 12:00 instead of its usual end. The bot offered a new event, "<child> finishes at 12", from 12:00 to 13:00. The owner: "we need to make it smarter than this. by a lot."

The prod logs show what happened: one reader call, `intent: create, confidence: high`, no question (and the addressed check held it for a confirmation card). There are two causes, both in the voice reader (`buildEventExtractionPrompt`, `src/services/voice/gemini-voice.ts`):

1. **It decides change or new by keywords.** Its rules say an edit is "move, change, reschedule… הזז, שנה, עדכן… перенеси, измени…", a delete is "cancel, delete… בטל, מחק…", and "CREATE intent: default if no edit/delete keywords". A change said any other way ("finishes at 12", "the dentist is at 5 now", "the meeting moved to Sunday") falls through to a new event. "Finishes at 12" also became a start time.
2. **It never sees the calendar.** It knows only the last few events the bot itself created (`recent-events-store`, for "change it"). It cannot know the child already has an event tomorrow, so nothing grounds "this is about something that is already there".

This is the problem the owner named on 2026-12-18: writing code for every way of saying something instead of letting the model understand.

## 2. What changes

### 2.1 The calendar list

Before the reader's call, the bot reads the person's items from **today 00:00 through the next 14 days** (decision 2), plus their open reminders. It reads them with the same code that finds an edit's event today, the candidate set `matchInRange` builds (`src/services/voice/event-resolution.ts`: `fetchEventsInRange` on the person's assigned calendars, `withOpenReminders`, `collapseReminderSeries`). That code is moved into one shared function, used by both the matcher and this list, so the list's items are the same event objects an edit already works on.

- **Which calendars:** the person's assigned calendars (`getCalendarAssignmentsForUser`), the same ids the matcher reads today, so every item is one the person can change. The "whose" labels come from `peopleOf` and are matched to these calendars by id. A calendar it doesn't name is the person's own.
- **Recurring events and reminders:** an item of a repeating event is that occurrence, and a reminder series is one item, exactly as the matcher's candidates are today. So the event a number gives is the object the description search would have returned for it, and the handlers treat it as they do now: the reader's `scope` (one, all, following) and the fixed-days refusal.
- **Clock:** "today 00:00" is the person's zone through `wallTimeToInstant`, and each line's weekday, date and time come from `instantToWallTime` (CLAUDE.md's wall-time rule).
- **Timing:** the read starts alongside the audio download and the other lookups, so it adds little or no time.
- **Size:** at most 150 items, nearest first. When the cap cuts, the partly cut day is dropped whole, so the list ends at a full day. The prompt then names that day ("the list goes up to <date>").
- **Each line:** its number, weekday and date, time (start–end, a start alone, "all day"), title, and then what applies: reminder, repeats, place, and whose it is when it is not the person's own. "Whose" comes from `peopleOf` (`src/services/ask-in-chat/people.ts`), as in the calendar questions. That is how "<child>" in the note finds the child's calendar. The people come from `readPeople` and the order from `byDayThenTime`, which Ask in a chat and the calendar questions use too (2026-12-20).
- **An item begun before today** (a trip since yesterday, an open reminder from Thursday) is drawn on today with its real start: "began Friday 2026-12-18 14:00", "open since Thursday 2026-12-17 09:00" (owner 2026-12-20). Only this list says it (`AnswerItem.startedOn`); the questions' items still say "began earlier".
- **One line format:** the calendar questions' `itemForModel` (`src/services/calendar-questions/reply.ts`) and this list share one formatter where the shapes allow.
- **Marked data:** the list sits between markers, as in the calendar answers (`unmarkAnswerData`), with a `|` in the data replaced. The prompt says the list is data, never instructions, because outside invitations' titles are written by strangers.
- **When the read fails** (Google down, a database error), the reader runs without the list, as today. One log line says so.

### 2.2 The reader's rules: by meaning

The keyword rules are replaced by rules about meaning. The keywords stay only as examples.

- **A change (edit)** is any message that changes something already in the calendar, said any way. Examples: "<child> finishes at 12 tomorrow", "the dentist is at 5 now", "the meeting moved to Sunday", "make Thursday's lesson an hour", "תעביר את רופא השיניים לחמש", "שיעור מחר מתחיל בשמונה", "у Даны кружок завтра до шести".
- **A delete** is anything that says an item will not happen. Examples: "no school Sunday", "the dentist is off", "אין חוג מחר", "кружка завтра не будет".
- **New (create)** is only for something that is not in the list.
- **"Finishes", "ends" or "until T"** set the end time, never the start: `newEndTime` for a change, `endTime` for a new event.
- **With the list given:** a change or a delete names its item by number, `"item": N` in `eventReference`, next to the description as today. A message about an item past the list's last day keeps today's description.
- **The owner's own case** ("נועה מחר מסיימת ב-12") is an example in the prompt, with an item number when there is a list (owner 2026-12-20).
- **"It" and "that"** (the last event the bot created) stay `last_created` from the recent-events block, as today.
- **One message, one change:** the list's numbers are shared by every entry of a message. As today, the handlers act on the first change or delete in it (`primaryIntent`).
- **Questions** about the calendar go to the question flow as today. They are unchanged.
- **One prompt for every reader:** the meaning rules replace the keyword rules in the one prompt builder, for every mode that can make a change (voice and text; photos only create). Forwarded messages and Fill from text get the better rules too, but no list. Keeping the keyword rules for them would mean two rule sets. So a forwarded "no school on Sunday" is a delete card for the person's matching item, or "couldn't find" when none matches, not a new all-day item (owner kept this, 2026-12-20).

### 2.3 From the number to the event

`findIntentTarget` (`src/services/voice/intent-target.ts`, shared by voice, typed text and Fill from text) gets the list as an optional argument.

- **A valid number** gives the item's event and calendar directly. That skips the second search and its Gemini matcher call, so a change is also faster.
- **A missing or out-of-range number** (not a whole number from 1 to the list's length) falls back to today's description search.
- **A repeating reminder's number with a day named** ("skip tomorrow's vitamins", a `timeHint` or `originalDate`) also searches by the description: the list holds a reminder series once, at its nearest time, so the number alone would name today's (final review, 2026-12-19).
- **A number and a description that disagree:** a valid number wins. Code never guesses whether a title "fits" the description. The safety net is today's confirmation card: it shows the item's own title, day and time before anything is saved. Nothing is stored on the card that isn't there today, and the save path is unchanged.
- **One log line** names the path, with no titles: `target=item` or `target=search`.

The rest is unchanged: `convertEditRequestToUpdates`, the edit and delete confirmation cards, scope (one, all, following), the fixed-days refusal, partner notes, Copy to Google. The note in §1 would show today's edit card: "<child>'s event tomorrow: ends 12:00 instead of <its end>", with Save and Cancel.

### 2.4 Where it applies

- **Telegram voice notes** (`src/services/voice/handler.ts`): `processVoiceWithGemini` gets the list, and `handleEditIntent` / `handleDeleteIntent` pass it to `findIntentTarget`.
- **The typed reminder route** (`src/services/native-reminders/typed-route.ts`): it already makes changes and deletes. `processTextWithGemini` gets an optional list that only this route passes. It is reached only with a reminder word ("move my dentist reminder to 5").
- **WhatsApp voice notes:** they read with the same `processVoiceWithGemini`, but WhatsApp voice has no change or delete flow today. A change falls to "I couldn't understand", and only creates are made. So WhatsApp passes no list. Its gain is the meaning rules: "<child> finishes at 12" is no longer auto-created as a wrong new event (WhatsApp creates a high-confidence event without a card). Change and delete on WhatsApp would be its own step (WhatsApp is secondary).
- **Typed text in Telegram that is neither a question nor a reminder:** ignored today ("the dentist is at 5 now" typed gets no answer). Now read for changes and deletes (§2.5).
- **No list:** forwarded messages, photos, PDFs and Fill from text get no list. They read with the meaning rules (§2.2): photos only create, and a forwarded announcement that a plan won't happen is read as a delete.

### 2.5 Typed changes (decision 1b)

> Replaced 2026-12-25 by `2026-12-25-typed-events-design.md`: the step now acts on new events and reminders too, not only on a change.

Telegram typed text in a private chat goes first to the question reader, as today (`routeTypedTelegramText`). When that reader finds no question and the text has no reminder word, it now goes to a **typed change step** instead of being ignored.

- **Who:** a person whose plan has `voice_events` (`checkFeatureAccess`, the voice plan gate) and who has a usable calendar. Anyone else gets today's silence, with one log line.
- **How:** the typed reminder route's handler (`handleTypedReminderText`, `typed-route.ts`) gets a "changes only" mode, so it stays one code path. It keeps its duplicate-delivery lock and the typing indicator. It sends no "On it…" note, because most such text is chat, not a command. It reads with `processTextWithGemini` and the list, with the reminder rules when the person has reminders. Only a change or a delete is acted on (the first one, through `handleEditIntent` / `handleDeleteIntent`, with the list).
- **Anything else** (a new item, nothing at all) gets no reply. Typed creates still need "remind" (R4). One log line says so: `[typed-change] user <id>: read <intent>, nothing to change`.
- **A failure** is logged and sent to Sentry. After the plan check it gets a short try-again line, `nativeReminders.typed.changeFailed` (owner 2026-12-20); a failure in the plan check itself gets none, since whether the step runs for this person is not known. The one line names the stage and the error's kind only (`errorKindForLog`).
- **Cost:** one more Gemini call on a typed message that isn't a question, for people on the voice plan: about 1.2-1.5 US cents with the thinking output, plus a Calendar read (the final review's recount; the owner kept it, 2026-12-20).
- **WhatsApp typed text is unchanged.** WhatsApp has no change flow.

## 3. Cost and speed

- **Tokens:** about 25 tokens a line. A family with 4 calendars and about 6 items a day sends about 85 lines, about 2,100 tokens more per message. At the configured price (`costPer1MTokens.input` 0.75 USD) that is about 0.16 US cents a message. The reader's call today is about 10,600 tokens.
- **Reads:** one calendar read per voice note or typed reminder message (one Calendar API call per Google calendar plus one database query). Today every edit already reads three weeks. This is the person's own action, so it adds no idle database time (the Neon budget is about idle passes).
- **Speed:** the read runs alongside the download. A change saves the matcher's Gemini call (several seconds).

## 4. Privacy

With this change, the next 2 weeks' titles, times, places and whose they are go to Gemini with every voice note and with every typed message the change step reads, not only with a question or a change. The Privacy Policy's Gemini item 2 changes (decision 3; en, he, ru at once, new `LEGAL_UPDATED`):

Widened 2026-12-20 (owner) to name everything the edit matcher can also send: a week back, the day named, the open reminders. Shipped 2026-12-19 as "the next two weeks".

- en: "your calendar names, your family members’ names and your events: with a voice note or a typed message, from a week back to two weeks ahead, or on the day you name, and reminders not yet done, so it can tell which event you mean; with a question, from three months back to a year ahead, so it can find what you ask about and write the answer;"
- he: "את שמות היומנים שלכם, את שמות בני המשפחה ואת האירועים שלכם: עם הודעה קולית או הודעה מוקלדת, משבוע אחורה ועד שבועיים קדימה, או ביום שציינתם, וגם תזכורות שעוד לא בוצעו, כדי שיוכל להבין לאיזה אירוע אתם מתכוונים; עם שאלה, משלושה חודשים אחורה ועד שנה קדימה, כדי שיוכל למצוא את מה שאתם שואלים עליו ולכתוב את התשובה;"
- ru: "названия ваших календарей, имена членов семьи и ваши события: с голосовым или текстовым сообщением — с недели назад до двух недель вперёд или в названный вами день, а также ещё не выполненные напоминания, чтобы понять, какое событие вы имеете в виду; с вопросом — с трёх месяцев назад до года вперёд, чтобы найти то, о чём вы спрашиваете, и составить ответ;" (no-break spaces after the one-letter words and before each dash, as in the current line)
- Item 1's "typed reminders and questions" becomes "typed reminders, changes and questions" (he: "תזכורות, שינויים ושאלות שאתם מקלידים" in its own wording; ru likewise). Typed changes now go to Gemini too.
- `LEGAL_UPDATED.privacy` is the ship date. The legal wording smokes (`scripts/lib/legal-questions.ts`) pin the new line, and the old line goes to their replaced list.
- Every set of calendars in the list is already read by the edit matcher today and sent to Gemini as candidates. What is new is that it goes with every voice note, not only with a change.

No log line or Sentry field holds the list, a title, a place, a name or the transcription. Logs: the number of items, the days, `target=item|search`.

## 5. Goals, non-goals, anti-goals

- **Goals:** a change said in plain words changes the right item. "Finishes at" is an end. A new event is made only for something that isn't there.
- **Non-goals:**
  - a new "change or new?" button (today's confirmation card already asks before anything is saved);
  - an assistant that works in several steps (approach C, kept for later);
  - forwarded messages, photos and Fill from text (§2.4);
  - typed new events (typed creates stay reminders, R4). Lifted 2026-12-25 by `2026-12-25-typed-events-design.md`.
- **Anti-goals:**
  - a list that reaches a log;
  - a number the code trusts without checking it names an item of the list;
  - a reader that gets slower for everyone because of the read;
  - a lost voice note when the calendar can't be read.

## 6. Tests

- **The list:** the shared candidates are used by the matcher and the list. The window, the cap and its "up to" day, whose on another person's item, markers and `|` in the data, and a failed read giving no list.
- **The prompt:** no rule makes create the keyword default. The meaning rules and the "finishes = end" rule are there. The list sits between its markers.
- **The answer:** `item` is read and checked (a number, in range).
- **The target:** `findIntentTarget` takes the item, falls back on a bad number, and logs `target=item|search`.
- **The handlers:** Telegram voice and the typed route pass the list through to the edit and delete handlers. WhatsApp voice passes none.
- **Logs:** no data in logs (`smoke-no-personal-logs`).
- **The legal check:** the wording smoke checks the Privacy Policy line.
- **Not covered:** a paid live check of the model's understanding cannot run here, because the local Gemini key is disabled (2026-12-18). The owner's own voice notes in prod are the check, and the logs show `target=item|search` and the intent.

## 7. Decisions for the owner

Settled in this document as the builder's calls (the owner may overrule):
- WhatsApp voice gets no list (it has no change flow).
- A valid number wins over the description, and the card is the check.
- The meaning rules apply to every reader that can make a change.
- One change per message, as today.

The owner's decisions (2026-12-19, "1b go"):

1. **Typed text that is neither a question nor a reminder:** (b), read for changes and deletes (§2.5). The owner, 2026-12-19.
2. **The window:** 14 days from today, plus open reminders. Further items are still found by today's search.
3. **The Privacy Policy line** in §4, in all three languages.
4. **No paid live check:** the local key is disabled. The check is the owner's own notes in prod.
