ALTER TABLE x402_payment_proofs
  ADD COLUMN IF NOT EXISTS response_status INTEGER,
  ADD COLUMN IF NOT EXISTS response_body JSONB,
  ADD COLUMN IF NOT EXISTS response_headers JSONB,
  ADD COLUMN IF NOT EXISTS settlement_tx_id TEXT,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS x402_payment_proofs_endpoint_idemp_idx
  ON x402_payment_proofs (endpoint, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
