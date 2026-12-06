"use client";

import { useEffect, useRef, useState } from "react";
import { useWallet } from "./Wallet";
import { balanceOf, provider } from "@/lib/chain";
import { EXPLORER, NETWORK, SOL_TOKEN, STRK } from "@/lib/config";
import { formatUnits, parseUnits } from "@/lib/format";
import { gasReserve, preferGasToken } from "@/lib/phantom";
import { bridgeBackCalls, bridgeBackFee, starkSwapCalls, starkSwapQuote, type StarkSwap } from "@/lib/solpay";
import { txError } from "@/lib/tx";
import type { Call } from "starknet";

type Source = "STRK" | "SOL";

/**
 * Send STRK (or bridged SOL) from the Solark account back to the Solana wallet as SOL.
 * One Starknet transaction: swap to bridged SOL on AVNU if needed, then hand it to the Hyperlane
 * bridge, which releases real SOL to the Solana wallet. The bridge charges its fee in STRK.
 */
export function SolCashOut() {
  const { account, address, kind, solanaAddress } = useWallet();
  const [source, setSource] = useState<Source>("STRK");
  const [amount, setAmount] = useState("");
  const [strk, setStrk] = useState<bigint | null>(null);
  const [sol, setSol] = useState<bigint | null>(null);
  const [fee, setFee] = useState<bigint | null>(null);
  const [quote, setQuote] = useState<StarkSwap | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; link: string } | null>(null);
  const seq = useRef(0);
  const active = kind === "solana" && !!address && !!solanaAddress;
  const live = NETWORK === "mainnet";
  const dec = source === "STRK" ? 18 : 9;

  let raw = 0n;
  try {
    raw = parseUnits(amount || "0", dec);
  } catch {
    /* keep 0 */
  }

  useEffect(() => {
    if (!active) return;
    balanceOf(STRK, address!).then(setStrk).catch(() => setStrk(null));
    if (!live) return;
    balanceOf(SOL_TOKEN, address!).then(setSol).catch(() => setSol(null));
    bridgeBackFee().then(setFee).catch(() => setFee(null));
  }, [active, live, address, done]);

  // STRK source: how much SOL the swap gives. SOL source with too little STRK: how much SOL must be sold to pay the bridge fee.
  const strkShort = fee !== null && strk !== null && source === "SOL" && strk < fee;
  useEffect(() => {
    setQuote(null);
    setQuoteError(null);
    if (!active || raw <= 0n || !live || fee === null) return;
    if (source === "SOL" && !strkShort) return;
    const id = ++seq.current;
    const t = setTimeout(() => {
      const ask = source === "STRK" ? starkSwapQuote(SOL_TOKEN, raw, address!, STRK) : starkSwapQuote(STRK, raw, address!);
      ask.then((q) => id === seq.current && setQuote(q)).catch((e) => id === seq.current && setQuoteError(e instanceof Error ? e.message : "No quote"));
    }, 500);
    return () => clearTimeout(t);
  }, [active, live, raw, source, strkShort, fee, address]);

  if (!active) return null;

  const bal = source === "STRK" ? strk : sol;
  // STRK pays the bridge fee and gas; bridged SOL pays its own gas
  const keep = source === "STRK" ? gasReserve(STRK) + (fee ?? 0n) : gasReserve(SOL_TOKEN);
  const max = bal !== null && bal > keep ? bal - keep : 0n;
  // SOL source, no STRK for the fee: part of the SOL (fee plus 5%) is sold for STRK first
  const feeInSol = strkShort && quote && quote.minBuyAmount > 0n ? (raw * fee! * 105n) / (quote.minBuyAmount * 100n) + 1n : 0n;
  const out = source === "STRK" ? quote?.minBuyAmount ?? null : strkShort ? (quote ? raw - feeInSol : null) : raw;
  const blocked =
    !live ? "Cashing out to SOL opens on mainnet. The testnet has no SOL bridge."
    : fee === null ? "Reading the bridge fee…"
    : bal !== null && raw > max ? (source === "STRK" ? `Leave about ${formatUnits(keep, 18, 0)} STRK for the bridge fee and the network fee.` : `Leave about ${formatUnits(keep, 9, 4)} SOL for the network fee.`)
    : out !== null && raw > 0n && out <= 0n ? "Too small: the bridge fee is larger than this amount."
    : null;

  async function run() {
    if (!account || !address || !solanaAddress || fee === null) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setStage("Preparing…");
      const freshFee = await bridgeBackFee();
      let calls: Call[];
      let sending: bigint;
      if (source === "STRK") {
        const swap = await starkSwapQuote(SOL_TOKEN, raw, address, STRK);
        sending = swap.minBuyAmount;
        calls = [...(await starkSwapCalls(swap.quoteId, address, raw, STRK)), ...(await bridgeBackCalls(solanaAddress, sending, freshFee, STRK))];
        preferGasToken(account, STRK);
      } else if ((await balanceOf(STRK, address)) >= freshFee) {
        sending = raw;
        calls = await bridgeBackCalls(solanaAddress, sending, freshFee, STRK);
        preferGasToken(account, SOL_TOKEN);
      } else {
        // sell just enough SOL for the bridge's STRK fee, with 5% room
        const probe = await starkSwapQuote(STRK, raw, address);
        const sell = (raw * freshFee * 105n) / (probe.minBuyAmount * 100n) + 1n;
        if (sell >= raw) throw new Error("Too small: the bridge fee is larger than this amount.");
        const swap = await starkSwapQuote(STRK, sell, address);
        if (swap.minBuyAmount < freshFee) throw new Error("The price moved while preparing. Nothing was sent; try again.");
        sending = raw - sell;
        calls = [...(await starkSwapCalls(swap.quoteId, address, sell)), ...(await bridgeBackCalls(solanaAddress, sending, freshFee, STRK))];
        preferGasToken(account, SOL_TOKEN);
      }
      setStage("Approve in Phantom…");
      const { transaction_hash } = await account.execute(calls);
      setStage("Sending to the bridge…");
      await provider.waitForTransaction(transaction_hash);
      setDone({ text: `${formatUnits(sending, 9, 4)} SOL is on its way to your Solana wallet. The bridge usually delivers within a few minutes.`, link: `https://explorer.hyperlane.xyz/?search=${transaction_hash}` });
      setAmount("");
    } catch (e) {
      setError(txError(e));
    } finally {
      setBusy(false);
      setStage(null);
    }
  }

  const tab = (s: Source, label: string) => (
    <button key={s} className={`rounded-md px-3 py-1 text-xs font-semibold ${source === s ? "bg-coral text-white" : "border border-line text-muted hover:text-white"}`} disabled={busy} onClick={() => { setSource(s); setAmount(""); }}>
      {label}
    </button>
  );

  return (
    <div className="card mt-4 p-5">
      <div className="flex items-center justify-between">
        <p className="font-bold" style={{ fontFamily: "var(--font-display)" }}>Cash out to SOL</p>
        <a className="num text-xs text-muted hover:text-white" href={`${EXPLORER}/contract/${address}`} target="_blank" rel="noreferrer">
          Solark balance: {bal === null ? "…" : formatUnits(bal, dec, source === "STRK" ? 2 : 4)} {source}
        </a>
      </div>
      <p className="mt-1 text-sm text-muted">Sends SOL to the Solana wallet you are connected with, from the STRK of your sales or from SOL that is waiting in your Solark account.</p>
      <div className="mt-3 flex gap-2">{tab("STRK", "From STRK")}{tab("SOL", "From SOL on Starknet")}</div>
      <div className="relative mt-3">
        <input className="input num pr-28" inputMode="decimal" placeholder="0.0" aria-label={`${source} amount`} value={amount} disabled={busy} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
        <button className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-coral disabled:opacity-40" disabled={busy || max <= 0n} onClick={() => setAmount(formatUnits(max, dec, 6).replace(/,/g, ""))}>MAX {source}</button>
      </div>
      <p className="num mt-2 text-sm text-muted">
        {raw > 0n && !blocked && out !== null && out > 0n ? `You get at least ${formatUnits(out, 9, 4)} SOL` : raw > 0n && !blocked && !quoteError ? "Getting a quote…" : ""}
        {live && fee !== null && <span className="block text-xs">Bridge fee {formatUnits(fee, 18, 2)} STRK{strkShort ? ", paid by selling a little of the SOL" : ""}. Swap by AVNU, bridge by Hyperlane.</span>}
      </p>
      {(blocked || quoteError) && <p className="mt-2 text-sm text-muted">{blocked ?? quoteError}</p>}
      <button className="btn btn-ghost mt-3 w-full" disabled={busy || raw <= 0n || out === null || out <= 0n || !!blocked} onClick={run}>
        {busy ? stage ?? "Working…" : "Cash out to SOL"}
      </button>
      {done && <p className="mt-3 text-sm text-up">{done.text} <a className="underline" href={done.link} target="_blank" rel="noreferrer">Follow it</a></p>}
      {error && <p className="mt-3 text-sm text-down">{error}</p>}
    </div>
  );
}
