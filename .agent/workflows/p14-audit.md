---
description: Phase 14 - final audit (run last; no code changes)
---
Audit the whole repo against docs/ARCHITECTURE.md. Do not change code. Write docs/AUDIT.md.

1. For every section 0 to 17: Implemented, Partial or Missing, with file paths
   and test names as evidence. Update TRACEABILITY.md.
2. Search the repo for: mock, fake, dummy, placeholder, lorem, TODO, FIXME,
   hardcoded keys, account IDs or addresses, seed data, localhost URLs in
   production config, logging of secrets. List every hit and whether it is acceptable.
3. Security review against §7.
4. Confirm no personal data reaches HCS or ENS.
5. Confirm every money-moving endpoint is idempotent and every state change
   writes an outbox event.
6. Check that every sponsor claim in README.md matches code, a test and a live link.
7. List everything still unverified or dependent on a human step. Be blunt.

Do not mark anything Implemented unless you ran its tests and show the output.

Gate: I read AUDIT.md, fix each Missing or Partial item with a small prompt citing
its section, then run this audit again.
