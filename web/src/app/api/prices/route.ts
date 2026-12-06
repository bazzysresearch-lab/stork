import { NextResponse } from "next/server";

// USD prices for the pair tokens, keyed by symbol. Cached for a minute on the server.
const IDS: Record<string, string> = {
  STRK: "starknet",
  ETH: "ethereum",
  USDC: "usd-coin",
  USDT: "tether",
  strkBTC: "bitcoin",
  WBTC: "bitcoin",
  wstETH: "wrapped-steth",
  EKUBO: "ekubo-protocol",
  ZEC: "zcash",
};

export const revalidate = 60;

export async function GET() {
  const ids = [...new Set(Object.values(IDS))].join(",");
  const out: Record<string, number> = { USDC: 1, USDT: 1 };
  try {
    const r = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd`, { next: { revalidate: 60 } });
    if (r.ok) {
      const j = (await r.json()) as Record<string, { usd?: number }>;
      for (const [sym, id] of Object.entries(IDS)) {
        const p = j[id]?.usd;
        if (typeof p === "number" && p > 0) out[sym] = p;
      }
    }
  } catch {
    // fall through with stablecoins only; the site then shows pair-token values
  }
  return NextResponse.json(out, { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=600" } });
}
