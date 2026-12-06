//! StorkCurveAnonymizer: STRK20 helper for protected trading on Stork bonding curves.
//!
//! The STRK20 privacy pool withdraws the input amount to this contract, calls
//! `privacy_invoke`, and credits the returned open note with the output. The public side of
//! the trade (token, amounts, price) stays visible on the curve; what is hidden is the link to
//! the trader's own wallet.
//!
//! The contract is stateless and has no admin. It follows the same pattern as Ekubo's audited
//! swap anonymizer: exact input, output measured by balance delta, approve (not transfer) to
//! the pool. After a coin graduates, protected trades go through Ekubo's own anonymizer.

use starknet::ContractAddress;

/// Layout-compatible with `privacy::objects::OpenNoteDeposit` from starknet-privacy.
#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct OpenNoteDeposit {
    pub note_id: felt252,
    pub token: ContractAddress,
    pub amount: u128,
}

#[starknet::interface]
pub trait IStorkCurveAnonymizer<T> {
    /// Buys (`is_buy`) `token` with exactly `in_amount` of its quote token, or sells exactly
    /// `in_amount` of `token` for quote. Reverts unless at least `minimum_received` comes out.
    fn privacy_invoke(
        ref self: T,
        token: ContractAddress,
        is_buy: bool,
        in_amount: u128,
        minimum_received: u256,
        note_id: felt252,
    ) -> Span<OpenNoteDeposit>;
    fn launchpad(self: @T) -> ContractAddress;
}

#[starknet::contract]
pub mod StorkCurveAnonymizer {
    use core::num::traits::Zero;
    use openzeppelin_interfaces::erc20::{IERC20Dispatcher, IERC20DispatcherTrait};
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};
    use starknet::{ContractAddress, get_caller_address, get_contract_address};
    use crate::interfaces::{
        IStorkLaunchpadDispatcher, IStorkLaunchpadDispatcherTrait, STATE_TRADING,
    };
    use super::{IStorkCurveAnonymizer, OpenNoteDeposit};

    pub mod Errors {
        pub const ZERO_IN_AMOUNT: felt252 = 'ANON: zero in amount';
        pub const NOT_TRADING: felt252 = 'ANON: curve not trading';
        pub const PARTIAL_FILL: felt252 = 'ANON: input not fully used';
        pub const ZERO_OUT: felt252 = 'ANON: zero out amount';
        pub const MINIMUM_NOT_RECEIVED: felt252 = 'ANON: minimum not received';
        pub const OVERFLOW: felt252 = 'ANON: amount overflow';
        pub const APPROVE_FAILED: felt252 = 'ANON: approve failed';
    }

    #[storage]
    struct Storage {
        // set once in the constructor, never changed
        launchpad: ContractAddress,
    }

    #[constructor]
    fn constructor(ref self: ContractState, launchpad: ContractAddress) {
        assert(launchpad.is_non_zero(), 'ANON: zero launchpad');
        self.launchpad.write(launchpad);
    }

    #[abi(embed_v0)]
    impl AnonymizerImpl of IStorkCurveAnonymizer<ContractState> {
        fn privacy_invoke(
            ref self: ContractState,
            token: ContractAddress,
            is_buy: bool,
            in_amount: u128,
            minimum_received: u256,
            note_id: felt252,
        ) -> Span<OpenNoteDeposit> {
            assert(in_amount.is_non_zero(), Errors::ZERO_IN_AMOUNT);
            let launchpad_address = self.launchpad.read();
            let launchpad = IStorkLaunchpadDispatcher { contract_address: launchpad_address };
            let curve = launchpad.get_curve(token);
            assert(curve.state == STATE_TRADING, Errors::NOT_TRADING);

            let (in_token, out_token) = if is_buy {
                (curve.quote, token)
            } else {
                (token, curve.quote)
            };
            let this = get_contract_address();
            let pool = get_caller_address();
            let in_erc20 = IERC20Dispatcher { contract_address: in_token };
            let out_erc20 = IERC20Dispatcher { contract_address: out_token };

            let in_before = in_erc20.balance_of(this);
            let out_before = out_erc20.balance_of(this);
            assert(in_erc20.approve(launchpad_address, in_amount.into()), Errors::APPROVE_FAILED);

            let reported = if is_buy {
                launchpad.buy(token, in_amount.into(), minimum_received)
            } else {
                launchpad.sell(token, in_amount.into(), minimum_received)
            };

            // Exact input: a buy that completes the curve only takes part of the input. Leaving
            // the rest here would strand it, so such a trade must be resized instead.
            assert(in_before - in_erc20.balance_of(this) == in_amount.into(), Errors::PARTIAL_FILL);
            assert(in_erc20.allowance(this, launchpad_address).is_zero(), Errors::PARTIAL_FILL);

            // credit the smaller of what the launchpad reports and what actually arrived
            let grown = out_erc20.balance_of(this) - out_before;
            let received = if grown < reported {
                grown
            } else {
                reported
            };
            let out_amount: u128 = received.try_into().expect(Errors::OVERFLOW);
            assert(out_amount.is_non_zero(), Errors::ZERO_OUT);
            assert(received >= minimum_received, Errors::MINIMUM_NOT_RECEIVED);
            assert(out_erc20.approve(pool, received), Errors::APPROVE_FAILED);

            [OpenNoteDeposit { note_id, token: out_token, amount: out_amount }].span()
        }

        fn launchpad(self: @ContractState) -> ContractAddress {
            self.launchpad.read()
        }
    }
}
