# ShelfLife Build Tasks

Checklist covering every section (`§0`–`§17`) of [docs/ARCHITECTURE.md](./ARCHITECTURE.md). Every item cites its spec section and acceptance test.

## §0 Hackathon scope
- [ ] Confirm ETHGlobal Agentic Markets build-window deadline, Hedera (Most Profitable Agent) rules, and ENS prize track rules in `docs/VERIFIED.md` (`§0`).
  - **Acceptance test:** `docs/VERIFIED.md` records the confirmed deadline, Hedera rules, and ENS rules with source URLs and verification dates; `docs/ARCHITECTURE.md` §0 reflects the confirmed deadline.
- [ ] Label all Hedera and ENS Sepolia usage as testnet across API responses, UI, and `README.md` (`§0`, `§1.7`, `§13.1`).
  - **Acceptance test:** UI components, API metadata, and `README.md` explicitly state Hedera testnet and Sepolia testnet; no mainnet endpoints appear in config or tests.

## §1 Design principles
- [ ] Enforce deterministic money movement, real inventory provenance, food-safety hard stops, and honest labelling across modules (`§1.1`–`§1.7`).
  - **Acceptance test:** Policy and signer unit tests reject past-expiry listings, reject LLM-initiated direct fund transfers, and verify idempotency and outbox logging on state transitions.

## §2 What "real" means here
- [ ] Enforce no-fake-data rule in production code and restrict pilot-scale claims to exact DB/HCS counts (`§2`).
  - **Acceptance test:** CI lint/audit check confirms zero mock/seed data imported by production modules; `README.md` pilot numbers match queried DB/Mirror Node counts.

## §3 System overview
- [ ] Wire modular service architecture connecting Shop/Buyer PWAs, API gateway, Postgres + outbox, Policy engine, Agent runtime, Treasury controller, Signer module, UPI rail, Hedera testnet, and ENS Sepolia (`§3`).
  - **Acceptance test:** Integration smoke test exercises API gateway -> Postgres/outbox -> policy engine -> signer boundary with zero direct bypasses.

## §4 Components

### §4.1 Inventory capture
- [x] Implement primary packet-scan intake (barcode lookup against `products` table, unknown product creation, OCR date proposal in editable field, explicit owner confirmation) and manual entry fallback with mandatory packet photo resized to ~200 KB and stored in Postgres (`§4.1`).
  - **Acceptance test:** API + PWA tests verify batch creation fails without `photo_ref` or owner confirmation, stores `product_id`, `batch_id`, `expiry_date`, `date_type`, `quantity`, `shop_id`, `photo_ref`, `captured_by`, `captured_at`, and persists unknown barcodes to `products`. *(Note: Barcode scanning requires HTTPS and `BarcodeDetector` is unavailable on iOS Safari, where manual barcode entry is the fallback; the "one real batch at a real shop" verification moves to Step 8 / `/p12-onboarding-handoff` after Render deploy, because a shop can only become active through onboarding.)*

### §4.2 Core backend
- [ ] Implement Postgres schema, crash/restart-safe in-process scheduled loops (outbox relay, treasury controller, ENS updater, reconciliation), `GET /health` (no auth, no secrets), and idempotency keys on claim, payment, release, and refund endpoints in one modular service serving API + built PWA (`§4.2`, `§16`).
  - **Acceptance test:** Postgres integration test confirms state change + `ledger_outbox` insert commit atomically (rollback leaves neither); replaying any money-affecting endpoint with the same `Idempotency-Key` returns the cached response without duplicate side effects.

### §4.3 Agent runtime
- [ ] Build LLM tool-calling runtime with versioned prompts, configurable `LLM_PROVIDER` / `LLM_API_KEY`, strict JSON schemas, decision logging (`agent_decisions`), and role-restricted tool allow-lists routed through the policy engine (`§4.3`).
  - **Acceptance test:** Unit/integration tests verify every agent role can only invoke its permitted tools, cannot bypass the policy engine, and writes `agent_decisions` with `prompt_version`, `inputs_hash`, `tool_call`, `outcome`, and `ts`.

### §4.4 Policy engine and guardrails
- [ ] Implement Layer 1 policy checks (floor price, expiry & minimum handoff window, per-buyer daily spend cap, available stock, excluded categories), Layer 2 signer checks, and Layer 3 human approval gates (`§4.4`).
  - **Acceptance test:** Vitest + `fast-check` property tests prove policy engine blocks prices `< floor`, listings past expiry or inside handoff window, over-cap buyer claims, over-stock quantities, and unapproved cold-chain categories even under adversarial inputs.

### §4.5 Pricing engine
- [x] Implement deterministic monotonic discount curve `price(t) = max(floor, list_price * discount(t))`, parameter clamping/rejection against owner bounds, scheduled/event recomputation, and sell-through feedback with fallback reason string (`§4.5`).
  - **Acceptance test:** `fast-check` property tests prove `price(t)` is always `>= floor` and monotonically non-increasing as time-to-expiry shrinks; out-of-bounds LLM proposals are clamped/rejected; low-history feedback falls back to shop default with a non-empty reason string.

### §4.6 Money: two rails
- [ ] Implement Rail A (UPI direct to shop): reserve stock for payment window, build `upi://pay` link and QR to shop's UPI VPA, confirm receipt by shop, hash optional UPI ref, issue handoff code only after confirmation, release expired reservations, open dispute on missed handoff (`§4.6`).
  - **Acceptance test:** Integration test verifies UPI URI parameters, confirms handoff code is withheld until shop confirms payment, verifies reservation release on timeout, and confirms zero INR custody or platform fee on Rail A.
- [x] Implement Rail B (Hedera native escrow): per-order 2-of-3 threshold-key escrow account (shop, buyer/shared `BUYER_AGENT_ACCOUNT_ID`, arbiter; creation & explicit USDC `0.0.429274` association paid by `MARKET_AGENT_ACCOUNT_ID`) with `maxAutomaticTokenAssociations = 0`, state machine (`Created -> Funded -> Claimed -> Confirmed -> Released`, plus `Expired -> Refunded` and `Disputed -> Resolved`), Mirror Node funding verification, atomic release to shop + `MARKET_AGENT_ACCOUNT_ID`, deadline refund, dispute lock, on-chain retry/duplicate recovery, and `ESCROW_PAUSED` / `MAX_FEE_BPS` / `PER_ORDER_MAX_PAISE` / `PER_TX_MAX_*` enforcement (`§4.6`, Option B buyer agent claims + HBAR conversion via `INR_PER_USD` & Mirror Node exchange rate + buyer `300 HBAR` / market `2 HBAR` per-role caps). *(One live USDC verification run with `0.0.429274` remains optional when USDC balance arrives.)*
  - **Acceptance test:** Hedera testnet integration test + unit state-machine tests verify 2-of-3 signature requirements, Mirror Node confirmation before `Funded`, atomic split transfer, `ESCROW_PAUSED` blocking arbiter signatures, and HCS sale publication for both rails.

### §4.7 Hedera layer
- [ ] Implement Hedera SDK client, Mirror Node REST client, ECDSA agent accounts (`MARKET_AGENT_ACCOUNT_ID` as primary earning/spending agent with profit sweep to 2-of-3 threshold-key treasury), `LOW_BALANCE_THRESHOLD_TINYBARS` alerts, 6 HCS topics with shared `HCS_SUBMIT_KEY` held by the relay, `ledger_payloads` table + public read-only API for oversized payloads, and central signer module with allow-list, caps, and audit logs (`§4.7`).
  - **Acceptance test:** Signer unit tests reject non-allow-listed destinations/tx types, amounts above cap, fees `> MAX_FEE_BPS`, and any call when `ESCROW_PAUSED=true`; Hedera testnet integration test posts and reads back an HCS sale message via Mirror Node without PII.

### §4.8 Forecast service behind x402
- [x] Implement `GET /forecast?shop=...&date=...` (free insufficient-history check before `402`) and `GET /quote` (`x402 v2`, `exact`, `hedera:testnet`, Blocky402, `FORECAST_PRICE_USDC_UNITS=50000`, paid to `MARKET_AGENT_ACCOUNT_ID`), verifying Mirror Node settlement before answering, rejecting reused or underpaid proofs, logging calls to `forecast-calls` with `OUR_ACCOUNTS` exclusion, and integrating external shopper double-charge audit (`0.0.11727234`, `1 HBAR` cap) pausing paid sales on double-charge detection (`§4.8`). *(Live call to `shopper-service-xi.vercel.app` and external paid call held until confirmed deployed.)*
  - **Acceptance test:** API test confirms unauthenticated/unpaid request returns `402` with payment instructions, paid request with verified Mirror Node tx returns real-history forecast or low-confidence notice, and `OUR_ACCOUNTS` calls are tagged and excluded from external revenue totals.

### §4.9 ENS identity (ENSv2 on Sepolia)
- [x] Implement ENSv2 subname setup (`market.<parent>`, `forecast.<parent>`) via `@ensdomains/ensjs/wallet/v2` + `viem` on Sepolia, setting Hedera coin `3030` address records, ENSIP-26 (`agent-context`, `agent-endpoint[x402]`, `agent-capabilities`, `description`), ENSIP-31 ERC-7930 `payment-preference` (`USDC 0.0.429274` + `HBAR` on `hedera:testnet`), HCS topic text records, periodic ledger-to-ENS updater loop (`ENS_UPDATE_INTERVAL_MINUTES`), and public read-only `GET /agents` (`§4.9`). *(Per-shop `<shop>.<parent>` subname issuance on approval remains tied to Step 8 shop onboarding.)*
  - **Acceptance test:** Sepolia integration test + unit tests verify subname resolution, Hedera address record encoding, and batched text record updates citing real HCS sequence numbers.

### §4.10 Shop onboarding (light)
- [ ] Implement shop onboarding (`POST /shops` for `pilot` and single `team_demo` shop with `"none (team demo shop)"` FSSAI, `POST /admin/shops/:id/approve` issuing a one-time hashed PIN, `POST /shops/login` short-lived session token scoping `POST /batches` & `GET /batches` strictly to own shop, policy-checked auto-listing with `listing_created` outbox event, public `GET /listings` with live pricing & IST times without PII, `/shop` onboarding/login/capture flow, Dashboard `Live listings` + admin `Pending shops` approval; buyer verification & API keys for outside agents remain for claim phase) (`§4.10`, `§4.1`).
  - **Acceptance test:** API tests reject listing/batch attempts by non-active shops, reject unauthenticated requests and cross-shop access attempts (`401`/`403`), enforce unique `team_demo` badge & pilot exclusion, verify zero PII on public endpoints, and real-shop batch capture succeeds on Render after onboarding approval.

### §4.11 Handoff verification
- [x] Implement hashed one-time handoff code issued after Rail B funding (`Funded -> Claimed`, storing only SHA-256 `code_hash` in `handoffs`), `/buyer` buyer portal showing active pickup codes + `Team demo buyer` badge, `/shop` handoff code verification -> `Confirmed -> Released` (one atomic transfer), deadline timeout auto-refund (`Expired -> Refunded`), and dashboard `Live Claims` + `Pending Buyers` + `Internal Demo Orders` tracking (`§4.11`, Option B). *(Photo-backed buyer dispute resolution UI remains in escrow backend `openDispute`/`resolveDispute`.)*
  - **Acceptance test:** Integration tests verify only code hash is stored, valid code advances handoff, missed deadline triggers Hedera refund or UPI dispute + flag, and disputed orders cannot release funds.

### §4.12 Market agent treasury controller
- [x] Implement deterministic treasury control loop reading balances, trailing 7-day revenue, inference/network costs, and runway, executing ordered actions (low runway step within band/interval -> low balance floor pause -> surplus sweep to treasury `0.0.11748076` keeping working balance), optional 1-sentence LLM explanation, in-process scheduled `OutboxRelay` + loop, and public read-only `GET /agent/ledger` (`§4.12`).
  - **Acceptance test:** Unit + property tests verify action ordering, fee band + `MAX_FEE_BPS` clamping, minimum interval and maximum step enforcement, and HCS outbox event emission with reason.

### §4.13 Shop-to-shop trades (optional, build last)
- [ ] Implement opt-in shop-to-shop batch trade proposals, dual-shop policy checks (floors/ceilings), Hedera escrow settlement, and HCS logging (`§4.13`).
  - **Acceptance test:** Integration test verifies trade is rejected unless both shops opted in and both floor/ceiling bounds pass, and settles via Rail B escrow with HCS record.

### §4.14 Configuration defaults
- [ ] Implement §4.14 configuration defaults (`INR_PER_USD`, integer paise & USDC 6-decimal units, `FEE_DEFAULT_BPS=200`, `MIN_FEE_BPS=100`, `MAX_FEE_BPS=500`, `FEE_STEP_BPS=50`, `FEE_MIN_INTERVAL_MINUTES=30`, `use_by` 24h/12h and `best_before` 6h/2h windows, `UPI_PAYMENT_WINDOW_MINUTES=15`, `FORECAST_PRICE_USDC_UNITS=50000`, `ENS_UPDATE_EVERY_N_SALES=5`, `ENS_UPDATE_INTERVAL_MINUTES=60`) (`§4.14`).
  - **Acceptance test:** Config loader validates unit-explicit env vars with zero floats for money, and policy/pricing/escrow/ENS tests verify the configured defaults and overrides.

## §5 Core data model
- [x] Create Postgres migrations for all 16 tables: `shops`, `products`, `batches`, `listings`, `buyers`, `orders`, `payments`, `escrow_accounts`, `handoffs`, `disputes`, `shop_trades`, `agent_decisions`, `ledger_outbox`, `ledger_payloads`, `reconciliation_runs`, `idempotency_keys` (`§5`).
  - **Acceptance test:** Migration up/down succeeds cleanly against CI Postgres service and schema constraints (FKs, unique idempotency keys, non-null audit columns) are verified by integration tests.

## §6 Key flows
- [ ] Verify end-to-end flows: List, Claim (UPI), Claim (Hedera), Settle, Forecast, Reconcile, and optional Shop-to-shop (`§6`).
  - **Acceptance test:** End-to-end API/integration test suite covers each flow from request through outbox/HCS emission and state completion.

## §7 Security
- [ ] Enforce env-only keys, signer caps/allow-list, threshold keys, prompt-injection delimiting, idempotency/replay protection, separate DB read/write credentials, rate limits/spend caps on outside agent API keys, and active pre-commit secret scanning (`§7`).
  - **Acceptance test:** Security tests verify prompt-injected product/shop text cannot alter policy decisions, replay requests are blocked, outside agent rate/spend limits trigger `429`/`403`, and `.githooks/pre-commit` blocks `.env` or key-shaped diffs.

## §8 Compliance and food safety
- [ ] Enforce per-category `use_by` vs `best_before` margins, cold-chain shop flag exclusion, PII exclusion from public ledgers/ENS/HCS, deletion-on-request for personal data, and prototype disclaimer in UI/README (`§8`).
  - **Acceptance test:** Policy tests reject cold-chain items for unflagged shops and enforce stricter `use_by` margin; ledger serializer tests verify zero PII fields in HCS/ENS payloads; UI/README contain prototype disclaimer.

## §9 Reliability, observability and reconciliation
- [ ] Implement correlation IDs in structured logs, operational metrics, alerts (outbox lag, low balance, `ESCROW_PAUSED`, abnormal discount depth), daily non-mutating reconciliation job (`reconciliation_runs`), and public dashboard at `/` (reading solely from live `/agent/ledger`, `/agents`, and `/quote`, with shop PWA served at `/shop` and `ADMIN_TOKEN`-gated `POST /admin/agent/run-cycle`) (`§9`). *(Public dashboard + `/shop` + admin cycle trigger done in Step 13.)*
  - **Acceptance test:** Reconciliation test injects a synthetic mismatch between DB and Mirror Node/HCS fixture and verifies it flags the discrepancy without modifying balances/states; public dashboard queries only Mirror Node / HCS endpoints.

## §10 Stack
- [ ] Maintain TypeScript (Node 20+), pnpm workspaces, Postgres + Postgres-backed job queue, Hedera JS SDK, Mirror Node REST, `viem` (Sepolia), Vitest + `fast-check`, PWA frontend, and GitHub Actions CI with Postgres service (`§10`).
  - **Acceptance test:** GitHub Actions workflow runs `pnpm lint`, `pnpm typecheck`, and `pnpm test` cleanly with a live Postgres service container.

## §11 Build plan for the remaining window
- [ ] Execute phases in the §11 priority order, ensuring each completed phase leaves a working product (`§11`).
  - **Acceptance test:** Each phase gate passes before starting the next phase and `docs/TRACEABILITY.md` updates accordingly.

## §12 Verify before building
- [ ] Research and record all §12 items (prize rules, Hedera threshold/atomic transfer/auto-association/deletion, testnet USDC token ID, x402 facilitator status + external x402 input service for market agent, HCS limits/Mirror Node endpoints + network exchange rate + optional HCS-14, ENSv2 Sepolia contracts & ENSIP-25/26/28/31 & Hedera coin type, UPI link parameters) in `docs/VERIFIED.md` (`§12`).
  - **Acceptance test:** Every §12 row has a verified entry with official documentation URL and date checked in `docs/VERIFIED.md` before dependent code is written.

## §13 Changes from the original production plan
- [ ] Keep implementation strictly aligned with the 7 hackathon-scope simplifications (testnet only, env keys + signer + threshold keys, native Hedera escrow, UPI direct without custody, ENSv2 on Sepolia, light onboarding, no POS CSV import) (`§13`).
  - **Acceptance test:** Codebase audit confirms zero Solidity escrow contracts, zero INR custody/aggregator code, and zero POS CSV importers.

## §14 Limitations and roadmap
- [ ] Document all §14 limitations verbatim with exact pilot numbers and post-hackathon roadmap in `README.md` (`§14`).
  - **Acceptance test:** `README.md` Limitations section includes every item from §14 with real observed counts and zero extrapolated claims.

## §15 Build prompts
- [ ] Follow `.agent/workflows/p01`–`p15` sequentially and require explicit `"GATE PASSED"` before pushing/tagging (`§15`).
  - **Acceptance test:** Git commit and tag history shows sequential `gate-N` tags corresponding to completed workflow phases.

## §16 Submission requirements
- [ ] Prepare public GitHub history, deployed live demo URL (API, PWA, and public dashboard), demo video checklist, Hedera & ENS README integration sections with file paths and live links, `AI_ATTRIBUTION.md`, and final audit (`§16`).
  - **Acceptance test:** Pre-submission audit (`p14-audit` & `p15-readme-submission`) verifies every README link, test reference, limitation, and `AI_ATTRIBUTION.md` row matches actual repo state.

## §17 Git workflow
- [ ] Enforce single branch `main`, small `phase-N: <what> (§x.y)` commits, `gate-N` tags on `"GATE PASSED"`, no `--no-verify`/force-push/rebase/amend, and active `.githooks/pre-commit` (`§17`).
  - **Acceptance test:** `git log` follows `phase-N: ... (§x.y)` convention, `core.hooksPath` points to `.githooks`, and CI/pre-commit checks pass without bypasses.
