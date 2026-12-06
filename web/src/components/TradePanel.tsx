"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useWallet } from "./Wallet";
import { balanceOf, getPoolKey, getPoolPriceX128, provider, type PoolKey } from "@/lib/chain";
import Link from "next/link";
import { CURVE_SUPPLY, EKUBO_APP, PREVIEW_MODE, USDC } from "@/lib/config";
import { feeOf, quoteOutForTokensIn, tokensOutForQuoteIn } from "@/lib/curve";
import { formatUnits, parseUnits } from "@/lib/format";
import { protectedAvailable, protectedBalances, protectedCurveTrade, protectedEkuboSwap, shield, strk20Error, unshield } from "@/lib/strk20";
import { gasReserve, preferGasToken } from "@/lib/phantom";
import { buyCalls, graduateCall, sellCalls, txError } from "@/lib/tx";
import type { LaunchpadConfig, TokenInfo } from "@/lib/types";

const SLIPPAGES = [1, 3, 5, 10];
type Balances = { quote: bigint; token: bigint };
const ZERO: Balances = { quote: 0n, token: 0n };

export function TradePanel({ token, config, onDone }: { token: TokenInfo; config: LaunchpadConfig; onDone: () => void }) {
  const { account, address, wallet, kind, open } = useWallet();
  // protected (STRK20) trading needs a Starknet wallet that holds a viewing key; a Phantom account has none
  const canProtect = protectedAvailable(token) && kind !== "solana";
  const [isProtected, setProtected] = useState(false);
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("");
  const [slippage, setSlippage] = useState(3);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pub, setPub] = useState<Balances>(ZERO);
  const [shielded, setShielded] = useState<Balances>(ZERO);
  const [pool, setPool] = useState<{ key: PoolKey; priceX128: bigint } | null>(null);
  const [tick, setTick] = useState(0);
  // the "Sell" shortcut in the Buy with SOL box opens this panel on its Sell tab
  useEffect(() => {
    const onSell = () => { setSide("sell"); setAmount(""); setError(null); document.getElementById("trade-panel")?.scrollIntoView({ behavior: "smooth", block: "center" }); };
    window.addEventListener("solark:sell", onSell);
    return () => window.removeEventListener("solark:sell", onSell);
  }, []);
  const qd = token.quoteMeta.decimals;
  const graduated = token.state === "graduated";
  const protectedOn = isProtected && canProtect;

  useEffect(() => {
    if (!address) return;
    let alive = true;
    Promise.all([balanceOf(token.quote, address), balanceOf(token.address, address)])
      .then(([quote, tok]) => alive && setPub({ quote, token: tok }))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [address, token, tick]);

  useEffect(() => {
    if (!protectedOn || !wallet) return;
    let alive = true;
    protectedBalances(wallet, [token.quote, token.address])
      .then((b) => alive && setShielded({ quote: b[token.quote], token: b[token.address] }))
      .catch((e) => alive && setError(strk20Error(e)));
    return () => {
      alive = false;
    };
  }, [protectedOn, wallet, token.quote, token.address, tick]);

  useEffect(() => {
    if (!graduated || !protectedOn || PREVIEW_MODE) return;
    let alive = true;
    getPoolKey(token.address)
      .then(async (key) => ({ key, priceX128: await getPoolPriceX128(config.ekuboCore, key) }))
      .then((p) => alive && setPool(p))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [graduated, protectedOn, token.address, config.ekuboCore, tick]);

  // launch tax window still open? (wall clock; the contract decides by block time)
  const taxActive =
    !graduated && token.launchTaxBps > Number(config.tradeFeeBps) && Date.now() / 1000 < token.launchedAt + token.launchTaxSecs + 5;

  const quote = useMemo(() => {
    const raw = parseUnits(amount || "0", side === "buy" ? qd : 18);
    if (raw <= 0n) return { raw, out: 0n, fee: 0n, capped: false };
    if (graduated) {
      // estimate from the Ekubo spot price; the pool charges 1% and large trades move the price
      if (!pool) return { raw, out: 0n, fee: 0n, capped: false };
      const inIsToken0 = BigInt(side === "buy" ? token.quote : token.address) === BigInt(pool.key.token0);
      const gross = inIsToken0 ? (raw * pool.priceX128) >> 128n : pool.priceX128 > 0n ? (raw << 128n) / pool.priceX128 : 0n;
      const fee = gross / 100n;
      return { raw, out: gross - fee, fee: side === "buy" ? raw / 100n : fee, capped: false };
    }
    if (side === "buy") {
      const fee = feeOf(raw, taxActive ? BigInt(token.launchTaxBps) : config.tradeFeeBps);
      let out = tokensOutForQuoteIn(token.quoteReserve, token.tokenReserve, raw - fee);
      const remaining = CURVE_SUPPLY - token.tokensSold;
      const capped = out >= remaining;
      if (capped) out = remaining;
      return { raw, out, fee, capped };
    }
    const gross = quoteOutForTokensIn(token.quoteReserve, token.tokenReserve, raw);
    const fee = feeOf(gross, config.tradeFeeBps);
    return { raw, out: gross - fee, fee, capped: false };
  }, [amount, side, token, config, qd, graduated, pool, taxActive]);

  const finish = useCallback(
    async (hash: string, done: string) => {
      await provider.waitForTransaction(hash);
      setNotice(done);
      setAmount("");
      setTick((t) => t + 1);
      onDone();
    },
    [onDone],
  );

  async function guard(fn: () => Promise<void>, describe: (e: unknown) => string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setError(describe(e));
    } finally {
      setBusy(false);
    }
  }

  const modeToggle = canProtect && (
    <div className="mb-4 flex items-center justify-between rounded-2xl border border-line px-3 py-2">
      <div>
        <div className="text-sm font-bold">Protected trading</div>
        <div className="text-xs text-muted">Trade from your shielded STRK20 balance</div>
      </div>
      <button role="switch" aria-checked={protectedOn} aria-label="Protected trading" onClick={() => { setProtected((v) => !v); setError(null); setNotice(null); }} className={`relative h-7 w-12 rounded-full transition-colors ${protectedOn ? "bg-violet" : "bg-line"}`}>
        <span className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${protectedOn ? "left-6" : "left-1"}`} />
      </button>
    </div>
  );

  if (graduated && !protectedOn) {
    return (
      <div className="card p-5">
        {modeToggle}
        <p className="text-lg font-bold">Graduated to Ekubo</p>
        <p className="mt-1 text-sm text-muted">The bonding curve is finished. Liquidity for this coin is locked in an Ekubo pool and it trades there now.</p>
        <a className="btn btn-coral mt-4 w-full" target="_blank" rel="noreferrer" href={`${EKUBO_APP}/?inputCurrency=${token.quote}&outputCurrency=${token.address}`}>
          Trade on Ekubo
        </a>
      </div>
    );
  }

  if (token.state === "complete") {
    return (
      <div className="card p-5">
        <p className="text-lg font-bold">Curve complete</p>
        <p className="mt-1 text-sm text-muted">Every curve token is sold. Anyone can now move the liquidity to Ekubo, where it is locked for good.</p>
        {error && <p className="mt-3 text-sm text-down">{error}</p>}
        <button
          className="btn btn-coral mt-4 w-full"
          disabled={busy || PREVIEW_MODE}
          onClick={() => (account ? guard(async () => finish((await account.execute(graduateCall(token.address))).transaction_hash, "Graduated"), txError) : open())}
        >
          {busy ? "Confirm in your wallet…" : address ? "Graduate to Ekubo" : "Connect wallet"}
        </button>
      </div>
    );
  }

  const balances = protectedOn ? shielded : pub;
  const balance = side === "buy" ? balances.quote : balances.token;
  const publicBalance = side === "buy" ? pub.quote : pub.token;
  const inToken = side === "buy" ? token.quote : token.address;
  const inDecimals = side === "buy" ? qd : 18;
  const inSymbol = side === "buy" ? token.quoteMeta.symbol : token.symbol;
  const outSymbol = side === "buy" ? token.symbol : token.quoteMeta.symbol;
  const minOut = (quote.out * BigInt(100 - slippage)) / 100n;
  const insufficient = !!address && quote.raw > balance;
  const canShield = protectedOn && insufficient && quote.raw <= publicBalance && quote.raw > 0n;
  const paused = side === "buy" && config.buysPaused && !graduated;
  // launch buy limit: one buy may get at most snipeMaxBuyBps of total supply during the window
  const limitEnds = token.launchedAt + config.snipeWindowSecs;
  const limitCap = (1_000_000_000n * 10n ** 18n * config.snipeMaxBuyBps) / 10_000n;
  const overLimit =
    side === "buy" && !graduated && token.buyLimit && Date.now() / 1000 < limitEnds && quote.out > limitCap;
  const outShielded = side === "buy" ? shielded.token : shielded.quote;
  const outToken = side === "buy" ? token.address : token.quote;

  function submit() {
    if (!account || !address) return open();
    if (protectedOn) {
      if (!wallet) return open();
      return guard(async () => {
        const p = { user: address, token, isBuy: side === "buy", amountIn: quote.raw, minOut };
        const hash = graduated ? await protectedEkuboSwap(wallet, { ...p, poolKey: pool!.key }) : await protectedCurveTrade(wallet, p);
        await finish(hash, `${side === "buy" ? "Bought" : "Sold"} ${token.symbol} from your protected balance`);
      }, strk20Error);
    }
    // a Phantom account repays gas in a token: use the one this trade leaves it holding
    if (kind === "solana") preferGasToken(account, token.quote);
    const calls = side === "buy" ? buyCalls(token.address, token.quote, quote.raw, minOut) : sellCalls(token.address, quote.raw, minOut);
    return guard(async () => finish((await account.execute(calls)).transaction_hash, `${side === "buy" ? "Bought" : "Sold"} ${token.symbol}`), txError);
  }

  return (
    <div id="trade-panel" className={`card scroll-mt-24 p-5 ${protectedOn ? "border-violet/60" : ""}`}>
      {modeToggle}
      <div className="grid grid-cols-2 gap-1 rounded-full border border-line p-1" role="tablist">
        {(["buy", "sell"] as const).map((s) => (
          <button key={s} role="tab" aria-selected={side === s} onClick={() => { setSide(s); setAmount(""); setError(null); }} className={`h-9 rounded-full text-sm font-bold transition-colors ${side === s ? (s === "buy" ? "bg-up text-ink" : "bg-down text-ink") : "text-muted"}`}>
            {s === "buy" ? "Buy" : "Sell"}
          </button>
        ))}
      </div>

      <div className="mt-4">
        <div className="flex justify-between text-xs text-muted">
          <label htmlFor="amount">Amount</label>
          {address && (
            <button className="num hover:text-white" onClick={() => { const keep = kind === "solana" && side === "buy" ? gasReserve(inToken) : 0n; setAmount(formatUnits(balance > keep ? balance - keep : 0n, inDecimals, 6).replace(/,/g, "")); }}>
              {protectedOn ? "Protected" : "Balance"}: {formatUnits(balance, inDecimals, 4)}
            </button>
          )}
        </div>
        <div className="relative mt-1">
          <input id="amount" className="input num h-14 pr-24 text-lg" inputMode="decimal" placeholder="0.0" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
          <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-bold text-muted">{inSymbol}</span>
        </div>
      </div>

      {side === "buy" && taxActive && (
        <p className="mt-3 rounded-2xl border border-down/40 bg-down/10 p-3 text-sm text-down">
          Launch tax is active: buys right now lose {token.launchTaxBps / 100}% to the tax. Wait until {token.launchTaxSecs} seconds after launch to pay the normal fee.
        </p>
      )}
      <dl className="mt-4 space-y-2 text-sm">
        <div className="flex justify-between"><dt className="text-muted">You receive (est.)</dt><dd className="num font-semibold">{formatUnits(quote.out, side === "buy" ? 18 : qd, 4)} {outSymbol}</dd></div>
        <div className="flex justify-between"><dt className="text-muted">{side === "buy" && taxActive ? "Launch tax" : "Fee"} ({graduated ? "1" : side === "buy" && taxActive ? token.launchTaxBps / 100 : Number(config.tradeFeeBps) / 100}%)</dt><dd className="num">{formatUnits(quote.fee, qd, 6)} {token.quoteMeta.symbol}</dd></div>
        <div className="flex items-center justify-between">
          <dt className="text-muted">Max slippage</dt>
          <dd className="flex gap-1">
            {SLIPPAGES.map((s) => (
              <button key={s} aria-pressed={slippage === s} onClick={() => setSlippage(s)} className="num rounded-full border border-line px-2 py-0.5 text-xs text-muted aria-pressed:border-white aria-pressed:text-white">{s}%</button>
            ))}
          </dd>
        </div>
      </dl>

      {overLimit && (
        <p className="mt-3 rounded-2xl border border-down/40 bg-down/10 p-3 text-sm text-down">
          This coin has a buy limit until {new Date(limitEnds * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}: one buy can get at most {formatUnits(limitCap, 18, 0)} {token.symbol} ({Number(config.snipeMaxBuyBps) / 100}% of supply). Lower the amount or wait.
        </p>
      )}
      {quote.capped && <p className="mt-3 text-sm text-coral-soft">{protectedOn ? "This buy is larger than what is left on the curve. Lower the amount, or turn Protected off for the final buy." : "This buy completes the curve. You only pay for the tokens that are left."}</p>}
      {kind === "solana" && side === "sell" && (
        <p className="mt-3 rounded-2xl border border-line p-3 text-sm text-muted">
          Selling pays you in {token.quoteMeta.symbol}, kept in your Solark account. <Link className="font-semibold text-coral hover:underline" href="/deposit">Cash out to SOL</Link>
        </p>
      )}
      {kind === "solana" && side === "buy" && !graduated && insufficient && (
        <p className="mt-3 rounded-2xl border border-line p-3 text-sm text-muted">
          {BigInt(token.quote) === BigInt(USDC) ? (
            <>Top up with USDC from your Solana wallet. <Link className="font-semibold text-coral hover:underline" href="/deposit">Deposit from Solana</Link></>
          ) : (
            <>This coin trades against {token.quoteMeta.symbol}, and deposits from Solana arrive as USDC. Coins paired with USDC can be bought directly.</>
          )}
        </p>
      )}
      {error && <p className="mt-3 rounded-2xl border border-down/40 bg-down/10 p-3 text-sm text-down">{error}</p>}
      {notice && <p className="mt-3 rounded-2xl border border-up/40 bg-up/10 p-3 text-sm text-up">{notice}</p>}

      {canShield ? (
        <button className="btn btn-ghost mt-4 w-full" disabled={busy} onClick={() => wallet && guard(async () => finish(await shield(wallet, inToken, quote.raw), `Shielded ${inSymbol}. You can trade it now.`), strk20Error)}>
          {busy ? "Confirm in your wallet…" : `Shield ${amount} ${inSymbol} first`}
        </button>
      ) : (
        <button className={`btn mt-4 w-full ${side === "buy" ? "btn-primary" : "btn-ghost"}`} disabled={PREVIEW_MODE || busy || paused || (protectedOn && quote.capped) || (graduated && !pool && !PREVIEW_MODE) || (!!address && (quote.raw <= 0n || insufficient || overLimit))} onClick={address ? submit : open}>
          {PREVIEW_MODE ? "Trading opens when the contract is live" : paused ? "Buying is paused" : busy ? (kind === "solana" ? "Approve in Phantom…" : "Confirm in your wallet…") : !address ? "Connect to trade" : overLimit ? "Over the launch buy limit" : insufficient ? `Not enough ${protectedOn ? "protected " : ""}${inSymbol}` : `${side === "buy" ? "Buy" : "Sell"} ${token.symbol}${protectedOn ? " (protected)" : ""}`}
        </button>
      )}

      {protectedOn && address && wallet && (
        <div className="mt-4 rounded-2xl border border-line p-3 text-xs text-muted">
          <div className="flex items-center justify-between">
            <span>Protected {outSymbol}: <span className="num text-white">{formatUnits(outShielded, side === "buy" ? 18 : qd, 4)}</span></span>
            <button className="font-semibold text-coral hover:underline disabled:opacity-40" disabled={busy || outShielded === 0n} onClick={() => guard(async () => finish(await unshield(wallet, outToken, outShielded, address), `Unshielded ${outSymbol} to your wallet`), strk20Error)}>
              Unshield all
            </button>
          </div>
          <p className="mt-2">Shielding and unshielding are public. The trade itself, its size and the price stay visible on the market. What is hidden is the link to your wallet. This is not complete anonymity.</p>
        </div>
      )}
      {!protectedOn && side === "buy" && (
        <p className="mt-3 text-center text-xs text-muted">
          Need {token.quoteMeta.symbol} on Starknet? <a href="/bridge" className="text-coral underline">Bridge funds</a>
        </p>
      )}
    </div>
  );
}
