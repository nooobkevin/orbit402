# AGENTS.md — Orbit402 Agent & Judge Quickstart

Orbit402 turns any OpenAI-compatible local GPU server (Ollama, vLLM, llama.cpp, `hymt3-rt`) into a metered **HTTP 402 (`x402`)** endpoint backed by a **Stellar Soroban** spending-guardrail escrow contract.

## Protocol Flow for Autonomous Agents
1. Send `POST /v1/chat/completions` without `X-PAYMENT`.
2. Receive `HTTP 402 Payment Required` with base64 `X-PAYMENT-REQUIRED` header and JSON `accepts[0]` quote (`contractId`, `payTo`, `requestId`, `maxAmountRequired`, `ttlSecs`).
3. Sign `orbit402:reserve:v1|<contractId>|<networkPassphrase>|<agent>|<provider>|<requestId>|<maxAmount>|<ttlSecs>` with your Stellar Ed25519 key (and submit `reserve_call` on Soroban in `testnet`/`mainnet` mode).
4. Retry `POST /v1/chat/completions` with `X-PAYMENT: <base64-json>`.
5. Receive `HTTP 200` (JSON or SSE stream) plus `X-PAYMENT-RESPONSE` containing the exact metered receipt (`chargedAmount`, `refundedAmount`, `promptTokens`, `completionTokens`, `responseHash`).

## Local Verification Commands
- Soroban Rust contract tests:
  `cd contracts/budget-escrow && cargo test`
- Soroban optimized WASM build:
  `cd contracts/budget-escrow && stellar contract build`
- Gateway E2E integration tests:
  `cd gateway && npm test`
- One-command 5-scenario + CLI judge scorecard demo:
  `cd gateway && npm run demo`
- Run interactive web console + gateway locally:
  `cd gateway && ORBIT402_UPSTREAM_URL=mock npm start` (open `http://127.0.0.1:4020`)
- Connect to a live local OpenAI-compatible GPU server (e.g., `hymt3-rt` or Ollama):
  `cd gateway && ORBIT402_UPSTREAM_URL=http://127.0.0.1:8082 npm start`
