"use client";

import { useEffect, useState } from "react";
import { BUYBACK_MODE, BUYBACK_WALLET, SOLARK_MINT } from "@/lib/config";

type Stats = { held: number | null };

/** Homepage panel: Solark's share of trading fees buys $SOLARK on Solana. */
export function FlywheelPanel() {
  const [copied, setCopied] = useState(false);
  const [stats, setStats] = useState<Stats>({ held: null });

  useEffect(() => {
    if (!BUYBACK_WALLET || BUYBACK_MODE !== "keep") return;
    fetch("/api/solrpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner", params: [BUYBACK_WALLET, { mint: SOLARK_MINT }, { encoding: "jsonParsed" }] }),
    })
      .then((r) => r.json())
      .then((j) => {
        const list = (j?.result?.value ?? []) as { account: { data: { parsed: { info: { tokenAmount: { uiAmount: number } } } } } }[];
        setStats({ held: list.reduce((a, x) => a + (x.account.data.parsed.info.tokenAmount.uiAmount || 0), 0) });
      })
      .catch(() => undefined);
  }, []);

  const steps = [
    { n: "1", title: "Coins trade on Solark", body: "Every trade pays a 1% pool fee. Half goes to the coin's creator." },
    { n: "2", title: "Solark's half becomes SOL", body: "The platform's share is swapped to SOL and sent to Solana in batches." },
    { n: "3", title: BUYBACK_MODE === "burn" ? "It buys and burns $SOLARK" : "It buys $SOLARK", body: BUYBACK_MODE === "burn" ? "The SOL buys $SOLARK on the open market, and every token bought is burned." : "The SOL buys $SOLARK on the open market and holds it in a public Solark wallet." },
  ];

  return (
    <section aria-label="Solark fee flywheel" className="card mt-16 overflow-hidden p-6 sm:p-8">
      <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
        <div className="max-w-xl">
          <p className="text-xs font-bold uppercase tracking-wider text-coral">Fee flywheel</p>
          <h2 className="mt-2 text-2xl font-bold sm:text-3xl" style={{ fontFamily: "var(--font-display)" }}>
            Every trade buys <span className="grad-text">$SOLARK</span>
          </h2>
          <p className="mt-3 text-sm text-muted sm:text-base">More coins and more trading on Solark means more buying of $SOLARK on Solana.</p>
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
      <div className="mt-6 grid gap-3 sm:grid-cols-3">
        {steps.map((s) => (
          <div key={s.n} className="rounded-xl border border-line bg-white/[0.02] p-4">
            <span className="num grid h-7 w-7 place-items-center rounded-full bg-coral text-xs font-bold text-white">{s.n}</span>
            <p className="mt-3 font-bold">{s.title}</p>
            <p className="mt-1 text-sm text-muted">{s.body}</p>
          </div>
        ))}
      </div>
      <p className="mt-4 text-xs text-muted">
        {BUYBACK_WALLET
          ? <>Buyback wallet <a className="text-coral hover:underline" href={`https://solscan.io/account/${BUYBACK_WALLET}`} target="_blank" rel="noreferrer">{BUYBACK_WALLET.slice(0, 4)}…{BUYBACK_WALLET.slice(-4)}</a>{stats.held !== null && <> holds {Math.round(stats.held).toLocaleString()} $SOLARK</>}</>
          : "Buybacks start soon."}
      </p>
    </section>
  );
}
