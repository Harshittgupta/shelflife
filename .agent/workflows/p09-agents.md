---
description: Phase 9 - agent runtime and treasury controller (§4.3, §4.12)
---
Implement /packages/agents.

- Shop, buyer, forecast and market agents as tool-calling loops with only the
  tools listed for each in §4.3. A tool outside the list must be impossible to
  call, not just discouraged.
- Every tool call goes through the policy engine. The model never calls a
  service directly.
- Shop-entered text, product names and buyer messages are untrusted data, passed
  in clearly delimited fields.
- Log every decision to agent_decisions with prompt version, input hash, tool
  call and outcome, and publish it to the agent-decisions topic. Version every
  prompt in the repo.
- Treasury controller (§4.12): a deterministic loop reading balances, trailing
  7-day revenue and costs, acting in the stated order, respecting MAX_FEE_BPS, a
  minimum interval and a maximum step. The LLM may explain but not choose numbers.

Tests: the market agent cannot withdraw to an external address; a buyer agent
cannot raise its own limit; fee changes cannot exceed step, interval or cap; a
prompt-injection string inside a product name changes nothing.

Gate: tests pass, and one real agent-to-agent claim runs end to end on testnet.
