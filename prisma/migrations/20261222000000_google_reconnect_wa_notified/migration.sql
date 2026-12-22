-- WhatsApp stays quiet (docs/superpowers/specs/2026-12-22-whatsapp-quiet-design.md): the Google reconnect notice that
-- follows a scheduled summary (sendReconnectNotice) goes out on WhatsApp once per outage, not after every summary
-- that hits the dead or under-scoped token. This is the mark: when that WhatsApp notice went out. It is set after the
-- WhatsApp send succeeds and cleared by every write that saves a new Google token. Null = not told yet.
-- The Telegram notice and the admin warning are unchanged and have no mark. Existing rows start null, so a person who
-- is mid-outage hears once more, then not again.
--
-- Hand-written and idempotent, like the other recent migrations.

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "googleReconnectWaNotifiedAt" TIMESTAMP(3);
