"use client";

import { useEffect, useRef, useState } from "react";
import { cairo, CallData } from "starknet";
import { useWallet } from "./Wallet";
import { balanceOf, provider } from "@/lib/chain";
import { EXPLORER, NETWORK, STRK } from "@/lib/config";
import { formatUnits, parseUnits } from "@/lib/format";
import { gasReserve, preferGasToken } from "@/lib/phantom";
import { swapQuote, waitForSwap, type SwapQuote } from "@/lib/solpay";
import { txError } from "@/lib/tx";

/** Send STRK from the Solark account back to the Solana wallet as SOL. */
export function SolCashOut() {
  const { account, address, kind, solanaAddress } = useWallet();
  const [amount, setAmount] = useState("");
  const [bal, setBal] = useState<bigint | null>(null);
  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const seq = useRef(0);
  const active = kind === "solana" && !!address && !!solanaAddress;

  let raw = 0n;
  try {
    raw = parseUnits(amount || "0", 18);
  } catch {
    /* keep 0 */
  }

  useEffect(() => {
    if (!active) return;
    balanceOf(STRK, address!).then(setBal).catch(() => setBal(null));
  }, [active, address, done]);

  useEffect(() => {
    setQuote(null);
    setQuoteError(null);
    if (!active || raw <= 0n || NETWORK !== "mainnet") return;
    const id = ++seq.current;
    const t = setTimeout(() => {
      swapQuote({ direction: "out", token: STRK, amount: raw, starknetAddress: address!, solanaAddress: solanaAddress!, dry: true })
        .then((q) => id === seq.current && setQuote(q))
        .catch((e) => id === seq.current && setQuoteError(e instanceof Error ? e.message : "No quote"));
    }, 500);
    return () => clearTimeout(t);
  }, [active, raw, address, solanaAddress]);

  if (!active) return null;
  const reserve = gasReserve(STRK);
  const max = bal !== null && bal > reserve ? bal - reserve : 0n;
  const blocked = NETWORK !== "mainnet" ? "Cashing out to SOL opens on mainnet. The testnet has no SOL swap route." : bal !== null && raw > max ? `Leave about ${formatUnits(reserve, 18, 0)} STRK for the network fee.` : null;

  async function run() {
    if (!account || !address || !solanaAddress) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setStage("Getting a deposit address…");
      const real = await swapQuote({ direction: "out", token: STRK, amount: raw, starknetAddress: address, solanaAddress, dry: false });
      if (!real.depositAddress) throw new Error("The swap service gave no deposit address. Nothing was sent.");
      setStage("Approve in Phantom…");
      preferGasToken(account, STRK);
      const { transaction_hash } = await account.execute([
        { contractAddress: STRK, entrypoint: "transfer", calldata: CallData.compile({ recipient: real.depositAddress, amount: cairo.uint256(raw) }) },
      ]);
      setStage("Sending STRK…");
      await provider.waitForTransaction(transaction_hash);
      await waitForSwap(real.depositAddress, (_s, secs) => setStage(`STRK becomes SOL (${secs}s)…`));
      setDone(`About ${formatUnits(BigInt(real.amountOut), 9, 4)} SOL is in your Solana wallet.`);
      setAmount("");
    } catch (e) {
      setError(txError(e));
    } finally {
      setBusy(false);
      setStage(null);
    }
  }

  return (
    <div className="card mt-4 p-5">
      <div className="flex items-center justify-between">
        <p className="font-bold" style={{ fontFamily: "var(--font-display)" }}>Cash out to SOL</p>
        <a className="num text-xs text-muted hover:text-white" href={`${EXPLORER}/contract/${address}`} target="_blank" rel="noreferrer">Solark balance: {bal === null ? "…" : formatUnits(bal, 18, 2)} STRK</a>
      </div>
      <p className="mt-1 text-sm text-muted">Turns the STRK from your sales into SOL in the Solana wallet you are connected with.</p>
      <div className="relative mt-3">
        <input className="input num pr-28" inputMode="decimal" placeholder="0.0" aria-label="STRK amount" value={amount} disabled={busy} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
        <button className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-coral disabled:opacity-40" disabled={busy || max <= 0n} onClick={() => setAmount(formatUnits(max, 18, 6).replace(/,/g, ""))}>MAX STRK</button>
      </div>
      <p className="num mt-2 text-sm text-muted">{quote ? `You get at least ${formatUnits(BigInt(quote.minAmountOut), 9, 4)} SOL` : raw > 0n && !blocked && !quoteError ? "Getting a quote…" : ""}</p>
      {(blocked || quoteError) && <p className="mt-2 text-sm text-muted">{blocked ?? quoteError}</p>}
      <button className="btn btn-ghost mt-3 w-full" disabled={busy || raw <= 0n || !quote || !!blocked} onClick={run}>
        {busy ? stage ?? "Working…" : "Cash out to SOL"}
      </button>
      {done && <p className="mt-3 text-sm text-up">{done}</p>}
      {error && <p className="mt-3 text-sm text-down">{error}</p>}
    </div>
  );
}
