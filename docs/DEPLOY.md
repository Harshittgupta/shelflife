# Deploying ShelfLife on Render Free Tier (§16)

ShelfLife runs as a single Render Node web service (`shelflife`) backed by a single free Render Postgres database (`shelflife-db`), defined in [`render.yaml`](../render.yaml). One service hosts the REST API, the public live dashboard at `/`, and the shop capture PWA at `/shop` (`apps/web/dist`), with scheduled loops in-process and no local file uploads.

## Managed Automatically by Render (do not set manually)

| Variable | Source | Notes |
|---|---|---|
| `DATABASE_URL` | `shelflife-db` (`fromDatabase`) | Render internal Postgres connection string |
| `PORT` | Render runtime | Injected dynamically; `apps/api/src/main.ts` binds `0.0.0.0:$PORT` |

*(Dev/test variables omitted in production: `TEST_DATABASE_URL` is local/CI only; `VITE_API_URL` is unneeded because the API and PWA share the same Render origin.)*

## Environment Variables to Set in Render (Names Only)

`NODE_VERSION` (`20`) and the Step 10 market-agent tuning defaults (`QUOTE_PRICE_MIN_TINYBARS` through `LEDGER_SNAPSHOT_MIN_MINUTES`) are set with explicit `value:` defaults in `render.yaml`. Every variable marked `sync: false` below must be set in Render's dashboard and never committed with values.

### Secrets (Private Keys & API Keys — keep confidential)

| Variable | Purpose |
|---|---|
| `HEDERA_OPERATOR_PRIVATE_KEY` | Operator account private key |
| `SHOP_AGENT_PRIVATE_KEY` | Shop agent signing key |
| `BUYER_AGENT_PRIVATE_KEY` | Buyer agent signing key (used for escrow & self-test payments) |
| `FORECAST_AGENT_PRIVATE_KEY` | Forecast agent signing key |
| `MARKET_AGENT_PRIVATE_KEY` | Market agent signing key |
| `ARBITER_PRIVATE_KEY` | Escrow arbiter key (`2-of-3` threshold key) |
| `TREASURY_KEY_1` | Treasury 2-of-3 signer key 1 |
| `TREASURY_KEY_2` | Treasury 2-of-3 signer key 2 |
| `TREASURY_KEY_3` | Treasury 2-of-3 signer key 3 |
| `HCS_SUBMIT_KEY` | Shared submit key for private HCS topics |
| `ENS_OWNER_PRIVATE_KEY` | Sepolia wallet key controlling `ENS_PARENT_NAME` |
| `ADMIN_TOKEN` | Secret bearer token protecting `POST /admin/agent/run-cycle` |
| `LLM_API_KEY` | LLM provider API key |

### Non-Secret Configuration

| Variable | Required Now? | Notes |
|---|---|---|
| `DATABASE_READ_URL` | Optional | Leave blank to share `DATABASE_URL` (`pool.ts` falls back automatically) |
| `HEDERA_NETWORK` | Yes | Network identifier (testnet) |
| `HEDERA_OPERATOR_ACCOUNT_ID` | Yes | Operator account ID |
| `MIRROR_NODE_URL` | Yes | Hedera testnet Mirror Node REST base URL |
| `SHOP_AGENT_ACCOUNT_ID` | Yes | Shop agent account ID |
| `BUYER_AGENT_ACCOUNT_ID` | Yes | Buyer agent account ID |
| `FORECAST_AGENT_ACCOUNT_ID` | Yes | Forecast agent account ID |
| `MARKET_AGENT_ACCOUNT_ID` | Yes | Market agent account ID (receives x402 payments) |
| `ARBITER_ACCOUNT_ID` | Yes | Arbiter account ID |
| `TREASURY_ACCOUNT_ID` | Yes | Multi-sig treasury account ID |
| `USDC_TOKEN_ID` | Yes | Circle testnet USDC HTS token ID (`0.0.429274`) |
| `HCS_TOPIC_SALES` | Yes | HCS sales topic ID |
| `HCS_TOPIC_ORDERS` | Yes | HCS orders topic ID |
| `HCS_TOPIC_FEES` | Yes | HCS fees topic ID |
| `HCS_TOPIC_COSTS` | Yes | HCS costs topic ID |
| `HCS_TOPIC_FORECAST_CALLS` | Yes | HCS forecast-calls topic ID |
| `HCS_TOPIC_AGENT_DECISIONS` | Yes | HCS agent-decisions topic ID |
| `INR_PER_USD` | Yes | FX rate used for INR/USD policy caps |
| `FEE_DEFAULT_BPS` | Yes | Default platform fee in bps |
| `MIN_FEE_BPS` | Yes | Minimum platform fee in bps |
| `MAX_FEE_BPS` | Yes | Maximum platform fee in bps (`HederaSigner` guardrail) |
| `FEE_STEP_BPS` | Yes | Fee adjustment step in bps |
| `FEE_MIN_INTERVAL_MINUTES` | Yes | Minimum interval between fee changes |
| `PER_ORDER_MAX_PAISE` | Yes | Per-order spend ceiling in paise |
| `RAIL_B_MIN_ORDER_PAISE` | Yes | Minimum Rail B escrow order size in paise |
| `PER_TX_MAX_TINYBARS` | Yes | `HederaSigner` HBAR per-transaction ceiling in tinybars (set `30000000000` = 300 HBAR for Rail B ₹1,000+ buyer escrow orders) |
| `MARKET_PER_TX_MAX_TINYBARS` | `render.yaml` default | Market agent per-tx HBAR spend ceiling in tinybars (`200000000` = 2.00 HBAR) |
| `PER_TX_MAX_USDC_UNITS` | Yes | `HederaSigner` USDC per-transaction ceiling in base units |
| `LOW_BALANCE_THRESHOLD_TINYBARS` | Yes | Mirror Node HBAR balance alert threshold |
| `UPI_PAYMENT_WINDOW_MINUTES` | Yes | UPI payment window |
| `FORECAST_PRICE_USDC_UNITS` | Yes | x402 USDC price (`50000` = 0.05 USDC) |
| `QUOTE_PRICE_TINYBARS` | Yes | x402 HBAR price in tinybars (~0.05 USD via `/api/v1/network/exchangerate`) |
| `QUOTE_PRICE_MIN_TINYBARS` | `render.yaml` default | Minimum HBAR quote price bound (`50000000` tinybars = 0.50 HBAR) |
| `QUOTE_PRICE_MAX_TINYBARS` | `render.yaml` default | Maximum HBAR quote price bound (`200000000` tinybars = 2.00 HBAR) |
| `QUOTE_PRICE_STEP_TINYBARS` | `render.yaml` default | Market agent quote price step (`10000000` tinybars = 0.10 HBAR) |
| `MARKET_BALANCE_FLOOR_TINYBARS` | `render.yaml` default | Pause paid x402 sales below this tinybar floor (`100000000` = 1.00 HBAR) |
| `MARKET_LOW_RUNWAY_TINYBARS` | `render.yaml` default | Runway threshold triggering quote/fee step-up (`300000000` = 3.00 HBAR) |
| `MARKET_MIN_RUNWAY_DAYS` | `render.yaml` default | Minimum trailing-burn runway days before raising prices (`7`) |
| `MARKET_WORKING_BALANCE_TINYBARS` | `render.yaml` default | Working balance preserved during treasury sweeps (`1000000000` = 10.00 HBAR) |
| `MARKET_SWEEP_MIN_TINYBARS` | `render.yaml` default | Minimum surplus required to execute a treasury sweep (`50000000` = 0.50 HBAR) |
| `MARKET_LOOP_INTERVAL_SECONDS` | `render.yaml` default | In-process Mirror Node & market loop interval in seconds (`300`) |
| `LEDGER_SNAPSHOT_MIN_MINUTES` | `render.yaml` default | Minimum minutes between changed `ledger_summary` HCS snapshots (`60`) |
| `MARKET_X402_INPUT_URL` | Yes | External shopper double-charge verifier URL |
| `MARKET_X402_MAX_USDC_UNITS` | Optional | Cap for external USDC x402 input |
| `ESCROW_PAUSED` | Yes | Safety circuit breaker (`false` in normal operation) |
| `OUR_ACCOUNTS` | Yes | Comma-separated internal Hedera account IDs (excluded from revenue) |
| `DEMO_PERIOD_START` | `render.yaml` default | ISO UTC cutoff separating pre-demo `setup/testing` from `operating` P&L (`2026-12-06T05:00:00Z`) |
| `SEPOLIA_RPC_URL` | Yes (ENS) | Sepolia RPC endpoint for live ENSv2 resolution & updates (disabled cleanly if unset) |
| `ENS_PARENT_NAME` | Yes (ENS) | ENSv2 parent domain on Sepolia (`shelflife-agents.eth`) |
| `ENS_UPDATE_EVERY_N_SALES` | `render.yaml` default | ENS text-record update cadence per confirmed sales (`5`) |
| `ENS_UPDATE_INTERVAL_MINUTES` | Yes (ENS) | Periodic Sepolia ENS ledger-sync cadence in minutes (default `60` if unset) |
| `LLM_PROVIDER` | Later phase | LLM provider name |
| `LLM_MODEL` | Later phase | Primary reasoning model |
| `LLM_CHEAP_MODEL` | Later phase | Light classification model |

## Verifying After Deploy

1. Confirm `GET https://<your-service>.onrender.com/health` returns `200 OK` with `{"ok":true,"service":"shelflife-api","network":"testnet"}`.
2. Run the internal HBAR x402 self-test from your machine (requires local `.env` with `BUYER_AGENT_*` and `OUR_ACCOUNTS`):
   ```bash
   pnpm x402:self-test https://<your-service>.onrender.com
   ```
   Confirm HTTP `200`, the returned deterministic quote, internal `OUR_ACCOUNTS` tagging, and the HashScan transaction link.
3. Confirm `GET https://<your-service>.onrender.com/agents` returns `200 OK` with resolved `market.<ENS_PARENT_NAME>` and `forecast.<ENS_PARENT_NAME>` ENSv2 identities, Hedera `3030` accounts, ENSIP-26 endpoints, ENSIP-31 payment preferences, and HCS topics (or `agents: []` when `ENS_*` is unset).
