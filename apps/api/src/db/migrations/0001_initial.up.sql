-- 0001_initial.up.sql: ShelfLife core schema (§4.1, §4.2, §4.6, §4.14, §5, §16)

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE shops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ens_label TEXT UNIQUE,
  hedera_account TEXT,
  upi_vpa TEXT NOT NULL,
  fssai_licence TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended')),
  floor_policy JSONB NOT NULL DEFAULT '{}'::jsonb,
  cold_chain_approved BOOLEAN NOT NULL DEFAULT FALSE,
  shop_to_shop_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  flags JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status <> 'active' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);

CREATE TABLE products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gtin TEXT UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  shelf_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL REFERENCES shops(id),
  product_id UUID NOT NULL REFERENCES products(id),
  expiry_date DATE NOT NULL,
  date_type TEXT NOT NULL CHECK (date_type IN ('use_by', 'best_before')),
  qty INTEGER NOT NULL CHECK (qty >= 0),
  photo_ref TEXT NOT NULL,
  photo_bytes BYTEA CHECK (photo_bytes IS NULL OR octet_length(photo_bytes) <= 350000),
  captured_by TEXT NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE listings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES batches(id),
  list_price_paise INTEGER NOT NULL CHECK (list_price_paise > 0),
  params JSONB NOT NULL,
  current_price_paise INTEGER NOT NULL CHECK (current_price_paise > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'sold_out', 'delisted', 'expired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE buyers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type TEXT NOT NULL CHECK (type IN ('household', 'organisation', 'outside_agent')),
  hedera_account TEXT,
  daily_limit_paise INTEGER NOT NULL CHECK (daily_limit_paise >= 0),
  rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES listings(id),
  buyer_id UUID NOT NULL REFERENCES buyers(id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  price_paise INTEGER NOT NULL CHECK (price_paise > 0),
  inr_per_usd NUMERIC(18, 6) CHECK (inr_per_usd IS NULL OR inr_per_usd > 0),
  asset TEXT NOT NULL CHECK (asset IN ('INR', 'USDC', 'HBAR')),
  amount_base_units BIGINT NOT NULL CHECK (amount_base_units > 0),
  rail TEXT NOT NULL CHECK (rail IN ('upi_direct', 'hedera_escrow')),
  status TEXT NOT NULL DEFAULT 'Created' CHECK (
    status IN (
      'Created',
      'Funded',
      'Claimed',
      'Confirmed',
      'Released',
      'Expired',
      'Refunded',
      'Disputed',
      'Resolved',
      'Cancelled'
    )
  ),
  deadline TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id),
  rail TEXT NOT NULL CHECK (rail IN ('upi_direct', 'hedera_escrow')),
  external_ref_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'failed', 'refunded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE escrow_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL UNIQUE REFERENCES orders(id),
  hedera_account TEXT NOT NULL UNIQUE,
  asset TEXT NOT NULL CHECK (asset IN ('USDC', 'HBAR')),
  amount BIGINT NOT NULL CHECK (amount > 0),
  state TEXT NOT NULL DEFAULT 'Created' CHECK (
    state IN (
      'Created',
      'Funded',
      'Claimed',
      'Confirmed',
      'Released',
      'Expired',
      'Refunded',
      'Disputed',
      'Resolved'
    )
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE handoffs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL UNIQUE REFERENCES orders(id),
  code_hash TEXT NOT NULL,
  shop_confirmed_at TIMESTAMPTZ,
  buyer_confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE disputes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL UNIQUE REFERENCES orders(id),
  reason TEXT NOT NULL,
  evidence_ref TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved_refund', 'resolved_release', 'dismissed')),
  resolved_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

CREATE TABLE shop_trades (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  from_shop UUID NOT NULL REFERENCES shops(id),
  to_shop UUID NOT NULL REFERENCES shops(id),
  batch_id UUID NOT NULL REFERENCES batches(id),
  price_paise INTEGER NOT NULL CHECK (price_paise > 0),
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'accepted', 'rejected', 'settled', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (from_shop <> to_shop)
);

CREATE TABLE agent_decisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  inputs_hash TEXT NOT NULL,
  tool_call TEXT NOT NULL,
  outcome TEXT NOT NULL,
  ts TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ledger_outbox (
  id BIGSERIAL PRIMARY KEY,
  event TEXT NOT NULL,
  payload JSONB NOT NULL,
  hcs_topic TEXT NOT NULL,
  hcs_seq BIGINT,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE ledger_payloads (
  hash TEXT PRIMARY KEY,
  json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE reconciliation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  flags_json JSONB NOT NULL DEFAULT '[]'::jsonb
);

CREATE TABLE idempotency_keys (
  key TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_hash TEXT NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (key, endpoint)
);

-- Indexes for §6 flows
CREATE INDEX idx_batches_shop_expiry ON batches (shop_id, expiry_date);
CREATE INDEX idx_listings_status_batch ON listings (status, batch_id);
CREATE INDEX idx_orders_listing_status ON orders (listing_id, status);
CREATE INDEX idx_orders_buyer_created ON orders (buyer_id, created_at);
CREATE INDEX idx_orders_status_deadline ON orders (status, deadline);
CREATE INDEX idx_payments_order ON payments (order_id);
CREATE INDEX idx_ledger_outbox_unpublished ON ledger_outbox (id) WHERE published_at IS NULL;
CREATE INDEX idx_agent_decisions_agent_ts ON agent_decisions (agent, ts DESC);

-- Prevent ordering above available batch stock (§4.4, §5)
CREATE OR REPLACE FUNCTION enforce_order_stock_capacity()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_batch_id UUID;
  v_batch_qty INTEGER;
  v_reserved_qty BIGINT;
BEGIN
  IF NEW.status IN ('Expired', 'Refunded', 'Cancelled') THEN
    RETURN NEW;
  END IF;

  SELECT b.id, b.qty
    INTO v_batch_id, v_batch_qty
    FROM listings l
    JOIN batches b ON b.id = l.batch_id
   WHERE l.id = NEW.listing_id
     FOR UPDATE OF b;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Listing % does not exist', NEW.listing_id;
  END IF;

  SELECT COALESCE(SUM(o.qty), 0)
    INTO v_reserved_qty
    FROM orders o
    JOIN listings l ON l.id = o.listing_id
   WHERE l.batch_id = v_batch_id
     AND o.id <> NEW.id
     AND o.status NOT IN ('Expired', 'Refunded', 'Cancelled');

  IF v_reserved_qty + NEW.qty > v_batch_qty THEN
    RAISE EXCEPTION 'ORDER_EXCEEDS_AVAILABLE_STOCK: requested %, available %',
      NEW.qty, GREATEST(v_batch_qty - v_reserved_qty, 0)
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_orders_stock_capacity
  BEFORE INSERT OR UPDATE OF qty, status, listing_id ON orders
  FOR EACH ROW
  EXECUTE FUNCTION enforce_order_stock_capacity();

-- Enforce order state transitions (§4.6)
CREATE OR REPLACE FUNCTION enforce_order_status_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;

  IF (OLD.status = 'Created' AND NEW.status IN ('Funded', 'Claimed', 'Expired', 'Cancelled', 'Disputed'))
     OR (OLD.status = 'Funded' AND NEW.status IN ('Claimed', 'Expired', 'Disputed'))
     OR (OLD.status = 'Claimed' AND NEW.status IN ('Confirmed', 'Expired', 'Disputed'))
     OR (OLD.status = 'Confirmed' AND NEW.status IN ('Released', 'Disputed'))
     OR (OLD.status = 'Expired' AND NEW.status = 'Refunded')
     OR (OLD.status = 'Disputed' AND NEW.status = 'Resolved') THEN
    NEW.updated_at = now();
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'INVALID_ORDER_TRANSITION: % -> %', OLD.status, NEW.status
    USING ERRCODE = 'P0002';
END;
$$;

CREATE TRIGGER trg_orders_status_transition
  BEFORE UPDATE OF status ON orders
  FOR EACH ROW
  EXECUTE FUNCTION enforce_order_status_transition();

-- Enforce escrow state machine transitions (§4.6)
CREATE OR REPLACE FUNCTION enforce_escrow_state_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.state = OLD.state THEN
    RETURN NEW;
  END IF;

  IF (OLD.state = 'Created' AND NEW.state IN ('Funded', 'Expired', 'Disputed'))
     OR (OLD.state = 'Funded' AND NEW.state IN ('Claimed', 'Expired', 'Disputed'))
     OR (OLD.state = 'Claimed' AND NEW.state IN ('Confirmed', 'Expired', 'Disputed'))
     OR (OLD.state = 'Confirmed' AND NEW.state IN ('Released', 'Disputed'))
     OR (OLD.state = 'Expired' AND NEW.state = 'Refunded')
     OR (OLD.state = 'Disputed' AND NEW.state = 'Resolved') THEN
    NEW.updated_at = now();
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'INVALID_ESCROW_TRANSITION: % -> %', OLD.state, NEW.state
    USING ERRCODE = 'P0003';
END;
$$;

CREATE TRIGGER trg_escrow_state_transition
  BEFORE UPDATE OF state ON escrow_accounts
  FOR EACH ROW
  EXECUTE FUNCTION enforce_escrow_state_transition();
