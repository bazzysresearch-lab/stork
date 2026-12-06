"use client";

import { getQuoteTokens } from "@/lib/chain";
import { EXPLORER, VIRTUAL_TOKEN_RESERVE } from "@/lib/config";
import { compact, shortAddress, toNumber } from "@/lib/format";
import { useAsync } from "@/lib/hooks";

const RULES: [string, string][] = [
  ["Liquidity", "At least $100k in its main Ekubo pool against USDC, STRK or ETH."],
  ["Depth", "A $10k trade moves the price less than 2%."],
  ["Volume", "At least $250k traded over the last 30 days."],
  ["Age", "Live for at least 60 days."],
  ["Contract", "Standard ERC20. No transfer tax, no blacklist, no pause. Upgrade powers held by a known team."],
  ["Price feed", "A time-weighted Ekubo price is available."],
];

export default function QuoteTokensPage() {
  const quotes = useAsync(getQuoteTokens, []);
  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="hero-title text-4xl">Quote tokens</h1>
      <p className="mt-2 max-w-2xl text-muted">
        Any coin on Stork can be paired with any token on this list. Buyers pay in the quote token, the curve and the Ekubo pool are priced in it, and creator fees are paid in it.
      </p>

      <div className="card mt-6 overflow-hidden">
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase tracking-wider text-muted">
            <tr><th className="px-5 py-3">Token</th><th className="px-3 py-3">Contract</th><th className="px-3 py-3 text-right">Starting market cap</th><th className="px-5 py-3 text-right">Graduates at</th></tr>
          </thead>
          <tbody>
            {(quotes.data ?? []).map((q) => {
              const start = (toNumber(q.virtualQuote, q.meta.decimals) / toNumber(VIRTUAL_TOKEN_RESERVE)) * 1_000_000_000;
              return (
                <tr key={q.address} className="border-t border-line/60">
                  <td className="px-5 py-3"><span className="flex items-center gap-2 font-bold"><span className="h-2.5 w-2.5 rounded-full" style={{ background: q.meta.color }} />{q.meta.symbol}<span className="font-normal text-muted">{q.meta.name}</span></span></td>
                  <td className="num px-3 py-3"><a className="hover:text-coral" href={`${EXPLORER}/contract/${q.address}`} target="_blank" rel="noreferrer">{shortAddress(q.address)}</a></td>
                  <td className="num px-3 py-3 text-right">{compact(start)} {q.meta.symbol}</td>
                  <td className="num px-5 py-3 text-right">≈ {compact(start * 13.7)} {q.meta.symbol}</td>
                </tr>
              );
            })}
            {quotes.loading && <tr><td colSpan={4} className="px-5 py-8 text-center text-muted">Loading…</td></tr>}
          </tbody>
        </table>
      </div>

      <h2 className="mt-10 text-xl font-bold">How a token gets listed</h2>
      <p className="mt-1 text-muted">A token is added when it passes every check below. The list is enforced by the launch contract, and changes are made by the Stork multisig.</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {RULES.map(([k, v]) => (
          <div key={k} className="card p-4">
            <div className="text-sm font-bold">{k}</div>
            <div className="mt-1 text-sm text-muted">{v}</div>
          </div>
        ))}
      </div>
      <p className="mt-6 text-sm text-muted">
        If a token later falls below the bar, new launches against it are paused. Coins already paired with it keep trading, because their liquidity is locked. A coin shares the risks of its quote token: if the quote token loses value, so does everything priced in it.
      </p>
    </div>
  );
}
