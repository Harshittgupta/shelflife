# AI usage disclosure

Antigravity (Gemini Hydrogen and a stronger model for planning, escrow, agents and
ENS) was used for code generation. Every change was reviewed by the team before commit.

| Phase | Files generated | Model | Reviewed by |
|---|---|---|---|
| Phase 1 | `package.json`, `pnpm-workspace.yaml`, `tsconfig*.json`, `eslint.config.mjs`, `.prettierrc.json`, `.prettierignore`, `vitest.config.ts`, `.github/workflows/ci.yml`, `.env.example`, `docs/TASKS.md`, `docs/TRACEABILITY.md`, `apps/*/`, `packages/*/` | Gemini 4 Hydrogen (Antigravity) | |
| Phase 2 | `docs/VERIFIED.md`, `docs/ARCHITECTURE.md` (Render hosting update), `.env.example`, `docs/HUMAN_TASKS.md`, `docs/TASKS.md`, `docs/TRACEABILITY.md` | Gemini 4 Hydrogen (Antigravity) | |
| Phase 3 (`p05-policy-pricing`) | `packages/policy/src/index.ts`, `packages/policy/src/index.test.ts`, `packages/pricing/src/index.ts`, `packages/pricing/src/index.test.ts`, `package.json`, `pnpm-lock.yaml`, `docs/TRACEABILITY.md`, `docs/TASKS.md` | Gemini 4 Hydrogen (Antigravity) | |
| Phase 4 (`p03-database-outbox`) | `apps/api/package.json`, `apps/api/src/index.ts`, `apps/api/src/db/*`, `docs/TRACEABILITY.md`, `docs/TASKS.md`, `pnpm-lock.yaml` | Gemini 4 Hydrogen (Antigravity) | |
| Phase 5 (`p07-hedera-hcs`, sub-task 1) | `.env.example`, `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `packages/hedera/package.json`, `packages/hedera/src/setup-accounts.ts`, `packages/hedera/src/setup-accounts.test.ts` | Gemini 4 Hydrogen (Antigravity) | |
| Phase 5 (`p07-hedera-hcs`, core) | `packages/hedera/src/{signer,records,publisher,relay,mirror,alerts,setup-treasury,setup-topics,publish-verify,index}.ts`, `packages/hedera/src/hedera.test.ts`, `docs/TRACEABILITY.md`, `docs/TASKS.md`, `package.json` | Gemini 4 Hydrogen (Antigravity) | |

| Phase 6 (`p04-inventory`) | `apps/api/src/{server,main,index}.ts`, `apps/api/src/inventory/{service,inventory.test}.ts`, `apps/web/{index.html,vite.config.ts,public/*}`, `apps/web/src/*`, `docs/TRACEABILITY.md`, `package.json`, `eslint.config.mjs` | Gemini 4 Hydrogen (Antigravity) | |

| Phase 7, part a (`p06-escrow-native`) | `packages/escrow/package.json`, `packages/escrow/src/{state-machine,service,escrow.test,index}.ts`, `docs/TRACEABILITY.md`, `pnpm-lock.yaml` | Gemini 4 Hydrogen (Antigravity) | |
| Phase 7, part b (`p06-escrow-native`) | `packages/escrow/package.json`, `packages/escrow/src/{hedera-escrow,hedera-escrow.test,service,state-machine,escrow.test,index}.ts`, `packages/hedera/src/{signer,mirror,hedera.test}.ts`, `apps/api/src/db/{migrations/000{2_escrow_resolution_outcome,3_escrow_pending_tx}.*.sql,db.test.ts}`, `docs/{TRACEABILITY,VERIFIED}.md`, `pnpm-lock.yaml` | Gemini 4 Hydrogen (Antigravity) | |
| Phase 7, part c (`p06-escrow-native`) | `apps/api/src/db/{migrations/0004_escrow_pending_tx_bytes.*.sql,db.test.ts}`, `packages/escrow/src/{service,hedera-escrow,hedera-escrow.test,live-escrow-verify}.ts`, `packages/policy/src/{index,index.test}.ts`, `.env.example`, `package.json`, `docs/{ESCROW_REVIEW,ARCHITECTURE,VERIFIED,TASKS,TRACEABILITY}.md` | Gemini 4 Hydrogen (Antigravity) | |
| Step 11 (`p10-forecast-x402`) | `apps/api/src/{x402/{service,shopper,x402.test}.ts,db/{migrations/0005_x402_endpoints.*.sql,db.test.ts},server.ts,main.ts,index.ts}`, `apps/api/package.json`, `packages/hedera/src/{signer,records,x402-client,index,hedera.test}.ts`, `packages/hedera/package.json`, `docs/{VERIFIED,TASKS,TRACEABILITY}.md`, `pnpm-lock.yaml` | Gemini 4 Hydrogen (Antigravity) | |
| Deploy prep (`§16`) | `render.yaml`, `docs/{DEPLOY,VERIFIED}.md`, `apps/api/src/{x402/{service,self-test,shopper,x402.test}.ts,server.ts,main.ts}`, `packages/hedera/src/{mirror,x402-client,hedera.test}.ts`, `apps/web/package.json`, `package.json`, `pnpm-lock.yaml`, `.env.example` | Gemini 4 Hydrogen (Antigravity) | |