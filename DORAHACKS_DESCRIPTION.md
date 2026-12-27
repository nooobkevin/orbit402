# Orbit402 — Stellar Soroban x402 Metered AI Inference Gateway

**Tagline:** Pay-per-token AI inference with Soroban spending guardrails and atomic unused-escrow refunds.

## Live Interactive Demo (Zero Install)

**Open in your browser:** https://nooobkevin.github.io/orbit402/

The hosted GitHub Pages playground needs no install, backend, wallet, or API key. It verifies the deployed contract and the `reserve_call` / `settle_call` transactions live from Stellar Testnet Horizon, then runs a full in-browser mirror of the Soroban escrow lifecycle and 5-step guardrail suite. Live Testnet RPC proof and the browser sandbox mirror are clearly labeled separately.

## The Problem

Autonomous AI agents need to buy variable-length LLM inference, but they cannot safely hold unbounded wallets.

A prompt injection or infinite loop can drain an API key or hot wallet in seconds.

At the same time, fixed-price HTTP 402 endpoints overcharge variable-length AI calls.

If a provider reserves a worst-case quote without returning the unused balance, 50% to 85% of agent spend is wasted on every call.

## The Solution

Orbit402 pairs a Stellar Soroban escrow contract with an OpenAI-compatible x402 reverse proxy.

Any local GPU inference server such as Ollama, vLLM, llama.cpp or hymt3-rt becomes a metered pay-per-token Stellar USDC or XLM API.

Before inference, the agent locks a bounded quote in escrow.

After inference, the contract settles the exact token cost and atomically refunds the unused escrow back to the agent.

## How It Works

1. The agent sends `POST /v1/chat/completions` without payment.

2. The gateway returns HTTP 402 with a Soroban quote: contract ID, provider, request ID, maximum escrow amount and TTL.

3. The agent signs the canonical reserve authorization with its Stellar Ed25519 key.

4. The gateway verifies the signature and executes `reserve_call` on Soroban, enforcing allowlist, per-call cap, rolling 24-hour budget, replay protection and freeze state.

5. The local GPU generates the completion and returns exact prompt and completion token counts.

6. The gateway calls `settle_call`. The contract pays only the metered token cost and returns the unused escrow automatically.

7. If upstream inference fails, `refund_call` returns 100% of the reserved escrow.

## Why Stellar Soroban

Sub-cent AI refunds only work when settlement is fast and cheap.

Stellar provides deterministic finality in roughly 5 seconds, so reserve, inference and settle complete within a small number of ledger closes.

Stellar base fees are 100 stroops (0.00001 XLM) before modest Soroban resource fees, so returning small unused balances is economically viable.

Soroban enforces spending caps, allowlists, replay protection, emergency freeze and atomic change return in one auditable contract.

Stellar Asset Contract compatibility supports native XLM or Stellar USDC without a custom token bridge.

## Live Stellar Testnet Proof

Verified contract ID: `CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L`

Stellar Expert contract:
https://stellar.expert/explorer/testnet/contract/CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L

Stellar Lab:
https://lab.stellar.org/r/testnet/contract/CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L

Verified `reserve_call` transaction:
https://stellar.expert/explorer/testnet/tx/37b9ce7c6ed8b2ead1b612ef0903cdd9239ccf57770cd91e881a572d0997317c

Verified `settle_call` transaction with 125,000 stroops charged and 175,000 stroops auto-refunded:
https://stellar.expert/explorer/testnet/tx/c8d536bce7a2f3e64695a8f04d8e9a8af3b457fbac1bfcba06fa930224afe2e1

Public repository:
https://github.com/nooobkevin/orbit402

## Judge 60-Second Verification

Fastest path — open the zero-install hosted playground:

https://nooobkevin.github.io/orbit402/

1. Confirm the live green Horizon badges for the contract plus the verified `reserve_call` and `settle_call` transactions.
2. Click **Run 402 → Auto-Refund Flow** to watch HTTP 402 → sandbox `reserve_call` → streaming completion → `settle_call` → automatic refund percentage and receipt JSON.
3. Click **Run 5-Step Verification** to verify metered settlement plus refund, replay block, rogue provider block, per-call cap block, and upstream 502 full refund in-browser.

Or run the local gateway and Live Inspector with one command:

```bash
cd gateway && npm install && ORBIT402_UPSTREAM_URL=mock npm start
```

Open `http://127.0.0.1:4020` or `http://127.0.0.1:4020/dashboard`.

Click **Run Live 402 → Refund Flow** to watch the HTTP 402 challenge, Soroban `reserve_call`, LLM response, `settle_call`, refund percentage and receipt JSON render in real time.

Click **Run Full 5-Step Verification** to test metered settlement plus refund, replay block, rogue provider block, per-call cap block and upstream 502 full refund.

Optionally run the terminal scorecard:

```bash
cd gateway && npm run demo
```

## What Is Included

- Soroban escrow contract in Rust with 4/4 unit tests and an 18,935-byte optimized WASM.

- OpenAI-compatible x402 gateway with JSON and SSE streaming support.

- Zero-dependency Live Inspector with verified Stellar Expert links, real-time lifecycle animation, visual receipt viewer, cumulative refunded stroops and recent settlements.

- Stellar CLI-compatible payment client and end-to-end demo scorecard.

- Docker and Podman Compose packaging for self-hosting.

## Honesty and Current Status

The Soroban contract is deployed and verified on Stellar Testnet.

The static GitHub Pages playground fetches live Stellar Testnet Horizon proof and runs an exact in-browser mirror of the Soroban escrow state machine with deterministic mock completion text.

Set `ORBIT402_MODE=testnet` with the verified contract ID to enable Soroban RPC transaction verification.

Private keys are signed server-side with an ephemeral demo keypair and are never returned to the browser.

The hosted playground never requests, stores, or embeds private keys or webhook tokens. All Rust contract tests, gateway tests, live demo checks and container checks pass without regressions.
