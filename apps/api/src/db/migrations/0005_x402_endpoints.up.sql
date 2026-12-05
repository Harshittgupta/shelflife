CREATE TABLE IF NOT EXISTS x402_payment_proofs (
  tx_id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL CHECK (endpoint IN ('/forecast', '/quote')),
  request_key TEXT NOT NULL,
  payer_account TEXT NOT NULL,
  asset TEXT NOT NULL,
  amount_base_units BIGINT NOT NULL CHECK (amount_base_units > 0),
  is_internal BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS x402_sales_state (
  id TEXT PRIMARY KEY,
  paused BOOLEAN NOT NULL DEFAULT FALSE,
  pause_reason TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO x402_sales_state (id, paused, pause_reason)
VALUES ('default', FALSE, NULL)
ON CONFLICT (id) DO NOTHING;
