// Trading on a coin's Ekubo pool through Ekubo's router, and reading the pool.
import type { Call } from "starknet";
import { EKUBO_ROUTER, normalizeAddress } from "./config";

export type PoolKey = { token0: string; token1: string; fee: bigint; tickSpacing: bigint; extension: string };

const MIN_SQRT_RATIO = 18446748437148339061n;
const MAX_SQRT_RATIO = 6277100250585753475930931601400621808602321654880405518632n;
const MASK = (1n << 128n) - 1n;
const u256 = (v: bigint) => ["0x" + (v & MASK).toString(16), "0x" + (v >> 128n).toString(16)];
const hex = (v: bigint) => "0x" + v.toString(16);

/** The pool a coin launched into: tokens sorted by address, the launchpad's fee tier, no extension. */
export function poolKeyOf(token: string, quote: string, fee: bigint, tickSpacing: bigint): PoolKey {
  const [token0, token1] = BigInt(token) < BigInt(quote) ? [token, quote] : [quote, token];
  return { token0: normalizeAddress(token0), token1: normalizeAddress(token1), fee, tickSpacing, extension: "0x0" };
}

/** The pool's own fee on `amount` (fee is a 0.128 fraction). */
export function poolFeeOf(amount: bigint, key: PoolKey): bigint {
  return (amount * key.fee) >> 128n;
}

/**
 * Swap exactly `amountIn` of `tokenIn` on the pool and receive at least `minOut` of `tokenOut`.
 * Ekubo's router pattern: send the input to the router, swap, take the output (fails below the
 * minimum, which undoes everything), take back any input that was not used.
 */
export function ekuboSwapCalls(key: PoolKey, tokenIn: string, tokenOut: string, amountIn: bigint, minOut: bigint): Call[] {
  const inIsToken1 = BigInt(tokenIn) === BigInt(key.token1);
  const limit = inIsToken1 ? MAX_SQRT_RATIO : MIN_SQRT_RATIO;
  return [
    { contractAddress: tokenIn, entrypoint: "transfer", calldata: [EKUBO_ROUTER, ...u256(amountIn)] },
    {
      contractAddress: EKUBO_ROUTER,
      entrypoint: "swap",
      // RouteNode { pool_key, sqrt_ratio_limit, skip_ahead }, TokenAmount { token, amount: i129 }
      calldata: [key.token0, key.token1, hex(key.fee), hex(key.tickSpacing), key.extension, ...u256(limit), "0x0", tokenIn, hex(amountIn), "0x0"],
    },
    { contractAddress: EKUBO_ROUTER, entrypoint: "clear_minimum", calldata: [tokenOut, ...u256(minOut)] },
    { contractAddress: EKUBO_ROUTER, entrypoint: "clear", calldata: [tokenIn] },
  ];
}

/**
 * Reserves that price the pool like a constant-product market at its current liquidity:
 * token0 = L / sqrtP, token1 = L * sqrtP. Exact while the price stays inside the locked position.
 */
export function virtualReserves(sqrtRatio: bigint, liquidity: bigint): { reserve0: bigint; reserve1: bigint } {
  if (sqrtRatio <= 0n || liquidity <= 0n) return { reserve0: 0n, reserve1: 0n };
  return { reserve0: (liquidity << 128n) / sqrtRatio, reserve1: (liquidity * sqrtRatio) >> 128n };
}
