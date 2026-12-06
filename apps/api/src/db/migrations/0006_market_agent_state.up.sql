CREATE TABLE IF NOT EXISTS market_agent_state (
  id TEXT PRIMARY KEY,
  quote_price_tinybars BIGINT CHECK (quote_price_tinybars IS NULL OR quote_price_tinybars > 0),
  fee_bps INTEGER NOT NULL DEFAULT 200 CHECK (fee_bps >= 0),
  last_price_step_at TIMESTAMPTZ,
  last_ledger_fingerprint TEXT,
  last_cycle_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO market_agent_state (id, quote_price_tinybars, fee_bps)
VALUES ('default', NULL, 200)
ON CONFLICT (id) DO NOTHING;
