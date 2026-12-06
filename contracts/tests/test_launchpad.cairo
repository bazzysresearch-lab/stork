use core::num::traits::{Sqrt, Zero};
use ekubo::interfaces::core::{ICoreDispatcher, ICoreDispatcherTrait};
use ekubo::math::ticks::{max_sqrt_ratio, min_sqrt_ratio};
use ekubo::types::i129::i129;
use openzeppelin_interfaces::erc20::{IERC20Dispatcher, IERC20DispatcherTrait};
use snforge_std::{
    CheatSpan, ContractClassTrait, DeclareResultTrait, cheat_caller_address, declare,
    start_cheat_block_timestamp_global, start_cheat_caller_address, stop_cheat_caller_address,
};
use starknet::{ClassHash, ContractAddress};
use stork::curve;
use stork::interfaces::{
    IStorkLaunchpadDispatcher, IStorkLaunchpadDispatcherTrait, STATE_COMPLETE, STATE_GRADUATED,
    STATE_TRADING,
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

fn launch(s: Setup, initial_buy: u256) -> ContractAddress {
    start_cheat_caller_address(s.launchpad.contract_address, CREATOR());
    let token = s
        .launchpad
        .create_token("Stork Test", "STT", "ipfs://meta", s.quote, initial_buy, 0, true, 0, 0);
    stop_cheat_caller_address(s.launchpad.contract_address);
    token
}

fn buy_as(s: Setup, who: ContractAddress, token: ContractAddress, quote_in: u256) -> u256 {
    start_cheat_caller_address(s.launchpad.contract_address, who);
    let out = s.launchpad.buy(token, quote_in, 0);
    stop_cheat_caller_address(s.launchpad.contract_address);
    out
}

fn sell_as(s: Setup, who: ContractAddress, token: ContractAddress, tokens_in: u256) -> u256 {
    approve(token, who, s.launchpad.contract_address, tokens_in);
    start_cheat_caller_address(s.launchpad.contract_address, who);
    let out = s.launchpad.sell(token, tokens_in, 0);
    stop_cheat_caller_address(s.launchpad.contract_address);
    out
}

fn after_snipe_window() {
    start_cheat_block_timestamp_global(1_000_000 + 901);
}

/// Buys in 2%-sized chunks until the curve completes.
fn fill_curve(s: Setup, token: ContractAddress) {
    after_snipe_window();
    let mut guard: u32 = 0;
    while s.launchpad.get_curve(token).state == STATE_TRADING && guard < 100 {
        buy_as(s, ALICE(), token, 50_000 * E18);
        guard += 1;
    }
}

// ------------------------------------------------------------------------------------------
// launch
// ------------------------------------------------------------------------------------------

#[test]
fn test_create_token() {
    let s = setup();
    let treasury_before = balance(s.fee_token, TREASURY());
    let token = launch(s, 0);

    let c = s.launchpad.get_curve(token);
    assert(c.state == STATE_TRADING, 'state');
    assert(c.creator == CREATOR(), 'creator');
    assert(c.quote == s.quote, 'quote');
    assert(c.quote_reserve == VIRTUAL_QUOTE, 'vq');
    assert(c.token_reserve == curve::VIRTUAL_TOKEN_RESERVE, 'vt');
    assert(balance(token, s.launchpad.contract_address) == curve::TOTAL_SUPPLY, 'supply held');
    assert(balance(s.fee_token, TREASURY()) - treasury_before == CREATION_FEE, 'creation fee');
    assert(s.launchpad.get_launch_count() == 1, 'count');
    assert(s.launchpad.get_launch(0) == token, 'launch list');
    let erc = IERC20Dispatcher { contract_address: token };
    assert(erc.total_supply() == curve::TOTAL_SUPPLY, 'total supply');
}

#[test]
#[should_panic(expected: 'STORK: quote not allowed')]
fn test_create_rejects_unlisted_quote() {
    let s = setup();
    let other = deploy_mock("Other", "OTH");
    start_cheat_caller_address(s.launchpad.contract_address, CREATOR());
    s.launchpad.create_token("X", "X", "", other, 0, 0, true, 0, 0);
}

#[test]
#[should_panic(expected: 'STORK: launches paused')]
fn test_create_when_paused() {
    let s = setup();
    start_cheat_caller_address(s.launchpad.contract_address, OWNER());
    s.launchpad.set_paused(true, false);
    stop_cheat_caller_address(s.launchpad.contract_address);
    launch(s, 0);
}

#[test]
fn test_creator_initial_buy() {
    let s = setup();
    let token = launch(s, 1_000 * E18);
    assert(balance(token, CREATOR()) > 0, 'creator got tokens');
}

#[test]
#[should_panic(expected: 'STORK: creator buy too large')]
fn test_creator_initial_buy_cap() {
    let s = setup();
    launch(s, 20_000 * E18);
}

// ------------------------------------------------------------------------------------------
// trading on the curve
// ------------------------------------------------------------------------------------------

#[test]
fn test_buy_and_sell_roundtrip() {
    let s = setup();
    let token = launch(s, 0);
    let start = balance(s.quote, ALICE());
    let got = buy_as(s, ALICE(), token, 1_000 * E18);
    assert(got > 0, 'bought');
    assert(balance(token, ALICE()) == got, 'token balance');
    let back = sell_as(s, ALICE(), token, got);
    let end = balance(s.quote, ALICE());
    assert(end < start, 'cannot profit');
    // lost about 2% (1% each way)
    let lost = start - end;
    assert(lost <= 21 * E18, 'lost too much');
    assert(back > 0, 'sold');
    let c = s.launchpad.get_curve(token);
    assert(c.tokens_sold == 0, 'sold back');
}

#[test]
fn test_fee_split() {
    let s = setup();
    let token = launch(s, 0);
    buy_as(s, ALICE(), token, 1_000 * E18);
    let creator_fees = s.launchpad.get_creator_fees(CREATOR(), s.quote);
    let treasury_fees = s.launchpad.get_treasury_fees(s.quote);
    assert(creator_fees == 5 * E18, 'creator 0.5%');
    assert(treasury_fees == 5 * E18, 'treasury 0.5%');

    start_cheat_caller_address(s.launchpad.contract_address, CREATOR());
    let claimed = s.launchpad.claim_creator_fees(s.quote);
    stop_cheat_caller_address(s.launchpad.contract_address);
    assert(claimed == 5 * E18, 'claimed');
    assert(s.launchpad.get_creator_fees(CREATOR(), s.quote) == 0, 'reset');

    let before = balance(s.quote, TREASURY());
    s.launchpad.withdraw_treasury_fees(s.quote);
    assert(balance(s.quote, TREASURY()) - before == 5 * E18, 'treasury paid');
}

#[test]
#[should_panic(expected: 'STORK: slippage')]
fn test_buy_slippage() {
    let s = setup();
    let token = launch(s, 0);
    start_cheat_caller_address(s.launchpad.contract_address, ALICE());
    s.launchpad.buy(token, 1_000 * E18, curve::TOTAL_SUPPLY);
}

#[test]
#[should_panic(expected: 'STORK: buy too large (launch)')]
fn test_snipe_cap_in_window() {
    let s = setup();
    let token = launch(s, 0);
    buy_as(s, ALICE(), token, 20_000 * E18);
}

#[test]
fn test_no_snipe_cap_when_creator_opts_out() {
    let s = setup();
    start_cheat_caller_address(s.launchpad.contract_address, CREATOR());
    let token = s.launchpad.create_token("Open", "OPEN", "", s.quote, 0, 0, false, 0, 0);
    stop_cheat_caller_address(s.launchpad.contract_address);
    assert(!s.launchpad.get_curve(token).buy_limit, 'limit off');
    let got = buy_as(s, ALICE(), token, 20_000 * E18);
    assert(got > curve::TOTAL_SUPPLY * 2 / 100, 'big buy ok in window');
}

#[test]
#[should_panic(expected: 'STORK: creator buy too large')]
fn test_creator_cap_stays_when_opted_out() {
    let s = setup();
    start_cheat_caller_address(s.launchpad.contract_address, CREATOR());
    s.launchpad.create_token("Open", "OPEN", "", s.quote, 20_000 * E18, 0, false, 0, 0);
}

fn launch_taxed(s: Setup, initial_buy: u256) -> ContractAddress {
    start_cheat_caller_address(s.launchpad.contract_address, CREATOR());
    let token = s
        .launchpad
        .create_token("Taxed", "TAX", "", s.quote, initial_buy, 0, true, 9900, 10);
    stop_cheat_caller_address(s.launchpad.contract_address);
    token
}

#[test]
fn test_launch_tax_in_window_then_normal() {
    let s = setup();
    let token = launch_taxed(s, 0);
    let c = s.launchpad.get_curve(token);
    assert(c.launch_tax_bps == 9900 && c.launch_tax_secs == 10, 'stored');
    // inside the window: 99% of the buy is taken as tax
    let (out_taxed, fee_taxed, gross) = s.launchpad.quote_buy(token, 100 * E18);
    assert(fee_taxed == 99 * E18 && gross == 100 * E18, 'quote shows the tax');
    let fees_before = s.launchpad.get_creator_fees(CREATOR(), s.quote)
        + s.launchpad.get_treasury_fees(s.quote);
    let got = buy_as(s, ALICE(), token, 100 * E18);
    assert(got == out_taxed, 'buy matches quote');
    let fees_after = s.launchpad.get_creator_fees(CREATOR(), s.quote)
        + s.launchpad.get_treasury_fees(s.quote);
    assert(fees_after - fees_before == 99 * E18, 'tax goes to fees');
    // after the window: normal 1% fee, so far more tokens for the same spend
    start_cheat_block_timestamp_global(1_000_000 + 10);
    let (_, fee_normal, _) = s.launchpad.quote_buy(token, 100 * E18);
    assert(fee_normal == 1 * E18, 'normal fee after window');
    let got_later = buy_as(s, BOB(), token, 100 * E18);
    assert(got_later > got * 50, 'untaxed buy');
}

#[test]
fn test_launch_tax_exempts_creator_initial_buy() {
    let s = setup();
    let token = launch_taxed(s, 100 * E18);
    let plain = launch(s, 100 * E18);
    assert(balance(token, CREATOR()) == balance(plain, CREATOR()), 'creator not taxed');
}

#[test]
#[should_panic(expected: 'STORK: bad parameter')]
fn test_launch_tax_is_capped() {
    let s = setup();
    start_cheat_caller_address(s.launchpad.contract_address, CREATOR());
    s.launchpad.create_token("X", "X", "", s.quote, 0, 0, true, 9901, 10);
}

#[test]
fn test_snipe_cap_lifts_after_window() {
    let s = setup();
    let token = launch(s, 0);
    after_snipe_window();
    let got = buy_as(s, ALICE(), token, 20_000 * E18);
    assert(got > curve::TOTAL_SUPPLY * 2 / 100, 'big buy ok');
}

#[test]
#[should_panic(expected: 'STORK: trade on curve only')]
fn test_no_wallet_transfers_before_graduation() {
    let s = setup();
    let token = launch(s, 0);
    let got = buy_as(s, ALICE(), token, 1_000 * E18);
    start_cheat_caller_address(token, ALICE());
    IERC20Dispatcher { contract_address: token }.transfer(BOB(), got);
}

#[test]
fn test_quote_views_match_trades() {
    let s = setup();
    let token = launch(s, 0);
    let (expected, fee, gross) = s.launchpad.quote_buy(token, 1_000 * E18);
    assert(gross == 1_000 * E18, 'gross');
    assert(fee == 10 * E18, 'fee');
    let got = buy_as(s, ALICE(), token, 1_000 * E18);
    assert(got == expected, 'quote_buy');
    let (expected_out, _) = s.launchpad.quote_sell(token, got / 2);
    let out = sell_as(s, ALICE(), token, got / 2);
    assert(out == expected_out, 'quote_sell');
}

// ------------------------------------------------------------------------------------------
// graduation
// ------------------------------------------------------------------------------------------

#[test]
fn test_full_curve_graduates_to_ekubo() {
    let s = setup();
    let token = launch(s, 0);
    fill_curve(s, token);
    let c = s.launchpad.get_curve(token);
    assert(c.state == STATE_COMPLETE, 'complete');
    assert(c.tokens_sold == curve::CURVE_SUPPLY, 'all sold');
    // ~2.83x the virtual reserve raised
    assert(c.real_quote > VIRTUAL_QUOTE * 28 / 10, 'raised low');
    assert(c.real_quote < VIRTUAL_QUOTE * 29 / 10, 'raised high');

    s.launchpad.graduate(token);
    let c = s.launchpad.get_curve(token);
    assert(c.state == STATE_GRADUATED, 'graduated');
    assert(IStorkTokenDispatcher { contract_address: token }.is_graduated(), 'token graduated');

    let pool_key = s.launchpad.get_pool_key(token);
    let liquidity = s.core.get_pool_liquidity(pool_key);
    assert(liquidity > 0, 'pool has liquidity');

    // launchpad keeps no curve quote beyond fees, and no tokens
    let held_quote = balance(s.quote, s.launchpad.contract_address);
    let fees = s.launchpad.get_treasury_fees(s.quote)
        + s.launchpad.get_creator_fees(CREATOR(), s.quote);
    assert(held_quote == fees, 'only fees left');
    assert(balance(token, s.launchpad.contract_address) == 0, 'no tokens left');

    // supply only shrank (burned reserve), never grew
    let supply = IERC20Dispatcher { contract_address: token }.total_supply();
    assert(supply <= curve::TOTAL_SUPPLY, 'supply');

    // tokens now move freely between wallets
    start_cheat_caller_address(token, ALICE());
    IERC20Dispatcher { contract_address: token }.transfer(BOB(), E18);
    stop_cheat_caller_address(token);
    assert(balance(token, BOB()) == E18, 'transfer works');
}

#[test]
fn test_pool_price_matches_final_curve_price() {
    let s = setup();
    let token = launch(s, 0);
    fill_curve(s, token);
    let c = s.launchpad.get_curve(token);
    s.launchpad.graduate(token);
    let pool_key = s.launchpad.get_pool_key(token);
    let price = s.core.get_pool_price(pool_key);
    // price token1/token0 as x128: sqrt_ratio^2 / 2^128
    let sr = price.sqrt_ratio;
    let sr_hi = sr / 0x10000000000000000; // drop 64 bits -> 64.64
    let price_x128 = sr_hi * sr_hi; // 2^128 scaled
    let curve_price_x128 = if pool_key.token0 == token {
        c.quote_reserve * 0x100000000000000000000000000000000 / c.token_reserve
    } else {
        c.token_reserve * 0x100000000000000000000000000000000 / c.quote_reserve
    };
    let diff = if price_x128 > curve_price_x128 {
        price_x128 - curve_price_x128
    } else {
        curve_price_x128 - price_x128
    };
    // within 0.1%
    assert(diff * 1000 <= curve_price_x128, 'pool price off');
}

#[test]
#[should_panic(expected: 'STORK: curve not trading')]
fn test_no_curve_trading_after_complete() {
    let s = setup();
    let token = launch(s, 0);
    fill_curve(s, token);
    buy_as(s, BOB(), token, E18);
}

#[test]
#[should_panic(expected: 'STORK: curve not complete')]
fn test_cannot_graduate_early() {
    let s = setup();
    let token = launch(s, 0);
    s.launchpad.graduate(token);
}

#[test]
fn test_graduate_when_attacker_preinitialized_pool() {
    let s = setup();
    let token = launch(s, 0);
    // attacker initializes the Ekubo pool at an absurd price before graduation
    let pool_key = s.launchpad.get_pool_key(token);
    s.core.initialize_pool(pool_key, i129 { mag: 5_000_000, sign: false });
    fill_curve(s, token);
    s.launchpad.graduate(token);
    assert(s.launchpad.get_curve(token).state == STATE_GRADUATED, 'graduated');
    assert(s.core.get_pool_liquidity(pool_key) > 0, 'liquidity');
}

#[test]
fn test_collect_pool_fees_after_graduation() {
    let s = setup();
    let token = launch(s, 0);
    fill_curve(s, token);
    s.launchpad.graduate(token);
    let pool_key = s.launchpad.get_pool_key(token);

    let swapper_class = declare("TestSwapper").unwrap().contract_class();
    let (swapper_address, _) = swapper_class
        .deploy(@array![s.core.contract_address.into()])
        .unwrap();
    let swapper = ITestSwapperDispatcher { contract_address: swapper_address };

    // Bob buys the token on Ekubo with quote
    let quote_is_token1 = pool_key.token1 == s.quote;
    approve(s.quote, BOB(), swapper_address, 1_000 * E18);
    let limit = if quote_is_token1 {
        max_sqrt_ratio() - 1
    } else {
        min_sqrt_ratio()
    };
    // only the outer call comes from Bob; Ekubo's callback into the swapper must keep its caller
    cheat_caller_address(swapper_address, BOB(), CheatSpan::TargetCalls(1));
    swapper.swap(pool_key, 1_000_000_000_000_000_000_000, quote_is_token1, limit);
    assert(balance(token, BOB()) > 0, 'bob bought on ekubo');

    let creator_before = s.launchpad.get_creator_fees(CREATOR(), s.quote);
    let (_, quote_fees) = s.launchpad.collect_pool_fees(token);
    assert(quote_fees > 0, 'fees collected');
    // 1% of 1000 = 10, minus rounding
    assert(quote_fees >= 9 * E18 && quote_fees <= 10 * E18, 'fee size');
    let creator_after = s.launchpad.get_creator_fees(CREATOR(), s.quote);
    assert(creator_after - creator_before == quote_fees / 2, 'creator half');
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
#[should_panic(expected: 'STORK: bad parameter')]
fn test_trade_fee_hard_cap() {
    let s = setup();
    start_cheat_caller_address(s.launchpad.contract_address, OWNER());
    s.launchpad.set_trade_fee(500, 5000);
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
// fuzz: nobody can extract more quote than they put in, and the curve stays solvent
// ------------------------------------------------------------------------------------------

#[test]
#[fuzzer(runs: 64)]
fn fuzz_buy_sell_unwind_never_profits(a: u128, b: u128) {
    let s = setup();
    let token = launch(s, 0);
    after_snipe_window();
    let amount_a: u256 = (a % 200_000_000_000_000_000_000_000).into() + 1_000_000; // up to 200k
    let amount_b: u256 = (b % 50_000_000_000_000_000_000_000).into() + 1_000_000;
    let alice_start = balance(s.quote, ALICE());
    let bob_start = balance(s.quote, BOB());
    let got_a = buy_as(s, ALICE(), token, amount_a);
    let c = s.launchpad.get_curve(token);
    if c.state == STATE_TRADING {
        let got_b = buy_as(s, BOB(), token, amount_b);
        let c = s.launchpad.get_curve(token);
        if c.state == STATE_TRADING {
            // unwind in reverse order: the last buyer exits first
            sell_as(s, BOB(), token, got_b);
            sell_as(s, ALICE(), token, got_a);
            assert(balance(s.quote, ALICE()) <= alice_start, 'alice profited');
            assert(balance(s.quote, BOB()) <= bob_start, 'bob profited');
            let c = s.launchpad.get_curve(token);
            assert(c.tokens_sold == 0, 'all sold back');
        }
    }
    // solvency: contract holds at least curve quote + all fees
    let c = s.launchpad.get_curve(token);
    let owed = c.real_quote
        + s.launchpad.get_treasury_fees(s.quote)
        + s.launchpad.get_creator_fees(CREATOR(), s.quote);
    assert(balance(s.quote, s.launchpad.contract_address) >= owed, 'insolvent');
}

#[test]
#[fuzzer(runs: 256)]
fn fuzz_curve_math_rounds_against_trader(qr: u128, tr_seed: u128, amount: u128) {
    let quote_reserve: u256 = (qr % 1_000_000_000_000_000_000_000_000).into() + 1_000_000;
    let token_reserve: u256 = (tr_seed % 1_000_000_000).into() * E18 + 1_000 * E18;
    let quote_in: u256 = (amount % 1_000_000_000_000_000_000_000_000).into() + 1;
    let out = curve::tokens_out_for_quote_in(quote_reserve, token_reserve, quote_in);
    assert(out < token_reserve, 'drained');
    // selling those tokens straight back never returns more than was paid in
    let back = curve::quote_out_for_tokens_in(quote_reserve + quote_in, token_reserve - out, out);
    assert(back <= quote_in, 'round trip profit');
    // k never decreases
    let k_before = quote_reserve * token_reserve;
    let k_after = (quote_reserve + quote_in) * (token_reserve - out);
    assert(k_after >= k_before, 'k decreased');
}

// ------------------------------------------------------------------------------------------
// STRK20 protected trading (the privacy pool is simulated by a plain address)
// ------------------------------------------------------------------------------------------

use stork::anonymizer::{IStorkCurveAnonymizerDispatcher, IStorkCurveAnonymizerDispatcherTrait};

fn POOL() -> ContractAddress {
    addr('privacy_pool')
}

fn deploy_anonymizer(s: Setup) -> IStorkCurveAnonymizerDispatcher {
    let class = declare("StorkCurveAnonymizer").unwrap().contract_class();
    let (address, _) = class.deploy(@array![s.launchpad.contract_address.into()]).unwrap();
    start_cheat_caller_address(s.launchpad.contract_address, OWNER());
    s.launchpad.set_transfer_allowed(POOL(), true);
    stop_cheat_caller_address(s.launchpad.contract_address);
    IStorkCurveAnonymizerDispatcher { contract_address: address }
}

fn transfer_as(token: ContractAddress, from: ContractAddress, to: ContractAddress, amount: u256) {
    start_cheat_caller_address(token, from);
    IERC20Dispatcher { contract_address: token }.transfer(to, amount);
    stop_cheat_caller_address(token);
}

#[test]
fn test_protected_buy_and_sell_on_curve() {
    let s = setup();
    let token = launch(s, 0);
    let anon = deploy_anonymizer(s);
    mint(s.quote, POOL(), 10_000 * E18);

    // pool withdraws the input to the helper, then invokes it
    let amount_in: u128 = 1_000_000_000_000_000_000_000; // 1000 quote
    transfer_as(s.quote, POOL(), anon.contract_address, amount_in.into());
    cheat_caller_address(anon.contract_address, POOL(), CheatSpan::TargetCalls(1));
    let deposits = anon.privacy_invoke(token, true, amount_in, 1, 'note1');
    assert(deposits.len() == 1, 'one deposit');
    let d = *deposits.at(0);
    assert(d.token == token && d.note_id == 'note1' && d.amount > 0, 'deposit');
    // the pool pulls the output with the allowance it was given
    start_cheat_caller_address(token, POOL());
    IERC20Dispatcher { contract_address: token }
        .transfer_from(anon.contract_address, POOL(), d.amount.into());
    stop_cheat_caller_address(token);
    assert(balance(token, POOL()) == d.amount.into(), 'pool holds tokens');
    assert(balance(s.quote, anon.contract_address) == 0, 'helper holds no quote');
    assert(balance(token, anon.contract_address) == 0, 'helper holds no tokens');

    // protected sell of half
    let sell_amount = d.amount / 2;
    transfer_as(token, POOL(), anon.contract_address, sell_amount.into());
    cheat_caller_address(anon.contract_address, POOL(), CheatSpan::TargetCalls(1));
    let deposits = anon.privacy_invoke(token, false, sell_amount, 1, 'note2');
    let d2 = *deposits.at(0);
    assert(d2.token == s.quote && d2.amount > 0, 'quote deposit');
    assert(
        IERC20Dispatcher { contract_address: s.quote }
            .allowance(anon.contract_address, POOL()) == d2
            .amount
            .into(),
        'pool approved',
    );
}

#[test]
#[should_panic(expected: 'ANON: input not fully used')]
fn test_protected_buy_rejects_partial_fill() {
    let s = setup();
    let token = launch(s, 0);
    let anon = deploy_anonymizer(s);
    after_snipe_window();
    // far more than the curve can absorb: the launchpad would only take part of it
    let amount_in: u128 = 900_000_000_000_000_000_000_000;
    mint(s.quote, anon.contract_address, amount_in.into());
    cheat_caller_address(anon.contract_address, POOL(), CheatSpan::TargetCalls(1));
    anon.privacy_invoke(token, true, amount_in, 1, 'note');
}

#[test]
fn test_shielding_before_graduation_needs_allowlist() {
    let s = setup();
    let token = launch(s, 0);
    let got = buy_as(s, ALICE(), token, 500 * E18);
    deploy_anonymizer(s);
    // deposit into the allowlisted pool and withdraw to someone else both work
    transfer_as(token, ALICE(), POOL(), got);
    transfer_as(token, POOL(), BOB(), got);
    assert(balance(token, BOB()) == got, 'withdrawn');
}

#[test]
#[should_panic(expected: 'STORK: bad parameter')]
fn test_cannot_allowlist_ekubo_core() {
    let s = setup();
    start_cheat_caller_address(s.launchpad.contract_address, OWNER());
    s.launchpad.set_transfer_allowed(s.core.contract_address, true);
}

// ------------------------------------------------------------------------------------------
// quote tokens with few decimals (BTC-style 8, stablecoin-style 6)
// ------------------------------------------------------------------------------------------

fn graduate_with_small_unit_quote(virtual_quote: u256) {
    let s = setup();
    let quote = deploy_mock("Small Units", "SMALL");
    start_cheat_caller_address(s.launchpad.contract_address, OWNER());
    s.launchpad.set_quote_config(quote, true, virtual_quote);
    stop_cheat_caller_address(s.launchpad.contract_address);
    let big = virtual_quote * 1000;
    mint(quote, ALICE(), big);
    approve(quote, ALICE(), s.launchpad.contract_address, big);

    start_cheat_caller_address(s.launchpad.contract_address, CREATOR());
    let token = s.launchpad.create_token("Small", "SML", "", quote, 0, 0, true, 0, 0);
    stop_cheat_caller_address(s.launchpad.contract_address);

    // a tiny buy and full sell must not profit
    let before = balance(quote, ALICE());
    let got = buy_as(s, ALICE(), token, virtual_quote / 10_000);
    assert(got > 0, 'tiny buy gives tokens');
    sell_as(s, ALICE(), token, got);
    assert(balance(quote, ALICE()) <= before, 'no free money');

    after_snipe_window();
    let mut guard: u32 = 0;
    while s.launchpad.get_curve(token).state == STATE_TRADING && guard < 100 {
        buy_as(s, ALICE(), token, virtual_quote / 2);
        guard += 1;
    }
    let c = s.launchpad.get_curve(token);
    assert(c.state == STATE_COMPLETE, 'complete');
    assert(c.real_quote > virtual_quote * 28 / 10, 'raised low');
    assert(c.real_quote < virtual_quote * 29 / 10, 'raised high');

    s.launchpad.graduate(token);
    let pool_key = s.launchpad.get_pool_key(token);
    assert(s.core.get_pool_liquidity(pool_key) > 0, 'pool has liquidity');

    let sr = s.core.get_pool_price(pool_key).sqrt_ratio;
    let expected = if pool_key.token0 == token {
        (c.quote_reserve * 0x100000000000000000000000000000000 / c.token_reserve)
    } else {
        (c.token_reserve * 0x100000000000000000000000000000000 / c.quote_reserve)
    };
    // compare sqrt prices: sr^2 / 2^128 vs expected, done as sr vs sqrt(expected) * 2^64
    let expected_sr: u256 = expected.sqrt().into() * 0x10000000000000000;
    let diff = if sr > expected_sr {
        sr - expected_sr
    } else {
        expected_sr - sr
    };
    // sqrt price within 0.1% (so price within 0.2%)
    assert(diff * 1000 <= expected_sr, 'pool price off');
}

#[test]
fn test_graduates_with_8_decimal_quote() {
    // 0.136 BTC with 8 decimals
    graduate_with_small_unit_quote(13_600_000);
}

#[test]
fn test_graduates_with_6_decimal_quote() {
    // 5,900 USDC with 6 decimals
    graduate_with_small_unit_quote(5_900_000_000);
}
