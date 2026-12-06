"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { TokenCard } from "@/components/TokenCard";
import { listTokens } from "@/lib/chain";
import { useAsync } from "@/lib/hooks";
import { marketCap } from "@/lib/metrics";

type Sort = "new" | "top";

const STEPS: [string, string][] = [
  ["Connect Phantom", "Your Solana wallet is all you need. No Starknet wallet, no seed phrase, no bridge page."],
  ["Pay with SOL", "Pick a coin, type an amount of SOL and approve. It crosses to Starknet in seconds."],
  ["Hold or sell", "The coin sits in your own account. Sell any time and cash out back to SOL."],
];

export default function HomePage() {
  const tokens = useAsync(listTokens, [], 20000);
  const [sort, setSort] = useState<Sort>("new");
  const [search, setSearch] = useState("");

  const shown = useMemo(() => {
    let list = tokens.data ?? [];
    const q = search.trim().toLowerCase();
    if (q) list = list.filter((t) => t.name.toLowerCase().includes(q) || t.symbol.toLowerCase().includes(q) || t.address.toLowerCase() === q);
    const sorted = [...list];
    if (sort === "top") {
      // rough ranking only: pairs are not converted to one currency here
      sorted.sort((a, b) => marketCap(b) / marketCap({ ...b, quoteReserve: b.virtualQuote, tokenReserve: 1_073_000_000n * 10n ** 18n }) - marketCap(a) / marketCap({ ...a, quoteReserve: a.virtualQuote, tokenReserve: 1_073_000_000n * 10n ** 18n }));
    } else sorted.sort((a, b) => b.launchedAt - a.launchedAt);
    return sorted;
  }, [tokens.data, sort, search]);

  return (
    <div>
      <section className="mx-auto max-w-3xl pt-6 text-center sm:pt-14">
        <p className="inline-flex items-center gap-2 rounded-full border border-line bg-white/[0.03] px-4 py-1.5 text-xs font-semibold text-white/80">
          <span className="h-2 w-2 rounded-full bg-coral" />
          Buy with SOL, straight from Phantom
        </p>
        <h1 className="hero-title mt-6 text-[42px] sm:text-[68px]">
          Launch any coin.
          <br />
          <span className="grad-text">Anyone can buy it with SOL.</span>
        </h1>
        <p className="mx-auto mt-5 max-w-xl text-base text-white/70 sm:text-lg">
          Create a coin in one step. It trades from the first second with locked liquidity, and Solana users buy it with the SOL they already have.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link href="/launch" className="btn btn-primary !h-12 !px-7 !text-base">Launch a coin</Link>
          <a href="#explore" className="btn btn-ghost !h-12 !px-7 !text-base">Explore coins</a>
        </div>
      </section>

      <section className="mt-14 grid gap-4 sm:grid-cols-3">
        {STEPS.map(([title, body], i) => (
          <div key={title} className="card p-6">
            <span className="num grid h-9 w-9 place-items-center rounded-full bg-white/[0.06] text-sm font-bold text-coral">{i + 1}</span>
            <h2 className="mt-4 text-lg font-bold">{title}</h2>
            <p className="mt-1.5 text-sm text-muted">{body}</p>
          </div>
        ))}
      </section>

      <section id="explore" className="mt-16 scroll-mt-28">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <h2 className="text-2xl font-bold">Explore coins</h2>
            <div className="flex gap-2">
              {(["new", "top"] as Sort[]).map((s) => (
                <button key={s} className="chip" aria-pressed={sort === s} onClick={() => setSort(s)}>
                  {s === "new" ? "Newest" : "Most gained"}
                </button>
              ))}
            </div>
          </div>
          <input className="input sm:max-w-xs" placeholder="Search name, ticker or address" aria-label="Search coins" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>

        {tokens.error && <p className="mt-8 text-down">Could not load coins: {tokens.error}</p>}
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tokens.loading && !tokens.data && Array.from({ length: 6 }).map((_, i) => <div key={i} className="card h-[150px] animate-pulse" />)}
          {shown.map((t) => (
            <TokenCard key={t.address} token={t} />
          ))}
        </div>
        {tokens.data && shown.length === 0 && (
          <div className="card mt-6 p-12 text-center">
            <p className="text-xl font-bold">No coins yet</p>
            <p className="mt-1 text-muted">Be the first to launch one. It takes about a minute.</p>
            <Link href="/launch" className="btn btn-primary mt-6">Launch a coin</Link>
          </div>
        )}
      </section>
    </div>
  );
}
