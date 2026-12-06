//! Test-only helpers: a mintable ERC20 and a minimal Ekubo swapper.
//! They are compiled with the package but are never deployed to mainnet.

#[starknet::interface]
pub trait IMockERC20<TState> {
    fn mint(ref self: TState, to: starknet::ContractAddress, amount: u256);
}

#[starknet::contract]
pub mod MockERC20 {
    use openzeppelin_token::erc20::{DefaultConfig, ERC20Component, ERC20HooksEmptyImpl};
    use starknet::ContractAddress;

    component!(path: ERC20Component, storage: erc20, event: ERC20Event);

    #[abi(embed_v0)]
    impl ERC20MixinImpl = ERC20Component::ERC20MixinImpl<ContractState>;
    impl ERC20InternalImpl = ERC20Component::InternalImpl<ContractState>;

    #[storage]
    struct Storage {
        #[substorage(v0)]
        erc20: ERC20Component::Storage,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    enum Event {
        #[flat]
        ERC20Event: ERC20Component::Event,
    }

    #[constructor]
    fn constructor(ref self: ContractState, name: ByteArray, symbol: ByteArray) {
        self.erc20.initializer(name, symbol);
    }

    #[abi(embed_v0)]
    impl MockImpl of super::IMockERC20<ContractState> {
        fn mint(ref self: ContractState, to: ContractAddress, amount: u256) {
            self.erc20.mint(to, amount);
        }
    }
}

#[starknet::interface]
pub trait ITestSwapper<TState> {
    /// Exact-input swap of `amount` of token0 (is_token1 = false) or token1, paid by the caller.
    fn swap(
        ref self: TState,
        pool_key: ekubo::types::keys::PoolKey,
        amount: u128,
        is_token1: bool,
        sqrt_ratio_limit: u256,
    );
}

#[starknet::contract]
pub mod TestSwapper {
    use ekubo::components::util::{call_core_with_callback, consume_callback_data, handle_delta};
    use ekubo::interfaces::core::{ICoreDispatcher, ICoreDispatcherTrait, ILocker, SwapParameters};
    use ekubo::types::i129::i129;
    use ekubo::types::keys::PoolKey;
    use openzeppelin_interfaces::erc20::{IERC20Dispatcher, IERC20DispatcherTrait};
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};
    use starknet::{ContractAddress, get_caller_address, get_contract_address};

    #[storage]
    struct Storage {
        core: ContractAddress,
    }

    #[derive(Copy, Drop, Serde)]
    struct Data {
        payer: ContractAddress,
        pool_key: PoolKey,
        amount: u128,
        is_token1: bool,
        sqrt_ratio_limit: u256,
    }

    #[constructor]
    fn constructor(ref self: ContractState, core: ContractAddress) {
        self.core.write(core);
    }

    #[abi(embed_v0)]
    impl SwapperImpl of super::ITestSwapper<ContractState> {
        fn swap(
            ref self: ContractState,
            pool_key: PoolKey,
            amount: u128,
            is_token1: bool,
            sqrt_ratio_limit: u256,
        ) {
            let core = ICoreDispatcher { contract_address: self.core.read() };
            let _: () = call_core_with_callback(
                core,
                @Data {
                    payer: get_caller_address(), pool_key, amount, is_token1, sqrt_ratio_limit,
                },
            );
        }
    }

    #[abi(embed_v0)]
    impl LockerImpl of ILocker<ContractState> {
        fn locked(ref self: ContractState, id: u32, data: Span<felt252>) -> Span<felt252> {
            let core = ICoreDispatcher { contract_address: self.core.read() };
            let d = consume_callback_data::<Data>(core, data);
            let delta = core
                .swap(
                    d.pool_key,
                    SwapParameters {
                        amount: i129 { mag: d.amount, sign: false },
                        is_token1: d.is_token1,
                        sqrt_ratio_limit: d.sqrt_ratio_limit,
                        skip_ahead: 0,
                    },
                );
            let this = get_contract_address();
            // pull what we owe from the payer first, then settle; send output to the payer
            if !delta.amount0.sign && delta.amount0.mag > 0 {
                IERC20Dispatcher { contract_address: d.pool_key.token0 }
                    .transfer_from(d.payer, this, delta.amount0.mag.into());
            }
            if !delta.amount1.sign && delta.amount1.mag > 0 {
                IERC20Dispatcher { contract_address: d.pool_key.token1 }
                    .transfer_from(d.payer, this, delta.amount1.mag.into());
            }
            handle_delta(core, d.pool_key.token0, delta.amount0, d.payer);
            handle_delta(core, d.pool_key.token1, delta.amount1, d.payer);
            let _ = id;
            let mut out: Array<felt252> = array![];
            Serde::serialize(@(), ref out);
            out.span()
        }
    }
}
