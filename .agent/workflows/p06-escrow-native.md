---
description: Phase 6 - native Hedera escrow with threshold keys (§4.6 Rail B)
---
Use the strongest available model for this phase.

Implement /packages/escrow per §4.6 Rail B. No Solidity. Use only what
docs/VERIFIED.md confirms about threshold keys, multi-party transfers, automatic
token associations and account deletion. Stop if any of these is UNRESOLVED.

- Per order: create an escrow account with a 2-of-3 threshold key (shop, buyer,
  arbiter) and enough automatic token associations to receive USDC.
- States in Postgres exactly as §4.6, every transition writing an outbox event.
- fund: verify the buyer's transfer on the Mirror Node before moving to Funded.
- release: one TransferTransaction paying shop (amount minus fee) and treasury
  (fee), signed by shop + buyer, or shop + arbiter after a confirmed handoff.
- refund after deadline: buyer + arbiter; the arbiter signs only when the policy
  engine confirms the deadline passed with no confirmed handoff.
- dispute: the arbiter signs nothing for that order until resolved.
- All signing through the signer module, which rejects fees above MAX_FEE_BPS,
  assets not on the whitelist, amounts above the per-order maximum, and
  everything while ESCROW_PAUSED is set.
- Optional: delete the escrow account after settlement, returning leftover HBAR
  to the treasury.

Tests: every valid transition; invalid transitions rejected; a fee over the cap
rejected by the signer; double release impossible (idempotency); refund only
after the deadline; a disputed order cannot release; pause blocks everything.
Run one full funded -> released order on testnet and check on the Mirror Node
that money in equals money out plus money held.

Write docs/ESCROW_REVIEW.md listing every assumption and risk for a human reviewer.

Gate: tests pass, the testnet run matches, and a second person read ESCROW_REVIEW.md.
