-- 0001_initial.down.sql: Revert initial ShelfLife core schema

DROP TRIGGER IF EXISTS trg_escrow_state_transition ON escrow_accounts;
DROP FUNCTION IF EXISTS enforce_escrow_state_transition();

DROP TRIGGER IF EXISTS trg_orders_status_transition ON orders;
DROP FUNCTION IF EXISTS enforce_order_status_transition();

DROP TRIGGER IF EXISTS trg_orders_stock_capacity ON orders;
DROP FUNCTION IF EXISTS enforce_order_stock_capacity();

DROP TABLE IF EXISTS idempotency_keys;
DROP TABLE IF EXISTS reconciliation_runs;
DROP TABLE IF EXISTS ledger_payloads;
DROP TABLE IF EXISTS ledger_outbox;
DROP TABLE IF EXISTS agent_decisions;
DROP TABLE IF EXISTS shop_trades;
DROP TABLE IF EXISTS disputes;
DROP TABLE IF EXISTS handoffs;
DROP TABLE IF EXISTS escrow_accounts;
DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS buyers;
DROP TABLE IF EXISTS listings;
DROP TABLE IF EXISTS batches;
DROP TABLE IF EXISTS products;
DROP TABLE IF EXISTS shops;
