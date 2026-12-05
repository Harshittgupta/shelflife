---
description: Phase 13 - public dashboard and reconciliation (§9)
---
- Public dashboard reading only from HCS and the Mirror Node, never the database.
  Show sales per rail, fees, costs, forecast revenue (internal calls excluded),
  account balances, and the latest reconciliation result.
- Reconciliation job: compare database orders, Mirror Node transfers for escrow
  accounts, and HCS sale records. Flag every difference; never auto-fix. Store
  each run in reconciliation_runs.
- Structured logs with correlation IDs; the metrics and alerts in §9.

Tests: a deliberately altered fixture row produces a flag; the dashboard shows
nothing that is not on HCS or the Mirror Node.

Gate: tests pass and the dashboard shows real testnet data.
