-- Existing domains remain managed by useSend. Avoid queuing behind a long query.
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE "Domain" ADD COLUMN "externalSesIdentity" BOOLEAN NOT NULL DEFAULT false;

COMMIT;
