# ShelfLife Traceability Matrix

Maps every section of [docs/ARCHITECTURE.md](./ARCHITECTURE.md) to its code location, verification test, and current status.

| Spec section | Code location | Test | Status |
|---|---|---|---|
| §0 Hackathon scope | `docs/ARCHITECTURE.md`, `docs/VERIFIED.md`, `README.md` | Manual verification against event rules | In Progress |
| §1 Design principles | Workspace-wide (`apps/api`, `packages/*`) | Policy, signer, and safety test suites | Planned |
| §2 What "real" means here | `apps/api`, `apps/web`, `README.md` | Audit check for zero mock/seed data in prod | Planned |
| §3 System overview | `apps/api`, `apps/web`, `packages/*` | API gateway + module integration smoke test | Planned |
| §4.1 Inventory capture | `apps/api/src/inventory/service.ts`, `apps/api/src/server.ts`, `apps/web/src/` | `apps/api/src/inventory/inventory.test.ts`, `apps/web/src/capture-logic.test.ts` | Done (pending live shop batch gate) |
| §4.2 Core backend (Postgres, outbox, idempotency) | `apps/api/src/db/` | `apps/api/src/db/db.test.ts` | Done |
| §4.3 Agent runtime | `packages/agents/src/{prompts,market,ledger,index}.ts`, `apps/api/src/agents/market-runner.ts` | `packages/agents/src/market.test.ts`, `apps/api/src/agents/market-runner.test.ts` | In Progress (Market agent loop done) |
| §4.4 Policy engine and guardrails | `packages/policy/src/index.ts` | `packages/policy/src/index.test.ts` (Layer 1) | In Progress (Layer 1 Done) |
| §4.5 Pricing engine | `packages/pricing/src/index.ts` | `packages/pricing/src/index.test.ts` | Done |
| §4.6 Money: Rail A (UPI direct) | `apps/api`, `apps/web` | UPI URI, reservation window & handoff tests | Planned |
| §4.6 Money: Rail B (Hedera escrow) | `packages/escrow/src/` (`state-machine.ts`, `service.ts`, `hedera-escrow.ts`, `live-escrow-verify.ts`), `apps/api/src/{buyers/service.ts,claims/service.ts}`, `apps/api/src/db/migrations/00{02,03,04,10}_*`, `packages/hedera/src/{signer.ts,mirror.ts}`, `docs/ESCROW_REVIEW.md` | `packages/escrow/src/{escrow,hedera-escrow}.test.ts`, `apps/api/src/claims/claims.test.ts`, live testnet `team_demo` order | Done |
| §4.7 Hedera layer & signer module | `packages/hedera/src/` (`signer.ts`, `publisher.ts`, `relay.ts`, `mirror.ts`, `alerts.ts`, `records.ts`, `setup-*.ts`) | `packages/hedera/src/hedera.test.ts`, `setup-accounts.test.ts`, live testnet `publish-verify.ts` | Done |
| §4.8 Forecast service behind x402 | `apps/api/src/x402/{service,shopper}.ts`, `apps/api/src/db/migrations/0005_x402_endpoints.*`, `packages/hedera/src/{signer,records,x402-client}.ts` | `apps/api/src/x402/x402.test.ts`, `packages/hedera/src/hedera.test.ts` | Done (pending live `shopper-service-xi.vercel.app` confirmation & external paid call) |
| §4.9 ENS identity (ENSv2 on Sepolia) | `packages/ens/src/{config,records,read,setup,setup-agents}.ts`, `apps/api/src/{server,main}.ts` (`GET /agents`, `ensLoop`) | `packages/ens/src/ens.test.ts`, `apps/api/src/agents/ens-route.test.ts`, live Sepolia `pnpm ens:setup-agents` | Done (market & forecast agents; shop subnames tied to §4.10) |
| §4.10 Shop onboarding (light) | `apps/api/src/{shops/service.ts,db/migrations/0008_shop_onboarding.*.sql,inventory/service.ts,server.ts}`, `apps/web/src/{capture-logic.ts,main.ts,dashboard.ts,dashboard-render.ts}` | `apps/api/src/inventory/inventory.test.ts`, `apps/web/src/{capture-logic.test.ts,dashboard.test.ts}` | In Progress (Shop onboarding, PIN auth, policy listings, dashboard UI done; buyer verification pending) |
| §4.11 Handoff verification | `apps/api/src/claims/service.ts`, `apps/web/src/{main.ts,buyer.ts,dashboard-render.ts,dashboard.ts}`, `apps/web/buyer/index.html` | `apps/api/src/claims/claims.test.ts`, `apps/web/src/dashboard.test.ts` | Done (Option B Rail B handoff, `/buyer`, `/shop`, timeout refund) |
| §4.12 Market agent treasury controller | `packages/agents/src/{market,ledger,prompts}.ts`, `apps/api/src/{agents/market-runner.ts,db/migrations/0006_market_agent_state.*,server.ts,main.ts}`, `packages/hedera/src/records.ts` | `packages/agents/src/market.test.ts`, `apps/api/src/agents/market-runner.test.ts` | Done |
| §4.13 Shop-to-shop trades (optional) | `apps/api`, `packages/escrow`, `packages/policy` | Opt-in, dual-bound & escrow settlement tests | Planned |
| §4.14 Configuration defaults | `apps/api`, `packages/*`, `.env.example` | Config validation & integer money-unit tests | In Progress |
| §5 Core data model | `apps/api/src/db/migrations/0001_initial.up.sql` | `apps/api/src/db/db.test.ts` (up/down & triggers) | Done |
| §6 Key flows | `apps/api`, `packages/*` | End-to-end flow integration tests | Planned |
| §7 Security | `.githooks/pre-commit`, `apps/api`, `packages/hedera`, `packages/policy` | Prompt-injection, replay, rate-limit & hook tests | In Progress |
| §8 Compliance and food safety | `packages/policy/src/index.ts`, `packages/hedera`, `packages/ens` | `packages/policy/src/index.test.ts` (cold-chain & `use_by` margins) | In Progress |
| §9 Reliability, observability and reconciliation | `apps/web/{index.html,shop/index.html,src/{dashboard,dashboard-render}.ts}`, `apps/api/src/{server,main}.ts`, `apps/api/src/agents/market-runner.ts` | `apps/web/src/dashboard.test.ts`, `apps/api/src/agents/ens-route.test.ts` (`/` + `/shop` + `POST /admin/agent/run-cycle`) | In Progress (Live dashboard `/`, `/shop`, and `run-cycle` done) |
| §10 Stack & CI | `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.github/workflows/ci.yml` | CI lint, type-check & Vitest run with Postgres | In Progress |
| §11 Build plan | `docs/TASKS.md`, `.agent/workflows/*` | Phase gate checklist completion | In Progress |
| §12 Verify before building | `docs/VERIFIED.md` | Official doc URLs recorded for all §12 items | Verified |
| §13 Changes from production plan | `docs/ARCHITECTURE.md`, `README.md` | Audit against §13 exclusions | Planned |
| §14 Limitations and roadmap | `README.md` | README audit against §14 checklist | Planned |
| §15 Build prompts | `.agent/workflows/*` | Sequential gate tags (`gate-1` .. `gate-15`) | In Progress |
| §16 Submission requirements | `README.md`, `AI_ATTRIBUTION.md` | Pre-submission audit (`p14-audit`) | Planned |
| §17 Git workflow | `.githooks/pre-commit`, git history | Commit format, hook path & clean tree checks | In Progress |
