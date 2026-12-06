"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { BUYBACK_MODE, SOLARK_MINT } from "@/lib/config";

export type FlywheelStatus = {
  solanaWallet: string;
  starknetWallet: string;
  runEveryHours: number;
  starknet?: { deployed: boolean; feesFlowToBot: boolean; strk: string; bridgedSol: string; feesWaiting: { symbol: string; decimals: number; amount: string }[] };
  solana?: { sol: string; decimals: number; supply: string; solSpent: string; bought: string; burned: string; lastRun: number | null; nextRun: number | null; events: { kind: "buy" | "burn" | "in"; amount: string; sol?: string; sig: string; at: number | null }[] };
};

export const n = (raw: string | undefined, dec: number, digits = 2) => (raw ? Number(raw) / 10 ** dec : 0).toLocaleString(undefined, { maximumFractionDigits: digits });
export const ago = (t: number | null) => {
  if (!t) return "—";
  const s = Math.round(Date.now() / 1000 - t);
  if (s < 0) return `in ${Math.ceil(-s / 60)} min`;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};
export const until = (t: number | null) => {
  if (!t) return "after the first run";
  const s = Math.round(t - Date.now() / 1000);
  if (s <= 0) return "any minute";
  return s < 3600 ? `in ${Math.ceil(s / 60)} min` : `in ${(s / 3600).toFixed(1)} h`;
};

export function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-line bg-white/[0.02] p-4">
      <p className="text-xs text-muted">{label}</p>
      <p className="num mt-1 text-xl font-bold">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
    </div>
  );
}

/** Live buyback status from /api/flywheel, refreshed every minute. */
export function useFlywheel() {
  const [st, setSt] = useState<FlywheelStatus | null>(null);
  useEffect(() => {
    const load = () => fetch("/api/flywheel").then((r) => r.json()).then(setSt).catch(() => undefined);
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);
  return st;
}

/** Buy, burn and incoming SOL events with Solscan links. */
export function Activity({ st, limit }: { st: FlywheelStatus | null; limit?: number }) {
  const s = st?.solana;
  const dec = s?.decimals ?? 6;
  if (!s || s.events.length === 0) return <p className="py-3 text-sm text-muted">No buybacks yet. The first one shows here.</p>;
  return (
    <ul className="divide-y divide-line/60 text-sm">
      {s.events.slice(0, limit ?? s.events.length).map((e) => (
        <li key={e.sig} className="flex items-center gap-3 py-2">
          <span className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${e.kind === "burn" ? "bg-coral/15 text-coral" : e.kind === "buy" ? "bg-up/15 text-up" : "bg-white/[0.06] text-muted"}`}>{e.kind === "burn" ? "Burn" : e.kind === "buy" ? "Buy" : "SOL in"}</span>
          <span className="num">
            {e.kind === "burn" && `${n(e.amount, dec, 0)} $SOLARK burned`}
            {e.kind === "buy" && `${n(e.sol, 9, 4)} SOL → ${n(e.amount, dec, 0)} $SOLARK`}
            {e.kind === "in" && `${n(e.sol, 9, 4)} SOL received`}
          </span>
          <span className="ml-auto text-xs text-muted">{ago(e.at)}</span>
          <a className="text-xs text-coral hover:underline" href={`https://solscan.io/tx/${e.sig}`} target="_blank" rel="noreferrer">View</a>
        </li>
      ))}
    </ul>
  );
}

/** Homepage panel: Solark's share of trading fees buys $SOLARK on Solana and burns it. Live status from /api/flywheel. */
export function FlywheelPanel() {
  const [copied, setCopied] = useState(false);
  const st = useFlywheel();

  const s = st?.solana;
  const k = st?.starknet;
  const dec = s?.decimals ?? 6;
  const live = !!k?.deployed && !!k?.feesFlowToBot;
  const state = !st ? "Loading…" : live ? "Live" : k && !k.deployed ? "Setting up" : "Waiting to switch on";

  return (
    <section aria-label="$SOLARK buyback and burn" className="card mt-16 overflow-hidden p-6 sm:p-8">
      <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
        <div className="max-w-xl">
          <div className="flex items-center gap-3">
            <p className="text-xs font-bold uppercase tracking-wider text-coral">Buyback and burn</p>
            <span className={`flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${live ? "bg-up/15 text-up" : "bg-white/[0.06] text-muted"}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${live ? "animate-pulse bg-up" : "bg-muted"}`} />
              {state}
            </span>
          </div>
          <h2 className="mt-2 text-2xl font-bold sm:text-3xl" style={{ fontFamily: "var(--font-display)" }}>
            Every trade buys <span className="grad-text">$SOLARK</span>
          </h2>
          <p className="mt-2 text-sm text-muted">Platform fees buy and burn $SOLARK on Solana, every {st?.runEveryHours ?? 6} h. <Link href="/buyback" className="font-semibold text-coral hover:underline">How it works →</Link></p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row lg:flex-col">
          <a className="btn btn-primary" href={`https://pump.fun/coin/${SOLARK_MINT}`} target="_blank" rel="noreferrer">Buy $SOLARK on pump.fun</a>
          <button
            type="button"
            className="btn btn-ghost num text-xs"
            onClick={() => navigator.clipboard.writeText(SOLARK_MINT).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}
            title="Copy the $SOLARK contract address"
          >
            {copied ? "Copied" : `CA ${SOLARK_MINT.slice(0, 6)}…${SOLARK_MINT.slice(-6)}`}
          </button>
        </div>
      </div>

      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="$SOLARK burned" value={n(s?.burned, dec, 0)} sub={s ? `${((Number(s.burned) / 10 ** dec / 1e9) * 100).toFixed(3)}% of supply` : undefined} />
        <Stat label="SOL spent on buybacks" value={n(s?.solSpent, 9, 4)} sub={`${n(s?.bought, dec, 0)} $SOLARK bought`} />
        <Stat label="Last run" value={ago(s?.lastRun ?? null)} sub={`Next ${until(s?.nextRun ?? null)}`} />
        <Stat
          label="Waiting to be bought"
          value={`${n(s?.sol, 9, 4)} SOL`}
          sub={k ? `+ ${n(k.bridgedSol, 9, 4)} SOL on Starknet${k.feesWaiting.length ? `, fees: ${k.feesWaiting.map((f) => `${n(f.amount, f.decimals, 3)} ${f.symbol}`).join(", ")}` : ""}` : undefined}
        />
      </div>

      {s && s.events.length > 0 && (
        <div className="mt-5">
          <p className="text-xs font-bold uppercase tracking-wider text-muted">Recent activity</p>
          <div className="mt-2"><Activity st={st} limit={5} /></div>
        </div>
      )}

      <p className="mt-4 text-xs text-muted">
        Bot wallets, public:{" "}
        {st?.solanaWallet && <a className="text-coral hover:underline" href={`https://solscan.io/account/${st.solanaWallet}`} target="_blank" rel="noreferrer">Solana {st.solanaWallet.slice(0, 4)}…{st.solanaWallet.slice(-4)}</a>}
        {st?.starknetWallet && <> · <a className="text-coral hover:underline" href={`https://voyager.online/contract/${st.starknetWallet}`} target="_blank" rel="noreferrer">Starknet {st.starknetWallet.slice(0, 6)}…{st.starknetWallet.slice(-4)}</a></>}
      </p>
    </section>
  );
}
