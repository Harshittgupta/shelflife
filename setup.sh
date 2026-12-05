#!/usr/bin/env bash
# ShelfLife: initial setup for ETHGlobal Agentic Markets
# Usage: bash setup.sh          (optional: REPO_NAME=myname bash setup.sh)
set -euo pipefail

REPO_NAME="${REPO_NAME:-shelflife}"

command -v git >/dev/null 2>&1 || { echo "git is not installed"; exit 1; }
if [ -z "$(git config user.name || true)" ] || [ -z "$(git config user.email || true)" ]; then
  echo "Set git identity first: git config --global user.name \"Your Name\"; git config --global user.email you@example.com"
  exit 1
fi

write_file() {
  local p="$1"
  if [ -e "$p" ]; then
    echo "skip  $p (already exists)"
    cat >/dev/null
    return 0
  fi
  mkdir -p "$(dirname "$p")"
  cat > "$p"
  echo "wrote $p"
}

# ---------------------------------------------------------------------------
# docs/ARCHITECTURE.md
# ---------------------------------------------------------------------------
write_file docs/ARCHITECTURE.md <<'__SL_EOF__'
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
- Build window ends: [FILL IN AFTER CONFIRMING ON THE EVENT PAGE OR DISCORD]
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
(use_by | best_before), quantity, shop_id, photo_ref, captured_by, captured_at.
The photo is the audit trail for "this date was real when listed."

### 4.2 Core backend

- Postgres is the source of truth for inventory, listings, orders, escrow, handoffs.
- Transactional outbox: every state change writes an event row in the same
  transaction. A relay publishes outbox rows to HCS and to the agent runtime, so
  the ledger and the database cannot disagree.
- Idempotency keys on every claim, payment, release and refund endpoint.
- One modular service. No microservices.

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
- The escrow account is created with enough automatic token associations to
  receive USDC. Allowed assets: HBAR and testnet USDC (token ID from
  docs/VERIFIED.md only).
- State machine (kept in Postgres, every transition writes an outbox event):
  Created -> Funded -> Claimed -> Confirmed -> Released, with branches
  Expired -> Refunded and Disputed -> Resolved.
- Operations:
  - fund: buyer transfers the order amount into the escrow account; confirmed on
    the Mirror Node before the order moves to Funded.
  - confirm handoff: the shop scans the buyer's code (4.11).
  - release: one atomic transfer from escrow paying the shop (amount minus fee)
    and the treasury (fee), signed by shop + buyer, or shop + arbiter once the
    handoff code is confirmed.
  - refund after deadline: buyer + arbiter. The arbiter signs only when the policy
    engine confirms the deadline passed with no confirmed handoff.
  - dispute: the arbiter signs nothing for that order until it is resolved.
  - after settlement the escrow account may be deleted to return leftover HBAR.
- Hard limits, enforced in the signer module: MAX_FEE_BPS, asset whitelist,
  per-order maximum, and an ESCROW_PAUSED flag that makes the arbiter refuse all
  signatures. The pause is enforced off-chain by the signer, not by the network;
  say so in the README.
- Honest note: for buyers whose agent ShelfLife runs, the platform holds two of
  the three keys. The protection is fully trustless only for outside agents that
  hold their own keys.

Every sale on either rail is posted to HCS, so the public ledger covers both.

### 4.7 Hedera layer

- Network: testnet. Mirror Node REST is the read path for dashboards, ENS updates
  and reconciliation.
- Accounts: shop agent(s), buyer agent(s), forecast agent, market agent, treasury,
  arbiter. ECDSA keys so EVM tooling works.
- Treasury account on a 2-of-3 threshold key.
- Keys live in environment variables only, never in code, logs or commits.
  Signing happens only inside the signer module, which enforces an allow-list of
  transaction types and destinations, per-transaction caps, MAX_FEE_BPS and
  ESCROW_PAUSED, and logs every request with a reason and the requesting service.
- Each agent account pays its own network fees. Alert when a balance falls below
  a threshold.
- HCS topics with a submit key: sales, orders, fees, costs, forecast-calls,
  agent-decisions. Messages stay under the size limit; larger payloads are stored
  off-chain and referenced by hash.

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

- GET /forecast?shop=...&date=... answers 402 Payment Required with price, asset,
  network and pay-to account.
- The caller pays on Hedera testnet and retries with the payment proof. A verifier
  checks the transaction on the Mirror Node before returning data.
- Inputs are the shop's real sales history. Too little history means a
  low-confidence response or a refusal. Never an invented forecast.
- Every call is posted to the forecast-calls topic.
- Calls from accounts listed in OUR_ACCOUNTS are tagged and excluded from reported
  revenue.
- If docs/VERIFIED.md shows no usable x402 facilitator on Hedera, implement the
  402 handshake with direct Mirror Node verification and say so in the README.

### 4.9 ENS identity (ENSv2 on Sepolia)

- Parent name registered on Sepolia (name in ENS_PARENT_NAME). Each approved shop
  gets a subname, e.g. `<shop>.<parent name>`.
- Records per shop:
  - Hedera address record, using the coin type confirmed in docs/VERIFIED.md.
  - Text records: payment asset preference, fulfilment rate, completed handoffs,
    last updated, HCS topic and sequence number proving the history.
- Records update from live data after confirmed sales, batched (for example every
  N sales or hourly) to limit transactions.
- Use whatever ENSv2 contracts and tooling docs/VERIFIED.md confirms for Sepolia.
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

- After payment (UPI confirmed by shop, or escrow Funded), the buyer gets a
  one-time code and QR. Only its hash is stored.
- The shop scans or enters the code; the buyer's confirmation is a second signal.
- The pickup window is tied to the item's remaining shelf time.
- No confirmation by the deadline:
  - Hedera rail: automatic refund through the escrow flow; stock returns with a flag.
  - UPI rail: a dispute opens and the shop is flagged; repeated flags lower its score.
- Dispute path for "item was not as described," with photo evidence and a human
  arbiter. A disputed order cannot release.

### 4.12 Market agent treasury controller

A deterministic control loop, not a free-form LLM choice.

- Inputs: account balances, trailing 7-day revenue, inference and network costs,
  runway estimate.
- Actions, in order: switch to a cheaper model tier, reduce non-essential data
  calls, raise the fee within the configured band and below MAX_FEE_BPS.
- A fee change needs a minimum interval and a maximum step.
- Every action posts a fees or costs record to HCS with the reason.
- The LLM may explain a decision in text but never chooses the numbers.

### 4.13 Shop-to-shop trades (optional, build last)

One shop's agent offers a near-expiry batch to another shop that can sell it
faster. Both owners must have enabled this. The policy engine checks both floors
and ceilings. Settlement runs through the Hedera escrow flow (4.6, Rail B)
between the two shop accounts, recorded to HCS.

## 5. Core data model

| Table | Key fields |
|---|---|
| shops | id, ens_label, hedera_account, upi_vpa, fssai_licence, status, floor_policy, approved_by, approved_at, flags |
| products | id, gtin, name, category, shelf_rules |
| batches | id, shop_id, product_id, expiry_date, date_type, qty, photo_ref, captured_by, captured_at |
| listings | id, batch_id, list_price, params, current_price, status |
| buyers | id, type, hedera_account, daily_limit, rules |
| orders | id, listing_id, buyer_id, qty, price, rail, status, deadline |
| payments | id, order_id, rail, external_ref_hash, status |
| escrow_accounts | id, order_id, hedera_account, asset, amount, state |
| handoffs | id, order_id, code_hash, shop_confirmed_at, buyer_confirmed_at |
| disputes | id, order_id, reason, evidence_ref, status, resolved_by |
| shop_trades | id, from_shop, to_shop, batch_id, price, status (optional, 4.13) |
| agent_decisions | id, agent, prompt_version, inputs_hash, tool_call, outcome, ts |
| ledger_outbox | id, event, payload, hcs_topic, hcs_seq, published_at |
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

Must-have phases first. If time runs out, stop at the end of a phase with a
working product.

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
| x402 on Hedera: facilitator, assets, SDK | Decides whether we build the handshake ourselves |
| HCS message size limit, topic submit keys, Mirror Node endpoints for topic messages and transactions | Ledger and reconciliation |
| ENSv2 contracts and tooling on Sepolia; Hedera coin type for address records | ENS design (4.9) |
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
__SL_EOF__

# ---------------------------------------------------------------------------
# AGENTS.md (project rules)
# ---------------------------------------------------------------------------
write_file AGENTS.md <<'__SL_EOF__'
# ShelfLife project rules

You are building ShelfLife for ETHGlobal Agentic Markets. The only source of truth
is docs/ARCHITECTURE.md. If two sections seem to contradict each other, stop and ask.

## Hard rules
1. No fake data in production code: no mock data, seed rows, invented shops,
   hardcoded balances, invented token IDs, account IDs, addresses, endpoints or SDK
   methods. Test fixtures only inside test files, never imported by production code.
   Hedera testnet and Sepolia are allowed and must be labelled as testnet.
2. If a fact is not in docs/ARCHITECTURE.md or docs/VERIFIED.md, do not guess it.
   Stop and ask, or look it up in official documentation and record the source URL
   in docs/VERIFIED.md.
3. Never write a private key, API key or secret into code, config, logs or commits.
   Read secrets from environment variables. .env.example holds variable names only.
4. The LLM never signs transactions and never holds keys. All signing goes through
   the signer module (§4.7) with its allow-list, caps, MAX_FEE_BPS and ESCROW_PAUSED.
5. Deterministic code decides prices, limits and money movement. The LLM only
   proposes parameters inside bounds (§4.4, §4.5).
6. Every state change writes an outbox event in the same database transaction.
   Every money-affecting endpoint is idempotent.
7. No personal data on-chain, in HCS or in ENS records. Only hashes and amounts.
8. Every task ends with: tests passing (show the real output), the spec sections
   implemented, and a list of anything you were unsure about. Never claim something
   works unless you ran it.
9. One phase per task. Do not refactor unrelated files.
10. If the spec seems wrong or contradictory, stop and tell me. Do not deviate silently.

## Git rules
11. After each passing sub-task, run `git status`, show it, then commit with
    `phase-N: <what> (§x.y)`. Keep commits small.
12. When I reply "GATE PASSED", run `git push origin main`, then
    `git tag gate-N && git push --tags`. Never push before I say so.
13. Never force-push, rebase, amend pushed commits, use --no-verify, or commit .env files.
14. Add one line per phase to AI_ATTRIBUTION.md: phase, files generated, model used.

## Stack
TypeScript (Node 20+), pnpm workspaces, Postgres, official Hedera JS SDK, Mirror
Node REST, viem for ENS on Sepolia, Vitest and fast-check, a PWA frontend.
__SL_EOF__

# ---------------------------------------------------------------------------
# Phase prompts as Antigravity workflows
# ---------------------------------------------------------------------------
write_file .agent/workflows/p01-scaffold.md <<'__SL_EOF__'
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
__SL_EOF__

write_file .agent/workflows/p02-verify.md <<'__SL_EOF__'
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
- x402 on Hedera: facilitator, supported assets, SDK.
- HCS message size limit, topic submit keys, Mirror Node REST endpoints for topic
  messages, account transactions and transaction lookup.
- ENSv2 contracts and tooling on Sepolia for subnames and text records; the coin
  type for Hedera address records.
- UPI payment link parameters (pa, pn, am, cu, tr, tn).

Gate: I have read VERIFIED.md and every UNRESOLVED item has an owner.
__SL_EOF__

write_file .agent/workflows/p03-database-outbox.md <<'__SL_EOF__'
---
description: Phase 3 - database schema, outbox and idempotency (§4.2, §5)
---
Implement the Postgres schema from section 5 of docs/ARCHITECTURE.md as versioned
migrations.

- Every table and field in section 5 with proper types, foreign keys, NOT NULL
  where required, and indexes for the flows in section 6.
- Batch-level inventory (§4.1) with expiry_date and date_type
  (use_by | best_before) as constrained values.
- ledger_outbox plus a helper that writes the business change and the outbox
  event in one transaction.
- idempotency_keys plus middleware for money-affecting endpoints.
- Constraints that make impossible states impossible: no negative quantity, no
  order above available stock, order and escrow state transitions only as in §4.6.
- No seed data.

Tests: migrations up and down on real Postgres in CI; the outbox event is atomic
(abort the transaction, show no orphan event); state-transition rules.
Update TRACEABILITY.md for §4.2 and §5.

Gate: all tests pass in CI.
__SL_EOF__

write_file .agent/workflows/p04-inventory.md <<'__SL_EOF__'
---
description: Phase 4 - inventory capture by packet scan and manual entry (§4.1)
---
Implement §4.1.

Backend: create a batch with product, gtin, expiry_date, date_type, quantity and a
photo reference. Reject past dates. Store captured_by and captured_at. Only active
shops may create batches.

PWA: mobile-first screen where the owner scans or types a barcode, photographs the
date, sees the extracted date in an editable field, and must press Confirm before
saving. Manual entry is the fallback, with a photo required.

Product lookup: our own products table first. If absent, the owner types the name
and it is saved. Do not auto-fill from any source not in docs/VERIFIED.md.

No sample batches in code.

Tests: expired date rejected; batch created end to end through the API; an
unconfirmed capture is never saved; an inactive shop cannot create a batch.

Gate: tests pass, and I have captured one real batch at a real shop.
__SL_EOF__

write_file .agent/workflows/p05-policy-pricing.md <<'__SL_EOF__'
---
description: Phase 5 - policy engine and pricing engine (§4.4 layer 1, §4.5)
---
Implement /packages/policy and /packages/pricing as pure deterministic libraries
with no network or LLM calls.

Policy rules (§4.4 layer 1, §8):
- never list or sell past expiry; minimum handoff window per category; use-by
  items get a larger margin than best-before (margins are configuration);
- price never below the shop's floor;
- per-buyer daily spend cap;
- quantity never above available stock;
- excluded categories, including cold-chain unless the shop has an approved flag.

Pricing (§4.5): price(t) = max(floor, list_price * discount(t)), discount monotonic
in time to expiry, parameters start_discount, steepness, floor, with bounds on
what the shop agent may propose. With too little sell-through history, fall back
to the shop default and return a reason string.

Tests: table-driven tests for every rule, plus property-based tests (fast-check,
high iteration count) proving: price is never below floor; price never rises as
expiry approaches; nothing past expiry is approved; an out-of-bounds proposal is
clamped or rejected, never accepted.
Update TRACEABILITY.md.

Gate: property tests pass. I read every rule myself.
__SL_EOF__

write_file .agent/workflows/p06-escrow-native.md <<'__SL_EOF__'
---
description: Phase 6 - native Hedera escrow with threshold keys (§4.6 Rail B)
---
Use the strongest available model for this phase.

Implement /packages/escrow per §4.6 Rail B. No Solidity. Use only what
docs/VERIFIED.md confirms about threshold keys, multi-party transfers, automatic
token associations and account deletion. Stop if any of these is UNRESOLVED.

- Per order: create an escrow account with a 2-of-3 threshold key (shop, buyer,
  arbiter) and enough automatic token associations to receive USDC.
- States in Postgres exactly as §4.6, every transition writing an outbox event.
- fund: verify the buyer's transfer on the Mirror Node before moving to Funded.
- release: one TransferTransaction paying shop (amount minus fee) and treasury
  (fee), signed by shop + buyer, or shop + arbiter after a confirmed handoff.
- refund after deadline: buyer + arbiter; the arbiter signs only when the policy
  engine confirms the deadline passed with no confirmed handoff.
- dispute: the arbiter signs nothing for that order until resolved.
- All signing through the signer module, which rejects fees above MAX_FEE_BPS,
  assets not on the whitelist, amounts above the per-order maximum, and
  everything while ESCROW_PAUSED is set.
- Optional: delete the escrow account after settlement, returning leftover HBAR
  to the treasury.

Tests: every valid transition; invalid transitions rejected; a fee over the cap
rejected by the signer; double release impossible (idempotency); refund only
after the deadline; a disputed order cannot release; pause blocks everything.
Run one full funded -> released order on testnet and check on the Mirror Node
that money in equals money out plus money held.

Write docs/ESCROW_REVIEW.md listing every assumption and risk for a human reviewer.

Gate: tests pass, the testnet run matches, and a second person read ESCROW_REVIEW.md.
__SL_EOF__

write_file .agent/workflows/p07-hedera-hcs.md <<'__SL_EOF__'
---
description: Phase 7 - Hedera layer, signer module and HCS ledger (§4.7)
---
Implement /packages/hedera.

- Signer module: the only component that can sign. Keys from environment
  variables. Enforces an allow-list of transaction types and destinations,
  per-transaction caps, MAX_FEE_BPS and ESCROW_PAUSED. Logs every request with a
  reason and the requesting module. Never logs key material.
- Script to create the treasury account with a 2-of-3 threshold key. It prints
  the account ID for me to put in .env. It refuses to run unless HEDERA_NETWORK
  is testnet.
- Script to create HCS topics with a submit key: sales, orders, fees, costs,
  forecast-calls, agent-decisions. Prints topic IDs for .env.
- Publisher that sends the §4.7 record format, hash-references payloads over the
  size limit, and writes the returned sequence number back onto the outbox row.
- Outbox relay: publishes unpublished rows to the right topic, marks them only
  after confirmation, retries with backoff, safe to run twice.
- Mirror Node reader with pagination for topic messages and account transactions.
- Low-balance alert for every agent account.

Tests: relay publishes exactly once under retry; relay survives a crash
mid-publish; signer rejects a destination not on the allow-list and an amount
over the cap; a schema scan proves no record type contains personal fields.

Gate: tests pass and one real record is visible on HashScan testnet.
__SL_EOF__

write_file .agent/workflows/p08-upi-direct.md <<'__SL_EOF__'
---
description: Phase 8 - UPI direct-to-shop rail (§4.6 Rail A)
---
Implement §4.6 Rail A. No aggregator and no custody.

- On claim: reserve stock for a configurable payment window and build a UPI
  payment link to the shop's UPI ID using only the parameters in docs/VERIFIED.md.
  Show it as a link and QR.
- Shop confirms payment received in the app. The buyer may enter the UPI
  transaction reference; store only its hash.
- Issue the handoff code only after the shop confirms payment.
- Release the reservation if the shop does not confirm in time.
- Every confirmed sale writes a sale outbox event with rail = upi_direct, amount,
  and the hashed reference. No fee on this rail.

Tests: no handoff code before shop confirmation; reservation released on
timeout; the UPI ID never appears in any HCS record or log.

Gate: tests pass and one real UPI sale is recorded on HCS.
__SL_EOF__

write_file .agent/workflows/p09-agents.md <<'__SL_EOF__'
---
description: Phase 9 - agent runtime and treasury controller (§4.3, §4.12)
---
Implement /packages/agents.

- Shop, buyer, forecast and market agents as tool-calling loops with only the
  tools listed for each in §4.3. A tool outside the list must be impossible to
  call, not just discouraged.
- Every tool call goes through the policy engine. The model never calls a
  service directly.
- Shop-entered text, product names and buyer messages are untrusted data, passed
  in clearly delimited fields.
- Log every decision to agent_decisions with prompt version, input hash, tool
  call and outcome, and publish it to the agent-decisions topic. Version every
  prompt in the repo.
- Treasury controller (§4.12): a deterministic loop reading balances, trailing
  7-day revenue and costs, acting in the stated order, respecting MAX_FEE_BPS, a
  minimum interval and a maximum step. The LLM may explain but not choose numbers.

Tests: the market agent cannot withdraw to an external address; a buyer agent
cannot raise its own limit; fee changes cannot exceed step, interval or cap; a
prompt-injection string inside a product name changes nothing.

Gate: tests pass, and one real agent-to-agent claim runs end to end on testnet.
__SL_EOF__

write_file .agent/workflows/p10-forecast-x402.md <<'__SL_EOF__'
---
description: Phase 10 - forecast service behind x402 (§4.8)
---
Implement §4.8 using only what docs/VERIFIED.md confirms about x402 on Hedera. If
no facilitator or SDK is usable, implement the 402 handshake with direct Mirror
Node verification and say so in code comments and the README.

- Respond 402 with price, asset, network and pay-to account.
- Verify payment on the Mirror Node before answering. Reject reused or underpaid proofs.
- Too little history: low-confidence response or refusal. Never fabricate.
- Post every call to forecast-calls. Tag calls from OUR_ACCOUNTS so they are
  excluded from reported revenue.

Tests: unpaid request gets 402; reused proof rejected; underpaid proof rejected;
thin history declines; internal calls are tagged.

Gate: tests pass and one paid call from an account we do not control is on HCS.
__SL_EOF__

write_file .agent/workflows/p11-ens.md <<'__SL_EOF__'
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
__SL_EOF__

write_file .agent/workflows/p12-onboarding-handoff.md <<'__SL_EOF__'
---
description: Phase 12 - light onboarding and handoff verification (§4.10, §4.11)
---
Onboarding (§4.10): capture shop name, FSSAI licence number and UPI ID; owner
accepts floor and category limits; manual approval by a named team member with
approved_by and approved_at. A shop that is not active cannot list or create batches.

Handoff (§4.11): one-time code and QR (store only the hash), shop confirmation,
buyer confirmation, pickup window tied to remaining shelf time. On timeout:
Hedera rail refunds through the escrow flow; UPI rail opens a dispute. Both
return stock with a flag on the shop; repeated flags lower its score. Dispute path
with photo evidence and a human arbiter; a disputed order cannot release.

Tests: an inactive shop cannot list; a code works once; an expired code fails;
timeout triggers the correct path per rail; a dispute blocks release.

Gate: tests pass.
__SL_EOF__

write_file .agent/workflows/p13-dashboard-reconcile.md <<'__SL_EOF__'
---
description: Phase 13 - public dashboard and reconciliation (§9)
---
- Public dashboard reading only from HCS and the Mirror Node, never the database.
  Show sales per rail, fees, costs, forecast revenue (internal calls excluded),
  account balances, and the latest reconciliation result.
- Reconciliation job: compare database orders, Mirror Node transfers for escrow
  accounts, and HCS sale records. Flag every difference; never auto-fix. Store
  each run in reconciliation_runs.
- Structured logs with correlation IDs; the metrics and alerts in §9.

Tests: a deliberately altered fixture row produces a flag; the dashboard shows
nothing that is not on HCS or the Mirror Node.

Gate: tests pass and the dashboard shows real testnet data.
__SL_EOF__

write_file .agent/workflows/p13b-shop-to-shop.md <<'__SL_EOF__'
---
description: Phase 13b (optional) - shop-to-shop trades (§4.13)
---
Only start this if every must-have phase has passed its gate.

Implement §4.13: propose_shop_trade and accept_shop_trade tools for the shop
agent, opt-in per shop, policy engine checks on both shops' floors and ceilings,
settlement through the escrow flow between the two shop accounts, recorded to HCS.

Tests: a shop that has not opted in cannot trade; floors and ceilings hold on
both sides; settlement uses escrow and writes outbox events.

Gate: tests pass and one real trade between two real shops is on HCS.
__SL_EOF__

write_file .agent/workflows/p14-audit.md <<'__SL_EOF__'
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
__SL_EOF__

write_file .agent/workflows/p15-readme-submission.md <<'__SL_EOF__'
---
description: Phase 15 - README and submission pack (§16)
---
Fill in README.md and write docs/SUBMISSION.md using real values only: HCS topic
IDs, account IDs, ENS names and transaction IDs from our database and the Mirror
Node. Read variable names from .env.example; never print secret values. If a value
is missing, leave a clearly marked TODO for me. Never invent one.

README.md: keep the existing structure. In "Hedera integration" and "ENS
integration", list every service used, the file path that uses it, and a live
HashScan or ENS app link as evidence. Revenue counts only accounts not in
OUR_ACCOUNTS. Copy limitations from §14 with real pilot numbers.

docs/SUBMISSION.md: draft text for the ETHGlobal form: project name, a one-line
description under 100 characters, full description, "how it's made", and for each
partner prize (Hedera, ENS) a "how we used it" paragraph plus honest feedback on
their docs and tools.

Then check every link in README.md resolves and list any that do not.

Gate: I have read both files and every TODO is filled.
__SL_EOF__

write_file .agent/workflows/repair.md <<'__SL_EOF__'
---
description: Repair prompts for drift or failing tests
---
Use one of these instead of rewriting a phase.

A. Stop. Re-read section X.Y of docs/ARCHITECTURE.md. Compare it to the code you
just wrote. List every difference. Fix only those differences and rerun the tests.
Show the output.

B. You used a value that is not in docs/ARCHITECTURE.md or docs/VERIFIED.md.
Remove it. If you need it, tell me exactly what it is and where I should get it.

C. Show me the failing test output in full, then explain the root cause before
changing anything. Do not modify the test to make it pass unless the test itself
is wrong, and if you think it is, explain why first.
__SL_EOF__

# ---------------------------------------------------------------------------
# Supporting docs
# ---------------------------------------------------------------------------
write_file docs/VERIFIED.md <<'__SL_EOF__'
# Verified facts

Every external fact the code depends on, with source URL, date checked and
confidence. Filled in during Phase 2. Anything not listed here must not be used.
__SL_EOF__

write_file docs/HUMAN_TASKS.md <<'__SL_EOF__'
# Human tasks (do these yourself, never through the agent)

1. [ ] Confirm the build-window deadline on the event page or Discord. Fill it into
       section 0 of docs/ARCHITECTURE.md and commit.
2. [ ] Read the Hedera and ENS prize track rules; paste them to the agent in Phase 2.
3. [ ] Create Hedera testnet accounts (shop, buyer, forecast, market, arbiter, and
       three keys for the treasury threshold). Fund with testnet HBAR; get testnet
       USDC from Circle's faucet. Put IDs and keys in .env only.
4. [ ] Register the ENS parent name on Sepolia. Put it in ENS_PARENT_NAME.
5. [ ] Recruit 1-3 real kirana shops. Visit or call, capture licence and UPI ID,
       approve them in the app.
6. [ ] Recruit outside counterparties (other teams, friends, Discord) to buy on
       Hedera and pay for forecasts. List our own accounts in OUR_ACCOUNTS.
7. [ ] Have a second person review docs/ESCROW_REVIEW.md before Phase 6 is passed.
8. [ ] Record the demo video from live HashScan and ENS data.
9. [ ] Submit at least one hour before the deadline. Select Hedera and ENS.
__SL_EOF__

write_file AI_ATTRIBUTION.md <<'__SL_EOF__'
# AI usage disclosure

Antigravity (Gemini Hydrogen and a stronger model for planning, escrow, agents and
ENS) was used for code generation. Every change was reviewed by the team before commit.

| Phase | Files generated | Model | Reviewed by |
|---|---|---|---|
__SL_EOF__

write_file README.md <<'__SL_EOF__'
# ShelfLife

AI agents that clear near-expiry stock from neighbourhood kirana shops before it goes to waste.

Built from scratch at **ETHGlobal Agentic Markets** (Classic track) · Hedera testnet · ENS on Sepolia

**Demo video:** TODO · **Live demo:** TODO · **Public ledger dashboard:** TODO

## The problem

## How it works

## Hedera integration (prize track: Most Profitable Agent)

| What | Hedera service | Code | Live proof |
|---|---|---|---|
| Sales, orders, fees, costs, agent decisions | HCS topics | packages/hedera/ | TODO HashScan topic links |
| Buyer protection on the Hedera rail | Escrow accounts on 2-of-3 threshold keys | packages/escrow/ | TODO release and refund transactions |
| Platform fee | Atomic multi-party transfer to the treasury | packages/escrow/ | TODO |
| Forecasts paid per call | x402 + HBAR/USDC transfers | apps/api/ | TODO |
| Treasury | Threshold key account | packages/hedera/ | TODO |

Revenue from outside counterparties: TODO exact figure and how it was verified.

## ENS integration

| What | Code | Live proof |
|---|---|---|
| Shop subnames (ENSv2, Sepolia) | packages/ens/ | TODO ENS app links |
| Text records updated from live sales, citing HCS sequence numbers | packages/ens/ | TODO |

## Payments in India

Households pay the shop directly by UPI. ShelfLife never holds INR and records each
sale on HCS with a hashed reference.

## Architecture

See docs/ARCHITECTURE.md.

## Run it locally

## Pilot numbers (exact, not extrapolated)

## Limitations

See section 14 of docs/ARCHITECTURE.md. TODO copy with real numbers.

## AI usage

See AI_ATTRIBUTION.md.

## Team
__SL_EOF__

write_file .env.example <<'__SL_EOF__'
# Names only. Never commit real values.

# Database
DATABASE_URL=

# Hedera (testnet)
HEDERA_NETWORK=
MIRROR_NODE_URL=
SHOP_AGENT_ACCOUNT_ID=
SHOP_AGENT_PRIVATE_KEY=
BUYER_AGENT_ACCOUNT_ID=
BUYER_AGENT_PRIVATE_KEY=
FORECAST_AGENT_ACCOUNT_ID=
FORECAST_AGENT_PRIVATE_KEY=
MARKET_AGENT_ACCOUNT_ID=
MARKET_AGENT_PRIVATE_KEY=
ARBITER_ACCOUNT_ID=
ARBITER_PRIVATE_KEY=
TREASURY_ACCOUNT_ID=
TREASURY_KEY_1=
TREASURY_KEY_2=
TREASURY_KEY_3=
USDC_TOKEN_ID=
HCS_TOPIC_SALES=
HCS_TOPIC_ORDERS=
HCS_TOPIC_FEES=
HCS_TOPIC_COSTS=
HCS_TOPIC_FORECAST_CALLS=
HCS_TOPIC_AGENT_DECISIONS=
HCS_SUBMIT_KEY=

# Limits
MAX_FEE_BPS=
PER_ORDER_MAX=
ESCROW_PAUSED=
OUR_ACCOUNTS=

# ENS (Sepolia)
SEPOLIA_RPC_URL=
ENS_PARENT_NAME=
ENS_OWNER_PRIVATE_KEY=

# LLM
LLM_PROVIDER=
LLM_API_KEY=
__SL_EOF__

write_file .gitignore <<'__SL_EOF__'
node_modules/
.env
.env.*
!.env.example
dist/
build/
.next/
coverage/
*.log
.DS_Store
uploads/
__SL_EOF__

write_file .githooks/pre-commit <<'__SL_EOF__'
#!/usr/bin/env sh
# Blocks commits that contain .env files or key-shaped strings.

if git diff --cached --name-only | grep -E '(^|/)\.env' | grep -v '\.env\.example$' >/dev/null; then
  echo "pre-commit: refusing to commit a .env file"
  exit 1
fi

if command -v gitleaks >/dev/null 2>&1; then
  gitleaks protect --staged --redact >/dev/null 2>&1 || gitleaks git --staged --redact || {
    echo "pre-commit: gitleaks found a possible secret"
    exit 1
  }
fi

if git diff --cached -U0 | grep -E '^\+' | grep -iE '(-----BEGIN [A-Z ]*PRIVATE KEY|302[e]020100300506032b657004220420|303[0]020100300706052b8104000a04220420|(private|secret|key)[^\n]{0,20}(0x)?[a-fA-F0-9]{64})' >/dev/null; then
  echo "pre-commit: possible private key in staged changes"
  exit 1
fi

exit 0
__SL_EOF__
chmod +x .githooks/pre-commit

# LICENSE (MIT) with current year and git user
if [ ! -e LICENSE ]; then
  YEAR="$(date +%Y)"
  HOLDER="$(git config user.name)"
  cat > LICENSE <<__SL_LIC__
MIT License

Copyright (c) ${YEAR} ${HOLDER}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
__SL_LIC__
  echo "wrote LICENSE"
fi

# Antigravity workspace rules: same content as AGENTS.md
mkdir -p .agent/rules
[ -e .agent/rules/shelflife.md ] || cp AGENTS.md .agent/rules/shelflife.md

# ---------------------------------------------------------------------------
# Git: init, hook, first commit, push
# ---------------------------------------------------------------------------
if [ ! -d .git ]; then
  git init -b main >/dev/null 2>&1 || { git init >/dev/null; git checkout -b main >/dev/null 2>&1 || true; }
fi
git config core.hooksPath .githooks

git add -A
if git diff --cached --quiet; then
  echo "Nothing new to commit."
else
  git commit -m "phase-0: architecture, project rules, workflows, readme skeleton (§0-§17)"
fi

if git remote get-url origin >/dev/null 2>&1; then
  git push -u origin main
elif command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  gh repo create "$REPO_NAME" --public --source=. --remote=origin --push
else
  echo ""
  echo "No remote yet. Create an EMPTY public repo named $REPO_NAME on GitHub, then run:"
  echo "  git remote add origin https://github.com/<your-username>/$REPO_NAME.git"
  echo "  git push -u origin main"
fi

echo ""
echo "Done. Next: docs/HUMAN_TASKS.md task 1 (confirm the deadline), then run /p01-scaffold in Antigravity."