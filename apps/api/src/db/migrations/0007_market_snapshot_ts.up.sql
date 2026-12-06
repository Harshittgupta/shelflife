ALTER TABLE market_agent_state
  ADD COLUMN IF NOT EXISTS last_snapshot_at TIMESTAMPTZ;
