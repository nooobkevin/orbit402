#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN, Env,
};

const WINDOW_SECS: u64 = 86_400;
const MIN_TTL_SECS: u64 = 30;
const MAX_TTL_SECS: u64 = 3_600;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    VaultAlreadyExists = 1,
    VaultNotFound = 2,
    Unauthorized = 3,
    InvalidAmount = 4,
    InvalidLimits = 5,
    VaultFrozen = 6,
    ProviderNotAllowed = 7,
    ExceedsPerCallLimit = 8,
    ExceedsDailyLimit = 9,
    InsufficientBalance = 10,
    ReplayRequestId = 11,
    ReservationNotFound = 12,
    ReservationNotOpen = 13,
    ActualExceedsReserved = 14,
    ReservationNotExpired = 15,
    InvalidTtl = 16,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReservationStatus {
    Open = 0,
    Settled = 1,
    Refunded = 2,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultPolicy {
    pub owner: Address,
    pub agent: Address,
    pub token: Address,
    pub max_per_call: i128,
    pub daily_limit: i128,
    pub window_spent: i128,
    pub window_start: u64,
    pub balance: i128,
    pub locked: i128,
    pub frozen: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Reservation {
    pub request_id: BytesN<32>,
    pub agent: Address,
    pub provider: Address,
    pub max_amount: i128,
    pub created_at: u64,
    pub expiry: u64,
    pub status: ReservationStatus,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Receipt {
    pub request_id: BytesN<32>,
    pub agent: Address,
    pub provider: Address,
    pub charged_amount: i128,
    pub refunded_amount: i128,
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
    pub settled_at: u64,
    pub response_hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProtocolStats {
    pub total_vaults: u64,
    pub total_reservations: u64,
    pub total_settled_calls: u64,
    pub total_refunded_calls: u64,
    pub total_settled_volume: i128,
    pub total_change_refunded: i128,
    pub total_tokens_billed: u64,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Vault(Address),
    AllowedProvider(Address, Address),
    Reservation(BytesN<32>),
    Receipt(BytesN<32>),
    Stats,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultCreatedEvent {
    #[topic]
    pub agent: Address,
    pub owner: Address,
    pub max_per_call: i128,
    pub daily_limit: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DepositEvent {
    #[topic]
    pub agent: Address,
    pub amount: i128,
    pub balance: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawEvent {
    #[topic]
    pub agent: Address,
    pub amount: i128,
    pub balance: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProviderPolicyEvent {
    #[topic]
    pub agent: Address,
    pub provider: Address,
    pub allowed: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FrozenEvent {
    #[topic]
    pub agent: Address,
    pub frozen: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CallReservedEvent {
    #[topic]
    pub request_id: BytesN<32>,
    pub agent: Address,
    pub provider: Address,
    pub max_amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CallSettledEvent {
    #[topic]
    pub request_id: BytesN<32>,
    pub charged_amount: i128,
    pub refunded_amount: i128,
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CallRefundedEvent {
    #[topic]
    pub request_id: BytesN<32>,
    pub refunded_amount: i128,
}

#[contract]
pub struct Orbit402BudgetEscrow;

impl Orbit402BudgetEscrow {
    fn load_stats(env: &Env) -> ProtocolStats {
        env.storage()
            .instance()
            .get(&DataKey::Stats)
            .unwrap_or(ProtocolStats {
                total_vaults: 0,
                total_reservations: 0,
                total_settled_calls: 0,
                total_refunded_calls: 0,
                total_settled_volume: 0,
                total_change_refunded: 0,
                total_tokens_billed: 0,
            })
    }

    fn save_stats(env: &Env, stats: &ProtocolStats) {
        env.storage().instance().set(&DataKey::Stats, stats);
    }

    fn load_vault(env: &Env, agent: &Address) -> Result<VaultPolicy, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Vault(agent.clone()))
            .ok_or(Error::VaultNotFound)
    }

    fn save_vault(env: &Env, vault: &VaultPolicy) {
        env.storage()
            .persistent()
            .set(&DataKey::Vault(vault.agent.clone()), vault);
    }

    fn roll_window_if_needed(vault: &mut VaultPolicy, now: u64) {
        if now.saturating_sub(vault.window_start) >= WINDOW_SECS {
            vault.window_start = now;
            vault.window_spent = 0;
        }
    }
}

#[contractimpl]
impl Orbit402BudgetEscrow {
    /// Create a new spending-guardrail escrow vault for an AI agent.
    pub fn create_vault(
        env: Env,
        owner: Address,
        agent: Address,
        token: Address,
        max_per_call: i128,
        daily_limit: i128,
    ) -> Result<VaultPolicy, Error> {
        owner.require_auth();
        if max_per_call <= 0 || daily_limit <= 0 || max_per_call > daily_limit {
            return Err(Error::InvalidLimits);
        }
        let key = DataKey::Vault(agent.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::VaultAlreadyExists);
        }

        let now = env.ledger().timestamp();
        let vault = VaultPolicy {
            owner: owner.clone(),
            agent: agent.clone(),
            token,
            max_per_call,
            daily_limit,
            window_spent: 0,
            window_start: now,
            balance: 0,
            locked: 0,
            frozen: false,
        };
        Self::save_vault(&env, &vault);

        let mut stats = Self::load_stats(&env);
        stats.total_vaults += 1;
        Self::save_stats(&env, &stats);

        VaultCreatedEvent {
            agent,
            owner,
            max_per_call,
            daily_limit,
        }
        .publish(&env);
        Ok(vault)
    }

    /// Deposit SAC tokens (e.g., USDC or XLM SAC) into an agent's vault.
    pub fn deposit(env: Env, owner: Address, agent: Address, amount: i128) -> Result<i128, Error> {
        owner.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let mut vault = Self::load_vault(&env, &agent)?;
        if vault.owner != owner {
            return Err(Error::Unauthorized);
        }

        let client = token::Client::new(&env, &vault.token);
        client.transfer(&owner, &env.current_contract_address(), &amount);

        vault.balance += amount;
        Self::save_vault(&env, &vault);

        DepositEvent {
            agent,
            amount,
            balance: vault.balance,
        }
        .publish(&env);
        Ok(vault.balance)
    }

    /// Withdraw unlocked balance back to the vault owner.
    pub fn withdraw(env: Env, owner: Address, agent: Address, amount: i128) -> Result<i128, Error> {
        owner.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let mut vault = Self::load_vault(&env, &agent)?;
        if vault.owner != owner {
            return Err(Error::Unauthorized);
        }
        if vault.balance < amount {
            return Err(Error::InsufficientBalance);
        }

        vault.balance -= amount;
        Self::save_vault(&env, &vault);

        let client = token::Client::new(&env, &vault.token);
        client.transfer(&env.current_contract_address(), &owner, &amount);

        WithdrawEvent {
            agent,
            amount,
            balance: vault.balance,
        }
        .publish(&env);
        Ok(vault.balance)
    }

    /// Allow or revoke an inference provider for a specific agent vault.
    pub fn set_provider_allowed(
        env: Env,
        owner: Address,
        agent: Address,
        provider: Address,
        allowed: bool,
    ) -> Result<(), Error> {
        owner.require_auth();
        let vault = Self::load_vault(&env, &agent)?;
        if vault.owner != owner {
            return Err(Error::Unauthorized);
        }
        let key = DataKey::AllowedProvider(agent.clone(), provider.clone());
        if allowed {
            env.storage().persistent().set(&key, &true);
        } else {
            env.storage().persistent().remove(&key);
        }
        ProviderPolicyEvent {
            agent,
            provider,
            allowed,
        }
        .publish(&env);
        Ok(())
    }

    /// Emergency kill-switch to freeze or unfreeze agent spending.
    pub fn set_frozen(env: Env, owner: Address, agent: Address, frozen: bool) -> Result<(), Error> {
        owner.require_auth();
        let mut vault = Self::load_vault(&env, &agent)?;
        if vault.owner != owner {
            return Err(Error::Unauthorized);
        }
        vault.frozen = frozen;
        Self::save_vault(&env, &vault);
        FrozenEvent { agent, frozen }.publish(&env);
        Ok(())
    }

    /// Update per-call and 24-hour budget caps for an agent vault.
    pub fn update_limits(
        env: Env,
        owner: Address,
        agent: Address,
        max_per_call: i128,
        daily_limit: i128,
    ) -> Result<(), Error> {
        owner.require_auth();
        if max_per_call <= 0 || daily_limit <= 0 || max_per_call > daily_limit {
            return Err(Error::InvalidLimits);
        }
        let mut vault = Self::load_vault(&env, &agent)?;
        if vault.owner != owner {
            return Err(Error::Unauthorized);
        }
        vault.max_per_call = max_per_call;
        vault.daily_limit = daily_limit;
        Self::save_vault(&env, &vault);
        Ok(())
    }

    /// Agent authorizes and locks `max_amount` in escrow for an x402 inference request.
    pub fn reserve_call(
        env: Env,
        agent: Address,
        provider: Address,
        request_id: BytesN<32>,
        max_amount: i128,
        ttl_secs: u64,
    ) -> Result<Reservation, Error> {
        agent.require_auth();
        if max_amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if ttl_secs < MIN_TTL_SECS || ttl_secs > MAX_TTL_SECS {
            return Err(Error::InvalidTtl);
        }

        let res_key = DataKey::Reservation(request_id.clone());
        let rec_key = DataKey::Receipt(request_id.clone());
        if env.storage().persistent().has(&res_key) || env.storage().persistent().has(&rec_key) {
            return Err(Error::ReplayRequestId);
        }

        let mut vault = Self::load_vault(&env, &agent)?;
        if vault.frozen {
            return Err(Error::VaultFrozen);
        }
        let allowed = env
            .storage()
            .persistent()
            .get::<_, bool>(&DataKey::AllowedProvider(agent.clone(), provider.clone()))
            .unwrap_or(false);
        if !allowed {
            return Err(Error::ProviderNotAllowed);
        }
        if max_amount > vault.max_per_call {
            return Err(Error::ExceedsPerCallLimit);
        }

        let now = env.ledger().timestamp();
        Self::roll_window_if_needed(&mut vault, now);
        if vault.window_spent + max_amount > vault.daily_limit {
            return Err(Error::ExceedsDailyLimit);
        }
        if vault.balance < max_amount {
            return Err(Error::InsufficientBalance);
        }

        vault.balance -= max_amount;
        vault.locked += max_amount;
        vault.window_spent += max_amount;
        Self::save_vault(&env, &vault);

        let reservation = Reservation {
            request_id: request_id.clone(),
            agent: agent.clone(),
            provider: provider.clone(),
            max_amount,
            created_at: now,
            expiry: now + ttl_secs,
            status: ReservationStatus::Open,
        };
        env.storage().persistent().set(&res_key, &reservation);

        let mut stats = Self::load_stats(&env);
        stats.total_reservations += 1;
        Self::save_stats(&env, &stats);

        CallReservedEvent {
            request_id,
            agent,
            provider,
            max_amount,
        }
        .publish(&env);
        Ok(reservation)
    }

    /// Provider settles exact metered token usage and automatically refunds unused escrow.
    pub fn settle_call(
        env: Env,
        provider: Address,
        request_id: BytesN<32>,
        actual_amount: i128,
        prompt_tokens: u32,
        completion_tokens: u32,
        response_hash: BytesN<32>,
    ) -> Result<Receipt, Error> {
        provider.require_auth();
        if actual_amount < 0 {
            return Err(Error::InvalidAmount);
        }

        let res_key = DataKey::Reservation(request_id.clone());
        let mut reservation: Reservation = env
            .storage()
            .persistent()
            .get(&res_key)
            .ok_or(Error::ReservationNotFound)?;

        if reservation.provider != provider {
            return Err(Error::Unauthorized);
        }
        if reservation.status != ReservationStatus::Open {
            return Err(Error::ReservationNotOpen);
        }
        if actual_amount > reservation.max_amount {
            return Err(Error::ActualExceedsReserved);
        }

        let refund = reservation.max_amount - actual_amount;
        let mut vault = Self::load_vault(&env, &reservation.agent)?;
        vault.locked -= reservation.max_amount;
        vault.balance += refund;
        if vault.window_start <= reservation.created_at && vault.window_spent >= refund {
            vault.window_spent -= refund;
        }
        Self::save_vault(&env, &vault);

        if actual_amount > 0 {
            let client = token::Client::new(&env, &vault.token);
            client.transfer(&env.current_contract_address(), &provider, &actual_amount);
        }

        reservation.status = ReservationStatus::Settled;
        env.storage().persistent().set(&res_key, &reservation);

        let now = env.ledger().timestamp();
        let receipt = Receipt {
            request_id: request_id.clone(),
            agent: reservation.agent.clone(),
            provider: provider.clone(),
            charged_amount: actual_amount,
            refunded_amount: refund,
            prompt_tokens,
            completion_tokens,
            settled_at: now,
            response_hash,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Receipt(request_id.clone()), &receipt);

        let mut stats = Self::load_stats(&env);
        stats.total_settled_calls += 1;
        stats.total_settled_volume += actual_amount;
        stats.total_change_refunded += refund;
        stats.total_tokens_billed += (prompt_tokens as u64) + (completion_tokens as u64);
        Self::save_stats(&env, &stats);

        CallSettledEvent {
            request_id,
            charged_amount: actual_amount,
            refunded_amount: refund,
            prompt_tokens,
            completion_tokens,
        }
        .publish(&env);
        Ok(receipt)
    }

    /// Refund a full reservation: provider may cancel anytime; agent/owner may reclaim after expiry.
    pub fn refund_call(env: Env, caller: Address, request_id: BytesN<32>) -> Result<i128, Error> {
        caller.require_auth();

        let res_key = DataKey::Reservation(request_id.clone());
        let mut reservation: Reservation = env
            .storage()
            .persistent()
            .get(&res_key)
            .ok_or(Error::ReservationNotFound)?;
        if reservation.status != ReservationStatus::Open {
            return Err(Error::ReservationNotOpen);
        }

        let mut vault = Self::load_vault(&env, &reservation.agent)?;
        let now = env.ledger().timestamp();
        let is_provider = caller == reservation.provider;
        let is_agent_or_owner = caller == reservation.agent || caller == vault.owner;

        if !is_provider {
            if !is_agent_or_owner {
                return Err(Error::Unauthorized);
            }
            if now < reservation.expiry {
                return Err(Error::ReservationNotExpired);
            }
        }

        let amount = reservation.max_amount;
        vault.locked -= amount;
        vault.balance += amount;
        if vault.window_start <= reservation.created_at && vault.window_spent >= amount {
            vault.window_spent -= amount;
        }
        Self::save_vault(&env, &vault);

        reservation.status = ReservationStatus::Refunded;
        env.storage().persistent().set(&res_key, &reservation);

        let mut stats = Self::load_stats(&env);
        stats.total_refunded_calls += 1;
        Self::save_stats(&env, &stats);

        CallRefundedEvent {
            request_id,
            refunded_amount: amount,
        }
        .publish(&env);
        Ok(amount)
    }

    pub fn get_vault(env: Env, agent: Address) -> Result<VaultPolicy, Error> {
        Self::load_vault(&env, &agent)
    }

    pub fn get_reservation(env: Env, request_id: BytesN<32>) -> Result<Reservation, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Reservation(request_id))
            .ok_or(Error::ReservationNotFound)
    }

    pub fn get_receipt(env: Env, request_id: BytesN<32>) -> Result<Receipt, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Receipt(request_id))
            .ok_or(Error::ReservationNotFound)
    }

    pub fn is_provider_allowed(env: Env, agent: Address, provider: Address) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::AllowedProvider(agent, provider))
            .unwrap_or(false)
    }

    pub fn get_stats(env: Env) -> ProtocolStats {
        Self::load_stats(&env)
    }
}

#[cfg(test)]
mod test;
