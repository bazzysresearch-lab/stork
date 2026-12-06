use core::num::traits::{Sqrt, Zero};
use ekubo::interfaces::core::{ICoreDispatcher, ICoreDispatcherTrait};
use ekubo::math::ticks::{max_sqrt_ratio, min_sqrt_ratio};
use ekubo::types::keys::PoolKey;
use openzeppelin_interfaces::erc20::{IERC20Dispatcher, IERC20DispatcherTrait};
use snforge_std::{
    CheatSpan, ContractClassTrait, DeclareResultTrait, cheat_caller_address, declare,
    start_cheat_block_timestamp_global, start_cheat_caller_address, stop_cheat_caller_address,
};
use starknet::{ClassHash, ContractAddress};
use stork::curve;
use stork::interfaces::{
    IStorkLaunchpadDispatcher, IStorkLaunchpadDispatcherTrait, STATE_GRADUATED,
};
use stork::mocks::{
    IMockERC20Dispatcher, IMockERC20DispatcherTrait, ITestSwapperDispatcher,
    ITestSwapperDispatcherTrait,
};
use stork::token::{IStorkTokenDispatcher, IStorkTokenDispatcherTrait};

const E18: u256 = 1_000_000_000_000_000_000;
// 90,000 quote tokens of virtual reserve (e.g. STRK at ~$0.058 -> ~$5.2K start market cap)
const VIRTUAL_QUOTE: u256 = 90_000 * E18;
const CREATION_FEE: u256 = 25 * E18;

fn addr(v: felt252) -> ContractAddress {
    v.try_into().unwrap()
}
fn OWNER() -> ContractAddress {
    addr('owner')
}
fn TREASURY() -> ContractAddress {
    addr('treasury')
}
fn CREATOR() -> ContractAddress {
    addr('creator')
}
fn ALICE() -> ContractAddress {
    addr('alice')
}
fn BOB() -> ContractAddress {
    addr('bob')
}

#[derive(Drop, Copy)]
struct Setup {
    launchpad: IStorkLaunchpadDispatcher,
    core: ICoreDispatcher,
    quote: ContractAddress,
    fee_token: ContractAddress,
    token_class: ClassHash,
}

fn deploy_mock(name: ByteArray, symbol: ByteArray) -> ContractAddress {
    let class = declare("MockERC20").unwrap().contract_class();
    let mut calldata = array![];
    Serde::serialize(@name, ref calldata);
    Serde::serialize(@symbol, ref calldata);
    let (address, _) = class.deploy(@calldata).unwrap();
    address
}

fn mint(token: ContractAddress, to: ContractAddress, amount: u256) {
    IMockERC20Dispatcher { contract_address: token }.mint(to, amount);
}

fn approve(token: ContractAddress, owner: ContractAddress, spender: ContractAddress, amount: u256) {
    start_cheat_caller_address(token, owner);
    IERC20Dispatcher { contract_address: token }.approve(spender, amount);
    stop_cheat_caller_address(token);
}

fn balance(token: ContractAddress, who: ContractAddress) -> u256 {
    IERC20Dispatcher { contract_address: token }.balance_of(who)
}

fn setup() -> Setup {
    let core_class = declare("Core").unwrap().contract_class();
    let (core_address, _) = core_class.deploy(@array![OWNER().into()]).unwrap();
    let token_class = *declare("StorkToken").unwrap().contract_class();
    let quote = deploy_mock("Quote", "QTE");
    let fee_token = deploy_mock("Starknet Token", "STRK");

    let launchpad_class = declare("StorkLaunchpad").unwrap().contract_class();
    let mut calldata = array![];
    Serde::serialize(@OWNER(), ref calldata);
    Serde::serialize(@TREASURY(), ref calldata);
    Serde::serialize(@token_class.class_hash, ref calldata);
    Serde::serialize(@core_address, ref calldata);
    Serde::serialize(@fee_token, ref calldata);
    Serde::serialize(@CREATION_FEE, ref calldata);
    let (launchpad_address, _) = launchpad_class.deploy(@calldata).unwrap();
    let launchpad = IStorkLaunchpadDispatcher { contract_address: launchpad_address };

    start_cheat_caller_address(launchpad_address, OWNER());
    launchpad.set_quote_config(quote, true, VIRTUAL_QUOTE);
    stop_cheat_caller_address(launchpad_address);

    let big = 1_000_000_000 * E18;
    for who in array![CREATOR(), ALICE(), BOB()] {
        mint(quote, who, big);
        mint(fee_token, who, big);
        approve(quote, who, launchpad_address, big);
        approve(fee_token, who, launchpad_address, big);
    }
    start_cheat_block_timestamp_global(1_000_000);
    Setup {
        launchpad,
        core: ICoreDispatcher { contract_address: core_address },
        quote,
        fee_token,
        token_class: token_class.class_hash,
    }
}

fn launch_with(s: Setup, quote: ContractAddress, initial_buy: u256, min_out: u256) -> ContractAddress {
    // only the outer call comes from the creator; Ekubo's callback must keep its caller
    cheat_caller_address(s.launchpad.contract_address, CREATOR(), CheatSpan::TargetCalls(1));
    s.launchpad.create_token("Stork Test", "STT", "ipfs://meta", quote, initial_buy, min_out)
}

fn launch(s: Setup, initial_buy: u256) -> ContractAddress {
    launch_with(s, s.quote, initial_buy, 0)
}

fn swapper(s: Setup) -> ITestSwapperDispatcher {
    let class = declare("TestSwapper").unwrap().contract_class();
    let (address, _) = class.deploy(@array![s.core.contract_address.into()]).unwrap();
    ITestSwapperDispatcher { contract_address: address }
}

/// Swap `amount` of `token_in` on the coin's pool as `who`, with no price limit.
fn swap_as(
    sw: ITestSwapperDispatcher,
    who: ContractAddress,
    pool_key: PoolKey,
    token_in: ContractAddress,
    amount: u128,
) {
    let is_token1 = pool_key.token1 == token_in;
    approve(token_in, who, sw.contract_address, amount.into());
    let limit = if is_token1 {
        max_sqrt_ratio() - 1
    } else {
        min_sqrt_ratio()
    };
    // only the outer call comes from `who`; Ekubo's callback into the swapper must keep its caller
    cheat_caller_address(sw.contract_address, who, CheatSpan::TargetCalls(1));
    sw.swap(pool_key, amount, is_token1, limit);
}

fn supply(token: ContractAddress) -> u256 {
    IERC20Dispatcher { contract_address: token }.total_supply()
}

// ------------------------------------------------------------------------------------------
// launch
// ------------------------------------------------------------------------------------------

#[test]
fn test_create_token_goes_straight_to_ekubo() {
    let s = setup();
    let treasury_before = balance(s.fee_token, TREASURY());
    let token = launch(s, 0);
    let c = s.launchpad.get_curve(token);
    assert(c.state == STATE_GRADUATED, 'live on ekubo');
    assert(c.creator == CREATOR(), 'creator');
    assert(c.quote == s.quote, 'quote');
    assert(!c.buy_limit && c.launch_tax_bps == 0 && c.launch_tax_secs == 0, 'no curve extras');
    assert(balance(s.fee_token, TREASURY()) - treasury_before == CREATION_FEE, 'creation fee');
    assert(IStorkTokenDispatcher { contract_address: token }.is_graduated(), 'transferable');

    let pool_key = s.launchpad.get_pool_key(token);
    // nothing stays with the launchpad or the creator; all but rounding dust is in the pool
    assert(balance(token, s.launchpad.contract_address) == 0, 'launchpad holds none');
    assert(balance(token, CREATOR()) == 0, 'creator holds none');
    let in_pool = balance(token, s.core.contract_address);
    assert(in_pool == supply(token), 'whole supply in pool');
    assert(curve::TOTAL_SUPPLY - in_pool < E18, 'dust only');
    assert(balance(s.quote, s.core.contract_address) == 0, 'no quote in pool');
    assert(s.launchpad.get_launch_count() == 1, 'count');
    assert(s.launchpad.get_launch(0) == token, 'listed');

    // the position starts exactly at the pool price
    let (lower, upper) = s.launchpad.get_pool_bounds(token);
    let price = s.core.get_pool_price(pool_key);
    if pool_key.token0 == token {
        assert(price.tick == lower, 'starts at lower bound');
    } else {
        assert(price.tick == upper, 'starts at upper bound');
    }
}

#[test]
fn test_start_price_matches_config() {
    let s = setup();
    let token = launch(s, 0);
    let pool_key = s.launchpad.get_pool_key(token);
    let sr = s.core.get_pool_price(pool_key).sqrt_ratio;
    let two128: u256 = 0x100000000000000000000000000000000;
    let expected = if pool_key.token0 == token {
        VIRTUAL_QUOTE * two128 / curve::VIRTUAL_TOKEN_RESERVE
    } else {
        curve::VIRTUAL_TOKEN_RESERVE * two128 / VIRTUAL_QUOTE
    };
    let expected_sr: u256 = expected.sqrt().into() * 0x10000000000000000;
    let diff = if sr > expected_sr {
        sr - expected_sr
    } else {
        expected_sr - sr
    };
    // the price is snapped to a ~2% tick: sqrt price within 1.1%
    assert(diff * 1000 <= expected_sr * 11, 'start price off');
}

#[test]
#[should_panic(expected: 'SOLARK: quote not allowed')]
fn test_create_rejects_unlisted_quote() {
    let s = setup();
    let other = deploy_mock("Other", "OTH");
    launch_with(s, other, 0, 0);
}

#[test]
#[should_panic(expected: 'SOLARK: launches paused')]
fn test_create_when_paused() {
    let s = setup();
    start_cheat_caller_address(s.launchpad.contract_address, OWNER());
    s.launchpad.set_paused(true);
    stop_cheat_caller_address(s.launchpad.contract_address);
    launch(s, 0);
}

#[test]
fn test_creator_initial_buy() {
    let s = setup();
    let quote_before = balance(s.quote, CREATOR());
    let token = launch(s, 1_000 * E18);
    let got = balance(token, CREATOR());
    assert(got > 0, 'creator bought');
    assert(quote_before - balance(s.quote, CREATOR()) == 1_000 * E18, 'paid exactly');
    assert(balance(s.quote, s.launchpad.contract_address) == 0, 'launchpad keeps no quote');
    assert(balance(token, s.launchpad.contract_address) == 0, 'launchpad keeps no token');
    // ~1.1% of the start market cap (83.9K) buys ~1.1% of supply, minus the 1% pool fee
    assert(got > 11_000_000 * E18 && got < 12_500_000 * E18, 'buy size');
    assert(supply(token) == balance(token, s.core.contract_address) + got, 'supply accounted');
}

#[test]
#[should_panic(expected: 'SOLARK: creator buy too large')]
fn test_creator_initial_buy_cap() {
    let s = setup();
    // far more than 5% of supply
    launch(s, 20_000 * E18);
}

#[test]
#[should_panic(expected: 'SOLARK: slippage')]
fn test_creator_initial_buy_slippage() {
    let s = setup();
    launch_with(s, s.quote, 1_000 * E18, 900_000_000 * E18);
}

#[test]
fn test_many_launches_both_token_orders() {
    let s = setup();
    let mut seen0 = false;
    let mut seen1 = false;
    let mut i: u32 = 0;
    while i < 8 {
        let token = launch(s, 500 * E18);
        let pool_key = s.launchpad.get_pool_key(token);
        if pool_key.token0 == token {
            seen0 = true;
        } else {
            seen1 = true;
        }
        assert(s.core.get_pool_liquidity(pool_key) > 0, 'liquidity');
        assert(balance(token, CREATOR()) > 5_000_000 * E18, 'creator bought');
        assert(balance(token, s.launchpad.contract_address) == 0, 'no leftovers');
        i += 1;
    }
    assert(balance(s.quote, s.launchpad.contract_address) == 0, 'no quote kept');
    assert(seen0 && seen1, 'both orders covered');
}

// ------------------------------------------------------------------------------------------
// trading on Ekubo and fees
// ------------------------------------------------------------------------------------------

#[test]
fn test_buy_sell_on_ekubo_and_collect_fees() {
    let s = setup();
    // this test checks the plain split; buyback is covered below
    start_cheat_caller_address(s.launchpad.contract_address, OWNER());
    s.launchpad.set_buyback(false);
    stop_cheat_caller_address(s.launchpad.contract_address);
    let token = launch(s, 0);
    let pool_key = s.launchpad.get_pool_key(token);
    let sw = swapper(s);

    // Bob buys with 1,000 quote
    let quote_before = balance(s.quote, BOB());
    swap_as(sw, BOB(), pool_key, s.quote, 1_000_000_000_000_000_000_000);
    let got = balance(token, BOB());
    assert(got > 11_000_000 * E18 && got < 12_500_000 * E18, 'bob bought on ekubo');
    assert(quote_before - balance(s.quote, BOB()) == 1_000 * E18, 'bob paid');

    // tokens move freely between wallets
    start_cheat_caller_address(token, BOB());
    IERC20Dispatcher { contract_address: token }.transfer(ALICE(), got / 2);
    stop_cheat_caller_address(token);
    assert(balance(token, ALICE()) == got / 2, 'transferable');

    // Bob sells the rest back: he gets less than half his quote back (fees both ways)
    let before_sell = balance(s.quote, BOB());
    swap_as(sw, BOB(), pool_key, token, (got - got / 2).try_into().unwrap());
    let back = balance(s.quote, BOB()) - before_sell;
    assert(back > 480 * E18 && back < 500 * E18, 'sell proceeds');

    // fees: 1% of the 1,000 quote buy, plus token-side fees from the sell
    let creator_before = s.launchpad.get_creator_fees(CREATOR(), s.quote);
    let (token_fees, quote_fees) = s.launchpad.collect_pool_fees(token);
    assert(quote_fees >= 9 * E18 && quote_fees <= 10 * E18, 'quote fee size');
    assert(token_fees > 0, 'token fees');
    assert(
        s.launchpad.get_creator_fees(CREATOR(), s.quote) - creator_before == quote_fees / 2,
        'creator half',
    );

    start_cheat_caller_address(s.launchpad.contract_address, CREATOR());
    let claimed = s.launchpad.claim_creator_fees(s.quote);
    stop_cheat_caller_address(s.launchpad.contract_address);
    assert(claimed == quote_fees / 2, 'claimed');
    let t_before = balance(s.quote, TREASURY());
    let withdrawn = s.launchpad.withdraw_treasury_fees(s.quote);
    assert(balance(s.quote, TREASURY()) - t_before == withdrawn, 'treasury paid');
    assert(withdrawn == quote_fees - quote_fees / 2, 'treasury half');
}

#[test]
fn test_liquidity_is_locked_everyone_can_exit() {
    let s = setup();
    let token = launch(s, 0);
    let pool_key = s.launchpad.get_pool_key(token);
    let sw = swapper(s);
    swap_as(sw, ALICE(), pool_key, s.quote, 5_000_000_000_000_000_000_000);
    swap_as(sw, BOB(), pool_key, s.quote, 5_000_000_000_000_000_000_000);
    let liquidity = s.core.get_pool_liquidity(pool_key);
    assert(liquidity > 0, 'liquidity in range');
    // both sell everything; the pool pays out and ends with no more quote than fees
    swap_as(sw, ALICE(), pool_key, token, balance(token, ALICE()).try_into().unwrap());
    swap_as(sw, BOB(), pool_key, token, balance(token, BOB()).try_into().unwrap());
    assert(balance(token, ALICE()) == 0 && balance(token, BOB()) == 0, 'both exited');
    // what is left in the core is fee income only (about 1% per trade)
    assert(balance(s.quote, s.core.contract_address) < 250 * E18, 'only fees left');
}

// ------------------------------------------------------------------------------------------
// admin
// ------------------------------------------------------------------------------------------

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_owner_sets_quotes() {
    let s = setup();
    start_cheat_caller_address(s.launchpad.contract_address, ALICE());
    s.launchpad.set_quote_config(s.quote, false, 0);
}

#[test]
#[should_panic(expected: 'SOLARK: bad parameter')]
fn test_creator_share_cap() {
    let s = setup();
    start_cheat_caller_address(s.launchpad.contract_address, OWNER());
    s.launchpad.set_creator_share(10_001);
}

#[test]
fn test_transfer_creator() {
    let s = setup();
    let token = launch(s, 0);
    start_cheat_caller_address(s.launchpad.contract_address, CREATOR());
    s.launchpad.transfer_creator(token, BOB());
    stop_cheat_caller_address(s.launchpad.contract_address);
    assert(s.launchpad.get_curve(token).creator == BOB(), 'new creator');
}

#[test]
fn test_quote_list() {
    let s = setup();
    let quotes = s.launchpad.get_quote_tokens();
    assert(quotes.len() == 1, 'one quote');
    start_cheat_caller_address(s.launchpad.contract_address, OWNER());
    s.launchpad.set_quote_config(s.quote, false, 0);
    stop_cheat_caller_address(s.launchpad.contract_address);
    assert(s.launchpad.get_quote_tokens().len() == 0, 'disabled hidden');
    let _ = s.token_class;
    let _: bool = s.fee_token.is_zero();
}

// ------------------------------------------------------------------------------------------
// quote tokens with few decimals (BTC-style 8, stablecoin-style 6)
// ------------------------------------------------------------------------------------------

fn launch_with_small_unit_quote(virtual_quote: u256) {
    let s = setup();
    let quote = deploy_mock("Small Units", "SMALL");
    start_cheat_caller_address(s.launchpad.contract_address, OWNER());
    s.launchpad.set_quote_config(quote, true, virtual_quote);
    stop_cheat_caller_address(s.launchpad.contract_address);
    let big = virtual_quote * 1000;
    for who in array![CREATOR(), ALICE()] {
        mint(quote, who, big);
        approve(quote, who, s.launchpad.contract_address, big);
    }
    let token = launch_with(s, quote, virtual_quote / 100, 0);
    let got = balance(token, CREATOR());
    // 1% of the virtual reserve buys roughly 1.06% of supply
    assert(got > 9_500_000 * E18 && got < 11_500_000 * E18, 'creator buy size');

    let pool_key = s.launchpad.get_pool_key(token);
    let sw = swapper(s);
    // a small round trip must not profit
    let before = balance(quote, ALICE());
    swap_as(sw, ALICE(), pool_key, quote, (virtual_quote / 1000).try_into().unwrap());
    let bought = balance(token, ALICE());
    assert(bought > 0, 'small buy gives tokens');
    swap_as(sw, ALICE(), pool_key, token, bought.try_into().unwrap());
    assert(balance(quote, ALICE()) < before, 'no free money');
}

#[test]
fn test_launch_with_8_decimal_quote() {
    // 0.136 BTC with 8 decimals
    launch_with_small_unit_quote(13_600_000);
}

#[test]
fn test_launch_with_6_decimal_quote() {
    // 5,900 USDC with 6 decimals
    launch_with_small_unit_quote(5_900_000_000);
}

// ------------------------------------------------------------------------------------------
// someone initializes the coin's pool before the launch (the token address can be predicted)
// ------------------------------------------------------------------------------------------

fn hash_elements(elems: Span<felt252>) -> felt252 {
    let mut h: felt252 = 0;
    for e in elems {
        h = core::pedersen::pedersen(h, *e);
    }
    core::pedersen::pedersen(h, elems.len().into())
}

/// Address the launchpad's next token will get, for the first launch by CREATOR().
fn predict_first_token(s: Setup) -> ContractAddress {
    let salt = core::poseidon::poseidon_hash_span(array![CREATOR().into(), 1].span());
    let mut calldata: Array<felt252> = array![];
    let name: ByteArray = "Stork Test";
    let symbol: ByteArray = "STT";
    Serde::serialize(@name, ref calldata);
    Serde::serialize(@symbol, ref calldata);
    Serde::serialize(@curve::TOTAL_SUPPLY, ref calldata);
    Serde::serialize(@s.launchpad.contract_address, ref calldata);
    let h = hash_elements(
        array![
            'STARKNET_CONTRACT_ADDRESS',
            s.launchpad.contract_address.into(),
            salt,
            s.token_class.into(),
            hash_elements(calldata.span()),
        ]
            .span(),
    );
    h.try_into().unwrap()
}

fn launch_after_attacker_initialized(tick_negative: bool) {
    let s = setup();
    let predicted = predict_first_token(s);
    let config = s.launchpad.get_config();
    let (token0, token1) = if predicted < s.quote {
        (predicted, s.quote)
    } else {
        (s.quote, predicted)
    };
    let pool_key = PoolKey {
        token0,
        token1,
        fee: config.pool_fee,
        tick_spacing: config.pool_tick_spacing,
        extension: Zero::zero(),
    };
    s.core.initialize_pool(pool_key, ekubo::types::i129::i129 { mag: 5_000_000, sign: tick_negative });

    let token = launch(s, 1_000 * E18);
    assert(token == predicted, 'address predicted');
    assert(s.launchpad.get_pool_key(token) == pool_key, 'same pool');
    // the launch moved the pool to its own starting price and the creator bought at that price
    let (lower, upper) = s.launchpad.get_pool_bounds(token);
    let got = balance(token, CREATOR());
    assert(got > 11_000_000 * E18 && got < 12_500_000 * E18, 'bought at start price');
    assert(s.core.get_pool_liquidity(pool_key) > 0, 'liquidity');
    assert(balance(token, s.launchpad.contract_address) == 0, 'no leftovers');
    assert(balance(s.quote, s.launchpad.contract_address) == 0, 'no quote kept');
    let _ = (lower, upper);
}

#[test]
fn test_launch_when_pool_preinitialized_high() {
    launch_after_attacker_initialized(false);
}

#[test]
fn test_launch_when_pool_preinitialized_low() {
    launch_after_attacker_initialized(true);
}


#[test]
fn test_buyback_and_burn() {
    let s = setup();
    let token = launch(s, 0);
    let pool_key = s.launchpad.get_pool_key(token);
    let sw = swapper(s);
    let erc = IERC20Dispatcher { contract_address: token };

    swap_as(sw, BOB(), pool_key, s.quote, 1_000_000_000_000_000_000_000);
    let got = balance(token, BOB());
    swap_as(sw, BOB(), pool_key, token, (got / 2).try_into().unwrap());

    let supply_before = erc.total_supply();
    let (on0, burned0, spent0) = s.launchpad.get_buyback(token);
    assert(on0 && burned0 == 0 && spent0 == 0, 'buyback starts at zero');
    let creator_q0 = s.launchpad.get_creator_fees(CREATOR(), s.quote);
    let creator_t0 = s.launchpad.get_creator_fees(CREATOR(), token);
    let treasury_q0 = s.launchpad.get_treasury_fees(s.quote);

    // anyone can trigger it
    cheat_caller_address(s.launchpad.contract_address, BOB(), CheatSpan::TargetCalls(1));
    let (token_fees, quote_fees) = s.launchpad.collect_pool_fees(token);
    assert(quote_fees > 0 && token_fees > 0, 'fees collected');

    // creator keeps half of both sides
    assert(s.launchpad.get_creator_fees(CREATOR(), s.quote) - creator_q0 == quote_fees / 2, 'creator quote half');
    assert(s.launchpad.get_creator_fees(CREATOR(), token) - creator_t0 == token_fees / 2, 'creator token half');

    // the treasury half bought the coin back and burned it, with the treasury's coin fees
    let (on, burned, spent) = s.launchpad.get_buyback(token);
    assert(on, 'still on');
    let treasury_q = s.launchpad.get_treasury_fees(s.quote) - treasury_q0;
    assert(spent + treasury_q == quote_fees - quote_fees / 2, 'quote half spent');
    assert(spent > 0, 'something bought back');
    assert(burned > token_fees - token_fees / 2, 'burned bought + fee coins');
    assert(supply_before - erc.total_supply() == burned, 'supply went down');
    // nothing burned is left sitting in the launchpad beyond the creator's share
    assert(
        balance(token, s.launchpad.contract_address) == s.launchpad.get_creator_fees(CREATOR(), token),
        'only creator coins held',
    );

    // the buyback swap itself paid the 1% pool fee, so a second collect only finds that
    let (t2, q2) = s.launchpad.collect_pool_fees(token);
    assert(t2 == 0, 'no new coin fees');
    assert(q2 <= spent / 50, 'only the buyback fee');
}

#[test]
#[should_panic(expected: 'Caller is not the owner')]
fn test_only_owner_sets_buyback() {
    let s = setup();
    start_cheat_caller_address(s.launchpad.contract_address, BOB());
    s.launchpad.set_buyback(false);
}
