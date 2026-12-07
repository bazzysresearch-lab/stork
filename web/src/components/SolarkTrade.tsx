"use client";

import { useEffect, useRef, useState } from "react";
import { CallData, cairo, type Account, type Call } from "starknet";
import { useWallet } from "./Wallet";
import { balanceOf } from "@/lib/chain";
import { EXPLORER, SOLANA_EXPLORER_CLUSTER, SOLARK_TOKEN, isSolarkPair } from "@/lib/config";
import { quoteOutForTokensIn } from "@/lib/curve";
import { ekuboSwapCalls, poolFeeOf } from "@/lib/ekubo";
import { compact, formatUnits, parseUnits, toNumber } from "@/lib/format";
import { sendSolWithMemo, solBalance } from "@/lib/solpay";
import { txError } from "@/lib/tx";
import type { TokenInfo } from "@/lib/types";

type Status = { enabled: boolean; relayer?: string; feeBps?: string; flatFee?: string; minCashOut?: string; error?: string };
type BuyQuote = { lamports: bigint; coins: bigint; solark: bigint } | { error: string };
type Done = { text: string; link?: string };
const PENDING_KEY = "solark:onetap-buy";
const SELL_SLIPPAGE_PCT = 5n;

export function useSolarkStatus() {
  const [s, setS] = useState<Status | null>(null);
  useEffect(() => {
    if (!SOLARK_TOKEN) return setS({ enabled: false });
    fetch("/api/solark").then((r) => r.json()).then(setS).catch(() => setS({ enabled: false }));
  }, []);
  return s;
}

/** What arrives on Solana for `burned` Starknet $SOLARK (whole-token units shown to the user). */
export function cashOutEstimate(burned: bigint, st: Status | null) {
  const bps = BigInt(st?.feeBps ?? "50");
  const flat = BigInt(st?.flatFee ?? "0");
  const net = burned - (burned * bps) / 10_000n - flat;
  return net > 0n ? net : 0n;
}

/**
 * Builds a signed request that Solark runs for the user and pays the gas for (SNIP-9 outside
 * execution): the user's Solark account needs no gas token. Signing is one Phantom approval.
 */
export async function signedForSolark(account: Account, relayer: string, calls: Call[]) {
  const now = Math.floor(Date.now() / 1000);
  const nonce = "0x" + Array.from(crypto.getRandomValues(new Uint8Array(30)), (b) => b.toString(16).padStart(2, "0")).join("");
  const o = await account.getOutsideTransaction({ caller: relayer, execute_after: now - 120, execute_before: now + 600 }, calls, "2", nonce);
  // signatures come back as bigint/strings depending on the signer: send plain hex strings
  const sig = Array.isArray(o.signature) ? o.signature.map((x) => "0x" + BigInt(x as string).toString(16)) : [];
  return { ...o, signature: sig };
}

export const burnCall = (amount: bigint): Call => ({ contractAddress: SOLARK_TOKEN, entrypoint: "burn", calldata: CallData.compile({ amount: cairo.uint256(amount) }) });

export async function postCashOut(solana: string, outside: unknown): Promise<Done> {
  const res = await fetch("/api/solark", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "cashout", solana, outside }) });
  const j = (await res.json()) as { status?: string; solanaSig?: string; raw?: string; reason?: string; error?: string; tx?: string };
  if (!res.ok) throw new Error(j.error || "The cash-out failed");
  if (j.status === "sent") return { text: `${compact(Number(j.raw) / 1e6)} $SOLARK sent to your Phantom wallet`, link: `https://solscan.io/tx/${j.solanaSig}${SOLANA_EXPLORER_CLUSTER}` };
  throw new Error(j.reason || "The cash-out did not finish. Open this page again later: it is retried.");
}

/**
 * Trading a $SOLARK-paired coin from Phantom, all in one approval each way:
 *  - Buy: pay SOL once. Solark swaps $SOLARK into the coin for you, and buys the same $SOLARK on
 *    Solana with your SOL.
 *  - Sell: sell the coin for $SOLARK and get the $SOLARK in Phantom on Solana. No gas token needed.
 */
export function SolarkTrade({ token, onDone }: { token: TokenInfo; onDone: () => void }) {
  const { account, address, kind, solanaAddress } = useWallet();
  const st = useSolarkStatus();
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const [sol, setSol] = useState<bigint | null>(null);
  const [coinBal, setCoinBal] = useState(0n);
  const [solarkBal, setSolarkBal] = useState(0n);
  const [q, setQ] = useState<BuyQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);

  const active = kind === "solana" && !!address && !!solanaAddress && !!token.poolKey && isSolarkPair(token.quote);

  useEffect(() => {
    if (!active) return;
    solBalance(solanaAddress!).then(setSol).catch(() => setSol(null));
    balanceOf(token.address, address!).then(setCoinBal).catch(() => {});
    balanceOf(SOLARK_TOKEN, address!).then(setSolarkBal).catch(() => {});
  }, [active, solanaAddress, address, token.address, tick]);

  const units = (() => {
    try {
      return parseUnits(amount || "0", side === "buy" ? 9 : 18);
    } catch {
      return 0n;
    }
  })();

  useEffect(() => {
    setQ(null);
    if (!active || side !== "buy" || units <= 0n) return;
    const id = ++seq.current;
    const t = setTimeout(() => {
      fetch(`/api/launcher?token=${token.address}&buy=${units}`)
        .then((r) => r.json())
        .then((j) => {
          if (id !== seq.current) return;
          if (!j.enabled) return setQ({ error: "One-tap buy is not switched on yet" });
          setQ(j.error ? { error: j.error } : { lamports: BigInt(j.lamports), coins: BigInt(j.coins), solark: BigInt(j.solark) });
        })
        .catch(() => id === seq.current && setQ({ error: "No price right now" }));
    }, 450);
    return () => clearTimeout(t);
  }, [active, side, units, token.address]);

  // a paid buy whose page was closed: finish it
  useEffect(() => {
    if (!active || busy) return;
    const saved = window.localStorage.getItem(PENDING_KEY);
    if (!saved) return;
    try {
      const p = JSON.parse(saved) as { ticket: string; sig: string; token: string };
      if (BigInt(p.token) === BigInt(token.address)) void finishBuy(p.ticket, p.sig);
    } catch {
      window.localStorage.setItem(PENDING_KEY, "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  if (!active) return null;

  // sell estimate along the pool (fee first, as Ekubo charges it on the input)
  const sellOut = side === "sell" && units > 0n && token.poolKey ? quoteOutForTokensIn(token.quoteReserve, token.tokenReserve, units - poolFeeOf(units, token.poolKey)) : 0n;
  const sellMin = (sellOut * (100n - SELL_SLIPPAGE_PCT)) / 100n;
  const burnAmount = sellMin + solarkBal;
  const arrives = cashOutEstimate(burnAmount, st);
  const minCash = BigInt(st?.minCashOut ?? "0");

  const blocked =
    st && !st.enabled ? "$SOLARK trading from Phantom opens soon"
    : side === "buy"
      ? units <= 0n ? "Enter an amount of SOL"
        : !q ? "Pricing…"
        : "error" in q ? q.error
        : sol !== null && q.lamports + 1_000_000n > sol ? `Not enough SOL in Phantom: this needs about ${formatUnits(q.lamports + 1_000_000n, 9, 4)} SOL`
        : null
      : units <= 0n ? "Enter an amount to sell"
        : units > coinBal ? "More than you hold"
        : burnAmount < minCash ? `Sell at least ${compact(toNumber(minCash))} $SOLARK worth at a time`
        : arrives === 0n ? "Too small to send to Solana"
        : null;

  async function finishBuy(ticket: string, sig: string) {
    setBusy(true);
    setError(null);
    try {
      let r: { status?: string; tx?: string; reason?: string; retry?: boolean } | null = null;
      for (let i = 0; i < 20; i++) {
        r = await fetch("/api/launcher", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "fulfill", ticket, sig }) })
          .then((x) => x.json())
          .catch(() => null);
        if (r && (r.status === "bought" || r.status === "refunded" || (r.status === "failed" && !r.retry))) break;
        await new Promise((ok) => setTimeout(ok, 3000));
      }
      if (r?.status === "bought") {
        window.localStorage.setItem(PENDING_KEY, "");
        setDone({ text: `Bought $${token.symbol}. The coins are in your Solark account.`, link: `${EXPLORER}/tx/${r.tx}` });
        setAmount("");
        setTick((x) => x + 1);
        onDone();
        return;
      }
      if (r?.status === "refunded" || (r?.status === "failed" && !r.retry)) {
        window.localStorage.setItem(PENDING_KEY, "");
        throw new Error(r.status === "refunded" ? `The buy did not go through (${r.reason}). Your SOL was sent back.` : r.reason || "The buy failed");
      }
      throw new Error("Still working on it. Keep this page open or come back: it finishes by itself.");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function buy() {
    if (!address || !solanaAddress) return;
    setBusy(true);
    setError(null);
    setDone(null);
    let ticket = "";
    let sig = "";
    try {
      const res = await fetch("/api/launcher", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "buy-order", token: token.address, buyLamports: units.toString(), solana: solanaAddress, starknet: address }),
      });
      const o = (await res.json()) as { ticket?: string; id?: string; depositAddress?: string; lamports?: string; error?: string };
      if (!res.ok || !o.ticket || !o.id || !o.depositAddress || !o.lamports) throw new Error(o.error || "Could not price this buy");
      ticket = o.ticket;
      sig = await sendSolWithMemo(solanaAddress, o.depositAddress, BigInt(o.lamports), o.id);
      window.localStorage.setItem(PENDING_KEY, JSON.stringify({ ticket, sig, token: token.address }));
    } catch (e) {
      setError(txError(e));
      setBusy(false);
      return;
    }
    await finishBuy(ticket, sig);
  }

  async function sell() {
    if (!account || !solanaAddress || !st?.relayer || !token.poolKey) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const calls = [...ekuboSwapCalls(token.poolKey, token.address, SOLARK_TOKEN, units, sellMin), burnCall(burnAmount)];
      const outside = await signedForSolark(account as unknown as Account, st.relayer, calls);
      setDone(await postCashOut(solanaAddress, outside));
      setAmount("");
      setTick((x) => x + 1);
      onDone();
    } catch (e) {
      setError(txError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card space-y-3 border-coral/40 p-5">
      <div className="flex items-center justify-between">
        <p className="font-bold" style={{ fontFamily: "var(--font-display)" }}>Trade with Phantom</p>
        <span className="rounded-full bg-coral/10 px-2.5 py-1 text-[11px] font-bold text-coral">$SOLARK pair</span>
      </div>
      <div className="grid grid-cols-2 gap-1 rounded-xl border border-line p-1">
        {(["buy", "sell"] as const).map((s) => (
          <button key={s} className={`rounded-lg py-2 text-sm font-bold ${side === s ? (s === "buy" ? "bg-up text-ink" : "bg-down text-white") : "text-muted"}`} onClick={() => { setSide(s); setAmount(""); setError(null); setDone(null); }} disabled={busy}>
            {s === "buy" ? "Buy with SOL" : "Sell to $SOLARK"}
          </button>
        ))}
      </div>
      <div className="relative">
        <input className="input num pr-24" inputMode="decimal" placeholder="0.0" value={amount} disabled={busy} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
        <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-semibold text-muted">{side === "buy" ? "SOL" : `$${token.symbol}`}</span>
      </div>
      {side === "buy" ? (
        <p className="text-xs text-muted">Phantom: {sol !== null ? `${formatUnits(sol, 9, 4)} SOL` : "…"}</p>
      ) : (
        <p className="text-xs text-muted">
          You hold {compact(toNumber(coinBal))} ${token.symbol}
          {coinBal > 0n && <button className="ml-2 text-coral hover:underline" onClick={() => setAmount(formatUnits(coinBal, 18, 18))}>Max</button>}
        </p>
      )}
      {side === "buy" && q && !("error" in q) && (
        <dl className="space-y-1 text-sm">
          <div className="flex justify-between"><dt className="text-muted">You get about</dt><dd className="num">{compact(toNumber(q.coins))} ${token.symbol}</dd></div>
          <div className="flex justify-between font-semibold"><dt>One payment</dt><dd className="num">{formatUnits(q.lamports, 9, 4)} SOL</dd></div>
        </dl>
      )}
      {side === "sell" && units > 0n && (
        <dl className="space-y-1 text-sm">
          <div className="flex justify-between"><dt className="text-muted">Arrives in Phantom (Solana)</dt><dd className="num">≈ {compact(toNumber(arrives))} $SOLARK</dd></div>
          {solarkBal > 0n && <div className="flex justify-between"><dt className="text-muted">Includes $SOLARK already in your account</dt><dd className="num">{compact(toNumber(solarkBal))}</dd></div>}
        </dl>
      )}
      {blocked && units > 0n && <p className="rounded-lg border border-line p-3 text-sm text-muted">{blocked}</p>}
      <button className="btn btn-primary w-full" disabled={busy || !!blocked} onClick={side === "buy" ? buy : sell}>
        {busy ? "Working, keep this page open…" : side === "buy" ? "Buy in one tap" : "Sell and get $SOLARK in Phantom"}
      </button>
      {done && (
        <p className="rounded-lg border border-up/40 bg-up/10 p-3 text-sm">
          {done.text} {done.link && <a className="text-coral hover:underline" href={done.link} target="_blank" rel="noreferrer">View</a>}
        </p>
      )}
      {error && <p className="rounded-lg border border-down/40 bg-down/10 p-3 text-sm text-down">{error}</p>}
      <p className="text-xs text-muted">
        {side === "buy"
          ? "One approval in Phantom. Solark buys the coin for you with $SOLARK and buys the same $SOLARK on Solana with your SOL, so every buy here is also a $SOLARK buy. If the buy fails, your SOL comes back."
          : "One approval in Phantom, no gas token needed. The coin is sold for $SOLARK on Starknet and the $SOLARK is sent to your Phantom wallet on Solana. Solark's fee for the move is small and shown above."}
      </p>
    </div>
  );
}
