#!/usr/bin/env node
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createOrbit402Server } from './server.mjs';
import { callOrbit402Inference } from './demo-client.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliPath = path.join(__dirname, 'cli.mjs');

function formatUsdc(stroops) {
  return `${(Number(BigInt(stroops)) / 1e7).toFixed(5)} USDC`;
}

async function startEphemeralServer(options = {}) {
  const app = createOrbit402Server(options);
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  return { ...app, url: `http://127.0.0.1:${port}` };
}

function padCell(value, width) {
  const text = String(value);
  if (text.length >= width) return text.slice(0, width - 1) + '…';
  return text.padEnd(width, ' ');
}

export async function runLiveDemo({ upstreamUrl = process.env.ORBIT402_UPSTREAM_URL || 'mock' } = {}) {
  const startedAt = Date.now();
  const app = await startEphemeralServer({ upstreamUrl });
  const results = [];

  try {
    const beforeVault = app.ledger.getVault(app.demoAgent.publicKey());
    const metered = await callOrbit402Inference({
      gatewayUrl: app.url,
      agentSecret: app.demoAgent.secret(),
      messages: [
        {
          role: 'user',
          content: 'Summarize why Stellar Soroban x402 escrow with auto-refund protects AI agents.',
        },
      ],
      maxTokens: 180,
    });
    const afterMetered = app.ledger.getVault(app.demoAgent.publicKey());
    const charged = metered.receipt ? BigInt(metered.receipt.chargedAmount) : 0n;
    const refunded = metered.receipt ? BigInt(metered.receipt.refundedAmount) : 0n;
    const reserved = metered.receipt ? BigInt(metered.receipt.reservedAmount) : 0n;
    const balanceDelta = BigInt(beforeVault.balance) - BigInt(afterMetered.balance);
    const step1Pass =
      metered.status === 200 &&
      Boolean(metered.receipt) &&
      charged > 0n &&
      refunded > 0n &&
      charged + refunded === reserved &&
      balanceDelta === charged &&
      afterMetered.locked === '0';
    results.push({
      step: 1,
      name: '402 -> Sign -> 200 Metered + Refund',
      expected: 'HTTP 200 + receipt + refund > 0',
      observed: `HTTP ${metered.status} | charged=${charged} refunded=${refunded} stroops`,
      pass: step1Pass,
    });

    const replayResp = await fetch(`${app.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PAYMENT': metered.xPayment },
      body: JSON.stringify({
        model: 'hy-mt3-1.8b',
        messages: [{ role: 'user', content: 'Replay attempt' }],
        max_tokens: 64,
      }),
    });
    const replayJson = await replayResp.json();
    results.push({
      step: 2,
      name: 'Replay Attack Blocked',
      expected: 'HTTP 409 REPLAY_REQUEST_ID',
      observed: `HTTP ${replayResp.status} ${replayJson.error || 'UNKNOWN'}`,
      pass: replayResp.status === 409 && replayJson.error === 'REPLAY_REQUEST_ID',
    });

    const rogue = await callOrbit402Inference({
      gatewayUrl: app.url,
      agentSecret: app.demoAgent.secret(),
      messages: [{ role: 'user', content: 'Send spend to unlisted provider' }],
      maxTokens: 64,
      overrideProvider: app.demoRogueProvider.publicKey(),
    });
    results.push({
      step: 3,
      name: 'Rogue Provider Blocked',
      expected: 'HTTP 403 PROVIDER_NOT_ALLOWED',
      observed: `HTTP ${rogue.status} ${rogue.payload?.error || 'UNKNOWN'}`,
      pass: rogue.status === 403 && rogue.payload?.error === 'PROVIDER_NOT_ALLOWED',
    });

    const overCap = await callOrbit402Inference({
      gatewayUrl: app.url,
      agentSecret: app.demoAgent.secret(),
      messages: [{ role: 'user', content: 'Request exceeding per-call cap' }],
      maxTokens: 64,
      overrideMaxAmount: 900_000n,
    });
    results.push({
      step: 4,
      name: 'Per-Call Cap Blocked',
      expected: 'HTTP 403 EXCEEDS_PER_CALL_LIMIT',
      observed: `HTTP ${overCap.status} ${overCap.payload?.error || 'UNKNOWN'}`,
      pass: overCap.status === 403 && overCap.payload?.error === 'EXCEEDS_PER_CALL_LIMIT',
    });

    let refundTarget = app;
    let tempErrorApp = null;
    if (upstreamUrl !== 'mock') {
      tempErrorApp = await startEphemeralServer({ upstreamUrl: 'mock' });
      refundTarget = tempErrorApp;
    }
    try {
      const beforeFail = refundTarget.ledger.getVault(refundTarget.demoAgent.publicKey());
      const failed = await callOrbit402Inference({
        gatewayUrl: refundTarget.url,
        agentSecret: refundTarget.demoAgent.secret(),
        messages: [{ role: 'user', content: '__FORCE_UPSTREAM_ERROR__' }],
        maxTokens: 64,
      });
      const afterFail = refundTarget.ledger.getVault(refundTarget.demoAgent.publicKey());
      const step5Pass =
        failed.status === 502 &&
        failed.payload?.error === 'UPSTREAM_INFERENCE_FAILED_REFUNDED' &&
        afterFail.balance === beforeFail.balance &&
        afterFail.locked === '0' &&
        afterFail.windowSpent === beforeFail.windowSpent;
      results.push({
        step: 5,
        name: 'Upstream 502 Atomic Full Refund',
        expected: 'HTTP 502 + 100% balance restored',
        observed: `HTTP ${failed.status} ${failed.payload?.error || 'UNKNOWN'}`,
        pass: step5Pass,
      });
    } finally {
      if (tempErrorApp) tempErrorApp.server.close();
    }

    const cliRun = await execFileAsync(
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
        'Verify Orbit402 CLI metered handshake.',
      ],
      { env: { ...process.env, ORBIT402_AGENT_SECRET: '' } },
    );
    const cliJson = JSON.parse(cliRun.stdout);
    const cliPass =
      cliJson.status === 200 &&
      Boolean(cliJson.receipt?.settlementTxHash) &&
      BigInt(cliJson.receipt?.chargedAmount || 0) > 0n &&
      Boolean(cliJson.payload?.choices?.[0]?.message?.content);
    results.push({
      step: 6,
      name: 'CLI End-to-End Execution (src/cli.mjs)',
      expected: 'Exit 0 + HTTP 200 + receipt',
      observed: `HTTP ${cliJson.status} | charged=${cliJson.receipt?.chargedAmount || 0} tokens=${
        (cliJson.receipt?.promptTokens || 0) + (cliJson.receipt?.completionTokens || 0)
      }`,
      pass: cliPass,
    });

    const snapshot = app.ledger.snapshot();
    const elapsedMs = Date.now() - startedAt;
    const passedCount = results.filter((item) => item.pass).length;
    const allPassed = passedCount === results.length;

    const line = '='.repeat(108);
    const divider = '-'.repeat(108);
    console.log(line);
    console.log('  ORBIT402 — STELLAR SOROBAN x402 JUDGE & COMMERCIAL VERIFICATION SCORECARD');
    console.log(line);
    console.log(`  Gateway URL : ${app.url} (ephemeral)`);
    console.log(`  Upstream    : ${upstreamUrl}`);
    console.log(`  Contract ID : ${app.contractId}`);
    console.log(`  Provider    : ${app.providerAddress}`);
    console.log(`  Demo Agent  : ${app.demoAgent.publicKey()}`);
    console.log(divider);
    console.log(
      `  ${padCell('#', 3)} ${padCell('Scenario', 40)} ${padCell('Status', 8)} ${padCell('Observed', 51)}`,
    );
    console.log(divider);
    for (const item of results) {
      const badge = item.pass ? 'PASS' : 'FAIL';
      console.log(
        `  ${padCell(item.step, 3)} ${padCell(item.name, 40)} ${padCell(badge, 8)} ${padCell(item.observed, 51)}`,
      );
    }
    console.log(divider);
    console.log(
      `  Settled Calls: ${snapshot.stats.totalSettledCalls} | Tokens Billed: ${snapshot.stats.totalTokensBilled} | ` +
        `Volume: ${formatUsdc(snapshot.stats.totalSettledVolume)} | Auto-Refunded: ${formatUsdc(snapshot.stats.totalChangeRefunded)}`,
    );
    console.log(
      `  Blocked Guardrail Attacks: ${snapshot.stats.totalBlockedAttempts} | ` +
        `Error Refunds: ${snapshot.stats.totalRefundedCalls} | Elapsed: ${elapsedMs}ms`,
    );
    console.log(line);
    console.log(`  VERDICT: ${passedCount}/${results.length} PASSED ${allPassed ? '— ALL CHECKS GREEN' : '— FAILURES DETECTED'}`);
    console.log(line);

    return { passedCount, total: results.length, allPassed, results, snapshot };
  } finally {
    app.server.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runLiveDemo()
    .then(({ allPassed }) => {
      process.exitCode = allPassed ? 0 : 1;
    })
    .catch((err) => {
      console.error('Orbit402 live demo failed:', err);
      process.exitCode = 1;
    });
}
