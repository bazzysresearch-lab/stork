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

export const provider = new RpcProvider({ nodeUrl: RPC_URL });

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

async function allEvents(keys: string[][]): Promise<{ keys: string[]; data: string[]; transaction_hash: string }[]> {
  const out: { keys: string[]; data: string[]; transaction_hash: string }[] = [];
  let continuation_token: string | undefined;
  for (let page = 0; page < 20; page++) {
    const res = await provider.getEvents({
      address: LAUNCHPAD_ADDRESS,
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

async function withCurve(l: Launched): Promise<TokenInfo> {
  const c = await launchpad().get_curve(l.address);
  return {
    address: l.address,
    name: l.name,
    symbol: l.symbol,
    meta: l.meta,
    quote: l.quote,
    quoteMeta: await quoteMeta(l.quote),
    creator: normalizeAddress(num.toBigInt(c.creator)),
    virtualQuote: l.virtualQuote,
    quoteReserve: BigInt(c.quote_reserve),
    tokenReserve: BigInt(c.token_reserve),
    realQuote: BigInt(c.real_quote),
    tokensSold: BigInt(c.tokens_sold),
    launchedAt: Number(c.launched_at),
    buyLimit: Boolean(c.buy_limit),
    launchTaxBps: Number(c.launch_tax_bps),
    launchTaxSecs: Number(c.launch_tax_secs),
    state: STATES[Number(c.state)] ?? "trading",
  };
}

export async function listTokens(): Promise<TokenInfo[]> {
  if (PREVIEW_MODE) return previewTokens();
  const events = await allEvents([[SEL_LAUNCHED]]);
  const launched = events.map(decodeLaunched).filter((l) => !HIDDEN_TOKENS.has(l.address)).reverse();
  return Promise.all(launched.map(withCurve));
}

export async function getToken(address: string): Promise<TokenInfo | null> {
  if (PREVIEW_MODE) return previewToken(address);
  const events = await allEvents([[SEL_LAUNCHED], [address]]);
  if (events.length === 0) return null;
  return withCurve(decodeLaunched(events[0]));
}

export async function getTrades(token: TokenInfo): Promise<Trade[]> {
  if (PREVIEW_MODE) return previewTrades(token);
  const events = await allEvents([[SEL_TRADE], [token.address]]);
  return events.map((e) => {
    const r = new Reader(e.data);
    const isBuy = r.felt() === 1n;
    const quoteAmount = r.u256();
    const tokenAmount = r.u256();
    const fee = r.u256();
    const quoteReserve = r.u256();
    const tokenReserve = r.u256();
    r.u256();
    const timestamp = Number(r.felt());
    return {
      token: token.address,
      trader: normalizeAddress(e.keys[2]),
      isBuy,
      quoteAmount,
      tokenAmount,
      fee,
      quoteReserve,
      tokenReserve,
      timestamp,
      txHash: e.transaction_hash,
    };
  });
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

export type PoolKey = { token0: string; token1: string; fee: bigint; tickSpacing: bigint; extension: string };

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
