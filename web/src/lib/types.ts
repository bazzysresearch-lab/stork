import type { QuoteMeta } from "./config";

export type TokenMeta = {
  image?: string;
  description?: string;
  twitter?: string;
  telegram?: string;
  website?: string;
};

export type CurveState = "trading" | "complete" | "graduated";

export type TokenInfo = {
  /** The coin's Ekubo pool. Set for every coin that trades on Ekubo. */
  poolKey?: import("./ekubo").PoolKey;
  address: string;
  name: string;
  symbol: string;
  meta: TokenMeta;
  quote: string;
  quoteMeta: QuoteMeta;
  creator: string;
  virtualQuote: bigint;
  quoteReserve: bigint;
  tokenReserve: bigint;
  realQuote: bigint;
  tokensSold: bigint;
  launchedAt: number;
  /** True when the launch-window buy cap applies to this coin (creator's choice at launch). */
  buyLimit: boolean;
  /** Launch tax: buys in the first launchTaxSecs after launch pay launchTaxBps instead of the trade fee. 0 = none. */
  launchTaxBps: number;
  launchTaxSecs: number;
  state: CurveState;
};

export type Trade = {
  token: string;
  trader: string;
  isBuy: boolean;
  quoteAmount: bigint;
  tokenAmount: bigint;
  fee: bigint;
  quoteReserve: bigint;
  tokenReserve: bigint;
  timestamp: number;
  txHash: string;
};

export type QuoteToken = {
  address: string;
  meta: QuoteMeta;
  virtualQuote: bigint;
};

export type LaunchpadConfig = {
  tradeFeeBps: bigint;
  creatorShareBps: bigint;
  creationFeeToken: string;
  creationFeeAmount: bigint;
  snipeWindowSecs: number;
  snipeMaxBuyBps: bigint;
  creatorMaxInitialBuyBps: bigint;
  launchesPaused: boolean;
  buysPaused: boolean;
  ekuboCore: string;
};
