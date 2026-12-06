"use client";

import { useEffect, useRef, useState } from "react";
import { useWallet } from "./Wallet";
import { balanceOf, getToken, provider } from "@/lib/chain";
import { EXPLORER, NETWORK, SOLANA_EXPLORER_CLUSTER, SOL_TOKEN } from "@/lib/config";
import { feeOf, tokensOutForQuoteIn } from "@/lib/curve";
import { formatUnits, parseUnits } from "@/lib/format";
import { gasReserve, preferGasToken } from "@/lib/phantom";
import { bridgeFee, bridgeSol, solBalance, starkSwapCalls, starkSwapQuote, type StarkSwap } from "@/lib/solpay";
import { buyCalls, txError } from "@/lib/tx";
import type { LaunchpadConfig, TokenInfo } from "@/lib/types";

type Step = { label: string; state: "todo" | "doing" | "done"; link?: string };
const SLIPPAGE_PCT = 5n;
/** kept in the Solana wallet for Solana's own fee and the small deposit Solana takes for the bridge message */
const SOL_FEE_ROOM = 5_000_000n;
/** bridged SOL kept in the Solark account to repay Starknet gas */
const GAS_KEEP = gasReserve(SOL_TOKEN) || 1_500_000n;

function estimate(token: TokenInfo, config: LaunchpadConfig, quoteIn: bigint) {
  const net = quoteIn - feeOf(quoteIn, config.tradeFeeBps);
  return net > 0n ? tokensOutForQuoteIn(token.quoteReserve, token.tokenReserve, net) : 0n;
}

/**
 * Buy a curve coin with SOL from Phantom, whatever the coin is paired with.
 * 1. Phantom sends SOL over the Hyperlane bridge to the buyer's own Starknet account (seconds).
 * 2. One Starknet transaction, approved in Phantom, swaps that SOL to the coin's pair token (AVNU)
 *    and buys the coin. Gas is repaid from the bridged SOL. Solark never holds the funds.
 */
export function SolBuy({ token, config, onDone }: { token: TokenInfo; config: LaunchpadConfig; onDone: () => void }) {
  const { account, address, kind, solanaAddress } = useWallet();
  const [amount, setAmount] = useState("");
  const [sol, setSol] = useState<bigint | null>(null);
  const [quote, setQuote] = useState<StarkSwap | null>(null);
  const [fee, setFee] = useState<bigint | null>(null);
  /** bridged SOL already sitting in the Solark account, e.g. after a buy that stopped halfway */
  const [parked, setParked] = useState(0n);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const seq = useRef(0);

  const active = kind === "solana" && !!address && !!solanaAddress && token.state === "trading";
  const lamports = (() => {
    try {
      return parseUnits(amount || "0", 9);
    } catch {
      return 0n;
    }
  })();

  useEffect(() => {
    if (!active || NETWORK !== "mainnet") return;
    solBalance(solanaAddress!).then(setSol).catch(() => setSol(null));
    balanceOf(SOL_TOKEN, address!).then(setParked).catch(() => setParked(0n));
  }, [active, solanaAddress, address, done, error]);

  // live estimate while typing
  useEffect(() => {
    setQuote(null);
    setQuoteError(null);
    if (!active || lamports <= 0n || NETWORK !== "mainnet") return;
    const id = ++seq.current;
    const t = setTimeout(() => {
      if (lamports <= GAS_KEEP) return setQuoteError("Too small: it would not cover the network fee");
      starkSwapQuote(token.quote, lamports - GAS_KEEP, address!)
        .then((q) => id === seq.current && setQuote(q))
        .catch((e) => id === seq.current && setQuoteError(e instanceof Error ? e.message : "No quote"));
    }, 500);
    return () => clearTimeout(t);
  }, [active, lamports, token.quote, address, solanaAddress]);

  // the bridge's own fee barely moves, so one reading per wallet is enough
  useEffect(() => {
    if (!active || NETWORK !== "mainnet") return;
    bridgeFee(solanaAddress!, address!, 50_000_000n).then(setFee).catch(() => setFee(null));
  }, [active, solanaAddress, address]);

  if (!active) return null;

  const qd = token.quoteMeta.decimals;
  const sym = token.quoteMeta.symbol;
  const spendable = quote ? quote.minBuyAmount : 0n;
  const coinsOut = spendable > 0n ? estimate(token, config, spendable) : 0n;
  const taxActive = token.launchTaxBps > 0 && Date.now() / 1000 < token.launchedAt + token.launchTaxSecs;
  const limitCap = (1_000_000_000n * 10n ** 18n * config.snipeMaxBuyBps) / 10_000n;
  const overLimit = token.buyLimit && Date.now() / 1000 < token.launchedAt + config.snipeWindowSecs && coinsOut > limitCap;
  const tooMuch = sol !== null && lamports + (fee ?? 2_000_000n) + SOL_FEE_ROOM > sol;
  const blocked =
    NETWORK !== "mainnet" ? "Paying with SOL opens on mainnet. The testnet has no SOL bridge."
    : config.buysPaused ? "Buying is paused"
    : taxActive ? "This coin's launch tax is still active. Wait until it ends."
    : overLimit ? "Over this coin's launch buy limit. Lower the amount."
    : tooMuch ? "Not enough SOL in your wallet"
    : quote && spendable <= 0n ? "Too small: it would not cover the network fee"
    : null;

  const mark = (i: number, state: Step["state"], link?: string, label?: string) =>
    setSteps((s) => s.map((x, j) => (j === i ? { ...x, state, link: link ?? x.link, label: label ?? x.label } : x)));

  /** One Starknet transaction: swap `sell` of bridged SOL to the pair token, then buy the coin with it. */
  async function swapAndBuy(sell: bigint, step: number) {
    if (!account || !address) return;
    if (sell <= 0n) throw new Error("The amount that arrived does not cover the network fee");
    const swap = await starkSwapQuote(token.quote, sell, address);
    const swapCalls = await starkSwapCalls(swap.quoteId, address, sell);
    // buy with the least the swap can deliver, so the whole transaction either works or changes nothing
    const spend = swap.minBuyAmount;
    const fresh = (await getToken(token.address)) ?? token;
    const minOut = (estimate(fresh, config, spend) * (100n - SLIPPAGE_PCT)) / 100n;
    preferGasToken(account, SOL_TOKEN);
    const { transaction_hash } = await account.execute([...swapCalls, ...buyCalls(token.address, token.quote, spend, minOut)]);
    mark(step, "doing", `${EXPLORER}/tx/${transaction_hash}`);
    await provider.waitForTransaction(transaction_hash);
  }

  /** Finish a buy with SOL that already crossed (nothing more is paid on Solana). */
  async function runParked() {
    setBusy(true);
    setError(null);
    setDone(null);
    setSteps([{ label: `Swap to ${sym} and buy ${token.symbol} (approve in Phantom)`, state: "doing" }]);
    try {
      await swapAndBuy(parked - GAS_KEEP, 0);
      mark(0, "done");
      setDone(`Bought ${token.symbol} with the SOL in your Solark account.`);
      onDone();
    } catch (e) {
      setError(txError(e));
    } finally {
      setBusy(false);
    }
  }

  async function run() {
    if (!account || !address || !solanaAddress) return;
    setBusy(true);
    setError(null);
    setDone(null);
    setSteps([
      { label: "Send SOL to Starknet (approve in Phantom)", state: "doing" },
      { label: "SOL arrives in your Solark account", state: "todo" },
      { label: `Swap to ${sym} and buy ${token.symbol} (approve in Phantom)`, state: "todo" },
    ]);
    let delivered = false;
    try {
      const before = await balanceOf(SOL_TOKEN, address);
      const sig = await bridgeSol(solanaAddress, address, lamports);
      mark(0, "done", `https://solscan.io/tx/${sig}${SOLANA_EXPLORER_CLUSTER}`);
      mark(1, "doing");
      const started = Date.now();
      let balance = before;
      while (balance <= before) {
        const secs = Math.round((Date.now() - started) / 1000);
        if (secs > 10 * 60) throw new Error(`The SOL has not shown up on Starknet yet. It is with the Hyperlane bridge, not lost: follow it at https://explorer.hyperlane.xyz/?search=${sig} and come back to this page`);
        mark(1, "doing", undefined, `SOL arrives in your Solark account (${secs}s)`);
        await new Promise((r) => setTimeout(r, 2500));
        balance = await balanceOf(SOL_TOKEN, address).catch(() => before);
      }
      delivered = true;
      mark(1, "done", undefined, `${formatUnits(balance - before, 9, 4)} SOL arrived`);
      mark(2, "doing");

      // swap what arrived, but leave the gas reserve in the account
      const arrived = balance - before;
      await swapAndBuy(arrived < balance - GAS_KEEP ? arrived : balance - GAS_KEEP, 2);
      mark(2, "done");
      setDone(`Bought ${token.symbol} with ${amount} SOL.`);
      setAmount("");
      onDone();
    } catch (e) {
      const msg = txError(e);
      setError(delivered ? `${msg}. Your SOL is safe in your Solark account on Starknet. Use the button below to try the swap and buy again; nothing more is paid on Solana.` : msg);
      if (delivered) onDone();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card relative overflow-hidden p-5">
      <div className="pointer-events-none absolute -right-20 -top-20 h-48 w-48 rounded-full" style={{ background: "radial-gradient(closest-side, rgba(153,69,255,0.22), transparent)" }} />
      <div className="flex items-center justify-between">
        <p className="font-bold" style={{ fontFamily: "var(--font-display)" }}>Buy with SOL</p>
        <button className="rounded-full border border-line px-3 py-1 text-xs font-bold text-down hover:border-down" onClick={() => window.dispatchEvent(new Event("solark:sell"))}>Sell {token.symbol}</button>
      </div>
      <div className="mt-3 flex justify-between text-xs text-muted">
        <label htmlFor="sol-amount">You pay</label>
        {sol !== null && (
          <button className="num hover:text-white" onClick={() => setAmount(formatUnits(sol > SOL_FEE_ROOM ? sol - SOL_FEE_ROOM : 0n, 9, 4).replace(/,/g, ""))}>
            Balance: {formatUnits(sol, 9, 4)}
          </button>
        )}
      </div>
      <div className="relative mt-1">
        <input id="sol-amount" className="input num h-14 pr-16 text-lg" inputMode="decimal" placeholder="0.0" value={amount} disabled={busy} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
        <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-bold text-muted">SOL</span>
      </div>

      <dl className="mt-3 space-y-1.5 text-sm">
        <div className="flex justify-between"><dt className="text-muted">Swapped on Starknet (min.)</dt><dd className="num font-semibold">{quote ? `${formatUnits(quote.minBuyAmount, qd, 4)} ${sym}` : "…"}</dd></div>
        <div className="flex justify-between"><dt className="text-muted">You receive (est.)</dt><dd className="num font-semibold">{quote && coinsOut > 0n ? `${formatUnits(coinsOut, 18, 2)} ${token.symbol}` : "…"}</dd></div>
        <div className="flex justify-between"><dt className="text-muted">Time</dt><dd className="num">under a minute</dd></div>
        <div className="flex justify-between"><dt className="text-muted">Bridge fee</dt><dd className="num">{fee !== null ? `${formatUnits(fee, 9, 4)} SOL` : "about 0.002 SOL"}</dd></div>
      </dl>

      {(blocked || quoteError) && lamports > 0n && <p className="mt-3 rounded-lg border border-line p-3 text-sm text-muted">{blocked ?? quoteError}</p>}
      {NETWORK !== "mainnet" && lamports <= 0n && <p className="mt-3 rounded-lg border border-line p-3 text-sm text-muted">Paying with SOL opens on mainnet. On this testnet, use test USDC from the Deposit page.</p>}

      <button className="btn btn-primary mt-4 w-full" disabled={busy || lamports <= 0n || !quote || !!blocked} onClick={run}>
        {busy ? "Working, keep this page open…" : "Buy with SOL"}
      </button>

      {parked > GAS_KEEP * 2n && !busy && !blocked && (
        <button className="btn mt-2 w-full border border-line" onClick={runParked}>
          Buy with the {formatUnits(parked - GAS_KEEP, 9, 4)} SOL already in your Solark account
        </button>
      )}

      {steps.length > 0 && (
        <ol className="mt-4 space-y-2 text-sm">
          {steps.map((s, i) => (
            <li key={i} className="flex items-center gap-3">
              <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-md text-[11px] font-bold ${s.state === "done" ? "bg-up text-ink" : s.state === "doing" ? "animate-pulse bg-coral text-ink" : "border border-line text-muted"}`}>
                {s.state === "done" ? "✓" : i + 1}
              </span>
              <span className={s.state === "todo" ? "text-muted" : ""}>{s.label}</span>
              {s.link && <a className="ml-auto text-xs text-coral hover:underline" href={s.link} target="_blank" rel="noreferrer">View</a>}
            </li>
          ))}
        </ol>
      )}
      {done && <p className="mt-3 text-sm text-up">{done}</p>}
      {error && <p className="mt-3 rounded-lg border border-down/40 bg-down/10 p-3 text-sm text-down">{error}</p>}
      <p className="mt-3 text-xs text-muted">Two approvals in Phantom. The price can move while the SOL crosses; the buy allows {String(SLIPPAGE_PCT)}% and otherwise leaves the SOL in your Solark account. Bridge by Hyperlane, swap by AVNU (0.1% fee). About {formatUnits(GAS_KEEP, 9, 4)} SOL stays in your Solark account for network fees.</p>
    </div>
  );
}
