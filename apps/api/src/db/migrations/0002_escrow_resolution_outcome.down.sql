ALTER TABLE escrow_accounts
  DROP CONSTRAINT IF EXISTS escrow_resolved_requires_outcome;

ALTER TABLE escrow_accounts
  DROP COLUMN IF EXISTS resolution_outcome;
