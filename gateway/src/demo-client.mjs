import { signReserveAuthorization } from './ledger.mjs';

export async function callOrbit402Inference({
  gatewayUrl,
  agentSecret,
  messages,
  model = 'hy-mt3-1.8b',
  maxTokens = 128,
  stream = false,
  overrideMaxAmount = null,
  overrideProvider = null,
  overrideRequestId = null,
  allowUnderquoteTest = false,
}) {
  const body = { model, messages, max_tokens: maxTokens, stream };
  const first = await fetch(`${gatewayUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (first.status !== 402) {
    throw new Error(`Expected HTTP 402 challenge, got ${first.status}`);
  }
  const challengeJson = await first.json();
  const quote = challengeJson.accepts[0];

  const auth = signReserveAuthorization(agentSecret, {
    contractId: quote.contractId,
    networkPassphrase: quote.networkPassphrase,
    provider: overrideProvider || quote.payTo,
    requestId: overrideRequestId || quote.requestId,
    maxAmount: overrideMaxAmount !== null ? BigInt(overrideMaxAmount) : BigInt(quote.maxAmountRequired),
    ttlSecs: quote.ttlSecs,
  });
  if (allowUnderquoteTest) auth.allowUnderquoteTest = true;
  const xPayment = Buffer.from(JSON.stringify(auth), 'utf8').toString('base64');

  const paid = await fetch(`${gatewayUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-PAYMENT': xPayment,
    },
    body: JSON.stringify(body),
  });
  const receiptHeader = paid.headers.get('x-payment-response');
  const receipt = receiptHeader ? JSON.parse(Buffer.from(receiptHeader, 'base64').toString('utf8')) : null;
  const payload = stream ? await paid.text() : await paid.json();
  return { status: paid.status, quote, auth, xPayment, receipt, payload };
}
