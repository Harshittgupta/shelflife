DROP INDEX IF EXISTS x402_payment_proofs_endpoint_idemp_idx;

ALTER TABLE x402_payment_proofs
  DROP COLUMN IF EXISTS idempotency_key,
  DROP COLUMN IF EXISTS settlement_tx_id,
  DROP COLUMN IF EXISTS response_headers,
  DROP COLUMN IF EXISTS response_body,
  DROP COLUMN IF EXISTS response_status;
