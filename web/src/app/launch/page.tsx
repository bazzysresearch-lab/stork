"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ImageUpload } from "@/components/ImageUpload";
import { useMemo, useState } from "react";
import { TokenAvatar } from "@/components/Brand";
import { SolLaunch } from "@/components/SolLaunch";
import { BnbLaunch } from "@/components/BnbLaunch";
import { useWallet } from "@/components/Wallet";
import { balanceOf, getConfig, getQuoteTokens, provider, safeUrl } from "@/lib/chain";
import { KNOWN_QUOTES, PREVIEW_MODE, TOTAL_SUPPLY, USDC, VIRTUAL_TOKEN_RESERVE, minFirstBuy, normalizeAddress, isSolarkPair } from "@/lib/config";
import { tokensOutForQuoteIn } from "@/lib/curve";
import { compact, formatUnits, parseUnits, toNumber } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { createTokenCalls, txError } from "@/lib/tx";

export default function LaunchPage() {
  const router = useRouter();
  const { account, address, kind, open } = useWallet();
  const quotes = useAsync(getQuoteTokens, []);
  const config = useAsync(getConfig, []);
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [description, setDescription] = useState("");
  const [image, setImage] = useState("");
  const [uploading, setUploading] = useState(false);
  const [twitter, setTwitter] = useState("");
  const [telegram, setTelegram] = useState("");
  const [website, setWebsite] = useState("");
  const [quoteAddr, setQuoteAddr] = useState<string | null>(null);
  const [buy, setBuy] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // USDC first: it is what Solana buyers bring over
  const quote =
    (quotes.data ?? []).find((q) => q.address === quoteAddr) ??
    (quotes.data ?? []).find((q) => BigInt(q.address) === BigInt(USDC)) ??
    quotes.data?.[0];
  const cfg = config.data;

  const preview = useMemo(() => {
    if (!quote || !cfg) return null;
    let typed = 0n;
    try {
      typed = parseUnits(buy || "0", quote.meta.decimals);
    } catch {
      /* keep 0 */
    }
    // never zero: the first trade is what gets a coin listed on DexScreener and pump.fun
    const gross = typed > minFirstBuy(quote.virtualQuote) ? typed : minFirstBuy(quote.virtualQuote);
    // the coin starts in an Ekubo pool holding the whole supply at the starting price; 1% pool fee
    const net = gross - gross / 100n;
    const out = gross > 0n ? tokensOutForQuoteIn((quote.virtualQuote * TOTAL_SUPPLY) / VIRTUAL_TOKEN_RESERVE, TOTAL_SUPPLY, net) : 0n;
    const pct = (toNumber(out) / 1_000_000_000) * 100;
    const startMcap = (toNumber(quote.virtualQuote, quote.meta.decimals) / toNumber(VIRTUAL_TOKEN_RESERVE)) * 1_000_000_000;
    return { gross, out, pct, startMcap };
  }, [quote, cfg, buy]);

  // wallet balances of the pair token and the launch-fee token, to warn before the wallet popup fails
  const feeToken = cfg?.creationFeeToken;
  const feeMeta = (feeToken && KNOWN_QUOTES[normalizeAddress(feeToken)]) || { symbol: "STRK", decimals: 18 };
  const balances = useAsync(async () => {
    if (PREVIEW_MODE || !address || !quote || !feeToken) return null;
    const [q, f] = await Promise.all([balanceOf(quote.address, address), balanceOf(feeToken, address)]);
    return { q, f };
  }, [address, quote?.address, feeToken]);
  const short = useMemo(() => {
    const b = balances.data;
    if (!b || !cfg || !quote || !preview) return null;
    const same = BigInt(cfg.creationFeeToken) === BigInt(quote.address);
    if (same) {
      const need = preview.gross + cfg.creationFeeAmount;
      return b.q < need ? `You need ${formatUnits(need, quote.meta.decimals, 2)} ${quote.meta.symbol} (first buy plus the launch fee) and a little more for gas. This wallet has ${formatUnits(b.q, quote.meta.decimals, 2)}.` : null;
    }
    if (b.f < cfg.creationFeeAmount) return `The launch fee is ${formatUnits(cfg.creationFeeAmount, feeMeta.decimals, 2)} ${feeMeta.symbol}. This wallet has ${formatUnits(b.f, feeMeta.decimals, 2)} ${feeMeta.symbol}.`;
    if (b.q < preview.gross) return `Your first buy is ${formatUnits(preview.gross, quote.meta.decimals, 4)} ${quote.meta.symbol}. This wallet has ${formatUnits(b.q, quote.meta.decimals, 4)}.`;
    return null;
  }, [balances.data, cfg, quote, preview, feeMeta.symbol, feeMeta.decimals]);

  const maxPct = cfg ? Number(cfg.creatorMaxInitialBuyBps) / 100 : 5;
  // The pool's start price is rounded to Ekubo's tick spacing, so the real fill can be up to ~2.5%
  // larger than this estimate. Keep a margin so a buy shown as allowed never hits the contract's cap.
  const safePct = maxPct * 0.97;
  const tooBig = !!preview && preview.pct > safePct;
  const imageOk = image === "" || !!safeUrl(image);
  const valid = name.trim().length >= 2 && name.length <= 32 && /^[A-Za-z0-9]{2,10}$/.test(symbol) && !!quote && !tooBig && imageOk && !uploading;

  function buildForm() {
    const meta: Record<string, string> = {};
    if (image) meta.image = image.trim();
    if (description) meta.description = description.trim();
    if (twitter) meta.twitter = twitter.trim();
    if (telegram) meta.telegram = telegram.trim();
    if (website.trim()) meta.website = website.trim();
    return { name: name.trim(), symbol: symbol.toUpperCase(), metadataUri: Object.keys(meta).length ? JSON.stringify(meta) : "" };
  }
  const formValid = name.trim().length >= 2 && name.length <= 32 && /^[A-Za-z0-9]{2,10}$/.test(symbol) && !!quote && imageOk && !uploading;

  async function submit() {
    if (!account || !address) return open();
    if (!quote || !cfg || !preview) return;
    setBusy(true);
    setError(null);
    try {
      const meta: Record<string, string> = {};
      if (image) meta.image = image.trim();
      if (description) meta.description = description.trim();
      if (twitter) meta.twitter = twitter.trim();
      if (telegram) meta.telegram = telegram.trim();
      if (website.trim()) meta.website = website.trim();
      const calls = createTokenCalls({
        name: name.trim(),
        symbol: symbol.toUpperCase(),
        metadataUri: Object.keys(meta).length ? JSON.stringify(meta) : "",
        quote: quote.address,
        initialBuy: preview.gross,
        // the starting price snaps to the pool's nearest 2% step
        minTokensOut: (preview.out * 94n) / 100n,
        creationFeeToken: cfg.creationFeeToken,
        creationFeeAmount: cfg.creationFeeAmount,
      });
      const { transaction_hash } = await account.execute(calls);
      const receipt = (await provider.waitForTransaction(transaction_hash)) as unknown as { events?: { from_address: string; keys: string[] }[] };
      const launched = receipt.events?.find((e) => e.keys.length === 4);
      router.push(launched ? `/token/${normalizeAddress(launched.keys[1])}` : "/");
    } catch (e) {
      setError(txError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto grid max-w-5xl gap-8 lg:grid-cols-[1fr_340px]">
      <div>
        <h1 className="hero-title text-4xl">Launch a coin</h1>
        <p className="mt-2 text-muted">One transaction. Fixed supply of 1 billion. No presale, no team allocation, all of it goes into a locked Ekubo pool and trades from the first second.</p>

        <div className="card mt-6 space-y-5 p-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="name">Name</label>
              <input id="name" className="input" maxLength={32} placeholder="Solar Cat" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="symbol">Ticker</label>
              <input id="symbol" className="input num uppercase" maxLength={10} placeholder="SDOG" value={symbol} onChange={(e) => setSymbol(e.target.value.replace(/[^A-Za-z0-9]/g, ""))} />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="desc">Description</label>
            <textarea id="desc" className="input" rows={3} maxLength={280} placeholder="What is this coin about?" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="image">Coin image</label>
            <ImageUpload value={image} onChange={setImage} onBusy={setUploading} />
          </div>

          <fieldset>
            <legend className="label">Pair with</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {/* $SOLARK first: Solark's own token */}
              {[...(quotes.data ?? [])].sort((x, y) => Number(isSolarkPair(y.address)) - Number(isSolarkPair(x.address))).map((q) => (
                <button key={q.address} type="button" aria-pressed={quote?.address === q.address} onClick={() => setQuoteAddr(q.address)} className={`rounded-2xl border p-3 text-left transition-colors aria-pressed:border-coral aria-pressed:bg-coral/10 ${isSolarkPair(q.address) ? "border-coral/50" : "border-line"}`}>
                  <div className="flex items-center gap-2 font-bold">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: q.meta.color }} />
                    {isSolarkPair(q.address) ? "$SOLARK" : q.meta.symbol}
                  </div>
                  <div className="mt-0.5 truncate text-xs text-muted">{isSolarkPair(q.address) ? "Solark's own token" : q.meta.name}</div>
                </button>
              ))}
            </div>
            {quote && isSolarkPair(quote.address) && (
              <p className="mt-2 rounded-lg border border-coral/40 bg-coral/10 p-3 text-sm">
                Paired with $SOLARK: your coin trades against Solark&apos;s own token. Every buy from Phantom buys real $SOLARK on Solana, and sellers get $SOLARK back in Phantom. <Link className="text-coral hover:underline" href="/solark">How it works</Link>
              </p>
            )}
            <p className="mt-2 text-sm text-muted">Buyers pay in this token, the Ekubo pool is priced in it, and your creator fees are paid in it.</p>
          </fieldset>

          <div>
            <label className="label" htmlFor="buy">Your first buy (optional, max {maxPct}% of supply)</label>
            <div className="relative">
              <input id="buy" className="input num pr-20" inputMode="decimal" placeholder="0.0" value={buy} onChange={(e) => setBuy(e.target.value.replace(/[^0-9.]/g, ""))} />
              <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-semibold text-muted">{quote?.meta.symbol}</span>
            </div>
            {preview && preview.out > 0n && (
              <p className={`mt-1 text-sm ${tooBig ? "text-down" : "text-muted"}`}>
                You get about {compact(toNumber(preview.out))} {symbol.toUpperCase() || "tokens"} ({preview.pct.toFixed(2)}% of supply){tooBig ? `. Keep it under ${safePct.toFixed(2)}% (the limit is ${maxPct}%).` : ""}
              </p>
            )}
          </div>

          <details className="rounded-2xl border border-line p-4">
            <summary className="cursor-pointer text-sm font-semibold">Social links (optional)</summary>
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <input className="input" aria-label="X link" placeholder="https://x.com/…" value={twitter} onChange={(e) => setTwitter(e.target.value)} />
              <input className="input" aria-label="Telegram link" placeholder="https://t.me/…" value={telegram} onChange={(e) => setTelegram(e.target.value)} />
              <input className="input" aria-label="Website" placeholder="https://…" value={website} onChange={(e) => setWebsite(e.target.value)} />
            </div>
          </details>

          {kind === "solana" && (
            <SolLaunch valid={formValid} quote={quote} cfg={cfg ?? undefined} maxPct={maxPct} build={buildForm} onLaunched={(t) => router.push(t ? `/token/${t}` : "/")} />
          )}
          {kind === "evm" && (
            <BnbLaunch valid={formValid} quote={quote} cfg={cfg ?? undefined} maxPct={maxPct} build={buildForm} onLaunched={(t) => router.push(t ? `/token/${t}` : "/")} />
          )}
          {kind === "evm" && <p className="text-center text-xs text-muted">Or, if your Solark account already holds the pair token, launch with it directly:</p>}
          {kind === "solana" && <p className="text-center text-xs text-muted">Or, if your Solark account already holds the pair token, launch with it directly:</p>}
          {short && <p className="rounded-2xl border border-down/40 bg-down/10 p-3 text-sm text-down">Not enough balance. {short}</p>}
          {error && <p className="rounded-2xl border border-down/40 bg-down/10 p-3 text-sm text-down">{error}</p>}
          <button className="btn btn-coral w-full" disabled={PREVIEW_MODE || busy || (!!address && (!valid || !!short)) || cfg?.launchesPaused} onClick={submit}>
            {PREVIEW_MODE ? "Launching opens when the contract is live" : cfg?.launchesPaused ? "Launches are paused" : busy ? "Confirm in your wallet…" : address ? "Launch coin" : "Connect wallet to launch"}
          </button>
        </div>
      </div>

      <aside className="space-y-4 lg:pt-24">
        <div className="card p-5">
          <div className="flex items-center gap-3">
            <TokenAvatar symbol={symbol || "ST"} image={imageOk ? safeUrl(image) : undefined} size={56} />
            <div className="min-w-0">
              <div className="truncate text-lg font-bold">{name || "Your coin"}</div>
              <div className="num text-sm text-muted">${(symbol || "TICKER").toUpperCase()} / {quote?.meta.symbol ?? "…"}</div>
            </div>
          </div>
          <dl className="mt-5 space-y-2.5 text-sm">
            <Row k="Supply" v="1,000,000,000" />
            <Row k="Starting market cap" v={preview && quote ? `${compact(preview.startMcap)} ${quote.meta.symbol}` : "…"} />
            <Row k="Liquidity" v="Locked on Ekubo" />
            <Row k="Trading fee" v="1%" />
            <Row k="Your share of fees" v={cfg ? `${Number(cfg.creatorShareBps) / 100}%` : "…"} />
            <Row k="Launch fee" v={cfg ? `${formatUnits(cfg.creationFeeAmount, feeMeta.decimals, 2)} ${feeMeta.symbol}` : "…"} />
          </dl>
        </div>
      </aside>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted">{k}</dt>
      <dd className="num font-semibold">{v}</dd>
    </div>
  );
}
