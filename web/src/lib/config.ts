export type Network = "mainnet" | "sepolia";

export const NETWORK: Network =
  process.env.NEXT_PUBLIC_NETWORK === "mainnet" ? "mainnet" : "sepolia";

// Public node that starknet.js itself defaults to. Set NEXT_PUBLIC_RPC_URL to a dedicated node for production.
export const RPC_URL =
  process.env.NEXT_PUBLIC_RPC_URL ||
  `https://api.zan.top/public/starknet-${NETWORK === "mainnet" ? "mainnet" : "sepolia"}/rpc/v0_10`;

export const LAUNCHPAD_ADDRESS = process.env.NEXT_PUBLIC_LAUNCHPAD_ADDRESS || "";
export const DEPLOY_BLOCK = Number(process.env.NEXT_PUBLIC_DEPLOY_BLOCK || 0);

/** No contract configured: the site runs on sample data so the design can be reviewed. */
export const PREVIEW_MODE = LAUNCHPAD_ADDRESS === "";

export const EXPLORER =
  NETWORK === "mainnet" ? "https://voyager.online" : "https://sepolia.voyager.online";

export const EKUBO_APP = "https://app.ekubo.org";

export const TOTAL_SUPPLY = 1_000_000_000n * 10n ** 18n;
export const CURVE_SUPPLY = 793_100_000n * 10n ** 18n;
export const VIRTUAL_TOKEN_RESERVE = 1_073_000_000n * 10n ** 18n;

export type QuoteMeta = { symbol: string; name: string; decimals: number; color: string };

/**
 * Display metadata for quote tokens. The on-chain registry is the source of truth for which
 * tokens are enabled; this only adds names, decimals and colors. Unknown tokens fall back to
 * on-chain symbol/decimals.
 */
const MAINNET_QUOTES: Record<string, QuoteMeta> = {
  "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d": { symbol: "STRK", name: "Starknet", decimals: 18, color: "#EC796B" },
  "0x49d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7": { symbol: "ETH", name: "Ether", decimals: 18, color: "#8C9EFF" },
};
const SEPOLIA_QUOTES: Record<string, QuoteMeta> = {
  "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d": { symbol: "STRK", name: "Starknet", decimals: 18, color: "#EC796B" },
  "0x49d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7": { symbol: "ETH", name: "Ether", decimals: 18, color: "#8C9EFF" },
};

export const KNOWN_QUOTES = NETWORK === "mainnet" ? MAINNET_QUOTES : SEPOLIA_QUOTES;

export function normalizeAddress(a: string | bigint): string {
  const n = typeof a === "bigint" ? a : BigInt(a);
  return "0x" + n.toString(16);
}

// ---- STRK20 protected trading -------------------------------------------------------------
// Addresses from https://strk20.starknet.io/docs/contract-addresses and
// https://docs.ekubo.org/reference/contracts/starknet (checked 2026-12-05).
export const PRIVACY_POOL =
  NETWORK === "mainnet"
    ? "0x040337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a"
    : "0x0254a6b2997ef52e9f830ce1f543f6b29768295e8d17e2267d672c552cfe0d91";
/** Ekubo's audited swap helper for the privacy pool. Mainnet only. */
export const EKUBO_ANONYMIZER = NETWORK === "mainnet" ? "0x029c55514b13a1198ff004ff4e52d282bf98daf4c5c0dfc0303c390ec6615c15" : "";
export const EKUBO_ROUTER =
  NETWORK === "mainnet"
    ? "0x0199741822c2dc722f6f605204f35e56dbc23bceed54818168c4c49e4fb8737e"
    : "0x0045f933adf0607292468ad1c1dedaa74d5ad166392590e72676a34d01d7b763";
/** Stork's own helper for protected trades on the bonding curve. */
export const STORK_ANONYMIZER = process.env.NEXT_PUBLIC_ANONYMIZER_ADDRESS || "";

/** Public address of the site. Used as the default website link for launched coins. */
export const SITE_URL = "https://stork.solar";
