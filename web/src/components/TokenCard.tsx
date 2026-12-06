"use client";

import Link from "next/link";
import { TokenAvatar } from "./Brand";
import { compact, shortAddress, timeAgo, usd } from "@/lib/format";
import { useUsdPrices } from "@/lib/hooks";
import { marketCap, progressPct } from "@/lib/metrics";
import type { TokenInfo } from "@/lib/types";

export function QuoteBadge({ symbol, color }: { symbol: string; color: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-xs font-semibold" style={{ color }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />
      {symbol}
    </span>
  );
}

/** Shows whether the creator kept the launch buy limit on for this coin. */
export function BuyLimitBadge({ on, pct = 2 }: { on: boolean; pct?: number }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-semibold ${on ? "border-line text-muted" : "border-coral/60 text-coral"}`}
      title={on ? `Each buy is capped at ${pct}% of supply during the launch window.` : "The creator switched the launch buy limit off. Anyone can buy any size from the first block."}
    >
      {on ? `${pct}% buy limit: on` : `${pct}% buy limit: off`}
    </span>
  );
}

/** Shows a coin's launch tax, if its creator set one. */
export function LaunchTaxBadge({ bps, secs }: { bps: number; secs: number }) {
  if (!bps || !secs) return null;
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-xs font-semibold text-muted"
      title={`Buys in the first ${secs} seconds after launch pay a ${bps / 100}% tax instead of the normal fee. It is aimed at sniper bots and goes to the creator and Stork like other fees.`}
    >
      {bps / 100}% tax first {secs}s
    </span>
  );
}

export function TokenCard({ token }: { token: TokenInfo }) {
  const pct = progressPct(token);
  const px = useUsdPrices()[token.quoteMeta.symbol] ?? 0;
  return (
    <Link href={`/token/${token.address}`} className="card card-hover block p-4">
      <div className="flex items-start gap-3">
        <TokenAvatar symbol={token.symbol} image={token.meta.image} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate font-bold">{token.name}</h3>
            <span className="num text-xs text-muted">${token.symbol}</span>
          </div>
          <p className="mt-0.5 line-clamp-2 text-sm text-muted">{token.meta.description || `Created by ${shortAddress(token.creator)}`}</p>
        </div>
      </div>
      <div className="mt-4 flex items-center justify-between text-sm">
        <span className="flex flex-wrap items-center gap-1.5">
          <QuoteBadge symbol={token.quoteMeta.symbol} color={token.quoteMeta.color} />
          <BuyLimitBadge on={token.buyLimit} />
          <LaunchTaxBadge bps={token.launchTaxBps} secs={token.launchTaxSecs} />
        </span>
        <span className="num font-semibold">
          {px ? usd(marketCap(token) * px) : compact(marketCap(token))} <span className="text-muted">{px ? "mcap" : `${token.quoteMeta.symbol} mcap`}</span>
        </span>
      </div>
      <div className="mt-3">
        <div className="progress" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Bonding curve progress">
          <span style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-1.5 flex justify-between text-xs text-muted">
          <span>{token.state === "graduated" ? "Graduated to Ekubo" : token.state === "complete" ? "Ready to graduate" : `${pct.toFixed(1)}% to Ekubo`}</span>
          <span>{timeAgo(token.launchedAt)}</span>
        </div>
      </div>
    </Link>
  );
}
