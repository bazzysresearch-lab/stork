import { Contract, RpcProvider, byteArray, hash, num } from "starknet";
import launchpadAbi from "@/abi/StorkLaunchpad.json";
import {
  DEPLOY_BLOCK,
  KNOWN_QUOTES,
  LEGACY_LAUNCHPADS,
  LAUNCHPAD_ADDRESS,
  PREVIEW_MODE,
  RPC_URL,
  normalizeAddress,
  type QuoteMeta,
  HIDDEN_TOKENS,
} from "./config";
import { PREVIEW_CONFIG, PREVIEW_QUOTES, previewToken, previewTokens, previewTrades } from "./preview";
import type { CurveState, LaunchpadConfig, QuoteToken, TokenInfo, TokenMeta, Trade } from "./types";
import { poolKeyOf, virtualReserves, type PoolKey } from "./ekubo";
import { patientFetch } from "./patientFetch";

export type { PoolKey };

export const provider = new RpcProvider({ nodeUrl: RPC_URL, baseFetch: patientFetch });

export { launchpadAbi };

export const ERC20_ABI = [
  { type: "function", name: "balance_of", inputs: [{ name: "account", type: "core::starknet::contract_address::ContractAddress" }], outputs: [{ type: "core::integer::u256" }], state_mutability: "view" },
  { type: "function", name: "allowance", inputs: [{ name: "owner", type: "core::starknet::contract_address::ContractAddress" }, { name: "spender", type: "core::starknet::contract_address::ContractAddress" }], outputs: [{ type: "core::integer::u256" }], state_mutability: "view" },
  { type: "function", name: "decimals", inputs: [], outputs: [{ type: "core::integer::u8" }], state_mutability: "view" },
  { type: "function", name: "symbol", inputs: [], outputs: [{ type: "core::byte_array::ByteArray" }], state_mutability: "view" },
] as const;

function launchpad() {
  return new Contract({ abi: launchpadAbi as never, address: LAUNCHPAD_ADDRESS, providerOrAccount: provider });
}

const SEL_LAUNCHED = hash.getSelectorFromName("TokenLaunched");
const SEL_TRADE = hash.getSelectorFromName("Trade");

/** Cursor over a flat felt array, for decoding event data. */
class Reader {
  i = 0;
  constructor(private d: string[]) {}
  felt(): bigint {
    return BigInt(this.d[this.i++]);
  }
  u256(): bigint {
    const low = this.felt();
    const high = this.felt();
    return low + (high << 128n);
  }
  bytes(): string {
    const len = Number(this.felt());
    const data: string[] = [];
    for (let k = 0; k < len; k++) data.push(this.d[this.i++]);
    const pending_word = this.d[this.i++];
    const pending_word_len = Number(this.felt());
    return byteArray.stringFromByteArray({ data, pending_word, pending_word_len });
  }
}

export function parseMeta(uri: string): TokenMeta {
  if (!uri) return {};
  try {
    if (uri.trim().startsWith("{")) {
      const j = JSON.parse(uri);
      return {
        image: safeUrl(j.image),
        description: typeof j.description === "string" ? j.description.slice(0, 500) : undefined,
        twitter: safeUrl(j.twitter),
        telegram: safeUrl(j.telegram),
        website: safeUrl(j.website),
      };
    }
  } catch {
    /* not JSON */
  }
  return { image: safeUrl(uri) };
}

/** Only https (or ipfs, rewritten to a gateway) links are ever rendered. */
export function safeUrl(u: unknown): string | undefined {
  if (typeof u !== "string" || !u) return undefined;
  if (u.startsWith("ipfs://")) return "https://ipfs.io/ipfs/" + u.slice(7);
  try {
    const parsed = new URL(u);
    return parsed.protocol === "https:" ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

const quoteMetaCache = new Map<string, QuoteMeta>();

async function quoteMeta(address: string): Promise<QuoteMeta> {
  const key = normalizeAddress(address);
  const known = KNOWN_QUOTES[key];
  if (known) return known;
  const cached = quoteMetaCache.get(key);
  if (cached) return cached;
  let meta: QuoteMeta = { symbol: "TOKEN", name: "Token", decimals: 18, color: "#9aa0ff" };
  try {
    const c = new Contract({ abi: ERC20_ABI as never, address: key, providerOrAccount: provider });
    const [symbol, decimals] = await Promise.all([c.symbol(), c.decimals()]);
    meta = { symbol: String(symbol), name: String(symbol), decimals: Number(decimals), color: "#9aa0ff" };
  } catch {
    /* keep fallback */
  }
  quoteMetaCache.set(key, meta);
  return meta;
}

const STATES: Record<number, CurveState> = { 1: "trading", 2: "complete", 3: "graduated" };

type RawEvent = { keys: string[]; data: string[]; transaction_hash: string; block_number?: number };

async function allEvents(keys: string[][], address: string = LAUNCHPAD_ADDRESS): Promise<RawEvent[]> {
  const out: RawEvent[] = [];
  let continuation_token: string | undefined;
  for (let page = 0; page < 20; page++) {
    const res = await provider.getEvents({
      address,
      from_block: { block_number: DEPLOY_BLOCK },
      to_block: "latest" as never,
      keys,
      chunk_size: 500,
      continuation_token,
    });
    out.push(...(res.events as never[]));
    continuation_token = res.continuation_token;
    if (!continuation_token) break;
  }
  return out;
}

type Launched = { address: string; creator: string; quote: string; name: string; symbol: string; meta: TokenMeta; virtualQuote: bigint; timestamp: number };

function decodeLaunched(e: { keys: string[]; data: string[] }): Launched {
  const r = new Reader(e.data);
  const name = r.bytes();
  const symbol = r.bytes();
  const uri = r.bytes();
  const virtualQuote = r.u256();
  r.u256();
  const timestamp = Number(r.felt());
  return {
    address: normalizeAddress(e.keys[1]),
    creator: normalizeAddress(e.keys[2]),
    quote: normalizeAddress(e.keys[3]),
    name,
    symbol,
    meta: parseMeta(uri),
    virtualQuote,
    timestamp,
  };
}

let corePromise: Promise<string> | null = null;
function ekuboCore(): Promise<string> {
  corePromise ??= getConfig().then((c) => c.ekuboCore);
  return corePromise;
}

/** Pool price (sqrt, 64.128) and in-range liquidity, straight from Ekubo's core. */
export async function getPoolState(key: PoolKey): Promise<{ sqrtRatio: bigint; liquidity: bigint }> {
  const core = await ekuboCore();
  const calldata = [key.token0, key.token1, key.fee.toString(), key.tickSpacing.toString(), key.extension];
  const [price, liq] = await Promise.all([
    provider.callContract({ contractAddress: core, entrypoint: "get_pool_price", calldata }),
    provider.callContract({ contractAddress: core, entrypoint: "get_pool_liquidity", calldata }),
  ]);
  return { sqrtRatio: BigInt(price[0]) + (BigInt(price[1]) << 128n), liquidity: BigInt(liq[0]) };
}

async function withCurve(l: Launched): Promise<TokenInfo> {
  const c = await launchpad().get_curve(l.address);
  const state = STATES[Number(c.state)] ?? "trading";
  let quoteReserve = BigInt(c.quote_reserve);
  let tokenReserve = BigInt(c.token_reserve);
  let poolKey: PoolKey | undefined;
  if (state === "graduated") {
    // the coin trades on Ekubo: price it from the pool, as constant-product reserves at its liquidity
    poolKey = poolKeyOf(l.address, l.quote, BigInt(c.pool_fee), BigInt(c.pool_tick_spacing));
    try {
      const st = await getPoolState(poolKey);
      const v = virtualReserves(st.sqrtRatio, st.liquidity);
      if (v.reserve0 > 0n && v.reserve1 > 0n) {
        const tokenIs0 = BigInt(poolKey.token0) === BigInt(l.address);
        tokenReserve = tokenIs0 ? v.reserve0 : v.reserve1;
        quoteReserve = tokenIs0 ? v.reserve1 : v.reserve0;
      }
    } catch {
      /* keep the launch price */
    }
  }
  return {
    poolKey,
    address: l.address,
    name: l.name,
    symbol: l.symbol,
    meta: l.meta,
    quote: l.quote,
    quoteMeta: await quoteMeta(l.quote),
    creator: normalizeAddress(num.toBigInt(c.creator)),
    virtualQuote: l.virtualQuote,
    quoteReserve,
    tokenReserve,
    realQuote: BigInt(c.real_quote),
    tokensSold: BigInt(c.tokens_sold),
    launchedAt: Number(c.launched_at),
    buyLimit: Boolean(c.buy_limit),
    launchTaxBps: Number(c.launch_tax_bps),
    launchTaxSecs: Number(c.launch_tax_secs),
    state,
  };
}

/** Runs `fn` over `items`, at most `limit` at a time, so a long coin list does not flood the node. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

// In the browser, coin data comes from /api/coins: one server read shared by every visitor (cached at the edge).
const inBrowser = typeof window !== "undefined";
const bigReviver = (_k: string, v: unknown) => (v && typeof v === "object" && "$b" in (v as object) ? BigInt((v as { $b: string }).$b) : v);
async function fromApi<T>(path: string): Promise<T> {
  const r = await fetch(path);
  const text = await r.text();
  if (!r.ok) throw new Error("The Starknet network is busy. Retrying in a few seconds.");
  return JSON.parse(text, bigReviver) as T;
}

export async function listTokens(): Promise<TokenInfo[]> {
  if (PREVIEW_MODE) return previewTokens();
  if (inBrowser) return fromApi<TokenInfo[]>("/api/coins");
  return listTokensDirect();
}

export async function listTokensDirect(): Promise<TokenInfo[]> {
  const events = await allEvents([[SEL_LAUNCHED]]);
  const launched = events.map(decodeLaunched).filter((l) => !HIDDEN_TOKENS.has(l.address)).reverse();
  return mapLimit(launched, 4, withCurve);
}

export async function getToken(address: string): Promise<TokenInfo | null> {
  if (PREVIEW_MODE) return previewToken(address);
  if (inBrowser) return fromApi<TokenInfo | null>(`/api/coins?address=${encodeURIComponent(address)}`);
  return getTokenDirect(address);
}

export async function getTokenDirect(address: string): Promise<TokenInfo | null> {
  const events = await allEvents([[SEL_LAUNCHED], [address]]);
  if (events.length === 0) return null;
  return withCurve(decodeLaunched(events[0]));
}

const SEL_TRANSFER = hash.getSelectorFromName("Transfer");

/**
 * Trades of a coin on its Ekubo pool, rebuilt from the coin's own Transfer events: every buy
 * moves tokens out of Ekubo's core and every sell moves them in. With the locked position as the
 * pool's liquidity, tokens-in-pool gives the price (constant product at liquidity L), so each
 * trade's price and quote amount follow without reading Ekubo's own events.
 * Times are estimated from block numbers.
 */
export async function getTrades(token: TokenInfo): Promise<Trade[]> {
  if (PREVIEW_MODE) return previewTrades(token);
  if (!token.poolKey) return [];
  if (inBrowser) return fromApi<Trade[]>(`/api/trades?address=${encodeURIComponent(token.address)}`);
  return getTradesDirect(token);
}

const blockTimes = new Map<number, number>();
/** Real block timestamps (server only, cached forever: blocks never change). */
async function timesOf(blocks: number[]): Promise<Map<number, number>> {
  const missing = [...new Set(blocks)].filter((b) => !blockTimes.has(b));
  await mapLimit(missing.slice(-300), 6, async (b) => {
    try {
      const blk = (await provider.getBlockWithTxHashes(b)) as { timestamp: number };
      blockTimes.set(b, Number(blk.timestamp));
    } catch {
      /* fall back to the estimate */
    }
  });
  return blockTimes;
}

export async function getTradesDirect(token: TokenInfo): Promise<Trade[]> {
  if (!token.poolKey) return [];
  const core = BigInt(await ekuboCore());
  const lp = BigInt(LAUNCHPAD_ADDRESS);
  const [events, st, latest] = await Promise.all([
    allEvents([[SEL_TRANSFER]], token.address),
    getPoolState(token.poolKey),
    provider.getBlock("latest") as Promise<{ block_number: number; timestamp: number }>,
  ]);
  const k = st.liquidity * st.liquidity; // tokenReserve * quoteReserve
  if (k === 0n) return [];
  const fee = token.poolKey.fee;
  type T = { from: bigint; to: bigint; amount: bigint; tx: string; block: number };
  const transfers: T[] = events
    .filter((e) => e.keys.length >= 3)
    .map((e) => ({ from: BigInt(e.keys[1]), to: BigInt(e.keys[2]), amount: BigInt(e.data[0]) + (BigInt(e.data[1] ?? 0) << 128n), tx: e.transaction_hash, block: e.block_number ?? 0 }));
  const firstBlock = transfers.find((t) => t.to === core)?.block ?? latest.block_number;
  const span = Math.max(1, latest.block_number - firstBlock);
  const known = inBrowser ? new Map<number, number>() : await timesOf(transfers.map((t) => t.block));
  const timeOf = (block: number) => known.get(block) ?? Math.round(token.launchedAt + ((latest.timestamp - token.launchedAt) * Math.max(0, block - firstBlock)) / span);

  const byTx = new Map<string, T[]>();
  for (const t of transfers) byTx.set(t.tx, [...(byTx.get(t.tx) ?? []), t]);
  const out: Trade[] = [];
  let reserve = 0n; // tokens in the pool's liquidity
  for (const [tx, list] of byTx) {
    const into = list.filter((t) => t.to === core).reduce((a, t) => a + t.amount, 0n);
    // fees the launchpad collects come out of the core too, but they are not trades
    const outOf = list.filter((t) => t.from === core && t.to !== lp).reduce((a, t) => a + t.amount, 0n);
    if (reserve === 0n) {
      // the launch: the supply goes in, less what the creator bought in the same transaction
      reserve = into - outOf;
      continue;
    }
    if (into === outOf) continue;
    const isBuy = outOf > into;
    const tokenAmount = isBuy ? outOf - into : into - outOf;
    const before = reserve;
    reserve = isBuy ? reserve - tokenAmount : reserve + tokenAmount - ((tokenAmount * fee) >> 128n);
    if (reserve <= 0n) break;
    const quoteMove = isBuy ? k / reserve - k / before : k / before - k / reserve;
    // a buyer pays the pool fee on top; a seller's fee was taken in tokens above
    const quoteAmount = isBuy ? (quoteMove << 128n) / ((1n << 128n) - fee) : quoteMove;
    const who = isBuy ? list.filter((t) => t.from !== core).at(-1)?.to ?? list.at(-1)!.to : list.find((t) => t.from !== core && t.to !== core)?.from ?? list[0].from;
    out.push({
      token: token.address,
      trader: normalizeAddress(who),
      isBuy,
      quoteAmount,
      tokenAmount,
      fee: isBuy ? quoteAmount - quoteMove : (quoteMove * fee) >> 128n,
      quoteReserve: k / reserve,
      tokenReserve: reserve,
      timestamp: timeOf(list[0].block),
      txHash: tx,
    });
  }
  return out;
}

export async function getQuoteTokens(): Promise<QuoteToken[]> {
  if (PREVIEW_MODE) return PREVIEW_QUOTES;
  const lp = launchpad();
  const addresses: bigint[] = await lp.get_quote_tokens();
  return Promise.all(
    addresses.map(async (a) => {
      const address = normalizeAddress(a);
      const cfg = await lp.get_quote_config(address);
      return { address, meta: await quoteMeta(address), virtualQuote: BigInt(cfg.virtual_quote_reserve) };
    }),
  );
}

export async function getConfig(): Promise<LaunchpadConfig> {
  if (PREVIEW_MODE) return PREVIEW_CONFIG;
  const c = await launchpad().get_config();
  return {
    tradeFeeBps: BigInt(c.trade_fee_bps),
    creatorShareBps: BigInt(c.creator_share_bps),
    creationFeeToken: normalizeAddress(num.toBigInt(c.creation_fee_token)),
    creationFeeAmount: BigInt(c.creation_fee_amount),
    snipeWindowSecs: Number(c.snipe_window_secs),
    snipeMaxBuyBps: BigInt(c.snipe_max_buy_bps),
    creatorMaxInitialBuyBps: BigInt(c.creator_max_initial_buy_bps),
    launchesPaused: Boolean(c.launches_paused),
    buysPaused: Boolean(c.buys_paused),
    ekuboCore: normalizeAddress(num.toBigInt(c.ekubo_core)),
  };
}

export async function balanceOf(token: string, owner: string): Promise<bigint> {
  if (PREVIEW_MODE) return 0n;
  const c = new Contract({ abi: ERC20_ABI as never, address: token, providerOrAccount: provider });
  return BigInt(await c.balance_of(owner));
}

export async function creatorFees(creator: string, feeToken: string): Promise<bigint> {
  if (PREVIEW_MODE) return 0n;
  return BigInt(await launchpad().get_creator_fees(creator, feeToken));
}

/** Creator fees still owed on earlier launchpad deployments, per pair token. */
export async function legacyCreatorFees(creator: string): Promise<{ launchpad: string; token: string; symbol: string; decimals: number; amount: bigint }[]> {
  if (PREVIEW_MODE) return [];
  const out: { launchpad: string; token: string; symbol: string; decimals: number; amount: bigint }[] = [];
  for (const lp of LEGACY_LAUNCHPADS) {
    const c = new Contract({ abi: launchpadAbi as never, address: lp, providerOrAccount: provider });
    await Promise.all(
      Object.entries(KNOWN_QUOTES).map(async ([token, m]) => {
        try {
          const amount = BigInt(await c.get_creator_fees(creator, token));
          if (amount > 0n) out.push({ launchpad: lp, token, symbol: m.symbol, decimals: m.decimals, amount });
        } catch {
          /* token not known to that launchpad */
        }
      }),
    );
  }
  return out;
}

export async function getPoolKey(token: string): Promise<PoolKey> {
  const k = await launchpad().get_pool_key(token);
  return {
    token0: normalizeAddress(num.toBigInt(k.token0)),
    token1: normalizeAddress(num.toBigInt(k.token1)),
    fee: BigInt(k.fee),
    tickSpacing: BigInt(k.tick_spacing),
    extension: normalizeAddress(num.toBigInt(k.extension)),
  };
}

/** Ekubo pool price as token1 per token0, scaled by 2^128. */
export async function getPoolPriceX128(core: string, key: PoolKey): Promise<bigint> {
  const res = await provider.callContract({
    contractAddress: core,
    entrypoint: "get_pool_price",
    calldata: [key.token0, key.token1, key.fee.toString(), key.tickSpacing.toString(), key.extension],
  });
  const sqrt = BigInt(res[0]) + (BigInt(res[1]) << 128n);
  return (sqrt * sqrt) >> 128n;
}
