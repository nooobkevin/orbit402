import {
  Address,
  BASE_FEE,
  Contract,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
} from '@stellar/stellar-sdk';

/**
 * Soroban RPC client + XDR transaction builder for live Stellar Testnet / Mainnet.
 * Used when ORBIT402_MODE=testnet or ORBIT402_MODE=mainnet.
 */
export class SorobanRpcClient {
  constructor({ rpcUrl, networkPassphrase = Networks.TESTNET, contractId }) {
    this.rpcUrl = rpcUrl || 'https://soroban-testnet.stellar.org';
    this.networkPassphrase = networkPassphrase;
    this.contractId = contractId;
    this.server = new rpc.Server(this.rpcUrl, { allowHttp: this.rpcUrl.startsWith('http://') });
  }

  async getHealth() {
    return this.server.getHealth();
  }

  buildReserveCallOperation({ agent, provider, requestIdHex, maxAmount, ttlSecs }) {
    const contract = new Contract(this.contractId);
    return contract.call(
      'reserve_call',
      new Address(agent).toScVal(),
      new Address(provider).toScVal(),
      nativeToScVal(Buffer.from(requestIdHex, 'hex'), { type: 'bytes' }),
      nativeToScVal(BigInt(maxAmount), { type: 'i128' }),
      nativeToScVal(BigInt(ttlSecs), { type: 'u64' }),
    );
  }

  buildSettleCallOperation({ provider, requestIdHex, actualAmount, promptTokens, completionTokens, responseHashHex }) {
    const contract = new Contract(this.contractId);
    return contract.call(
      'settle_call',
      new Address(provider).toScVal(),
      nativeToScVal(Buffer.from(requestIdHex, 'hex'), { type: 'bytes' }),
      nativeToScVal(BigInt(actualAmount), { type: 'i128' }),
      nativeToScVal(Number(promptTokens), { type: 'u32' }),
      nativeToScVal(Number(completionTokens), { type: 'u32' }),
      nativeToScVal(Buffer.from(responseHashHex, 'hex'), { type: 'bytes' }),
    );
  }

  buildRefundCallOperation({ caller, requestIdHex }) {
    const contract = new Contract(this.contractId);
    return contract.call(
      'refund_call',
      new Address(caller).toScVal(),
      nativeToScVal(Buffer.from(requestIdHex, 'hex'), { type: 'bytes' }),
    );
  }

  buildUnsignedTx(sourceAccount, operation, timeoutSecs = 60) {
    return new TransactionBuilder(sourceAccount, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(operation)
      .setTimeout(timeoutSecs)
      .build();
  }

  async verifyTransactionHash(txHash) {
    const res = await this.server.getTransaction(txHash);
    if (!res || res.status !== 'SUCCESS') {
      return { ok: false, status: res?.status || 'NOT_FOUND', txHash };
    }
    return {
      ok: true,
      status: res.status,
      txHash,
      ledger: res.ledger,
      createdAt: res.createdAt,
    };
  }
}
