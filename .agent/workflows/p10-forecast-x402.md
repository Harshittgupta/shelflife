---
description: Phase 10 - forecast service behind x402 (§4.8)
---
Implement §4.8 using only what docs/VERIFIED.md confirms about x402 on Hedera. If
no facilitator or SDK is usable, implement the 402 handshake with direct Mirror
Node verification and say so in code comments and the README.

- Respond 402 with price, asset, network and pay-to account.
- Verify payment on the Mirror Node before answering. Reject reused or underpaid proofs.
- Too little history: low-confidence response or refusal. Never fabricate.
- Post every call to forecast-calls. Tag calls from OUR_ACCOUNTS so they are
  excluded from reported revenue.

Tests: unpaid request gets 402; reused proof rejected; underpaid proof rejected;
thin history declines; internal calls are tagged.

Gate: tests pass and one paid call from an account we do not control is on HCS.
