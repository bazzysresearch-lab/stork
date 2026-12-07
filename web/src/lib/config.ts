export type Network = "mainnet" | "sepolia";

export const NETWORK: Network =
  process.env.NEXT_PUBLIC_NETWORK === "mainnet" ? "mainnet" : "sepolia";

// Public node that starknet.js itself defaults to. Set NEXT_PUBLIC_RPC_URL to a dedicated node for production.
export const RPC_URL =
  process.env.NEXT_PUBLIC_RPC_URL ||
  `https://api.zan.top/public/starknet-${NETWORK === "mainnet" ? "mainnet" : "sepolia"}/rpc/v0_10`;

/**
 * Every launch includes a tiny first buy: DexScreener (and so pump.fun, which lists what
 * DexScreener lists) only picks up an Ekubo pool after its first swap.
 */
export const MIN_FIRST_BUY_LAMPORTS = 1_000_000n; // 0.001 SOL
/** About $0.05 of the pair token: 1/100,000 of the pool's starting quote reserve. */
export const minFirstBuy = (virtualQuote: bigint) => virtualQuote / 100_000n;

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
  "0x33068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb": { symbol: "USDC", name: "USD Coin", decimals: 6, color: "#2775CA" },
  "0x68f5c6a61780768455de69077e07e89787839bf8166decfbf92b645209c0fb8": { symbol: "USDT", name: "Tether USD", decimals: 6, color: "#26A17B" },
  "0x787150e306e6eae6e3f79dea881770e8bbff2c1b8eb490f969669ee945b3135": { symbol: "strkBTC", name: "strkBTC", decimals: 8, color: "#F7931A" },
  "0x3fe2b97c1fd336e750087d68b9b867997fd64a2661ff3ca5a7c771641e8e7ac": { symbol: "WBTC", name: "Wrapped BTC", decimals: 8, color: "#F09242" },
  "0x57912720381af14b0e5c87aa4718ed5e527eab60b3801ebf702ab09139e38b": { symbol: "wstETH", name: "Wrapped Staked Ether", decimals: 18, color: "#00A3FF" },
  "0x75afe6402ad5a5c20dd25e10ec3b3986acaa647b77e4ae24b0cbc9a54a27a87": { symbol: "EKUBO", name: "Ekubo Protocol", decimals: 18, color: "#B36CFF" },
  "0x5ce53b9b68fb8e9ecab9283a96d97948914733fd6ed8d9a53a276a419497841": { symbol: "ZEC", name: "Zcash (Omni Bridge)", decimals: 8, color: "#F4B728" },
};
const SEPOLIA_QUOTES: Record<string, QuoteMeta> = {
  "0x512feac6339ff7889822cb5aa2a86c848e9d392bb0e3e237c008674feed8343": { symbol: "USDC", name: "USD Coin (testnet)", decimals: 6, color: "#2775CA" },
  "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d": { symbol: "STRK", name: "Starknet", decimals: 18, color: "#EC796B" },
  "0x49d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7": { symbol: "ETH", name: "Ether", decimals: 18, color: "#8C9EFF" },
};

/**
 * $SOLARK on Starknet: Solark's own token, carried over from Solana. Solark holds the real
 * $SOLARK (pump.fun SPL token) on Solana and hands out the same amount here, 1:1. Coins can launch
 * paired with it. Empty until the Starknet token is deployed (web/scripts/solark-token.mjs).
 */
export const SOLARK_TOKEN = process.env.NEXT_PUBLIC_SOLARK_TOKEN ? "0x" + BigInt(process.env.NEXT_PUBLIC_SOLARK_TOKEN).toString(16) : "";
export const SOLARK_META: QuoteMeta = { symbol: "SOLARK", name: "Solark", decimals: 18, color: "#9D5CFF" };
/** SPL $SOLARK has 6 decimals, the Starknet token 18: one raw SPL unit is 10^12 here. */
export const SOLARK_SCALE = 10n ** 12n;
export const isSolarkPair = (quote: string | undefined | null) => !!quote && !!SOLARK_TOKEN && BigInt(quote) === BigInt(SOLARK_TOKEN);

export const KNOWN_QUOTES: Record<string, QuoteMeta> = {
  ...(NETWORK === "mainnet" ? MAINNET_QUOTES : SEPOLIA_QUOTES),
  ...(SOLARK_TOKEN ? { [SOLARK_TOKEN]: SOLARK_META } : {}),
};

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
/** Solark on X. */
export const X_URL = "https://x.com/solarkdotfun";
export const EKUBO_ROUTER =
  NETWORK === "mainnet"
    ? "0x0199741822c2dc722f6f605204f35e56dbc23bceed54818168c4c49e4fb8737e"
    : "0x0045f933adf0607292468ad1c1dedaa74d5ad166392590e72676a34d01d7b763";
/** Stork's own helper for protected trades on the bonding curve. */
export const STORK_ANONYMIZER = process.env.NEXT_PUBLIC_ANONYMIZER_ADDRESS || "";

/**
 * Coins left out of the site's lists (explore, profile, counts). They still exist on-chain and
 * their page still opens by direct link, so holders can trade. Add more, comma separated, with
 * NEXT_PUBLIC_HIDDEN_TOKENS.
 */
export const HIDDEN_TOKENS = new Set(
  [
    // mainnet: first launch, wrong X link in its metadata (creator's request, 2026-12-06)
    "0x6be415cfac3f4a142ecd7b328b523ce846ccdb1c8a5545a5020a4d376ccc1da",
    ...(process.env.NEXT_PUBLIC_HIDDEN_TOKENS || "").split(","),
  ]
    .map((a) => a.trim())
    .filter(Boolean)
    .map((a) => normalizeAddress(a)),
);

/** Earlier launchpad deployments. The site no longer lists their coins, but creators can still claim fees there. */
export const LEGACY_LAUNCHPADS: string[] =
  NETWORK === "mainnet" ? ["0x1540f750c3820c9ed295f23409a1cd15418c73afc67c246af7cb1249ee24f8b"] : [];

// ---- Solana side: Phantom as a Starknet account (StarkWare AnyStark) --------------------------
/** USDC on Starknet. Solana buyers bring USDC over Circle's CCTP and trade USDC pairs. */
export const USDC =
  NETWORK === "mainnet"
    ? "0x33068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb"
    : "0x512feac6339ff7889822cb5aa2a86c848e9d392bb0e3e237c008674feed8343";
export const STRK = "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
/**
 * A Phantom account never holds STRK for gas. A gas service pays the network and the account
 * repays it in this token inside the same transaction. "sponsored" means the site pays instead
 * (needs a funded key on the server, see /api/paymaster).
 */
export const GAS_MODE: "token" | "sponsored" = process.env.NEXT_PUBLIC_GAS_MODE === "sponsored" ? "sponsored" : "token";
export const GAS_TOKEN = normalizeAddress(process.env.NEXT_PUBLIC_GAS_TOKEN || USDC);
/** Most gas token one transaction may spend, in the token's smallest unit. */
export const GAS_TOKEN_MAX = BigInt(process.env.NEXT_PUBLIC_GAS_TOKEN_MAX || (GAS_TOKEN === normalizeAddress(USDC) ? "2000000" : "30000000000000000000"));
export const SOLANA_EXPLORER_CLUSTER = NETWORK === "mainnet" ? "" : "?cluster=devnet";
/** Solana RPC for the deposit page. The public one is rate limited; set a dedicated node for real use. */
export const SOLANA_RPC_URL = process.env.NEXT_PUBLIC_SOLANA_RPC_URL || (NETWORK === "mainnet" ? "https://api.mainnet-beta.solana.com" : "https://api.devnet.solana.com");

/** Hyperlane's SOL on Starknet (9 decimals): what SOL sent over the Hyperlane bridge arrives as. Mainnet only. */
export const SOL_TOKEN = "0x1e70aedffd376afe33cebdf51ed5365131dccb2a5b2cb36d02b785442912b9b";
/** AVNU's swap service: finds the best route between two Starknet tokens. Mainnet only. */
export const AVNU_API = "https://starknet.api.avnu.fi";

/** Solark's own token on Solana (launched on pump.fun). Platform fees buy it back. */
export const SOLARK_MINT = process.env.NEXT_PUBLIC_SOLARK_MINT || "AvBWpzKwfxkEuz8BZa8eGkE9EEZYGCEWfiKn4aoGpump";
/** The buyback bot's Solana wallet, once it runs. Empty until then. */
export const BUYBACK_WALLET = process.env.NEXT_PUBLIC_BUYBACK_WALLET || "";
/** "burn" or "keep": what happens to the bought $SOLARK. */
export const BUYBACK_MODE = process.env.NEXT_PUBLIC_BUYBACK_MODE === "keep" ? "keep" : "burn";
