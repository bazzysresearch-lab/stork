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
    /// Virtual quote reserve at launch. Sets the starting price:
    /// start market cap ~= 0.932 * virtual_quote_reserve.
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
    /// Deploy a token and open its bonding curve against `quote`.
    /// If `initial_buy_quote` > 0 the creator buys first (approve quote + creation fee first).
    /// `launch_tax_bps` / `launch_tax_secs` set an optional launch tax (see `Curve`).
    /// `buy_limit` = true caps each buy during the launch window (anti-snipe); false opts out.
    fn create_token(
        ref self: TState,
        name: ByteArray,
        symbol: ByteArray,
        metadata_uri: ByteArray,
        quote: ContractAddress,
        initial_buy_quote: u256,
        min_tokens_out: u256,
        buy_limit: bool,
        launch_tax_bps: u16,
        launch_tax_secs: u64,
    ) -> ContractAddress;
    /// Buy with `quote_in` (gross, fee included). Any unneeded quote is not taken.
    fn buy(ref self: TState, token: ContractAddress, quote_in: u256, min_tokens_out: u256) -> u256;
    /// Sell `tokens_in` back to the curve.
    fn sell(ref self: TState, token: ContractAddress, tokens_in: u256, min_quote_out: u256) -> u256;
    /// Move a completed curve to a locked full-range Ekubo position. Anyone can call.
    fn graduate(ref self: TState, token: ContractAddress);
    /// Collect trading fees from the locked Ekubo position and split them. Anyone can call.
    fn collect_pool_fees(ref self: TState, token: ContractAddress) -> (u256, u256);
    fn claim_creator_fees(ref self: TState, fee_token: ContractAddress) -> u256;
    fn withdraw_treasury_fees(ref self: TState, fee_token: ContractAddress) -> u256;
    fn transfer_creator(ref self: TState, token: ContractAddress, new_creator: ContractAddress);

    // ---- views ----
    fn get_curve(self: @TState, token: ContractAddress) -> Curve;
    fn get_pool_key(self: @TState, token: ContractAddress) -> PoolKey;
    fn quote_buy(self: @TState, token: ContractAddress, quote_in: u256) -> (u256, u256, u256);
    fn quote_sell(self: @TState, token: ContractAddress, tokens_in: u256) -> (u256, u256);
    fn get_quote_config(self: @TState, quote: ContractAddress) -> QuoteConfig;
    fn get_quote_tokens(self: @TState) -> Array<ContractAddress>;
    fn get_launch_count(self: @TState) -> u64;
    fn get_launch(self: @TState, index: u64) -> ContractAddress;
    fn get_creator_fees(
        self: @TState, creator: ContractAddress, fee_token: ContractAddress,
    ) -> u256;
    fn get_treasury_fees(self: @TState, fee_token: ContractAddress) -> u256;
    fn get_config(self: @TState) -> LaunchpadConfig;
    /// True for contracts (e.g. the STRK20 privacy pool) that may hold and move a token before
    /// it graduates. Read by every StorkToken transfer before graduation.
    fn is_transfer_allowed(self: @TState, account: ContractAddress) -> bool;

    // ---- admin (owner = multisig). The owner can never move user or curve funds. ----
    fn set_quote_config(
        ref self: TState, quote: ContractAddress, enabled: bool, virtual_quote_reserve: u256,
    );
    fn set_treasury(ref self: TState, treasury: ContractAddress);
    fn set_creation_fee(ref self: TState, fee_token: ContractAddress, amount: u256);
    fn set_trade_fee(ref self: TState, trade_fee_bps: u256, creator_share_bps: u256);
    fn set_anti_snipe(
        ref self: TState, window_secs: u64, max_buy_bps: u256, creator_max_initial_buy_bps: u256,
    );
    fn set_pool_params(ref self: TState, pool_fee: u128, tick_spacing: u128);
    fn set_token_class_hash(ref self: TState, class_hash: ClassHash);
    fn set_paused(ref self: TState, launches_paused: bool, buys_paused: bool);
    /// Lets a contract hold pre-graduation tokens. Meant for the STRK20 privacy pool only.
    /// Never allow an AMM here: that would let pools exist before graduation.
    fn set_transfer_allowed(ref self: TState, account: ContractAddress, allowed: bool);
}
