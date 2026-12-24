-- The suspension was made by a block (banIdentifier), so an unblock lifts it; an admin's own suspension is not lifted
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "suspendedByBlock" BOOLEAN NOT NULL DEFAULT false;
