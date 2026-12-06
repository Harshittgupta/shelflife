# Verified facts

Every external fact the code depends on, with source URL, date checked and
confidence. Filled in during Phase 2. Anything not listed here must not be used.

---

## 1. ETHGlobal Agentic Markets — Partner Prize Rules

- **Date checked:** 2026-12-05
- **Source:** ETHGlobal Agentic Markets prizes page (pasted by user)
- **Confidence:** High (verbatim event prize rules; target tracks for ShelfLife per `docs/ARCHITECTURE.md` §0 are **Hedera — Most Profitable Agent** and **ENS — Best Integration of AI Agents with ENSv2**, Classic / Start Fresh track)

### 1.1 Hedera ($15,000 total) — Target track: Most Profitable Agent

- **Prize pool:** $7,000 (1st: $4,000, 2nd: $2,000, 3rd: $1,000)
- **Qualification requirements:**
  1. An agent with its own Hedera account that both earns and spends (must receive at least one payment for work done and pay for at least one of its own inputs).
  2. A revenue and cost ledger covering the demo period, with transactions viewable on HashScan.
  3. Revenue must come from counterparties other than the builder (payments from own wallets do not count).
  4. Public GitHub repo with a README covering setup, architecture, and the economic model.
  5. Demo video of 5 minutes or less showing the agent earning and spending.
- **Extra points:**
  - Running on mainnet with real revenue, however small
  - Earning from other teams' agents during the hackathon
  - Revenue and cost ledger published on HCS
  - Discoverable by other agents through UCP or a directory
  - On-chain agent identity using ERC-8004 or HCS-14
- **Other Hedera tracks at this event (for reference):**
  - **Built on Hedera ($1,000, Continuity Track only):** Split evenly between qualifying projects; requires an existing Hedera project with substantive new work, diff/commit history, and <=5 min demo video. *(Not applicable to Classic / Start Fresh.)*
  - **Smartest DeFi Agent ($7,000 — 1st: $4,000, 2nd: $2,000, 3rd: $1,000):** AI agent that decides on and executes at least one DeFi action on Hedera testnet or mainnet (e.g., trade, order, deposit, repayment, vote); public GitHub repo + README + <=5 min demo video. Extra points for live data, guardrails, HCS audit trail, multi-agent coordination, x402 payments, ERC-8004/HCS-14 identity.
- **Official links & resources listed:**
  - Hedera site & X: https://hedera.com/ | https://x.com/hedera
  - Hedera docs: https://docs.hedera.com/
  - Hedera Discord: https://hedera.com/discord
  - Hedera developer tooling & start building: https://hedera.com/developer-tooling/ | https://hedera.com/start-building/
  - Hedera code snippets & repos: https://github.com/hedera-dev/hedera-code-snippets | https://docs.hedera.com/solutions/tools/code-repo
  - Scaffold HBAR starter templates: https://docs.hedera.com/solutions/tools/scaffold-hbar
  - Hedera Skills: https://github.com/hedera-dev/hedera-skills
  - Hedera Agent Kit: https://github.com/hashgraph/hedera-agent-kit-js
  - Blocky402 facilitator: https://blocky402.com/

### 1.2 ENS ($5,000) — Target track: Best Integration of AI Agents with ENSv2

- **Prize pool:** $5,000 (1st: $2,000, 2nd: $1,500, 3rd: $1,000, 4th: $500)
- **Qualification requirements:**
  1. It must be obvious how ENS improves the agent's identity or discoverability (not a cosmetic add-on).
  2. Agents' names must be registered on **Sepolia or Mainnet** and resolve (bonus points for Mainnet).
  3. Demo must be functional (no hard-coded values).
  4. **Must submit a link to a working live demo** (a video alone will not qualify).
- **Directions highlighted:** Agent fleet as a subtree of a namespace, Enhanced Access Control delegating editing of specific records, publishing capabilities/reachability over MCP or A2A, linking name to an onchain agent registry, listing operated accounts with signed consent, and declaring preferred payment assets and chains.
- **Official links & resources listed:**
  - ENS site & X: https://ens.domains | https://x.com/ensdomains
  - ENSv2 docs: https://docs.ens.domains/ensv2/overview
  - ENSIP-25 (AI Agent Registry ENS Name Verification): https://docs.ens.domains/ensip/25
  - ENSIP-26 (Agent Text Records): https://docs.ens.domains/ensip/26
  - ENSIP-28 (ENS Name Owned Accounts): https://docs.ens.domains/ensip/28
  - ENSIP-31 (Payment Preferences): https://docs.ens.domains/ensip/31
  - Agent-native CLI: https://github.com/ensdomains/ens-cli
  - Building with AI: https://docs.ens.domains/building-with-ai/

### 1.3 Other Event Partner Tracks (Reference Only)

- **Uniswap Foundation ($5,000):**
  - *Build with Uniswap ($3,000 — $1,500 / $1,000 / $500)* and *Build with Uniswap Continuity Track ($2,000 — $1,000 / $1,000)*.
  - Requires public open-source GitHub repo, `FEEDBACK.md`, submission to https://developers.uniswap.org/hackathon-feedback linking `FEEDBACK.md`, and README pointing to relevant contracts/lines.
  - Links: https://www.uniswapfoundation.org/build | https://x.com/UniswapFND
- **ParticleCS — Bloxchain Protocol ($1,750 — $1,000 / $500 / $250):**
  - *Best Governed Agentic App with Bloxchain Protocol*: build with `@bloxchain/contracts` and `@bloxchain/sdk` using current official deployment addresses, deploy >=1 governed Account, public GitHub repo + 2–4 min demo video showing allowed & rejected onchain actions, root `FEEDBACK.md`, and complete https://forms.gle/DKkTisEkeEeh7nay7.
  - Links: https://particlecs.com/ | https://x.com/particle_cs
- **Tachi ($1,750 — $1,000 / $500 / $250):**
  - *Best Agentic App on Bitcoin with Tachi*: deploy Solidity smart contract on Tachi Bitcoin Signet, public repo + short demo video, contract addresses + links on `signet.tachibtcscan.com`, README autonomous/Tachi/offchain breakdown, and short security note.
  - Links: https://tachibtc.com/ | https://docs.tachibtc.com/evm | https://www.npmjs.com/org/tachibtc | https://faucet.tachibtc.com/signet | https://signet.tachibtcscan.com/


---

## 2. Hedera Escrow Primitives (SDK, Threshold Keys, Atomicity, Auto-Associations, Deletion)

- **Question:** What JavaScript SDK package should be used, and how do 2-of-3 threshold keys (`KeyList`), multi-party atomic `TransferTransaction`, `maxAutomaticTokenAssociations`, and `AccountDeleteTransaction` work on Hedera?
- **Answer:**
  - **JavaScript SDK:** Official Hedera docs instruct new JS/TS code to import from `@hiero-ledger/sdk` (replacing `@hashgraph/sdk`).
  - **2-of-3 Threshold keys:** `KeyList` accepts Ed25519 or ECDSA public keys and a threshold `N` of `M` (e.g., 2 of 3). Any transaction requiring the account's key fails with `INVALID_SIGNATURE` unless at least `N` keys sign.
  - **Atomicity of `TransferTransaction`:** A single `TransferTransaction` can debit/credit HBAR and HTS fungible tokens across multiple accounts atomically (all legs succeed or none do; net HBAR adjustments must sum to zero, and every debited account's threshold key must sign).
  - **`maxAutomaticTokenAssociations`:** Configurable on `AccountCreateTransaction` (and updatable later). `0` disables auto-association; a positive integer up to `5000` (or `-1` for unlimited auto-associations) lets the account automatically associate upon receiving HTS tokens like USDC without a separate `TokenAssociateTransaction`. Setting `0` on `AccountCreateTransaction` plus explicitly associating only USDC `0.0.429274` ensures transfers of any other HTS token fail with `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`.
  - **`TokenAssociateTransaction` signature requirements:** Associating token(s) to an account via `TokenAssociateTransaction` (`setAccountId()`, `setTokenIds([...])`) requires: (1) the key of the account being associated (for our 2-of-3 escrow `KeyList`, any 2 of `shop`, `buyer`, `arbiter`), and (2) the transaction fee payer account key (`market` when `market` pays the fee). Errors: `TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT` if repeated, `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT` if a different unassociated token is sent.
  - **`AccountDeleteTransaction`:** Deletes an account and sends leftover HBAR to the beneficiary specified with `setTransferAccountId()`, signed by the deleted account's key (missing beneficiary causes `ACCOUNT_ID_DOES_NOT_EXIST`). Before deletion/dissociation, HTS token balances must be zero (`TRANSACTION_REQUIRES_ZERO_TOKEN_BALANCES`), so all USDC must be transferred out first.
  - **Official Fee Schedule (`CryptoCreate`, `TokenAssociate`, `CryptoTransfer`):**
    - `CryptoCreate` (`AccountCreateTransaction`): **`$0.05` USD**
    - `TokenAssociate` (`TokenAssociateTransaction`): **`$0.05` USD**
    - `CryptoTransfer` (base single-signature HBAR transfer): **`$0.0001` USD** (`$0.002` USD with custom fees)
    - Combined fixed escrow setup cost per Rail B order (`AccountCreateTransaction` + explicit `TokenAssociateTransaction` for USDC): **`$0.10` USD** (plus transfer settlement fee).
  - **Balance lookup deprecation:** `AccountBalanceQuery` stopped working in consensus node release `v0.77`; query balances via the Mirror Node REST API (`/api/v1/balances` or `/api/v1/accounts/{id}`).
- **Source URLs:**
  - https://docs.hedera.com/native/keys/threshold-key.md
  - https://docs.hedera.com/native/keys/key-list.md
  - https://docs.hedera.com/native/transactions/multisig.md
  - https://docs.hedera.com/native/accounts/transfer.md
  - https://docs.hedera.com/native/tokens/transfer.md
  - https://docs.hedera.com/native/tokens/associate.md
  - https://docs.hedera.com/native/tokens/atomic-swaps.md
  - https://docs.hedera.com/native/accounts/delete.md
  - https://docs.hedera.com/learn/core-concepts/accounts/account-properties.md
  - https://docs.hedera.com/native/tokens/get-balance.md
  - https://docs.hedera.com/networks/fees.md
- **Date checked:** 2026-12-05
- **Confidence:** High

---

## 3. Testnet USDC Token ID on Hedera

- **Question:** What is the official Circle-issued USDC token ID on Hedera testnet?
- **Answer:** Circle's official USDC contract addresses documentation lists Hedera Testnet USDC as **`0.0.429274`** (and Hedera Mainnet USDC as `0.0.456858`), using 6 decimal base units (1 USDC = `1,000,000` units).
- **Source URLs:**
  - https://developers.circle.com/stablecoins/usdc-contract-addresses
- **Date checked:** 2026-12-05
- **Confidence:** High

---

## 4. x402 on Hedera & External x402 Service

- **Question:** What facilitator, supported assets, and SDK exist for x402 on Hedera testnet, and is there a verified external x402 endpoint the market agent can pay for an input?
- **Answer:**
  - **Facilitator:** Blocky402 operates an open-access, free testnet facilitator at `https://api.testnet.blocky402.com` (`GET /supported`, `POST /verify`, `POST /settle`). Querying `/supported` live confirms `x402Version: 2`, `scheme: "exact"`, `network: "hedera:testnet"`, `feePayer: "0.0.7162784"`, and `assetTransferMethods: ["cryptoTransfer", "transferExecutor"]`.
  - **Supported assets & SDK:** `@x402/hedera` (`ExactHederaScheme`, `createClientHederaSigner`) together with `@x402/fetch` and `@x402/core/client` support `hedera:testnet` payments in HBAR (`0.0.0`, in tinybars) and HTS fungible tokens such as testnet USDC (`0.0.429274`, 6 decimals). Direct Mirror Node verification remains the fallback if the hosted facilitator is unreachable.
  - **External x402 service for market agent input:** **UNRESOLVED (Owner: Project Lead)** — Official Hedera and Blocky402 docs show PoC/example repos (`hedera-dev/x402-inference-pay-per-request-poc`) but do not list a persistent, third-party public Hedera testnet x402 endpoint owned by an outside counterparty.
  - **Resolution / Design Decision:** Owner is sourcing another team's endpoint via Discord. Until configured, the market agent treats an external x402 purchase as a pluggable input configured via environment variables (`MARKET_X402_INPUT_URL`, `MARKET_X402_MAX_USDC_UNITS`), and its response must actually be used in a controller decision (not just paid for). Network fees and escrow account creation remain logged to `costs` on HCS, and are not counted as "inputs" in the README.
- **Source URLs:**
  - https://api.testnet.blocky402.com/supported
  - https://blocky402.com/
  - https://www.npmjs.com/package/@x402/hedera
  - https://github.com/hedera-dev/x402-inference-pay-per-request-poc
- **Date checked:** 2026-12-05
- **Confidence:** High for facilitator/SDK/assets; **UNRESOLVED** for third-party external x402 endpoint URL

---

## 5. HCS Limits, Submit Keys, Mirror Node REST Endpoints & HCS-14

- **Question:** What are the HCS message size limit, topic submit key rules, Mirror Node REST endpoints (topic messages, account transactions, transaction lookup, network exchange rate), and HCS-14 agent identity specs?
- **Answer:**
  - **HCS message size limit:** Individual HCS messages / chunks are limited to **1024 bytes (1 KB)**. The SDK splits larger payloads into up to 20 chunks by default (`setMaxChunks`, `setChunkSize`), but ShelfLife keeps single HCS messages under 1024 bytes and stores oversized payloads in Postgres `ledger_payloads (hash, json)` (`§4.7`, `§4.14`).
  - **Submit keys:** `TopicCreateTransaction` accepts `setSubmitKey(...)`. When set, every `TopicMessageSubmitTransaction` to that topic must be signed by that submit key.
  - **Mirror Node REST API (Hedera testnet base URL `https://testnet.mirrornode.hedera.com`):**
    - Topic messages: `GET /api/v1/topics/{topicId}/messages` (also `/api/v1/topics/{topicId}/messages/{sequenceNumber}` and `/api/v1/topics/messages/{timestamp}`).
    - Account transactions: `GET /api/v1/transactions?account.id=0.0.X` (official Mirror Nodes bound unbounded queries to a recent rolling window unless `timestamp=` filters are supplied) and `GET /api/v1/balances?account.id=0.0.X` / `GET /api/v1/accounts/{id}`.
    - Transaction lookup: `GET /api/v1/transactions/{transactionId}` using hyphenated format `shard.realm.num-seconds-nanoseconds` (e.g. `0.0.9401-1598924675-825250000`).
    - Network exchange rate: `GET /api/v1/network/exchangerate` (verified live on `testnet.mirrornode.hedera.com`), returning `current_rate` and `next_rate` with `cent_equivalent`, `hbar_equivalent`, and `expiration_time` (`1 HBAR = cent_equivalent / hbar_equivalent` USD cents).
  - **HCS-14 (optional extra points):** Universal Agent ID (UAID) standard stewarded by Hiero / Hashgraph Online (`hol.org`), wrapping W3C DIDs (`uaid:did:...`) or deterministic SHA-384 Base58 AIDs (`uaid:aid:...;registry=hol;proto=...`) with routing metadata across Hedera (`hedera:testnet:0.0.x`), A2A, and MCP.
- **Source URLs:**
  - https://docs.hedera.com/native/consensus/submit-message.md
  - https://docs.hedera.com/native/consensus/create-topic.md
  - https://docs.hedera.com/native/tutorials/consensus/private-topic.md
  - https://docs.hedera.com/reference/rest-api/index.md
  - https://docs.hedera.com/api-reference/topics/list-topic-messages-by-id.md
  - https://docs.hedera.com/api-reference/topics/get-topic-message-by-id-and-sequence-number.md
  - https://docs.hedera.com/api-reference/transactions/list-transactions.md
  - https://docs.hedera.com/api-reference/transactions/get-transaction-by-id.md
  - https://docs.hedera.com/api-reference/network/get-the-network-exchange-rate-to-estimate-costs.md
  - https://testnet.mirrornode.hedera.com/api/v1/network/exchangerate
  - https://hol.org
- **Date checked:** 2026-12-05
- **Confidence:** High

---

## 6. ENSv2 on Sepolia, ENSIP-25/26/28/31 & Hedera Coin Type

- **Question:** Are ENSv2 contracts live on Sepolia for subnames and text records, how do ENSIP-25, ENSIP-26, ENSIP-28, and ENSIP-31 format records, and what is the SLIP-0044 coin type for Hedera?
- **Answer:**
  - **ENSv2 on Sepolia (`chainId: 11155111`):** Live and active (`sepolia.app.ens.domains`, `sepolia.explorer.ens.domains`). Official Sepolia deployment addresses in `ensdomains/contracts-v2` (deployed `2026-06-29T05:35:12.452Z`):
    - `UpgradableUniversalResolverProxy`: `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`
    - `UniversalResolverV2`: `0x85edf8b6b7d4211e2b07aa687506b746357b92cf`
    - `ETHRegistry`: `0x67b728a792e789a8978b30cf1b3b641f19354b43`
    - `ETHRegistrar`: `0xa4449a0dd2b83007553d9b1d28b583a46a805a30`
    - `RootRegistry`: `0x11b5bfbe9078d826b1edbdd1cfc12f5828d9f50c`
    - `VerifiableFactory`: `0x118bc31a50d559f7015a8da26d54b3b030cdb70f`
    - `PublicResolverV2`: `0xd25f66dd4ff61486c2c5c1e6201a23576698d3df`
  - **Subnames & Resolver ABI:** ENSv2 uses `PermissionedRegistry` (`ERC1155Singleton` + Enhanced Access Control) and dynamically deployed per-name/account `PermissionedResolver` proxies (or a shared resolver like `PublicResolverV2`). Native `PermissionedResolver` setters accept **DNS-encoded names (`bytes`)** (`setText(bytes,string,string)`, `setAddress(bytes,uint256,bytes)`) rather than `bytes32` namehash, and reads go through `UniversalResolver` / ENSIP-10 `resolve(bytes,bytes)`. `ensdomains/ens-cli` is marked an experimental preview (writes unsigned `{to, data, value}` calldata using `viem`), so ShelfLife uses `viem` directly against the Sepolia ENSv2 contracts.
  - **Hedera coin type (SLIP-0044 / ENSIP-9):** **`3030`** (`HBAR`, `Hedera HBAR`).
  - **ENSIP-25 / 26 / 28 / 31:**
    - **ENSIP-25:** Text key `agent-registration[<erc7930-registry>][<agentId>]` set to `"1"` (or non-empty) verifying an on-chain AI agent registry entry. *(ERC-8004 is out of scope for now; ENSIP-25 records are optional and added only if a registry entry exists later.)*
    - **ENSIP-26:** Text keys `agent-context` (agent description/metadata) and `agent-endpoint[<protocol>]` (e.g., `mcp`, `a2a`, URL value).
    - **ENSIP-28:** ENSIP-24 data record `account[<erc7930-chain-id>][<index>]` paired with an EIP-712 consent signature from the listed account.
    - **ENSIP-31:** ENSIP-24 data record `payment-preference` containing concatenated ERC-7930 interoperable asset/chain entries in preference order.
  - **Human dependency (Owner: Project Lead):** Parent domain `ENS_PARENT_NAME` will be registered on Sepolia ENSv2 (`docs/HUMAN_TASKS.md` task 4), with subregistry/resolver setup confirmed.
- **Source URLs:**
  - https://docs.ens.domains/learn/deployments
  - https://github.com/ensdomains/contracts-v2/tree/main/contracts/deployments/sepolia
  - https://docs.ens.domains/ensv2/overview
  - https://docs.ens.domains/ensv2/subnames
  - https://docs.ens.domains/ensv2/permissioned-registry
  - https://docs.ens.domains/ensip/9
  - https://docs.ens.domains/ensip/25
  - https://docs.ens.domains/ensip/26
  - https://docs.ens.domains/ensip/28
  - https://docs.ens.domains/ensip/31
  - https://github.com/ensdomains/ens-cli
  - https://github.com/satoshilabs/slips/blob/master/slip-0044.md
- **Date checked:** 2026-12-05
- **Confidence:** High for Sepolia ENSv2 deployments, coin type `3030`, and ENSIP key formats; note `PermissionedResolver` vs `PublicResolverV2` exact ABI for the registered `ENS_PARENT_NAME` should be verified against the deployed parent's resolver in Phase 12 once task 4 (`ENS_PARENT_NAME`) is complete.

---

## 7. UPI Payment Link Parameters (`upi://pay`)

- **Question:** What are the rules and formats for `pa`, `pn`, `am`, `cu`, `tr`, and `tn` in `upi://pay` deep links under the NPCI UPI Linking Specification?
- **Answer:**
  - URI scheme: `upi://pay?...` with URL-encoded query parameters:
    - `pa` (Payee Address / VPA): **Required**. Target UPI ID (e.g., `shop@bank`).
    - `pn` (Payee Name): URL-encoded payee/shop display name.
    - `am` (Amount): Decimal INR string with up to 2 decimal places (converted from integer paise as `(paise / 100).toFixed(2)` using integer math, no floats); locks amount in most UPI apps.
    - `cu` (Currency): Must be **`INR`**.
    - `tr` (Transaction Reference ID): Merchant/order reference string used to reconcile payments against an order (`orderId`).
    - `tn` (Transaction Note): Short URL-encoded memo shown to payer and payee (kept `<= 50` characters).
  - Note: Cryptographic `sign` is only for enterprise/verified merchant flows; direct shop VPA links omit `sign` and rely on manual shop payment confirmation (`§4.6` Rail A).
- **Source URLs:**
  - Web search summaries referencing NPCI UPI Linking Specification (primary NPCI PDF was not directly fetched in this session; see **UNRESOLVED / Action** below).
- **Date checked:** 2026-12-05
- **Confidence:** Medium (**UNRESOLVED** for primary NPCI PDF verification; **Owner: Project Lead** — will verify a generated `upi://pay` QR/link on an Indian UPI app with the first recruited real shop per `docs/HUMAN_TASKS.md` task 5 / Phase 9).


---

## 8. Testnet HCS Bootstrap Verification Notes (`0.0.11748088`)

- **Date checked:** 2026-12-05
- **Topic `0.0.11748088` (`costs`):** Sequence numbers `1` and `2` are `hcs_relay_smoke_check` verification messages published during Phase 5 (`p07-hedera-hcs`) with **no monetary amounts**.

---

## 9. Live Hedera Testnet Escrow Verification Orders (HBAR Test Orders — Step 7, Part c)

Executed on `2026-12-05` via `pnpm hedera:escrow-verify --asset=HBAR` from buyer `0.0.11747967` (`0.5 HBAR` = `50,000,000` tinybars per order). Each escrow account was created with a 2-of-3 threshold `KeyList` (`shop` `0.0.11747966`, `buyer` `0.0.11747967`, `arbiter` `0.0.11747971`), `maxAutomaticTokenAssociations = 0`, and explicit `TokenAssociateTransaction` for testnet USDC (`0.0.429274`) signed by `market` + `shop` + `arbiter`.

### HBAR Test Order 1 (`Created -> Funded -> Claimed -> Confirmed -> Released`)

- **Escrow Account:** [`0.0.11750040`](https://hashscan.io/testnet/account/0.0.11750040)
- **Account Create:** `0.0.11747969@1796496048.894827520` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796496048-894827520)
- **USDC Association (`0.0.429274`):** `0.0.11747969@1796496063.296170355` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796496063-296170355)
- **Buyer Funding (`50,000,000` tinybars):** `0.0.11747967@1796496066.484559893` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747967-1796496066-484559893)
- **Atomic Release (`49,000,000` tinybars to shop + `1,000,000` fee to market `0.0.11747969`):** `0.0.11747969@1796496086.232643609` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796496086-232643609)
- **Mirror Node Check:** `moneyIn = 50000000`, `moneyOut = 50000000`, `moneyHeld = 0` (`moneyIn === moneyOut + moneyHeld`, ending balance `0`).

### HBAR Test Order 2 (`Created -> Funded -> Deadline Passes -> Expired -> Refunded`)

- **Escrow Account:** [`0.0.11750047`](https://hashscan.io/testnet/account/0.0.11750047)
- **Account Create:** `0.0.11747969@1796496097.528898140` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796496097-528898140)
- **USDC Association (`0.0.429274`):** `0.0.11747969@1796496103.441391913` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796496103-441391913)
- **Buyer Funding (`50,000,000` tinybars):** `0.0.11747967@1796496105.785781028` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747967-1796496105-785781028)
- **Deadline Refund (`50,000,000` tinybars back to buyer `0.0.11747967`):** `0.0.11747969@1796496121.433517383` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796496121-433517383)
- **Mirror Node Check:** `moneyIn = 50000000`, `moneyOut = 50000000`, `moneyHeld = 0` (`moneyIn === moneyOut + moneyHeld`, ending balance `0`).

### HCS System Check & Pending USDC Live Run Note

- **HCS `system_check` (`0.0.11748083`, `seq 1`, excluded from revenue totals):** `0.0.11747969@1796496128.769949702` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796496128-769949702)
- **UNRESOLVED / Follow-up:** Because Circle's testnet faucet had not yet delivered `0.0.429274` USDC to buyer `0.0.11747967`, the live **USDC settlement path** (explicit USDC association + funded USDC release/refund) still requires one live execution (`pnpm hedera:escrow-verify`) once testnet USDC arrives on `0.0.11747967`.
- **Exclusion rule:** Any HCS record with `type: "system_check"` or `event: "hcs_relay_smoke_check"` is strictly excluded from all revenue/cost totals, dashboard aggregates, treasury calculations, and README figures (`isCountedLedgerRecord` / `summarizeRevenueAndCosts` in `packages/hedera/src/records.ts`).

---

## 10. External Shopper x402 Service (Hedera Testnet Double-Charge Audit)

- **Endpoint URL:** `GET https://shopper-service-xi.vercel.app/test?url=<encoded /quote URL>`
- **Pay-To Account:** `0.0.11727234` (Hedera testnet; external counterparty — **not** in `OUR_ACCOUNTS`, so incoming payments from `0.0.11727234` count as outside revenue)
- **Protocol & Price:** `x402Version: 2`, `scheme: "exact"`, `network: "hedera:testnet"`, `1 HBAR` (`100,000,000` tinybars, `asset: "0.0.0"`) per test, settled through the shopper service's own facilitator (client built with `@x402/fetch` + `@x402/core/client` + `@x402/hedera`).
- **Signer Guardrail:** `0.0.11727234` is allow-listed in `HederaSigner` **only for HBAR (`0.0.0`)** with a strict **per-call cap of `1 HBAR` (`100,000,000` tinybars)**.
- **Date recorded:** 2026-12-06 (live execution completed against `https://shelflife-w5uc.onrender.com`; see §12).

---

## 11. Blocky402 `/supported` HBAR Check & Mirror Node Exchange Rate for `QUOTE_PRICE_TINYBARS`

- **Date checked:** 2026-12-06
- **Blocky402 `/supported` (`https://api.testnet.blocky402.com/supported`):**
  - Confirmed `kinds` entry: `x402Version: 2`, `scheme: "exact"`, `network: "hedera:testnet"`, `extra.feePayer: "0.0.7162784"`, `extra.assetTransferMethods: ["cryptoTransfer", "transferExecutor"]`, `extra.executors: ["0.0.11141171", "0.0.11223704", "0.0.11426068", "0.0.11712913"]`.
  - Blocky402 `exact` on `hedera:testnet` supports native HBAR (`0.0.0`, tinybars) via `cryptoTransfer` alongside HTS USDC (`0.0.429274`).
- **Mirror Node exchange rate (`https://testnet.mirrornode.hedera.com/api/v1/network/exchangerate`):**
  - `current_rate`: `cent_equivalent: 159707`, `hbar_equivalent: 30000`, `expiration_time: 1796526000` (`1 HBAR = 5.323567 USD cents = $0.053236 USD`).
  - Target `$0.05 USD` (`5` USD cents): `round(5 * 10^8 * 30000 / 159707) = 93,921,995 tinybars` (`~94,000,000` tinybars = `0.94 HBAR`).
  - `QUOTE_PRICE_TINYBARS` defaults/is configured to `94000000` (`94_000_000n` tinybars) and `apps/api/src/main.ts` converts live from `/api/v1/network/exchangerate` (`usdCentsToTinybars(5, rate)`) when `QUOTE_PRICE_TINYBARS` is unset.

---

## 12. Live Render Deployment, Self-Test & Shopper Audit Transactions

- **Date verified:** 2026-12-06
- **Live Render URL:** `https://shelflife-w5uc.onrender.com`
  - `GET /health` -> `200 OK` (`{"ok":true,"service":"shelflife-api","network":"testnet"}`)
- **Internal HBAR x402 Self-Test (`pnpm x402:self-test https://shelflife-w5uc.onrender.com`):**
  - Target: `GET https://shelflife-w5uc.onrender.com/quote?listPricePaise=10000&category=staples&dateType=best_before&expiryDate=2026-12-09` -> `200 OK`
  - Payer: `0.0.11747967` (`BUYER_AGENT_ACCOUNT_ID`, in `OUR_ACCOUNTS` -> tagged `isInternal: true` and excluded from revenue) -> paid `94,000,000` tinybars (`0.94 HBAR`) to `0.0.11747969`, feePayer `0.0.7162784`
  - Transaction: `0.0.7162784-1796533847-680819947` — [HashScan](https://hashscan.io/testnet/transaction/0.0.7162784-1796533847-680819947)
- **Live External Shopper Audit (`https://shopper-service-xi.vercel.app/test`):**
  - Market agent `0.0.11747969` paid `100,000,000` tinybars (`1 HBAR`) to `0.0.11727234`: `0.0.11727236-1796534320-953428010` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11727236-1796534320-953428010)
  - Shopper test probes to Render `/quote`: `0.0.7162784-1796534319-704760694` & `0.0.7162784-1796534328-293482587`
  - Verdict: `doubleChargeDetected: false`, `outcome: "keep_x402_sales_open"` (`salesPaused: false`)
  - HCS `agent-decisions` record (`0.0.11748090`, sequence `1`): `0.0.11747969-1796534453-795212537` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796534453-795212537)
