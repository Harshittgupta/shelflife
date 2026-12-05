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
