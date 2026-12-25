# Typed and forwarded events on WhatsApp

Owner 2026-12-25 ("ok" to the proposal in chat): a second release after the Telegram one (`2026-12-25-typed-events-design.md`). Typed and forwarded events on WhatsApp get a card; a photo or a PDF, ignored until now, gets one line. Reading photos and PDFs on WhatsApp is not part of this.

## 1. Today

WhatsApp text that is no command goes to the question reader; anything that is no question gets the menu. A forwarded message is taken as typed text. A photo, a PDF or any other message with no words only opens the 24-hour window (`noteWordlessMessage`) and gets no answer.

## 2. Typed and forwarded text

After the question step answers `notQuestion` (`handleWhatsAppWebhook`'s typed branch, still after the 200):

- **Who:** `voice_events` on the plan and a usable calendar. Anyone else gets the menu, as today, with no model call. A `notAllowed` question (no Pro) gets the menu, as today.
- **Reading:** typed text with `processTextWithGemini` as `typed`, its reminders resolved as the person's own words; a message WhatsApp marks as forwarded (`message.context.forwarded` or `frequently_forwarded`) through `readForwardedText`, as on Telegram. A forwarded message is never run as a command ("Feedback session tomorrow…") or asked about as a question: it is someone else's words. No calendar list: WhatsApp has no change flow.
- **One event or reminder:** the card WhatsApp's voice flow shows when it is not sure (`event_create` / `event_cancel` / the opinion buttons), made by one function both use. Nothing is ever saved without a tap, whatever the confidence; voice notes keep their own rule.
- **Several:** one list card with "Create" and "Cancel" (WhatsApp allows three buttons and 1,024 characters in a card's body), confirmed through the same batch code as Telegram's "Confirm all" (one tap acts, `claimPending`). A reminder that needs an opinion chosen gets its own card, as on Telegram.
- **A reminder that can't be placed** gets its question, a refused zman its line, and something new with no readable time gets `nativeReminders.typed.eventUnclear`, each as on Telegram.
- **Nothing for the calendar, an edit or a delete:** the menu, as today.
- **A failure** is reported and answered with WhatsApp's generic error line, not the menu.
- The quoted text and every card fit WhatsApp's limits. The expired card's line stops asking for a voice message.
- **The log** says counts by kind, as on Telegram, never a text, a title or a number.

## 3. Photos and PDFs

A photo or a document from a person who has an account, is not suspended or blocked and has finished the first-run questions gets one line: photos and PDFs work on Telegram for now, with the link that opens or connects the bot. At most once in 10 minutes a person, so an album gets one line, not ten. Stickers, video, reactions, contacts and places stay unanswered. It answers the person's own message, so it is not paused and is no unasked send.

## 4. Words

- The calendar home's empty-day hint for an account with WhatsApp and no Telegram names what works there: type it, send a voice message, or tap +.
- **Legal and bot lines, approved by the owner 2026-12-25** (the three languages together, both legal pages dated the ship day). The first drafts said photos and PDFs work only on Telegram; Fill from text reads them in the browser too, so the texts were corrected before the approval.

| Where | en | he | ru |
|---|---|---|---|
| Terms, "work only on Telegram" | adding events from photos and PDFs you send the bot; | הוספת אירועים מתמונות ומקובצי PDF ששולחים לבוט; | добавление событий по фото и PDF, отправленным боту; |
| Privacy, what we don't keep | **Photos, PDFs and forwarded messages.** We send them to the AI to find events, and we don’t store them. What the AI found, and the text of a message you forward or type, are held for 10 minutes while you confirm. | **תמונות, קובצי PDF והודעות מועברות.** אנחנו שולחים אותם לבינה המלאכותית כדי למצוא בהם אירועים, ולא שומרים אותם. מה שהבינה המלאכותית מצאה, והטקסט של הודעה שהעברתם או הקלדתם, נשמרים 10 דקות, לזמן האישור שלכם. | **Фото, PDF и пересланные сообщения.** Мы отправляем их ИИ, чтобы найти в них события, и не храним их. То, что нашёл ИИ, и текст пересланного или набранного вами сообщения хранятся 10 минут, пока вы это подтверждаете. |
| Terms, the general list (the calendar question leaves the Telegram one, untrue there since 2026-12-17) | answers questions about your calendar; | עונה על שאלות על היומן שלכם; | отвечает на вопросы о вашем календаре; |
| Terms, what the AI understands (its start) | understand voice notes, typed messages, photos, PDFs and forwarded messages, | להבין הודעות קוליות, הודעות מוקלדות, תמונות, | понимать голосовые и текстовые сообщения, фото, |
| Terms, in the browser (untrue since Fill from text, 2026-12-09) | In the browser you add events yourself, or, on Pro, ZeHayom’s assistant fills them in from text, photos or PDFs you give it. Voice notes and messages to the assistant work in the bots, and photos in the Telegram bot. | בדפדפן אתם מוסיפים את האירועים בעצמכם, או, במסלול Pro, העוזר של ״זה היום״ ממלא אותם מטקסט, מתמונות או מקובצי PDF שאתם נותנים לו. הודעות קוליות וכתובות לעוזר פועלות בבוטים, ותמונות בבוט בטלגרם. | В браузере вы добавляете события сами, или, на тарифе Pro, помощник ZeHayom заполняет их по тексту, фото или PDF, которые вы ему дадите. Голосовые и текстовые сообщения помощнику работают в ботах, а фото — в боте Telegram. |
| Plan screen, events | Events added through the bot | אירועים שנוספו דרך הבוט | События, добавленные через бота |
| Telegram's expired list | ⏰ This list has expired. Send your message again. | ⏰ פג התוקף של הרשימה הזו. שלחו את ההודעה שוב. | ⏰ Срок действия этого списка истёк. Отправьте сообщение ещё раз. |
| The Pro line for typed text and questions | Adding events by message and asking about your calendar come with Pro. | הוספת אירועים בהודעה ושאלות על היומן כלולות במסלול Pro. | Добавление событий сообщением и вопросы о вашем календаре входят в тариф Pro. |

The reminder that a plan is ending counts "events added through the bot" too.

## 5. Not in this release

Reading photos and PDFs, changing or deleting an event, and reading a photo's caption on WhatsApp.
