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

### Hedera highlights

- **Agent-to-agent retry-safety audit & fix:** Another team's x402 shopper agent caught a non-retry-safe edge case on `/quote` (`"retry-safe: no"`), we shipped idempotent replay + `Idempotency-Key` + x402 `payment-identifier` in commit `f34e204`, logged the fix and re-audit on HCS `agent-decisions` (`0.0.11748090` `seq 13` & `seq 17`), and their re-run confirmed `"retry-safe: yes"` with one payment and zero duplicate settlement ([HashScan tx](https://hashscan.io/testnet/transaction/0.0.7162784-1796561693-427223443)).

## Found and fixed with another team's agent

Another team's x402 shopper service tested ShelfLife's live `/quote` endpoint and flagged `"retry-safe: no"` because retrying an already-redeemed payment proof returned `402` instead of returning the response the client had already paid for. We shipped idempotent response replay (`x402_payment_proofs`), `Idempotency-Key` support, the x402 `payment-identifier` extension, and per-proof concurrency locking in commit [`f34e204`](https://github.com/Harshittgupta/shelflife/commit/f34e204e585e05371f221e62b09949930af6f69c) and recorded it on HCS. On their re-run, the external shopper agent paid once (`0.05 USDC`), retried with the same idempotency key with zero second charge, and flipped the check to `"retry-safe: yes"`.

- First shopper audit (`1 HBAR`): [`0.0.11727236-1796534320-953428010`](https://hashscan.io/testnet/transaction/0.0.11727236-1796534320-953428010) · HCS `agent-decisions` `seq 1`: [`0.0.11747969-1796534453-795212537`](https://hashscan.io/testnet/transaction/0.0.11747969-1796534453-795212537)
- Fix logged (`seq 13`): [`0.0.11747969-1796560812-095542399`](https://hashscan.io/testnet/transaction/0.0.11747969-1796560812-095542399) · Re-audit outside payment (`0.05 USDC`): [`0.0.7162784-1796561693-427223443`](https://hashscan.io/testnet/transaction/0.0.7162784-1796561693-427223443) · Re-audit confirmed (`seq 17`): [`0.0.11747969-1796566375-992364216`](https://hashscan.io/testnet/transaction/0.0.11747969-1796566375-992364216)
- Full timeline: [docs/VERIFIED.md](./docs/VERIFIED.md#16-external-audit-retry-safety)

## ENS integration

| What | Code | Live proof |
|---|---|---|
| Shop subnames (ENSv2, Sepolia) | packages/ens/ | TODO ENS app links |
| Text records updated from live sales, citing HCS sequence numbers | packages/ens/ | TODO |

### How ENS is used

ENSv2 on Sepolia is ShelfLife's live discovery, verification, and payment-routing directory—not a cosmetic label:

1. **Discovery (`ENSIP-26` + coin `3030`):** Calling `pnpm x402:pay-by-ens <ens-name>` (or typing a name in the dashboard **"Find this agent by name"** box via `GET /agents/resolve?name=...`) resolves only from Sepolia ENSv2 records: `agent-endpoint[x402]` for the HTTP URL and SLIP-0044 coin type `3030` for the receiving Hedera `0.0.<id>` account.
2. **Payment preferences (`ENSIP-31` / `ERC-7930`):** The resolver's `payment-preference` data record declares accepted Hedera testnet assets and order (`USDC 0.0.429274` and native `HBAR` on `eip155:296`).
3. **Verification before signing:** Before paying, the client probes the resolved endpoint, verifies every HTTP `402` `payTo` equals the ENS coin-`3030` Hedera account, and confirms the offered asset is present in ENSIP-31 `payment-preference`. Any mismatch refuses payment before signing (`calls from OUR_ACCOUNTS` stay tagged `internal`).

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
