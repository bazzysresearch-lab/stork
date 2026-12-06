//! Bonding-curve math (pump.fun style constant product with virtual reserves).
//!
//! Every launch has a fixed supply of 1,000,000,000 tokens (18 decimals):
//! - CURVE_SUPPLY (793.1M) is sold on the curve,
//! - the rest (206.9M) is reserved for the Ekubo pool at graduation.
//! The curve starts with VIRTUAL_TOKEN_RESERVE (1,073M) virtual tokens and a per-quote-token
//! virtual quote reserve that sets the starting price. Price = quote_reserve / token_reserve.
//! With these numbers the curve graduates at about 13.7x the starting market cap and raises
//! about 2.83x the virtual quote reserve. At graduation the pool is seeded at exactly the final
//! curve price; reserved tokens that are not needed for that are burned.

use core::num::traits::Zero;

pub const ONE_TOKEN: u256 = 1_000_000_000_000_000_000;
pub const TOTAL_SUPPLY: u256 = 1_000_000_000 * ONE_TOKEN;
pub const CURVE_SUPPLY: u256 = 793_100_000 * ONE_TOKEN;
pub const VIRTUAL_TOKEN_RESERVE: u256 = 1_073_000_000 * ONE_TOKEN;
pub const BPS: u256 = 10_000;

/// ceil(a / b)
pub fn div_ceil(a: u256, b: u256) -> u256 {
    assert(b.is_non_zero(), 'CURVE: div by zero');
    let q = a / b;
    if q * b == a {
        q
    } else {
        q + 1
    }
}

/// Tokens out for a net quote amount in. Rounds against the buyer.
pub fn tokens_out_for_quote_in(quote_reserve: u256, token_reserve: u256, quote_in: u256) -> u256 {
    if quote_in.is_zero() {
        return 0;
    }
    let k = quote_reserve * token_reserve;
    let new_token_reserve = div_ceil(k, quote_reserve + quote_in);
    token_reserve - new_token_reserve
}

/// Net quote needed to buy exactly `tokens_out`. Rounds against the buyer.
pub fn quote_in_for_tokens_out(quote_reserve: u256, token_reserve: u256, tokens_out: u256) -> u256 {
    assert(tokens_out < token_reserve, 'CURVE: too many tokens');
    if tokens_out.is_zero() {
        return 0;
    }
    let k = quote_reserve * token_reserve;
    div_ceil(k, token_reserve - tokens_out) - quote_reserve
}

/// Gross quote out for tokens sold back to the curve. Rounds against the seller.
pub fn quote_out_for_tokens_in(quote_reserve: u256, token_reserve: u256, tokens_in: u256) -> u256 {
    if tokens_in.is_zero() {
        return 0;
    }
    let k = quote_reserve * token_reserve;
    let new_quote_reserve = div_ceil(k, token_reserve + tokens_in);
    quote_reserve - new_quote_reserve
}

/// Fee on an amount, in basis points, rounded up.
pub fn fee_of(amount: u256, fee_bps: u256) -> u256 {
    div_ceil(amount * fee_bps, BPS)
}

/// Gross amount (net + fee) such that gross - fee_of(gross) >= net.
pub fn gross_for_net(net: u256, fee_bps: u256) -> u256 {
    let mut gross = div_ceil(net * BPS, BPS - fee_bps);
    // fee_of rounds up, so make sure the net actually covers what is needed
    if gross - fee_of(gross, fee_bps) < net {
        gross += 1;
    }
    gross
}

/// Tokens to put in the Ekubo pool so its price equals the final curve price.
/// pool price = raised / lp_tokens = quote_reserve / token_reserve
pub fn lp_tokens_for_price(raised: u256, quote_reserve: u256, token_reserve: u256) -> u256 {
    raised * token_reserve / quote_reserve
}
