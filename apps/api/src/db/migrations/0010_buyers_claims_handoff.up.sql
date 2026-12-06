ALTER TABLE buyers
  DROP CONSTRAINT IF EXISTS buyers_type_check;

ALTER TABLE buyers
  ADD CONSTRAINT buyers_type_check
  CHECK (type IN ('hostel', 'ngo', 'household', 'organisation', 'outside_agent'));

ALTER TABLE buyers
  ADD COLUMN IF NOT EXISTS name TEXT,
  ADD COLUMN IF NOT EXISTS buyer_type TEXT NOT NULL DEFAULT 'pilot' CHECK (buyer_type IN ('pilot', 'team_demo')),
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended')),
  ADD COLUMN IF NOT EXISTS approved_by TEXT,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS buyers_single_team_demo_idx
  ON buyers (buyer_type)
  WHERE buyer_type = 'team_demo';

ALTER TABLE escrow_accounts
  ADD COLUMN IF NOT EXISTS create_tx_id TEXT,
  ADD COLUMN IF NOT EXISTS associate_tx_id TEXT,
  ADD COLUMN IF NOT EXISTS funding_tx_id TEXT,
  ADD COLUMN IF NOT EXISTS release_tx_id TEXT,
  ADD COLUMN IF NOT EXISTS refund_tx_id TEXT;
