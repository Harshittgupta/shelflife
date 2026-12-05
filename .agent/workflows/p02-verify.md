---
description: Phase 2 - verify unknowns (research only, no code)
---
Resolve every item in section 12 of docs/ARCHITECTURE.md using official
documentation only. Do not write code.

For each item, add a section to docs/VERIFIED.md with: the question, the answer
in your own words, the exact source URL, the date checked, and your confidence.
If official documentation does not answer it, write UNRESOLVED and say what a
human must confirm.

Items:
- Hedera and ENS prize track rules for ETHGlobal Agentic Markets (I will paste
  them if you cannot read the page).
- Hedera threshold key accounts; atomicity of a TransferTransaction with several
  accounts; maxAutomaticTokenAssociations on account creation; AccountDeleteTransaction.
- Testnet USDC token ID on Hedera from the issuer's own published information.
- x402 on Hedera: facilitator, supported assets, SDK; plus an external x402
  service the market agent can pay for an input.
- HCS message size limit, topic submit keys, Mirror Node REST endpoints for topic
  messages, account transactions, transaction lookup, and network exchange rate;
  plus HCS-14 agent identity (optional extra points).
- ENSv2 contracts and tooling on Sepolia for subnames and text records; ENSIP-25,
  ENSIP-26, ENSIP-28, and ENSIP-31 applicability; the coin type for Hedera address
  records.
- UPI payment link parameters (pa, pn, am, cu, tr, tn).

Gate: I have read VERIFIED.md and every UNRESOLVED item has an owner.
