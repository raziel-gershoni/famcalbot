-- The copy calendar name's brand last sent to Google (COPY_BRAND, src/services/google-sync/calendars.ts); null on
-- links named before the rebrand, which the copy worker renames once.
ALTER TABLE "GoogleSyncLink" ADD COLUMN "pushedBrand" TEXT;
