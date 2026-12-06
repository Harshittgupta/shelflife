# ShelfLife: Architecture (ETHGlobal Agentic Markets build)

An agent market that clears near-expiry stock from neighbourhood kirana shops.
Shop agents price and list real batches, buyer agents claim them, and every sale,
fee, cost and agent decision lands on a public Hedera ledger. Shops carry ENS
identities whose records show their real track record.

This document is the single source of truth. If any two sections seem to
contradict each other, stop and ask. Do not pick one silently.

---

## 0. Hackathon scope

- Event: ETHGlobal Agentic Markets, Classic (Start Fresh) track.
- Build window ends: 6Th Dec 2026 10:30 PM IST
- Partner prizes: Hedera (Most Profitable Agent) and ENS. Confirm the exact track
  rules on the prizes page before Phase 1 and record them in docs/VERIFIED.md.
- Network: Hedera testnet. ENS on Sepolia. Labelled as testnet everywhere.
- Real: shops, batches, buyers, outside counterparties, UPI payments, ledger records.
- Not built in this window (see section 14): payment aggregator with held funds,
  KMS/HSM, POS CSV import, Solidity contracts.
- Build order and must-have versus optional phases: section 11.

---

## 1. Design principles

1. The ledger of record is real. Every sale, fee, cost, forecast purchase and agent
   decision is posted to HCS on Hedera testnet. No seeded rows.
2. The model advises, deterministic code decides, and the signer module plus
   threshold keys hold the money. An LLM never signs and never sees a private key.
3. Inventory comes from a real source: the shop owner scans the actual packet, or
   enters it manually with a photo as evidence. Nothing is generated.
4. Two money rails, each used where it works. UPI directly to the shop for
   households. Hedera escrow for agent-to-agent, NGO and outside-team buyers.
5. Every irreversible action is idempotent, logged, and stoppable by a human
   before it settles.
6. Food safety rules are hard constraints, not preferences. A lot can never be
   listed or sold past its date.
7. Honest labelling. Testnet, pilot size and anything not built are stated plainly.

## 2. What "real" means here

| Layer | Not allowed | Build this |
|---|---|---|
| Shops | Invented shops | Shops approved by a named team member, with food licence number and UPI ID captured |
| Inventory | Simulated stock or dates | Batches captured by scanning the actual packet, owner confirms every date |
| Buyers | Your own scripted wallets counted as customers | Real households, hostels, NGOs and other teams' agents |
| Wallets | Throwaway keys committed anywhere | Dedicated low-balance testnet accounts, keys in environment variables, treasury and escrow accounts on 2-of-3 threshold keys |
| Money | Play tokens presented as real | Real INR by UPI straight to the shop; testnet HBAR or USDC on Hedera, labelled as testnet |
| Identity | Hardcoded ENS names | ENSv2 subnames on Sepolia whose text records come from live data |
| Revenue | Self-paid calls | Fees and forecast calls from accounts we do not control |

Honest constraint: inside the window this is pilot scale only. A handful of shops,
a few dozen buyers, small amounts. State the exact numbers in the README and do
not extrapolate.

## 3. System overview

```
SHOP SIDE                                     BUYER SIDE
---------                                     ----------
PWA scanner / manual entry                    Buyer PWA / agent API
        |                                              |
        v                                              v
+------------------ API GATEWAY (auth, rate limits, spend caps) ------------------+
|  Inventory   Listing   Pricing   Order/Claim   Handoff   Onboarding   Forecast  |
|      \_________|_________|__________|___________|___________|__________/       |
|                     Postgres (source of truth) + event outbox                    |
|                                     |                                            |
|   Agent runtime (LLM + tools)   Policy engine (hard limits)   Treasury controller|
+--------------------------------------+-------------------------------------------+
                                       |
                                 Signer module
                 (allow-list, per-tx cap, MAX_FEE_BPS, pause flag)
          |                            |                              |
          v                            v                              v
+------------------+   +-------------------------------+   +------------------------+
| UPI rail         |   | Hedera testnet                |   | ENS (Sepolia)          |
| upi:// link to   |   | HCS topics, escrow accounts   |   | ENSv2 shop subnames,   |
| shop's own UPI ID|   | on threshold keys, x402,      |   | text records from DB + |
| no custody       |   | Mirror Node reads             |   | Mirror Node            |
+------------------+   +-------------------------------+   +------------------------+
```

## 4. Components

### 4.1 Inventory capture

Two intake paths:

1. Packet scan in the PWA (primary). The owner photographs the barcode and the
   printed date. The barcode identifies the product against our own product table;
   if it is unknown, the owner types the product name and it is saved. OCR proposes
   the date in an editable field, and the owner must press Confirm before anything
   is saved.
2. Manual entry (fallback), with a photo of the packet stored as evidence.

Store at batch level: product_id, batch_id, expiry_date, date_type
(use_by | best_before), quantity, shop_id, photo_ref (and resized ~200 KB photo
bytes stored in Postgres; no local disk storage), captured_by, captured_at.
The photo is the audit trail for "this date was real when listed."

### 4.2 Core backend

- Postgres is the source of truth for inventory, listings, orders, escrow, handoffs.
- Transactional outbox: every state change writes an event row in the same
  transaction. A relay publishes outbox rows to HCS and to the agent runtime, so
  the ledger and the database cannot disagree.
- Idempotency keys on every claim, payment, release and refund endpoint.
- One modular service. No microservices and no separate worker process: the
  outbox relay, treasury controller, ENS updater, and reconciliation run as
  scheduled loops inside the API process and must be safe to restart at any
  moment.
- Expose `GET /health` (no auth, no secrets) for uptime pinging.

### 4.3 Agent runtime

Agents are LLM tool-calling loops with a narrow tool set. Each agent has an
identity, a role, a policy profile and an account reference (never a key).

- Tool calls go through the policy engine (4.4), never straight to services.
- Every decision is logged with inputs, tool call, outcome and prompt version.
- Prompts are versioned in the repo.
- The LLM provider is configurable (LLM_PROVIDER, LLM_API_KEY).

| Agent | May call | May never call |
|---|---|---|
| Shop agent | propose_price_params, list_batch, request_forecast, propose_shop_trade (4.13), accept_shop_trade (4.13) | Anything that moves funds directly |
| Buyer agent | evaluate_listing, claim_listing (within budget) | Raise its own spend limit |
| Forecast agent | generate_forecast, quote_price | Read other shops' private data |
| Market agent | adjust_fee_within_band, switch_model_tier, publish_report | Withdraw to external addresses, change limits |

### 4.4 Policy engine and guardrails (three independent layers)

If layer 1 is defeated by a prompt injection or a model error, layers 2 and 3
still stop the loss.

| Layer | Enforced by | Examples |
|---|---|---|
| 1. Policy engine | Backend code, before any side effect | Price never below the shop's floor; no listing past expiry or inside the minimum handoff window; per-buyer daily spend cap; quantity never above available stock; excluded categories |
| 2. Signer module and threshold keys | Signer allow-list and caps; 2-of-3 keys on escrow and treasury accounts | Funds move only to allow-listed destinations; fee never above MAX_FEE_BPS; per-order maximum; no single key can move escrow or treasury funds |
| 3. Human approval | Out-of-band confirmation | Buyer approves purchases above a threshold; shop confirms floor changes; a named team member approves new shops and fee-band changes |

### 4.5 Pricing engine

Pricing is deterministic. The LLM only proposes parameters.

- Curve: price(t) = max(floor, list_price * discount(t)), where discount(t) is
  monotonic in time to expiry, with parameters start_discount, steepness, floor.
- The shop agent proposes start_discount and steepness within bounds the owner set
  at onboarding. Proposals outside the bounds are clamped or rejected.
- The engine recomputes on a schedule and on sale events.
- Sell-through feedback adjusts steepness from real sales only. With too little
  history, fall back to the shop's default and return a reason string.

### 4.6 Money: two rails

#### Rail A: UPI direct to the shop (households)

No aggregator and no custody. ShelfLife never holds INR.

1. Buyer claims a listing. Stock is reserved for a short payment window.
2. ShelfLife builds a UPI payment link to the shop's own UPI ID
   (`upi://pay?pa=<shop vpa>&pn=<shop name>&am=<amount>&cu=INR&tr=<order ref>&tn=<note>`)
   and shows it as a link and QR.
3. Buyer pays the shop directly. The shop confirms receipt in the app. The buyer
   may enter the UPI transaction reference; only its hash is stored on-chain.
4. A handoff code is issued only after the shop confirms payment.
5. If the shop does not confirm inside the window, the reservation is released.
6. No platform fee on this rail. Refunds are the shop's obligation; a missed
   handoff after payment opens a dispute and flags the shop (4.11).

#### Rail B: Hedera escrow (agents, NGOs, outside teams)

Native Hedera, no Solidity.

- Each order gets its own escrow account whose key is a 2-of-3 threshold key:
  shop, buyer and platform arbiter. Any two can move the funds; no single party can.
  ShelfLife-hosted buyers share the single `BUYER_AGENT_ACCOUNT_ID` account as their
  escrow key (with per-buyer budgets tracked in Postgres); outside agents use their
  own Hedera key.
- Escrow account creation and the initial automatic token association reserve are
  paid by `MARKET_AGENT_ACCOUNT_ID` and logged to the `costs` HCS topic. Leftover
  HBAR returned on account deletion goes back to `MARKET_AGENT_ACCOUNT_ID`.
- The escrow account is created with enough automatic token associations to
  receive USDC. Allowed assets: testnet USDC (6-decimal base units, primary;
  converted from INR paise via operator-set `INR_PER_USD` and recorded on each
  order) and optional HBAR (converted via the Mirror Node network exchange rate,
  to be verified in Phase 2). Token ID from `docs/VERIFIED.md` only. No floats for
  money anywhere.
- State machine (kept in Postgres, every transition writes an outbox event):
  `Created -> Funded -> Claimed -> Confirmed -> Released`, with branches
  `Expired -> Refunded` and `Disputed -> Resolved`.
- Operations:
  - fund: buyer transfers the order amount into the escrow account; confirmed on
    the Mirror Node before the order moves to Funded.
  - issue handoff code: moves `Funded -> Claimed` when the handoff code is issued.
  - confirm handoff: moves `Claimed -> Confirmed` when the shop scans a valid
    handoff code (4.11). Buyer confirmation is optional and recorded, not required
    for release.
  - release: one atomic transfer from escrow paying the shop (`amount - fee`)
    and `MARKET_AGENT_ACCOUNT_ID` (`fee`), signed by shop + buyer, or shop +
    arbiter once the order is `Confirmed`.
  - refund after deadline: buyer + arbiter. The arbiter signs only when the policy
    engine confirms the deadline passed with no confirmed handoff.
  - dispute: a buyer who rejects the item refuses the handoff and opens a dispute
    before the code is scanned; the arbiter signs nothing for that order until it
    is resolved.
  - after settlement the escrow account may be deleted to return leftover HBAR to
    `MARKET_AGENT_ACCOUNT_ID`.
- Hard limits, enforced in the signer module: `MAX_FEE_BPS`, asset whitelist,
  `PER_ORDER_MAX_PAISE`, `PER_TX_MAX_TINYBARS`, `PER_TX_MAX_USDC_UNITS`, and an
  `ESCROW_PAUSED` flag that makes the arbiter refuse all signatures. The pause is
  enforced off-chain by the signer, not by the network; say so in the README.
- Honest note: for buyers whose agent ShelfLife runs, the platform holds two of
  the three keys. The protection is fully trustless only for outside agents that
  hold their own keys.

Every sale on either rail is posted to HCS, so the public ledger covers both.

### 4.7 Hedera layer

- Network: testnet. Mirror Node REST is the read path for dashboards, ENS updates
  and reconciliation.
- Accounts: shop agent(s), buyer agent(s), forecast agent, market agent, treasury,
  arbiter. ECDSA keys so EVM tooling works. The market agent (`MARKET_AGENT_ACCOUNT_ID`)
  is the primary earning/spending agent for the Hedera Most Profitable Agent track:
  it receives escrow fees and all x402 forecast payments, pays for on-chain inputs
  (escrow account creation, plus an external x402 data/inference input if verified in
  Phase 2), publishes its revenue/cost ledger to HCS, and sweeps profit above a
  working balance to `TREASURY_ACCOUNT_ID`. Optional HCS-14 identity verified in Phase 2.
- Treasury account on a 2-of-3 threshold key.
- Keys live in environment variables only, never in code, logs or commits.
  Signing happens only inside the signer module, which enforces an allow-list of
  transaction types and destinations, `PER_TX_MAX_TINYBARS`, `PER_TX_MAX_USDC_UNITS`,
  `PER_ORDER_MAX_PAISE`, `MAX_FEE_BPS` and `ESCROW_PAUSED`, and logs every request
  with a reason and the requesting service.
- Each agent account pays its own network fees. Alert when a balance falls below
  `LOW_BALANCE_THRESHOLD_TINYBARS`.
- HCS topics with one shared submit key (`HCS_SUBMIT_KEY`, held only by the outbox
  relay): `sales`, `orders`, `fees`, `costs`, `forecast-calls`, `agent-decisions`.
  Messages stay under the size limit; larger payloads are stored in Postgres table
  `ledger_payloads (hash, json)` and served via a public read-only API so anyone
  can verify the hash.

Example HCS record (sale):

```json
{
  "v": 1,
  "type": "sale",
  "orderId": "...",
  "shopEns": "<shop>.<parent name>",
  "batchHash": "0x...",
  "amount": "...",
  "asset": "INR | HBAR | USDC",
  "rail": "upi_direct | hedera_escrow",
  "feeAmount": "...",
  "paymentRef": "hash only",
  "ts": "..."
}
```

Never put names, phone numbers, UPI IDs or addresses on a public ledger.

### 4.8 Forecast service behind x402

- `GET /forecast?shop=...&date=...` answers `402 Payment Required` with price
  (`FORECAST_PRICE_USDC_UNITS=50000`, i.e., `0.05` testnet USDC), asset (testnet
  USDC), network (`hedera-testnet`), and pay-to account (`MARKET_AGENT_ACCOUNT_ID`).
- The caller pays on Hedera testnet and retries with the payment proof. A verifier
  checks the transaction on the Mirror Node before returning data.
- Inputs are the shop's real sales history. Too little history means a
  low-confidence response or a refusal. Never an invented forecast.
- Every call is posted to the `forecast-calls` topic.
- Calls from accounts listed in `OUR_ACCOUNTS` are tagged and excluded from reported
  revenue.
- If `docs/VERIFIED.md` shows no usable x402 facilitator on Hedera, implement the
  402 handshake with direct Mirror Node verification and say so in the README.

### 4.9 ENS identity (ENSv2 on Sepolia)

- Parent name registered on Sepolia (name in `ENS_PARENT_NAME`). Each approved shop
  gets a subname, e.g. `<shop>.<parent name>`.
- Records per shop (aligned with ENSIP-26, ENSIP-28, and ENSIP-31 where
  applicable; ERC-8004 is out of scope for now, so ENSIP-25 records are optional
  and added only if a registry entry exists later):
  - Hedera address record, using the coin type confirmed in `docs/VERIFIED.md` (`3030`).
  - Text records: payment asset preference, fulfilment rate, completed handoffs,
    last updated, HCS topic and sequence number proving the history, plus any
    verified ENSIP-26/28/31 agent identity/ownership/payment records (and optional
    ENSIP-25 if a registry entry exists).
- Records update from live data after confirmed sales, batched every
  `ENS_UPDATE_EVERY_N_SALES=5` confirmed sales or every
  `ENS_UPDATE_INTERVAL_MINUTES=60` minutes, whichever comes first (skipped if
  nothing changed), plus an admin-only manual trigger for the demo.
- Use whatever ENSv2 contracts and tooling `docs/VERIFIED.md` confirms for Sepolia.
  If ENSv2 is not usable there, stop and ask before falling back.
- README states plainly: identity lives on Ethereum (Sepolia), money lives on
  Hedera, and the link is the address record plus the HCS topic and sequence
  number in the text records.

### 4.10 Shop onboarding (light)

A shop can list only when its status is active. To become active:

1. Owner enters shop name, food licence (FSSAI) number and UPI ID.
2. Owner accepts floor-price bounds and category limits.
3. A named team member confirms the shop exists (visit or call) and approves it,
   recorded with approved_by and approved_at.

Buyers: phone-verified households; organisations verified by a team member;
outside agents register for an API key with a spend cap.

### 4.11 Handoff verification

- After payment (UPI confirmed by shop, or escrow `Funded`), the buyer gets a
  one-time code and QR, moving Hedera escrow `Funded -> Claimed`. Only the code
  hash is stored.
- The shop scans or enters a valid code, moving Hedera escrow `Claimed -> Confirmed`.
  The buyer's confirmation is optional and recorded, not required for release.
- The pickup window is tied to the item's remaining shelf time (see §4.14).
- No confirmation by the deadline:
  - Hedera rail: automatic refund through the escrow flow (`Expired -> Refunded`);
    stock returns with a flag.
  - UPI rail: a dispute opens and the shop is flagged; repeated flags lower its score.
- Dispute path for "item was not as described": a buyer who rejects the item
  refuses the handoff and opens a dispute before the code is scanned, with photo
  evidence and a human arbiter. A disputed order cannot release.

### 4.12 Market agent treasury controller

A deterministic control loop, not a free-form LLM choice. The market agent
(`MARKET_AGENT_ACCOUNT_ID`) is the earning/spending agent for the Hedera Most
Profitable Agent prize track: it receives Rail B escrow fees and all x402 forecast
payments, supports a pluggable external x402 input purchase configured via
`MARKET_X402_INPUT_URL` and `MARKET_X402_MAX_USDC_UNITS` (whose response must
actually inform a controller decision, not merely be paid for), logs all revenue
and costs (including network fees and escrow account creation, which are not
counted as "inputs" in the README) to HCS, and sweeps profit above a configured
working balance to the 2-of-3 treasury (`TREASURY_ACCOUNT_ID`).

- Inputs: account balances, trailing 7-day revenue, inference and network costs,
  runway estimate.
- Actions, in order: switch to a cheaper model tier, reduce non-essential data
  calls, raise the fee within `[MIN_FEE_BPS, MAX_FEE_BPS]` (defaults:
  `FEE_DEFAULT_BPS=200`, `MIN_FEE_BPS=100`, `MAX_FEE_BPS=500`).
- A fee change respects `FEE_MIN_INTERVAL_MINUTES=30` and `FEE_STEP_BPS=50`.
- Every action posts a `fees` or `costs` record to HCS with the reason.
- The LLM may explain a decision in text but never chooses the numbers.

### 4.13 Shop-to-shop trades (optional, build last)

One shop's agent offers a near-expiry batch to another shop that can sell it
faster. Both owners must have enabled this. The policy engine checks both floors
and ceilings. Settlement runs through the Hedera escrow flow (4.6, Rail B)
between the two shop accounts, recorded to HCS.

### 4.14 Configuration defaults

All defaults below are configurable via environment variables or configuration and
reflect conservative prototype settings (not regulatory advice):

1. **Build order (§11):** Follow the `Order` column in §11 strictly. Workflow file
   numbers (`p01`–`p15`) are IDs only; running `p15` before `p14` is intentional.
2. **Currency and units:** Store all INR listing prices and floors as integer
   **paise** (no floats for money anywhere). Rail B orders price in testnet USDC
   (6-decimal integer base units) using an operator-set `INR_PER_USD` rate
   recorded on each order and documented in the README as a fixed demo rate.
   Optional HBAR orders convert using the Hedera network exchange rate from the
   Mirror Node (endpoint verified in Phase 2). Limits use explicit units:
   `PER_ORDER_MAX_PAISE`, `PER_TX_MAX_TINYBARS`, `PER_TX_MAX_USDC_UNITS`,
   `LOW_BALANCE_THRESHOLD_TINYBARS`.
3. **Escrow payer & buyer keys:** `MARKET_AGENT_ACCOUNT_ID` pays escrow
   `AccountCreateTransaction` fees and auto-association reserves (logged to `costs`),
   and receives leftover HBAR when an escrow account is deleted. ShelfLife-hosted
   buyers share `BUYER_AGENT_ACCOUNT_ID` as their escrow key while per-buyer
   budgets are enforced in Postgres; outside agents use their own Hedera key.
4. **Escrow handoff transitions:** `Funded -> Claimed` when the handoff code is
   issued; `Claimed -> Confirmed` when the shop scans a valid code. Buyer
   confirmation is optional and recorded, not required for release. Release
   (shop + arbiter) executes on `Confirmed`. A buyer rejecting the item refuses
   handoff and opens a dispute before code scan.
5. **Fee & Rail B unit-economics parameters:** `FEE_DEFAULT_BPS=200`, `MIN_FEE_BPS=100`,
   `MAX_FEE_BPS=500`, `FEE_STEP_BPS=50`, `FEE_MIN_INTERVAL_MINUTES=30`, and
   `RAIL_B_MIN_ORDER_PAISE=100000` (`₹1,000`). On Hedera, per-order escrow creation
   (`CryptoCreate` `$0.05` + `TokenAssociate` `$0.05`) costs the market agent `$0.10` USD.
   Enforcing `RAIL_B_MIN_ORDER_PAISE=100000` on Rail B claims ensures that at
   `FEE_DEFAULT_BPS=200` (2%) the gross protocol fee (`₹20` = `$0.235` at `INR_PER_USD=85`,
   or `$0.20` up to `INR_PER_USD=100`) covers at least twice the `$0.10` escrow setup cost;
   smaller orders route to Rail A (`upi_direct`), which has zero on-chain setup cost.
6. **Food safety & payment windows (conservative prototype defaults):**
   - Printed expiry dates (`YYYY-MM-DD`) are interpreted conservatively as
     `00:00 Asia/Kolkata` (`IST`, UTC+05:30).
   - Per-buyer daily spend caps reset on the `Asia/Kolkata` (`IST`) calendar day.
   - `use_by`: delist `24 h` before expiry; pickup must finish `12 h` before expiry.
   - `best_before`: delist `6 h` before expiry; pickup must finish `2 h` before expiry.
   - Cold-chain categories (configurable, defaulting to `dairy`, `meat`, `frozen`,
     `paneer`, `eggs`) are excluded unless the shop has the approved flag.
   - `UPI_PAYMENT_WINDOW_MINUTES=15`.
7. **HCS & oversized payloads:** One shared `HCS_SUBMIT_KEY` for all six topics,
   held only by the outbox relay. Oversized payloads are stored in Postgres table
   `ledger_payloads (hash, json)` and served via a public read-only API for hash
   verification.
8. **x402 forecast:** Priced in testnet USDC (`FORECAST_PRICE_USDC_UNITS=50000`,
   i.e., `0.05 USDC`), paid to `MARKET_AGENT_ACCOUNT_ID`.
9. **ENS batching:** Update ENS records every `ENS_UPDATE_EVERY_N_SALES=5`
   confirmed sales or every `ENS_UPDATE_INTERVAL_MINUTES=60` minutes, whichever
   comes first (skipped if unchanged), plus an admin-only manual trigger for the
   demo.
10. **Environment config:** All variable names in `.env.example` (empty values
    only) follow these unit-explicit names plus `DATABASE_READ_URL`, `PORT`,
    `VITE_API_URL`, `MARKET_X402_INPUT_URL`, `MARKET_X402_MAX_USDC_UNITS`,
    `RAIL_B_MIN_ORDER_PAISE`, `DEMO_PERIOD_START`, `LLM_MODEL`, and `LLM_CHEAP_MODEL`. (No `UPLOAD_DIR`—packet photos are
    stored in Postgres.)
11. **Ledger cost classification & demo period (`DEMO_PERIOD_START=2026-12-06T05:00:00Z`):**
    - **`setup/testing` costs:** Failed transactions (`result !== 'SUCCESS'`) during development/testing; `system_check` and `hcs_relay_smoke_check` verification records; known setup/verification script tx IDs (e.g., `hedera:escrow-verify` runs `0.0.11749999`, `0.0.11750040`, `0.0.11750047`); and any pre-`DEMO_PERIOD_START` setup/bootstrap transaction fees.
    - **`operating` costs:** Successful operational transactions at or after `DEMO_PERIOD_START` not flagged as verification/setup: external `shopper_test` input purchases, HCS logging (`CONSENSUSSUBMITMESSAGE` / `network_fee`) of paid calls and agent decisions, real-order escrow setup (`escrow_create`), and normal operational debits.
    - **Capital separation & reconciliation:** Transfers from `OUR_ACCOUNTS` (`seed` and `top_up`) are tracked strictly as capital, never revenue; any `OUR_ACCOUNTS` top-up occurring at or after `DEMO_PERIOD_START` is flagged in `/agent/ledger` and the dashboard. Reconciled books maintain `start + capital + internalSelfTest + escrowReturns + outsideRevenue − (setupTestingCosts + operatingCosts) − sweeps = currentBalance` (`differenceTinybars === 0`).

## 5. Core data model

| Table | Key fields |
|---|---|
| shops | id, ens_label, hedera_account, upi_vpa, fssai_licence, status, floor_policy, approved_by, approved_at, flags |
| products | id, gtin, name, category, shelf_rules |
| batches | id, shop_id, product_id, expiry_date, date_type, qty, photo_ref, photo_bytes (~200 KB resized), captured_by, captured_at |
| listings | id, batch_id, list_price_paise, params, current_price_paise, status |
| buyers | id, type, hedera_account, daily_limit_paise, rules |
| orders | id, listing_id, buyer_id, qty, price_paise, inr_per_usd, asset, amount_base_units, rail, status, deadline |
| payments | id, order_id, rail, external_ref_hash, status |
| escrow_accounts | id, order_id, hedera_account, asset, amount, state |
| handoffs | id, order_id, code_hash, shop_confirmed_at, buyer_confirmed_at |
| disputes | id, order_id, reason, evidence_ref, status, resolved_by |
| shop_trades | id, from_shop, to_shop, batch_id, price_paise, status (optional, 4.13) |
| agent_decisions | id, agent, prompt_version, inputs_hash, tool_call, outcome, ts |
| ledger_outbox | id, event, payload, hcs_topic, hcs_seq, published_at |
| ledger_payloads | hash, json, created_at |
| reconciliation_runs | id, started_at, finished_at, flags_json |
| idempotency_keys | key, endpoint, response_hash, created_at |

## 6. Key flows

- List: shop captures batch -> policy engine checks expiry and handoff window ->
  pricing engine sets the curve -> listing published -> listing_created to outbox.
- Claim (UPI): buyer agent matches a rule -> policy engine checks buyer cap ->
  order created, stock reserved -> UPI link shown -> shop confirms payment ->
  handoff code issued.
- Claim (Hedera): buyer agent matches a rule -> policy check -> escrow account
  created -> buyer funds it -> Mirror Node confirms -> order Funded -> code issued.
- Settle: handoff confirmed -> escrow release (Hedera) or order closed (UPI) ->
  sale record to HCS -> ENS records refreshed in the next batch.
- Forecast: shop agent requests forecast -> 402 -> pays -> verified -> response ->
  forecast-calls record.
- Reconcile: daily job compares database, Mirror Node transfers and HCS records.
- Shop-to-shop (optional): see 4.13.

## 7. Security

- Keys only in environment variables; dedicated low-balance testnet accounts.
- Signer module: destination allow-list, per-transaction caps, MAX_FEE_BPS,
  ESCROW_PAUSED, full request log.
- Threshold keys on treasury and escrow accounts.
- Prompt-injection defence: shop and buyer text fields are data, never
  instructions. They reach agents in delimited fields, and the policy engine
  ignores any instruction inside them.
- Idempotency and replay protection on every money-affecting endpoint.
- Least privilege between modules; separate read and write credentials.
- Rate limits and spend caps on outside agent API keys.
- No secrets in the repo; pre-commit secret scan enabled.

## 8. Compliance and food safety (confirm with qualified advisers)

- A lot is never sold after its printed date. Use-by items need a stricter margin
  than best-before items; the policy engine encodes this per category.
- Cold-chain items (dairy, meat) are excluded unless the shop has an approved flag.
- Packaging, labelling and consumer-protection rules apply to resale.
- Payments: ShelfLife does not hold INR. Buyers pay shops directly by UPI.
- Crypto: tax and reporting treatment differs by jurisdiction. This build uses
  testnet only.
- Personal data stays in our database with deletion on request. Only hashes go
  on-chain.
- This is a prototype, not a certified food-safety system. Say so.

## 9. Reliability, observability and reconciliation

- Structured logs with correlation IDs from claim to settlement.
- Metrics: listing-to-sale time, sell-through rate, refunds, failed handoffs,
  agent cost per decision, account balances, outbox lag.
- Alerts: outbox lag, low account balance, escrow paused, abnormal discount depth.
- Reconciliation job: compares database orders, Mirror Node transfers for escrow
  accounts and HCS sale records. Flags differences; never auto-fixes. The latest
  result is shown on the dashboard.
- Public dashboard reads only from HCS and the Mirror Node.

## 10. Stack

| Concern | Choice |
|---|---|
| Backend | TypeScript (Node 20+), one modular service, pnpm workspaces |
| Database | Postgres |
| Jobs | Postgres-backed queue |
| Agent runtime | Configurable LLM with tool calling and strict JSON tool schemas |
| Hedera | Official Hedera JS SDK, Mirror Node REST |
| Signing | Signer module with keys from environment variables |
| ENS | viem on Sepolia, ENSv2 per docs/VERIFIED.md |
| Frontend | PWA for shops and buyers, public dashboard |
| Tests | Vitest, fast-check for property tests |
| CI | GitHub Actions with a Postgres service |

## 11. Build plan for the remaining window

Must-have phases first (follow the `Order` column strictly; workflow file numbers
are IDs only, and `p15` before `p14` is intentional). If time runs out, stop at
the end of a phase with a working product.

| Order | Phase | Workflow file | Model | Approx. time | Priority |
|---|---|---|---|---|---|
| 1 | Scaffold | p01-scaffold | Stronger | 1 h | Must |
| 2 | Verify unknowns | p02-verify | Stronger | 0.5–1 h | Must |
| 3 | Policy and pricing | p05-policy-pricing | Hydrogen | 1.5 h | Must |
| 4 | Database and outbox | p03-database-outbox | Hydrogen | 1.5 h | Must |
| 5 | Hedera layer and HCS | p07-hedera-hcs | Hydrogen | 2 h | Must |
| 6 | Inventory capture | p04-inventory | Hydrogen | 1.5 h | Must |
| 7 | Native escrow | p06-escrow-native | Stronger | 3–4 h | Must |
| 8 | Onboarding and handoff | p12-onboarding-handoff | Hydrogen | 2–3 h | Must |
| 9 | UPI direct rail | p08-upi-direct | Hydrogen | 1 h | Must |
| 10 | Agents and treasury | p09-agents | Stronger | 2–3 h | Must |
| 11 | x402 forecast | p10-forecast-x402 | Hydrogen | 1.5 h | Must |
| 12 | ENS on Sepolia | p11-ens | Stronger | 2 h | Must |
| 13 | Dashboard and reconciliation | p13-dashboard-reconcile | Hydrogen | 2 h | Should |
| 14 | Shop-to-shop trades | p13b-shop-to-shop | Hydrogen | 2–3 h | Optional |
| 15 | README and submission | p15-readme-submission | Hydrogen | 1 h | Must |
| 16 | Final audit | p14-audit | Stronger | 1 h | Must |

Human work runs in parallel (docs/HUMAN_TASKS.md): recruiting shops and outside
counterparties starts on day one.

## 12. Verify before building

| Item | Why |
|---|---|
| Hedera and ENS prize track rules for this event | Avoid disqualification (network, Solidity, revenue rules) |
| Threshold key accounts, multi-party transfer atomicity, automatic token associations, account deletion | Escrow design (4.6) |
| Testnet USDC token ID on Hedera, from the issuer's published information | Never invent token IDs |
| x402 on Hedera: facilitator, assets, SDK; external x402 service the market agent can pay for an input | Decides whether we build the handshake ourselves and gives the market agent a real on-chain input cost |
| HCS message size limit, topic submit keys, Mirror Node endpoints for topic messages, transactions, and network exchange rate; optional HCS-14 agent identity | Ledger, reconciliation, optional HBAR conversion, and prize extra points |
| ENSv2 contracts and tooling on Sepolia; ENSIP-25, ENSIP-26, ENSIP-28, ENSIP-31 records; Hedera coin type for address records | ENS design (4.9) |
| UPI payment link parameters | Rail A |

## 13. Changes from the original production plan

1. Mainnet -> testnet, labelled everywhere.
2. KMS/HSM and multisig signer service -> environment keys, signer module with
   the same allow-list and caps, and native 2-of-3 threshold keys.
3. Solidity escrow -> native Hedera escrow accounts with threshold keys.
4. Payment aggregator with held funds -> UPI links straight to the shop, no
   custody, no fee on that rail.
5. ENS mainnet with CCIP-Read gateway -> ENSv2 subnames on Sepolia.
6. Full onboarding -> light onboarding with licence capture and manual approval.
7. POS CSV import -> removed; packet scan and manual entry only.

## 14. Limitations and roadmap

Limitations (state in the README):
- Testnet only. Pilot scale: exact shop, buyer and sale counts in the README.
- UPI rail has no escrow and no platform fee; refunds there depend on the shop.
- For buyer agents ShelfLife runs, the platform holds two of three escrow keys.
- Escrow pause is enforced by our signer, not by the network.
- Pickup confirmation is a two-party code, not proof the food was safe.
- Forecasts are weak with little history; the system says so.
- ENS and Hedera are linked by records and HCS proofs, not by one contract.

Roadmap after the hackathon: licensed payment aggregator with held funds and split
settlement, KMS/HSM signing, POS integrations, audited escrow contract, mainnet.

## 15. Build prompts

Each phase prompt is a file in `.agent/workflows/`, run in the order in section
11. Run one at a time, read the diff and test output, and reply "GATE PASSED"
only when the gate in that file is met. Repair prompts: `.agent/workflows/repair.md`.

Human-only tasks are listed in docs/HUMAN_TASKS.md. Never paste keys into a prompt.

## 16. Submission requirements

- Public GitHub repo built from scratch inside the window, with regular small
  commits. No bulk dumps.
- Public live demo deployed on **Render free tier** (one web service serving both
  the API and the built PWA, plus one free Render Postgres database) before
  submitting, with a working URL included in the submission (required by ENS rules;
  video alone does not qualify):
  1. No separate worker: the outbox relay, treasury controller, ENS updater, and
     reconciliation run as scheduled loops inside the API process, and must be
     safe to restart at any moment.
  2. Expose `GET /health` (no auth, no secrets) for an uptime pinger.
  3. No local file storage: packet photos are resized to ~200 KB and stored in
     Postgres (`UPLOAD_DIR` removed from `.env.example`).
  4. All config comes from environment variables set in Render's dashboard.
- Demo video within the length limit on the submission form, showing live
  HashScan transactions, live ENS records changing after a sale, and real packets
  from a real shop.
- Partner prizes: Hedera and ENS. For each, the form asks how we used their tools
  plus feedback. The README sections "Hedera integration" and "ENS integration"
  hold this, with file paths and live links as evidence.
- Every sponsor claim in the README matches code, a test and a live link.
- AI_ATTRIBUTION.md lists which tools generated which parts.
- Limitations section copied from section 14 with real numbers.
- Submit at least one hour before the deadline.

## 17. Git workflow

- Single branch `main`. Commit after every passing sub-task; push after every gate.
- Commit message format: `phase-N: <what> (§x.y)`.
- Tag each passed gate: `gate-N`, pushed with `git push --tags`.
- Never force-push, rebase or amend pushed commits. Never use `--no-verify`.
- Never commit .env files, keys or personal data. The pre-commit hook in
  `.githooks/` scans staged changes.
