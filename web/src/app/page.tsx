"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { TokenAvatar } from "@/components/Brand";
import { useWallet } from "@/components/Wallet";
import { getQuoteTokens, listTokens } from "@/lib/chain";
import { compact, timeAgo, usd } from "@/lib/format";
import { useAsync, useUsdPrices } from "@/lib/hooks";
import { marketCap, progressPct } from "@/lib/metrics";
import type { TokenInfo } from "@/lib/types";

type Sort = "new" | "hot" | "graduated";

function Row({ t, rank, px }: { t: TokenInfo; rank: number; px: number }) {
  const pct = progressPct(t);
  return (
    <Link href={`/token/${t.address}`} className="board-row">
      <span className="num hide-sm text-xs text-muted">{String(rank).padStart(2, "0")}</span>
      <span className="flex min-w-0 items-center gap-3">
        <TokenAvatar symbol={t.symbol} image={t.meta.image} size={36} />
        <span className="min-w-0">
          <span className="block truncate font-semibold">{t.name}</span>
          <span className="num block text-xs text-muted">${t.symbol}</span>
        </span>
      </span>
      <span className="num hide-sm text-xs font-semibold" style={{ color: t.quoteMeta.color }}>{t.quoteMeta.symbol}</span>
      <span className="num text-right text-sm font-semibold sm:text-left">{px ? usd(marketCap(t) * px) : `${compact(marketCap(t))} ${t.quoteMeta.symbol}`}</span>
      <span className="hide-sm">
        <span className="progress block" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Bonding curve progress">
          <span style={{ width: `${pct}%` }} />
        </span>
        <span className="mt-1 block text-xs text-muted">{t.state === "graduated" ? "On Ekubo" : t.state === "complete" ? "Ready to graduate" : `${pct.toFixed(1)}% to Ekubo`}</span>
      </span>
      <span className="num hide-sm text-right text-xs text-muted">{timeAgo(t.launchedAt)}</span>
    </Link>
  );
}

const FLOW: [string, string, string][] = [
  ["Solana", "Buyer pays SOL in Phantom", "One normal Solana payment. No new wallet, no seed phrase."],
  ["Crossing", "SOL crosses to Starknet", "The Hyperlane bridge lands it in the buyer's own Starknet account in seconds, then it is swapped to the coin's pair token."],
  ["Starknet", "The buy settles on your curve", "Approved in Phantom. Gas comes out of the same funds."],
];

export default function BoardPage() {
  const tokens = useAsync(listTokens, [], 20000);
  const quotes = useAsync(getQuoteTokens, []);
  const prices = useUsdPrices();
  const { address, kind, open } = useWallet();
  const [sort, setSort] = useState<Sort>("hot");
  const [quote, setQuote] = useState<string>("all");
  const [search, setSearch] = useState("");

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
      <section className="grid gap-8 lg:grid-cols-[1.15fr_0.85fr] lg:items-center">
        <div>
          <p className="eyebrow">Starknet launchpad for Solana buyers</p>
          <h1 className="hero-title mt-4 text-[44px] sm:text-[68px]">
            Launch on Starknet.
            <br />
            <span className="grad-text">Buyers pay with SOL.</span>
          </h1>
          <p className="mt-5 max-w-xl text-base text-white/70 sm:text-lg">
            Your coin lives on Starknet with liquidity locked on Ekubo. Anyone on Solana can buy it from Phantom, with SOL, without ever installing a Starknet wallet.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <Link href="/launch" className="btn btn-primary">Launch a coin</Link>
            {address ? (
              <Link href={kind === "solana" ? "/deposit" : "/bridge"} className="btn btn-ghost">{kind === "solana" ? "Add funds from Solana" : "Bridge to Starknet"}</Link>
            ) : (
              <button className="btn btn-ghost" onClick={open}>Connect Phantom</button>
            )}
          </div>
          <dl className="mt-9 grid max-w-lg grid-cols-4 divide-x divide-line border-y border-line">
            {[
              ["Coins", String(total)],
              ["On Ekubo", String(graduated)],
              ["Pairs", String(quotes.data?.length ?? 0)],
              ["Fee", "1%"],
            ].map(([k, v]) => (
              <div key={k} className="px-3 py-3 first:pl-0">
                <dt className="eyebrow">{k}</dt>
                <dd className="num mt-1 text-xl font-bold">{v}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="card relative overflow-hidden p-5">
          <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full" style={{ background: "radial-gradient(closest-side, rgba(20,241,149,0.18), transparent)" }} />
          <p className="eyebrow">How a Solana buy works</p>
          <ol className="mt-4">
            {FLOW.map(([where, title, body], i) => (
              <li key={where} className="relative flex gap-4 pb-5 last:pb-0">
                {i < FLOW.length - 1 && <span className="absolute left-[13px] top-7 h-full w-px bg-line" />}
                <span className="num relative z-10 grid h-7 w-7 shrink-0 place-items-center rounded-md border border-line bg-ink text-xs font-bold text-coral">{i + 1}</span>
                <span>
                  <span className="eyebrow">{where}</span>
                  <span className="mt-0.5 block font-semibold">{title}</span>
                  <span className="mt-0.5 block text-sm text-muted">{body}</span>
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-4 border-t border-line pt-3 text-xs text-muted">Selling works the same way back: coin to pair token on Starknet, then out to SOL.</p>
        </div>
      </section>

      <section className="mt-12">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="eyebrow">The board</p>
            <div className="mt-2 flex gap-2">
              {(["hot", "new", "graduated"] as Sort[]).map((s) => (
                <button key={s} className="chip" aria-pressed={sort === s} onClick={() => setSort(s)}>
                  {s === "hot" ? "Closest to Ekubo" : s === "new" ? "Newest" : "Graduated"}
                </button>
              ))}
            </div>
          </div>
          <input className="input lg:max-w-xs" placeholder="Search name, ticker or address" aria-label="Search coins" value={search} onChange={(e) => setSearch(e.target.value)} />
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

        {tokens.error && <p className="mt-8 text-down">Could not load coins: {tokens.error}</p>}
        <div className="card mt-4 overflow-hidden">
          <div className="board-row eyebrow !py-2.5">
            <span className="hide-sm">#</span>
            <span>Coin</span>
            <span className="hide-sm">Pair</span>
            <span className="text-right sm:text-left">Market cap</span>
            <span className="hide-sm">Curve</span>
            <span className="hide-sm text-right">Age</span>
          </div>
          {tokens.loading && !tokens.data && Array.from({ length: 5 }).map((_, i) => <div key={i} className="h-[61px] animate-pulse border-b border-line bg-white/[0.02]" />)}
          {shown.map((t, i) => (
            <Row key={t.address} t={t} rank={i + 1} px={prices[t.quoteMeta.symbol] ?? 0} />
          ))}
          {tokens.data && shown.length === 0 && (
            <div className="p-10 text-center">
              <p className="text-lg font-bold">Nothing here yet</p>
              <p className="mt-1 text-muted">Be the first to launch a coin with this pairing.</p>
              <Link href="/launch" className="btn btn-coral mt-5">Launch a coin</Link>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
