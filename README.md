# Stork

A Starknet token launchpad. Anyone can launch a coin in one transaction and pair it with any
allowlisted Starknet token. Coins start on a bonding curve, then their liquidity moves to
[Ekubo](https://ekubo.org) and is locked for good.

> The contracts are tested but **have not had a security audit**. Run on Sepolia first and cap
> exposure on mainnet.

## How it works

| Stage | What happens |
|---|---|
| Launch | `create_token` deploys a fixed-supply ERC20 (1B) and opens a curve against a quote token from the on-chain allowlist. Optional creator first buy, capped at 5%. |
| Curve | Constant-product curve with virtual reserves. 793.1M tokens are sold. 1% fee, half to the creator, half to the treasury. Buys are capped at 2% of supply for the first 15 minutes. Tokens cannot move to other contracts before graduation. |
| Graduate | When the curve sells out, anyone calls `graduate`. The raised quote and reserved tokens seed a full-range Ekubo position at the final curve price. Unused reserve is burned. |
| Locked | The position is owned by the launchpad, which has no code to withdraw it. `collect_pool_fees` splits the pool's trading fees between creator and treasury. |

Protected trading uses Starknet's STRK20 privacy pool: `StorkCurveAnonymizer` is the helper for
curve trades, and Ekubo's own anonymizer is used after graduation.

## Layout

- `contracts/` Cairo contracts and tests (Scarb 2.22, Starknet Foundry 0.65)
  - `launchpad.cairo` factory, curves, graduation, fees, quote-token registry
  - `token.cairo` the ERC20 deployed per launch
  - `curve.cairo` curve math
  - `anonymizer.cairo` STRK20 helper for protected curve trades
- `web/` Next.js 16 site (starknet.js 10, Tailwind 4)

## Develop

```sh
cd contracts && snforge test        # 28 tests, including fuzzing
cd web && npm install && npm run dev
```

With no `NEXT_PUBLIC_LAUNCHPAD_ADDRESS` set, the site runs in preview mode on sample data.
Copy `web/.env.example` to `web/.env.local` to point it at a deployment.

## Deploy (Sepolia first)

The easy way: open `/admin` on the site, connect the wallet that should own the launchpad and press Deploy.
The page declares the three classes, deploys the launchpad and the curve anonymizer, enables the quote
tokens from `web/scripts/networks/<network>.json` and allowlists the STRK20 privacy pool. Run
`node web/scripts/export-artifacts.mjs` after any contract change so the page ships the new classes.

From a terminal instead: `node web/scripts/deploy.mjs address`, fund the printed address, then
`node web/scripts/deploy.mjs deploy`. Or by hand with `sncast`, which needs a funded account:

```sh
cd contracts && scarb build
sncast declare --contract-name StorkToken            # note the class hash
sncast declare --contract-name StorkLaunchpad
sncast deploy --class-hash <launchpad class hash> --arguments \
  '<owner>, <treasury>, <StorkToken class hash>, <Ekubo core>, <STRK address>, <creation fee in wei>'
sncast declare --contract-name StorkCurveAnonymizer
sncast deploy --class-hash <anonymizer class hash> --arguments '<launchpad address>'
```

Then, as the owner:

1. `set_quote_config(quote, true, virtual_quote_reserve)` for each quote token. The starting
   market cap is about `0.932 * virtual_quote_reserve`, so for a $5K start set the reserve to
   about $5,365 worth of the quote token, in its smallest unit.
2. `set_transfer_allowed(<STRK20 privacy pool>, true)` to enable protected trading on the curve.
3. Transfer ownership to a multisig.

Ekubo core: mainnet `0x00000005dd3D2F4429AF886cD1a3b08289DBcEa99A294197E9eB43b0e0325b4b`,
Sepolia `0x0444a09d96389aa7148f1aada508e30b71299ffe650d9c97fdaae38cb9a23384`.

## Owner powers

The owner can change the quote allowlist, fees (trade fee hard-capped at 3%), launch
protection, treasury address, pause launches and buys, and allowlist contracts that may hold
tokens before graduation. The owner can never move curve funds, block selling, or withdraw
locked liquidity.
