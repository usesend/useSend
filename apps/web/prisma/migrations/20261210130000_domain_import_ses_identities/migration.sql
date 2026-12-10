-- Lets self-hosted admins import SES domain identities that already exist,
-- keeping their Easy DKIM and MAIL FROM setup. All new columns are nullable or
-- have constant defaults, so adding them does not rewrite the Domain table.
-- Give up after 3s rather than queue behind a long query. On failure the
-- transaction rolls back and the old deployment keeps serving. To retry:
-- confirm the type and columns do not exist, run `prisma migrate resolve
-- --rolled-back 20261210130000_domain_import_ses_identities`, then redeploy.
BEGIN;
SET LOCAL lock_timeout = '3s';

-- CreateEnum
CREATE TYPE "DkimSigningType" AS ENUM ('BYODKIM', 'EASY_DKIM');

-- AlterTable
ALTER TABLE "Domain" ADD COLUMN     "dkimHostedZone" TEXT,
ADD COLUMN     "dkimSigningType" "DkimSigningType" NOT NULL DEFAULT 'BYODKIM',
ADD COLUMN     "dkimTokens" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "isImported" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "mailFromDomain" TEXT;

COMMIT;
