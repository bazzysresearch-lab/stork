import Link from "next/link";
import { TokenAvatar } from "./Brand";
import { compact, shortAddress, timeAgo } from "@/lib/format";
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

export function TokenCard({ token }: { token: TokenInfo }) {
  const pct = progressPct(token);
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
        <QuoteBadge symbol={token.quoteMeta.symbol} color={token.quoteMeta.color} />
        <span className="num font-semibold">
          {compact(marketCap(token))} <span className="text-muted">{token.quoteMeta.symbol} mcap</span>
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
