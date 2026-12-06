//! StorkToken: the fixed-supply ERC20 deployed for every launch.
//!
//! The whole supply is minted to the launchpad at deployment. Until the token graduates to
//! Ekubo, tokens can only move between a wallet and the launchpad (buy or sell on the curve).
//! That stops anyone from seeding an Ekubo pool at a bad price before graduation. The one
//! exception is contracts the launchpad allowlists, meant for the STRK20 privacy pool, so
//! holders can shield their balance and trade the curve privately.
//! After graduation it is a plain ERC20: no owner, no mint, no tax, no blacklist.

#[starknet::interface]
pub trait IStorkToken<TState> {
    fn launchpad(self: @TState) -> starknet::ContractAddress;
    fn is_graduated(self: @TState) -> bool;
    /// Only the launchpad can call this, once, when liquidity moves to Ekubo.
    fn mark_graduated(ref self: TState);
    /// Anyone can burn their own tokens.
    fn burn(ref self: TState, amount: u256);
}

#[starknet::contract]
pub mod StorkToken {
    use openzeppelin_token::erc20::{DefaultConfig, ERC20Component};
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};
    use starknet::{ContractAddress, get_caller_address};
    use crate::interfaces::{IStorkLaunchpadDispatcher, IStorkLaunchpadDispatcherTrait};

    component!(path: ERC20Component, storage: erc20, event: ERC20Event);

    #[abi(embed_v0)]
    impl ERC20MixinImpl = ERC20Component::ERC20MixinImpl<ContractState>;
    impl ERC20InternalImpl = ERC20Component::InternalImpl<ContractState>;

    #[storage]
    struct Storage {
        #[substorage(v0)]
        erc20: ERC20Component::Storage,
        launchpad: ContractAddress,
        graduated: bool,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    enum Event {
        #[flat]
        ERC20Event: ERC20Component::Event,
        Graduated: Graduated,
    }

    #[derive(Drop, starknet::Event)]
    struct Graduated {}

    pub mod Errors {
        pub const ONLY_LAUNCHPAD: felt252 = 'STORK: only launchpad';
        pub const NOT_TRADABLE: felt252 = 'STORK: trade on curve only';
        pub const ALREADY_GRADUATED: felt252 = 'STORK: already graduated';
    }

    #[constructor]
    fn constructor(
        ref self: ContractState,
        name: ByteArray,
        symbol: ByteArray,
        total_supply: u256,
        launchpad: ContractAddress,
    ) {
        self.erc20.initializer(name, symbol);
        self.launchpad.write(launchpad);
        self.erc20.mint(launchpad, total_supply);
    }

    impl ERC20Hooks of ERC20Component::ERC20HooksTrait<ContractState> {
        fn before_update(
            ref self: ERC20Component::ComponentState<ContractState>,
            from: ContractAddress,
            recipient: ContractAddress,
            amount: u256,
        ) {
            let contract_state = self.get_contract();
            if contract_state.graduated.read() {
                return;
            }
            let launchpad = contract_state.launchpad.read();
            let zero: ContractAddress = 0.try_into().unwrap();
            // mint (from zero), burn (to zero), and transfers to or from the launchpad are allowed
            if from == zero || recipient == zero || from == launchpad || recipient == launchpad {
                return;
            }
            // contracts the launchpad vouches for (the STRK20 privacy pool) may also hold tokens
            let lp = IStorkLaunchpadDispatcher { contract_address: launchpad };
            assert(
                lp.is_transfer_allowed(from) || lp.is_transfer_allowed(recipient),
                Errors::NOT_TRADABLE,
            );
        }
    }

    #[abi(embed_v0)]
    impl StorkTokenImpl of super::IStorkToken<ContractState> {
        fn launchpad(self: @ContractState) -> ContractAddress {
            self.launchpad.read()
        }

        fn is_graduated(self: @ContractState) -> bool {
            self.graduated.read()
        }

        fn mark_graduated(ref self: ContractState) {
            assert(get_caller_address() == self.launchpad.read(), Errors::ONLY_LAUNCHPAD);
            assert(!self.graduated.read(), Errors::ALREADY_GRADUATED);
            self.graduated.write(true);
            self.emit(Graduated {});
        }

        fn burn(ref self: ContractState, amount: u256) {
            self.erc20.burn(get_caller_address(), amount);
        }
    }
}
