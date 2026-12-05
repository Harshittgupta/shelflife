# ShelfLife Escrow Security Review

Design review of the native Hedera escrow layer (`packages/escrow`, `packages/hedera`), listing every architectural assumption, invariant, failure mode, and residual risk.

## 1. Key Custody & Threshold Signing (`§4.6`, `§4.7`)

- **Design:** Each per-order Hedera escrow account uses a 2-of-3 `KeyList` (`shop`, `buyer`, `arbiter`). Only [signer.ts](file:///C:/Users/crevadek/Desktop/ETHAsync/packages/hedera/src/signer.ts) holds private key material, loaded from environment variables (never hardcoded or logged).
- **Assumptions:**
  - In the hackathon deployment, `SHOP_AGENT`, `BUYER_AGENT`, `MARKET_AGENT`, and `ARBITER` keys reside in separate environment variables within the single API process boundary. A full host/memory compromise of that process could sign as all roles.
  - Mitigation: Strict runtime guardrails inside `HederaSigner` (`MAX_FEE_BPS`, `ALLOWED_ASSETS`, `0.0.429274` USDC whitelist, destination allow-list, `PER_ORDER_MAX_PAISE`, `PER_TX_MAX_*`, `Disputed` lock, and `ESCROW_PAUSED`), plus `AccountCreateTransaction` setting `maxAutomaticTokenAssociations = 0`.
- **Production upgrade path:** Move `shop` and `buyer` keys to client wallets / external KMS / separate HSM signers so the platform only holds the `arbiter` key.

## 2. Token Association & Spam / Wrong-Asset Protection

- **Design:** `AccountCreateTransaction` sets `maxAutomaticTokenAssociations = 0` and immediately follows with an explicit `TokenAssociateTransaction` for testnet USDC (`0.0.429274`), signed by `market` (fee payer) and `shop + arbiter` (satisfying the 2-of-3 key).
- **Assumptions:**
  - Setting `maxAutomaticTokenAssociations = 0` prevents arbitrary unassociated HTS tokens from ever hitting the escrow account (`TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`), avoiding both token-dust clutter and inability to clear non-USDC balances.
  - Any valid HBAR transfer into a USDC escrow (or under/over-payment in USDC) is detected by `evaluateMirrorFunding` on the Hedera Mirror Node before `Funded` is ever reached.
- **Residual Risk:**
  - Native HBAR transfers cannot be blocked at the ledger level. If an unlisted third party sends HBAR to a USDC escrow, [verifyEscrowFunding](file:///C:/Users/crevadek/Desktop/ETHAsync/packages/escrow/src/hedera-escrow.ts) grants a **single-use, strictly scoped refund permit** (`authorizeScopedRefund` matching exact `(orderId, escrowAccount -> sender, amount, asset)`) for `buyer + arbiter` instead of adding the third party to `allowedDestinations`.
  - If a sender transfers from an exchange/custodial pooled hot wallet rather than a self-custodial account, returning funds to the Mirror Node debit account may credit the exchange's omnibus account rather than the depositor's sub-account. UI instructions must warn users to fund directly from a self-custodial Hedera account.
  - Because `AccountCreateTransaction` + `TokenAssociateTransaction` pay small HBAR network fees from `MARKET_AGENT_ACCOUNT_ID`, extreme spam of fake un-funded order creations must be rate-limited at the API gateway (`§7`).

## 3. State Machine, Dispute Lock, & Terminal Fund Safety

- **Design:** Postgres row locks (`SELECT ... FOR UPDATE`), transition triggers (`0001_initial.up.sql`), `0002_escrow_resolution_outcome.up.sql`, and [state-machine.ts](file:///C:/Users/crevadek/Desktop/ETHAsync/packages/escrow/src/state-machine.ts) enforce strict non-reentrant state progression:
  - `Created -> Funded -> Claimed -> Confirmed -> Released`
  - `Disputed` locks all normal arbiter signatures (`executeEscrowRelease`, `executeEscrowRefund`, direct arbiter sign calls) until explicit resolution via `executeDisputeResolution`.
  - `Resolved` requires an explicit `resolution_outcome` (`released_to_shop` with fee, or `refunded_to_buyer` with zero fee), transferring all escrowed tokens out of the escrow account BEFORE Postgres commits the terminal state.
  - `Expired -> Refunded` is blocked until `nowMs >= order.deadline`. Unfunded `Created` orders past deadline close (`Created -> Expired -> Refunded`) with zero Hedera transfer transactions.
- **Residual Risk:**
  - `Created` expired orders that have **zero** USDC still remain on Hedera as empty accounts with tiny residual HBAR (if initial balance > 0) unless swept later with `AccountDeleteTransaction` (`setTransferAccountId(market)` once token balances are verified `0`). Currently escrow accounts are created with `0` initial HBAR (`market` pays gas directly), minimizing stranded HBAR.

## 4. Fee Precision, Ordering Caps, & Integer Arithmetic (`§4.14`)

- **Design:** All currency math uses integers (`bigint` USDC base units / tinybars, integer paise).
  - Fee split: `feeAmount = (amount * BigInt(feeBps)) / 10_000n` (floor), `shopAmount = amount - feeAmount`, guaranteeing `shopAmount + feeAmount === amount` for every positive unit (including `1n`).
  - Rail B per-order cap (`PER_ORDER_MAX_PAISE`) is converted dynamically using the order's recorded `INR_PER_USD` (`floor(PER_ORDER_MAX_PAISE * 10^10 / (INR_PER_USD * 10^6))`) inside `HederaSigner` before signing.
- **Residual Risk:**
  - Floor rounding assigns sub-`0.000001 USDC` remainders to the shop (`feeAmount = 0` when `amount * feeBps < 10_000n`).
  - An extreme `INR_PER_USD` spike between order quote and execution doesn't break settlement because the rate is locked onto `orders.inr_per_usd` at order creation, though staleness validation before accepting new quotes should remain enforced in pricing/order API routes.

## 5. On-Chain Crash Recovery & Idempotency

- **Design:** Migration [0003_escrow_pending_tx.up.sql](file:///C:/Users/crevadek/Desktop/ETHAsync/apps/api/src/db/migrations/0003_escrow_pending_tx.up.sql) and [0004_escrow_pending_tx_bytes.up.sql](file:///C:/Users/crevadek/Desktop/ETHAsync/apps/api/src/db/migrations/0004_escrow_pending_tx_bytes.up.sql) persist `pending_tx_id`, `pending_tx_op`, and `pending_tx_bytes` BEFORE calling `submitTransfer`.
  - On retry after a crash or timeout:
    1. Bounded polling of Hedera Mirror Node (`pollMirrorTransactionUntilSettled`) waits through indexing lag before concluding the tx is absent.
    2. If `result === 'SUCCESS'` is found, DB state commits without re-signing or resubmitting.
    3. If absent, the exact frozen & signed `TransferTransaction` (`Transaction.fromBytes(...)`, same `TransactionId`) is re-submitted rather than creating a new transaction.
    4. If Hedera returns `DUPLICATE_TRANSACTION`, the coordinator treats it as already submitted and fetches `TransactionReceiptQuery` (with Mirror Node fallback) to confirm `SUCCESS`.
- **Residual Risk:**
  - Hedera transactions have a `transactionValidDuration` up to `180` seconds (`120s` default). If recovery is delayed longer than `180s` AND the transaction genuinely never reached consensus (`TRANSACTION_EXPIRED`), retrying the frozen bytes will fail with `TRANSACTION_EXPIRED` and require an explicit manual/automated reconciliation check (`§9`) after Mirror Node expiry window confirmation before minting a fresh `TransactionId`.
  - Mirror Node pagination & indexing lag under heavy network load could exceed short poll windows; operators must run the reconciliation job before assuming funds did not move.

## 6. External Pause (`ESCROW_PAUSED`) & Security Controls

- **Design:** Setting `ESCROW_PAUSED=true` causes `HederaSigner` to reject every arbiter signature, `escrow_create`, `token_associate`, `escrow_delete`, and `isEscrowOperation` transfer, including dispute resolution, without impacting non-escrow HCS publishing (`hcs_submit`).
- **Residual Risk:**
  - `ESCROW_PAUSED` only halts platform-co-signed actions (`arbiter`, `market`). Even though `shop` and `buyer` together hold `2-of-3` keys if compromised outside the platform, inside the platform `HederaSigner` enforces pause across all escrow operations.

## 7. Unit Economics per Order (for README)

- **Hedera Rail B setup costs ([fees.md](https://docs.hedera.com/networks/fees.md)):**
  - `CryptoCreate` (`AccountCreateTransaction` with 2-of-3 `KeyList`, `maxAutomaticTokenAssociations = 0`): **`$0.05` USD**
  - `TokenAssociate` (`TokenAssociateTransaction` associating USDC `0.0.429274` only): **`$0.05` USD**
  - Base transfer settlement (`CryptoTransfer`): **`$0.0001` USD** (`TransferTransaction`)
  - Total fixed on-chain creation cost paid by `MARKET_AGENT_ACCOUNT_ID`: **`$0.10` USD** per Rail B escrow account.
- **Floor threshold (`RAIL_B_MIN_ORDER_PAISE = 100000` = ₹1,000):**
  - At `FEE_DEFAULT_BPS = 200` (2%) and prototype `INR_PER_USD = 85`, a `₹1,000` (`$11.76` USD) Rail B order yields **`₹20` (`$0.235` USD)** gross fee — **2.35x** the `$0.10` USD fixed creation + association cost (and remains `>= 2.0x` for exchange rates up to `INR_PER_USD = 100`).
  - Orders below `RAIL_B_MIN_ORDER_PAISE` (`< ₹1,000`, e.g., typical neighborhood kirana staples) are rejected for `hedera_escrow` in [evaluateClaimPolicy](file:///C:/Users/crevadek/Desktop/ETHAsync/packages/policy/src/index.ts) and routed to **Rail A (`upi_direct`)**, which settles peer-to-peer in INR with zero Hedera account-creation overhead.

