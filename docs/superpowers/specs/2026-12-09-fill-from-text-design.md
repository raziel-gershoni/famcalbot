# Fill from text: the bot's reading on the website and in the Mini App

Owner, 2026-12-08: "1 should be developed" (the proposal: "An 'Add from text' box on the website's calendar. You
paste text, the same AI the bot uses fills in the event form, and you confirm"), for people who reach FamCal without
Telegram (store installs, the website). 2026-12-09: "2b 4b go", the rest as recommended.

## What people see

In the new-item editor (the "+"), a first row "Fill from text" opens a sheet: a text box ("Paste a message, an email or
a schedule"), "Add a photo or PDF", and Read. Reading shows a busy state; a failure says so and keeps the text.

- **One item found:** the editor fills in (event or reminder, title, place, notes, all day, days and times, repeat,
  calendar, a reminder's zman). The person checks it and presses Save, as for any new item.
- **Several:** the sheet lists them (title and when). Tapping one opens it in the editor; saving it brings the list back
  without it. "Add all" saves the rest at once; the partner gets one note for the batch.
- **A change** ("move the dentist to Thursday at 5"): the editor opens on that event with the change filled in; Save
  asks "this one or all" for a series, as always.
- **A delete** ("cancel the dentist"): the event's delete confirmation opens.
- **Nothing found**, or the event to change could not be found, or several matched, or a calendar could not be read: one
  line in the sheet, and the text stays for another try.

## Decisions

1. **Where:** a row at the top of the new-item editor, with Lucide's ClipboardPaste icon (1a).
2. **What it reads (2b):** text, photos and PDFs. Text alone goes to the bot's text reader (`processTextWithGemini`);
   with files, the files go to the bot's photo and PDF reader (`processMediaWithGemini`, a PDF trimmed to its first 20
   pages by `preparePdf`) and the text goes with them as the caption, as a photo's caption does in the bot. Files can
   only add items, as in the bot.
3. **Several (3a):** the list with "Add all" and tap-to-edit.
4. **Changes and deletes (4b):** as the bot reads them, by text only. The event is found the bot's way (the one
   `findIntentTarget`, which the bot's edit and delete now call too); the change is worked out by the bot's
   `convertEditRequestToUpdates` and handed to the editor as wall times.
5. **Who sees the row (5a):** people whose plan has the bot's AI events (`checkFeatureAccess(user.id, 'voice_events')`:
   Pro, the trial, early adopters) and who can add something. The editor info says so (`fill`); the route asks again.

## My calls

- **The text is read as a forwarded message:** "me" is whoever wrote it, and every reminder in it is the reader's own
  (`withPartner: false`, `selfOnly`), as in the bot.
- **Limits:** text up to 2,000 characters (the bot's); up to 10 files of JPEG, PNG, WebP, HEIC, HEIF or PDF, at most 10 MB
  together (the bot allows 40 MB, but the server's heap is 256 MB). Photos are shrunk in the browser first (longest side
  2048 px, JPEG), so a phone photo is well under 1 MB; one the browser can't decode goes as it is.
- **"Change it to 5"** (the last item created): the item the bot last created for the person, when they have Telegram;
  without Telegram the sheet asks which event.
- **Calendar:** the model's pick when it is one the person can add to, else the main one. A Hebrew-date repeat on a
  Google calendar becomes the yearly one, as the editor's calendar pick does.
- **A reminder by a zman with several opinions** (none said): the editor opens with "By zman" on and no zman picked;
  Save asks for one ("Choose the zman"). Never defaulted. In the list such an item is not in "Add all"; it stays, to be
  opened.
- **"Add all"** saves every listed item that passes the editor's own checks, through the editor's save code
  (`createItem`), inside one `withPartnerNoteBatch` (`POST /api/calendar/items/batch`). Items that fail stay listed with
  the reason.
- **A reminder whose anchor or zman could not be placed** ("an hour before the dentist", no dentist found): not added; one
  line says how many need adding by hand.
- **No auto-create** (the bot's admin switch for photos): the person always confirms.
- **One item with something to say** (a long PDF trimmed, files left out, reminders that couldn't be set up) opens as a
  list of one, so the line is seen; one item with nothing to say fills the editor.
- **An item opened from the list** begins as found, so Cancel goes back to the list without asking unless it was changed;
  the "+" editor filled with one item keeps its empty start, so Cancel asks before the find is dropped.
- **A change or a delete** of an item the person can't change or delete says "You can't change this one"; the item is
  read live first, as the pencil reads it.
- **The Settings "Voice input" switch** does not apply: the row is pressed on purpose.
- **Rate:** 10 reads a minute per person (each is a model call).
- **Privacy:** nothing is stored. No log line or Sentry field holds the text, a file, a title or a name. One line per
  read: `[fill] user <id>: <outcome> from <n> chars and <n> file(s), <n> item(s) in <ms> ms`.
- **Copy:** he/en/ru under `calendarHome.fill`, gender-neutral Hebrew, formal Russian.

## Non-goals

Auto-create; voice recording on the web; changes or deletes from a photo; a setting to turn the row off; storing the
text; the bot's typed-message reading.
