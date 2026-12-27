# Orbit402 — Dual-Track Monetization Packet

## Track 1A: Stellar Hacks: Full Orbit (DoraHacks — $10,000 XLM Pool, Top 10 win $400–$3,000)
- **Deadline**: `2026-12-29 20:00 UTC` (`2026-12-30 04:00 HKT`)
- **One-line Pitch**: *Orbit402 — Stellar Soroban spending-guardrail escrow & HTTP 402 (`x402`) metered payment gateway that turns any local GPU/LLM server into a pay-per-token API with atomic unused-escrow refunds.*
- **Suggested Submission Description**:
  > Autonomous AI agents need micro-payment rails without risking unbounded hot-wallet drains, and self-hosted GPU inference providers need pay-per-token monetization without Stripe chargebacks. Orbit402 pairs a `17.3 KB` Soroban smart contract (`Orbit402BudgetEscrow`, `soroban-sdk 30.1.0`) with an OpenAI-compatible x402 reverse proxy. Agents lock a worst-case quote (`reserve_call`) bounded by owner-configured per-call caps, rolling 24h budgets, provider allowlists, replay protection, and an emergency freeze switch. After streaming tokens from any local backend (verified live on a custom AMD `gfx1150` HIP engine `hymt3-rt`), the gateway settles the exact token cost (`settle_call`) and atomically refunds unused escrow—or issues a 100% refund on upstream failures.
- **Pre-Submission Operator Steps**:
  1. **DONE (Verified Live on Stellar Testnet)**:
     - Contract ID: `CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L`
     - Explorer: `https://stellar.expert/explorer/testnet/contract/CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L`
     - `reserve_call` TX: `https://stellar.expert/explorer/testnet/tx/37b9ce7c6ed8b2ead1b612ef0903cdd9239ccf57770cd91e881a572d0997317c`
     - `settle_call` TX (125k charged / 175k auto-refunded): `https://stellar.expert/explorer/testnet/tx/c8d536bce7a2f3e64695a8f04d8e9a8af3b457fbac1bfcba06fa930224afe2e1`
  2. Push `orbit402/` to a public GitHub repo (e.g. `nooobkevin/orbit402`).
  3. Paste Contract ID, Stellar Expert links, and GitHub URL into DoraHacks (`https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail`).

## Track 1B: Commercial Digital Product (Gumroad / LemonSqueezy — Target >= $200/mo)
- **Product Title**: *Orbit402 Pro — Monetize Any Local GPU (Ollama / vLLM / llama.cpp) with Zero-Chargeback x402 Micropayments*
- **Target Buyers**: Indie AI developers, homelab GPU operators, agent-tool builders, and crypto-native AI startups wanting a drop-in pay-per-token reverse proxy with Soroban budget guardrails.
- **Pricing Tiers**:
  - **Starter Self-Host Kit ($39 one-time)**: Full gateway + Soroban escrow contract + Docker Compose + live billing console + commercial deployment license. (**6 sales = $234**, clears $200 goal!)
  - **Agency / Multi-Tenant License ($99 one-time)**: Unlimited commercial deployments + priority updates + custom token/asset config templates.
- **Distribution Channels ($0 startup cost)**:
  - Gumroad / LemonSqueezy product page (0 upfront cost, transaction fee only on sale).
  - Launch posts on r/LocalLLaMA, r/selfhosted, Hacker News Show HN, Stellar Developer Discord, and X/Twitter showcasing live pay-per-token metering on a homelab GPU.
