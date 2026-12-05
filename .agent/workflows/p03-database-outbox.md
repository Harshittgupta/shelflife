---
description: Phase 3 - database schema, outbox and idempotency (§4.2, §5)
---
Implement the Postgres schema from section 5 of docs/ARCHITECTURE.md as versioned
migrations.

- Every table and field in section 5 with proper types, foreign keys, NOT NULL
  where required, and indexes for the flows in section 6.
- Batch-level inventory (§4.1) with expiry_date and date_type
  (use_by | best_before) as constrained values.
- ledger_outbox plus a helper that writes the business change and the outbox
  event in one transaction.
- idempotency_keys plus middleware for money-affecting endpoints.
- Constraints that make impossible states impossible: no negative quantity, no
  order above available stock, order and escrow state transitions only as in §4.6.
- No seed data.

Tests: migrations up and down on real Postgres in CI; the outbox event is atomic
(abort the transaction, show no orphan event); state-transition rules.
Update TRACEABILITY.md for §4.2 and §5.

Gate: all tests pass in CI.
