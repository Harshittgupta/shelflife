ALTER TABLE shops
  ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS shop_type TEXT NOT NULL DEFAULT 'pilot' CHECK (shop_type IN ('pilot', 'team_demo')),
  ADD COLUMN IF NOT EXISTS pin_hash TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS shops_single_team_demo_idx
  ON shops (shop_type)
  WHERE shop_type = 'team_demo';

CREATE TABLE IF NOT EXISTS shop_sessions (
  token_hash TEXT PRIMARY KEY,
  shop_id UUID NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS shop_sessions_shop_idx
  ON shop_sessions (shop_id, expires_at DESC);
