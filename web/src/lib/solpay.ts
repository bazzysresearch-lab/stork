// Pay with SOL from Phantom: quotes and status from /api/swap, and the Solana payment itself.
import type { Call } from "starknet";
import { AVNU_API, SOL_TOKEN } from "./config";
import { browserSolanaRpc } from "./solrpc";
import { phantomProvider } from "./phantom";

export type SwapQuote = {
  depositAddress: string | null;
  amountIn: string;
  amountOut: string;
  minAmountOut: string;
  seconds: number | null;
  usdIn: string | null;
  usdOut: string | null;
  outDecimals: number;
  outSymbol: string;
};

export async function swapQuote(p: { direction: "in" | "out"; token: string; amount: bigint; starknetAddress: string; solanaAddress: string; dry: boolean; slippageBps?: number }): Promise<SwapQuote> {
  const res = await fetch("/api/swap", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...p, amount: p.amount.toString() }) });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Could not get a quote");
  return json as SwapQuote;
}

export type SwapStatus = { status: string; amountOut: string | null; refunded: string | null };

/** Waits until the swap service has delivered or refunded. About one to two minutes. */
export async function waitForSwap(depositAddress: string, onTick?: (status: string, secs: number) => void): Promise<SwapStatus> {
  const started = Date.now();
  for (;;) {
    const s = (await fetch(`/api/swap?deposit=${encodeURIComponent(depositAddress)}`).then((r) => r.json()).catch(() => null)) as SwapStatus | null;
    const secs = Math.round((Date.now() - started) / 1000);
    if (s) {
      if (s.status === "SUCCESS") return s;
      if (s.status === "REFUNDED") throw new Error("The swap could not be filled, and your payment was refunded to your wallet.");
      if (s.status === "FAILED") throw new Error("The swap failed. The swap service refunds failed payments to the sending wallet; check your wallet in a few minutes.");
      onTick?.(s.status, secs);
    }
    if (secs > 20 * 60) throw new Error("This is taking longer than usual. Your payment is either delivered to your Solark account or refunded to your wallet. Check your balances in a few minutes.");
    await new Promise((r) => setTimeout(r, 4000));
  }
}

export async function solBalance(owner: string): Promise<bigint> {
  const { Connection, PublicKey } = await import("@solana/web3.js");
  return BigInt(await new Connection(browserSolanaRpc(), "confirmed").getBalance(new PublicKey(owner)));
}

/**
 * Signs a simple SOL payment in Phantom and sends it through our own RPC, the way Phantom asks
 * apps to: explicit compute limits, a simulation before the popup, signTransaction (not
 * signAndSendTransaction), then submit with preflight. Phantom warns about apps whose
 * transactions it cannot predict; this keeps ours plain and predictable.
 */
async function phantomPay(from: string, build: (payer: import("@solana/web3.js").PublicKey) => import("@solana/web3.js").TransactionInstruction[]): Promise<string> {
  const phantom = phantomProvider();
  if (!phantom) throw new Error("Phantom was not found in this browser");
  const { ComputeBudgetProgram, Connection, PublicKey, Transaction } = await import("@solana/web3.js");
  const connection = new Connection(browserSolanaRpc(), "confirmed");
  const payer = new PublicKey(from);
  const tx = new Transaction()
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 40_000 }))
    .add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }))
    .add(...build(payer));
  tx.feePayer = payer;
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  const sim = await connection.simulateTransaction(tx);
  if (sim.value.err) throw new Error("This payment would fail on Solana (not enough SOL?). Nothing was sent.");
  const signed = await phantom.signTransaction(tx);
  const signature = await connection.sendRawTransaction(signed.serialize(), { skipPreflight: false, preflightCommitment: "confirmed" });
  void connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed").catch(() => undefined);
  return signature;
}

/** A plain SOL transfer, approved in Phantom. Returns the Solana signature. */
export async function sendSol(from: string, to: string, lamports: bigint): Promise<string> {
  const { PublicKey, SystemProgram } = await import("@solana/web3.js");
  return phantomPay(from, (payer) => [SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(to), lamports })]);
}

// ---------------------------------------------------------------------------------------------
// Route 2: Hyperlane carries the SOL to Starknet, AVNU swaps it there. Nobody holds the funds in
// between: the bridged SOL lands in the buyer's own Starknet account.
// ---------------------------------------------------------------------------------------------

async function solbridge(body: object) {
  const res = await fetch("/api/solbridge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || "The bridge did not answer");
  return json as { bridgeFee: string; tokenFee: string; tx?: string; versioned?: boolean };
}

/** What Hyperlane charges on top of the amount, in lamports. */
export async function bridgeFee(from: string, to: string, lamports: bigint): Promise<bigint> {
  const q = await solbridge({ from, to, lamports: lamports.toString() });
  return BigInt(q.bridgeFee) + BigInt(q.tokenFee);
}

/** Sends `lamports` of SOL to the buyer's own Starknet account over Hyperlane. Approved in Phantom. Returns the Solana signature. */
export async function bridgeSol(from: string, to: string, lamports: bigint): Promise<string> {
  const phantom = phantomProvider();
  if (!phantom) throw new Error("Phantom was not found in this browser");
  const built = await solbridge({ from, to, lamports: lamports.toString(), build: true });
  if (!built.tx) throw new Error("The bridge returned no transaction. Nothing was sent.");
  const { Transaction, VersionedTransaction } = await import("@solana/web3.js");
  const raw = Uint8Array.from(atob(built.tx), (c) => c.charCodeAt(0));
  const tx = built.versioned ? VersionedTransaction.deserialize(raw) : Transaction.from(raw);
  const { signature } = await phantom.signAndSendTransaction(tx);
  return signature;
}

export type StarkSwap = { quoteId: string; sellAmount: bigint; buyAmount: bigint; minBuyAmount: bigint };
const SWAP_SLIPPAGE = 0.01;

/** Best price for swapping bridged SOL into `buyToken` on Starknet (or `sellToken` into something else). */
export async function starkSwapQuote(buyToken: string, sellAmount: bigint, taker: string, sellToken: string = SOL_TOKEN): Promise<StarkSwap> {
  const q = new URLSearchParams({ sellTokenAddress: sellToken, buyTokenAddress: buyToken, sellAmount: "0x" + sellAmount.toString(16), takerAddress: taker });
  const res = await fetch(`${AVNU_API}/swap/v2/quotes?${q}`);
  const list = (await res.json().catch(() => null)) as { quoteId: string; sellAmount: string; buyAmount: string }[] | null;
  if (!res.ok || !Array.isArray(list) || !list.length) throw new Error("No swap route for this pair right now");
  const best = list[0];
  const buyAmount = BigInt(best.buyAmount);
  return { quoteId: best.quoteId, sellAmount: BigInt(best.sellAmount), buyAmount, minBuyAmount: (buyAmount * 99n) / 100n };
}

/** The Starknet calls that carry out a quoted swap (approve + swap). They only move the taker's own tokens. */
export async function starkSwapCalls(quoteId: string, taker: string, sellAmount: bigint, sellToken: string = SOL_TOKEN): Promise<Call[]> {
  const res = await fetch(`${AVNU_API}/swap/v2/build`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ quoteId, takerAddress: taker, slippage: SWAP_SLIPPAGE, includeApprove: true }),
  });
  const json = (await res.json().catch(() => null)) as { calls?: { contractAddress: string; entrypoint: string; calldata: string[] }[] } | null;
  if (!res.ok || !json?.calls?.length) throw new Error("The swap could not be prepared. Your funds are still in your Solark account.");
  // only two shapes are accepted: an approve on the token being sold, and one call on the swap router it approves
  const [approve, swap, ...rest] = json.calls;
  if (rest.length || !swap || approve.entrypoint !== "approve" || BigInt(approve.contractAddress) !== BigInt(sellToken) || BigInt(approve.calldata[0]) !== BigInt(swap.contractAddress) || BigInt(approve.calldata[1]) > sellAmount || BigInt(approve.calldata[2] ?? 0) !== 0n)
    throw new Error("The swap service returned unexpected steps. Nothing was signed.");
  return json.calls.map((c) => ({ contractAddress: c.contractAddress, entrypoint: c.entrypoint, calldata: c.calldata }));
}

const SOLANA_DOMAIN = 1399811149;

/** What the Hyperlane bridge charges, in STRK, to carry SOL from Starknet back to Solana. */
export async function bridgeBackFee(): Promise<bigint> {
  const { provider } = await import("./chain");
  const r = await provider.callContract({ contractAddress: SOL_TOKEN, entrypoint: "quote_gas_payment", calldata: [String(SOLANA_DOMAIN)] });
  return BigInt(r[0]) + (BigInt(r[1] ?? 0) << 128n);
}

/** Calls that send `amount` of bridged SOL from a Starknet account to `solanaAddress`. The STRK fee is pulled by the SOL token contract. */
export async function bridgeBackCalls(solanaAddress: string, amount: bigint, strkFee: bigint, strk: string): Promise<Call[]> {
  const { PublicKey } = await import("@solana/web3.js");
  const key = BigInt("0x" + Array.from(new PublicKey(solanaAddress).toBytes(), (b) => b.toString(16).padStart(2, "0")).join(""));
  const lo = (v: bigint) => "0x" + (v & ((1n << 128n) - 1n)).toString(16);
  const hi = (v: bigint) => "0x" + (v >> 128n).toString(16);
  return [
    { contractAddress: strk, entrypoint: "approve", calldata: [SOL_TOKEN, lo(strkFee), hi(strkFee)] },
    // destination, recipient, amount, fee, no hook metadata, no hook
    { contractAddress: SOL_TOKEN, entrypoint: "transfer_remote", calldata: [String(SOLANA_DOMAIN), lo(key), hi(key), lo(amount), hi(amount), lo(strkFee), hi(strkFee), "0x1", "0x1"] },
  ];
}

const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

/** A SOL transfer that carries a memo (the launch order id), approved in Phantom. Returns the Solana signature. */
export async function sendSolWithMemo(from: string, to: string, lamports: bigint, memo: string): Promise<string> {
  const { PublicKey, SystemProgram, TransactionInstruction } = await import("@solana/web3.js");
  const { Buffer } = await import("buffer");
  return phantomPay(from, (payer) => [
    SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(to), lamports }),
    new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM), keys: [{ pubkey: payer, isSigner: true, isWritable: false }], data: Buffer.from(memo, "utf8") }),
  ]);
}
