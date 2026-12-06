// Sample data shown when no launchpad contract is configured (preview mode).
import { CURVE_SUPPLY, VIRTUAL_TOKEN_RESERVE } from "./config";
import type { LaunchpadConfig, QuoteToken, TokenInfo, Trade } from "./types";
import { tokensOutForQuoteIn } from "./curve";

const E18 = 10n ** 18n;
const now = () => Math.floor(Date.now() / 1000);

export const PREVIEW_QUOTES: QuoteToken[] = [
  { address: "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d", meta: { symbol: "STRK", name: "Starknet", decimals: 18, color: "#EC796B" }, virtualQuote: 90_000n * E18 },
  { address: "0x49d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7", meta: { symbol: "ETH", name: "Ether", decimals: 18, color: "#8C9EFF" }, virtualQuote: (17n * E18) / 10n },
  { address: "0x0a01", meta: { symbol: "USDC", name: "USD Coin", decimals: 6, color: "#5B9DFF" }, virtualQuote: 5_400n * 10n ** 6n },
  { address: "0x0a02", meta: { symbol: "WBTC", name: "Wrapped Bitcoin", decimals: 8, color: "#F7A23B" }, virtualQuote: 5_600_000n },
  { address: "0x0a03", meta: { symbol: "xSTRK", name: "Endur Staked STRK", decimals: 18, color: "#B58CFF" }, virtualQuote: 85_000n * E18 },
  { address: "0x0a04", meta: { symbol: "EKUBO", name: "Ekubo", decimals: 18, color: "#C59BFF" }, virtualQuote: 5_500n * E18 },
  { address: "0x0a05", meta: { symbol: "LORDS", name: "Lords", decimals: 18, color: "#F5D36B" }, virtualQuote: 250_000n * E18 },
  { address: "0x0a06", meta: { symbol: "USDT", name: "Tether USD", decimals: 6, color: "#3FCF9A" }, virtualQuote: 5_400n * 10n ** 6n },
];

const SAMPLES: [string, string, number, number, number, string][] = [
  // name, symbol, quote index, progress %, age minutes, description
  ["Solar Cat", "SCAT", 0, 62, 34, "The first cat to cross from Solana."],
  ["Cairo Cat", "CCAT", 0, 18, 9, "Nine lives, one proof."],
  ["Proof of Vibes", "VIBES", 1, 91, 210, "Validity rollup, valid vibes."],
  ["Ekubo Egg", "EGG", 5, 44, 77, "Paired with EKUBO. Hatches at graduation."],
  ["Satoshi's Pigeon", "PIGEON", 3, 100, 1440, "Carrier pigeon for the BTCFi era."],
  ["Lord of Memes", "LOM", 6, 7, 3, "For the realm."],
  ["Stable Arc", "SARC", 2, 29, 120, "Boring quote, exciting arc."],
  ["zkFrog", "ZKFROG", 4, 73, 300, "It knows, but it will not tell."],
];

function buildToken(i: number): TokenInfo {
  const [name, symbol, qi, progress, age, description] = SAMPLES[i];
  const q = PREVIEW_QUOTES[qi];
  const tokensSold = (CURVE_SUPPLY * BigInt(progress)) / 100n;
  const tokenReserve = VIRTUAL_TOKEN_RESERVE - tokensSold;
  const quoteReserve = (q.virtualQuote * VIRTUAL_TOKEN_RESERVE) / tokenReserve;
  return {
    address: "0x5704" + (i + 1).toString(16).padStart(4, "0"),
    name,
    symbol,
    meta: { description },
    quote: q.address,
    quoteMeta: q.meta,
    creator: "0x04c0ffee" + i.toString(16).padStart(8, "0"),
    virtualQuote: q.virtualQuote,
    quoteReserve,
    tokenReserve,
    realQuote: quoteReserve - q.virtualQuote,
    tokensSold,
    launchedAt: now() - age * 60,
    buyLimit: false,
    launchTaxBps: 0,
    launchTaxSecs: 0,
    state: "graduated",
    poolKey: { token0: "0x1", token1: "0x2", fee: 3402823669209384634633746074317682114n, tickSpacing: 19802n, extension: "0x0" },
  };
}

export function previewTokens(): TokenInfo[] {
  return SAMPLES.map((_, i) => buildToken(i));
}

export function previewToken(address: string): TokenInfo | null {
  return previewTokens().find((t) => t.address === address) ?? null;
}

/** Deterministic pseudo-random trade history that ends at the token's current reserves. */
export function previewTrades(token: TokenInfo): Trade[] {
  const steps = 40;
  let seed = Number(BigInt(token.address) % 9973n) + 7;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  let qr = token.virtualQuote;
  let tr = VIRTUAL_TOKEN_RESERVE;
  const target = token.quoteReserve - token.virtualQuote;
  const trades: Trade[] = [];
  const span = Math.max(600, now() - token.launchedAt);
  for (let i = 0; i < steps; i++) {
    const remaining = target - (qr - token.virtualQuote);
    if (remaining <= 0n) break;
    const share = i === steps - 1 ? 1 : 0.02 + rand() * 0.12;
    let qIn = BigInt(Math.floor(Number(remaining) * share));
    if (i === steps - 1 || qIn <= 0n) qIn = remaining;
    const out = tokensOutForQuoteIn(qr, tr, qIn);
    qr += qIn;
    tr -= out;
    trades.push({
      token: token.address,
      trader: "0x0" + Math.floor(rand() * 1e15).toString(16).padStart(12, "0"),
      isBuy: true,
      quoteAmount: qIn,
      tokenAmount: out,
      fee: qIn / 100n,
      quoteReserve: qr,
      tokenReserve: tr,
      timestamp: token.launchedAt + Math.floor((span * (i + 1)) / steps),
      txHash: "0x" + (i + 1).toString(16).padStart(8, "0"),
    });
  }
  return trades;
}

export const PREVIEW_CONFIG: LaunchpadConfig = {
  tradeFeeBps: 100n,
  creatorShareBps: 5000n,
  creationFeeToken: PREVIEW_QUOTES[0].address,
  creationFeeAmount: 25n * E18,
  snipeWindowSecs: 900,
  snipeMaxBuyBps: 200n,
  creatorMaxInitialBuyBps: 500n,
  launchesPaused: false,
  buysPaused: false,
  ekuboCore: "0x0",
};
