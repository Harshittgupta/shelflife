---
description: Phase 7 - Hedera layer, signer module and HCS ledger (§4.7)
---
Implement /packages/hedera.

- Signer module: the only component that can sign. Keys from environment
  variables. Enforces an allow-list of transaction types and destinations,
  per-transaction caps, MAX_FEE_BPS and ESCROW_PAUSED. Logs every request with a
  reason and the requesting module. Never logs key material.
- Script to create the treasury account with a 2-of-3 threshold key. It prints
  the account ID for me to put in .env. It refuses to run unless HEDERA_NETWORK
  is testnet.
- Script to create HCS topics with a submit key: sales, orders, fees, costs,
  forecast-calls, agent-decisions. Prints topic IDs for .env.
- Publisher that sends the §4.7 record format, hash-references payloads over the
  size limit, and writes the returned sequence number back onto the outbox row.
- Outbox relay: publishes unpublished rows to the right topic, marks them only
  after confirmation, retries with backoff, safe to run twice.
- Mirror Node reader with pagination for topic messages and account transactions.
- Low-balance alert for every agent account.

Tests: relay publishes exactly once under retry; relay survives a crash
mid-publish; signer rejects a destination not on the allow-list and an amount
over the cap; a schema scan proves no record type contains personal fields.

Gate: tests pass and one real record is visible on HashScan testnet.
