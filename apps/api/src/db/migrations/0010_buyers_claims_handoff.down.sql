ALTER TABLE escrow_accounts
  DROP COLUMN IF EXISTS refund_tx_id,
  DROP COLUMN IF EXISTS release_tx_id,
  DROP COLUMN IF EXISTS funding_tx_id,
  DROP COLUMN IF EXISTS associate_tx_id,
  DROP COLUMN IF EXISTS create_tx_id;

DROP INDEX IF EXISTS buyers_single_team_demo_idx;

ALTER TABLE buyers
  DROP COLUMN IF EXISTS approved_at,
  DROP COLUMN IF EXISTS approved_by,
  DROP COLUMN IF EXISTS status,
  DROP COLUMN IF EXISTS buyer_type,
  DROP COLUMN IF EXISTS name;

ALTER TABLE buyers
  DROP CONSTRAINT IF EXISTS buyers_type_check;

ALTER TABLE buyers
  ADD CONSTRAINT buyers_type_check
  CHECK (type IN ('household', 'organisation', 'outside_agent'));
