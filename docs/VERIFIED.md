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
  - **ENSv2 on Sepolia (`chainId: 11155111`, re-verified `2026-12-06`):** Sepolia ENSv2 was redeployed since our initial `2026-12-05` lookup. Live addresses confirmed identically against `https://docs.ens.domains/learn/deployments` and `@ensdomains/ensjs@5.4.0`:
    - `UpgradableUniversalResolverProxy`: `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe`
    - `UniversalResolverV2`: `0x24e1d8e068620b647ca097f961a61055f4f42d72`
    - `UniversalHelper`: `0xd453e5bdb62cc3bea84341b1e306319c8ffd7dfe`
    - `ETHRegistry`: `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4`
    - `ETHRegistrar`: `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3`
    - `RootRegistry`: `0xb458d6a3a77919449d03e7a6903c26827c1ec43f`
    - `PublicResolverV2`: `0xdc4a563d00f5c3012b699794eb9e13a561be386f`
    - `PermissionedResolverImpl`: `0x115eb53f0c60696633855f90b138178fb40b2b2c`
    - `UserRegistryImpl`: `0x0822d199699f0a9d378617817a1439663234a126`
    - `VerifiableFactory` (`ensUserRegistryFactory`): `0xda70306c98e97ece36f997a21368e53298572991`
  - **Parent Name Pre-Check (`2026-12-06`):** `shelflife-agents.eth` resolves to and is owned on-chain on Sepolia `ETHRegistry` by `0x8d3713FBad1A2E40F40de56D37eab09513cb060B` (matching `ENS_OWNER_PRIVATE_KEY`), expiry `1828096320`, resolver `0x898412a2ee395D8f3C1cdcC1Fe3A184e62f3e670` (root roles held by owner wallet), and initial `getNameRegistries` subregistry slot `0x0000000000000000000000000000000000000000` (needs `deploySubregistry` + `setSubregistry` before issuing subnames).
  - **Subnames & Resolver ABI:** ENSv2 uses `UserRegistry` (`PermissionedRegistry`, deployed per parent via `VerifiableFactory.deployProxy` + linked on `ETHRegistry.setSubregistry`) and `PermissionedResolver` proxies. Native `PermissionedResolver` setters take **DNS-encoded names (`bytes`)**: `setText(bytes,string,string)`, `setAddress(bytes,uint256,bytes)`, and ENSIP-24 `setData(bytes,string,bytes)` (all batchable via `multicall(bytes[])`). ShelfLife uses `@ensdomains/ensjs` (`>= 5.2.5`, `@ensdomains/ensjs/wallet/v2` + `public/v2`) for subregistry/subname/record writes and `viem` (`getEnsAddress`, `getEnsText`, ENSIP-24 `data` via `UniversalResolver`) for live resolution.
  - **Hedera coin type (SLIP-0044 / ENSIP-9):** **`3030`** (`HBAR`). Verified via `@ensdomains/ensjs` coin encoder: `0.0.11747969` encodes as 20-byte long-zero `0x0000000000000000000000000000000000b34281`; `0.0.11747968` encodes as `0x0000000000000000000000000000000000b34280`.
  - **Hedera Testnet EVM Chain ID (`eip155`):** `296` (`0x128`), confirmed live from `https://testnet.hashio.io/api` (`eth_chainId`). HTS token `0.0.429274` EVM long-zero address is `0x0000000000000000000000000000000000068cda`.
  - **ENSIP-25 / 26 / 28 / 31 Exact Keys & Formats:**
    - **ENSIP-25:** Text key `agent-registration[<erc7930-registry>][<agentId>]` set to `"1"` (optional; omitted until an ERC-8004 registry entry exists).
    - **ENSIP-26:** Text keys `agent-context` (JSON metadata entry point describing role, network, Hedera account ID, capabilities, and endpoints) and `agent-endpoint[<protocol>]` (URL per protocol, e.g., `agent-endpoint[x402]` = `https://shelflife-w5uc.onrender.com/quote`), plus ENSIP-5 `description` and `agent-capabilities`.
    - **ENSIP-28:** ENSIP-24 data record `account[<erc7930-chain-id>][<index>]` paired with EIP-712 consent signature (not needed when Hedera address is published directly via SLIP-0044 coin `3030`).
    - **ENSIP-31:** ENSIP-24 data record key `payment-preference` (`setData(name, 'payment-preference', bytes)`) containing concatenated **ERC-7930 v1** Interoperable Addresses (`E1 || E2`):
      - USDC (`0.0.429274`) on `eip155:296`: `0x00010000020128140000000000000000000000000000000000068cda` (`28` bytes)
      - Native HBAR on `eip155:296` (zero-length target address): `0x0001000002012800` (`8` bytes)
      - Concatenated value (`36` bytes): `0x00010000020128140000000000000000000000000000000000068cda0001000002012800`
    - **ShelfLife HCS & Market Ledger Text Keys (ENSIP-5, zero PII):** `hcs.topic.fees`, `hcs.topic.costs`, `hcs.topic.forecast-calls`, `hcs.topic.agent-decisions`, `shelflife.revenue.hbar-tinybars`, `shelflife.revenue.usdc-units`, `shelflife.cost.hbar-tinybars`, `shelflife.latest-decision`, `shelflife.last-updated`.
- **Source URLs:**
  - https://docs.ens.domains/learn/deployments
  - https://docs.ens.domains/ensv2/overview
  - https://docs.ens.domains/ensv2/subnames
  - https://docs.ens.domains/ensv2/permissioned-registry
  - https://docs.ens.domains/ensip/5
  - https://docs.ens.domains/ensip/9
  - https://docs.ens.domains/ensip/24
  - https://docs.ens.domains/ensip/25
  - https://docs.ens.domains/ensip/26
  - https://docs.ens.domains/ensip/28
  - https://docs.ens.domains/ensip/31
  - https://testnet.hashio.io/api (`eth_chainId` -> `0x128`)
  - https://github.com/satoshilabs/slips/blob/master/slip-0044.md
- **Date checked:** 2026-12-06
- **Confidence:** High (live Sepolia RPC verification + `@ensdomains/ensjs@5.4.0` contract table + `deploySubregistry` simulation).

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

### Initial Pre-Top-Up Escrow Run & Gate Tag

- **Pre-Top-Up Verification Run (`0.0.11749999`):** Prior to the operator top-up, escrow `0.0.11749999` tested account creation (`0.0.11747969-1796495841-983588705`), USDC association (`0.0.11747969-1796495851-253260662`), and fee release (`0.0.11747969-1796495874-591441047`, `116,986` tinybars), followed by a second create attempt (`0.0.11747969-1796495890-645353457`) and failed association (`0.0.11747969-1796495897-011500290`, `INSUFFICIENT_PAYER_BALANCE`, `-662,261` tinybars). Those transactions belong to `setup/testing` costs (`pre-DEMO_PERIOD_START`).
- **`gate-7` Git Tag:** Confirmed tagged on commit `fc55280` (`phase-7c: live Hedera testnet HBAR escrow orders & verification records`) covering the completed HBAR verification orders [`0.0.11750040`](https://hashscan.io/testnet/account/0.0.11750040) and [`0.0.11750047`](https://hashscan.io/testnet/account/0.0.11750047).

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

---

## 13. Live ENSv2 Sepolia Agent Identities (`shelflife-agents.eth`)

- **Date verified:** 2026-12-06
- **Parent Name:** [`shelflife-agents.eth`](https://sepolia.app.ens.domains/shelflife-agents.eth)
  - Owner Wallet: `0x8d3713FBad1A2E40F40de56D37eab09513cb060B`
  - Deployed `UserRegistry` Subregistry: `0x1468Ae7f299A9a1b4266f20B3246dDaBC12b3Bc1`
  - `PermissionedResolver`: `0x898412a2ee395D8f3C1cdcC1Fe3A184e62f3e670`
- **Setup Transactions (`pnpm ens:setup-agents`, Sepolia):**
  - Deploy Subregistry (`VerifiableFactory.deployProxy`): [`0x3dd43496...39a1137`](https://sepolia.etherscan.io/tx/0x3dd43496780a36a2c63916a5d09f11fb82a1f998c7e0a1a1a63f2bd3639a1137)
  - Attach Subregistry (`ETHRegistry.setSubregistry`): [`0x1c405487...6a9c64`](https://sepolia.etherscan.io/tx/0x1c405487c402a2f39ea7221f698a9ad573b1cc2b06f9bf5d70320504f66a9c64)
  - Create `market.shelflife-agents.eth`: [`0x90c97799...23b65`](https://sepolia.etherscan.io/tx/0x90c977990b80ba9deeec940e2bd2f76762149d1beb679ad63f6f714776223b65)
  - Set `market` coin `3030` + ENSIP-26 + HCS texts (`multicall`): [`0xac99bc74...c395f`](https://sepolia.etherscan.io/tx/0xac99bc741fc05225878599d3297c32a0cbeaac8324d915a506a1030e554c395f)
  - Set `market` ENSIP-31 `payment-preference` (`setData`): [`0x7204c6a0...307e58`](https://sepolia.etherscan.io/tx/0x7204c6a079bb3820940ac824537cdab2b6a51bcc4bb5be187977f97256307e58)
  - Create `forecast.shelflife-agents.eth`: [`0xfe497c59...c2a63`](https://sepolia.etherscan.io/tx/0xfe497c597addcb64f6a814f093379badf458d7f0ec44d1a6cc46a2eb996c2a63)
  - Set `forecast` coin `3030` + ENSIP-26 + HCS texts (`multicall`): [`0x6401c8c3...f55d78`](https://sepolia.etherscan.io/tx/0x6401c8c344860f16b0faa1edba9b24983f8a505f4ef72cc04f40d3260ef55d78)
  - Set `forecast` ENSIP-31 `payment-preference` (`setData`): [`0x3ce16535...5c48ed`](https://sepolia.etherscan.io/tx/0x3ce165358723d9f9d8f57d4aa229aa1fc9f2c2110553c528cd2b6b88245c48ed)
- **Live `viem` Resolution Confirmed:**
  - [`market.shelflife-agents.eth`](https://sepolia.app.ens.domains/market.shelflife-agents.eth) -> coin `3030` = `0x0000000000000000000000000000000000b34281` (`0.0.11747969`), `agent-endpoint[x402]` = `https://shelflife-w5uc.onrender.com/quote`, `payment-preference` = `USDC 0.0.429274` + native `HBAR` on `eip155:296`, HCS topics `0.0.11748086`, `0.0.11748088`, `0.0.11748089`, `0.0.11748090`.
  - [`forecast.shelflife-agents.eth`](https://sepolia.app.ens.domains/forecast.shelflife-agents.eth) -> coin `3030` = `0x0000000000000000000000000000000000b34280` (`0.0.11747968`), same ENSIP-26 endpoint, ENSIP-31 preferences, and HCS topics.

---

## 14. Revenue Breakdown by Payer Account & Transaction ID (`forecast-calls` `0.0.11748089`)

- **Date verified:** 2026-12-06 (live HCS `0.0.11748089` + Mirror Node `0.0.7162784-1796538786-176476998`):
  - **Excluded (`OUR_ACCOUNTS` internal self-test):** `0.0.7162784-1796533847-680819947` (`seq 1`, payer `0.0.11747967`, `94,000,000` tinybars HBAR) — tagged `internal: true`, `excludedInternalRecords: 1`, **0 counted**.
  - **Outside USDC revenue (`100,000` base units = `0.10 USDC`):**
    - `0.0.7162784-1796534319-704760694` (`seq 2`, payer `0.0.11727234`, `50,000` USDC)
    - `0.0.7162784-1796534328-293482587` (`seq 3`, payer `0.0.11727234`, `50,000` USDC)
  - **Outside HBAR revenue (`104,000,000` tinybars = `1.04 HBAR`):**
    - `0.0.7162784-1796538786-176476998` (`seq 4`, payer `0.0.11644776` — external account not in `OUR_ACCOUNTS`, `104,000,000` tinybars HBAR).
- **Result:** ENS `shelflife.revenue.hbar-tinybars = "104000000"` and `shelflife.revenue.usdc-units = "100000"` accurately exclude `0.0.11747967` and match live outside Hedera revenue.

### Full Mirror Node Capital, Cost & Balance Reconciliation (`0.0.11747969`, 270 txs)

- **Capital from Our Accounts (`2,000,000,000` tinybars = `20.00 HBAR`, all pre-`DEMO_PERIOD_START`):**
  - Initial Seed (`0.0.11733219` -> `0.0.11747969`, `CRYPTOCREATEACCOUNT`, `2026-12-05T15:48:36Z`): `0.0.11733219-1796485710-311641791` (`500,000,000` tinybars = `5.00 HBAR`) — [HashScan](https://hashscan.io/testnet/transaction/0.0.11733219-1796485710-311641791)
  - One-Time Testing Top-Up (`0.0.11733219` -> `0.0.11747969`, `CRYPTOTRANSFER`, `2026-12-05T18:40:51Z`): `0.0.11733219-1796496046-991135564` (`1,500,000,000` tinybars = `15.00 HBAR`) — [HashScan](https://hashscan.io/testnet/transaction/0.0.11733219-1796496046-991135564). **One-time capital injection during Step 7 testing; zero top-ups from `OUR_ACCOUNTS` occurred at or after `DEMO_PERIOD_START=2026-12-06T05:00:00Z`.**
- **Internal Excluded x402 Self-Test (`94,000,000` tinybars = `0.94 HBAR`):**
  - `0.0.7162784-1796533847-680819947` from `0.0.11747967`
- **Escrow Fee Returns (`233,972` tinybars = `0.00233972 HBAR`):**
  - Escrow `0.0.11749999` release fee (`116,986` tinybars): `0.0.11747969-1796495874-591441047` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796495874-591441047)
  - Escrow `0.0.11750040` release fee (`116,986` tinybars): `0.0.11747969-1796496086-232643609` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796496086-232643609)
- **Full Mirror Node Costs (`1,228,405,220` tinybars = `12.28405220 HBAR`):** `1,227,742,959` successful tx debits + `662,261` failed `INSUFFICIENT_PAYER_BALANCE` `TOKENASSOCIATE` (`0.0.11747969-1796495897-011500290`). *(Previous 1.71 HBAR figure came from 100-tx / 200-HCS-message pagination truncation; raised to 2,500 records).*
- **Equation Check:** `0 + 2,000,000,000 + 94,000,000 + 233,972 + 104,000,000 − 1,228,405,220 = 969,828,752` tinybars === current balance (`9.69828752 HBAR`), **difference = `0`**.

---

## 15. External Audit Finding & x402 `payment-identifier` Idempotent Replay Fix (`/quote`)

- **Date verified:** 2026-12-06
- **Finding:** Another team's external shopper service (`0.0.11644776` paid `104,000,000` tinybars HBAR on `0.0.7162784-1796538786-176476998`) reported `/quote` was `"not retry-safe"`. Root cause in [apps/api/src/x402/service.ts](file:///c:/Users/crevadek/Desktop/ETHAsync/apps/api/src/x402/service.ts): retrying `/quote` with an already-redeemed `PAYMENT-SIGNATURE` / proof returned `402 Payment Required` (`reason: "reused_proof"`, `error: "Payment proof has already been redeemed"`), causing compliant retry flows to fail or re-pay.
- **Official x402 `payment-identifier` Spec:**
  - **Source URL:** https://github.com/coinbase/x402/blob/main/specs/extensions/payment_identifier.md (raw spec: https://raw.githubusercontent.com/coinbase/x402/main/specs/extensions/payment_identifier.md)
  - Confirmed extension schema under `PaymentRequired.extensions["payment-identifier"]` (`info: { required: false }`, `schema.properties.id` 16–128 chars `[a-zA-Z0-9_-]`) echoed by client in `PaymentPayload.extensions["payment-identifier"].info.id`, returning cached `200` on matching payload/request and `409 Conflict` when reused with different parameters.
- **Fix Applied (commit `f34e204e585e05371f221e62b09949930af6f69c`):**
  - Migration `0009_x402_idempotent_replay`: persists `response_status`, `response_body`, `response_headers`, `settlement_tx_id`, and `idempotency_key` in `x402_payment_proofs` atomically with `forecast_call_paid` outbox events.
  - Per-proof concurrency lock (`withProofLocks` on `tx:<txId>` and `idemp:<endpoint>:<key>`) serializes concurrent duplicate retries so facilitator `verify`/`settle` runs at most once; matching retries return the stored `200` body and `PAYMENT-RESPONSE` header unchanged; parameter mismatches return `409 Conflict`.
  - Accepts optional `Idempotency-Key` header and advertises/validates x402 `payment-identifier`.
- **HCS `agent-decisions` Entry (`0.0.11748090`, sequence `13`):**
  - Reason logged: `"external audit reported /quote not retry-safe; fixed with idempotent replay"` with `commitHash: "f34e204e585e05371f221e62b09949930af6f69c"`
  - Transaction: `0.0.11747969-1796560812-095542399` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796560812-095542399)

---

## 16. External audit: retry safety

- **Date verified:** 2026-12-06
- **First audit (double-charge check):**
  - ShelfLife market agent (`0.0.11747969`) paid `100,000,000` tinybars (`1 HBAR`) to external shopper service (`0.0.11727234`): `0.0.11727236-1796534320-953428010` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11727236-1796534320-953428010).
  - Shopper test probes to Render `/quote` settled `50,000` USDC units (`0.05 USDC`) each (`0.0.7162784-1796534319-704760694` and `0.0.7162784-1796534328-293482587`); no double charge was detected, logged to HCS `agent-decisions` (`0.0.11748090`, `seq 1`): `0.0.11747969-1796534453-795212537` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796534453-795212537).
- **Retry-safety finding (`"retry-safe: no"`):**
  - Another team's x402 shopper service tested `/quote` and reported `"retry-safe: no"` — retrying a previously redeemed payment proof returned `402 Payment Required` (`reused_proof`), so a paying client experiencing a timeout or retry could receive no response after paying.
- **Fix & HCS decision log (`commit f34e204`, `agent-decisions` `seq 13`):**
  - Fixed `/quote` (and `/forecast`) with cached idempotent replay stored in `x402_payment_proofs`, `Idempotency-Key` header support, the official x402 `payment-identifier` extension, and per-proof concurrency locking returning `409 Conflict` on parameter mismatch (`commit` `f34e204e585e05371f221e62b09949930af6f69c`).
  - Logged to HCS `agent-decisions` (`0.0.11748090`, `seq 13`): `0.0.11747969-1796560812-095542399` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796560812-095542399).
- **External re-audit (`"retry-safe: yes"`):**
  - The external shopper service (`0.0.11727234`) re-tested `/quote` after `f34e204`: it paid once (`50,000` USDC units = `0.05 USDC` to `0.0.11747969`, consensus `1796561702.100745403`), retried with the same idempotency key with zero second settlement on Hedera, and reported `"retry-safe: yes"`.
  - **Outside USDC settlement tx:** `0.0.7162784-1796561693-427223443` — [HashScan](https://hashscan.io/testnet/transaction/0.0.7162784-1796561693-427223443)
  - **HCS `forecast-calls` (`0.0.11748089`, `seq 5`):** `0.0.11747969-1796561921-015387304` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796561921-015387304)
- **HCS `agent-decisions` re-audit entry (`0.0.11748090`, `seq 17`):**
  - Logged `"external re-audit confirmed retry-safe"` referencing `txRef: "0.0.7162784-1796561693-427223443"`: `0.0.11747969-1796566375-992364216` — [HashScan](https://hashscan.io/testnet/transaction/0.0.11747969-1796566375-992364216).
