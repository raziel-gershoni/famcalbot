# Lost voice notes: a Telegram connection cut before it was ready

Owner-approved in chat, 2026-12-24 ("do the fixes for now"). Follows the 2026-12-23 cleanup batch, whose Telegram retry
covers a connection Telegram never answered.

## What happens

In the week to 2026-12-23, 3 of 36 voice notes were lost, all in the 17:00 UTC round. Railway's flow logs show that none of
the audio left the server: the new connection failed while it was being opened.

- No answer to the first packet (`AggregateError`, `ETIMEDOUT`): covered since 6fdcdbdc.
- Reset inside the TLS handshake (`read ECONNRESET`): not covered. Node uses the same words for a reset after the whole
  note has arrived, so `connectionNeverOpened` rightly refused it.

On 2026-12-22 a note was delivered, but the admin caption sent after it failed. The two share a `try`, so the person was told
the voice note was unavailable and the use was not counted.

## 1. Tell the two resets apart

- Node's fetch (undici) publishes a connection that failed before it was ready on the diagnostics channel
  `undici:client:connectError`, with the same error object that ends up as the cause under `fetch failed`. A reset once the
  connection was ready is never published there.
- The process subscribes once and remembers those error objects in a `WeakSet` on `globalThis` (Next gives the scheduler and
  the routes separate module instances). The subscription is in place before the Bot API client makes its first call.
- `connectionNeverOpened` is also true when the cause is one of them. Its other rules stay. The one retry in `RetryingApi`
  then covers voice notes, texts and edits, with no second loop and no change to `telegramRetryVerdict`.
- A reset, a closed socket or a timeout after the connection was ready is still never asked again.
- If a Node release stops publishing the channel, behaviour falls back to today's: a lost note, never a double one. A smoke
  against a real local TLS listener fails first.
- The retry's console line says what failed (the method and the system's code), and never a token, a chat id or an address.

## 2. The admin caption fails on its own

- One helper sends the note for both the daily and the weekly voice: send the note, record it as sent (the activity row and
  one use), then the admin's caption in its own `try`.
- A caption that fails is logged and reported to Sentry as a warning. The person is told nothing, no admin warning says the
  voice failed, and the use stays counted.
- A note that fails behaves as today.

The same mistake elsewhere (a later step's failure reported as the failure of something already delivered) is audited across
the bot, and every instance is fixed in a change of its own, after this one.

## Not here

- Asking again on every `ECONNRESET`: it could send a note twice.
- Moving the audio encoding off the main thread.
- Node's 250 ms per-address connect limit.
