import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Account, Keypair, Networks } from '@stellar/stellar-sdk';
import { createOrbit402Server } from '../src/server.mjs';
import { callOrbit402Inference } from '../src/demo-client.mjs';
import { SorobanRpcClient } from '../src/stellar-rpc.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(__dirname, '..', 'src', 'cli.mjs');

async function startTestServer(opts = {}) {
  const app = createOrbit402Server(opts);
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  return { ...app, url: `http://127.0.0.1:${port}` };
}

test('x402 end-to-end: 402 quote -> signed reserve -> metered inference -> automatic change refund', async () => {
  const app = await startTestServer({ upstreamUrl: 'mock' });
  try {
    const before = app.ledger.getVault(app.demoAgent.publicKey());
    const res = await callOrbit402Inference({
      gatewayUrl: app.url,
      agentSecret: app.demoAgent.secret(),
      messages: [{ role: 'user', content: 'Translate to Chinese: Good morning!' }],
      maxTokens: 200,
    });

    assert.equal(res.status, 200);
    assert.ok(res.receipt, 'X-PAYMENT-RESPONSE receipt header must be present');
    assert.ok(BigInt(res.receipt.chargedAmount) > 0n);
    assert.ok(BigInt(res.receipt.refundedAmount) > 0n, 'Unused escrow must be refunded automatically');
    assert.equal(
      BigInt(res.receipt.chargedAmount) + BigInt(res.receipt.refundedAmount),
      BigInt(res.receipt.reservedAmount),
    );

    const after = app.ledger.getVault(app.demoAgent.publicKey());
    assert.equal(after.locked, '0');
    assert.equal(
      BigInt(before.balance) - BigInt(after.balance),
      BigInt(res.receipt.chargedAmount),
    );
  } finally {
    app.server.close();
  }
});

test('guardrails block replay attack, rogue provider, per-call cap, and kill-switch freeze', async () => {
  const app = await startTestServer({ upstreamUrl: 'mock' });
  try {
    const ok = await callOrbit402Inference({
      gatewayUrl: app.url,
      agentSecret: app.demoAgent.secret(),
      messages: [{ role: 'user', content: 'Hello Stellar' }],
      maxTokens: 64,
    });
    assert.equal(ok.status, 200);

    const replay = await fetch(`${app.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PAYMENT': ok.xPayment },
      body: JSON.stringify({ model: 'hy-mt3-1.8b', messages: [{ role: 'user', content: 'Hello Stellar' }], max_tokens: 64 }),
    });
    assert.equal(replay.status, 409);
    assert.equal((await replay.json()).error, 'REPLAY_REQUEST_ID');

    const rogue = await callOrbit402Inference({
      gatewayUrl: app.url,
      agentSecret: app.demoAgent.secret(),
      messages: [{ role: 'user', content: 'Rogue test' }],
      maxTokens: 64,
      overrideProvider: app.demoRogueProvider.publicKey(),
    });
    assert.equal(rogue.status, 403);
    assert.equal(rogue.payload.error, 'PROVIDER_NOT_ALLOWED');

    const overCap = await callOrbit402Inference({
      gatewayUrl: app.url,
      agentSecret: app.demoAgent.secret(),
      messages: [{ role: 'user', content: 'Huge request' }],
      maxTokens: 64,
      overrideMaxAmount: 900_000n,
    });
    assert.equal(overCap.status, 403);
    assert.equal(overCap.payload.error, 'EXCEEDS_PER_CALL_LIMIT');

    app.ledger.setFrozen(app.demoAgent.publicKey(), true);
    const frozen = await callOrbit402Inference({
      gatewayUrl: app.url,
      agentSecret: app.demoAgent.secret(),
      messages: [{ role: 'user', content: 'After freeze' }],
      maxTokens: 64,
    });
    assert.equal(frozen.status, 403);
    assert.equal(frozen.payload.error, 'VAULT_FROZEN');
  } finally {
    app.server.close();
  }
});

test('upstream inference failure triggers atomic full refund to agent vault', async () => {
  const app = await startTestServer({ upstreamUrl: 'mock' });
  try {
    const before = app.ledger.getVault(app.demoAgent.publicKey());
    const failed = await callOrbit402Inference({
      gatewayUrl: app.url,
      agentSecret: app.demoAgent.secret(),
      messages: [{ role: 'user', content: '__FORCE_UPSTREAM_ERROR__' }],
      maxTokens: 64,
    });
    assert.equal(failed.status, 502);
    assert.equal(failed.payload.error, 'UPSTREAM_INFERENCE_FAILED_REFUNDED');

    const after = app.ledger.getVault(app.demoAgent.publicKey());
    assert.equal(after.balance, before.balance);
    assert.equal(after.locked, '0');
    assert.equal(after.windowSpent, before.windowSpent);
  } finally {
    app.server.close();
  }
});

test('SSE streaming inference returns receipt header and exact metered settlement', async () => {
  const app = await startTestServer({ upstreamUrl: 'mock' });
  try {
    const res = await callOrbit402Inference({
      gatewayUrl: app.url,
      agentSecret: app.demoAgent.secret(),
      messages: [{ role: 'user', content: 'Stream me a greeting' }],
      maxTokens: 64,
      stream: true,
    });
    assert.equal(res.status, 200);
    assert.ok(res.receipt);
    assert.match(res.payload, /data: \[DONE\]/);
    assert.match(res.payload, /orbit402_receipt/);
  } finally {
    app.server.close();
  }
});

test('forged Stellar signature is rejected with 403 INVALID_SIGNATURE', async () => {
  const app = await startTestServer({ upstreamUrl: 'mock' });
  try {
    const fakeAgent = Keypair.random();
    const forgedPayload = {
      scheme: 'stellar-soroban-x402-v1',
      agent: app.demoAgent.publicKey(),
      provider: app.providerAddress,
      requestId: 'a'.repeat(64),
      maxAmount: '100000',
      ttlSecs: 120,
      signature: Buffer.from(fakeAgent.sign(Buffer.from('wrong'))).toString('base64'),
    };
    const resp = await fetch(`${app.url}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-PAYMENT': Buffer.from(JSON.stringify(forgedPayload)).toString('base64'),
      },
      body: JSON.stringify({ model: 'hy-mt3-1.8b', messages: [{ role: 'user', content: 'hi' }], max_tokens: 64 }),
    });
    assert.equal(resp.status, 403);
    assert.equal((await resp.json()).error, 'INVALID_SIGNATURE');
  } finally {
    app.server.close();
  }
});

test('SorobanRpcClient builds valid unsigned XDR transactions for reserve_call, settle_call, and refund_call', () => {
  const agent = Keypair.random();
  const provider = Keypair.random();
  // Valid synthetic Stellar contract strkey (56 chars starting with C)
  const client = new SorobanRpcClient({
    contractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    networkPassphrase: Networks.TESTNET,
  });
  const src = new Account(agent.publicKey(), '100');
  const reqId = '11'.repeat(32);
  const respHash = 'aa'.repeat(32);

  const opReserve = client.buildReserveCallOperation({
    agent: agent.publicKey(),
    provider: provider.publicKey(),
    requestIdHex: reqId,
    maxAmount: 300_000n,
    ttlSecs: 120,
  });
  const txReserve = client.buildUnsignedTx(src, opReserve);
  assert.ok(txReserve.toXDR().length > 100);

  const opSettle = client.buildSettleCallOperation({
    provider: provider.publicKey(),
    requestIdHex: reqId,
    actualAmount: 120_000n,
    promptTokens: 80,
    completionTokens: 45,
    responseHashHex: respHash,
  });
  const txSettle = client.buildUnsignedTx(new Account(provider.publicKey(), '200'), opSettle);
  assert.ok(txSettle.toXDR().length > 100);

  const opRefund = client.buildRefundCallOperation({
    caller: provider.publicKey(),
    requestIdHex: reqId,
  });
  const txRefund = client.buildUnsignedTx(new Account(provider.publicKey(), '201'), opRefund);
  assert.ok(txRefund.toXDR().length > 100);
});

test('POST /api/demo/limits updates vault guardrails live and enforces new caps immediately', async () => {
  const app = await startTestServer({ upstreamUrl: 'mock' });
  try {
    const updateResp = await fetch(`${app.url}/api/demo/limits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agent: app.demoAgent.publicKey(),
        maxPerCall: '20000',
        dailyLimit: '100000',
      }),
    });
    assert.equal(updateResp.status, 200);
    const updated = await updateResp.json();
    assert.equal(updated.vault.maxPerCall, '20000');
    assert.equal(updated.vault.dailyLimit, '100000');

    const blocked = await callOrbit402Inference({
      gatewayUrl: app.url,
      agentSecret: app.demoAgent.secret(),
      messages: [{ role: 'user', content: 'Should exceed lowered per-call cap' }],
      maxTokens: 128,
    });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.payload.error, 'EXCEEDS_PER_CALL_LIMIT');

    const invalidResp = await fetch(`${app.url}/api/demo/limits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxPerCall: '500000', dailyLimit: '100000' }),
    });
    assert.equal(invalidResp.status, 400);
    assert.equal((await invalidResp.json()).error, 'INVALID_LIMITS');

    const missingResp = await fetch(`${app.url}/api/demo/limits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agent: Keypair.random().publicKey(),
        maxPerCall: '50000',
        dailyLimit: '200000',
      }),
    });
    assert.equal(missingResp.status, 404);
    assert.equal((await missingResp.json()).error, 'VAULT_NOT_FOUND');
  } finally {
    app.server.close();
  }
});

test('POST /api/demo/vault creates custom agent vaults and supports signing and metered calls', async () => {
  const app = await startTestServer({ upstreamUrl: 'mock' });
  try {
    const createResp = await fetch(`${app.url}/api/demo/vault`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        maxPerCall: '250000',
        dailyLimit: '1000000',
        initialDeposit: '3000000',
      }),
    });
    assert.equal(createResp.status, 201);
    const created = await createResp.json();
    assert.equal(created.managedInDemo, true);
    assert.ok(created.agentPublicKey.startsWith('G'));
    assert.ok(created.agentSecret.startsWith('S'));
    assert.equal(created.vault.maxPerCall, '250000');
    assert.equal(created.vault.dailyLimit, '1000000');
    assert.equal(created.vault.balance, '3000000');

    const signResp = await fetch(`${app.url}/api/demo/sign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agent: created.agentPublicKey,
        maxAmount: '100000',
        ttlSecs: 120,
      }),
    });
    assert.equal(signResp.status, 200);
    const signed = await signResp.json();
    assert.equal(signed.auth.agent, created.agentPublicKey);

    const inference = await callOrbit402Inference({
      gatewayUrl: app.url,
      agentSecret: created.agentSecret,
      messages: [{ role: 'user', content: 'Custom vault metered call' }],
      maxTokens: 128,
    });
    assert.equal(inference.status, 200);
    assert.equal(inference.receipt.agent, created.agentPublicKey);
    assert.ok(BigInt(inference.receipt.refundedAmount) > 0n);

    const externalAgent = Keypair.random();
    const extResp = await fetch(`${app.url}/api/demo/vault`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agent: externalAgent.publicKey(),
        maxPerCall: '400000',
        dailyLimit: '1200000',
        initialDeposit: '2000000',
      }),
    });
    assert.equal(extResp.status, 201);
    const extJson = await extResp.json();
    assert.equal(extJson.managedInDemo, false);
    assert.equal(extJson.agentSecret, null);

    const dupResp = await fetch(`${app.url}/api/demo/vault`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent: externalAgent.publicKey() }),
    });
    assert.equal(dupResp.status, 409);
    assert.equal((await dupResp.json()).error, 'VAULT_EXISTS');

    const badKeyResp = await fetch(`${app.url}/api/demo/vault`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent: 'NOT_A_VALID_STELLAR_KEY' }),
    });
    assert.equal(badKeyResp.status, 400);
    assert.equal((await badKeyResp.json()).error, 'INVALID_AGENT_KEY');
  } finally {
    app.server.close();
  }
});

test('CLI (src/cli.mjs) executes 402 -> sign -> 200 inference and rejects missing secret', async () => {
  const app = await startTestServer({ upstreamUrl: 'mock' });
  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        cliPath,
        '--url',
        app.url,
        '--secret',
        app.demoAgent.secret(),
        '--max-tokens',
        '96',
        '--prompt',
        'CLI test prompt for Orbit402',
      ],
      { env: { ...process.env, ORBIT402_AGENT_SECRET: '' } },
    );
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.status, 200);
    assert.ok(parsed.receipt);
    assert.equal(parsed.receipt.agent, app.demoAgent.publicKey());
    assert.ok(BigInt(parsed.receipt.chargedAmount) > 0n);
    assert.ok(BigInt(parsed.receipt.refundedAmount) > 0n);
    assert.ok(parsed.payload.choices[0].message.content.includes('CLI test prompt'));

    await assert.rejects(
      execFileAsync(process.execPath, [cliPath, '--url', app.url], {
        env: { ...process.env, ORBIT402_AGENT_SECRET: '' },
      }),
      (err) => err.code === 1 && /Missing --secret/.test(err.stderr),
    );
  } finally {
    app.server.close();
  }
});
