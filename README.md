[![CI](https://github.com/nooobkevin/orbit402/actions/workflows/ci.yml/badge.svg)](https://github.com/nooobkevin/orbit402/actions/workflows/ci.yml)

# Orbit402 — Stellar Soroban x402 Metered AI Inference Gateway & Agent Budget Guardrail

Orbit402 solves two real bottlenecks in autonomous AI agent commerce:

1. **Agents cannot safely hold unbounded wallets** — a prompt injection or infinite loop can drain an API key or hot wallet in seconds.
2. **Fixed-price HTTP 402 endpoints overcharge variable-length LLM calls** — reserving a worst-case quote without atomic change return wastes 50%–85% of agent spend.

Orbit402 pairs a **Stellar Soroban smart contract** (`Orbit402BudgetEscrow`) with a drop-in **OpenAI-compatible x402 reverse proxy** (`gateway/`) and a zero-dependency **Live Inspector & Playground UI**. Any self-hosted GPU inference engine (`hymt3-rt`, `llama.cpp`, `vLLM`, `Ollama`) becomes a pay-per-token Stellar USDC/XLM API with on-chain spending guardrails and automatic unused-escrow refunds.

## Live Zero-Install Interactive Playground

**Open the hosted playground:** https://nooobkevin.github.io/orbit402/

![Orbit402 Live Inspector Playground](docs/screenshot-playground.png)

The GitHub Pages edition is 100% static, zero-dependency, and requires no install, backend, wallet, or secret. It fetches **live Stellar Testnet Horizon verification** for contract `CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L` and the verified `reserve_call` / `settle_call` transactions, showing green ledger badges only after Horizon confirms `successful: true` plus the XDR-decoded contract and function match. It then runs an exact browser-side mirror of the Soroban escrow state machine through HTTP 402 → `reserve_call` → streaming completion → `settle_call` → automatic refund and the full 5-step guardrail suite. The page clearly labels live Testnet RPC proof separately from the in-browser sandbox mirror.

## Why Stellar Soroban Makes Sub-Cent AI Refunds Viable

Metered AI inference has a unique payment shape: the provider must reserve a worst-case quote before generation, then settle the exact token cost after generation. That leaves 50%–85% of the reserved escrow unused on a typical call. Returning that change only works economically if settlement is **fast** and **cheap**:

- **Fast deterministic finality:** Stellar closes ledgers in roughly 5 seconds, so `reserve_call` → inference → `settle_call` completes within a small number of ledger closes instead of waiting on probabilistic confirmations.
- **Low network and Soroban fees:** Stellar's base fee is 100 stroops (`0.00001 XLM`) before modest Soroban resource fees, so returning a few thousand stroops of unused escrow is not eaten by gas.
- **Atomic guardrails + change return:** Soroban enforces allowlists, per-call caps, rolling 24-hour budgets, replay protection, owner freeze, and exact settlement in one auditable contract. `settle_call` transfers only the metered cost and returns unused escrow atomically.
- **Stellar Asset Contract compatibility:** The same escrow works with native XLM SAC or Stellar USDC SAC, so agents and providers do not need a custom token bridge.
- **Better than the alternatives:** Fixed-price x402 overcharges variable-length LLM calls; worst-case escrow without refunds locks up working capital; off-chain credits reintroduce custodial and chargeback risk. Fast, low-fee Soroban settlement makes per-call escrow plus automatic change return practical at sub-cent granularity.

## Architecture & Payment Lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant Agent
    participant Gateway as Orbit402 x402 Gateway
    participant Escrow as Soroban Budget Escrow
    participant GPU as Local GPU / LLM

    Agent->>Gateway: POST /v1/chat/completions without X-PAYMENT
    Gateway-->>Agent: HTTP 402 + quote (contractId, requestId, maxAmountRequired, ttlSecs)
    Agent->>Agent: Sign canonical reserve authorization with Stellar Ed25519 key
    Agent->>Gateway: Retry POST with X-PAYMENT
    Gateway->>Escrow: reserve_call(agent, provider, requestId, maxAmount, ttl)
    Note over Escrow: Check allowlist, per-call cap,<br/>rolling 24h budget, replay and freeze
    Escrow-->>Gateway: Reservation OPEN · maxAmount locked
    Gateway->>GPU: POST /v1/chat/completions
    GPU-->>Gateway: Completion + token usage
    Gateway->>Escrow: settle_call(provider, requestId, actualAmount, promptTokens, completionTokens, responseHash)
    Note over Escrow: Transfer exact metered cost to provider<br/>auto-refund unused escrow and restore 24h quota
    Escrow-->>Gateway: Receipt (chargedAmount, refundedAmount)
    Gateway-->>Agent: HTTP 200 + X-PAYMENT-RESPONSE receipt
    alt Upstream failure or timeout
        Gateway->>Escrow: refund_call(provider, requestId)
        Escrow-->>Gateway: 100% escrow refunded
        Gateway-->>Agent: HTTP 502 + refundedStroops
    else Reservation abandoned
        Agent->>Escrow: refund_call(agent, requestId) after expiry
        Escrow-->>Agent: 100% escrow refunded
    end
```

## Judge 60-Second Verification

### Fastest path: zero-install hosted playground

Open **https://nooobkevin.github.io/orbit402/** in any modern browser.

1. Wait for both Horizon transaction badges and the contract badge to turn green (`reserve_call` ledger `#6,475,702`, `settle_call` ledger `#6,475,703`).
2. Click **Run 402 → Auto-Refund Flow** to watch the full 402 → reserve → streaming completion → settle → automatic refund cycle and inspect the receipt JSON.
3. Click **Run 5-Step Verification** to execute metered settlement + refund, replay 409, rogue-provider 403, per-call-cap 403, and upstream 502 full refund directly in the browser sandbox mirror.

### Local gateway option (exact one command)

```bash
cd gateway && npm install && ORBIT402_UPSTREAM_URL=mock npm start
```

Open `http://127.0.0.1:4020` (or `http://127.0.0.1:4020/dashboard`).

### 2. Watch the full payment lifecycle in the browser

- **Verify the live contract:** The deployment panel shows contract ID `CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L`, network `Stellar Testnet`, and seven verified Stellar Expert lifecycle transaction links.
- **Click “Run Live 402 → Refund Flow”:** The browser executes a real `POST /v1/chat/completions` cycle and animates: HTTP 402 challenge → Ed25519 authorization → Soroban escrow `reserve_call` → LLM response → `settle_call` → automatic unused-token refund percentage.
- **Inspect the receipt:** The visual receipt renders reserved, charged, and refunded stroops, a charged-vs-refunded split bar, token counts, the LLM response, and the exact `X-PAYMENT-RESPONSE` receipt JSON.
- **Check live ledger state:** Recent settlements, escrow event feed, and cumulative refunded stroops update immediately.
- **Click “Run Full 5-Step Verification”:** Runs 402 → sign → 200 + auto-refund, replay 409, rogue-provider 403, per-call-cap 403, and upstream 502 full refund. All five must pass.

### 3. Terminal scorecard (optional)

```bash
cd gateway && npm run demo
```

Runs the 6-scenario judge scorecard: metered call + refund, replay block, rogue provider block, per-call cap block, upstream 502 full refund, and CLI end-to-end execution.

### Verified Testnet Links

- **Contract ID:** `CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L`
- **Stellar Expert Contract:** https://stellar.expert/explorer/testnet/contract/CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L
- **Stellar Lab:** https://lab.stellar.org/r/testnet/contract/CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L
- **Live `reserve_call` TX:** https://stellar.expert/explorer/testnet/tx/37b9ce7c6ed8b2ead1b612ef0903cdd9239ccf57770cd91e881a572d0997317c
- **Live `settle_call` TX (`125,000` charged / `175,000` auto-refunded):** https://stellar.expert/explorer/testnet/tx/c8d536bce7a2f3e64695a8f04d8e9a8af3b457fbac1bfcba06fa930224afe2e1
- **Public repository:** https://github.com/nooobkevin/orbit402

> **Local demo honesty:** The zero-setup playground runs an exact in-memory mirror of the Soroban escrow state machine. Set `ORBIT402_MODE=testnet ORBIT402_CONTRACT_ID=CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L` to enable Soroban RPC transaction verification. Browser demo signing happens server-side with an ephemeral demo keypair; private keys are never returned to `/api/state` or embedded in the page.

## Key Capabilities

- **Soroban Budget Escrow Contract (`contracts/budget-escrow`)** — compiled with `soroban-sdk 30.1.0` to an `18,935`-byte optimized WASM:
  - SAC token compatible (works with native XLM SAC or Stellar USDC SAC).
  - **Per-call cap**, **rolling 24-hour spending window**, **provider allowlist**, **owner kill-switch (`set_frozen`)**, and **32-byte `request_id` replay protection**.
  - **Atomic metered settlement (`settle_call`)**: transfers exact token cost to provider and returns unused escrow + restores 24h quota automatically.
  - **Fault-tolerant refunds (`refund_call`)**: provider refunds immediately on upstream 5xx/timeout; agent or owner can reclaim funds after `expiry`.
- **x402 Reverse Proxy & Live Inspector (`gateway/`)**:
  - Drop-in OpenAI `/v1/chat/completions` support (both JSON and SSE streaming).
  - Verified with real `@stellar/stellar-sdk` Ed25519 signatures and Soroban RPC transaction verifier (`src/stellar-rpc.mjs`).
  - Verified live against `hymt3-rt` (AMD Radeon 890M custom HIP runtime) as well as mock mode.
  - Zero-dependency web inspector at `http://127.0.0.1:4020` and `/dashboard` with real-time 402 → reserve → settle → refund visualization, visual receipt JSON, recent settlements, cumulative refunded stroops, attack tests, vault controls, and verified Stellar Expert links.

## Quickstart

```bash
# 1. Run Soroban Rust contract unit tests
cd contracts/budget-escrow
cargo test

# 2. Build optimized Soroban WASM
stellar contract build

# 3. Run Gateway E2E + dashboard tests
cd ../../gateway
npm install
npm test

# 4. Run one-command 6-scenario + CLI verification scorecard
npm run demo

# 5. Start interactive gateway + Live Inspector (mock or live GPU backend)
ORBIT402_UPSTREAM_URL=mock npm start
# Or point to your local GPU server:
# ORBIT402_UPSTREAM_URL=http://127.0.0.1:8082 npm start
```

## Verified Live Stellar Testnet Deployment

- **Contract ID:** `CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L`
- **Stellar Expert:** https://stellar.expert/explorer/testnet/contract/CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L
- **Stellar Lab:** https://lab.stellar.org/r/testnet/contract/CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L
- **WASM Hash (SHA-256):** `7fa66c181201d5d6ec7e8cdc78d475f9eb2fd2352599170bc93ac31a633a961e` (`18,935 bytes` optimized)

| Lifecycle step | Verified detail | Testnet transaction |
| --- | --- | --- |
| WASM upload | Optimized contract binary | [`d18439ac…71c5`](https://stellar.expert/explorer/testnet/tx/d18439ac50a9e257ac8a849ded6bbe6c04cc5838fc8c5d9f7db16aed55ec71c5) |
| Contract deploy | `Orbit402BudgetEscrow` | [`6cbe36e3…7b28a`](https://stellar.expert/explorer/testnet/tx/6cbe36e3f3454425135dfc5e0e4d6ff62a9289c37862b36f8e0dc8aab477b28a) |
| `create_vault` | `max_per_call=500,000`, `daily_limit=2,000,000` | [`60ee37ab…6c2e7`](https://stellar.expert/explorer/testnet/tx/60ee37abc341db6a37c32b0aea1ca26c82a3afd6fb7940d4b4eae2d85fe6c2e7) |
| `deposit` | `5,000,000` stroops native SAC | [`15294d5f…09e0`](https://stellar.expert/explorer/testnet/tx/15294d5f18e3a0561b4f3a8be70017e86dbad3cbd9617a99e3613d538d2709e0) |
| `set_provider_allowed` | Inference provider allowlisted | [`87525e38…3563`](https://stellar.expert/explorer/testnet/tx/87525e38fcf419c3b04046b4d29126640d7b85c23219ccb881e6022980313563) |
| `reserve_call` | `300,000` stroops locked | [`37b9ce7c…317c`](https://stellar.expert/explorer/testnet/tx/37b9ce7c6ed8b2ead1b612ef0903cdd9239ccf57770cd91e881a572d0997317c) |
| `settle_call` | `125,000` charged for `180+95` tokens; `175,000` auto-refunded | [`c8d536bc…e2e1`](https://stellar.expert/explorer/testnet/tx/c8d536bce7a2f3e64695a8f04d8e9a8af3b457fbac1bfcba06fa930224afe2e1) |

To re-deploy fresh Testnet accounts and generate a new `testnet-proof.json`, run `./scripts/deploy-testnet.sh`.

## Honesty & Current Status

- Soroban smart contract compiles cleanly with `soroban-sdk 30.1.0` (`0 warnings`), passes 4/4 Rust unit tests, and is live and verified on **Stellar Testnet** (`CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L`).
- Gateway passes automated E2E + dashboard tests (including real Ed25519 signature checks, Soroban XDR tx building, SSE streaming, replay/cap/rogue-provider blocking, upstream 502 refund, live `hymt3-rt` GPU metering, dashboard HTML/JS validity, and no-secret `/api/state` checks), 6/6 live demo showcase checks, and 6/6 containerized `podman` checks.
- Local playground mode runs an exact in-memory mirror of the Soroban escrow state machine for zero-setup judging, while `ORBIT402_MODE=testnet` verifies live Soroban RPC transaction hashes and builds unsigned Soroban XDR invocations.
- The static GitHub Pages playground fetches live Stellar Testnet Horizon transaction and operation XDR proof, then runs the same escrow state-machine mirror entirely in-browser with deterministic mock completion text. It never requests, stores, or embeds private keys or webhook tokens.
