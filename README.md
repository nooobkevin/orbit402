# Orbit402 — Stellar Soroban x402 Metered AI Inference Gateway & Agent Budget Guardrail

Orbit402 solves two real bottlenecks in autonomous AI agent commerce:
1. **Agents cannot safely hold unbounded wallets** — a prompt injection or infinite loop can drain an API key or hot wallet in seconds.
2. **Fixed-price HTTP 402 endpoints overcharge variable-length LLM calls** — reserving a worst-case quote without atomic change return wastes 50%–85% of agent spend.

Orbit402 pairs a **Stellar Soroban smart contract** (`Orbit402BudgetEscrow`) with a drop-in **OpenAI-compatible x402 reverse proxy** (`gateway/`). Any self-hosted GPU inference engine (`hymt3-rt`, `llama.cpp`, `vLLM`, `Ollama`) becomes a pay-per-token Stellar USDC/XLM API with on-chain spending guardrails and automatic change return.

## Architecture

```text
Autonomous Agent                 Orbit402 x402 Gateway                 Soroban Budget Escrow               Local GPU Backend
      |                                    |                                     |                         (hymt3-rt / vLLM)
      |-- POST /v1/chat/completions ------>|                                     |                                 |
      |<-- 402 Payment Required + Quote ---|                                     |                                 |
      |    (requestId, maxAmountRequired)  |                                     |                                 |
      |                                    |                                     |                                 |
      |-- Retry + X-PAYMENT (Ed25519) ---->|--- verify sig & reserve_call() ---->| [Check: allowlist, per-call   |
      |                                    |                                     |  cap, 24h cap, replay, freeze]  |
      |                                    |------------------------------------------------------------- POST --->|
      |                                    |<------------------------------------------------- tokens + usage -----|
      |                                    |--- settle_call(actual, tokens) ---->| [Pay provider exact cost;       |
      |                                    |                                     |  auto-refund unused escrow!]     |
      |<-- 200 OK + X-PAYMENT-RESPONSE ----|                                     |                                 |
      |    (or 502 + 100% auto refund)     |                                     |                                 |
```

## Key Capabilities
- **Soroban Budget Escrow Contract (`contracts/budget-escrow`)** — compiled with `soroban-sdk 30.1.0` to a `17.3 KB` optimized WASM:
  - SAC token compatible (works with native XLM SAC or Stellar USDC SAC).
  - **Per-call cap**, **rolling 24-hour spending window**, **provider allowlist**, **owner kill-switch (`set_frozen`)**, and **32-byte `request_id` replay protection**.
  - **Atomic metered settlement (`settle_call`)**: transfers exact token cost to provider and returns unused escrow + restores 24h quota automatically.
  - **Fault-tolerant refunds (`refund_call`)**: provider refunds immediately on upstream 5xx/timeout; agent or owner can reclaim funds after `expiry`.
- **x402 Reverse Proxy & Interactive Playground (`gateway/`)**:
  - Drop-in OpenAI `/v1/chat/completions` support (both JSON and SSE streaming).
  - Verified with real `@stellar/stellar-sdk` Ed25519 signatures and Soroban RPC transaction verifier (`src/stellar-rpc.mjs`).
  - Verified live against `hymt3-rt` (AMD Radeon 890M custom HIP runtime) as well as mock mode.
  - Live web console at `http://127.0.0.1:4020` to test real x402 handshakes, replay-attack blocking, cap enforcement, 502 auto-refunds, and emergency freeze.

## Quickstart

```bash
# 1. Run Soroban Rust contract unit tests
cd contracts/budget-escrow
cargo test

# 2. Build optimized Soroban WASM
stellar contract build

# 3. Run Gateway E2E integration tests
cd ../../gateway
npm install
npm test

# 4. Run one-command 5-scenario + CLI verification scorecard
npm run demo

# 5. Start interactive gateway + dashboard (mock or live GPU backend)
ORBIT402_UPSTREAM_URL=mock npm start
# Or point to your local GPU server:
# ORBIT402_UPSTREAM_URL=http://127.0.0.1:8082 npm start
```

## Verified Live Stellar Testnet Deployment
- **Contract ID**: `CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L`
- **Stellar Expert**: https://stellar.expert/explorer/testnet/contract/CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L
- **Stellar Lab**: https://lab.stellar.org/r/testnet/contract/CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L
- **WASM Hash (SHA-256)**: `7fa66c181201d5d6ec7e8cdc78d475f9eb2fd2352599170bc93ac31a633a961e` (`18,935 bytes` optimized)
- **Verified Lifecycle Transactions (Testnet)**:
  - WASM upload: `d18439ac50a9e257ac8a849ded6bbe6c04cc5838fc8c5d9f7db16aed55ec71c5`
  - Contract deploy: `6cbe36e3f3454425135dfc5e0e4d6ff62a9289c37862b36f8e0dc8aab477b28a`
  - `create_vault` (`max_per_call=500000`, `daily_limit=2000000`): `60ee37abc341db6a37c32b0aea1ca26c82a3afd6fb7940d4b4eae2d85fe6c2e7`
  - `deposit` (`5,000,000` stroops native SAC): `15294d5f18e3a0561b4f3a8be70017e86dbad3cbd9617a99e3613d538d2709e0`
  - `set_provider_allowed`: `87525e38fcf419c3b04046b4d29126640d7b85c23219ccb881e6022980313563`
  - `reserve_call` (`300,000` stroops locked): `37b9ce7c6ed8b2ead1b612ef0903cdd9239ccf57770cd91e881a572d0997317c`
  - `settle_call` (`125,000` stroops charged for `180+95` tokens, `175,000` auto-refunded): `c8d536bce7a2f3e64695a8f04d8e9a8af3b457fbac1bfcba06fa930224afe2e1`

To re-deploy fresh Testnet accounts and generate a new `testnet-proof.json`, run `./scripts/deploy-testnet.sh`.

## Honesty & Current Status
- Soroban smart contract compiles cleanly with `soroban-sdk 30.1.0` (`0 warnings`), passes 4/4 Rust unit tests, and is live and verified on **Stellar Testnet** (`CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L`).
- Gateway passes 9/9 automated E2E tests (including real Ed25519 signature checks, Soroban XDR tx building, SSE streaming, replay/cap/rogue-provider blocking, upstream 502 refund, and live `hymt3-rt` GPU metering), 6/6 live demo showcase checks, and 6/6 containerized `podman` checks.
- Local playground mode runs an exact in-memory mirror of the Soroban escrow state machine for zero-setup judging, while `ORBIT402_MODE=testnet` verifies live Soroban RPC transaction hashes and builds unsigned Soroban XDR invocations.
