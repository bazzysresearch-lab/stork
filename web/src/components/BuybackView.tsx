"use client";

import { useEffect, useState } from "react";
import { Activity, Stat, ago, n, until, useFlywheel } from "@/components/FlywheelPanel";
import { LAUNCHPAD_ADDRESS, SOLARK_MINT } from "@/lib/config";

const FLOW = [
  { chain: "Starknet", title: "Fees collected", body: "Every Solark coin trades in a locked Ekubo pool with a 1% fee. Half goes to the creator, half to Solark, plus the launch fee." },
  { chain: "Starknet", title: "Swapped to SOL", body: "The bot collects Solark's share and swaps it to SOL through AVNU, right on Starknet." },
  { chain: "Bridge", title: "Bridged to Solana", body: "SOL crosses to Solana over Hyperlane in batches, in seconds." },
  { chain: "Solana", title: "Buys $SOLARK", body: "That SOL market-buys $SOLARK on Solana." },
  { chain: "Solana", title: "Burned forever", body: "Every $SOLARK bought is burned. Supply only goes down." },
];
const STEP_MS = 1800;

function FlowDiagram() {
  const [active, setActive] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setActive((a) => (a + 1) % FLOW.length), STEP_MS);
    return () => clearInterval(t);
  }, []);
  return (
    <ol className="grid gap-3 md:grid-cols-5">
      {FLOW.map((f, i) => {
        const on = i === active;
        const done = i < active;
        return (
          <li key={f.title} className="relative">
            <button
              type="button"
              onClick={() => setActive(i)}
              className={`flex h-full w-full flex-col rounded-2xl border p-4 text-left transition-all duration-500 ${on ? "border-coral bg-coral/10 shadow-[0_0_0_1px_var(--color-coral)]" : done ? "border-coral/40 bg-white/[0.02]" : "border-line bg-white/[0.02]"}`}
            >
              <span className="flex items-center justify-between">
                <span className={`grid h-8 w-8 place-items-center rounded-full text-sm font-extrabold transition-colors duration-500 ${on || done ? "bg-coral text-white" : "bg-white/[0.06] text-muted"}`}>{i + 1}</span>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${f.chain === "Solana" ? "bg-up/15 text-up" : f.chain === "Bridge" ? "bg-white/[0.08] text-white" : "bg-coral/15 text-coral"}`}>{f.chain}</span>
              </span>
              <span className="mt-3 text-base font-bold" style={{ fontFamily: "var(--font-display)" }}>{f.title}</span>
              <span className="mt-1 text-xs leading-relaxed text-muted">{f.body}</span>
            </button>
            {i < FLOW.length - 1 && (
              <span aria-hidden="true" className="absolute -right-2.5 top-1/2 z-10 hidden h-1 w-2 -translate-y-1/2 overflow-hidden rounded-full bg-line md:block">
                <span className={`block h-full bg-coral transition-all duration-700 ${done || on ? "w-full" : "w-0"}`} />
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function BuybackView() {
  const st = useFlywheel();
  const [copied, setCopied] = useState(false);
  const s = st?.solana;
  const k = st?.starknet;
  const dec = s?.decimals ?? 6;
  const live = !!k?.deployed && !!k?.feesFlowToBot;
  const burnedPct = s ? (Number(s.burned) / Number(s.supply || "1")) * 100 : 0;

  return (
    <div>
      <section className="mx-auto max-w-3xl pt-6 text-center sm:pt-12">
        <p className="inline-flex items-center gap-2 rounded-full border border-line bg-white/[0.03] px-4 py-1.5 text-xs font-semibold text-white/80">
          <span className={`h-2 w-2 rounded-full ${live ? "animate-pulse bg-up" : "bg-muted"}`} />
          {st ? (live ? "Buyback bot live" : "Buyback bot setting up") : "Loading…"}
        </p>
        <h1 className="hero-title mt-6 text-[40px] sm:text-[64px]">
          Starknet fees.
          <br />
          <span className="grad-text">Solana buybacks.</span>
        </h1>
        <p className="mx-auto mt-5 max-w-xl text-base text-white/70 sm:text-lg">
          Every coin traded on Solark sends fees across the bridge to buy $SOLARK on Solana and burn it. More coins, more trades, more burn.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <a className="btn btn-primary !h-12 !px-7 !text-base" href={`https://pump.fun/coin/${SOLARK_MINT}`} target="_blank" rel="noreferrer">Buy $SOLARK</a>
          <button
            type="button"
            className="btn btn-ghost num !h-12 !px-6 text-sm"
            onClick={() => navigator.clipboard.writeText(SOLARK_MINT).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}
          >
            {copied ? "Copied" : `CA ${SOLARK_MINT.slice(0, 6)}…${SOLARK_MINT.slice(-6)}`}
          </button>
        </div>
      </section>

      <section className="mt-14 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="$SOLARK burned" value={n(s?.burned, dec, 0)} sub={s ? `${burnedPct.toFixed(3)}% of supply` : undefined} />
        <Stat label="SOL spent on buybacks" value={n(s?.solSpent, 9, 4)} sub={`${n(s?.bought, dec, 0)} $SOLARK bought`} />
        <Stat label="Last buyback" value={ago(s?.lastRun ?? null)} sub={`Next ${until(s?.nextRun ?? null)}`} />
        <Stat
          label="Next buyback fuel"
          value={`${n(s?.sol, 9, 4)} SOL`}
          sub={k ? `+ ${n(k.bridgedSol, 9, 4)} SOL on Starknet${k.feesWaiting.length ? `, ${k.feesWaiting.map((f) => `${n(f.amount, f.decimals, 3)} ${f.symbol}`).join(", ")} in fees` : ""}` : undefined}
        />
      </section>

      <section className="mt-14">
        <h2 className="text-2xl font-bold">How the flywheel turns</h2>
        <p className="mt-1 text-sm text-muted">Two chains, one loop. Runs every {st?.runEveryHours ?? 6} hours.</p>
        <div className="mt-5">
          <FlowDiagram />
        </div>
      </section>

      <section className="card mt-14 p-6 sm:p-8">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-bold">Burn history</h2>
          {st?.solanaWallet && <a className="text-xs font-semibold text-coral hover:underline" href={`https://solscan.io/account/${st.solanaWallet}`} target="_blank" rel="noreferrer">All on Solscan</a>}
        </div>
        <div className="mt-3">
          <Activity st={st} />
        </div>
      </section>

      <section className="mt-14 grid gap-3 md:grid-cols-3">
        <div className="card p-5">
          <p className="text-xs font-bold uppercase tracking-wider text-muted">Bot on Starknet</p>
          {st?.starknetWallet && <a className="num mt-2 block break-all text-sm text-coral hover:underline" href={`https://voyager.online/contract/${st.starknetWallet}`} target="_blank" rel="noreferrer">{st.starknetWallet}</a>}
          <p className="mt-2 text-xs text-muted">{k ? (k.feesFlowToBot ? "Receives Solark's fee share directly from the launchpad." : "Not yet the launchpad's fee wallet.") : ""}</p>
        </div>
        <div className="card p-5">
          <p className="text-xs font-bold uppercase tracking-wider text-muted">Bot on Solana</p>
          {st?.solanaWallet && <a className="num mt-2 block break-all text-sm text-coral hover:underline" href={`https://solscan.io/account/${st.solanaWallet}`} target="_blank" rel="noreferrer">{st.solanaWallet}</a>}
          <p className="mt-2 text-xs text-muted">Buys and burns $SOLARK. Every move is public.</p>
        </div>
        <div className="card p-5">
          <p className="text-xs font-bold uppercase tracking-wider text-muted">Solark launchpad</p>
          <a className="num mt-2 block break-all text-sm text-coral hover:underline" href={`https://voyager.online/contract/${LAUNCHPAD_ADDRESS}`} target="_blank" rel="noreferrer">{LAUNCHPAD_ADDRESS}</a>
          <p className="mt-2 text-xs text-muted">Where the fees come from. Liquidity in every pool is locked.</p>
        </div>
      </section>

      <p className="mt-10 text-center text-xs text-muted">Buyback size depends on trading volume on Solark. Nothing here is a promise of price or returns.</p>
    </div>
  );
}
