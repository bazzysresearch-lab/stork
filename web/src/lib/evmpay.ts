// Server only. Paying the one-tap launcher in BNB on BNB Smart Chain (BSC).
//
// The user sends native BNB from an EVM wallet (MetaMask, Rabby, ...) to Solark's launcher EVM
// wallet, with the order id as the transaction's data. The launcher's Starknet float does the
// launch exactly as for SOL. If the launch fails, the BNB goes back to the sender.
//
// The launcher EVM key is derived on the server from LAUNCHER_STARK_KEY with its own label (the
// same way the auto-launch wallet is), so no new secret has to be made or pasted. Keep
// LAUNCHER_STARK_KEY unchanged while this wallet holds BNB. LAUNCHER_EVM_KEY overrides it.
import { createHmac } from "node:crypto";
import { createPublicClient, createWalletClient, fallback, http, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bsc, bscTestnet } from "viem/chains";
import { NETWORK } from "./config";

export type EvmChainId = "bnb";

/** BSC on mainnet; BSC testnet (chain 97) while the site runs on Starknet Sepolia. */
export const BNB_CHAIN = NETWORK === "mainnet" ? bsc : bscTestnet;

const RPCS =
  process.env.LAUNCHER_BSC_RPC?.split(",").map((s) => s.trim()).filter(Boolean) ??
  (NETWORK === "mainnet"
    ? ["https://bsc-dataseed.bnbchain.org", "https://bsc-rpc.publicnode.com", "https://bsc-dataseed1.defibit.io"]
    : ["https://data-seed-prebsc-1-s1.bnbchain.org:8545", "https://bsc-testnet-rpc.publicnode.com", "https://data-seed-prebsc-2-s1.bnbchain.org:8545"]);

const transport = fallback(RPCS.map((u) => http(u, { timeout: 10_000, retryCount: 1 })));

export function bnbEnabled(): boolean {
  return process.env.LAUNCHER_BNB === "1" && (!!process.env.LAUNCHER_EVM_KEY || !!process.env.LAUNCHER_STARK_KEY);
}

function evmKey(): Hex {
  const own = (process.env.LAUNCHER_EVM_KEY || "").trim();
  if (own) return (own.startsWith("0x") ? own : "0x" + own) as Hex;
  const seed = process.env.LAUNCHER_STARK_KEY || "";
  if (!seed) throw new Error("BNB payments are not configured");
  // secp256k1 order; an HMAC output is below it with overwhelming probability, and never 0
  const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const h = BigInt("0x" + createHmac("sha256", "solark-launcher-evm-v1").update(seed).digest("hex"));
  return ("0x" + ((h % (n - 1n)) + 1n).toString(16).padStart(64, "0")) as Hex;
}

export function evmDepositAddress(): string {
  return privateKeyToAccount(evmKey()).address;
}

let client: PublicClient | null = null;
export function bnbClient(): PublicClient {
  return (client ??= createPublicClient({ chain: BNB_CHAIN, transport }) as PublicClient);
}

// ---------------------------------------------------------------------------------------------
// price: STRK per BNB from two public sources (Pyth first, CoinGecko as backup)
// ---------------------------------------------------------------------------------------------

const PYTH_BNB = "0x2f95862b045670cd22bee3114c39763a4a08beeb663b145d283c31d7d1101c4f";
const PYTH_STRK = "0x6a182399ff70ccf3e06024898942028204125a819e519a335ffa4579e66cd870";
let cached: { at: number; usd: { bnb: number; strk: number } } | null = null;

async function pythUsd() {
  const q = `ids[]=${PYTH_BNB}&ids[]=${PYTH_STRK}&parsed=true`;
  const r = await fetch(`https://hermes.pyth.network/v2/updates/price/latest?${q}`, { cache: "no-store", signal: AbortSignal.timeout(6000) });
  const j = (await r.json()) as { parsed?: { id: string; price: { price: string; expo: number; publish_time: number } }[] };
  const read = (id: string) => {
    const p = j.parsed?.find((x) => "0x" + x.id.replace(/^0x/, "") === id);
    if (!p || Date.now() / 1000 - p.price.publish_time > 120) throw new Error("stale price");
    return Number(p.price.price) * 10 ** p.price.expo;
  };
  return { bnb: read(PYTH_BNB), strk: read(PYTH_STRK) };
}

async function geckoUsd() {
  const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=binancecoin,starknet&vs_currencies=usd", { cache: "no-store", signal: AbortSignal.timeout(6000) });
  const j = (await r.json()) as { binancecoin?: { usd?: number }; starknet?: { usd?: number } };
  if (!j.binancecoin?.usd || !j.starknet?.usd) throw new Error("no price");
  return { bnb: j.binancecoin.usd, strk: j.starknet.usd };
}

/** STRK wei for 1 BNB (1e18 wei), before any haircut. */
export async function strkPerBnb(): Promise<bigint> {
  if (!cached || Date.now() - cached.at > 20_000) {
    const usd = await pythUsd().catch(() => geckoUsd());
    if (!(usd.bnb > 0 && usd.strk > 0)) throw new Error("No price for BNB right now. Try again in a minute.");
    cached = { at: Date.now(), usd };
  }
  // 6 significant decimals of the ratio is plenty
  return (BigInt(Math.round((cached.usd.bnb / cached.usd.strk) * 1e6)) * 10n ** 18n) / 1_000_000n;
}

// ---------------------------------------------------------------------------------------------
// the payment: a plain BNB transfer to the deposit address whose data is the order id
// ---------------------------------------------------------------------------------------------

export type EvmPaid = { ok: true; wei: bigint; at: number } | { ok: false; reason: string; retry?: boolean };

/** Blocks after the payment's block before it counts (BSC makes a block about every 0.75 s). */
const CONFIRMATIONS = 3n;

export async function checkBnbPayment(hash: string, p: { payer: string; orderId: string; wei: bigint }): Promise<EvmPaid> {
  const c = bnbClient();
  const tx = await c.getTransaction({ hash: hash as Hex }).catch(() => null);
  if (!tx || tx.blockNumber == null) return { ok: false, reason: "Payment not seen on BNB Chain yet", retry: true };
  const receipt = await c.getTransactionReceipt({ hash: hash as Hex }).catch(() => null);
  if (!receipt) return { ok: false, reason: "Payment not seen on BNB Chain yet", retry: true };
  if (receipt.status !== "success") return { ok: false, reason: "The BNB payment failed, so nothing was charged" };
  const deposit = evmDepositAddress().toLowerCase();
  if (tx.to?.toLowerCase() !== deposit || tx.from.toLowerCase() !== p.payer.toLowerCase() || tx.input.toLowerCase() !== ("0x" + p.orderId).toLowerCase())
    return { ok: false, reason: "This transaction is not a payment for this launch" };
  if (tx.value < p.wei) return { ok: false, reason: "The payment was smaller than the launch price" };
  const head = await c.getBlockNumber();
  if (head < tx.blockNumber + CONFIRMATIONS) return { ok: false, reason: "Waiting for BNB Chain to confirm the payment", retry: true };
  const block = await c.getBlock({ blockNumber: tx.blockNumber });
  return { ok: true, wei: tx.value, at: Number(block.timestamp) * 1000 };
}

/** Sends BNB back (less the network fee of the refund itself). Records the hash through onSent before waiting. */
export async function refundBnb(to: string, wei: bigint, onSent?: (hash: string) => Promise<void>): Promise<string> {
  const account = privateKeyToAccount(evmKey());
  const c = bnbClient();
  const w = createWalletClient({ account, chain: BNB_CHAIN, transport });
  const gasPrice = await c.getGasPrice();
  const fee = gasPrice * 21_000n;
  const balance = await c.getBalance({ address: account.address });
  const send = (wei < balance ? wei : balance) - fee;
  if (send <= 0n) throw new Error("refund wallet empty");
  const hash = await w.sendTransaction({ to: to as Hex, value: send, gas: 21_000n, gasPrice });
  await onSent?.(hash);
  const r = await c.waitForTransactionReceipt({ hash, timeout: 45_000, pollingInterval: 1500 }).catch(() => null);
  if (r && r.status !== "success") throw new Error("refund transaction failed");
  return hash;
}

export async function bnbRefundStatus(hash: string): Promise<"ok" | "failed" | "unknown"> {
  const r = await bnbClient().getTransactionReceipt({ hash: hash as Hex }).catch(() => null);
  if (!r) return "unknown";
  return r.status === "success" ? "ok" : "failed";
}
