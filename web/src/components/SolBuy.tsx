"use client";

import { useEffect, useRef, useState } from "react";
import { useWallet } from "./Wallet";
import { balanceOf, getToken, provider } from "@/lib/chain";
import { EXPLORER, NETWORK, SOLANA_EXPLORER_CLUSTER } from "@/lib/config";
import { feeOf, tokensOutForQuoteIn } from "@/lib/curve";
import { formatUnits, parseUnits } from "@/lib/format";
import { gasReserve, preferGasToken } from "@/lib/phantom";
import { sendSol, solBalance, swapQuote, waitForSwap, type SwapQuote } from "@/lib/solpay";
import { buyCalls, txError } from "@/lib/tx";
import type { LaunchpadConfig, TokenInfo } from "@/lib/types";

type Step = { label: string; state: "todo" | "doing" | "done"; link?: string };
const SLIPPAGE_PCT = 5n;
/** kept in the Solana wallet for Solana's own fee */
const SOL_FEE_ROOM = 2_000_000n;

function estimate(token: TokenInfo, config: LaunchpadConfig, quoteIn: bigint) {
  const net = quoteIn - feeOf(quoteIn, config.tradeFeeBps);
  return net > 0n ? tokensOutForQuoteIn(token.quoteReserve, token.tokenReserve, net) : 0n;
}

/**
 * Buy a curve coin with SOL from Phantom, whatever the coin is paired with.
 * 1. Phantom pays SOL to a one-time deposit address of the swap service.
 * 2. The service delivers the coin's pair token to the buyer's own Starknet account.
 * 3. The buyer approves the buy in Phantom; gas comes out of the delivered funds.
 */
export function SolBuy({ token, config, onDone }: { token: TokenInfo; config: LaunchpadConfig; onDone: () => void }) {
  const { account, address, kind, solanaAddress } = useWallet();
  const [amount, setAmount] = useState("");
  const [sol, setSol] = useState<bigint | null>(null);
  const [quote, setQuote] = useState<SwapQuote | null>(null);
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
  }, [active, solanaAddress, done]);

  // live estimate while typing
  useEffect(() => {
    setQuote(null);
    setQuoteError(null);
    if (!active || lamports <= 0n || NETWORK !== "mainnet") return;
    const id = ++seq.current;
    const t = setTimeout(() => {
      swapQuote({ direction: "in", token: token.quote, amount: lamports, starknetAddress: address!, solanaAddress: solanaAddress!, dry: true })
        .then((q) => id === seq.current && setQuote(q))
        .catch((e) => id === seq.current && setQuoteError(e instanceof Error ? e.message : "No quote"));
    }, 500);
    return () => clearTimeout(t);
  }, [active, lamports, token.quote, address, solanaAddress]);

  if (!active) return null;

  const qd = token.quoteMeta.decimals;
  const sym = token.quoteMeta.symbol;
  const reserve = gasReserve(token.quote);
  const spendable = quote ? BigInt(quote.minAmountOut) - reserve : 0n;
  const coinsOut = spendable > 0n ? estimate(token, config, spendable) : 0n;
  const taxActive = token.launchTaxBps > 0 && Date.now() / 1000 < token.launchedAt + token.launchTaxSecs;
  const limitCap = (1_000_000_000n * 10n ** 18n * config.snipeMaxBuyBps) / 10_000n;
  const overLimit = token.buyLimit && Date.now() / 1000 < token.launchedAt + config.snipeWindowSecs && coinsOut > limitCap;
  const tooMuch = sol !== null && lamports + SOL_FEE_ROOM > sol;
  const blocked =
    NETWORK !== "mainnet" ? "Paying with SOL opens on mainnet. The testnet has no SOL swap route."
    : config.buysPaused ? "Buying is paused"
    : taxActive ? "This coin's launch tax is still active. Wait until it ends."
    : overLimit ? "Over this coin's launch buy limit. Lower the amount."
    : tooMuch ? "Not enough SOL in your wallet"
    : quote && spendable <= 0n ? "Too small: it would not cover the network fee"
    : null;

  const mark = (i: number, state: Step["state"], link?: string, label?: string) =>
    setSteps((s) => s.map((x, j) => (j === i ? { ...x, state, link: link ?? x.link, label: label ?? x.label } : x)));

  async function run() {
    if (!account || !address || !solanaAddress) return;
    setBusy(true);
    setError(null);
    setDone(null);
    setSteps([
      { label: "Pay SOL (approve in Phantom)", state: "doing" },
      { label: `SOL becomes ${sym} in your Solark account`, state: "todo" },
      { label: `Buy ${token.symbol} (approve in Phantom)`, state: "todo" },
    ]);
    let delivered = false;
    try {
      const before = await balanceOf(token.quote, address);
      const real = await swapQuote({ direction: "in", token: token.quote, amount: lamports, starknetAddress: address, solanaAddress, dry: false });
      if (!real.depositAddress) throw new Error("The swap service gave no deposit address. Nothing was sent.");
      const sig = await sendSol(solanaAddress, real.depositAddress, lamports);
      mark(0, "done", `https://solscan.io/tx/${sig}${SOLANA_EXPLORER_CLUSTER}`);
      mark(1, "doing");
      await waitForSwap(real.depositAddress, (_s, secs) => mark(1, "doing", undefined, `SOL becomes ${sym} in your Solark account (${secs}s)`));
      // the service reports success slightly before every node sees the transfer
      let balance = before;
      for (let i = 0; i < 20 && balance <= before; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        balance = await balanceOf(token.quote, address).catch(() => before);
      }
      if (balance <= before) throw new Error(`The swap finished but the ${sym} is not visible yet. Refresh in a minute and buy from your balance below.`);
      delivered = true;
      mark(1, "done", undefined, `${formatUnits(balance - before, qd, 4)} ${sym} arrived`);
      mark(2, "doing");

      // spend what arrived, but leave the gas reserve in the account
      const arrived = balance - before;
      const spend = arrived < balance - reserve ? arrived : balance - reserve;
      if (spend <= 0n) throw new Error("The amount that arrived does not cover the network fee.");
      const fresh = (await getToken(token.address)) ?? token;
      const minOut = (estimate(fresh, config, spend) * (100n - SLIPPAGE_PCT)) / 100n;
      preferGasToken(account, token.quote);
      const { transaction_hash } = await account.execute(buyCalls(token.address, token.quote, spend, minOut));
      mark(2, "doing", `${EXPLORER}/tx/${transaction_hash}`);
      await provider.waitForTransaction(transaction_hash);
      mark(2, "done");
      setDone(`Bought ${token.symbol} with ${amount} SOL.`);
      setAmount("");
      onDone();
    } catch (e) {
      const msg = txError(e);
      setError(delivered ? `${msg}. Your ${sym} is safe in your Solark account: buy with it below, or send it back to SOL from the Deposit page.` : msg);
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
        <span className="eyebrow">from Phantom</span>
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
        <div className="flex justify-between"><dt className="text-muted">Arrives on Starknet (min.)</dt><dd className="num font-semibold">{quote ? `${formatUnits(BigInt(quote.minAmountOut), qd, 4)} ${sym}` : "…"}</dd></div>
        <div className="flex justify-between"><dt className="text-muted">You receive (est.)</dt><dd className="num font-semibold">{quote && coinsOut > 0n ? `${formatUnits(coinsOut, 18, 2)} ${token.symbol}` : "…"}</dd></div>
        <div className="flex justify-between"><dt className="text-muted">Time</dt><dd className="num">{quote?.seconds ? `about ${Math.max(1, Math.round(quote.seconds / 60))} min` : "1 to 2 min"}</dd></div>
      </dl>

      {(blocked || quoteError) && lamports > 0n && <p className="mt-3 rounded-lg border border-line p-3 text-sm text-muted">{blocked ?? quoteError}</p>}
      {NETWORK !== "mainnet" && lamports <= 0n && <p className="mt-3 rounded-lg border border-line p-3 text-sm text-muted">Paying with SOL opens on mainnet. On this testnet, use test USDC from the Deposit page.</p>}

      <button className="btn btn-primary mt-4 w-full" disabled={busy || lamports <= 0n || !quote || !!blocked} onClick={run}>
        {busy ? "Working, keep this page open…" : "Buy with SOL"}
      </button>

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
      <p className="mt-3 text-xs text-muted">Two approvals in Phantom. The price can move while the SOL crosses; the buy allows {String(SLIPPAGE_PCT)}% and otherwise leaves the {sym} in your account. Swap by NEAR Intents, which takes a small fee on top of its market rate.</p>
    </div>
  );
}
