import { CURVE_SUPPLY } from "./config";
import { spotPrice } from "./curve";
import type { TokenInfo } from "./types";

export function progressPct(t: TokenInfo): number {
  if (t.state !== "trading") return 100;
  return Math.min(100, Number((t.tokensSold * 10000n) / CURVE_SUPPLY) / 100);
}

export function price(t: TokenInfo): number {
  return spotPrice(t.quoteReserve, t.tokenReserve, t.quoteMeta.decimals);
}

/** market cap in quote units (1B supply) */
export function marketCap(t: TokenInfo): number {
  return price(t) * 1_000_000_000;
}
