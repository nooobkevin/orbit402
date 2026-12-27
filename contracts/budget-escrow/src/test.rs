#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{Client as TokenClient, StellarAssetClient},
    Address, BytesN, Env,
};

fn setup<'a>() -> (
    Env,
    Orbit402BudgetEscrowClient<'a>,
    TokenClient<'a>,
    Address,
    Address,
    Address,
    Address,
) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.timestamp = 1_798_400_000;
    });

    let token_admin = Address::generate(&env);
    let token_contract = env.register_stellar_asset_contract_v2(token_admin.clone());
    let token_id = token_contract.address();
    let token_admin_client = StellarAssetClient::new(&env, &token_id);
    let token_client = TokenClient::new(&env, &token_id);

    let contract_id = env.register(Orbit402BudgetEscrow, ());
    let client = Orbit402BudgetEscrowClient::new(&env, &contract_id);

    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let provider = Address::generate(&env);

    token_admin_client.mint(&owner, &10_000_000); // 1.0 USDC (7 decimals = 10_000_000 stroops)
    (env, client, token_client, token_id, owner, agent, provider)
}

fn req_id(env: &Env, byte: u8) -> BytesN<32> {
    BytesN::from_array(env, &[byte; 32])
}

#[test]
fn test_metered_reserve_settle_and_auto_change_refund() {
    let (env, client, token, token_id, owner, agent, provider) = setup();

    client.create_vault(&owner, &agent, &token_id, &500_000, &1_500_000);
    client.deposit(&owner, &agent, &2_000_000);
    client.set_provider_allowed(&owner, &agent, &provider, &true);

    let id = req_id(&env, 0x11);
    let res = client.reserve_call(&agent, &provider, &id, &400_000, &120);
    assert_eq!(res.status, ReservationStatus::Open);
    assert_eq!(res.max_amount, 400_000);

    let vault_mid = client.get_vault(&agent);
    assert_eq!(vault_mid.balance, 1_600_000);
    assert_eq!(vault_mid.locked, 400_000);
    assert_eq!(vault_mid.window_spent, 400_000);

    // Inference completes using fewer tokens than reserved: settle 135_000, auto-refund 265_000
    let resp_hash = req_id(&env, 0xAA);
    let receipt = client.settle_call(&provider, &id, &135_000, &240, &110, &resp_hash);
    assert_eq!(receipt.charged_amount, 135_000);
    assert_eq!(receipt.refunded_amount, 265_000);
    assert_eq!(receipt.prompt_tokens, 240);
    assert_eq!(receipt.completion_tokens, 110);

    let vault_after = client.get_vault(&agent);
    assert_eq!(vault_after.balance, 1_865_000);
    assert_eq!(vault_after.locked, 0);
    assert_eq!(vault_after.window_spent, 135_000);
    assert_eq!(token.balance(&provider), 135_000);

    let stats = client.get_stats();
    assert_eq!(stats.total_settled_calls, 1);
    assert_eq!(stats.total_settled_volume, 135_000);
    assert_eq!(stats.total_change_refunded, 265_000);
    assert_eq!(stats.total_tokens_billed, 350);
}

#[test]
fn test_guardrails_block_unlisted_provider_per_call_daily_replay_and_freeze() {
    let (env, client, _token, token_id, owner, agent, provider) = setup();
    let rogue = Address::generate(&env);

    client.create_vault(&owner, &agent, &token_id, &300_000, &500_000);
    client.deposit(&owner, &agent, &2_000_000);

    // 1. Unlisted provider blocked
    let err = client.try_reserve_call(&agent, &rogue, &req_id(&env, 1), &100_000, &60);
    assert_eq!(err, Err(Ok(Error::ProviderNotAllowed)));

    client.set_provider_allowed(&owner, &agent, &provider, &true);

    // 2. Per-call limit blocked
    let err = client.try_reserve_call(&agent, &provider, &req_id(&env, 2), &350_000, &60);
    assert_eq!(err, Err(Ok(Error::ExceedsPerCallLimit)));

    // 3. Valid call #1 (300_000)
    client.reserve_call(&agent, &provider, &req_id(&env, 3), &300_000, &60);

    // 4. Replay of same request_id blocked
    let err = client.try_reserve_call(&agent, &provider, &req_id(&env, 3), &100_000, &60);
    assert_eq!(err, Err(Ok(Error::ReplayRequestId)));

    // 5. Daily limit blocked (300_000 + 250_000 > 500_000)
    let err = client.try_reserve_call(&agent, &provider, &req_id(&env, 4), &250_000, &60);
    assert_eq!(err, Err(Ok(Error::ExceedsDailyLimit)));

    // 6. After 24h window rolls over, daily budget resets!
    env.ledger().with_mut(|li| {
        li.timestamp += 86_401;
    });
    client.reserve_call(&agent, &provider, &req_id(&env, 5), &250_000, &60);

    // 7. Kill switch freezes spending immediately
    client.set_frozen(&owner, &agent, &true);
    let err = client.try_reserve_call(&agent, &provider, &req_id(&env, 6), &10_000, &60);
    assert_eq!(err, Err(Ok(Error::VaultFrozen)));
}

#[test]
fn test_refund_by_provider_on_error_and_by_agent_after_expiry() {
    let (env, client, token, token_id, owner, agent, provider) = setup();
    client.create_vault(&owner, &agent, &token_id, &400_000, &1_000_000);
    client.deposit(&owner, &agent, &1_000_000);
    client.set_provider_allowed(&owner, &agent, &provider, &true);

    // Provider refunds immediately on upstream inference 500
    let id1 = req_id(&env, 0x21);
    client.reserve_call(&agent, &provider, &id1, &300_000, &120);
    let refunded = client.refund_call(&provider, &id1);
    assert_eq!(refunded, 300_000);
    assert_eq!(client.get_vault(&agent).balance, 1_000_000);
    assert_eq!(client.get_vault(&agent).window_spent, 0);

    // Agent cannot reclaim before expiry, but CAN reclaim after expiry
    let id2 = req_id(&env, 0x22);
    client.reserve_call(&agent, &provider, &id2, &250_000, &120);
    let early = client.try_refund_call(&agent, &id2);
    assert_eq!(early, Err(Ok(Error::ReservationNotExpired)));

    env.ledger().with_mut(|li| {
        li.timestamp += 121;
    });
    let reclaimed = client.refund_call(&agent, &id2);
    assert_eq!(reclaimed, 250_000);
    assert_eq!(client.get_vault(&agent).balance, 1_000_000);
    assert_eq!(client.get_vault(&agent).locked, 0);

    // Owner withdraws full balance cleanly
    client.withdraw(&owner, &agent, &1_000_000);
    assert_eq!(client.get_vault(&agent).balance, 0);
    assert_eq!(token.balance(&owner), 10_000_000);
}

#[test]
fn test_security_edge_cases_and_quota_restoration() {
    let (env, client, token, token_id, owner, agent, provider) = setup();
    let intruder = Address::generate(&env);

    // Invalid limits rejected (max_per_call > daily_limit or <= 0)
    assert_eq!(
        client.try_create_vault(&owner, &agent, &token_id, &600_000, &500_000),
        Err(Ok(Error::InvalidLimits))
    );
    assert_eq!(
        client.try_create_vault(&owner, &agent, &token_id, &0, &500_000),
        Err(Ok(Error::InvalidLimits))
    );

    client.create_vault(&owner, &agent, &token_id, &400_000, &500_000);
    // Duplicate vault rejected
    assert_eq!(
        client.try_create_vault(&owner, &agent, &token_id, &400_000, &500_000),
        Err(Ok(Error::VaultAlreadyExists))
    );

    // Unauthorized owner operations rejected
    assert_eq!(
        client.try_deposit(&intruder, &agent, &100_000),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        client.try_set_frozen(&intruder, &agent, &true),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        client.try_set_provider_allowed(&intruder, &agent, &provider, &true),
        Err(Ok(Error::Unauthorized))
    );

    client.deposit(&owner, &agent, &1_000_000);
    client.set_provider_allowed(&owner, &agent, &provider, &true);

    // Invalid TTL rejected (<30s or >3600s)
    assert_eq!(
        client.try_reserve_call(&agent, &provider, &req_id(&env, 0x41), &100_000, &10),
        Err(Ok(Error::InvalidTtl))
    );
    assert_eq!(
        client.try_reserve_call(&agent, &provider, &req_id(&env, 0x42), &100_000, &9_999),
        Err(Ok(Error::InvalidTtl))
    );

    // Reserve 400k out of 500k daily cap, settle only 100k -> 300k daily quota restored!
    let id1 = req_id(&env, 0x51);
    client.reserve_call(&agent, &provider, &id1, &400_000, &120);

    // Provider cannot over-charge beyond reserved max_amount
    assert_eq!(
        client.try_settle_call(&provider, &id1, &400_001, &10, &10, &req_id(&env, 0xBB)),
        Err(Ok(Error::ActualExceedsReserved))
    );
    // Intruder cannot settle provider's reservation
    assert_eq!(
        client.try_settle_call(&intruder, &id1, &100_000, &10, &10, &req_id(&env, 0xBB)),
        Err(Ok(Error::Unauthorized))
    );

    client.settle_call(&provider, &id1, &100_000, &50, &25, &req_id(&env, 0xBB));
    // Double settle rejected
    assert_eq!(
        client.try_settle_call(&provider, &id1, &100_000, &50, &25, &req_id(&env, 0xBB)),
        Err(Ok(Error::ReservationNotOpen))
    );

    // Because 300k of daily quota was restored on settle, a new 400k call succeeds! (100k + 400k <= 500k)
    let id2 = req_id(&env, 0x52);
    client.reserve_call(&agent, &provider, &id2, &400_000, &120);
    // Zero-charge settlement (e.g. cached/free completion) refunds 100% cleanly
    let rec0 = client.settle_call(&provider, &id2, &0, &10, &0, &req_id(&env, 0xCC));
    assert_eq!(rec0.charged_amount, 0);
    assert_eq!(rec0.refunded_amount, 400_000);
    assert_eq!(token.balance(&provider), 100_000);
    assert_eq!(client.get_vault(&agent).window_spent, 100_000);

    // Dynamic limit update works
    client.update_limits(&owner, &agent, &500_000, &2_000_000);
    assert_eq!(client.get_vault(&agent).daily_limit, 2_000_000);
}
