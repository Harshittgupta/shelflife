# ShelfLife

AI agents that clear near-expiry stock from neighbourhood kirana shops before it goes to waste, connecting local retailers with nearby hostels, NGOs, and households using deterministic guardrails, Hedera testnet escrow, and Sepolia ENSv2 agent discovery.

Built from scratch at **ETHGlobal Agentic Markets** (Classic track) · Hedera testnet (`hedera:testnet`) · ENS on Sepolia (`chainId: 11155111`)

- **Demo video:** https://youtu.be/KMVoMqdqDg4
- **Live dashboard:** https://shelflife-w5uc.onrender.com
- **Shop PWA:** https://shelflife-w5uc.onrender.com/shop
- **Buyer portal:** https://shelflife-w5uc.onrender.com/buyer
- **Public agent ledger (JSON):** https://shelflife-w5uc.onrender.com/agent/ledger
- **ENS directory & verifier (JSON):** https://shelflife-w5uc.onrender.com/agents
- **Paid forecast endpoint (x402):** https://shelflife-w5uc.onrender.com/quote

---

## The problem

Neighbourhood kirana shops routinely throw away near-expiry packaged staples, bakery items, dairy, and snacks because nearby hostels, NGOs, and households never hear about marked-down lots in time. Shops cannot safely run manual haggling at closing time or risk food-safety violations (`use_by` vs `best_before`, cold-chain requirements), while institutional buyers will not pre-pay for unverified lots without refund protection.

## How it works

```text
scan (/shop PWA: barcode/photo + expiry/MRP)
  -> deterministic pricing agent (falling markdown curve, % floor, cold-chain block, use_by cutoff)
  -> buyer agent claim (descending price <= buyer max, daily budget cap, >= Rs 1,000 lot min on Rail B)
  -> Hedera 2-of-3 threshold escrow (HBAR / testnet USDC funded & verified via Mirror Node)
  -> 6-digit pickup code (HMAC hash stored; shop enters code in /shop)
  -> atomic release (shop gets amount - fee, market agent gets fee in one TransferTransaction; timeout -> refund)
```

---

## Live links

### Application & API (Render, Hedera testnet + Sepolia ENS)

- Dashboard & **"Find this agent by name"**: https://shelflife-w5uc.onrender.com
- Public Ledger & Reconciliation JSON: https://shelflife-w5uc.onrender.com/agent/ledger
- Resolved Sepolia ENSv2 Agents JSON: https://shelflife-w5uc.onrender.com/agents
- Paid Forecast / Policy Endpoint (`GET /quote`): https://shelflife-w5uc.onrender.com/quote
- Shop PWA (`/shop`): https://shelflife-w5uc.onrender.com/shop
- Buyer Portal (`/buyer`): https://shelflife-w5uc.onrender.com/buyer

### ENSv2 on Sepolia (`shelflife-agents.eth`)

- Parent namespace (`shelflife-agents.eth`): https://sepolia.app.ens.domains/shelflife-agents.eth
- Market Agent (`market.shelflife-agents.eth` — active `x402` endpoint + ENSIP-31): https://sepolia.app.ens.domains/market.shelflife-agents.eth
- Forecast Agent (`forecast.shelflife-agents.eth` — delegates `x402` sales to `market.shelflife-agents.eth`): https://sepolia.app.ens.domains/forecast.shelflife-agents.eth

### Hedera Testnet (HashScan)

- **Market Agent Account (`0.0.11747969`):** https://hashscan.io/testnet/account/0.0.11747969
- **Treasury Account (`0.0.11748076`, 2-of-3 threshold):** https://hashscan.io/testnet/account/0.0.11748076
- **HCS `sales` (`0.0.11748081`):** https://hashscan.io/testnet/topic/0.0.11748081
- **HCS `orders` (`0.0.11748083`):** https://hashscan.io/testnet/topic/0.0.11748083
- **HCS `fees` (`0.0.11748086`):** https://hashscan.io/testnet/topic/0.0.11748086
- **HCS `costs` (`0.0.11748088`):** https://hashscan.io/testnet/topic/0.0.11748088
- **HCS `forecast-calls` (`0.0.11748089`):** https://hashscan.io/testnet/topic/0.0.11748089
- **HCS `agent-decisions` (`0.0.11748090`):** https://hashscan.io/testnet/topic/0.0.11748090

---

## Hedera integration (prize track: Most Profitable Agent)

| What | Hedera service | Code | Live proof |
|---|---|---|---|
| Sales, orders, fees, costs, forecast calls, agent decisions | 6 HCS topics with shared submit key | [`packages/hedera/`](./packages/hedera/) | [`0.0.11748081`](https://hashscan.io/testnet/topic/0.0.11748081), [`0.0.11748083`](https://hashscan.io/testnet/topic/0.0.11748083), [`0.0.11748086`](https://hashscan.io/testnet/topic/0.0.11748086), [`0.0.11748088`](https://hashscan.io/testnet/topic/0.0.11748088), [`0.0.11748089`](https://hashscan.io/testnet/topic/0.0.11748089), [`0.0.11748090`](https://hashscan.io/testnet/topic/0.0.11748090) |
| Buyer protection on Hedera Rail B | Per-order 2-of-3 `KeyList` threshold escrow (`maxAutomaticTokenAssociations = 0`) | [`packages/escrow/`](./packages/escrow/) | Release [`0.0.11750040`](https://hashscan.io/testnet/account/0.0.11750040) ([tx](https://hashscan.io/testnet/transaction/0.0.11747969-1796496086-232643609)), Refund [`0.0.11750047`](https://hashscan.io/testnet/account/0.0.11750047) ([tx](https://hashscan.io/testnet/transaction/0.0.11747969-1796496121-433517383)) |
| Platform fee split | Atomic multi-party `TransferTransaction` | [`packages/escrow/`](./packages/escrow/) | [`0.0.11747969-1796496086-232643609`](https://hashscan.io/testnet/transaction/0.0.11747969-1796496086-232643609) (`49,000,000` shop + `1,000,000` fee) |
| Paid quotes & forecasts | x402 v2 (`exact` via Blocky402) in HBAR + USDC (`0.0.429274`) | [`apps/api/src/x402/`](./apps/api/src/x402/) | `0.05 USDC` [`0.0.7162784-1796561693-427223443`](https://hashscan.io/testnet/transaction/0.0.7162784-1796561693-427223443); `1.04 HBAR` [`0.0.7162784-1796538786-176476998`](https://hashscan.io/testnet/transaction/0.0.7162784-1796538786-176476998) |
| Surplus treasury & sweeps | 2-of-3 threshold account (`0.0.11748076`) | [`packages/agents/`](./packages/agents/) | Sweep 1 [`0.0.11747969-1796568261-622690703`](https://hashscan.io/testnet/transaction/0.0.11747969-1796568261-622690703), Sweep 2 [`0.0.11747969-1796569855-359697057`](https://hashscan.io/testnet/transaction/0.0.11747969-1796569855-359697057) |

### Hedera highlights

- **Outside counterparty revenue (`OUR_ACCOUNTS` excluded):** During the demo period (`DEMO_PERIOD_START=2026-12-06T05:00:00.000Z`), Market Agent `0.0.11747969` earned `104,000,000` tinybars (`1.04 HBAR`) plus `150,000` USDC base units (`0.15 USDC`) across 4 outside `/quote` calls from independent accounts `0.0.11727234` (another team's shopper agent: `0.05 USDC` x 3) and `0.0.11644776` (`1.04 HBAR`). Internal self-tests from `0.0.11747967` (`482,000,000` tinybars) are strictly separated under `capital` and excluded from outside revenue.
- **Pays for its own external input:** Market Agent `0.0.11747969` spent `1 HBAR` (`100,000,000` tinybars) paying an external x402 double-charge audit service (`0.0.11727234`, tx [`0.0.11727236-1796534320-953428010`](https://hashscan.io/testnet/transaction/0.0.11727236-1796534320-953428010)) and acted on the result to keep `/quote` open (`agent-decisions` [`seq 1`](https://hashscan.io/testnet/transaction/0.0.11747969-1796534453-795212537)), alongside funding HCS publishing and escrow creation/association.
- **Revenue & cost ledger on HCS:** Every sale, order, fee snapshot, cost snapshot, forecast call, and agent decision writes zero-PII records to Postgres `ledger_outbox` in the same DB transaction and relays to the 6 HCS topics (`0.0.11748081`..`0.0.11748090`).
- **Demo-period P&L and `0`-tinybar Mirror Node reconciliation:** `/agent/ledger` reconciles `0.0.11747969` from account creation (`0` -> `+20.00 HBAR` pre-demo seed & top-up, `+4.82 HBAR` internal self-tests, `+0.00437679 HBAR` escrow returns, `+1.04 HBAR` outside revenue, `-17.93144888 HBAR` Mirror Node debits [`9.55526905 HBAR` setup/testing + `8.37617983 HBAR` demo-period operating], `-3.25361195 HBAR` treasury sweeps) to exact live balance `467,931,596` tinybars (`difference = 0`, zero post-demo top-ups).
- **Adaptive pricing & logged controller decisions:** On `agent-decisions` (`0.0.11748090`, `seq 2`–`12`, `14`–`16`, `18`), the Market Agent detected low runway (`balance < threshold`) and stepped `/quote` price from `94,000,000` tinybars up to `200,000,000` tinybars (`2.0 HBAR`) and escrow `feeBps` from `200` to `500` bps inside deterministic bounds, before sweeping `138,339,799` tinybars (`seq 19`, tx [`0.0.11747969-1796568261-622690703`](https://hashscan.io/testnet/transaction/0.0.11747969-1796568261-622690703)) and `186,621,847` tinybars (`seq 21`, tx [`0.0.11747969-1796569855-359697057`](https://hashscan.io/testnet/transaction/0.0.11747969-1796569855-359697057)) to Treasury `0.0.11748076`.

## Found and fixed with another team's agent

Another team's x402 shopper service tested ShelfLife's live `/quote` endpoint and flagged `"retry-safe: no"` because retrying an already-redeemed payment proof returned `402` instead of returning the response the client had already paid for. We shipped idempotent response replay (`x402_payment_proofs`), `Idempotency-Key` support, the x402 `payment-identifier` extension, and per-proof concurrency locking in commit [`f34e204`](https://github.com/Harshittgupta/shelflife/commit/f34e204e585e05371f221e62b09949930af6f69c) and recorded it on HCS. On their re-run, the external shopper agent paid once (`0.05 USDC`), retried with the same idempotency key with zero second charge, and flipped the check to `"retry-safe: yes"`.

- First shopper audit (`1 HBAR`): [`0.0.11727236-1796534320-953428010`](https://hashscan.io/testnet/transaction/0.0.11727236-1796534320-953428010) · HCS `agent-decisions` `seq 1`: [`0.0.11747969-1796534453-795212537`](https://hashscan.io/testnet/transaction/0.0.11747969-1796534453-795212537)
- Fix logged (`seq 13`): [`0.0.11747969-1796560812-095542399`](https://hashscan.io/testnet/transaction/0.0.11747969-1796560812-095542399) · Re-audit outside payment (`0.05 USDC`): [`0.0.7162784-1796561693-427223443`](https://hashscan.io/testnet/transaction/0.0.7162784-1796561693-427223443) · Re-audit confirmed (`seq 17`): [`0.0.11747969-1796566375-992364216`](https://hashscan.io/testnet/transaction/0.0.11747969-1796566375-992364216)
- Full timeline: [docs/VERIFIED.md](./docs/VERIFIED.md#16-external-audit-retry-safety)

---

## ENS integration (prize track: Best Integration of AI Agents with ENSv2)

| What | Code | Live proof |
|---|---|---|
| Agent subnames on Sepolia ENSv2 (`UserRegistry` `0x1468Ae7f299A9a1b4266f20B3246dDaBC12b3Bc1`, `PermissionedResolver` `0x898412a2ee395D8f3C1cdcC1Fe3A184e62f3e670`) | [`packages/ens/`](./packages/ens/) | [`market.shelflife-agents.eth`](https://sepolia.app.ens.domains/market.shelflife-agents.eth), [`forecast.shelflife-agents.eth`](https://sepolia.app.ens.domains/forecast.shelflife-agents.eth) |
| Live agent metrics & HCS links synced from reconciled state | [`packages/ens/src/setup.ts`](./packages/ens/src/setup.ts) | `shelflife.revenue.*`, `shelflife.cost.hbar-tinybars`, `shelflife.latest-decision`, `hcs.topic.*` |
| Client verification before payment + read-only UI verifier | [`packages/ens/src/read.ts`](./packages/ens/src/read.ts), [`apps/api/src/x402/pay-by-ens.ts`](./apps/api/src/x402/pay-by-ens.ts) | `pnpm x402:pay-by-ens <name>` · Dashboard **"Find this agent by name"** (`GET /agents/resolve?name=...`) |

### How ENS is used

ENSv2 on Sepolia is ShelfLife's live discovery, verification, and payment-routing directory—not a cosmetic label:

1. **Discovery (`ENSIP-26` + coin `3030`) & sales delegation:** `market.shelflife-agents.eth` publishes `agent-endpoint[x402]` (`https://shelflife-w5uc.onrender.com/quote`) and SLIP-0044 coin `3030` pointing to `0.0.11747969`. `forecast.shelflife-agents.eth` (`0.0.11747968`) publishes computational capabilities and states in `agent-context` (plus `shelflife.sold-by`) that forecasts are sold through `market.shelflife-agents.eth`, with **no** `agent-endpoint[x402]` or `payment-preference` record so clients cannot mispay an internal compute identity.
2. **Payment preferences (`ENSIP-31` / `ERC-7930`):** `market.shelflife-agents.eth`'s `payment-preference` data record declares accepted Hedera testnet assets in ERC-7930 bytes (`USDC 0.0.429274` and native `HBAR` on `eip155:296`).
3. **Verification before signing (`pnpm x402:pay-by-ens` & `/agents/resolve`):** Before signing any payment, the client resolves the given ENS name live on Sepolia, probes the endpoint, confirms every HTTP `402` `payTo` matches the resolved ENS coin-`3030` Hedera account (`verified: 402 pay-to matches ENS`), and confirms the asset appears in ENSIP-31 `payment-preference`. Any mismatch (or missing endpoint/preferences, such as `forecast.shelflife-agents.eth`) refuses payment before signing.

---

## Economic model

- **Revenue sources:**
  - **x402 Forecast/Policy Quotes (`GET /quote`, `GET /forecast`):** Per-call revenue from outside accounts via Blocky402 (`USDC 0.0.429274` and native HBAR). Price steps dynamically between `QUOTE_PRICE_MIN_TINYBARS` and `QUOTE_PRICE_MAX_TINYBARS` based on runway.
  - **Rail B Escrow Platform Fees:** Configurable bounded percentage (`MIN_FEE_BPS`..`MAX_FEE_BPS`, default `200` bps / `2%`, currently stepped up to `500` bps / `5%`) taken atomically on escrow release.
- **Costs (`setup/testing` vs `operating`):**
  - **Inputs:** External agent services consumed by the Market Agent (e.g. `1 HBAR` external x402 double-charge audit on `0.0.11727236-1796534320-953428010`).
  - **Hedera escrow fixed setup cost:** Creating a 2-of-3 escrow account (`$0.05` `CryptoCreate`) + explicit USDC association (`$0.05` `TokenAssociate`) costs ~`\$0.10 USD` plus transfer fees (`\$0.0001`–`\$0.002`).
  - **HCS network fees:** Continuous publishing across 6 HCS topics.
- **Why `₹1,000` (`RAIL_B_MIN_ORDER_PAISE = 100000`) escrow minimum exists:** Spending ~`\$0.10 USD` (~`₹8.50`) in Hedera account-creation + token-association fees on a `₹50` or `₹200` retail order destroys unit economics, so Rail B enforces a `₹1,000` lot floor for real pilot buyers while routing smaller household baskets to direct shop `upi://pay` links. Internal `team_demo` shop + buyer pairs (excluded from P&L revenue and operating costs) are explicitly exempt so live demos can test smaller lots without distorting P&L.
- **Capital vs revenue & working balance / treasury sweep:**
  - **Capital** (`20.00 HBAR`: `5.00 HBAR` creation seed + `15.00 HBAR` pre-demo top-up from `0.0.11733219`) and **internal self-tests** (`4.82 HBAR` from `0.0.11747967`) are tracked separately from outside counterparty revenue; zero post-demo top-ups occurred.
  - **Setup/testing costs** (`pre-DEMO_PERIOD_START`, incl. initial escrow `0.0.11749999`–`0.0.11750047` verification) are separated from **operating costs** (`>= DEMO_PERIOD_START`).
  - **Working balance & treasury sweep:** The controller retains at least `MARKET_WORKING_BALANCE_TINYBARS` (`10.00 HBAR`) in `0.0.11747969` before sweeping surplus to 2-of-3 Treasury `0.0.11748076`.

---

## Payments in India (Rail A)

Households pay the kirana shop directly via `upi://pay` deep links (`pa`, `pn`, `am`, `cu=INR`, `tr`, `tn`) with manual shopkeeper confirmation (`POST /orders/:id/confirm-upi`). ShelfLife takes zero custody of INR and writes only salted `orderHash` references on-chain / to HCS.

---

## Architecture

- [`packages/pricing/`](./packages/pricing/) — Pure TypeScript integer pricing engine (paise decay curve, floor clamp, expiry lockouts)
- [`packages/policy/`](./packages/policy/) — Deterministic safety & bounds guardrails (`use_by` vs `best_before`, cold-chain blocks, buyer matching, bounded fee/price adjustment)
- [`packages/hedera/`](./packages/hedera/) — `@hiero-ledger/sdk` signer (`HederaSigner` allow-list + per-tx/per-order caps), Mirror Node client, zero-PII guards, HCS relay, buyer funding helper
- [`packages/escrow/`](./packages/escrow/) — 2-of-3 `KeyList` threshold escrow creation, USDC explicit association, Mirror Node deposit verification, atomic multi-party release & timeout refund
- [`packages/agents/`](./packages/agents/) — Market Agent controller loop (`packages/agents/src/market.ts`), Mirror Node reconciliation ledger builder (`packages/agents/src/ledger.ts`), bounded LLM explainer
- [`packages/ens/`](./packages/ens/) — Sepolia ENSv2 setup (`UserRegistry` / `PermissionedResolver`), ENSIP-26 / ENSIP-31 codecs, live `viem` resolver & 402 pay-to verifier
- [`apps/api/`](./apps/api/) — Node.js HTTP server, Postgres migrations (`0001`–`0011`), ACID transactional `ledger_outbox`, x402 `/quote` server & shopper/ENS clients, buyer claims coordinator
- [`apps/web/`](./apps/web/) — Vite PWA (`/`, `/shop`, `/buyer`)

Full specification: [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)

---

## Setup & commands

### Prerequisites

- Node.js `>= 20`, `pnpm` (`pnpm@12.26.0`), PostgreSQL

### Environment variables (names only — see [`.env.example`](./.env.example), never commit `.env`)

- **Database & HTTP:** `DATABASE_URL`, `DATABASE_READ_URL`, `TEST_DATABASE_URL`, `PORT`, `VITE_API_URL`, `ADMIN_TOKEN`
- **Hedera Testnet:** `HEDERA_NETWORK`, `MIRROR_NODE_URL`, `HEDERA_OPERATOR_ACCOUNT_ID`, `HEDERA_OPERATOR_PRIVATE_KEY`, `SHOP_AGENT_ACCOUNT_ID`, `SHOP_AGENT_PRIVATE_KEY`, `BUYER_AGENT_ACCOUNT_ID`, `BUYER_AGENT_PRIVATE_KEY`, `FORECAST_AGENT_ACCOUNT_ID`, `FORECAST_AGENT_PRIVATE_KEY`, `MARKET_AGENT_ACCOUNT_ID`, `MARKET_AGENT_PRIVATE_KEY`, `ARBITER_ACCOUNT_ID`, `ARBITER_PRIVATE_KEY`, `TREASURY_ACCOUNT_ID`, `TREASURY_KEY_1`, `TREASURY_KEY_2`, `TREASURY_KEY_3`, `USDC_TOKEN_ID`, `HCS_TOPIC_SALES`, `HCS_TOPIC_ORDERS`, `HCS_TOPIC_FEES`, `HCS_TOPIC_COSTS`, `HCS_TOPIC_FORECAST_CALLS`, `HCS_TOPIC_AGENT_DECISIONS`, `HCS_SUBMIT_KEY`, `OUR_ACCOUNTS`
- **Economic & Risk Bounds:** `INR_PER_USD`, `FEE_DEFAULT_BPS`, `MIN_FEE_BPS`, `MAX_FEE_BPS`, `FEE_STEP_BPS`, `FEE_MIN_INTERVAL_MINUTES`, `PER_ORDER_MAX_PAISE`, `RAIL_B_MIN_ORDER_PAISE`, `PER_TX_MAX_TINYBARS`, `MARKET_PER_TX_MAX_TINYBARS`, `PER_TX_MAX_USDC_UNITS`, `LOW_BALANCE_THRESHOLD_TINYBARS`, `UPI_PAYMENT_WINDOW_MINUTES`, `FORECAST_PRICE_USDC_UNITS`, `QUOTE_PRICE_TINYBARS`, `QUOTE_PRICE_MIN_TINYBARS`, `QUOTE_PRICE_MAX_TINYBARS`, `QUOTE_PRICE_STEP_TINYBARS`, `MARKET_BALANCE_FLOOR_TINYBARS`, `MARKET_LOW_RUNWAY_TINYBARS`, `MARKET_MIN_RUNWAY_DAYS`, `MARKET_WORKING_BALANCE_TINYBARS`, `MARKET_SWEEP_MIN_TINYBARS`, `MARKET_LOOP_INTERVAL_SECONDS`, `LEDGER_SNAPSHOT_MIN_MINUTES`, `MARKET_X402_INPUT_URL`, `MARKET_X402_MAX_USDC_UNITS`, `ESCROW_PAUSED`, `DEMO_PERIOD_START`
- **ENS (Sepolia):** `SEPOLIA_RPC_URL`, `ENS_PARENT_NAME`, `ENS_OWNER_PRIVATE_KEY`, `ENS_UPDATE_EVERY_N_SALES`, `ENS_UPDATE_INTERVAL_MINUTES`
- **LLM Explainer (optional):** `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_CHEAP_MODEL`

### Commands

```bash
pnpm install
pnpm db:migrate
pnpm build
pnpm start

# Hedera & ENS setup / verification CLIs
pnpm hedera:setup-accounts
pnpm hedera:setup-treasury
pnpm hedera:setup-topics
pnpm hedera:fund-buyer <hbar>
pnpm hedera:escrow-verify --asset=HBAR
pnpm ens:setup-agents
pnpm x402:self-test https://shelflife-w5uc.onrender.com
pnpm x402:pay-by-ens market.shelflife-agents.eth
```

---

## Tests

```bash
pnpm lint
pnpm typecheck
pnpm build
pnpm test
```

Coverage across workspaces (`packages/pricing`, `packages/policy`, `packages/hedera`, `packages/escrow`, `packages/agents`, `packages/ens`, `apps/api`, `apps/web`) includes Vitest unit + fast-check property tests and PostgreSQL schema/integration suites (`TEST_DATABASE_URL`).

---

## Limitations (honest status)

- **Testnet only:** Runs exclusively on Hedera testnet (`hedera:testnet`) and Ethereum Sepolia (`chainId: 11155111`); no mainnet funds move.
- **Demo actors & test-entry cleanup:** Internal `team_demo` shop/buyer accounts (`OUR_ACCOUNTS`) carry explicit `"Team demo shop"` / `"Team demo buyer"` badges and are excluded from outside P&L. Four early test shops and three early test buyers created during testing were marked `status = 'test_entry'` via migration `0011_test_entry_status` so they remain preserved for audit while excluded from active pilot counts, listings, and claims.
- **Live Rail B end-to-end UI order status:** Direct Hedera testnet 2-of-3 escrow lifecycle (create, USDC association, buyer funding, Mirror Node verification, atomic multi-party release on [`0.0.11750040`](https://hashscan.io/testnet/account/0.0.11750040), and deadline timeout refund on [`0.0.11750047`](https://hashscan.io/testnet/account/0.0.11750047)) ran end-to-end in Step 7 (`gate-7`, commit `fc55280`), and buyer `0.0.11747967` was funded with `300 HBAR` (`0.0.11733219-1796569031-532080016`). However, a complete end-to-end claim -> pickup code -> release cycle through the live Render `/shop` + `/buyer` UI has **not yet been completed** (`internalDemoOrders.orderCount = 0`).
- **Live USDC escrow path:** The testnet USDC (`0.0.429274`) escrow settlement leg is implemented and tested locally, but live testnet USDC execution still depends on funding buyer `0.0.11747967` from the Circle testnet faucet.
- **UPI rail:** Real-shop `upi://pay` confirmation is manual (`POST /orders/:id/confirm-upi`), with no bank webhook rail; primary NPCI PDF parity has not yet been tested live on an Indian UPI app with an external kirana shop.
- **Key custody on hosted Rail B escrow:** For hosted buyers without self-custodied keys, the platform currently signs for `buyer` + `arbiter` (2 of 3) on Hedera escrow transactions.

---

## AI usage

See [AI_ATTRIBUTION.md](./AI_ATTRIBUTION.md).

---

## Team

Built by the ShelfLife team for ETHGlobal Agentic Markets (`Harshittgupta/shelflife`).
