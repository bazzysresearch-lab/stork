"use client";

import Link from "next/link";
import { TokenAvatar } from "./Brand";
import { compact, shortAddress, timeAgo, usd } from "@/lib/format";
import { useUsdPrices } from "@/lib/hooks";
import { marketCap } from "@/lib/metrics";
import type { TokenInfo } from "@/lib/types";

export function QuoteBadge({ symbol, color }: { symbol: string; color: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-xs font-semibold" style={{ color }}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />
      {symbol}
    </span>
  );
}

export function TokenCard({ token }: { token: TokenInfo }) {
  const px = useUsdPrices()[token.quoteMeta.symbol] ?? 0;
  return (
    <Link href={`/token/${token.address}`} className="card card-hover block p-5">
      <div className="flex items-start gap-3">
        <TokenAvatar symbol={token.symbol} image={token.meta.image} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-lg font-bold">{token.name}</h3>
            <span className="num text-xs text-muted">${token.symbol}</span>
          </div>
          <p className="mt-0.5 line-clamp-2 text-sm text-muted">{token.meta.description || `Created by ${shortAddress(token.creator)}`}</p>
        </div>
      </div>
      <div className="mt-5 flex items-end justify-between">
        <div>
          <div className="text-xs text-muted">Market cap</div>
          <div className="num text-lg font-bold">{px ? usd(marketCap(token) * px) : `${compact(marketCap(token))} ${token.quoteMeta.symbol}`}</div>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted">
          <QuoteBadge symbol={token.quoteMeta.symbol} color={token.quoteMeta.color} />
          <span>{timeAgo(token.launchedAt)}</span>
        </div>
      </div>
      <div className="mt-4 flex items-center justify-between border-t border-line pt-3 text-sm">
        <span className="text-muted">Liquidity locked on Ekubo</span>
        <span className="font-semibold text-coral">Buy with SOL</span>
      </div>
    </Link>
  );
}
