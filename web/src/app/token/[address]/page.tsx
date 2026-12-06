"use client";

import Link from "next/link";
import { use, useState } from "react";
import { TokenAvatar } from "@/components/Brand";
import { PriceChart } from "@/components/PriceChart";
import { BuyLimitBadge, LaunchTaxBadge, QuoteBadge } from "@/components/TokenCard";
import { SolBuy } from "@/components/SolBuy";
import { TradePanel } from "@/components/TradePanel";
import { getConfig, getToken, getTrades } from "@/lib/chain";
import { EXPLORER, normalizeAddress } from "@/lib/config";
import { compact, formatUnits, shortAddress, timeAgo, toNumber, usd } from "@/lib/format";
import { useAsync, useUsdPrices } from "@/lib/hooks";
import { marketCap, price, progressPct } from "@/lib/metrics";

export default function TokenPage({ params }: { params: Promise<{ address: string }> }) {
  const { address: raw } = use(params);
  let address = raw;
  try {
    address = normalizeAddress(raw);
  } catch {
    /* invalid address handled below */
  }
  const token = useAsync(() => getToken(address), [address], 15000);
  const config = useAsync(getConfig, []);
  const usdPrices = useUsdPrices();
  const trades = useAsync(async () => (token.data ? getTrades(token.data) : []), [token.data?.address, token.data?.quoteReserve.toString()]);

  if (token.loading && !token.data) return <div className="card h-96 animate-pulse" />;
  if (token.error) return <p className="text-down">Could not load this coin: {token.error}</p>;
  if (!token.data || !config.data) {
    return (
      <div className="card p-10 text-center">
        <p className="text-lg font-bold">Coin not found</p>
        <p className="mt-1 text-muted">This address was not launched on Solark.</p>
        <Link className="btn btn-ghost mt-5" href="/">Back to explore</Link>
      </div>
    );
  }
  const t = token.data;
  const pct = progressPct(t);
  const sym = t.quoteMeta.symbol;
  const px = usdPrices[sym] ?? 0;
  const list = [...(trades.data ?? [])].reverse().slice(0, 50);
  const links = [["X", t.meta.twitter], ["Telegram", t.meta.telegram], ["Website", t.meta.website]].filter(([, u]) => u) as [string, string][];

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      <div className="min-w-0 space-y-6">
        <div className="flex flex-wrap items-center gap-4">
          <TokenAvatar symbol={t.symbol} image={t.meta.image} size={64} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-extrabold tracking-tight">{t.name}</h1>
              <span className="num text-muted">${t.symbol}</span>
              <QuoteBadge symbol={sym} color={t.quoteMeta.color} />
              <BuyLimitBadge on={t.buyLimit} />
              <LaunchTaxBadge bps={t.launchTaxBps} secs={t.launchTaxSecs} />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              <CopyAddress address={t.address} />
              <span>by <a className="num hover:text-white" href={`${EXPLORER}/contract/${t.creator}`} target="_blank" rel="noreferrer">{shortAddress(t.creator)}</a></span>
              <span>{timeAgo(t.launchedAt)}</span>
              {links.map(([label, url]) => (
                <a key={label} href={url} target="_blank" rel="noreferrer nofollow" className="text-coral hover:underline">{label}</a>
              ))}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat k="Price" v={px ? usd(price(t) * px) : `${price(t).toPrecision(4)} ${sym}`} sub={px ? `${price(t).toPrecision(4)} ${sym}` : undefined} />
          <Stat k="Market cap" v={px ? usd(marketCap(t) * px) : `${compact(marketCap(t))} ${sym}`} sub={px ? `${compact(marketCap(t))} ${sym}` : undefined} />
          <Stat k="In curve" v={px ? usd(toNumber(t.realQuote, t.quoteMeta.decimals) * px) : `${compact(toNumber(t.realQuote, t.quoteMeta.decimals))} ${sym}`} sub={px ? `${compact(toNumber(t.realQuote, t.quoteMeta.decimals))} ${sym}` : undefined} />
          <Stat k="Trades" v={String(trades.data?.length ?? 0)} />
        </div>

        <div className="card p-4">
          <PriceChart token={t} trades={trades.data ?? []} />
        </div>

        {t.meta.description && <p className="text-muted">{t.meta.description}</p>}

        <div className="card overflow-hidden">
          <h2 className="border-b border-line px-5 py-4 font-bold">Recent trades</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wider text-muted">
                <tr><th className="px-5 py-3">Trader</th><th className="px-3 py-3">Side</th><th className="px-3 py-3 text-right">{sym}</th><th className="px-3 py-3 text-right">{t.symbol}</th><th className="px-5 py-3 text-right">Time</th></tr>
              </thead>
              <tbody className="num">
                {list.map((tr) => (
                  <tr key={tr.txHash + tr.timestamp} className="border-t border-line/60">
                    <td className="px-5 py-2.5"><a href={`${EXPLORER}/tx/${tr.txHash}`} target="_blank" rel="noreferrer" className="hover:text-coral">{shortAddress(tr.trader)}</a></td>
                    <td className={`px-3 py-2.5 font-semibold ${tr.isBuy ? "text-up" : "text-down"}`}>{tr.isBuy ? "Buy" : "Sell"}</td>
                    <td className="px-3 py-2.5 text-right">{formatUnits(tr.quoteAmount, t.quoteMeta.decimals, 4)}</td>
                    <td className="px-3 py-2.5 text-right">{compact(toNumber(tr.tokenAmount))}</td>
                    <td className="px-5 py-2.5 text-right text-muted">{timeAgo(tr.timestamp)}</td>
                  </tr>
                ))}
                {list.length === 0 && <tr><td colSpan={5} className="px-5 py-8 text-center font-sans text-muted">No trades yet. Be the first.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <aside className="space-y-4">
        <SolBuy token={t} config={config.data} onDone={() => { token.reload(); }} />
        <TradePanel token={t} config={config.data} onDone={() => { token.reload(); }} />
        <div className="card p-5">
          <div className="flex items-baseline justify-between">
            <h2 className="font-bold">Bonding curve</h2>
            <span className="num text-sm font-semibold">{pct.toFixed(1)}%</span>
          </div>
          <div className="progress mt-3" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${pct}%` }} /></div>
          <p className="mt-3 text-sm text-muted">
            {t.state === "graduated"
              ? "This coin graduated. Its liquidity is locked on Ekubo and can never be withdrawn."
              : `When the curve is fully sold, about ${compact(toNumber(t.virtualQuote, t.quoteMeta.decimals) * 2.83)} ${sym} and the reserved tokens move into an Ekubo pool and are locked for good.`}
          </p>
        </div>
        <div className="card p-5 text-sm">
          <h2 className="font-bold">Safety facts</h2>
          <ul className="mt-3 space-y-2 text-muted">
            <li>Fixed supply of 1,000,000,000. Nobody can mint more.</li>
            <li>No owner, no transfer tax, no blacklist.</li>
            <li>No presale and no team allocation. The creator buys on the same curve as everyone.</li>
            <li>Liquidity is locked forever after graduation.</li>
          </ul>
          <a className="mt-3 inline-block text-coral hover:underline" href={`${EXPLORER}/contract/${t.address}`} target="_blank" rel="noreferrer">View contract on Voyager</a>
        </div>
      </aside>
    </div>
  );
}

function Stat({ k, v, sub }: { k: string; v: string; sub?: string }) {
  return (
    <div className="card p-4">
      <div className="text-xs font-semibold uppercase tracking-wider text-muted">{k}</div>
      <div className="num mt-1 truncate font-bold">{v}</div>
      {sub && <div className="num truncate text-xs text-muted">{sub}</div>}
    </div>
  );
}

function CopyAddress({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="num inline-flex max-w-full items-center gap-2 rounded-full border border-line px-3 py-1 text-xs hover:border-white hover:text-white"
      title="Copy contract address"
      onClick={() => {
        navigator.clipboard.writeText(address).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      <span className="truncate">CA: {address}</span>
      <span className="shrink-0 font-sans font-bold text-coral">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}
