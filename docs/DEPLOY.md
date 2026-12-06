# Deploying ShelfLife on Render Free Tier (§16)

ShelfLife runs as a single Render Node web service (`shelflife`) backed by a single free Render Postgres database (`shelflife-db`), defined in [`render.yaml`](../render.yaml). One service hosts both the REST API and the built PWA (`apps/web/dist`), with scheduled loops in-process and no local file uploads.

## Managed Automatically by Render (do not set manually)

| Variable | Source | Notes |
|---|---|---|
| `DATABASE_URL` | `shelflife-db` (`fromDatabase`) | Render internal Postgres connection string |
| `PORT` | Render runtime | Injected dynamically; `apps/api/src/main.ts` binds `0.0.0.0:$PORT` |

*(Dev/test variables omitted in production: `TEST_DATABASE_URL` is local/CI only; `VITE_API_URL` is unneeded because the API and PWA share the same Render origin.)*

## Environment Variables to Set in Render (Names Only)

`NODE_VERSION` is pinned in `render.yaml` (`20`) to match CI and Render's build environment (`pnpm install --frozen-lockfile && pnpm -r build`, no `corepack enable`). Every variable below is declared with `sync: false` in `render.yaml` and must never be committed with values.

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
| `PER_TX_MAX_TINYBARS` | Yes | `HederaSigner` HBAR per-transaction ceiling in tinybars |
| `PER_TX_MAX_USDC_UNITS` | Yes | `HederaSigner` USDC per-transaction ceiling in base units |
| `LOW_BALANCE_THRESHOLD_TINYBARS` | Yes | Mirror Node HBAR balance alert threshold |
| `UPI_PAYMENT_WINDOW_MINUTES` | Yes | UPI payment window |
| `FORECAST_PRICE_USDC_UNITS` | Yes | x402 USDC price (`50000` = 0.05 USDC) |
| `QUOTE_PRICE_TINYBARS` | Yes | x402 HBAR price in tinybars (~0.05 USD via `/api/v1/network/exchangerate`) |
| `QUOTE_PRICE_MIN_TINYBARS` | Optional | Minimum HBAR quote price bound (default `50000000`) |
| `QUOTE_PRICE_MAX_TINYBARS` | Optional | Maximum HBAR quote price bound (default `200000000`) |
| `QUOTE_PRICE_STEP_TINYBARS` | Optional | Market agent quote price step in tinybars (default `10000000`) |
| `MARKET_BALANCE_FLOOR_TINYBARS` | Optional | Pause paid x402 sales below this tinybar floor (default `100000000`) |
| `MARKET_LOW_RUNWAY_TINYBARS` | Optional | Runway threshold triggering quote/fee step-up (default `300000000`) |
| `MARKET_WORKING_BALANCE_TINYBARS` | Optional | Target HBAR working balance kept when sweeping treasury (default `1000000000`) |
| `MARKET_LOOP_INTERVAL_SECONDS` | Optional | In-process market agent & outbox loop interval (default `300`) |
| `MARKET_X402_INPUT_URL` | Yes | External shopper double-charge verifier URL |
| `MARKET_X402_MAX_USDC_UNITS` | Optional | Cap for external USDC x402 input |
| `ESCROW_PAUSED` | Yes | Safety circuit breaker (`false` in normal operation) |
| `OUR_ACCOUNTS` | Yes | Comma-separated internal Hedera account IDs (excluded from revenue) |
| `SEPOLIA_RPC_URL` | Later phase | Sepolia RPC endpoint for ENS (optional until ENS sync phase) |
| `ENS_PARENT_NAME` | Later phase | ENS parent domain on Sepolia |
| `ENS_UPDATE_EVERY_N_SALES` | Later phase | ENS text-record update cadence |
| `ENS_UPDATE_INTERVAL_MINUTES` | Later phase | ENS periodic sync cadence |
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
