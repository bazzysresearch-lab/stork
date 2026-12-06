"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { TokenCard } from "@/components/TokenCard";
import { getQuoteTokens, listTokens } from "@/lib/chain";
import { useAsync } from "@/lib/hooks";
import { useWallet } from "@/components/Wallet";
import { progressPct } from "@/lib/metrics";

type Sort = "new" | "hot" | "graduated";

export default function ExplorePage() {
  const tokens = useAsync(listTokens, [], 20000);
  const quotes = useAsync(getQuoteTokens, []);
  const [sort, setSort] = useState<Sort>("hot");
  const [quote, setQuote] = useState<string>("all");
  const [search, setSearch] = useState("");
  const { address, kind, open } = useWallet();

  const shown = useMemo(() => {
    let list = tokens.data ?? [];
    if (quote !== "all") list = list.filter((t) => t.quote === quote);
    const q = search.trim().toLowerCase();
    if (q) list = list.filter((t) => t.name.toLowerCase().includes(q) || t.symbol.toLowerCase().includes(q) || t.address.toLowerCase() === q);
    if (sort === "graduated") list = list.filter((t) => t.state === "graduated");
    else list = list.filter((t) => t.state !== "graduated" || sort === "new");
    const sorted = [...list];
    if (sort === "hot") sorted.sort((a, b) => progressPct(b) - progressPct(a));
    else sorted.sort((a, b) => b.launchedAt - a.launchedAt);
    return sorted;
  }, [tokens.data, sort, quote, search]);

  const total = tokens.data?.length ?? 0;
  const graduated = tokens.data?.filter((t) => t.state === "graduated").length ?? 0;

  return (
    <div>
      <section className="relative overflow-hidden rounded-[28px] border border-line px-6 py-14 sm:px-12 sm:py-20" style={{ background: "radial-gradient(700px 380px at 85% 15%, rgba(20,241,149,0.2), transparent 60%), radial-gradient(640px 440px at 10% 95%, rgba(153,69,255,0.36), transparent 60%), #0a0a18" }}>
        <p className="mb-4 inline-flex rounded-full border border-white/20 px-3 py-1 text-xs font-semibold text-white/80">Starknet coins, Solana wallets</p>
        <h1 className="hero-title max-w-3xl text-4xl sm:text-6xl">
          Buy Starknet coins
          <br />
          <span className="grad-text">straight from Phantom.</span>
        </h1>
        <p className="mt-5 max-w-xl text-base text-white/75 sm:text-lg">
          No Starknet wallet. No STRK for gas. Deposit USDC from Solana, trade on a bonding curve, cash out to Solana when you are done.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          {address ? (
            <Link href={kind === "solana" ? "/deposit" : "/bridge"} className="btn btn-primary">{kind === "solana" ? "Deposit from Solana" : "Bridge to Starknet"}</Link>
          ) : (
            <button className="btn btn-primary" onClick={open}>Connect Phantom</button>
          )}
          <Link href="/launch" className="btn btn-ghost">Launch a coin</Link>
        </div>
        <ol className="mt-10 grid max-w-3xl gap-3 sm:grid-cols-3">
          {[
            ["1", "Connect Phantom", "Your Solana key controls a Starknet account made for it."],
            ["2", "Deposit USDC", "From Solana in about a minute, over Circle's own bridge."],
            ["3", "Trade and cash out", "Fees come out of your USDC. Send it back to Solana any time."],
          ].map(([n, t, d]) => (
            <li key={n} className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
              <p className="num text-xs font-bold text-coral">{n}</p>
              <p className="mt-1 font-semibold">{t}</p>
              <p className="mt-1 text-sm text-white/60">{d}</p>
            </li>
          ))}
        </ol>
        <dl className="mt-8 flex flex-wrap gap-x-10 gap-y-4">
          {[
            ["Coins launched", String(total)],
            ["Graduated to Ekubo", String(graduated)],
            ["Pairs", String(quotes.data?.length ?? 0)],
            ["Trading fee", "1%"],
          ].map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs font-semibold uppercase tracking-wider text-white/55">{k}</dt>
              <dd className="num mt-1 text-2xl font-bold">{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="mt-10">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex gap-2">
            {(["hot", "new", "graduated"] as Sort[]).map((s) => (
              <button key={s} className="chip" aria-pressed={sort === s} onClick={() => setSort(s)}>
                {s === "hot" ? "Closest to Ekubo" : s === "new" ? "Newest" : "Graduated"}
              </button>
            ))}
          </div>
          <input className="input lg:max-w-xs" placeholder="Search name, ticker or address" aria-label="Search tokens" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
          <button className="chip" aria-pressed={quote === "all"} onClick={() => setQuote("all")}>All pairs</button>
          {(quotes.data ?? []).map((q) => (
            <button key={q.address} className="chip" aria-pressed={quote === q.address} onClick={() => setQuote(q.address)}>
              <span className="h-2 w-2 rounded-full" style={{ background: q.meta.color }} />
              {q.meta.symbol}
            </button>
          ))}
        </div>

        {tokens.error && <p className="mt-8 text-down">Could not load tokens: {tokens.error}</p>}
        {tokens.loading && !tokens.data && (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="card h-44 animate-pulse" />
            ))}
          </div>
        )}
        {tokens.data && shown.length === 0 && (
          <div className="card mt-6 p-10 text-center">
            <p className="text-lg font-bold">Nothing here yet</p>
            <p className="mt-1 text-muted">Be the first to launch a coin with this pairing.</p>
            <Link href="/launch" className="btn btn-coral mt-5">Launch a coin</Link>
          </div>
        )}
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((t) => (
            <TokenCard key={t.address} token={t} />
          ))}
        </div>
      </section>
    </div>
  );
}
