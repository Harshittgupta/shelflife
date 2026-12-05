ALTER TABLE escrow_accounts
  ADD COLUMN IF NOT EXISTS pending_tx_bytes TEXT;
