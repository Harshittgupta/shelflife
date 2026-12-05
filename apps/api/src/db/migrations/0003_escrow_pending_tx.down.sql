ALTER TABLE escrow_accounts
  DROP COLUMN IF EXISTS pending_tx_op,
  DROP COLUMN IF EXISTS pending_tx_id;
