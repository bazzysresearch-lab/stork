//! StorkLaunchpad: token factory, bonding curves, graduation to Ekubo and fee accounting.
//!
//! Flow
//! 1. `create_token` deploys a StorkToken (whole supply held here) and opens a curve against an
//!    allowlisted quote token.
//! 2. `buy` / `sell` trade on the curve. 1% fee (configurable), split creator / treasury.
//! 3. When all CURVE_SUPPLY tokens are sold the curve is COMPLETE. `graduate` (anyone) seeds a
//!    full-range Ekubo position at the final curve price with the raised quote and the reserved
//!    tokens, and burns reserved tokens that are not needed.
//! 4. The Ekubo position is owned by this contract and there is no code path that removes its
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
        Curve, IStorkLaunchpad, LaunchpadConfig, QuoteConfig, STATE_COMPLETE, STATE_GRADUATED,
        STATE_NONE, STATE_TRADING,
    };
    use crate::token::{IStorkTokenDispatcher, IStorkTokenDispatcherTrait};

    component!(path: OwnableComponent, storage: ownable, event: OwnableEvent);

    #[abi(embed_v0)]
    impl OwnableMixinImpl = OwnableComponent::OwnableMixinImpl<ContractState>;
    impl OwnableInternalImpl = OwnableComponent::InternalImpl<ContractState>;

    /// Hard caps the owner can never exceed.
    const MAX_TRADE_FEE_BPS: u256 = 300; // 3%
    /// Launch tax limits: at most 99% and at most 10 minutes.
    const MAX_LAUNCH_TAX_BPS: u16 = 9900;
    const MAX_LAUNCH_TAX_SECS: u64 = 600;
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
        snipe_window_secs: u64,
        snipe_max_buy_bps: u256,
        creator_max_initial_buy_bps: u256,
        launches_paused: bool,
        buys_paused: bool,
        quote_configs: Map<ContractAddress, QuoteConfig>,
        quote_known: Map<ContractAddress, bool>,
        quote_list: Vec<ContractAddress>,
        curves: Map<ContractAddress, Curve>,
        launches: Vec<ContractAddress>,
        creator_fees: Map<(ContractAddress, ContractAddress), u256>,
        treasury_fees: Map<ContractAddress, u256>,
        transfer_allowed: Map<ContractAddress, bool>,
        nonce: felt252,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        #[flat]
        OwnableEvent: OwnableComponent::Event,
        TokenLaunched: TokenLaunched,
        Trade: Trade,
        CurveCompleted: CurveCompleted,
        Graduated: Graduated,
        PoolFeesCollected: PoolFeesCollected,
        CreatorFeesClaimed: CreatorFeesClaimed,
        TreasuryFeesWithdrawn: TreasuryFeesWithdrawn,
        CreatorTransferred: CreatorTransferred,
        QuoteConfigSet: QuoteConfigSet,
        TransferAllowedSet: TransferAllowedSet,
    }

    #[derive(Drop, starknet::Event)]
    pub struct TransferAllowedSet {
        #[key]
        pub account: ContractAddress,
        pub allowed: bool,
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
    pub struct Trade {
        #[key]
        pub token: ContractAddress,
        #[key]
        pub trader: ContractAddress,
        pub is_buy: bool,
        /// gross quote paid (buy) or net quote received (sell)
        pub quote_amount: u256,
        pub token_amount: u256,
        pub fee: u256,
        pub quote_reserve: u256,
        pub token_reserve: u256,
        pub tokens_sold: u256,
        pub timestamp: u64,
    }

    #[derive(Drop, starknet::Event)]
    pub struct CurveCompleted {
        #[key]
        pub token: ContractAddress,
        pub real_quote: u256,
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
        pub const LAUNCHES_PAUSED: felt252 = 'STORK: launches paused';
        pub const BUYS_PAUSED: felt252 = 'STORK: buys paused';
        pub const QUOTE_NOT_ALLOWED: felt252 = 'STORK: quote not allowed';
        pub const NOT_TRADING: felt252 = 'STORK: curve not trading';
        pub const NOT_COMPLETE: felt252 = 'STORK: curve not complete';
        pub const NOT_GRADUATED: felt252 = 'STORK: not graduated';
        pub const UNKNOWN_TOKEN: felt252 = 'STORK: unknown token';
        pub const ZERO_AMOUNT: felt252 = 'STORK: zero amount';
        pub const SLIPPAGE: felt252 = 'STORK: slippage';
        pub const SNIPE_CAP: felt252 = 'STORK: buy too large (launch)';
        pub const CREATOR_CAP: felt252 = 'STORK: creator buy too large';
        pub const TRANSFER_FAILED: felt252 = 'STORK: transfer failed';
        pub const NOT_CREATOR: felt252 = 'STORK: not creator';
        pub const BAD_PARAM: felt252 = 'STORK: bad parameter';
        pub const OVERSOLD: felt252 = 'STORK: sell exceeds sold';
        pub const INSOLVENT: felt252 = 'STORK: curve insolvent';
        pub const PRICE_NOT_REACHED: felt252 = 'STORK: pool price not reached';
        pub const ZERO_ADDRESS: felt252 = 'STORK: zero address';
    }

    #[derive(Copy, Drop, Serde)]
    struct GraduateData {
        pool_key: PoolKey,
        target_sqrt_ratio: u256,
        amount0: u128,
        amount1: u128,
    }

    #[derive(Copy, Drop, Serde)]
    enum CallbackData {
        Graduate: GraduateData,
        CollectFees: PoolKey,
    }

    #[derive(Drop, Serde)]
    struct GraduateResult {
        liquidity: u128,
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
        self.snipe_window_secs.write(900);
        self.snipe_max_buy_bps.write(200);
        self.creator_max_initial_buy_bps.write(500);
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
        x.try_into().expect('STORK: amount too large')
    }

    /// Applies a core delta (positive = owed to core) to an available amount.
    fn apply_delta(available: u128, delta: i129) -> u128 {
        if delta.sign {
            available + delta.mag
        } else {
            assert(available >= delta.mag, 'STORK: delta exceeds balance');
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

        /// Computes a buy. Returns (tokens_out, fee, gross_quote_used, completes_curve).
        /// Fee rate for a buy right now: the coin's launch tax while its window is open (never
        /// for the creator's buy inside the launch transaction), otherwise the trade fee.
        fn buy_fee_bps(self: @ContractState, c: @Curve, is_creator_initial_buy: bool) -> u256 {
            let base = self.trade_fee_bps.read();
            if is_creator_initial_buy {
                return base;
            }
            let tax: u256 = (*c.launch_tax_bps).into();
            if tax > base && get_block_timestamp() < *c.launched_at + *c.launch_tax_secs {
                tax
            } else {
                base
            }
        }

        fn compute_buy(
            self: @ContractState, c: @Curve, quote_in: u256, fee_bps: u256,
        ) -> (u256, u256, u256, bool) {
            let fee = curve::fee_of(quote_in, fee_bps);
            let net = quote_in - fee;
            let remaining = curve::CURVE_SUPPLY - *c.tokens_sold;
            let tokens_out = curve::tokens_out_for_quote_in(
                *c.quote_reserve, *c.token_reserve, net,
            );
            if tokens_out < remaining {
                return (tokens_out, fee, quote_in, false);
            }
            // cap the buy at the tokens left and only charge what that costs
            let needed_net = curve::quote_in_for_tokens_out(
                *c.quote_reserve, *c.token_reserve, remaining,
            );
            let gross = curve::gross_for_net(needed_net, fee_bps);
            let gross = if gross > quote_in {
                quote_in
            } else {
                gross
            };
            (remaining, gross - needed_net, gross, true)
        }

        fn do_buy(
            ref self: ContractState,
            token: ContractAddress,
            buyer: ContractAddress,
            quote_in: u256,
            min_tokens_out: u256,
            is_creator_initial_buy: bool,
        ) -> u256 {
            assert(!self.buys_paused.read(), Errors::BUYS_PAUSED);
            assert(quote_in.is_non_zero(), Errors::ZERO_AMOUNT);
            let mut c = self.read_curve(token);
            assert(c.state == STATE_TRADING, Errors::NOT_TRADING);

            let fee_bps = self.buy_fee_bps(@c, is_creator_initial_buy);
            let (tokens_out, fee, gross, completes) = self.compute_buy(@c, quote_in, fee_bps);
            assert(tokens_out.is_non_zero(), Errors::ZERO_AMOUNT);
            assert(tokens_out >= min_tokens_out, Errors::SLIPPAGE);

            if is_creator_initial_buy {
                let cap = curve::TOTAL_SUPPLY
                    * self.creator_max_initial_buy_bps.read()
                    / curve::BPS;
                assert(tokens_out <= cap, Errors::CREATOR_CAP);
            } else if c.buy_limit && get_block_timestamp() < c.launched_at
                + self.snipe_window_secs.read() {
                let cap = curve::TOTAL_SUPPLY * self.snipe_max_buy_bps.read() / curve::BPS;
                assert(tokens_out <= cap, Errors::SNIPE_CAP);
            }

            let net = gross - fee;
            c.quote_reserve += net;
            c.token_reserve -= tokens_out;
            c.real_quote += net;
            c.tokens_sold += tokens_out;
            if completes {
                c.state = STATE_COMPLETE;
            }
            self.curves.write(token, c);
            self.split_fee(c.creator, c.quote, fee);

            pull_in(c.quote, buyer, gross);
            pay_out(token, buyer, tokens_out);

            self
                .emit(
                    Trade {
                        token,
                        trader: buyer,
                        is_buy: true,
                        quote_amount: gross,
                        token_amount: tokens_out,
                        fee,
                        quote_reserve: c.quote_reserve,
                        token_reserve: c.token_reserve,
                        tokens_sold: c.tokens_sold,
                        timestamp: get_block_timestamp(),
                    },
                );
            if completes {
                self.emit(CurveCompleted { token, real_quote: c.real_quote });
            }
            tokens_out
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
                CallbackData::Graduate(g) => {
                    let pool_key = g.pool_key;
                    let mut d0: i129 = Zero::zero();
                    let mut d1: i129 = Zero::zero();

                    // If someone initialized the pool at another price, move it to ours. The pool
                    // holds no liquidity of ours yet; any liquidity others added is traded against.
                    let price = core.get_pool_price(pool_key);
                    if price.sqrt_ratio != g.target_sqrt_ratio {
                        let is_token1 = g.target_sqrt_ratio > price.sqrt_ratio;
                        let max_in = if is_token1 {
                            g.amount1
                        } else {
                            g.amount0
                        };
                        let delta = core
                            .swap(
                                pool_key,
                                SwapParameters {
                                    amount: i129 { mag: max_in, sign: false },
                                    is_token1,
                                    sqrt_ratio_limit: g.target_sqrt_ratio,
                                    skip_ahead: 0,
                                },
                            );
                        d0 = d0 + delta.amount0;
                        d1 = d1 + delta.amount1;
                        assert(
                            core.get_pool_price(pool_key).sqrt_ratio == g.target_sqrt_ratio,
                            Errors::PRICE_NOT_REACHED,
                        );
                    }

                    let available0 = apply_delta(g.amount0, d0);
                    let available1 = apply_delta(g.amount1, d1);
                    let bounds = max_bounds(pool_key.tick_spacing);
                    let liquidity = max_liquidity(
                        g.target_sqrt_ratio,
                        tick_to_sqrt_ratio(bounds.lower),
                        tick_to_sqrt_ratio(bounds.upper),
                        available0,
                        available1,
                    );
                    let delta = core
                        .update_position(
                            pool_key,
                            UpdatePositionParameters {
                                salt: 0,
                                bounds,
                                liquidity_delta: i129 { mag: liquidity, sign: false },
                            },
                        );
                    d0 = d0 + delta.amount0;
                    d1 = d1 + delta.amount1;
                    handle_delta(core, pool_key.token0, d0, this);
                    handle_delta(core, pool_key.token1, d1, this);
                    Serde::serialize(@GraduateResult { liquidity }, ref output);
                },
                CallbackData::CollectFees(pool_key) => {
                    let bounds: Bounds = max_bounds(pool_key.tick_spacing);
                    let delta = core.collect_fees(pool_key, 0, bounds);
                    handle_delta(core, pool_key.token0, delta.amount0, this);
                    handle_delta(core, pool_key.token1, delta.amount1, this);
                    Serde::serialize(@(delta.amount0.mag, delta.amount1.mag), ref output);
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
            buy_limit: bool,
            launch_tax_bps: u16,
            launch_tax_secs: u64,
        ) -> ContractAddress {
            assert(!self.launches_paused.read(), Errors::LAUNCHES_PAUSED);
            assert(launch_tax_bps <= MAX_LAUNCH_TAX_BPS, Errors::BAD_PARAM);
            assert(launch_tax_secs <= MAX_LAUNCH_TAX_SECS, Errors::BAD_PARAM);
            let config = self.quote_configs.read(quote);
            assert(config.enabled, Errors::QUOTE_NOT_ALLOWED);
            let creator = get_caller_address();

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
            Serde::serialize(@get_contract_address(), ref calldata);
            let (token, _) = deploy_syscall(
                self.token_class_hash.read(), salt, calldata.span(), false,
            )
                .unwrap_syscall();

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
                        state: STATE_TRADING,
                        pool_fee: 0,
                        pool_tick_spacing: 0,
                        buy_limit,
                        launch_tax_bps,
                        launch_tax_secs,
                    },
                );
            self.launches.push(token);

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
                        buy_limit,
                        launch_tax_bps,
                        launch_tax_secs,
                    },
                );

            if initial_buy_quote.is_non_zero() {
                self.do_buy(token, creator, initial_buy_quote, min_tokens_out, true);
            }
            token
        }

        fn buy(
            ref self: ContractState, token: ContractAddress, quote_in: u256, min_tokens_out: u256,
        ) -> u256 {
            self.do_buy(token, get_caller_address(), quote_in, min_tokens_out, false)
        }

        fn sell(
            ref self: ContractState, token: ContractAddress, tokens_in: u256, min_quote_out: u256,
        ) -> u256 {
            assert(tokens_in.is_non_zero(), Errors::ZERO_AMOUNT);
            let mut c = self.read_curve(token);
            assert(c.state == STATE_TRADING, Errors::NOT_TRADING);
            assert(tokens_in <= c.tokens_sold, Errors::OVERSOLD);
            let seller = get_caller_address();

            let gross = curve::quote_out_for_tokens_in(c.quote_reserve, c.token_reserve, tokens_in);
            assert(gross <= c.real_quote, Errors::INSOLVENT);
            let fee = curve::fee_of(gross, self.trade_fee_bps.read());
            let net = gross - fee;
            assert(net.is_non_zero(), Errors::ZERO_AMOUNT);
            assert(net >= min_quote_out, Errors::SLIPPAGE);

            c.quote_reserve -= gross;
            c.token_reserve += tokens_in;
            c.real_quote -= gross;
            c.tokens_sold -= tokens_in;
            self.curves.write(token, c);
            self.split_fee(c.creator, c.quote, fee);

            pull_in(token, seller, tokens_in);
            pay_out(c.quote, seller, net);

            self
                .emit(
                    Trade {
                        token,
                        trader: seller,
                        is_buy: false,
                        quote_amount: net,
                        token_amount: tokens_in,
                        fee,
                        quote_reserve: c.quote_reserve,
                        token_reserve: c.token_reserve,
                        tokens_sold: c.tokens_sold,
                        timestamp: get_block_timestamp(),
                    },
                );
            net
        }

        fn graduate(ref self: ContractState, token: ContractAddress) {
            let mut c = self.read_curve(token);
            assert(c.state == STATE_COMPLETE, Errors::NOT_COMPLETE);
            let fee = self.pool_fee.read();
            let tick_spacing = self.pool_tick_spacing.read();

            // effects first: the curve can no longer trade, the token becomes freely transferable
            c.state = STATE_GRADUATED;
            c.pool_fee = fee;
            c.pool_tick_spacing = tick_spacing;
            self.curves.write(token, c);
            IStorkTokenDispatcher { contract_address: token }.mark_graduated();

            let reserved = curve::TOTAL_SUPPLY - curve::CURVE_SUPPLY;
            let raised = c.real_quote;
            let mut lp_tokens = curve::lp_tokens_for_price(
                raised, c.quote_reserve, c.token_reserve,
            );
            if lp_tokens > reserved {
                lp_tokens = reserved;
            }

            let pool_key = self.pool_key_for(token, c.quote, fee, tick_spacing);
            let token_is_0 = pool_key.token0 == token;
            let (amount0, amount1) = if token_is_0 {
                (lp_tokens, raised)
            } else {
                (raised, lp_tokens)
            };
            let target_sqrt_ratio = sqrt_ratio_from_amounts(amount0, amount1);
            let tick = sqrt_ratio_to_tick(target_sqrt_ratio);
            let target_sqrt_ratio = tick_to_sqrt_ratio(tick);

            let core = ICoreDispatcher { contract_address: self.ekubo_core.read() };
            let _ = core.maybe_initialize_pool(pool_key, tick);

            let token_dispatcher = erc20(token);
            let quote_dispatcher = erc20(c.quote);
            let this = get_contract_address();
            let token_before = token_dispatcher.balance_of(this);
            let quote_before = quote_dispatcher.balance_of(this);

            let result: GraduateResult = call_core_with_callback(
                core,
                @CallbackData::Graduate(
                    GraduateData {
                        pool_key,
                        target_sqrt_ratio,
                        amount0: to_u128(amount0),
                        amount1: to_u128(amount1),
                    },
                ),
            );

            let token_after = token_dispatcher.balance_of(this);
            let quote_after = quote_dispatcher.balance_of(this);
            let tokens_in_pool = token_before - token_after;
            let quote_in_pool = if quote_before >= quote_after {
                quote_before - quote_after
            } else {
                0
            };

            // reserved tokens left over are burned; quote dust goes to the treasury
            let leftover_tokens = reserved - tokens_in_pool;
            if leftover_tokens.is_non_zero() {
                IStorkTokenDispatcher { contract_address: token }.burn(leftover_tokens);
            }
            if raised > quote_in_pool {
                let dust = raised - quote_in_pool;
                self.treasury_fees.write(c.quote, self.treasury_fees.read(c.quote) + dust);
            }

            self
                .emit(
                    Graduated {
                        token,
                        quote: c.quote,
                        pool_fee: fee,
                        pool_tick_spacing: tick_spacing,
                        liquidity: result.liquidity,
                        quote_in_pool,
                        tokens_in_pool,
                        tokens_burned: leftover_tokens,
                    },
                );
        }

        fn collect_pool_fees(ref self: ContractState, token: ContractAddress) -> (u256, u256) {
            let c = self.read_curve(token);
            assert(c.state == STATE_GRADUATED, Errors::NOT_GRADUATED);
            let pool_key = self.pool_key_for(token, c.quote, c.pool_fee, c.pool_tick_spacing);
            let core = ICoreDispatcher { contract_address: self.ekubo_core.read() };
            let (fees0, fees1): (u128, u128) = call_core_with_callback(
                core, @CallbackData::CollectFees(pool_key),
            );
            let (token_fees, quote_fees): (u256, u256) = if pool_key.token0 == token {
                (fees0.into(), fees1.into())
            } else {
                (fees1.into(), fees0.into())
            };
            self.split_fee(c.creator, token, token_fees);
            self.split_fee(c.creator, c.quote, quote_fees);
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
            let (fee, spacing) = if c.state == STATE_GRADUATED {
                (c.pool_fee, c.pool_tick_spacing)
            } else {
                (self.pool_fee.read(), self.pool_tick_spacing.read())
            };
            self.pool_key_for(token, c.quote, fee, spacing)
        }

        fn quote_buy(
            self: @ContractState, token: ContractAddress, quote_in: u256,
        ) -> (u256, u256, u256) {
            let c = self.read_curve(token);
            if c.state != STATE_TRADING || quote_in.is_zero() {
                return (0, 0, 0);
            }
            let fee_bps = self.buy_fee_bps(@c, false);
            let (tokens_out, fee, gross, _) = self.compute_buy(@c, quote_in, fee_bps);
            (tokens_out, fee, gross)
        }

        fn quote_sell(
            self: @ContractState, token: ContractAddress, tokens_in: u256,
        ) -> (u256, u256) {
            let c = self.read_curve(token);
            if c.state != STATE_TRADING || tokens_in.is_zero() || tokens_in > c.tokens_sold {
                return (0, 0);
            }
            let gross = curve::quote_out_for_tokens_in(c.quote_reserve, c.token_reserve, tokens_in);
            let fee = curve::fee_of(gross, self.trade_fee_bps.read());
            (gross - fee, fee)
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
                snipe_window_secs: self.snipe_window_secs.read(),
                snipe_max_buy_bps: self.snipe_max_buy_bps.read(),
                creator_max_initial_buy_bps: self.creator_max_initial_buy_bps.read(),
                launches_paused: self.launches_paused.read(),
                buys_paused: self.buys_paused.read(),
            }
        }

        fn is_transfer_allowed(self: @ContractState, account: ContractAddress) -> bool {
            self.transfer_allowed.read(account)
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
                // keeps every curve/graduation product inside u256 and pool amounts inside u128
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

        fn set_trade_fee(ref self: ContractState, trade_fee_bps: u256, creator_share_bps: u256) {
            self.ownable.assert_only_owner();
            assert(trade_fee_bps <= MAX_TRADE_FEE_BPS, Errors::BAD_PARAM);
            assert(creator_share_bps <= curve::BPS, Errors::BAD_PARAM);
            self.trade_fee_bps.write(trade_fee_bps);
            self.creator_share_bps.write(creator_share_bps);
        }

        fn set_anti_snipe(
            ref self: ContractState,
            window_secs: u64,
            max_buy_bps: u256,
            creator_max_initial_buy_bps: u256,
        ) {
            self.ownable.assert_only_owner();
            assert(window_secs <= 3600, Errors::BAD_PARAM);
            assert(max_buy_bps > 0 && max_buy_bps <= curve::BPS, Errors::BAD_PARAM);
            assert(
                creator_max_initial_buy_bps > 0 && creator_max_initial_buy_bps <= curve::BPS,
                Errors::BAD_PARAM,
            );
            self.snipe_window_secs.write(window_secs);
            self.snipe_max_buy_bps.write(max_buy_bps);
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

        fn set_paused(ref self: ContractState, launches_paused: bool, buys_paused: bool) {
            self.ownable.assert_only_owner();
            self.launches_paused.write(launches_paused);
            self.buys_paused.write(buys_paused);
        }

        fn set_transfer_allowed(ref self: ContractState, account: ContractAddress, allowed: bool) {
            self.ownable.assert_only_owner();
            assert(account.is_non_zero(), Errors::ZERO_ADDRESS);
            // the Ekubo core must never be able to receive tokens before graduation
            assert(account != self.ekubo_core.read(), Errors::BAD_PARAM);
            self.transfer_allowed.write(account, allowed);
            self.emit(TransferAllowedSet { account, allowed });
        }
    }
}
