#!/usr/bin/env bash
# Orbit402 — One-command Stellar Testnet deployment & proof transaction script.
# IMPORTANT: Run ONLY after explicit operator approval. Uses Stellar Testnet Friendbot (free test XLM).
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTRACT_DIR="$ROOT_DIR/contracts/budget-escrow"
WASM="$CONTRACT_DIR/target/wasm32v1-none/release/orbit402_budget_escrow.wasm"
PROOF_OUT="$ROOT_DIR/testnet-proof.json"

if ! command -v stellar >/dev/null 2>&1; then
  export PATH="$ROOT_DIR/../.toolchain/cargo/bin:$PATH"
fi

echo "[1/5] Building optimized Soroban WASM..."
(cd "$CONTRACT_DIR" && stellar contract build)

echo "[2/5] Creating & funding Testnet identities (owner, agent, provider)..."
for id in orbit_owner orbit_agent orbit_provider; do
  stellar keys generate "$id" --network testnet --fund 2>/dev/null || stellar keys fund "$id" --network testnet
done
OWNER_ADDR=$(stellar keys address orbit_owner)
AGENT_ADDR=$(stellar keys address orbit_agent)
PROVIDER_ADDR=$(stellar keys address orbit_provider)
NATIVE_SAC=$(stellar contract id asset --asset native --network testnet)

echo "[3/5] Deploying Orbit402BudgetEscrow to Stellar Testnet..."
CONTRACT_ID=$(stellar contract deploy --wasm "$WASM" --source orbit_owner --network testnet)
echo "Deployed CONTRACT_ID=$CONTRACT_ID"

echo "[4/5] Running live Testnet lifecycle (create_vault -> deposit -> allow_provider -> reserve_call -> settle_call)..."
stellar contract invoke --id "$CONTRACT_ID" --source orbit_owner --network testnet -- \
  create_vault --owner "$OWNER_ADDR" --agent "$AGENT_ADDR" --token "$NATIVE_SAC" \
  --max_per_call 500000 --daily_limit 2000000

stellar contract invoke --id "$CONTRACT_ID" --source orbit_owner --network testnet -- \
  deposit --owner "$OWNER_ADDR" --agent "$AGENT_ADDR" --amount 5000000

stellar contract invoke --id "$CONTRACT_ID" --source orbit_owner --network testnet -- \
  set_provider_allowed --owner "$OWNER_ADDR" --agent "$AGENT_ADDR" --provider "$PROVIDER_ADDR" --allowed true

REQ_ID=$(openssl rand -hex 32)
RESP_HASH=$(printf 'orbit402-testnet-verified' | sha256sum | awk '{print $1}')

stellar contract invoke --id "$CONTRACT_ID" --source orbit_agent --network testnet -- \
  reserve_call --agent "$AGENT_ADDR" --provider "$PROVIDER_ADDR" --request_id "$REQ_ID" \
  --max_amount 300000 --ttl_secs 300

stellar contract invoke --id "$CONTRACT_ID" --source orbit_provider --network testnet -- \
  settle_call --provider "$PROVIDER_ADDR" --request_id "$REQ_ID" \
  --actual_amount 125000 --prompt_tokens 180 --completion_tokens 95 --response_hash "$RESP_HASH"

echo "[5/5] Writing verifiable proof manifest to $PROOF_OUT"
cat > "$PROOF_OUT" <<JSON
{
  "network": "testnet",
  "contractId": "$CONTRACT_ID",
  "nativeTokenSac": "$NATIVE_SAC",
  "owner": "$OWNER_ADDR",
  "agent": "$AGENT_ADDR",
  "provider": "$PROVIDER_ADDR",
  "sampleRequestId": "$REQ_ID",
  "stellarExpertContract": "https://stellar.expert/explorer/testnet/contract/$CONTRACT_ID"
}
JSON
cat "$PROOF_OUT"
