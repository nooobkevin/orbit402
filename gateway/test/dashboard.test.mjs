import test from 'node:test';
import assert from 'node:assert/strict';
import { createOrbit402Server } from '../src/server.mjs';
import { VERIFIED_TESTNET_DEPLOYMENT } from '../src/deployment.mjs';

async function startTestServer(opts = {}) {
  const app = createOrbit402Server(opts);
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  return { ...app, url: `http://127.0.0.1:${port}` };
}

test('dashboard serves valid HTML and parseable inline JS at / and /dashboard', async () => {
  const app = await startTestServer({ upstreamUrl: 'mock' });
  try {
    for (const route of ['/', '/dashboard']) {
      const response = await fetch(`${app.url}${route}`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type') || '', /^text\/html/);
      const html = await response.text();
      assert.match(html, /Orbit402 — Live Inspector &amp; Playground|Orbit402 — Live Inspector & Playground/);
      assert.ok(html.includes(VERIFIED_TESTNET_DEPLOYMENT.contractId));
      assert.ok(html.includes('Run Live 402'));
      assert.ok(html.includes('proofList'));
      assert.ok(!html.includes('demoAgentSecret'));
      assert.ok(!html.includes('managedAgentSecrets'));
      const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
      assert.ok(scriptMatch, 'dashboard must contain one inline script');
      assert.doesNotThrow(() => new Function(scriptMatch[1]), 'inline dashboard JavaScript must parse');
    }
  } finally {
    app.server.close();
  }
});

test('state and deployment APIs expose verified Testnet proof without private keys', async () => {
  const app = await startTestServer({ upstreamUrl: 'mock' });
  try {
    const state = await fetch(`${app.url}/api/state`).then((response) => response.json());
    assert.equal(state.deployment.contractId, VERIFIED_TESTNET_DEPLOYMENT.contractId);
    assert.equal(state.deployment.network, 'testnet');
    assert.equal(state.deployment.transactions.length, 7);
    assert.match(state.deployment.explorerContractUrl, /^https:\/\/stellar\.expert\/explorer\/testnet\/contract\//);
    assert.match(state.deployment.labContractUrl, /^https:\/\/lab\.stellar\.org\/r\/testnet\/contract\//);
    assert.ok(Array.isArray(state.managedAgents));
    assert.ok(state.managedAgents.includes(state.demoAgentPublicKey));
    assert.equal(Object.hasOwn(state, 'demoAgentSecret'), false);
    assert.equal(Object.hasOwn(state, 'managedAgentSecrets'), false);

    const deployment = await fetch(`${app.url}/api/deployment`).then((response) => response.json());
    assert.equal(deployment.contractId, VERIFIED_TESTNET_DEPLOYMENT.contractId);
    assert.equal(deployment.transactions.length, 7);
  } finally {
    app.server.close();
  }
});
