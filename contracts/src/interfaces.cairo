use ekubo::types::i129::i129;
use ekubo::types::keys::PoolKey;
use starknet::{ClassHash, ContractAddress};

pub const STATE_NONE: u8 = 0;
pub const STATE_TRADING: u8 = 1;
/// All curve tokens are sold; waiting for `graduate`.
pub const STATE_COMPLETE: u8 = 2;
pub const STATE_GRADUATED: u8 = 3;

#[derive(Copy, Drop, Serde, PartialEq, Debug, starknet::Store)]
pub struct QuoteConfig {
    pub enabled: bool,
    /// Sets the starting price of a launch: price = virtual_quote_reserve / 1,073M tokens,
    /// so the starting market cap is about 0.932 * virtual_quote_reserve.
    pub virtual_quote_reserve: u256,
}

#[derive(Copy, Drop, Serde, PartialEq, Debug, starknet::Store)]
pub struct Curve {
    pub quote: ContractAddress,
    pub creator: ContractAddress,
    /// virtual + real quote on the curve
    pub quote_reserve: u256,
    /// virtual token reserve on the curve
    pub token_reserve: u256,
    /// quote actually held for this curve (paid by buyers, net of fees)
    pub real_quote: u256,
    /// curve tokens currently held by buyers
    pub tokens_sold: u256,
    pub launched_at: u64,
    pub state: u8,
    /// Ekubo pool parameters used at graduation (zero before)
    pub pool_fee: u128,
    pub pool_tick_spacing: u128,
    /// True when the launch-window buy cap (anti-snipe) applies to this token. Chosen by the
    /// creator at launch and fixed afterwards.
    pub buy_limit: bool,
    /// Launch tax (anti-snipe): buys in the first `launch_tax_secs` after launch pay
    /// `launch_tax_bps` instead of the normal trade fee. The creator's buy inside the launch
    /// transaction is exempt. Chosen by the creator at launch and fixed afterwards; 0 = none.
    pub launch_tax_bps: u16,
    pub launch_tax_secs: u64,
}

#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct LaunchpadConfig {
    pub treasury: ContractAddress,
    pub token_class_hash: ClassHash,
    pub ekubo_core: ContractAddress,
    pub pool_fee: u128,
    pub pool_tick_spacing: u128,
    pub trade_fee_bps: u256,
    pub creator_share_bps: u256,
    pub creation_fee_token: ContractAddress,
    pub creation_fee_amount: u256,
    pub snipe_window_secs: u64,
    pub snipe_max_buy_bps: u256,
    pub creator_max_initial_buy_bps: u256,
    pub launches_paused: bool,
    pub buys_paused: bool,
}

#[starknet::interface]
pub trait IStorkLaunchpad<TState> {
    // ---- users ----
    /// Deploy a token and put its whole supply into a locked, one-sided Ekubo pool against
    /// `quote`, starting at the configured price. There is no bonding curve: the coin trades on
    /// Ekubo from the launch transaction on. If `initial_buy_quote` > 0 the creator buys first,
    /// inside the same transaction (approve quote + creation fee first).
    fn create_token(
        ref self: TState,
        name: ByteArray,
        symbol: ByteArray,
        metadata_uri: ByteArray,
        quote: ContractAddress,
        initial_buy_quote: u256,
        min_tokens_out: u256,
    ) -> ContractAddress;
    /// Collect trading fees from the locked Ekubo position and split them. Anyone can call.
    fn collect_pool_fees(ref self: TState, token: ContractAddress) -> (u256, u256);
    fn claim_creator_fees(ref self: TState, fee_token: ContractAddress) -> u256;
    fn withdraw_treasury_fees(ref self: TState, fee_token: ContractAddress) -> u256;
    fn transfer_creator(ref self: TState, token: ContractAddress, new_creator: ContractAddress);

    // ---- views ----
    /// Launch record. Kept in the shape of the earlier bonding-curve version so readers keep
    /// working: `state` is STATE_GRADUATED from launch, the reserve fields hold the starting
    /// price (quote_reserve / token_reserve) and the curve-only fields are zero.
    fn get_curve(self: @TState, token: ContractAddress) -> Curve;
    fn get_pool_key(self: @TState, token: ContractAddress) -> PoolKey;
    /// Bounds of the locked position (lower, upper ticks).
    fn get_pool_bounds(self: @TState, token: ContractAddress) -> (i129, i129);
    fn get_quote_config(self: @TState, quote: ContractAddress) -> QuoteConfig;
    fn get_quote_tokens(self: @TState) -> Array<ContractAddress>;
    fn get_launch_count(self: @TState) -> u64;
    fn get_launch(self: @TState, index: u64) -> ContractAddress;
    fn get_creator_fees(
        self: @TState, creator: ContractAddress, fee_token: ContractAddress,
    ) -> u256;
    fn get_treasury_fees(self: @TState, fee_token: ContractAddress) -> u256;
    fn get_config(self: @TState) -> LaunchpadConfig;
    /// Kept for StorkToken, which asks before its (now unused) pre-graduation check. Always false.
    fn is_transfer_allowed(self: @TState, account: ContractAddress) -> bool;

    // ---- admin (owner). The owner can never move user funds or pool liquidity. ----
    fn set_quote_config(
        ref self: TState, quote: ContractAddress, enabled: bool, virtual_quote_reserve: u256,
    );
    fn set_treasury(ref self: TState, treasury: ContractAddress);
    fn set_creation_fee(ref self: TState, fee_token: ContractAddress, amount: u256);
    /// Share of collected pool fees that goes to the coin's creator (the rest: treasury).
    /// Owner: turn buyback and burn of the treasury's fee share on or off.
    fn set_buyback(ref self: TState, enabled: bool);
    /// (buyback on, coins burned so far, quote spent buying back) for a coin.
    fn get_buyback(self: @TState, token: ContractAddress) -> (bool, u256, u256);
    fn set_creator_share(ref self: TState, creator_share_bps: u256);
    /// Largest share of the supply the creator may buy inside the launch transaction.
    fn set_creator_max_initial_buy(ref self: TState, creator_max_initial_buy_bps: u256);
    fn set_pool_params(ref self: TState, pool_fee: u128, tick_spacing: u128);
    fn set_token_class_hash(ref self: TState, class_hash: ClassHash);
    fn set_paused(ref self: TState, launches_paused: bool);
}
