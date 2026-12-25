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
- **Legal lines that this release makes untrue. They change only on the owner's word, and the release waits for it:**
  - Terms, "work only on Telegram": "adding events from typed messages, photos, PDFs and forwarded messages;" → "adding events from photos and PDFs;"
  - Privacy, what we don't keep: "**Photos, PDFs and forwarded messages** (Telegram only)." → "**Photos and PDFs** (Telegram only) **and forwarded messages**."
  - Untrue already, since 2026-12-17: Terms, "work only on Telegram": "asking the bot what's on your calendar and when;" moves to the general list.

## 5. Not in this release

Reading photos and PDFs, changing or deleting an event, and reading a photo's caption on WhatsApp.
