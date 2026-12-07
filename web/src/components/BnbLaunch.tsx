"use client";

import { useEffect, useState } from "react";
import { useWallet } from "./Wallet";
import { provider } from "@/lib/chain";
import { EXPLORER, TOTAL_SUPPLY, VIRTUAL_TOKEN_RESERVE, isSolarkPair } from "@/lib/config";
import { tokensOutForQuoteIn } from "@/lib/curve";
import { compact, formatUnits, parseUnits, toNumber } from "@/lib/format";
import { BNB_SYMBOL, BSC_EXPLORER, bnbBalance, payBnb, switchToBnb } from "@/lib/evmwallet";
import { txError } from "@/lib/tx";
import type { LaunchpadConfig, QuoteToken } from "@/lib/types";

type Step = { label: string; state: "todo" | "doing" | "done"; link?: string };
type Price = { enabled: boolean; wei?: bigint; buyStrk?: bigint; error?: string };
type LaunchResult = { status: string; token?: string; reason?: string; refundSig?: string; launchTx?: string; retry?: boolean; error?: string };

const PENDING_KEY = "solark:bnbtap";
/** smallest first buy (the server enforces the same): every launch makes a first trade so DexScreener lists it */
const MIN_BUY_WEI = 200_000_000_000_000n;
/** kept in the wallet for BSC's own network fee */
const GAS_ROOM = 300_000_000_000_000n;
const STRK_ADDR = 0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938dn;
const forget = () => window.localStorage.setItem(PENDING_KEY, "");

function coinsFor(quote: QuoteToken, gross: bigint) {
  const net = gross - gross / 100n;
  return gross > 0n ? tokensOutForQuoteIn((quote.virtualQuote * TOTAL_SUPPLY) / VIRTUAL_TOKEN_RESERVE, TOTAL_SUPPLY, net) : 0n;
}

/**
 * One-tap launch paid in BNB on BNB Smart Chain, from an EVM wallet (MetaMask, Rabby, ...).
 * The user sends BNB once; Solark's launcher launches the coin on Starknet, makes the user its
 * creator and sends the first-buy coins to their Solark account. Failed launches are refunded in BNB.
 */
export function BnbLaunch(p: {
  valid: boolean;
  quote: QuoteToken | undefined;
  cfg: LaunchpadConfig | undefined;
  maxPct: number;
  build: () => { name: string; symbol: string; metadataUri: string };
  onLaunched: (token: string | null) => void;
}) {
  const { address, kind, evm } = useWallet();
  const [buy, setBuy] = useState("");
  const [fresh, setFresh] = useState<boolean | null>(null);
  const [bal, setBal] = useState<bigint | null>(null);
  const [price, setPrice] = useState<Price | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const active = kind === "evm" && !!address && !!evm;
  const buyWei = (() => {
    let v = 0n;
    try {
      v = parseUnits(buy || "0", 18);
    } catch {
      /* keep 0 */
    }
    return v > MIN_BUY_WEI ? v : MIN_BUY_WEI;
  })();

  // is the Solark account already on chain? If not, the launcher deploys it (and the price includes its first gas)
  useEffect(() => {
    if (!active) return;
    provider.getClassHashAt(address!).then(() => setFresh(false), () => setFresh(true));
  }, [active, address]);

  useEffect(() => {
    if (!active) return;
    switchToBnb(evm!.provider)
      .then(() => bnbBalance(evm!.provider, evm!.address))
      .then(setBal)
      .catch(() => setBal(null));
  }, [active, evm]);

  useEffect(() => {
    if (!active || fresh === null) return;
    let live = true;
    const t = setTimeout(() => {
      fetch(`/api/launcher?pay=bnb&buy=${buyWei}&fresh=${fresh ? 1 : 0}${p.quote ? `&quote=${p.quote.address}` : ""}`)
        .then((r) => r.json())
        .then((j) => live && setPrice(j.enabled ? { enabled: true, wei: j.wei ? BigInt(j.wei) : undefined, buyStrk: j.buyStrk ? BigInt(j.buyStrk) : undefined, error: j.error } : { enabled: false }))
        .catch(() => live && setPrice({ enabled: false }));
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [active, fresh, buyWei, p.quote]);

  // a paid launch whose page was closed: finish it
  useEffect(() => {
    if (!active || busy) return;
    const saved = window.localStorage.getItem(PENDING_KEY);
    if (!saved) return;
    try {
      const { ticket, hash, symbol } = JSON.parse(saved) as { ticket: string; hash: string; symbol: string };
      void finish(ticket, hash, symbol);
    } catch {
      forget();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  if (!active) return null;

  const strkPair = !!p.quote && BigInt(p.quote.address) === STRK_ADDR;
  const solarkPair = isSolarkPair(p.quote?.address);
  const on = !!price?.enabled && price.wei !== undefined && !price.error;
  const coins = p.quote && on && strkPair && price!.buyStrk ? coinsFor(p.quote, price!.buyStrk) : 0n;
  const pct = (toNumber(coins) / 1_000_000_000) * 100;
  const safePct = p.maxPct * 0.97;
  const tooBig = pct > safePct;
  const need = on ? price!.wei! + GAS_ROOM : 0n;
  const short = on && bal !== null && need > bal;
  const blocked =
    !p.valid ? "Fill in a name and a ticker first"
    : solarkPair ? "A $SOLARK pair launches with SOL from Phantom. Pick another pair to pay with BNB."
    : tooBig ? `Keep the first buy under ${safePct.toFixed(2)}% of supply`
    : price?.error ? price.error
    : price && !price.enabled ? "Paying with BNB is not switched on yet."
    : short ? `Not enough ${BNB_SYMBOL} in your wallet: this needs about ${formatUnits(need, 18, 4)} ${BNB_SYMBOL}`
    : !on ? "Pricing…"
    : null;

  const mark = (i: number, state: Step["state"], link?: string) => setSteps((s) => s.map((x, j) => (j === i ? { ...x, state, link: link ?? x.link } : x)));

  async function finish(ticket: string, hash: string, symbol: string) {
    setBusy(true);
    setError(null);
    setSteps([
      { label: `Pay with ${BNB_SYMBOL} (approved in your wallet)`, state: "done", link: `${BSC_EXPLORER}/tx/${hash}` },
      { label: `Solark launches $${symbol} on Starknet`, state: "doing" },
    ]);
    try {
      let r: LaunchResult | null = null;
      for (let i = 0; i < 30; i++) {
        r = (await fetch("/api/launcher", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "fulfill", ticket, sig: hash }) })
          .then((x) => x.json())
          .catch(() => null)) as LaunchResult | null;
        if (r && (r.status === "launched" || r.status === "refunded" || (r.status === "failed" && !r.retry))) break;
        await new Promise((ok) => setTimeout(ok, 3000));
      }
      if (r?.status === "launched" && r.token) {
        forget();
        mark(1, "done", `${EXPLORER}/tx/${r.launchTx}`);
        p.onLaunched(r.token);
        return;
      }
      if (r?.status === "refunded") {
        forget();
        throw new Error(`The launch did not go through (${r.reason}). Your ${BNB_SYMBOL} was sent back to your wallet.`);
      }
      if (r?.status === "failed" && !r.retry) {
        forget();
        throw new Error(r.reason || "The launch failed");
      }
      throw new Error("Still working on it. Keep this page open or come back to it: the launch finishes by itself.");
    } catch (e) {
      mark(1, "todo");
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function run() {
    if (!address || !evm || !p.quote) return;
    const form = p.build();
    setBusy(true);
    setError(null);
    setSteps([
      { label: `Pay with ${BNB_SYMBOL} (approve in your wallet)`, state: "doing" },
      { label: `Solark launches $${form.symbol} on Starknet`, state: "todo" },
    ]);
    let ticket = "";
    let hash = "";
    try {
      const res = await fetch("/api/launcher", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "order", pay: "bnb", ...form, quote: p.quote.address, buyLamports: buyWei.toString(), evm: evm.address, starknet: address, ...(fresh ? { newAccountKey: evm.publicKey } : {}) }),
      });
      const o = (await res.json()) as { ticket?: string; id?: string; depositAddress?: string; wei?: string; error?: string };
      if (!res.ok || !o.ticket || !o.id || !o.depositAddress || !o.wei) throw new Error(o.error || "Could not price this launch");
      ticket = o.ticket;
      hash = await payBnb(evm.provider, evm.address, o.depositAddress, BigInt(o.wei), o.id);
      window.localStorage.setItem(PENDING_KEY, JSON.stringify({ ticket, hash, symbol: form.symbol }));
    } catch (e) {
      setError(txError(e));
      setBusy(false);
      return;
    }
    await finish(ticket, hash, form.symbol);
  }

  return (
    <div className="card space-y-3 border-coral/40 p-5">
      <div className="flex items-center justify-between">
        <p className="font-bold" style={{ fontFamily: "var(--font-display)" }}>Launch with {BNB_SYMBOL}</p>
        <span className="rounded-full bg-[#F0B90B]/15 px-2.5 py-1 text-[11px] font-bold text-[#F0B90B]">BNB Chain</span>
      </div>
      <div>
        <label className="label" htmlFor="bnbbuy">Your first buy in {BNB_SYMBOL} (optional)</label>
        <div className="relative">
          <input id="bnbbuy" className="input num pr-20" inputMode="decimal" placeholder="0.0" value={buy} onChange={(e) => setBuy(e.target.value.replace(/[^0-9.]/g, ""))} />
          <span className="absolute right-4 top-1/2 -translate-y-1/2 text-sm font-semibold text-muted">{BNB_SYMBOL}</span>
        </div>
        {coins > 0n && <p className={`mt-1 text-sm ${tooBig ? "text-down" : "text-muted"}`}>You get about {compact(toNumber(coins))} coins ({pct.toFixed(2)}% of supply)</p>}
      </div>
      <dl className="space-y-1.5 text-sm">
        <div className="flex justify-between"><dt className="text-muted">Your wallet</dt><dd className="num">{bal !== null ? `${formatUnits(bal, 18, 4)} ${BNB_SYMBOL}` : "…"}</dd></div>
        {fresh && <div className="flex justify-between"><dt className="text-muted">New Solark account</dt><dd className="num">made for you, with 1 STRK for gas</dd></div>}
        <div className="flex justify-between font-semibold"><dt>Total, one payment</dt><dd className="num">{on ? `≈ ${formatUnits(price!.wei!, 18, 5)} ${BNB_SYMBOL}` : "…"}</dd></div>
      </dl>
      {blocked && blocked !== "Pricing…" && <p className="rounded-lg border border-line p-3 text-sm text-muted">{blocked}</p>}
      <button className="btn btn-primary w-full" disabled={busy || !!blocked} onClick={run}>
        {busy ? "Working, keep this page open…" : "Launch in one tap"}
      </button>
      {steps.length > 0 && (
        <ol className="space-y-2 text-sm">
          {steps.map((s, i) => (
            <li key={i} className="flex items-center gap-3">
              <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-md text-[11px] font-bold ${s.state === "done" ? "bg-up text-ink" : s.state === "doing" ? "animate-pulse bg-coral text-white" : "border border-line text-muted"}`}>{s.state === "done" ? "✓" : i + 1}</span>
              <span className={s.state === "todo" ? "text-muted" : ""}>{s.label}</span>
              {s.link && <a className="ml-auto text-xs text-coral hover:underline" href={s.link} target="_blank" rel="noreferrer">View</a>}
            </li>
          ))}
        </ol>
      )}
      {error && <p className="rounded-lg border border-down/40 bg-down/10 p-3 text-sm text-down">{error}</p>}
      <p className="text-xs text-muted">One approval in your wallet. Solark launches the coin on Starknet, makes you its creator and sends your first-buy coins to your Solark account. If the launch fails, your {BNB_SYMBOL} is sent back automatically. The total includes the launch fee and a small service fee.</p>
    </div>
  );
}
