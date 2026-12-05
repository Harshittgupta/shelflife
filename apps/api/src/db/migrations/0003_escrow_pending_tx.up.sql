ALTER TABLE escrow_accounts
  ADD COLUMN IF NOT EXISTS pending_tx_id TEXT,
  ADD COLUMN IF NOT EXISTS pending_tx_op TEXT
    CHECK (
      pending_tx_op IS NULL
      OR pending_tx_op IN (
        'release',
        'refund',
        'resolve_released_to_shop',
        'resolve_refunded_to_buyer'
      )
    );
