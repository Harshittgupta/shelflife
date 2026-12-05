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
