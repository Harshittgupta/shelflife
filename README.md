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
