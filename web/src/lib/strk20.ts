// STRK20 protected trading through the Starknet Wallet API (0.10.4).
// The wallet holds the viewing key, builds the proof and asks the user to approve. Stork only
// describes the actions. See https://strk20.starknet.io/docs/starknet-wallet-api/private-defi
import type { RawWallet } from "@/components/Wallet";
import { EKUBO_ANONYMIZER, EKUBO_ROUTER, NETWORK, PREVIEW_MODE, STORK_ANONYMIZER } from "./config";
import type { PoolKey } from "./chain";
import type { TokenInfo } from "./types";

type Action =
  | { type: "deposit"; token: string; amount: string }
  | { type: "withdraw"; token: string; amount: string; recipient: string }
  | { type: "transfer"; token: string; amount: string; recipient: string }
  | { type: "invoke"; contract: string; calldata: string[] };

const hex = (v: bigint) => "0x" + v.toString(16);
const MASK = (1n << 128n) - 1n;
const u256 = (v: bigint) => [hex(v & MASK), hex(v >> 128n)];
const NOTE = "${openNoteIds[0]}";

/** Is protected trading available for this coin on this network at all? */
export function protectedAvailable(token: TokenInfo): boolean {
  if (PREVIEW_MODE) return token.state !== "complete";
  if (token.state === "graduated") return NETWORK === "mainnet" && EKUBO_ANONYMIZER !== "";
  return token.state === "trading" && STORK_ANONYMIZER !== "";
}

export async function protectedBalances(wallet: RawWallet, tokens: string[]): Promise<Record<string, bigint>> {
  const res = (await wallet.request({ type: "wallet_strk20Balances", params: { tokens } })) as { token: string; balance: string }[];
  const out: Record<string, bigint> = {};
  for (const t of tokens) out[t] = 0n;
  for (const e of res ?? []) {
    const key = tokens.find((t) => BigInt(t) === BigInt(e.token));
    if (key) out[key] = BigInt(e.balance);
  }
  return out;
}

async function submit(wallet: RawWallet, actions: Action[]): Promise<string> {
  const res = (await wallet.request({ type: "wallet_strk20InvokeTransaction", params: { actions } })) as { transaction_hash: string };
  return res.transaction_hash;
}

export function shield(wallet: RawWallet, token: string, amount: bigint) {
  return submit(wallet, [{ type: "deposit", token, amount: hex(amount) }]);
}

export function unshield(wallet: RawWallet, token: string, amount: bigint, recipient: string) {
  return submit(wallet, [{ type: "withdraw", token, amount: hex(amount), recipient }]);
}

/** Protected buy or sell on the bonding curve through Stork's helper. */
export function protectedCurveTrade(wallet: RawWallet, p: { user: string; token: TokenInfo; isBuy: boolean; amountIn: bigint; minOut: bigint }) {
  const inToken = p.isBuy ? p.token.quote : p.token.address;
  const outToken = p.isBuy ? p.token.address : p.token.quote;
  return submit(wallet, [
    { type: "withdraw", token: inToken, amount: hex(p.amountIn), recipient: STORK_ANONYMIZER },
    { type: "transfer", token: outToken, amount: "OPEN", recipient: p.user },
    { type: "invoke", contract: STORK_ANONYMIZER, calldata: [p.token.address, p.isBuy ? "0x1" : "0x0", hex(p.amountIn), ...u256(p.minOut), NOTE] },
  ]);
}

/** Protected swap on the coin's Ekubo pool (after graduation) through Ekubo's helper. */
export function protectedEkuboSwap(wallet: RawWallet, p: { user: string; token: TokenInfo; isBuy: boolean; amountIn: bigint; minOut: bigint; poolKey: PoolKey }) {
  const inToken = p.isBuy ? p.token.quote : p.token.address;
  const outToken = p.isBuy ? p.token.address : p.token.quote;
  const k = p.poolKey;
  const calldata = [
    EKUBO_ROUTER,
    inToken,
    outToken,
    hex(p.amountIn),
    "0x1", // one split
    hex(p.amountIn),
    "0x1", // one hop
    k.token0,
    k.token1,
    hex(k.fee),
    hex(k.tickSpacing),
    k.extension,
    "0x0", // skip_ahead
    ...u256(p.minOut),
    NOTE,
  ];
  return submit(wallet, [
    { type: "withdraw", token: inToken, amount: hex(p.amountIn), recipient: EKUBO_ANONYMIZER },
    { type: "transfer", token: outToken, amount: "OPEN", recipient: p.user },
    { type: "invoke", contract: EKUBO_ANONYMIZER, calldata },
  ]);
}

export function strk20Error(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/not supported|unsupported|unknown (request|method)|not implemented|invalid request/i.test(msg)) {
    return "This wallet does not support protected (STRK20) actions yet. Try Ready or Xverse with privacy turned on.";
  }
  if (/reject|abort|cancel/i.test(msg)) return "Cancelled in wallet";
  if (/input not fully used/i.test(msg)) return "This buy is larger than what is left on the curve. Lower the amount and try again.";
  return msg.length > 160 ? msg.slice(0, 160) + "…" : msg;
}
