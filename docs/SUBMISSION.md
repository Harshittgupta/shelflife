# ETHGlobal Agentic Markets Submission (`ShelfLife`)

## Project name

ShelfLife

## One-line description (< 100 chars)

Autonomous Hedera and ENSv2 agents clearing near-expiry kirana stock with deterministic guardrails.

## Live deployment & links

- **Live dashboard & API (`Render`):** https://shelflife-w5uc.onrender.com
- **Shop PWA:** https://shelflife-w5uc.onrender.com/shop
- **Buyer portal:** https://shelflife-w5uc.onrender.com/buyer
- **GitHub repo:** https://github.com/Harshittgupta/shelflife
- **Demo video:** TODO (<= 5 minutes from live HashScan & ENS data)

## Project description

ShelfLife helps neighbourhood Indian kirana shops turn expiring food and staple inventory into revenue before it becomes waste. Shopkeepers scan or upload stock in a mobile PWA (`/shop`), while deterministic pricing and policy engines compute decaying markdown schedules bounded by floor prices and strict expiry cutoffs (`use_by` vs `best_before`).

On Hedera testnet, ShelfLife's autonomous market agent (`0.0.11747969`, `market.shelflife-agents.eth`) earns outside counterparty revenue via x402 (`GET /quote` in HBAR and testnet USDC `0.0.429274` through Blocky402) and Rail B 2-of-3 threshold-key escrow orders (`POST /orders/:id/handoff`), pays for its own HCS publishing, escrow setup, and an external x402 double-charge audit (`0.0.11727236-1796534320-953428010`), reconciles every tinybar against Hedera Mirror Node history (`difference = 0`), and adjusts prices/fees inside deterministic bounds.

When another team's external x402 shopper agent tested our live `/quote` endpoint and reported `"retry-safe: no"` (because retrying an already-redeemed payment proof rejected the retry instead of replaying the paid response), we shipped idempotent response replay (`x402_payment_proofs`), `Idempotency-Key` support, and the x402 `payment-identifier` extension in commit `f34e204`, logged the fix and re-audit on HCS (`agent-decisions` `0.0.11748090`, `seq 13` and `seq 17`), and passed their re-run with a single `0.05 USDC` charge (`0.0.7162784-1796561693-427223443`), zero second charge on retry, and `"retry-safe: yes"`.

## How it's made

- **Deterministic core (`packages/policy`, `packages/pricing`):** Pure TypeScript integer math (paise / 6-decimal USDC / tinybars) enforces monotonic markdowns, floor bounds, cold-chain shop restrictions, per-buyer daily budgets, and food-safety expiry windows; LLMs are restricted to parameter proposals inside deterministic bounds.
- **Transactional Postgres + outbox (`apps/api`):** Every state transition writes a zero-PII ledger event to `ledger_outbox` in the same ACID database transaction; an in-process relay flushes events to 6 Hedera Consensus Service topics (`0.0.11748081`, `0.0.11748083`, `0.0.11748086`, `0.0.11748088`, `0.0.11748089`, `0.0.11748090`).
- **Two-rail settlement (`packages/escrow`, `packages/hedera`):** Households use direct shop `upi://pay` links (zero INR custody); institutional buyers (`hostel`, `ngo`, `household`) claim `>= ₹1,000` lots on Hedera Rail B through per-order 2-of-3 threshold-key escrow accounts signed via an allow-listed, capped `HederaSigner` and reconciled against Hedera Mirror Node balances before issuing hashed 6-digit handoff codes.
- **Public live stack:** Single-service Node.js API + Vite PWA deployed on Render (`/` public dashboard, `/shop`, `/buyer`, `GET /agent/ledger`, `GET /agents`, `GET /claims`).

## Partner prize tracks

### Hedera — Most Profitable Agent

- **How we used it:** ShelfLife runs its autonomous market agent (`0.0.11747969`, backed by 2-of-3 threshold treasury `0.0.11748076`) directly on Hedera testnet using `@hiero-ledger/sdk`, Hedera Mirror Node REST, 6 HCS topics with a shared submit key (`sales` `0.0.11748081`, `orders` `0.0.11748083`, `fees` `0.0.11748086`, `costs` `0.0.11748088`, `forecast-calls` `0.0.11748089`, `agent-decisions` `0.0.11748090`), 2-of-3 threshold-key Rail B escrow accounts with atomic multi-party release transfers (`shop` gets principal minus fee, `market` gets platform fee), and live x402 per-call settlement over Blocky402 (`USDC 0.0.429274` and native HBAR). Every state change, cost classification (`setup/testing` vs `operating`), external revenue transfer (excluding `OUR_ACCOUNTS`), and controller decision is hashed with zero PII onto HCS and reconciled to exact `0`-tinybar difference against the Mirror Node. In cross-team agent testing, our market agent paid `1 HBAR` for an external double-charge audit (`0.0.11727236-1796534320-953428010`, HCS `seq 1`); when another team's x402 shopper agent subsequently tested `/quote` and flagged `"retry-safe: no"`, we implemented idempotent proof replay, `Idempotency-Key`, and the x402 `payment-identifier` extension (`f34e204`, HCS `agent-decisions` `seq 13`: `0.0.11747969-1796560812-095542399`), then passed their live re-audit with a single `0.05 USDC` settlement (`0.0.7162784-1796561693-427223443`), zero second charge on idempotent retry (`"retry-safe: yes"`), and HCS confirmation on `agent-decisions` `seq 17` (`0.0.11747969-1796566375-992364216`).
- **Honest feedback on Hedera docs and tools:** `@hiero-ledger/sdk` plus the Mirror Node REST API made 2-of-3 `KeyList` threshold escrow, atomic multi-party transfers, and full balance reconciliation straightforward once we knew `AccountBalanceQuery` was deprecated in consensus node `v0.77` in favor of `/api/v1/balances` and that unbounded Mirror Node transaction/topic queries require pagination/limits. Blocky402 worked cleanly for both native HBAR and HTS USDC (`0.0.429274`) on `hedera:testnet`; clearer unified JS/TS examples tying `@hiero-ledger/sdk` `Client` signing directly with `@x402/hedera` and `payment-identifier` retry semantics would save integration time.

### ENS — Best Integration of AI Agents with ENSv2

- **How we used it:** Each autonomous ShelfLife agent is a live Sepolia ENSv2 subname under `shelflife-agents.eth` (`market.shelflife-agents.eth` and `forecast.shelflife-agents.eth`, deployed with `@ensdomains/ensjs/wallet/v2` via `UserRegistry` `0x1468Ae7f299A9a1b4266f20B3246dDaBC12b3Bc1` and `PermissionedResolver` `0x898412a2ee395D8f3C1cdcC1Fe3A184e62f3e670`). Both names resolve SLIP-0044 Hedera coin `3030` addresses directly to `0.0.11747969` and `0.0.11747968`, advertise x402 endpoints and agent capabilities via ENSIP-26 (`agent-context`, `agent-endpoint[x402]`, `agent-capabilities`), declare ERC-7930 `payment-preference` assets (Hedera testnet USDC `0.0.429274` + HBAR on `eip155:296`) via ENSIP-31, link all HCS topics (`hcs.topic.*`), and are continuously updated from live reconciled Hedera state (`shelflife.revenue.*`, `shelflife.cost.hbar-tinybars`, `shelflife.latest-decision`, `shelflife.last-updated`) without hard-coded values.
- **Honest feedback on ENS docs and tools:** ENSIP-26 and ENSIP-31 compose cleanly with `@ensdomains/ensjs/wallet/v2` and `viem`, and resolving subnames on Sepolia works well end-to-end. However, because Sepolia ENSv2 contracts were redeployed during the event window, verifying the live deployment addresses directly against `docs.ens.domains/learn/deployments` and handling DNS-encoded name arguments in `PermissionedResolver.multicall` required careful checking across docs and package internals.
