"use client";

import { useState } from "react";
import { getBurns, provider } from "@/lib/chain";
import { compact, toNumber } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { preferGasToken } from "@/lib/phantom";
import { burnNowCalls, txError } from "@/lib/tx";
import type { TokenInfo } from "@/lib/types";
import { useWallet } from "./Wallet";

/** Coin page: how much of this coin the platform's fees have burned, and a button to burn now. */
export function BurnCard({ token }: { token: TokenInfo }) {
  const burns = useAsync(() => getBurns(token.address), [token.address], 30000);
  const { account, kind, open } = useWallet();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const burned = (burns.data ?? []).reduce((s, b) => s + b.tokensBurned, 0n);
  const spent = (burns.data ?? []).reduce((s, b) => s + b.quoteSpent, 0n);
  const pct = (toNumber(burned) / 1_000_000_000) * 100;

  async function burnNow() {
    if (!account) return open();
    setBusy(true);
    setNote(null);
    try {
      if (kind === "solana") preferGasToken(account, token.quote);
      const { transaction_hash } = await account.execute(burnNowCalls(token.address));
      setNote("Sent. The burn shows here once the network confirms it.");
      await provider.waitForTransaction(transaction_hash);
      burns.reload();
    } catch (e) {
      setNote(txError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card p-5 text-sm">
      <h2 className="flex items-center gap-2 font-bold"><span aria-hidden="true">🔥</span> Buyback and burn</h2>
      <p className="mt-2 text-muted">Solark&apos;s half of this coin&apos;s trading fees buys it back and burns it.</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-white/[0.03] p-3">
          <p className="num text-lg font-bold">{burns.data ? compact(toNumber(burned)) : "…"}</p>
          <p className="text-xs text-muted">burned ({pct < 0.01 && pct > 0 ? "<0.01" : pct.toFixed(2)}% of supply)</p>
        </div>
        <div className="rounded-xl bg-white/[0.03] p-3">
          <p className="num text-lg font-bold">{burns.data ? compact(toNumber(spent, token.quoteMeta.decimals)) : "…"}</p>
          <p className="text-xs text-muted">{token.quoteMeta.symbol} spent buying back</p>
        </div>
      </div>
      <button className="btn btn-ghost mt-3 w-full" disabled={busy} onClick={burnNow}>
        {busy ? "Burning…" : "Burn now"}
      </button>
      <p className="mt-2 text-xs text-muted">Anyone can press it. It collects the fees waiting in the pool and burns the platform&apos;s share. You only pay the network fee.</p>
      {note && <p className="mt-2 text-xs">{note}</p>}
    </div>
  );
}
