import crypto from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';

export const WINDOW_SECS = 86_400;
export const DEFAULT_TTL_SECS = 120;
export const STROOPS_PER_UNIT = 10_000_000n; // 7 decimals (Stellar USDC / XLM)

export function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function canonicalReserveMessage({ contractId, networkPassphrase, agent, provider, requestId, maxAmount, ttlSecs }) {
  return `orbit402:reserve:v1|${contractId}|${networkPassphrase}|${agent}|${provider}|${requestId}|${maxAmount.toString()}|${ttlSecs}`;
}

export function signReserveAuthorization(agentSecret, payload) {
  const kp = Keypair.fromSecret(agentSecret);
  const message = canonicalReserveMessage({ ...payload, agent: kp.publicKey() });
  const signature = Buffer.from(kp.sign(Buffer.from(message, 'utf8'))).toString('base64');
  return {
    scheme: 'stellar-soroban-x402-v1',
    agent: kp.publicKey(),
    provider: payload.provider,
    requestId: payload.requestId,
    maxAmount: payload.maxAmount.toString(),
    ttlSecs: payload.ttlSecs,
    signature,
  };
}

export function verifyReserveAuthorization(auth, { contractId, networkPassphrase }) {
  if (!auth || typeof auth !== 'object') {
    throw new LedgerError('INVALID_AUTH', 'Missing x402 payment authorization payload', 402);
  }
  const required = ['agent', 'provider', 'requestId', 'maxAmount', 'ttlSecs', 'signature'];
  for (const field of required) {
    if (auth[field] === undefined || auth[field] === null || auth[field] === '') {
      throw new LedgerError('INVALID_AUTH', `Missing field in x402 payment header: ${field}`, 400);
    }
  }
  if (!/^[0-9a-f]{64}$/i.test(auth.requestId)) {
    throw new LedgerError('INVALID_REQUEST_ID', 'requestId must be a 32-byte hex string', 400);
  }
  let kp;
  try {
    kp = Keypair.fromPublicKey(auth.agent);
  } catch {
    throw new LedgerError('INVALID_AGENT_KEY', 'agent must be a valid Stellar G... public key', 400);
  }
  const message = canonicalReserveMessage({
    contractId,
    networkPassphrase,
    agent: auth.agent,
    provider: auth.provider,
    requestId: auth.requestId,
    maxAmount: BigInt(auth.maxAmount),
    ttlSecs: Number(auth.ttlSecs),
  });
  const sigBytes = Buffer.from(auth.signature, 'base64');
  if (!kp.verify(Buffer.from(message, 'utf8'), sigBytes)) {
    throw new LedgerError('INVALID_SIGNATURE', 'Ed25519 signature verification failed for Stellar agent key', 403);
  }
  return {
    agent: auth.agent,
    provider: auth.provider,
    requestId: auth.requestId.toLowerCase(),
    maxAmount: BigInt(auth.maxAmount),
    ttlSecs: Number(auth.ttlSecs),
    txHash: auth.txHash || null,
  };
}

export class LedgerError extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/**
 * Local deterministic mirror of the Orbit402BudgetEscrow Soroban contract.
 * Enforces identical state transitions, rolling 24h limits, provider allowlist,
 * replay protection, metered settlement, and unused-escrow refunds.
 */
export class LocalEscrowLedger {
  constructor({ contractId, networkPassphrase, assetCode = 'USDC', nowFn = () => Math.floor(Date.now() / 1000) }) {
    this.contractId = contractId;
    this.networkPassphrase = networkPassphrase;
    this.assetCode = assetCode;
    this.nowFn = nowFn;
    this.vaults = new Map();
    this.allowedProviders = new Set();
    this.reservations = new Map();
    this.receipts = new Map();
    this.events = [];
    this.stats = {
      totalVaults: 0,
      totalReservations: 0,
      totalSettledCalls: 0,
      totalRefundedCalls: 0,
      totalBlockedAttempts: 0,
      totalSettledVolume: 0n,
      totalChangeRefunded: 0n,
      totalTokensBilled: 0,
    };
  }

  _emit(type, data) {
    const evt = {
      id: `evt_${this.events.length + 1}`,
      timestamp: this.nowFn(),
      type,
      ...data,
    };
    this.events.unshift(evt);
    if (this.events.length > 200) this.events.length = 200;
    return evt;
  }

  _rollWindow(vault, now) {
    if (now - vault.windowStart >= WINDOW_SECS) {
      vault.windowStart = now;
      vault.windowSpent = 0n;
    }
  }

  createVault({ owner, agent, maxPerCall, dailyLimit, initialDeposit = 0n, allowedProviders = [] }) {
    const maxCall = BigInt(maxPerCall);
    const daily = BigInt(dailyLimit);
    const deposit = BigInt(initialDeposit);
    if (maxCall <= 0n || daily <= 0n || maxCall > daily) {
      throw new LedgerError('INVALID_LIMITS', 'Invalid maxPerCall or dailyLimit', 400);
    }
    if (this.vaults.has(agent)) {
      throw new LedgerError('VAULT_EXISTS', 'Vault already exists for agent', 409);
    }
    const now = this.nowFn();
    const vault = {
      owner,
      agent,
      maxPerCall: maxCall,
      dailyLimit: daily,
      windowSpent: 0n,
      windowStart: now,
      balance: deposit,
      locked: 0n,
      frozen: false,
    };
    this.vaults.set(agent, vault);
    this.stats.totalVaults += 1;
    for (const provider of allowedProviders) {
      this.allowedProviders.add(`${agent}:${provider}`);
    }
    this._emit('vault_new', {
      owner,
      agent,
      maxPerCall: maxCall.toString(),
      dailyLimit: daily.toString(),
      balance: deposit.toString(),
    });
    return this.getVault(agent);
  }

  deposit(agent, amount) {
    const amt = BigInt(amount);
    if (amt <= 0n) throw new LedgerError('INVALID_AMOUNT', 'Deposit must be positive', 400);
    const vault = this.vaults.get(agent);
    if (!vault) throw new LedgerError('VAULT_NOT_FOUND', 'Vault not found', 404);
    vault.balance += amt;
    this._emit('deposit', { agent, amount: amt.toString(), balance: vault.balance.toString() });
    return this.getVault(agent);
  }

  setProviderAllowed(agent, provider, allowed) {
    if (!this.vaults.has(agent)) throw new LedgerError('VAULT_NOT_FOUND', 'Vault not found', 404);
    const key = `${agent}:${provider}`;
    if (allowed) this.allowedProviders.add(key);
    else this.allowedProviders.delete(key);
    this._emit('provider', { agent, provider, allowed });
  }

  setFrozen(agent, frozen) {
    const vault = this.vaults.get(agent);
    if (!vault) throw new LedgerError('VAULT_NOT_FOUND', 'Vault not found', 404);
    vault.frozen = Boolean(frozen);
    this._emit('frozen', { agent, frozen: vault.frozen });
    return this.getVault(agent);
  }

  updateLimits(agent, maxPerCall, dailyLimit) {
    const maxCall = BigInt(maxPerCall);
    const daily = BigInt(dailyLimit);
    if (maxCall <= 0n || daily <= 0n || maxCall > daily) {
      throw new LedgerError('INVALID_LIMITS', 'Invalid limits', 400);
    }
    const vault = this.vaults.get(agent);
    if (!vault) throw new LedgerError('VAULT_NOT_FOUND', 'Vault not found', 404);
    vault.maxPerCall = maxCall;
    vault.dailyLimit = daily;
    this._emit('limits_updated', { agent, maxPerCall: maxCall.toString(), dailyLimit: daily.toString() });
    return this.getVault(agent);
  }

  reserveCall({ agent, provider, requestId, maxAmount, ttlSecs }) {
    const maxAmt = BigInt(maxAmount);
    const ttl = Number(ttlSecs);
    const fail = (code, msg, status = 403) => {
      this.stats.totalBlockedAttempts += 1;
      this._emit('blocked', { code, agent, provider, requestId, reason: msg });
      throw new LedgerError(code, msg, status);
    };

    if (maxAmt <= 0n) fail('INVALID_AMOUNT', 'maxAmount must be positive', 400);
    if (ttl < 30 || ttl > 3600) fail('INVALID_TTL', 'ttlSecs must be between 30 and 3600', 400);
    if (this.reservations.has(requestId) || this.receipts.has(requestId)) {
      fail('REPLAY_REQUEST_ID', 'Replay detected: requestId already used', 409);
    }
    const vault = this.vaults.get(agent);
    if (!vault) fail('VAULT_NOT_FOUND', 'No Orbit402 vault exists for agent', 402);
    if (vault.frozen) fail('VAULT_FROZEN', 'Agent vault is frozen by owner kill-switch', 403);
    if (!this.allowedProviders.has(`${agent}:${provider}`)) {
      fail('PROVIDER_NOT_ALLOWED', 'Inference provider is not in agent allowlist', 403);
    }
    if (maxAmt > vault.maxPerCall) {
      fail('EXCEEDS_PER_CALL_LIMIT', `Requested escrow ${maxAmt} exceeds per-call limit ${vault.maxPerCall}`, 403);
    }
    const now = this.nowFn();
    this._rollWindow(vault, now);
    if (vault.windowSpent + maxAmt > vault.dailyLimit) {
      fail('EXCEEDS_DAILY_LIMIT', `Daily budget exceeded (${vault.windowSpent + maxAmt} > ${vault.dailyLimit})`, 403);
    }
    if (vault.balance < maxAmt) {
      fail('INSUFFICIENT_BALANCE', `Insufficient vault balance (${vault.balance} < ${maxAmt})`, 402);
    }

    vault.balance -= maxAmt;
    vault.locked += maxAmt;
    vault.windowSpent += maxAmt;

    const reservation = {
      requestId,
      agent,
      provider,
      maxAmount: maxAmt,
      createdAt: now,
      expiry: now + ttl,
      status: 'OPEN',
      simTxHash: sha256Hex(`reserve:${requestId}:${now}`),
    };
    this.reservations.set(requestId, reservation);
    this.stats.totalReservations += 1;
    this._emit('reserved', {
      requestId,
      agent,
      provider,
      maxAmount: maxAmt.toString(),
      txHash: reservation.simTxHash,
    });
    return reservation;
  }

  settleCall({ provider, requestId, actualAmount, promptTokens, completionTokens, responseHash }) {
    const actual = BigInt(actualAmount);
    const res = this.reservations.get(requestId);
    if (!res) throw new LedgerError('RESERVATION_NOT_FOUND', 'Reservation not found', 404);
    if (res.provider !== provider) throw new LedgerError('UNAUTHORIZED', 'Provider mismatch', 403);
    if (res.status !== 'OPEN') throw new LedgerError('RESERVATION_NOT_OPEN', 'Reservation is already closed', 409);
    if (actual < 0n || actual > res.maxAmount) {
      throw new LedgerError('ACTUAL_EXCEEDS_RESERVED', 'actualAmount out of bounds', 400);
    }

    const refund = res.maxAmount - actual;
    const vault = this.vaults.get(res.agent);
    vault.locked -= res.maxAmount;
    vault.balance += refund;
    if (vault.windowStart <= res.createdAt && vault.windowSpent >= refund) {
      vault.windowSpent -= refund;
    }
    res.status = 'SETTLED';

    const now = this.nowFn();
    const receipt = {
      requestId,
      agent: res.agent,
      provider,
      reservedAmount: res.maxAmount.toString(),
      chargedAmount: actual.toString(),
      refundedAmount: refund.toString(),
      promptTokens: Number(promptTokens),
      completionTokens: Number(completionTokens),
      settledAt: now,
      responseHash,
      settlementTxHash: sha256Hex(`settle:${requestId}:${actual}:${responseHash}`),
    };
    this.receipts.set(requestId, receipt);

    this.stats.totalSettledCalls += 1;
    this.stats.totalSettledVolume += actual;
    this.stats.totalChangeRefunded += refund;
    this.stats.totalTokensBilled += Number(promptTokens) + Number(completionTokens);

    this._emit('settled', receipt);
    return receipt;
  }

  refundCall({ caller, requestId }) {
    const res = this.reservations.get(requestId);
    if (!res) throw new LedgerError('RESERVATION_NOT_FOUND', 'Reservation not found', 404);
    if (res.status !== 'OPEN') throw new LedgerError('RESERVATION_NOT_OPEN', 'Reservation already closed', 409);
    const vault = this.vaults.get(res.agent);
    const now = this.nowFn();
    const isProvider = caller === res.provider;
    const isAgentOrOwner = caller === res.agent || caller === vault.owner;
    if (!isProvider) {
      if (!isAgentOrOwner) throw new LedgerError('UNAUTHORIZED', 'Caller not authorized to refund', 403);
      if (now < res.expiry) throw new LedgerError('RESERVATION_NOT_EXPIRED', 'Reservation not expired yet', 400);
    }
    vault.locked -= res.maxAmount;
    vault.balance += res.maxAmount;
    if (vault.windowStart <= res.createdAt && vault.windowSpent >= res.maxAmount) {
      vault.windowSpent -= res.maxAmount;
    }
    res.status = 'REFUNDED';
    this.stats.totalRefundedCalls += 1;
    this._emit('refunded', {
      requestId,
      agent: res.agent,
      provider: res.provider,
      refundedAmount: res.maxAmount.toString(),
      reason: isProvider ? 'provider_error_protection' : 'expiry_reclaim',
    });
    return res.maxAmount;
  }

  getVault(agent) {
    const v = this.vaults.get(agent);
    if (!v) return null;
    const providers = [];
    for (const entry of this.allowedProviders) {
      if (entry.startsWith(`${agent}:`)) providers.push(entry.slice(agent.length + 1));
    }
    return {
      owner: v.owner,
      agent: v.agent,
      maxPerCall: v.maxPerCall.toString(),
      dailyLimit: v.dailyLimit.toString(),
      windowSpent: v.windowSpent.toString(),
      windowStart: v.windowStart,
      balance: v.balance.toString(),
      locked: v.locked.toString(),
      frozen: v.frozen,
      allowedProviders: providers,
    };
  }

  snapshot() {
    return {
      contractId: this.contractId,
      networkPassphrase: this.networkPassphrase,
      assetCode: this.assetCode,
      stats: {
        ...this.stats,
        totalSettledVolume: this.stats.totalSettledVolume.toString(),
        totalChangeRefunded: this.stats.totalChangeRefunded.toString(),
      },
      vaults: Array.from(this.vaults.keys()).map((a) => this.getVault(a)),
      recentReceipts: Array.from(this.receipts.values()).slice(-25).reverse(),
      recentEvents: this.events.slice(0, 40),
    };
  }
}
