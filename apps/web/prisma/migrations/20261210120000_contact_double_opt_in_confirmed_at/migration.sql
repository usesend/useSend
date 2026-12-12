-- When a contact confirmed its subscription via the double opt-in link, kept as
-- documented consent. Nullable without a default, so adding it is a metadata-only
-- change and does not rewrite the Contact table.
-- Give up after 3s rather than queue behind a long query. On failure the
-- transaction rolls back and the old deployment keeps serving. To retry:
-- confirm the column does not exist, run `prisma migrate resolve --rolled-back
-- 20261210120000_contact_double_opt_in_confirmed_at`, then redeploy.
BEGIN;
SET LOCAL lock_timeout = '3s';

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "doubleOptInConfirmedAt" TIMESTAMP(3);

COMMIT;
