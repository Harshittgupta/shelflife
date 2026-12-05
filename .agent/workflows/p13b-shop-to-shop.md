---
description: Phase 13b (optional) - shop-to-shop trades (§4.13)
---
Only start this if every must-have phase has passed its gate.

Implement §4.13: propose_shop_trade and accept_shop_trade tools for the shop
agent, opt-in per shop, policy engine checks on both shops' floors and ceilings,
settlement through the escrow flow between the two shop accounts, recorded to HCS.

Tests: a shop that has not opted in cannot trade; floors and ceilings hold on
both sides; settlement uses escrow and writes outbox events.

Gate: tests pass and one real trade between two real shops is on HCS.
