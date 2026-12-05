---
description: Phase 11 - ENSv2 shop subnames on Sepolia (§4.9)
---
Use the strongest available model for this phase.

Implement /packages/ens per §4.9 using only the ENSv2 contracts and tooling in
docs/VERIFIED.md. If ENSv2 is not usable on Sepolia, stop and ask.

- Read the parent name from ENS_PARENT_NAME. Never hardcode a name.
- Issue a subname for each active shop.
- Set the Hedera address record with the verified coin type.
- Set text records: payment asset preference, fulfilment rate, completed
  handoffs, last updated, HCS topic and sequence number.
- Update records from live data after confirmed sales, batched to limit transactions.
- No personal data in any record.

Tests: an unknown shop gets no subname; records change after a confirmed sale;
record values match the database and the HCS sequence they cite.

Gate: tests pass, and a real shop's records are visible in the ENS app on Sepolia.
