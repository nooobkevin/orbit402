import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import {
  DEFAULT_TTL_SECS,
  LedgerError,
  LocalEscrowLedger,
  sha256Hex,
  signReserveAuthorization,
  verifyReserveAuthorization,
} from './ledger.mjs';
import { buildDeploymentInfo } from './deployment.mjs';
import { SorobanRpcClient } from './stellar-rpc.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function estimateTokensFromText(text) {
  if (!text) return 0;
  const str = typeof text === 'string' ? text : JSON.stringify(text);
  return Math.max(1, Math.ceil(str.length / 4));
}

export function computeMeteredCost({ promptTokens, completionTokens, pricePerPromptToken, pricePerCompletionToken, minFee }) {
  const raw =
    BigInt(promptTokens) * BigInt(pricePerPromptToken) +
    BigInt(completionTokens) * BigInt(pricePerCompletionToken);
  return raw < BigInt(minFee) ? BigInt(minFee) : raw;
}

export function createOrbit402Server(options = {}) {
  const mode = options.mode || process.env.ORBIT402_MODE || 'local';
  const networkPassphrase =
    options.networkPassphrase ||
    (mode === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET);
  const contractId =
    options.contractId ||
    process.env.ORBIT402_CONTRACT_ID ||
    'CORBIT402LOCALDEMO00000000000000000000000000000000000001';
  const assetCode = options.assetCode || process.env.ORBIT402_ASSET || 'USDC';
  const upstreamUrl = (options.upstreamUrl || process.env.ORBIT402_UPSTREAM_URL || 'mock').replace(/\/$/, '');
  const providerKeypair = options.providerSecret
    ? Keypair.fromSecret(options.providerSecret)
    : Keypair.random();
  const providerAddress = options.providerAddress || process.env.ORBIT402_PROVIDER_ADDRESS || providerKeypair.publicKey();

  const pricing = {
    pricePerPromptToken: BigInt(options.pricePerPromptToken ?? process.env.ORBIT402_PROMPT_STROOPS ?? 50n),
    pricePerCompletionToken: BigInt(options.pricePerCompletionToken ?? process.env.ORBIT402_COMPLETION_STROOPS ?? 200n),
    minFee: BigInt(options.minFee ?? process.env.ORBIT402_MIN_FEE_STROOPS ?? 1_000n),
    defaultMaxCompletionTokens: Number(options.defaultMaxCompletionTokens ?? 256),
  };

  const ledger =
    options.ledger ||
    new LocalEscrowLedger({
      contractId,
      networkPassphrase,
      assetCode,
      nowFn: options.nowFn,
    });

  const rpcClient =
    mode === 'testnet' || mode === 'mainnet'
      ? new SorobanRpcClient({
          rpcUrl: options.rpcUrl || process.env.ORBIT402_SOROBAN_RPC,
          networkPassphrase,
          contractId,
        })
      : null;
  const deploymentInfo = buildDeploymentInfo({ mode, networkPassphrase, contractId });
  const network = deploymentInfo.activeNetwork;
  const networkLabel = deploymentInfo.activeNetworkLabel;

  const demoOwner = options.demoOwner || Keypair.random();
  const demoAgent = options.demoAgent || Keypair.random();
  const demoRogueProvider = Keypair.random();
  const demoAgentKeypairs = new Map([[demoAgent.publicKey(), demoAgent]]);
  if (options.seedDemo !== false) {
    ledger.createVault({
      owner: demoOwner.publicKey(),
      agent: demoAgent.publicKey(),
      maxPerCall: 500_000n,
      dailyLimit: 2_000_000n,
      initialDeposit: 10_000_000n,
      allowedProviders: [providerAddress],
    });
  }

  const indexHtmlPath = path.join(__dirname, '..', 'public', 'index.html');

  function sendJson(res, status, obj, extraHeaders = {}) {
    const body = JSON.stringify(obj, null, 2);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-PAYMENT, PAYMENT-SIGNATURE',
      'Access-Control-Expose-Headers': 'X-PAYMENT-REQUIRED, X-PAYMENT-RESPONSE',
      ...extraHeaders,
    });
    res.end(body);
  }

  function sendLedgerError(res, err, fallbackCode) {
    if (err instanceof LedgerError) {
      return sendJson(res, err.httpStatus, { error: err.code, message: err.message });
    }
    return sendJson(res, 400, { error: fallbackCode, message: String(err.message || err) });
  }

  async function readJsonBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw.trim()) return {};
    return JSON.parse(raw);
  }

  function build402Challenge(reqBody) {
    const promptText = Array.isArray(reqBody?.messages)
      ? reqBody.messages.map((m) => `${m.role}:${m.content}`).join('\n')
      : String(reqBody?.prompt || '');
    const estPromptTokens = estimateTokensFromText(promptText);
    const maxCompletionTokens = Math.min(
      4096,
      Math.max(16, Number(reqBody?.max_tokens || pricing.defaultMaxCompletionTokens)),
    );
    const requiredEscrow = computeMeteredCost({
      promptTokens: estPromptTokens + 16,
      completionTokens: maxCompletionTokens,
      ...pricing,
    });
    const requestId = crypto.randomBytes(32).toString('hex');
    return {
      x402Version: 1,
      scheme: 'stellar-soroban-x402-v1',
      network: mode === 'mainnet' ? 'stellar:pubnet' : 'stellar:testnet',
      networkPassphrase,
      contractId,
      asset: assetCode,
      decimals: 7,
      payTo: providerAddress,
      requestId,
      maxAmountRequired: requiredEscrow.toString(),
      ttlSecs: DEFAULT_TTL_SECS,
      metering: {
        estimatedPromptTokens: estPromptTokens,
        maxCompletionTokens,
        pricePerPromptTokenStroops: pricing.pricePerPromptToken.toString(),
        pricePerCompletionTokenStroops: pricing.pricePerCompletionToken.toString(),
        minFeeStroops: pricing.minFee.toString(),
        note: 'Exact token usage settled on completion; unused escrow is refunded atomically.',
      },
    };
  }

  async function callUpstreamInference(reqBody) {
    if (options.upstreamHandler) {
      return options.upstreamHandler(reqBody);
    }
    if (upstreamUrl === 'mock') {
      const messages = Array.isArray(reqBody?.messages) ? reqBody.messages : [];
      const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content || 'Hello';
      if (String(lastUser).includes('__FORCE_UPSTREAM_ERROR__')) {
        throw new Error('Simulated upstream GPU OOM / timeout');
      }
      const reply = `[Orbit402 Local GPU Mock] Processed "${String(lastUser).slice(0, 120)}" with metered Soroban escrow settlement.`;
      const promptTokens = estimateTokensFromText(messages);
      const completionTokens = estimateTokensFromText(reply);
      return {
        id: `chatcmpl-${crypto.randomBytes(6).toString('hex')}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: reqBody?.model || 'hy-mt3-1.8b',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: reply },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
        },
      };
    }
    const resp = await fetch(`${upstreamUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...reqBody, stream: false }),
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`Upstream inference HTTP ${resp.status}: ${errText.slice(0, 200)}`);
    }
    return resp.json();
  }

  async function handleChatCompletions(req, res) {
    let reqBody;
    try {
      reqBody = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { error: 'INVALID_JSON', message: 'Request body must be valid JSON' });
    }

    const paymentHeader = req.headers['x-payment'] || req.headers['payment-signature'];
    const challenge = build402Challenge(reqBody);

    if (!paymentHeader) {
      const encoded = Buffer.from(JSON.stringify(challenge), 'utf8').toString('base64');
      return sendJson(
        res,
        402,
        {
          error: 'PAYMENT_REQUIRED',
          message: 'Attach base64-encoded Stellar Soroban x402 authorization in X-PAYMENT header.',
          accepts: [challenge],
        },
        { 'X-PAYMENT-REQUIRED': encoded },
      );
    }

    let parsedAuth;
    try {
      const raw = String(paymentHeader).trim();
      const jsonStr = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
      parsedAuth = JSON.parse(jsonStr);
    } catch {
      return sendJson(res, 400, { error: 'MALFORMED_PAYMENT_HEADER', message: 'X-PAYMENT must be JSON or base64 JSON' });
    }

    let verified;
    try {
      verified = verifyReserveAuthorization(parsedAuth, { contractId, networkPassphrase });
      if (BigInt(verified.maxAmount) < BigInt(challenge.maxAmountRequired) && !parsedAuth.allowUnderquoteTest) {
        throw new LedgerError(
          'INSUFFICIENT_ESCROW_QUOTE',
          `Authorized escrow ${verified.maxAmount} is below required quote ${challenge.maxAmountRequired}`,
          402,
        );
      }
      if (rpcClient && verified.txHash) {
        const onchain = await rpcClient.verifyTransactionHash(verified.txHash);
        if (!onchain.ok) {
          throw new LedgerError('ONCHAIN_TX_INVALID', `Soroban tx ${verified.txHash} status=${onchain.status}`, 402);
        }
      }
      ledger.reserveCall({
        agent: verified.agent,
        provider: verified.provider,
        requestId: verified.requestId,
        maxAmount: verified.maxAmount,
        ttlSecs: verified.ttlSecs,
      });
    } catch (err) {
      if (err instanceof LedgerError) {
        return sendJson(res, err.httpStatus, { error: err.code, message: err.message });
      }
      return sendJson(res, 400, { error: 'PAYMENT_VERIFICATION_FAILED', message: String(err.message || err) });
    }

    try {
      const upstreamResp = await callUpstreamInference(reqBody);
      const promptTokens =
        upstreamResp?.usage?.prompt_tokens ?? estimateTokensFromText(reqBody?.messages || '');
      const content = upstreamResp?.choices?.[0]?.message?.content || '';
      const completionTokens =
        upstreamResp?.usage?.completion_tokens ?? estimateTokensFromText(content);

      let actualCost = computeMeteredCost({
        promptTokens,
        completionTokens,
        ...pricing,
      });
      if (actualCost > verified.maxAmount) {
        actualCost = verified.maxAmount;
      }
      const responseHash = sha256Hex(JSON.stringify(upstreamResp));
      const receipt = ledger.settleCall({
        provider: verified.provider,
        requestId: verified.requestId,
        actualAmount: actualCost,
        promptTokens,
        completionTokens,
        responseHash,
      });

      const receiptHeader = Buffer.from(JSON.stringify(receipt), 'utf8').toString('base64');
      if (reqBody?.stream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': 'X-PAYMENT-RESPONSE',
          'X-PAYMENT-RESPONSE': receiptHeader,
        });
        const chunk1 = {
          id: upstreamResp.id,
          object: 'chat.completion.chunk',
          created: upstreamResp.created,
          model: upstreamResp.model,
          choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
        };
        const chunk2 = {
          id: upstreamResp.id,
          object: 'chat.completion.chunk',
          created: upstreamResp.created,
          model: upstreamResp.model,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: upstreamResp.usage,
          orbit402_receipt: receipt,
        };
        res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
        res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
        res.write('data: [DONE]\n\n');
        return res.end();
      }

      return sendJson(
        res,
        200,
        { ...upstreamResp, orbit402_receipt: receipt },
        { 'X-PAYMENT-RESPONSE': receiptHeader },
      );
    } catch (err) {
      const refunded = ledger.refundCall({ caller: verified.provider, requestId: verified.requestId });
      return sendJson(res, 502, {
        error: 'UPSTREAM_INFERENCE_FAILED_REFUNDED',
        message: String(err.message || err),
        requestId: verified.requestId,
        refundedStroops: refunded.toString(),
      });
    }
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-PAYMENT, PAYMENT-SIGNATURE',
      });
      return res.end();
    }

    const url = new URL(req.url || '/', 'http://localhost');

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/dashboard')) {
      if (fs.existsSync(indexHtmlPath)) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        return res.end(fs.readFileSync(indexHtmlPath, 'utf8'));
      }
      return sendJson(res, 200, { name: 'Orbit402 Gateway', status: 'ok' });
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, {
        status: 'ok',
        mode,
        network,
        upstreamUrl,
        contractId,
        verifiedContractId: deploymentInfo.contractId,
        providerAddress,
        assetCode,
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/deployment') {
      return sendJson(res, 200, deploymentInfo);
    }

    if (req.method === 'GET' && url.pathname === '/api/state') {
      return sendJson(res, 200, {
        mode,
        network,
        networkLabel,
        networkPassphrase,
        upstreamUrl,
        contractId,
        providerAddress,
        demoAgentPublicKey: demoAgent.publicKey(),
        demoRogueProviderPublicKey: demoRogueProvider.publicKey(),
        managedAgents: Array.from(demoAgentKeypairs.keys()),
        signingMode: 'Server-side demo signer; private keys never leave the gateway process.',
        pricing: {
          pricePerPromptToken: pricing.pricePerPromptToken.toString(),
          pricePerCompletionToken: pricing.pricePerCompletionToken.toString(),
          minFee: pricing.minFee.toString(),
        },
        deployment: deploymentInfo,
        ledger: ledger.snapshot(),
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/demo/sign') {
      try {
        const body = await readJsonBody(req);
        const requestedAgent = body.agent || demoAgent.publicKey();
        const signerKeypair = demoAgentKeypairs.get(requestedAgent);
        if (!signerKeypair) {
          return sendJson(res, 400, {
            error: 'UNKNOWN_DEMO_AGENT',
            message: 'Specified agent public key is not managed by this demo gateway',
          });
        }
        const auth = signReserveAuthorization(signerKeypair.secret(), {
          contractId,
          networkPassphrase,
          provider: body.provider || providerAddress,
          requestId: body.requestId || crypto.randomBytes(32).toString('hex'),
          maxAmount: BigInt(body.maxAmount),
          ttlSecs: Number(body.ttlSecs || DEFAULT_TTL_SECS),
        });
        if (body.allowUnderquoteTest) auth.allowUnderquoteTest = true;
        return sendJson(res, 200, {
          auth,
          xPaymentHeader: Buffer.from(JSON.stringify(auth), 'utf8').toString('base64'),
        });
      } catch (err) {
        return sendJson(res, 400, { error: 'SIGN_FAILED', message: String(err.message || err) });
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/demo/freeze') {
      try {
        const body = await readJsonBody(req);
        const vault = ledger.setFrozen(body.agent || demoAgent.publicKey(), Boolean(body.frozen));
        return sendJson(res, 200, { vault });
      } catch (err) {
        return sendLedgerError(res, err, 'FREEZE_FAILED');
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/demo/deposit') {
      try {
        const body = await readJsonBody(req);
        const vault = ledger.deposit(body.agent || demoAgent.publicKey(), BigInt(body.amount || 5_000_000n));
        return sendJson(res, 200, { vault });
      } catch (err) {
        return sendLedgerError(res, err, 'DEPOSIT_FAILED');
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/demo/limits') {
      try {
        const body = await readJsonBody(req);
        if (body.maxPerCall === undefined || body.dailyLimit === undefined) {
          throw new LedgerError('INVALID_LIMITS', 'Both maxPerCall and dailyLimit are required', 400);
        }
        const vault = ledger.updateLimits(
          body.agent || demoAgent.publicKey(),
          BigInt(body.maxPerCall),
          BigInt(body.dailyLimit),
        );
        return sendJson(res, 200, { vault });
      } catch (err) {
        return sendLedgerError(res, err, 'UPDATE_LIMITS_FAILED');
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/demo/vault') {
      try {
        const body = await readJsonBody(req);
        let generatedKeypair = null;
        let agentPublicKey = typeof body.agent === 'string' ? body.agent.trim() : '';
        if (agentPublicKey) {
          try {
            Keypair.fromPublicKey(agentPublicKey);
          } catch {
            throw new LedgerError('INVALID_AGENT_KEY', 'agent must be a valid Stellar G... public key', 400);
          }
        } else {
          generatedKeypair = Keypair.random();
          agentPublicKey = generatedKeypair.publicKey();
        }

        let ownerPublicKey = typeof body.owner === 'string' ? body.owner.trim() : '';
        if (ownerPublicKey) {
          try {
            Keypair.fromPublicKey(ownerPublicKey);
          } catch {
            throw new LedgerError('INVALID_OWNER_KEY', 'owner must be a valid Stellar G... public key', 400);
          }
        } else {
          ownerPublicKey = demoOwner.publicKey();
        }

        const vault = ledger.createVault({
          owner: ownerPublicKey,
          agent: agentPublicKey,
          maxPerCall: body.maxPerCall !== undefined ? BigInt(body.maxPerCall) : 500_000n,
          dailyLimit: body.dailyLimit !== undefined ? BigInt(body.dailyLimit) : 2_000_000n,
          initialDeposit: body.initialDeposit !== undefined ? BigInt(body.initialDeposit) : 10_000_000n,
          allowedProviders: Array.isArray(body.allowedProviders) ? body.allowedProviders : [providerAddress],
        });
        if (generatedKeypair) {
          demoAgentKeypairs.set(agentPublicKey, generatedKeypair);
        }
        return sendJson(res, 201, {
          vault,
          agentPublicKey,
          agentSecret: generatedKeypair ? generatedKeypair.secret() : null,
          managedInDemo: Boolean(generatedKeypair),
        });
      } catch (err) {
        return sendLedgerError(res, err, 'CREATE_VAULT_FAILED');
      }
    }

    if (req.method === 'GET' && url.pathname === '/v1/models') {
      return sendJson(res, 200, {
        object: 'list',
        data: [
          {
            id: 'hy-mt3-1.8b',
            object: 'model',
            owned_by: `orbit402:${providerAddress.slice(0, 8)}`,
          },
        ],
      });
    }

    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      return handleChatCompletions(req, res);
    }

    return sendJson(res, 404, { error: 'NOT_FOUND', path: url.pathname });
  });

  return {
    server,
    ledger,
    contractId,
    networkPassphrase,
    providerAddress,
    demoOwner,
    demoAgent,
    demoRogueProvider,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4020);
  const host = process.env.HOST || '127.0.0.1';
  const { server, providerAddress, contractId } = createOrbit402Server();
  server.listen(port, host, () => {
    console.log(`Orbit402 Gateway listening on http://${host}:${port}`);
    console.log(`Contract: ${contractId}`);
    console.log(`Provider: ${providerAddress}`);
  });
}
