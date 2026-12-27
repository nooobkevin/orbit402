export const VERIFIED_TESTNET_DEPLOYMENT = Object.freeze({
  network: 'testnet',
  networkLabel: 'Stellar Testnet',
  networkPassphrase: 'Test SDF Network ; September 2015',
  contractId: 'CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L',
  wasmSha256: '7fa66c181201d5d6ec7e8cdc78d475f9eb2fd2352599170bc93ac31a633a961e',
  wasmBytes: 18935,
  explorerContractUrl:
    'https://stellar.expert/explorer/testnet/contract/CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L',
  labContractUrl:
    'https://lab.stellar.org/r/testnet/contract/CB6KVKYI7GF3HRHUKHE3652SSMQQE7D7GRJ42NA62FGJKIQVQS4ZKG5L',
  proof: Object.freeze({
    owner: 'GAZZ2ZUA3OPCWJSXLHV46I7P2ETLWWH5T4LNWU72NVU4FHKWWGFCYIST',
    agent: 'GBV5FG2G6IX547AJXXXWELVJYKV3BNFROJFIAWMZENSUB6IKFDGD726T',
    provider: 'GDTFDM47Z7LMRVB4XPJUB7GNIE3QOXVLQX6ZOA6YAY6TKKLGXWUIHHLJ',
    nativeTokenSac: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    sampleRequestId: '3cb0e80b2644f8103192e7c4781c10a9c5c8de4c1382ddbaf427260c19f2af88',
  }),
  transactions: Object.freeze([
    {
      key: 'wasm_upload',
      label: 'WASM upload',
      detail: '18,935-byte optimized Soroban contract',
      txHash: 'd18439ac50a9e257ac8a849ded6bbe6c04cc5838fc8c5d9f7db16aed55ec71c5',
    },
    {
      key: 'contract_deploy',
      label: 'Contract deploy',
      detail: 'Orbit402BudgetEscrow deployed',
      txHash: '6cbe36e3f3454425135dfc5e0e4d6ff62a9289c37862b36f8e0dc8aab477b28a',
    },
    {
      key: 'create_vault',
      label: 'create_vault',
      detail: 'max_per_call=500,000; daily_limit=2,000,000',
      txHash: '60ee37abc341db6a37c32b0aea1ca26c82a3afd6fb7940d4b4eae2d85fe6c2e7',
    },
    {
      key: 'deposit',
      label: 'deposit',
      detail: '5,000,000 stroops native SAC',
      txHash: '15294d5f18e3a0561b4f3a8be70017e86dbad3cbd9617a99e3613d538d2709e0',
    },
    {
      key: 'set_provider_allowed',
      label: 'set_provider_allowed',
      detail: 'Inference provider allowlisted',
      txHash: '87525e38fcf419c3b04046b4d29126640d7b85c23219ccb881e6022980313563',
    },
    {
      key: 'reserve_call',
      label: 'reserve_call',
      detail: '300,000 stroops locked for 180+95 token call',
      txHash: '37b9ce7c6ed8b2ead1b612ef0903cdd9239ccf57770cd91e881a572d0997317c',
    },
    {
      key: 'settle_call',
      label: 'settle_call',
      detail: '125,000 charged; 175,000 auto-refunded',
      txHash: 'c8d536bce7a2f3e64695a8f04d8e9a8af3b457fbac1bfcba06fa930224afe2e1',
    },
  ]),
});

export function buildDeploymentInfo({ mode, networkPassphrase, contractId }) {
  const activeNetwork = mode === 'mainnet' ? 'mainnet' : 'testnet';
  const activeNetworkLabel = mode === 'mainnet' ? 'Stellar Mainnet' : 'Stellar Testnet';
  return {
    ...VERIFIED_TESTNET_DEPLOYMENT,
    activeContractId: contractId,
    activeMode: mode,
    activeNetwork,
    activeNetworkLabel,
    activeNetworkPassphrase: networkPassphrase,
    activeContractMatchesVerified: contractId === VERIFIED_TESTNET_DEPLOYMENT.contractId,
    settlementBackend:
      mode === 'local' ? 'in-memory escrow mirror' : 'Soroban RPC verification + escrow mirror',
  };
}
