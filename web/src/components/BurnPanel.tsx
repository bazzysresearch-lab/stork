"use client";

import Link from "next/link";
import { useMemo } from "react";
import { getBurns } from "@/lib/chain";
import { EXPLORER } from "@/lib/config";
import { compact, toNumber, usd } from "@/lib/format";
import { useAsync, useUsdPrices } from "@/lib/hooks";
import type { TokenInfo } from "@/lib/types";

/** Home page panel: the platform's fee share buys coins back and burns them. */
export function BurnPanel({ tokens }: { tokens: TokenInfo[] }) {
  const burns = useAsync(() => getBurns(), [], 30000);
  const prices = useUsdPrices();
  const byAddr = useMemo(() => new Map(tokens.map((t) => [t.address, t])), [tokens]);

  const stats = useMemo(() => {
    let spentUsd = 0;
    const coins = new Set<string>();
    for (const b of burns.data ?? []) {
      const t = byAddr.get(b.token);
      coins.add(b.token);
      if (t) spentUsd += toNumber(b.quoteSpent, t.quoteMeta.decimals) * (prices[t.quoteMeta.symbol] ?? 0);
    }
    return { spentUsd, count: burns.data?.length ?? 0, coins: coins.size };
  }, [burns.data, byAddr, prices]);

  const recent = (burns.data ?? []).slice(0, 5);

  return (
    <section aria-label="Buyback and burn" className="card p-6 sm:p-8">
      <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr] lg:items-center">
        <div>
          <p className="inline-flex items-center gap-2 rounded-full border border-coral/30 bg-coral/5 px-3 py-1 text-xs font-semibold text-coral">
            <span aria-hidden="true">🔥</span> Buyback and burn
          </p>
          <h2 className="mt-4 text-2xl font-bold sm:text-3xl">Our fees buy your coin back and burn it.</h2>
          <p className="mt-3 text-sm text-muted sm:text-base">
            Every trade pays a 1% fee. Half goes to the coin&apos;s creator. Solark&apos;s half is used to buy that same coin on its own pool, and every coin bought is burned for good, together with Solark&apos;s share of fees paid in the coin. It runs inside the contract, so nobody holds the money in between, and anyone can trigger it.
          </p>
        </div>
        <div className="grid grid-cols-3 gap-3 text-center">
          <div className="rounded-xl bg-white/[0.03] p-4">
            <p className="num text-xl font-bold sm:text-2xl">{burns.data ? usd(stats.spentUsd) : "…"}</p>
            <p className="mt-1 text-xs text-muted">bought back</p>
          </div>
          <div className="rounded-xl bg-white/[0.03] p-4">
            <p className="num text-xl font-bold sm:text-2xl">{burns.data ? stats.count : "…"}</p>
            <p className="mt-1 text-xs text-muted">burns</p>
          </div>
          <div className="rounded-xl bg-white/[0.03] p-4">
            <p className="num text-xl font-bold sm:text-2xl">{burns.data ? stats.coins : "…"}</p>
            <p className="mt-1 text-xs text-muted">coins burned</p>
          </div>
        </div>
      </div>
      {recent.length > 0 && (
        <ul className="mt-6 divide-y divide-line/60 border-t border-line/60 text-sm">
          {recent.map((b) => {
            const t = byAddr.get(b.token);
            return (
              <li key={b.tx + b.token} className="flex items-center justify-between gap-3 py-2.5">
                <Link href={`/token/${b.token}`} className="font-semibold hover:text-coral">${t?.symbol ?? "coin"}</Link>
                <span className="num text-muted">
                  burned {compact(toNumber(b.tokensBurned))}
                  {t ? ` for ${compact(toNumber(b.quoteSpent, t.quoteMeta.decimals))} ${t.quoteMeta.symbol}` : ""}
                </span>
                <a className="num text-xs text-muted hover:text-white" href={`${EXPLORER}/tx/${b.tx}`} target="_blank" rel="noreferrer">tx ↗</a>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
