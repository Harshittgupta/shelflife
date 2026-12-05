---
description: Phase 1 - scaffold, traceability and CI
---
Read docs/ARCHITECTURE.md fully. Do not write application code yet.

1. Create a pnpm workspace with: /apps/api, /apps/web, /packages/policy,
   /packages/pricing, /packages/hedera, /packages/escrow, /packages/agents,
   /packages/ens, /docs.
2. Create docs/TASKS.md: a checklist covering every section 0 to 17 of
   docs/ARCHITECTURE.md, each item citing its section and an acceptance test.
3. Create docs/TRACEABILITY.md: columns Spec section, Code location, Test, Status.
4. Set up ESLint, Prettier, TypeScript strict mode, Vitest, and a GitHub Actions
   workflow that runs lint, type-check and tests with a Postgres service.
5. Check .env.example against the spec. Add any missing variable names. No values.

Output: the file tree and any ambiguity in the spec as a numbered list. Stop.

Gate: CI is green on the empty project; TASKS.md covers sections 0 to 17; every
ambiguity is answered.
