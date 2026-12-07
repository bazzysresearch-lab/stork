"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Account } from "starknet";
import { useWallet } from "./Wallet";
import { burnCall, cashOutEstimate, postCashOut, signedForSolark } from "./SolarkTrade";
import { balanceOf, listTokens } from "@/lib/chain";
import { EXPLORER, SOLARK_MINT, SOLARK_TOKEN, isSolarkPair } from "@/lib/config";
import { compact, shortAddress, toNumber } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { txError } from "@/lib/tx";

type Reserve = {
  enabled: boolean;
  token?: string;
  custodyWallet?: string;
  relayer?: string;
  supply?: string;
  circulating?: string;
  custody?: string;
  backed?: boolean;
  feeBps?: string;
  flatFee?: string;
  minCashOut?: string;
  error?: string;
};

const STEPS = [
  { title: "Launch paired with $SOLARK", body: "Pick $SOLARK as the pair when you launch. Your coin's Ekubo pool on Starknet is priced in $SOLARK." },
  { title: "Buyers pay SOL", body: "A Phantom buyer pays SOL once. Solark buys the coin with $SOLARK on Starknet, and buys the same $SOLARK on Solana with their SOL." },
  { title: "Sellers get $SOLARK", body: "Selling turns the coin into $SOLARK and sends it to the seller's Phantom wallet on Solana. No gas token needed." },
];

const whole = (v?: string) => (v ? compact(toNumber(BigInt(v))) : "…");

export function SolarkPairView() {
  const { account, kind, address, solanaAddress } = useWallet();
  const [r, setR] = useState<Reserve | null>(null);
  const [bal, setBal] = useState(0n);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; link?: string } | null>(null);
  const coins = useAsync(async () => (SOLARK_TOKEN ? (await listTokens()).filter((t) => isSolarkPair(t.quote)) : []), []);

  useEffect(() => {
    fetch("/api/solark").then((x) => x.json()).then(setR).catch(() => setR({ enabled: false }));
  }, [msg]);
  useEffect(() => {
    if (!address || !SOLARK_TOKEN) return;
    balanceOf(SOLARK_TOKEN, address).then(setBal).catch(() => {});
  }, [address, msg]);

  const arrives = cashOutEstimate(bal, r);
  const canCash = kind === "solana" && !!solanaAddress && !!r?.relayer && bal >= BigInt(r?.minCashOut ?? "0") && arrives > 0n;

  async function cashOut() {
    if (!account || !solanaAddress || !r?.relayer) return;
    setBusy(true);
    setMsg(null);
    try {
      const outside = await signedForSolark(account as unknown as Account, r.relayer, [burnCall(bal)]);
      const d = await postCashOut(solanaAddress, outside);
      setMsg({ ok: true, text: d.text, link: d.link });
    } catch (e) {
      setMsg({ ok: false, text: txError(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-10 px-4 py-10">
      <section className="space-y-3 text-center">
        <p className="text-sm font-bold uppercase tracking-wider text-coral">New</p>
        <h1 className="text-4xl font-bold tracking-tight md:text-5xl" style={{ fontFamily: "var(--font-display)" }}>Pair your coin with $SOLARK</h1>
        <p className="mx-auto max-w-2xl text-muted">Launch on Starknet against Solark&apos;s own token. Every buy from Phantom is also a market buy of $SOLARK on Solana.</p>
        <div className="flex justify-center gap-3 pt-2">
          <Link href="/launch" className="btn btn-primary">Launch a $SOLARK pair</Link>
          <a href={`https://pump.fun/coin/${SOLARK_MINT}`} target="_blank" rel="noreferrer" className="btn btn-ghost">$SOLARK on pump.fun</a>
        </div>
      </section>

      <ol className="grid gap-3 md:grid-cols-3">
        {STEPS.map((s, i) => (
          <li key={s.title} className="card p-5">
            <span className="grid h-8 w-8 place-items-center rounded-full bg-coral text-sm font-extrabold text-white">{i + 1}</span>
            <p className="mt-3 font-bold" style={{ fontFamily: "var(--font-display)" }}>{s.title}</p>
            <p className="mt-1 text-sm text-muted">{s.body}</p>
          </li>
        ))}
      </ol>

      <section className="card space-y-4 p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold" style={{ fontFamily: "var(--font-display)" }}>Backing</h2>
          {r?.enabled && r.backed !== undefined && (
            <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${r.backed ? "bg-up/15 text-up" : "bg-down/15 text-down"}`}>{r.backed ? "Fully backed" : "Topping up"}</span>
          )}
        </div>
        {!r ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : !r.enabled ? (
          <p className="text-sm text-muted">$SOLARK pairs open soon.</p>
        ) : (
          <>
            <dl className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-line p-4"><dt className="text-xs text-muted">$SOLARK in use on Starknet</dt><dd className="num mt-1 text-2xl font-bold">{whole(r.circulating)}</dd></div>
              <div className="rounded-xl border border-line p-4"><dt className="text-xs text-muted">Real $SOLARK held on Solana</dt><dd className="num mt-1 text-2xl font-bold">{whole(r.custody)}</dd></div>
            </dl>
            <p className="text-sm text-muted">
              $SOLARK on Starknet is carried over by Solark, 1 for 1. Solark holds the real $SOLARK in its Solana wallet{" "}
              {r.custodyWallet && <a className="text-coral hover:underline" href={`https://solscan.io/account/${r.custodyWallet}`} target="_blank" rel="noreferrer">{shortAddress(r.custodyWallet)}</a>} and the Starknet token is{" "}
              {r.token && <a className="text-coral hover:underline" href={`${EXPLORER}/contract/${r.token}`} target="_blank" rel="noreferrer">{shortAddress(r.token)}</a>}. This is Solark&apos;s own bridge, not a third-party one: you trust Solark to keep it backed. Moving $SOLARK back to Solana costs {Number(r.feeBps ?? 50) / 100}% plus {whole(r.flatFee)} $SOLARK for network fees.
            </p>
          </>
        )}
      </section>

      {kind === "solana" && bal > 0n && (
        <section className="card space-y-3 p-6">
          <h2 className="text-xl font-bold" style={{ fontFamily: "var(--font-display)" }}>Your $SOLARK on Starknet</h2>
          <p className="num text-2xl font-bold">{compact(toNumber(bal))}</p>
          <button className="btn btn-primary" disabled={busy || !canCash} onClick={cashOut}>
            {busy ? "Working…" : `Send ≈ ${compact(toNumber(arrives))} $SOLARK to Phantom`}
          </button>
          {!canCash && <p className="text-xs text-muted">Cash-outs start at {whole(r?.minCashOut)} $SOLARK.</p>}
          {msg && (
            <p className={`rounded-lg border p-3 text-sm ${msg.ok ? "border-up/40 bg-up/10" : "border-down/40 bg-down/10 text-down"}`}>
              {msg.text} {msg.link && <a className="text-coral hover:underline" href={msg.link} target="_blank" rel="noreferrer">View</a>}
            </p>
          )}
        </section>
      )}

      <section className="space-y-3">
        <h2 className="text-xl font-bold" style={{ fontFamily: "var(--font-display)" }}>Coins paired with $SOLARK</h2>
        {coins.data && coins.data.length === 0 && <p className="text-sm text-muted">None yet. <Link className="text-coral hover:underline" href="/launch">Be the first.</Link></p>}
        <ul className="grid gap-2 sm:grid-cols-2 md:grid-cols-3">
          {(coins.data ?? []).map((t) => (
            <li key={t.address}>
              <Link href={`/token/${t.address}`} className="card flex items-center justify-between p-4 hover:border-coral/50">
                <span className="font-bold">${t.symbol}</span>
                <span className="truncate pl-3 text-sm text-muted">{t.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
