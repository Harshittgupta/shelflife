---
description: Phase 5 - policy engine and pricing engine (§4.4 layer 1, §4.5)
---
Implement /packages/policy and /packages/pricing as pure deterministic libraries
with no network or LLM calls.

Policy rules (§4.4 layer 1, §8):
- never list or sell past expiry; minimum handoff window per category; use-by
  items get a larger margin than best-before (margins are configuration);
- price never below the shop's floor;
- per-buyer daily spend cap;
- quantity never above available stock;
- excluded categories, including cold-chain unless the shop has an approved flag.

Pricing (§4.5): price(t) = max(floor, list_price * discount(t)), discount monotonic
in time to expiry, parameters start_discount, steepness, floor, with bounds on
what the shop agent may propose. With too little sell-through history, fall back
to the shop default and return a reason string.

Tests: table-driven tests for every rule, plus property-based tests (fast-check,
high iteration count) proving: price is never below floor; price never rises as
expiry approaches; nothing past expiry is approved; an out-of-bounds proposal is
clamped or rejected, never accepted.
Update TRACEABILITY.md.

Gate: property tests pass. I read every rule myself.
