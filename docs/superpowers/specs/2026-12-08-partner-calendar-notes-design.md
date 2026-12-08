# Partner calendar notes, and the partner's alerts in the editor

Owner, 2026-12-08: "i created an event in my partner's cal, set an alarm and she did not get the alarm message. also i
thought that despite that we are partners, she would like to get a notification that i created an event in her cal".

## What was found

The partner was not in the event alerts pass at all (Railway logs that morning: every 5-minute pass processed one
user). An event's alert goes to everyone who sees its calendar and has Settings → Event alerts on
(`User.remindersEnabled`, off by default; the reminder cache admits only those, `alertChannelOf`). The owner has them
on and got the alert; the partner has them off. Not a code fault; nothing in the editor said so.

## Decisions (owner, 2026-12-08: "3b . go", the rest as recommended)

1. **The editor says when the partner won't get an alert.** The Alert row of an event on a calendar the partner owns
   says "{name} doesn't get event alerts, so this one reaches only you." when the partner's alerts can't reach them
   (`alertsOnFor`, the same four conditions the pass applies), and the alert is not None.
2. **Which calendars:** every FamCal calendar the partner owns (their own and any kids calendar they own). Google
   calendars are not covered.
3. **Which changes (3b):** added (created there, or moved there from a calendar the partner does not own), a new time
   (start, end, all day, its repeat, a reminder's zman), and removed (deleted there, or moved from there to a calendar the
   partner does not own). A title, place, notes or alert change alone sends nothing; a move between two calendars the
   partner owns sends nothing unless its time changed too.
4. **Reminders** follow the same rule as events. A new reminder always goes on its creator's main calendar, so only an
   edit or delete of the partner's own reminder (on a calendar they share for editing) sends one; a reminder made for
   the partner pings them at its time, as before.
5. **Several at once** (a voice message with several events, "Add all"): one note listing them.
6. **Sound:** a normal notification (not silent).
7. **No setting** to turn it off for now.

My calls:

- **Who is told:** the writer's ACTIVE partner, only when that partner owns a calendar the write touches and is not the
  writer. Anyone else's calendar sends nothing.
- **Channel:** Telegram, with an Open button to the calendar home. An account with no chat and a device with
  notifications on gets a browser notification (`partner-change`, normal urgency, lives a day). WhatsApp-only: not told
  (a WhatsApp message outside the 24-hour window needs an approved template), logged. A suspended or unreachable
  account: not told, logged.
- **Not paused** on Shabbat and Yom Tov: it answers the writer's action, as the partner's "Done by" note does
  (`scripts/smoke-pause.ts` NOT_PAUSED).
- **Words** (in the partner's language, on the partner's clock and week): a header "{name} changed your calendar:" and
  one line per change, "Added: / New time: / Removed: {title}, {when}". The when is the Send a copy card's (`copyWhen`):
  a one-off's date and time (or the day, all day), a series' repeat and usual time. Per line:
  - added: the new item as it is now;
  - new time: one occurrence changed alone → that occurrence as it is now; a one-off, or a series changed for all or
    from an occurrence on → the item as it is now (a "from now on" change names the new part's repeat);
  - removed: one occurrence → that occurrence; a series from an occurrence on → that occurrence, ", and the ones
    after"; a one-off or a whole series → the item as it was.
  A reminder's when has no "all day": a date-only reminder is its day.
- **One code path:** the note is worked out in the event store's four writes (`createNativeEvent`, `createNativeSeries`,
  `updateNativeEvent`, `deleteNativeEvent`), which every FamCal write goes through (the bot, the Mini App, a move, Send a
  copy), so no writer can skip it. What the write was is read before it (the series, the occurrence, the calendars'
  owners, the pairing); the note is made after it succeeds. Working it out never fails or delays the write: an error is
  logged and reported, and the note is sent without being awaited.
- **Batching:** a write inside `withPartnerNoteBatch` (the bulk "Add all" and WhatsApp's bulk auto-create) adds its
  change to the batch, and the batch sends one note per partner when it ends; any other write sends its own note.
- **Privacy:** no log line, Sentry field or cache entry holds a title, a name or the note's text: the log line is
  `[partner-note] user <partner id>: <n> change(s) from user <writer id> sent by telegram|push` or why not.

## Amended after the review (2026-12-08)

- The partner's `alertsOn` also counts a suspended account or a chat that refuses the bot as alerts off (the pass's
  admission, `alertChannelOf`, leaves them out). The hint shows on the partner's FamCal calendars only: on a Google
  calendar Google tells the partner itself.
- An edit or delete of an occurrence that is already gone (a second press, a retried webhook, an old key) sends nothing.
- A repeat stopped from an occurrence: "New time: {title}, {when}, no longer repeats".
- A move from Google onto the partner's FamCal calendar is one batch: when its Google delete fails and the copy is taken
  back, the partner is told nothing.
- A note longer than Telegram allows lists the lines that fit, then "and N more".
- The partner's zone, a reminder's recipient's and the reminder pass's are looked up with their stored Google token
  (`resolveUserTimezoneById`, read only on a cache miss): a lookup without it skipped the Google step and cached the
  default zone for a day.

## Non-goals

A note for Google calendars; a setting to turn notes off; a note for a reminder made for the partner on the writer's
calendar; notes for Done, snooze or an alert change; turning anyone's event alerts on.
