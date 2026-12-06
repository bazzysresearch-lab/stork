//! StorkLaunchpad: token factory that launches straight into Ekubo, plus fee accounting.
//!
//! Flow
//! 1. `create_token` deploys a StorkToken and puts its whole supply into a one-sided Ekubo
//!    position against an allowlisted quote token: token only, from the starting price upward.
//!    The coin trades on Ekubo from that transaction on. There is no bonding curve.
//! 2. The creator may buy first inside the launch transaction, as a normal swap on that pool.
//! 3. The position is owned by this contract and there is no code path that removes its
//!    liquidity: it is locked forever. `collect_pool_fees` (anyone) collects its trading fees
//!    and splits them between creator and treasury.

#[starknet::contract]
pub mod StorkLaunchpad {
    use core::hash::HashStateTrait;
    use core::num::traits::{Sqrt, Zero};
    use core::poseidon::PoseidonTrait;
    use ekubo::components::util::{call_core_with_callback, consume_callback_data, handle_delta};
    use ekubo::interfaces::core::{
        ICoreDispatcher, ICoreDispatcherTrait, ILocker, SwapParameters, UpdatePositionParameters,
    };
    use ekubo::math::max_liquidity::max_liquidity;
    use ekubo::math::ticks::{
        max_sqrt_ratio, min_sqrt_ratio, sqrt_ratio_to_tick, tick_to_sqrt_ratio,
    };
    use ekubo::types::bounds::{Bounds, max_bounds};
    use ekubo::types::i129::i129;
    use ekubo::types::keys::PoolKey;
    use openzeppelin_access::ownable::OwnableComponent;
    use openzeppelin_interfaces::erc20::{IERC20Dispatcher, IERC20DispatcherTrait};
    use starknet::storage::{
        Map, MutableVecTrait, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess, Vec, VecTrait,
    };
    use starknet::syscalls::deploy_syscall;
    use starknet::{
        ClassHash, ContractAddress, SyscallResultTrait, get_block_timestamp, get_caller_address,
        get_contract_address,
    };
    use crate::curve;
    use crate::interfaces::{
        Curve, IStorkLaunchpad, LaunchpadConfig, QuoteConfig, STATE_GRADUATED, STATE_NONE,
    };
    use crate::token::{IStorkTokenDispatcher, IStorkTokenDispatcherTrait};

    component!(path: OwnableComponent, storage: ownable, event: OwnableEvent);

    #[abi(embed_v0)]
    impl OwnableMixinImpl = OwnableComponent::OwnableMixinImpl<ContractState>;
    impl OwnableInternalImpl = OwnableComponent::InternalImpl<ContractState>;

    const MIN_VIRTUAL_QUOTE: u256 = 1_000_000; // guards against a zero/near-zero start price

    #[storage]
    struct Storage {
        #[substorage(v0)]
        ownable: OwnableComponent::Storage,
        treasury: ContractAddress,
        token_class_hash: ClassHash,
        ekubo_core: ContractAddress,
        pool_fee: u128,
        pool_tick_spacing: u128,
        trade_fee_bps: u256,
        creator_share_bps: u256,
        creation_fee_token: ContractAddress,
        creation_fee_amount: u256,
        creator_max_initial_buy_bps: u256,
        launches_paused: bool,
        quote_configs: Map<ContractAddress, QuoteConfig>,
        quote_known: Map<ContractAddress, bool>,
        quote_list: Vec<ContractAddress>,
        curves: Map<ContractAddress, Curve>,
        launches: Vec<ContractAddress>,
        creator_fees: Map<(ContractAddress, ContractAddress), u256>,
        treasury_fees: Map<ContractAddress, u256>,
        /// lower/upper tick of each coin's locked position (magnitude, is_negative)
        pool_lower: Map<ContractAddress, (u128, bool)>,
        pool_upper: Map<ContractAddress, (u128, bool)>,
        nonce: felt252,
        /// treasury's share of trading fees buys back the coin and burns it
        buyback_enabled: bool,
        burned_total: Map<ContractAddress, u256>,
        buyback_quote_total: Map<ContractAddress, u256>,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        #[flat]
        OwnableEvent: OwnableComponent::Event,
        TokenLaunched: TokenLaunched,
        Graduated: Graduated,
        PoolFeesCollected: PoolFeesCollected,
        CreatorFeesClaimed: CreatorFeesClaimed,
        TreasuryFeesWithdrawn: TreasuryFeesWithdrawn,
        CreatorTransferred: CreatorTransferred,
        QuoteConfigSet: QuoteConfigSet,
        BuybackBurned: BuybackBurned,
    }

    #[derive(Drop, starknet::Event)]
    pub struct BuybackBurned {
        #[key]
        pub token: ContractAddress,
        pub quote: ContractAddress,
        /// treasury's share of the quote fees, spent buying the coin back
        pub quote_spent: u256,
        /// coins bought back with it
        pub tokens_bought: u256,
        /// coins burned: the ones bought back plus the treasury's share of coin-side fees
        pub tokens_burned: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct TokenLaunched {
        #[key]
        pub token: ContractAddress,
        #[key]
        pub creator: ContractAddress,
        #[key]
        pub quote: ContractAddress,
        pub name: ByteArray,
        pub symbol: ByteArray,
        pub metadata_uri: ByteArray,
        pub virtual_quote_reserve: u256,
        pub virtual_token_reserve: u256,
        pub timestamp: u64,
        pub buy_limit: bool,
        pub launch_tax_bps: u16,
        pub launch_tax_secs: u64,
    }

    #[derive(Drop, starknet::Event)]
    pub struct Graduated {
        #[key]
        pub token: ContractAddress,
        pub quote: ContractAddress,
        pub pool_fee: u128,
        pub pool_tick_spacing: u128,
        pub liquidity: u128,
        pub quote_in_pool: u256,
        pub tokens_in_pool: u256,
        pub tokens_burned: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct PoolFeesCollected {
        #[key]
        pub token: ContractAddress,
        pub token_fees: u256,
        pub quote_fees: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct CreatorFeesClaimed {
        #[key]
        pub creator: ContractAddress,
        #[key]
        pub fee_token: ContractAddress,
        pub amount: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct TreasuryFeesWithdrawn {
        #[key]
        pub fee_token: ContractAddress,
        pub amount: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct CreatorTransferred {
        #[key]
        pub token: ContractAddress,
        pub previous: ContractAddress,
        pub new_creator: ContractAddress,
    }

    #[derive(Drop, starknet::Event)]
    pub struct QuoteConfigSet {
        #[key]
        pub quote: ContractAddress,
        pub enabled: bool,
        pub virtual_quote_reserve: u256,
    }

    pub mod Errors {
        pub const LAUNCHES_PAUSED: felt252 = 'SOLARK: launches paused';
        pub const QUOTE_NOT_ALLOWED: felt252 = 'SOLARK: quote not allowed';
        pub const NOT_GRADUATED: felt252 = 'SOLARK: not graduated';
        pub const UNKNOWN_TOKEN: felt252 = 'SOLARK: unknown token';
        pub const ZERO_AMOUNT: felt252 = 'SOLARK: zero amount';
        pub const SLIPPAGE: felt252 = 'SOLARK: slippage';
        pub const CREATOR_CAP: felt252 = 'SOLARK: creator buy too large';
        pub const TRANSFER_FAILED: felt252 = 'SOLARK: transfer failed';
        pub const NOT_CREATOR: felt252 = 'SOLARK: not creator';
        pub const BAD_PARAM: felt252 = 'SOLARK: bad parameter';
        pub const PRICE_NOT_REACHED: felt252 = 'SOLARK: pool price not reached';
        pub const ZERO_ADDRESS: felt252 = 'SOLARK: zero address';
        pub const FRONT_RUN: felt252 = 'SOLARK: pool was front-run';
    }

    #[derive(Copy, Drop, Serde)]
    struct LaunchData {
        pool_key: PoolKey,
        token_is_0: bool,
        /// price the pool must sit at before the position is added (a bound of the position)
        target_sqrt_ratio: u256,
        bounds: Bounds,
        tokens: u128,
        /// quote the creator spends on the first buy (already held by this contract); 0 = none
        buy_quote: u128,
    }

    #[derive(Copy, Drop, Serde)]
    struct CollectData {
        pool_key: PoolKey,
        bounds: Bounds,
        token_is_0: bool,
        /// 0 = no buyback; otherwise the share of quote fees to swap back into the coin
        buyback_share_bps: u256,
    }

    #[derive(Copy, Drop, Serde)]
    enum CallbackData {
        Launch: LaunchData,
        CollectFees: CollectData,
    }

    #[derive(Drop, Serde)]
    struct LaunchResult {
        liquidity: u128,
        /// tokens the creator's first buy bought, and the quote it cost
        bought: u128,
        paid: u128,
        /// quote received when moving a pre-initialized pool to the starting price
        quote_received: u128,
    }

    #[constructor]
    fn constructor(
        ref self: ContractState,
        owner: ContractAddress,
        treasury: ContractAddress,
        token_class_hash: ClassHash,
        ekubo_core: ContractAddress,
        creation_fee_token: ContractAddress,
        creation_fee_amount: u256,
    ) {
        assert(treasury.is_non_zero(), Errors::ZERO_ADDRESS);
        assert(ekubo_core.is_non_zero(), Errors::ZERO_ADDRESS);
        self.ownable.initializer(owner);
        self.treasury.write(treasury);
        self.token_class_hash.write(token_class_hash);
        self.ekubo_core.write(ekubo_core);
        // 1% pool fee (0.128 fixed point) and ~2% tick spacing, Ekubo's usual 1% tier
        self.pool_fee.write(3402823669209384634633746074317682114);
        self.pool_tick_spacing.write(19802);
        self.trade_fee_bps.write(100);
        self.creator_share_bps.write(5000);
        self.creation_fee_token.write(creation_fee_token);
        self.creation_fee_amount.write(creation_fee_amount);
        self.creator_max_initial_buy_bps.write(500);
        self.buyback_enabled.write(true);
    }

    // ------------------------------------------------------------------------------------------
    // internal helpers
    // ------------------------------------------------------------------------------------------

    fn erc20(address: ContractAddress) -> IERC20Dispatcher {
        IERC20Dispatcher { contract_address: address }
    }

    fn pay_out(token: ContractAddress, to: ContractAddress, amount: u256) {
        if amount.is_non_zero() {
            assert(erc20(token).transfer(to, amount), Errors::TRANSFER_FAILED);
        }
    }

    fn pull_in(token: ContractAddress, from: ContractAddress, amount: u256) {
        if amount.is_non_zero() {
            assert(
                erc20(token).transfer_from(from, get_contract_address(), amount),
                Errors::TRANSFER_FAILED,
            );
        }
    }

    fn to_u128(x: u256) -> u128 {
        x.try_into().expect('SOLARK: amount too large')
    }

    /// Applies a core delta (positive = owed to core) to an available amount.
    fn apply_delta(available: u128, delta: i129) -> u128 {
        if delta.sign {
            available + delta.mag
        } else {
            assert(available >= delta.mag, 'SOLARK: delta exceeds balance');
            available - delta.mag
        }
    }

    /// sqrt(amount1 / amount0) as an Ekubo 64.128 sqrt ratio, clamped to the valid range.
    fn sqrt_ratio_from_amounts(amount0: u256, amount1: u256) -> u256 {
        let ratio_x128: u256 = (amount1 * u256 { low: 0, high: 1 }) / amount0;
        let root: u128 = ratio_x128.sqrt();
        let mut sqrt_ratio: u256 = root.into() * 0x10000000000000000_u256;
        let min = min_sqrt_ratio();
        let max = max_sqrt_ratio();
        if sqrt_ratio < min {
            sqrt_ratio = min;
        }
        if sqrt_ratio >= max {
            sqrt_ratio = max - 1;
        }
        sqrt_ratio
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn read_curve(self: @ContractState, token: ContractAddress) -> Curve {
            let c = self.curves.read(token);
            assert(c.state != STATE_NONE, Errors::UNKNOWN_TOKEN);
            c
        }

        fn split_fee(
            ref self: ContractState,
            creator: ContractAddress,
            fee_token: ContractAddress,
            fee: u256,
        ) {
            if fee.is_zero() {
                return;
            }
            let creator_part = fee * self.creator_share_bps.read() / curve::BPS;
            let treasury_part = fee - creator_part;
            let key = (creator, fee_token);
            self.creator_fees.write(key, self.creator_fees.read(key) + creator_part);
            self.treasury_fees.write(fee_token, self.treasury_fees.read(fee_token) + treasury_part);
        }

        fn bounds_of(self: @ContractState, token: ContractAddress) -> Bounds {
            let (lm, ls) = self.pool_lower.read(token);
            let (um, us) = self.pool_upper.read(token);
            Bounds { lower: i129 { mag: lm, sign: ls }, upper: i129 { mag: um, sign: us } }
        }

        fn pool_key_for(
            self: @ContractState,
            token: ContractAddress,
            quote: ContractAddress,
            fee: u128,
            tick_spacing: u128,
        ) -> PoolKey {
            let (token0, token1) = if token < quote {
                (token, quote)
            } else {
                (quote, token)
            };
            PoolKey { token0, token1, fee, tick_spacing, extension: Zero::zero() }
        }
    }

    // ------------------------------------------------------------------------------------------
    // Ekubo lock callback
    // ------------------------------------------------------------------------------------------

    #[abi(embed_v0)]
    impl LockerImpl of ILocker<ContractState> {
        fn locked(ref self: ContractState, id: u32, data: Span<felt252>) -> Span<felt252> {
            let core = ICoreDispatcher { contract_address: self.ekubo_core.read() };
            let this = get_contract_address();
            let callback = consume_callback_data::<CallbackData>(core, data);
            let mut output: Array<felt252> = array![];
            match callback {
                CallbackData::Launch(l) => {
                    let pool_key = l.pool_key;
                    let (token, quote) = if l.token_is_0 {
                        (pool_key.token0, pool_key.token1)
                    } else {
                        (pool_key.token1, pool_key.token0)
                    };
                    let mut d_token: i129 = Zero::zero();
                    let mut d_quote: i129 = Zero::zero();
                    let mut tokens = l.tokens;
                    let mut quote_received: u128 = 0;

                    // If someone initialized the pool at another price, move it to ours. Nobody
                    // else can hold the token yet, so the only liquidity that can sit in the way
                    // is quote bidding for it: selling into that pays us quote. The move never
                    // spends quote, and the launch stops if it would.
                    let price = core.get_pool_price(pool_key);
                    if price.sqrt_ratio != l.target_sqrt_ratio {
                        let is_token1 = l.target_sqrt_ratio > price.sqrt_ratio;
                        let selling_token = is_token1 != l.token_is_0;
                        let amount = if selling_token {
                            tokens
                        } else {
                            0x1000000000000000000000000
                        };
                        let delta = core
                            .swap(
                                pool_key,
                                SwapParameters {
                                    amount: i129 { mag: amount, sign: false },
                                    is_token1,
                                    sqrt_ratio_limit: l.target_sqrt_ratio,
                                    skip_ahead: 0,
                                },
                            );
                        let (dt, dq) = if l.token_is_0 {
                            (delta.amount0, delta.amount1)
                        } else {
                            (delta.amount1, delta.amount0)
                        };
                        assert(dq.sign || dq.mag == 0, Errors::FRONT_RUN);
                        assert(
                            core.get_pool_price(pool_key).sqrt_ratio == l.target_sqrt_ratio,
                            Errors::PRICE_NOT_REACHED,
                        );
                        quote_received = dq.mag;
                        tokens = apply_delta(tokens, dt);
                        d_token = d_token + dt;
                        d_quote = d_quote + dq;
                    }

                    // the whole supply, token only, from the starting price upward
                    let (amount0, amount1) = if l.token_is_0 {
                        (tokens, 0)
                    } else {
                        (0, tokens)
                    };
                    let liquidity = max_liquidity(
                        l.target_sqrt_ratio,
                        tick_to_sqrt_ratio(l.bounds.lower),
                        tick_to_sqrt_ratio(l.bounds.upper),
                        amount0,
                        amount1,
                    );
                    let delta = core
                        .update_position(
                            pool_key,
                            UpdatePositionParameters {
                                salt: 0,
                                bounds: l.bounds,
                                liquidity_delta: i129 { mag: liquidity, sign: false },
                            },
                        );
                    let (dt, dq) = if l.token_is_0 {
                        (delta.amount0, delta.amount1)
                    } else {
                        (delta.amount1, delta.amount0)
                    };
                    assert(dq.mag == 0, Errors::FRONT_RUN);
                    d_token = d_token + dt;

                    // the creator's first buy: a normal swap on the new pool
                    let mut bought: u128 = 0;
                    let mut paid: u128 = 0;
                    if l.buy_quote > 0 {
                        let is_token1 = l.token_is_0;
                        let limit = if is_token1 {
                            tick_to_sqrt_ratio(l.bounds.upper)
                        } else {
                            tick_to_sqrt_ratio(l.bounds.lower)
                        };
                        let delta = core
                            .swap(
                                pool_key,
                                SwapParameters {
                                    amount: i129 { mag: l.buy_quote, sign: false },
                                    is_token1,
                                    sqrt_ratio_limit: limit,
                                    skip_ahead: 0,
                                },
                            );
                        let (dt, dq) = if l.token_is_0 {
                            (delta.amount0, delta.amount1)
                        } else {
                            (delta.amount1, delta.amount0)
                        };
                        assert(dt.sign || dt.mag == 0, Errors::FRONT_RUN);
                        assert(!dq.sign && dq.mag <= l.buy_quote, Errors::FRONT_RUN);
                        bought = dt.mag;
                        paid = dq.mag;
                        d_token = d_token + dt;
                        d_quote = d_quote + dq;
                    }

                    handle_delta(core, token, d_token, this);
                    handle_delta(core, quote, d_quote, this);
                    Serde::serialize(
                        @LaunchResult { liquidity, bought, paid, quote_received }, ref output,
                    );
                },
                CallbackData::CollectFees(c) => {
                    let pool_key = c.pool_key;
                    let delta = core.collect_fees(pool_key, 0, c.bounds);
                    let mut d0 = delta.amount0;
                    let mut d1 = delta.amount1;
                    let (fees0, fees1) = (delta.amount0.mag, delta.amount1.mag);
                    let quote_fees: u128 = if c.token_is_0 {
                        fees1
                    } else {
                        fees0
                    };
                    // buy the coin back with the treasury's share of the quote fees, in the
                    // same lock, before anything leaves the pool
                    let spend: u128 = if c.buyback_share_bps.is_zero() {
                        0
                    } else {
                        let quote_u256: u256 = quote_fees.into();
                        (quote_u256 * c.buyback_share_bps / curve::BPS).try_into().unwrap()
                    };
                    let mut bought: u128 = 0;
                    let mut paid: u128 = 0;
                    if spend > 0 {
                        let is_token1 = c.token_is_0;
                        let limit = if is_token1 {
                            tick_to_sqrt_ratio(c.bounds.upper)
                        } else {
                            tick_to_sqrt_ratio(c.bounds.lower)
                        };
                        let s = core
                            .swap(
                                pool_key,
                                SwapParameters {
                                    amount: i129 { mag: spend, sign: false },
                                    is_token1,
                                    sqrt_ratio_limit: limit,
                                    skip_ahead: 0,
                                },
                            );
                        let (dt, dq) = if c.token_is_0 {
                            (s.amount0, s.amount1)
                        } else {
                            (s.amount1, s.amount0)
                        };
                        assert(dt.sign || dt.mag == 0, Errors::FRONT_RUN);
                        assert(!dq.sign && dq.mag <= spend, Errors::FRONT_RUN);
                        bought = dt.mag;
                        paid = dq.mag;
                        d0 = d0 + s.amount0;
                        d1 = d1 + s.amount1;
                    }
                    handle_delta(core, pool_key.token0, d0, this);
                    handle_delta(core, pool_key.token1, d1, this);
                    Serde::serialize(@(fees0, fees1, bought, paid), ref output);
                },
            }
            let _ = id;
            output.span()
        }
    }

    // ------------------------------------------------------------------------------------------
    // external
    // ------------------------------------------------------------------------------------------

    #[abi(embed_v0)]
    impl StorkLaunchpadImpl of IStorkLaunchpad<ContractState> {
        fn create_token(
            ref self: ContractState,
            name: ByteArray,
            symbol: ByteArray,
            metadata_uri: ByteArray,
            quote: ContractAddress,
            initial_buy_quote: u256,
            min_tokens_out: u256,
        ) -> ContractAddress {
            assert(!self.launches_paused.read(), Errors::LAUNCHES_PAUSED);
            let config = self.quote_configs.read(quote);
            assert(config.enabled, Errors::QUOTE_NOT_ALLOWED);
            let creator = get_caller_address();
            let this = get_contract_address();

            // creation fee goes straight to the treasury
            let fee_amount = self.creation_fee_amount.read();
            if fee_amount.is_non_zero() {
                assert(
                    erc20(self.creation_fee_token.read())
                        .transfer_from(creator, self.treasury.read(), fee_amount),
                    Errors::TRANSFER_FAILED,
                );
            }

            // deploy the token with the whole supply minted to this contract
            let nonce = self.nonce.read() + 1;
            self.nonce.write(nonce);
            let salt = PoseidonTrait::new().update(creator.into()).update(nonce).finalize();
            let mut calldata: Array<felt252> = array![];
            Serde::serialize(@name, ref calldata);
            Serde::serialize(@symbol, ref calldata);
            Serde::serialize(@curve::TOTAL_SUPPLY, ref calldata);
            Serde::serialize(@this, ref calldata);
            let (token, _) = deploy_syscall(
                self.token_class_hash.read(), salt, calldata.span(), false,
            )
                .unwrap_syscall();
            // freely transferable from the start: it trades on Ekubo right away
            IStorkTokenDispatcher { contract_address: token }.mark_graduated();

            // starting price = virtual_quote_reserve / VIRTUAL_TOKEN_RESERVE, snapped to a tick
            // the pool can use. The position holds token only, on the side where it gets sold
            // as the price of the token rises.
            let fee = self.pool_fee.read();
            let tick_spacing = self.pool_tick_spacing.read();
            let pool_key = self.pool_key_for(token, quote, fee, tick_spacing);
            let token_is_0 = pool_key.token0 == token;
            let raw_sqrt_ratio = if token_is_0 {
                sqrt_ratio_from_amounts(curve::VIRTUAL_TOKEN_RESERVE, config.virtual_quote_reserve)
            } else {
                sqrt_ratio_from_amounts(config.virtual_quote_reserve, curve::VIRTUAL_TOKEN_RESERVE)
            };
            let raw_tick = sqrt_ratio_to_tick(raw_sqrt_ratio);
            let mut start_tick = i129 {
                mag: raw_tick.mag - raw_tick.mag % tick_spacing, sign: raw_tick.sign,
            };
            if start_tick.mag == 0 {
                start_tick.sign = false;
            }
            let full = max_bounds(tick_spacing);
            let bounds = if token_is_0 {
                Bounds { lower: start_tick, upper: full.upper }
            } else {
                Bounds { lower: full.lower, upper: start_tick }
            };
            assert(bounds.lower < bounds.upper, Errors::BAD_PARAM);
            let target_sqrt_ratio = tick_to_sqrt_ratio(start_tick);

            let now = get_block_timestamp();
            self
                .curves
                .write(
                    token,
                    Curve {
                        quote,
                        creator,
                        quote_reserve: config.virtual_quote_reserve,
                        token_reserve: curve::VIRTUAL_TOKEN_RESERVE,
                        real_quote: 0,
                        tokens_sold: 0,
                        launched_at: now,
                        state: STATE_GRADUATED,
                        pool_fee: fee,
                        pool_tick_spacing: tick_spacing,
                        buy_limit: false,
                        launch_tax_bps: 0,
                        launch_tax_secs: 0,
                    },
                );
            self.pool_lower.write(token, (bounds.lower.mag, bounds.lower.sign));
            self.pool_upper.write(token, (bounds.upper.mag, bounds.upper.sign));
            self.launches.push(token);

            // the creator's first buy is paid from quote pulled in here; what is not spent goes back
            pull_in(quote, creator, initial_buy_quote);

            let core = ICoreDispatcher { contract_address: self.ekubo_core.read() };
            let _ = core.maybe_initialize_pool(pool_key, start_tick);
            let result: LaunchResult = call_core_with_callback(
                core,
                @CallbackData::Launch(
                    LaunchData {
                        pool_key,
                        token_is_0,
                        target_sqrt_ratio,
                        bounds,
                        tokens: to_u128(curve::TOTAL_SUPPLY),
                        buy_quote: to_u128(initial_buy_quote),
                    },
                ),
            );

            let bought: u256 = result.bought.into();
            if initial_buy_quote.is_non_zero() {
                assert(bought.is_non_zero(), Errors::ZERO_AMOUNT);
                assert(bought >= min_tokens_out, Errors::SLIPPAGE);
                let cap = curve::TOTAL_SUPPLY
                    * self.creator_max_initial_buy_bps.read()
                    / curve::BPS;
                assert(bought <= cap, Errors::CREATOR_CAP);
                pay_out(token, creator, bought);
                pay_out(quote, creator, initial_buy_quote - result.paid.into());
            }
            // quote earned while moving a pre-initialized pool belongs to nobody: treasury
            if result.quote_received > 0 {
                self
                    .treasury_fees
                    .write(
                        quote, self.treasury_fees.read(quote) + result.quote_received.into(),
                    );
            }
            // rounding dust that did not fit the position is burned
            let dust = erc20(token).balance_of(this);
            if dust.is_non_zero() {
                IStorkTokenDispatcher { contract_address: token }.burn(dust);
            }
            let tokens_in_pool = curve::TOTAL_SUPPLY - dust - bought;

            self
                .emit(
                    TokenLaunched {
                        token,
                        creator,
                        quote,
                        name,
                        symbol,
                        metadata_uri,
                        virtual_quote_reserve: config.virtual_quote_reserve,
                        virtual_token_reserve: curve::VIRTUAL_TOKEN_RESERVE,
                        timestamp: now,
                        buy_limit: false,
                        launch_tax_bps: 0,
                        launch_tax_secs: 0,
                    },
                );
            self
                .emit(
                    Graduated {
                        token,
                        quote,
                        pool_fee: fee,
                        pool_tick_spacing: tick_spacing,
                        liquidity: result.liquidity,
                        quote_in_pool: result.paid.into(),
                        tokens_in_pool,
                        tokens_burned: dust,
                    },
                );
            token
        }

        fn collect_pool_fees(ref self: ContractState, token: ContractAddress) -> (u256, u256) {
            let c = self.read_curve(token);
            assert(c.state == STATE_GRADUATED, Errors::NOT_GRADUATED);
            let pool_key = self.pool_key_for(token, c.quote, c.pool_fee, c.pool_tick_spacing);
            let core = ICoreDispatcher { contract_address: self.ekubo_core.read() };
            let token_is_0 = pool_key.token0 == token;
            let buyback = self.buyback_enabled.read();
            let creator_bps = self.creator_share_bps.read();
            let buyback_share_bps = if buyback {
                curve::BPS - creator_bps
            } else {
                0
            };
            let (fees0, fees1, bought, paid): (u128, u128, u128, u128) = call_core_with_callback(
                core,
                @CallbackData::CollectFees(
                    CollectData {
                        pool_key, bounds: self.bounds_of(token), token_is_0, buyback_share_bps,
                    },
                ),
            );
            let (token_fees, quote_fees): (u256, u256) = if token_is_0 {
                (fees0.into(), fees1.into())
            } else {
                (fees1.into(), fees0.into())
            };
            if buyback {
                // creator keeps their share as before; the treasury's share is burned
                let creator_token = token_fees * creator_bps / curve::BPS;
                let creator_quote = quote_fees * creator_bps / curve::BPS;
                let key_t = (c.creator, token);
                let key_q = (c.creator, c.quote);
                self.creator_fees.write(key_t, self.creator_fees.read(key_t) + creator_token);
                self.creator_fees.write(key_q, self.creator_fees.read(key_q) + creator_quote);
                // any rounding left from the swap stays with the treasury
                let quote_left = quote_fees - creator_quote - paid.into();
                if quote_left > 0 {
                    self
                        .treasury_fees
                        .write(c.quote, self.treasury_fees.read(c.quote) + quote_left);
                }
                let burn: u256 = token_fees - creator_token + bought.into();
                if burn > 0 {
                    IStorkTokenDispatcher { contract_address: token }.burn(burn);
                    self.burned_total.write(token, self.burned_total.read(token) + burn);
                    self
                        .buyback_quote_total
                        .write(token, self.buyback_quote_total.read(token) + paid.into());
                    self
                        .emit(
                            BuybackBurned {
                                token,
                                quote: c.quote,
                                quote_spent: paid.into(),
                                tokens_bought: bought.into(),
                                tokens_burned: burn,
                            },
                        );
                }
            } else {
                self.split_fee(c.creator, token, token_fees);
                self.split_fee(c.creator, c.quote, quote_fees);
            }
            self.emit(PoolFeesCollected { token, token_fees, quote_fees });
            (token_fees, quote_fees)
        }

        fn claim_creator_fees(ref self: ContractState, fee_token: ContractAddress) -> u256 {
            let creator = get_caller_address();
            let amount = self.creator_fees.read((creator, fee_token));
            self.creator_fees.write((creator, fee_token), 0);
            pay_out(fee_token, creator, amount);
            self.emit(CreatorFeesClaimed { creator, fee_token, amount });
            amount
        }

        fn withdraw_treasury_fees(ref self: ContractState, fee_token: ContractAddress) -> u256 {
            let amount = self.treasury_fees.read(fee_token);
            self.treasury_fees.write(fee_token, 0);
            pay_out(fee_token, self.treasury.read(), amount);
            self.emit(TreasuryFeesWithdrawn { fee_token, amount });
            amount
        }

        fn transfer_creator(
            ref self: ContractState, token: ContractAddress, new_creator: ContractAddress,
        ) {
            let mut c = self.read_curve(token);
            assert(get_caller_address() == c.creator, Errors::NOT_CREATOR);
            assert(new_creator.is_non_zero(), Errors::ZERO_ADDRESS);
            let previous = c.creator;
            c.creator = new_creator;
            self.curves.write(token, c);
            self.emit(CreatorTransferred { token, previous, new_creator });
        }

        // ---- views ----

        fn get_curve(self: @ContractState, token: ContractAddress) -> Curve {
            self.curves.read(token)
        }

        fn get_pool_key(self: @ContractState, token: ContractAddress) -> PoolKey {
            let c = self.read_curve(token);
            self.pool_key_for(token, c.quote, c.pool_fee, c.pool_tick_spacing)
        }

        fn get_pool_bounds(self: @ContractState, token: ContractAddress) -> (i129, i129) {
            let _ = self.read_curve(token);
            let b = self.bounds_of(token);
            (b.lower, b.upper)
        }

        fn get_quote_config(self: @ContractState, quote: ContractAddress) -> QuoteConfig {
            self.quote_configs.read(quote)
        }

        fn get_quote_tokens(self: @ContractState) -> Array<ContractAddress> {
            let mut out = array![];
            let len = self.quote_list.len();
            let mut i = 0;
            while i < len {
                let quote = self.quote_list.at(i).read();
                if self.quote_configs.read(quote).enabled {
                    out.append(quote);
                }
                i += 1;
            }
            out
        }

        fn get_launch_count(self: @ContractState) -> u64 {
            self.launches.len()
        }

        fn get_launch(self: @ContractState, index: u64) -> ContractAddress {
            self.launches.at(index).read()
        }

        fn get_creator_fees(
            self: @ContractState, creator: ContractAddress, fee_token: ContractAddress,
        ) -> u256 {
            self.creator_fees.read((creator, fee_token))
        }

        fn get_treasury_fees(self: @ContractState, fee_token: ContractAddress) -> u256 {
            self.treasury_fees.read(fee_token)
        }

        fn get_config(self: @ContractState) -> LaunchpadConfig {
            LaunchpadConfig {
                treasury: self.treasury.read(),
                token_class_hash: self.token_class_hash.read(),
                ekubo_core: self.ekubo_core.read(),
                pool_fee: self.pool_fee.read(),
                pool_tick_spacing: self.pool_tick_spacing.read(),
                trade_fee_bps: self.trade_fee_bps.read(),
                creator_share_bps: self.creator_share_bps.read(),
                creation_fee_token: self.creation_fee_token.read(),
                creation_fee_amount: self.creation_fee_amount.read(),
                snipe_window_secs: 0,
                snipe_max_buy_bps: curve::BPS,
                creator_max_initial_buy_bps: self.creator_max_initial_buy_bps.read(),
                launches_paused: self.launches_paused.read(),
                buys_paused: false,
            }
        }

        fn is_transfer_allowed(self: @ContractState, account: ContractAddress) -> bool {
            let _ = account;
            false
        }

        // ---- admin ----

        fn set_quote_config(
            ref self: ContractState,
            quote: ContractAddress,
            enabled: bool,
            virtual_quote_reserve: u256,
        ) {
            self.ownable.assert_only_owner();
            assert(quote.is_non_zero(), Errors::ZERO_ADDRESS);
            if enabled {
                assert(virtual_quote_reserve >= MIN_VIRTUAL_QUOTE, Errors::BAD_PARAM);
                // keeps the price math inside u256
                assert(
                    virtual_quote_reserve < 0x100000000000000000000000000000_u256,
                    Errors::BAD_PARAM,
                );
            }
            if !self.quote_known.read(quote) {
                self.quote_known.write(quote, true);
                self.quote_list.push(quote);
            }
            self.quote_configs.write(quote, QuoteConfig { enabled, virtual_quote_reserve });
            self.emit(QuoteConfigSet { quote, enabled, virtual_quote_reserve });
        }

        fn set_treasury(ref self: ContractState, treasury: ContractAddress) {
            self.ownable.assert_only_owner();
            assert(treasury.is_non_zero(), Errors::ZERO_ADDRESS);
            self.treasury.write(treasury);
        }

        fn set_creation_fee(ref self: ContractState, fee_token: ContractAddress, amount: u256) {
            self.ownable.assert_only_owner();
            self.creation_fee_token.write(fee_token);
            self.creation_fee_amount.write(amount);
        }

        fn set_buyback(ref self: ContractState, enabled: bool) {
            self.ownable.assert_only_owner();
            self.buyback_enabled.write(enabled);
        }

        fn get_buyback(self: @ContractState, token: ContractAddress) -> (bool, u256, u256) {
            (
                self.buyback_enabled.read(),
                self.burned_total.read(token),
                self.buyback_quote_total.read(token),
            )
        }

        fn set_creator_share(ref self: ContractState, creator_share_bps: u256) {
            self.ownable.assert_only_owner();
            assert(creator_share_bps <= curve::BPS, Errors::BAD_PARAM);
            self.creator_share_bps.write(creator_share_bps);
        }

        fn set_creator_max_initial_buy(ref self: ContractState, creator_max_initial_buy_bps: u256) {
            self.ownable.assert_only_owner();
            assert(
                creator_max_initial_buy_bps > 0 && creator_max_initial_buy_bps <= curve::BPS,
                Errors::BAD_PARAM,
            );
            self.creator_max_initial_buy_bps.write(creator_max_initial_buy_bps);
        }

        fn set_pool_params(ref self: ContractState, pool_fee: u128, tick_spacing: u128) {
            self.ownable.assert_only_owner();
            assert(tick_spacing > 0 && tick_spacing <= 354892, Errors::BAD_PARAM);
            self.pool_fee.write(pool_fee);
            self.pool_tick_spacing.write(tick_spacing);
        }

        fn set_token_class_hash(ref self: ContractState, class_hash: ClassHash) {
            self.ownable.assert_only_owner();
            self.token_class_hash.write(class_hash);
        }

        fn set_paused(ref self: ContractState, launches_paused: bool) {
            self.ownable.assert_only_owner();
            self.launches_paused.write(launches_paused);
        }
    }
}
