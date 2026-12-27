#!/usr/bin/env node
import { Keypair } from '@stellar/stellar-sdk';
import { callOrbit402Inference } from './demo-client.mjs';

function parseArgs(argv) {
  const args = {
    url: process.env.ORBIT402_GATEWAY_URL || 'http://127.0.0.1:4020',
    model: 'hy-mt3-1.8b',
    maxTokens: 128,
    stream: false,
    prompt: 'Explain Stellar Soroban x402 micropayments in one sentence.',
    secret: process.env.ORBIT402_AGENT_SECRET || '',
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--url') args.url = argv[++i];
    else if (a === '--model') args.model = argv[++i];
    else if (a === '--max-tokens') args.maxTokens = Number(argv[++i]);
    else if (a === '--prompt') args.prompt = argv[++i];
    else if (a === '--secret') args.secret = argv[++i];
    else if (a === '--stream') args.stream = true;
  }
  return args;
}

const args = parseArgs(process.argv);
if (!args.secret) {
  console.error('Missing --secret <S...> or ORBIT402_AGENT_SECRET. Example keypair:', Keypair.random().publicKey());
  process.exit(1);
}

const res = await callOrbit402Inference({
  gatewayUrl: args.url.replace(/\/$/, ''),
  agentSecret: args.secret,
  model: args.model,
  maxTokens: args.maxTokens,
  stream: args.stream,
  messages: [{ role: 'user', content: args.prompt }],
});

console.log(JSON.stringify({ status: res.status, receipt: res.receipt, payload: res.payload }, null, 2));
