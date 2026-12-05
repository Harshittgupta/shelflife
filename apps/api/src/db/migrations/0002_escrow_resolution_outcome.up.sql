ALTER TABLE escrow_accounts
  ADD COLUMN IF NOT EXISTS resolution_outcome TEXT
    CHECK (
      resolution_outcome IS NULL
      OR resolution_outcome IN ('released_to_shop', 'refunded_to_buyer')
    );

ALTER TABLE escrow_accounts
  DROP CONSTRAINT IF EXISTS escrow_resolved_requires_outcome;

ALTER TABLE escrow_accounts
  ADD CONSTRAINT escrow_resolved_requires_outcome
    CHECK (state <> 'Resolved' OR resolution_outcome IS NOT NULL);
