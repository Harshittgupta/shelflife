---
description: Phase 12 - light onboarding and handoff verification (§4.10, §4.11)
---
Onboarding (§4.10): capture shop name, FSSAI licence number and UPI ID; owner
accepts floor and category limits; manual approval by a named team member with
approved_by and approved_at. A shop that is not active cannot list or create batches.

Handoff (§4.11): one-time code and QR (store only the hash), shop confirmation,
buyer confirmation, pickup window tied to remaining shelf time. On timeout:
Hedera rail refunds through the escrow flow; UPI rail opens a dispute. Both
return stock with a flag on the shop; repeated flags lower its score. Dispute path
with photo evidence and a human arbiter; a disputed order cannot release.

Tests: an inactive shop cannot list; a code works once; an expired code fails;
timeout triggers the correct path per rail; a dispute blocks release.

Gate: tests pass.
