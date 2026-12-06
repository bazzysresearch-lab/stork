"use client";

import { useEffect, useRef, useState } from "react";
import type { Call } from "starknet";
import { useWallet } from "./Wallet";
import { balanceOf, provider } from "@/lib/chain";
import { EXPLORER, NETWORK, SOLANA_EXPLORER_CLUSTER, SOL_TOKEN, TOTAL_SUPPLY, VIRTUAL_TOKEN_RESERVE, normalizeAddress } from "@/lib/config";
import { tokensOutForQuoteIn } from "@/lib/curve";
import { compact, formatUnits, parseUnits, toNumber } from "@/lib/format";
import { gasReserve, preferGasToken } from "@/lib/phantom";
import { bridgeFee, bridgeSol, solBalance, starkSwapCalls, starkSwapQuote } from "@/lib/solpay";
import { createTokenCalls, txError } from "@/lib/tx";
import type { LaunchpadConfig, QuoteToken } from "@/lib/types";

type Step = { label: string; state: "todo" | "doing" | "done"; link?: string };
/** bridged SOL kept in the Solark account for Starknet gas */
const GAS_KEEP = gasReserve(SOL_TOKEN) || 1_500_000n;
/** kept in the Phantom wallet for Solana's own fee and the bridge message deposit */
const SOL_FEE_ROOM = 5_000_000n;
/** extra SOL swapped for the launch fee, so a small price move on the way cannot leave it short */
const FEE_MARGIN_PCT = 5n;

function coinsFor(quote: QuoteToken, gross: bigint) {
  const net = gross - gross / 100n;
  return gross > 0n ? tokensOutForQuoteIn((quote.virtualQuote * TOTAL_SUPPLY) / VIRTUAL_TOKEN_RESERVE, TOTAL_SUPPLY, net) : 0n;
}

/**
 * Launch a coin from Phantom, paying everything in SOL.
 * 1. Phantom sends SOL over the Hyperlane bridge to the creator's own Starknet account.
 * 2. One Starknet transaction, approved in Phantom: swap SOL for the launch fee (and the first buy,
 *    in the coin's pair token), then launch. Gas is repaid from the bridged SOL.
 */
export function SolLaunch(p: {
  valid: boolean;
  quote: QuoteToken | undefined;
  cfg: LaunchpadConfig | undefined;
  maxPct: number;
  build: () => { name: string; symbol: string; metadataUri: string };
  onLaunched: (token: string | null) => void;
}) {
  const { account, address, solanaAddress, kind } = useWallet();
  const [buy, setBuy] = useState("");
  const [sol, setSol] = useState<bigint | null>(null);
  const [feeSol, setFeeSol] = useState<bigint | null>(null);
  const [bridge, setBridge] = useState<bigint | null>(null);
  const [buyQuote, setBuyQuote] = useState<bigint | null>(null);
  const [parked, setParked] = useState(0n);
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const active = kind === "solana" && !!address && !!solanaAddress;
  const buyLamports = (() => {
    try {
      return parseUnits(buy || "0", 9);
    } catch {
      return 0n;
    }
  })();
  const feeToken = p.cfg?.creationFeeToken;
  const feeAmount = p.cfg?.creationFeeAmount ?? 0n;
  const sameToken = !!feeToken && !!p.quote && BigInt(feeToken) === BigInt(p.quote.address);

  // SOL needed for the launch fee: price 1 SOL, then scale, with a margin
  useEffect(() => {
    if (!active || NETWORK !== "mainnet" || !feeToken || feeAmount === 0n) return;
    starkSwapQuote(feeToken, 1_000_000_000n, address!)
      .then((q) => setFeeSol(q.buyAmount > 0n ? (feeAmount * 1_000_000_000n * (100n + FEE_MARGIN_PCT)) / (q.buyAmount * 100n) : null))
      .catch(() => setFeeSol(null));
    solBalance(solanaAddress!).then(setSol).catch(() => setSol(null));
    balanceOf(SOL_TOKEN, address!).then(setParked).catch(() => setParked(0n));
    bridgeFee(solanaAddress!, address!, 50_000_000n).then(setBridge).catch(() => setBridge(null));
  }, [active, feeToken, feeAmount, address, solanaAddress]);

  // what the first buy turns into in the pair token
  useEffect(() => {
    setBuyQuote(null);
    if (!active || NETWORK !== "mainnet" || !p.quote || buyLamports <= 0n) return;
    const id = ++seq.current;
    const t = setTimeout(() => {
      starkSwapQuote(p.quote!.address, buyLamports, address!)
        .then((q) => id === seq.current && setBuyQuote(q.minBuyAmount))
        .catch(() => id === seq.current && setBuyQuote(null));
    }, 500);
    return () => clearTimeout(t);
  }, [active, p.quote, buyLamports, address]);

  if (!active) return null;

  const coins = p.quote && buyQuote ? coinsFor(p.quote, buyQuote) : 0n;
  const pct = (toNumber(coins) / 1_000_000_000) * 100;
  const safePct = p.maxPct * 0.97;
  const tooBig = pct > safePct;
  const total = feeSol !== null ? feeSol + buyLamports + GAS_KEEP : null;
  const short = sol !== null && total !== null && total + (bridge ?? 2_000_000n) + SOL_FEE_ROOM > sol + parked;
  const blocked =
    NETWORK !== "mainnet" ? "Launching with SOL opens on mainnet. The testnet has no SOL bridge."
    : !p.valid ? "Fill in a name and a ticker first"
    : tooBig ? `Keep the first buy under ${safePct.toFixed(2)}% of supply`
    : short ? `Not enough SOL in Phantom: this needs about ${formatUnits((total ?? 0n) + (bridge ?? 2_000_000n) + SOL_FEE_ROOM, 9, 4)} SOL`
    : feeSol === null ? "Pricing the launch fee…"
    : null;

  const mark = (i: number, state: Step["state"], link?: string, label?: string) =>
    setSteps((s) => s.map((x, j) => (j === i ? { ...x, state, link: link ?? x.link, label: label ?? x.label } : x)));

  async function swap(buyToken: string, sell: bigint): Promise<{ calls: Call[]; min: bigint }> {
    const q = await starkSwapQuote(buyToken, sell, address!);
    return { calls: await starkSwapCalls(q.quoteId, address!, sell), min: q.minBuyAmount };
  }

  async function run() {
    if (!account || !address || !solanaAddress || !p.quote || !p.cfg || !feeToken || feeSol === null) return;
    const form = p.build();
    setBusy(true);
    setError(null);
    setSteps([
      { label: "Send SOL to Starknet (approve in Phantom)", state: "doing" },
      { label: "SOL arrives in your Solark account", state: "todo" },
      { label: `Swap and launch $${form.symbol} (approve in Phantom)`, state: "todo" },
    ]);
    let delivered = false;
    try {
      const before = await balanceOf(SOL_TOKEN, address);
      // SOL already in the Solark account (e.g. from a launch that stopped halfway) is used first
      const need = feeSol + buyLamports + GAS_KEEP;
      const send = before >= need ? 0n : need - before;
      let sig = "";
      if (send > 0n) {
        sig = await bridgeSol(solanaAddress, address, send);
        mark(0, "done", `https://solscan.io/tx/${sig}${SOLANA_EXPLORER_CLUSTER}`);
      } else mark(0, "done", undefined, "Using SOL already in your Solark account");
      mark(1, "doing");
      const started = Date.now();
      let balance = before;
      while (balance < before + send) {
        const secs = Math.round((Date.now() - started) / 1000);
        if (secs > 10 * 60) throw new Error(`The SOL has not shown up on Starknet yet. It is with the Hyperlane bridge, not lost: follow it at https://explorer.hyperlane.xyz/?search=${sig}`);
        mark(1, "doing", undefined, `SOL arrives in your Solark account (${secs}s)`);
        await new Promise((r) => setTimeout(r, 2000));
        balance = await balanceOf(SOL_TOKEN, address).catch(() => before);
      }
      delivered = true;
      mark(1, "done", undefined, `${formatUnits(balance - before, 9, 4)} SOL arrived`);
      mark(2, "doing");

      const calls: Call[] = [];
      let initialBuy = 0n;
      if (sameToken) {
        const s = await swap(feeToken, feeSol + buyLamports);
        if (s.min < feeAmount) throw new Error("The SOL price moved too much to cover the launch fee. Try again");
        calls.push(...s.calls);
        initialBuy = buyLamports > 0n ? s.min - feeAmount : 0n;
      } else {
        const f = await swap(feeToken, feeSol);
        if (f.min < feeAmount) throw new Error("The SOL price moved too much to cover the launch fee. Try again");
        calls.push(...f.calls);
        if (buyLamports > 0n) {
          const b = await swap(p.quote.address, buyLamports);
          calls.push(...b.calls);
          initialBuy = b.min;
        }
      }
      const out = coinsFor(p.quote, initialBuy);
      calls.push(
        ...createTokenCalls({
          ...form,
          quote: p.quote.address,
          initialBuy,
          // the starting price snaps to the pool's nearest 2% step
          minTokensOut: (out * 94n) / 100n,
          creationFeeToken: feeToken,
          creationFeeAmount: feeAmount,
        }),
      );
      preferGasToken(account, SOL_TOKEN);
      const { transaction_hash } = await account.execute(calls);
      mark(2, "doing", `${EXPLORER}/tx/${transaction_hash}`);
      const receipt = (await provider.waitForTransaction(transaction_hash)) as unknown as { events?: { keys: string[] }[] };
      mark(2, "done");
      const launched = receipt.events?.find((e) => e.keys.length === 4);
      p.onLaunched(launched ? normalizeAddress(launched.keys[1]) : null);
    } catch (e) {
      const msg = txError(e);
      setError(delivered ? `${msg}. Your SOL is safe in your Solark account on Starknet. Press Launch with SOL again: it will use what is already there before sending more.` : msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card space-y-3 border-coral/40 p-5">
      <div className="flex items-center justify-between">
        <p className="font-bold" style={{ fontFamily: "var(--font-display)" }}>Launch with SOL</p>
        <span className="rounded-full bg-coral/10 px-2.5 py-1 text-[11px] font-bold text-coral">Phantom</span>
      </div>
      <p className="text-sm text-muted">Pay the launch fee and your first buy with SOL from Phantom. You don&apos;t need any Starknet tokens.</p>
      <div>
        <label className="label" htmlFor="sol-buy">Your first buy in SOL (optional, max {p.maxPct}% of supply)</label>
        <div className="relative">
          <input id="sol-buy" className="input num pr-16" inputMode="decimal" placeholder="0.0" value={buy} disabled={busy} onChange={(e) => setBuy(e.target.value.replace(/[^0-9.]/g, ""))} />
          <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-semibold text-muted">SOL</span>
        </div>
        {coins > 0n && <p className={`mt-1 text-sm ${tooBig ? "text-down" : "text-muted"}`}>You get about {compact(toNumber(coins))} coins ({pct.toFixed(2)}% of supply)</p>}
      </div>
      <dl className="space-y-1.5 text-sm">
        <div className="flex justify-between"><dt className="text-muted">Launch fee</dt><dd className="num">{feeSol !== null ? `≈ ${formatUnits(feeSol, 9, 4)} SOL` : "…"}</dd></div>
        <div className="flex justify-between"><dt className="text-muted">Bridge fee</dt><dd className="num">{bridge !== null ? `${formatUnits(bridge, 9, 4)} SOL` : "about 0.002 SOL"}</dd></div>
        <div className="flex justify-between font-semibold"><dt>Total from Phantom</dt><dd className="num">{total !== null ? `≈ ${formatUnits(total + (bridge ?? 2_000_000n), 9, 4)} SOL` : "…"}</dd></div>
      </dl>
      {blocked && <p className="rounded-lg border border-line p-3 text-sm text-muted">{blocked}</p>}
      <button className="btn btn-primary w-full" disabled={busy || !!blocked} onClick={run}>
        {busy ? "Working, keep this page open…" : "Launch with SOL"}
      </button>
      {steps.length > 0 && (
        <ol className="space-y-2 text-sm">
          {steps.map((s, i) => (
            <li key={i} className="flex items-center gap-3">
              <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-md text-[11px] font-bold ${s.state === "done" ? "bg-up text-ink" : s.state === "doing" ? "animate-pulse bg-coral text-white" : "border border-line text-muted"}`}>{s.state === "done" ? "✓" : i + 1}</span>
              <span className={s.state === "todo" ? "text-muted" : ""}>{s.label}</span>
              {s.link && <a className="ml-auto text-xs text-coral hover:underline" href={s.link} target="_blank" rel="noreferrer">View</a>}
            </li>
          ))}
        </ol>
      )}
      {error && <p className="rounded-lg border border-down/40 bg-down/10 p-3 text-sm text-down">{error}</p>}
      <p className="text-xs text-muted">Two approvals in Phantom: the SOL transfer, then the launch. A little SOL ({formatUnits(GAS_KEEP, 9, 4)}) stays in your Solark account for network fees. Any SOL left over after the swap stays in your account too.</p>
    </div>
  );
}
