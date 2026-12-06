// Pay with SOL from Phantom: quotes and status from /api/swap, and the Solana payment itself.
import { SOLANA_RPC_URL } from "./config";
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
  return BigInt(await new Connection(SOLANA_RPC_URL, "confirmed").getBalance(new PublicKey(owner)));
}

/** A plain SOL transfer, approved in Phantom. Returns the Solana signature. */
export async function sendSol(from: string, to: string, lamports: bigint): Promise<string> {
  const phantom = phantomProvider();
  if (!phantom) throw new Error("Phantom was not found in this browser");
  const { Connection, PublicKey, SystemProgram, Transaction } = await import("@solana/web3.js");
  const connection = new Connection(SOLANA_RPC_URL, "confirmed");
  const payer = new PublicKey(from);
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(to), lamports }));
  tx.feePayer = payer;
  tx.recentBlockhash = (await connection.getLatestBlockhash("confirmed")).blockhash;
  const { signature } = await phantom.signAndSendTransaction(tx);
  return signature;
}
