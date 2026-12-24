# Block suspends, an asked-for summary always answers, and one policy sentence

Owner, 2026-12-24: "do A B and D". A, B and D are the decisions put to them that morning; C (the zman circle) is separate.

## 1. A: an asked-for summary always answers

A person who asks for a summary (a command, a WhatsApp tap, the Mini App's button) while their settings or their plan
would leave nothing to send gets the text. Today the model writes it and nothing goes out.

- In `deliverSummary`, for a delivery nobody scheduled (`scheduled` unset), with the text off: the text goes out unless
  `wantsSummary(user)` says a voice note will. So: both switches off → text; text off, voice on and no voice summaries in
  the plan or left this month → text; text off, voice on and allowed → the date header and the voice note, as today.
- A plan check that throws counts as "no voice": the text goes out.
- The text sent this way is a text summary like any other: it counts against the text limit, which was asked first.
- A scheduled summary is unchanged: nothing goes to a person who turned both off.
- With a live draft (the Mini App's button) and a voice-only answer, the date header ends the draft. Today nothing ends
  it, and 25 seconds later the draft's safety timer sends the raw text as a message.
- One log line, with the user id only, when the text goes out this way.
- A voice note that fails for a person whose text is off: one who asked gets the summary's text in its place, counted as a
  text summary; a scheduled one gets `errors.voiceUnavailable`, never "your text summary is above", which is not there.

- A text summary counts as a use, and the command as completed, only when a chat took the message.

## 2. B: Suspend and Block

**The rule:** a blocked account is always suspended, and a suspended person is sent nothing and answered nothing.

### 2.1 Block suspends, Unblock lifts it
- `User.suspendedByBlock Boolean @default(false)`: the suspension is a block's, not an admin's own.
- A block is one transaction: the blocklist rows, the web sessions, the devices and the suspension. What follows the
  commit (the caches, the alert entries, the blocklist's cache keys) can fail without undoing or skipping the rest.
- Block, Unblock and Unsuspend each write the account's row first, so that two admins at once are served one after the
  other, and none of them can leave an account blocked and not suspended, or suspended by a block that is gone.
- `banIdentifier` suspends: the account named by
  `{ userId }`; for a bare identifier, the accounts that hold it. Set where `suspendedAt` is null or the suspension is
  already a block's (a second block updates its reason and date). An admin's own suspension stays theirs.
- An account signed out only because its sign-in email is the blocked account's Google address is not suspended: the admin
  did not name it. It is signed out on the web, as today.
- `suspendUser` writes `suspendedByBlock: false`: an admin's own suspension outlives the block.
- `unbanIdentifier`, in one transaction with the rows' delete: every account with `suspendedByBlock` that has no blocked
  identifier left is unsuspended. One that still has some stays suspended, and the answer says so (`stillBlocked`), also
  when the suspension is an admin's own.
- `unsuspendUser` refuses an account that has a blocked identifier (409 `BLOCKED`): unblock it instead.
- An account blocked before this release and not suspended stays as it is until Block is pressed again (production data is
  changed only on the owner's word).

### 2.2 The panel
- The profile's data carries `blocked: { at, reason } | null`: whether any identifier of the account is on the blocklist.
- Blocked: "Blocked <date>", the reason, and an Unblock row that unblocks everything at once (`unban` with `user_id`), in
  place of Suspend and Unsuspend. The Block row stays only while the account is not suspended.
- The Block sheet says that the account is suspended too.
- The Blocked list: after one entry goes while the account still has others, the line says that it is still suspended and
  that the profile unblocks everything at once.

### 2.3 The alerts stop and start at once
Suspend, Unsuspend, Block and Unblock each re-sync the account's event alert entry (`afterDevicesChanged`) after the
commit, for every account, not only one that had a browser device. A read of the alerts cache that fails leaves the cache
as it was; it used to be read as empty and written back, which silenced everyone until the next hourly rebuild.

### 2.4 No notice about a plan to a suspended person
The 3-day and last-day reminders skip them. The plan still ends on time, and the trial too, without the notice (the
trial-ended notice had the same gap). Each skip is one log line.

A refund's note and the admin's Send reminder are not sent to a suspended person either (Telegram shows the refund itself).

### 2.4a A suspended admin
A suspended admin is no admin: `verifyAdminAccess` refuses them, and the messages to the admins skip them. Until now they
kept every admin route, and could lift their own block.

### 2.4b A payment that lands after the suspension
Telegram took the Stars, so the payment is credited (the admin can then refund it), without a confirmation.

### 2.5 An invite from a suspended person
`acceptInvite` answers `INVITE_REVOKED` while the inviter is suspended or blocked, and does not use the invite up, so it
works again once they are back. `getInviteByToken` answers null, so the invite page shows no name. `notifyInviterOfAccept`
sends nothing to a suspended inviter.

### 2.6 WhatsApp
- The sender is looked up by one helper: by the id the message came from, then by the BSUID and the phone number in the
  contact. Whichever of the two the account lacks is saved, before a refused person's message is dropped too, so that they
  are recognised when a later message carries only the other.
- Only the message that made the account is answered with the welcome; another that arrives at the same moment is an
  existing person's.
- A link code of a suspended Telegram account is refused as an expired one.
- A message with no phone number in it is checked against the blocklist by the number on the account that was found.
- A voice note goes the way of a text: a new person is registered and welcomed, an account found only by its BSUID is
  served, and the BSUID is saved.
- **Limit:** a person who was blocked and then deleted, or whose BSUID we never saw, can't be recognised by a message with
  no phone number. The blocklist holds no BSUID, and the Privacy Policy lists what it holds.

### 2.7 Redis errors in the logs
Upstash's errors quote the command they refused, and keys such as `blocked:wa:<number>` hold a phone number. Both
scrubbers (the console's and Sentry's) keep the command's name only.

## 3. D: the Privacy Policy, "Signing in"
Only the condition changes, in the three languages, dated 2026-12-24:
en "if we can’t tell you in your chat", he "אם אי אפשר להודיע לכם בצ׳אט", ru "если мы не можем сообщить об этом в чате".

## Not in this release
Suspending the people blocked before it; a BSUID on the blocklist; anything in the partner's view of a suspended person.
