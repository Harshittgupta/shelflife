---
description: Phase 8 - UPI direct-to-shop rail (§4.6 Rail A)
---
Implement §4.6 Rail A. No aggregator and no custody.

- On claim: reserve stock for a configurable payment window and build a UPI
  payment link to the shop's UPI ID using only the parameters in docs/VERIFIED.md.
  Show it as a link and QR.
- Shop confirms payment received in the app. The buyer may enter the UPI
  transaction reference; store only its hash.
- Issue the handoff code only after the shop confirms payment.
- Release the reservation if the shop does not confirm in time.
- Every confirmed sale writes a sale outbox event with rail = upi_direct, amount,
  and the hashed reference. No fee on this rail.

Tests: no handoff code before shop confirmation; reservation released on
timeout; the UPI ID never appears in any HCS record or log.

Gate: tests pass and one real UPI sale is recorded on HCS.
