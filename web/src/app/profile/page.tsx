"use client";

import { useState } from "react";
import { TokenCard } from "@/components/TokenCard";
import { useWallet } from "@/components/Wallet";
import Link from "next/link";
import { balanceOf, creatorFees, legacyCreatorFees, listTokens, provider } from "@/lib/chain";
import { PREVIEW_MODE, USDC } from "@/lib/config";
import { formatUnits } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { collectAndClaimCalls, txError } from "@/lib/tx";

export default function ProfilePage() {
  const { address, account, kind, open } = useWallet();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const data = useAsync(async () => {
    if (!address) return null;
    const all = await listTokens();
    const mine = all.filter((t) => BigInt(t.creator) === BigInt(address));
    // fees can be owed in each coin's quote token and, after graduation, in the coin itself
    const feeTokens = new Map<string, { symbol: string; decimals: number }>();
    for (const t of mine) {
      feeTokens.set(t.quote, { symbol: t.quoteMeta.symbol, decimals: t.quoteMeta.decimals });
      if (t.state === "graduated") feeTokens.set(t.address, { symbol: t.symbol, decimals: 18 });
    }
    const fees = await Promise.all([...feeTokens.entries()].map(async ([token, m]) => ({ token, ...m, amount: await creatorFees(address, token) })));
    // coins held: a Solana wallet cannot show Starknet coins, so the profile does
    const balances = PREVIEW_MODE ? [] : await Promise.all(all.map((t) => balanceOf(t.address, address).catch(() => 0n)));
    const held = all.map((t, i) => ({ token: t, amount: balances[i] ?? 0n })).filter((h) => h.amount > 0n);
    const usdc = PREVIEW_MODE ? 0n : await balanceOf(USDC, address).catch(() => 0n);
    return { mine, fees, held, usdc };
  }, [address]);

  const legacy = useAsync(async () => (address ? legacyCreatorFees(address) : []), [address]);

  async function claimLegacy() {
    if (!account || !legacy.data?.length) return;
    setBusy(true);
    setError(null);
    try {
      const calls = legacy.data.map((f) => ({ contractAddress: f.launchpad, entrypoint: "claim_creator_fees", calldata: [f.token] }));
      const { transaction_hash } = await account.execute(calls);
      await provider.waitForTransaction(transaction_hash);
      legacy.reload();
    } catch (e) {
      setError(txError(e));
    } finally {
      setBusy(false);
    }
  }

  if (!address) {
    return (
      <div className="card mx-auto max-w-md p-10 text-center">
        <h1 className="text-xl font-bold">Your profile</h1>
        <p className="mt-1 text-muted">Connect to see the coins you hold, the coins you launched and your creator fees.</p>
        <button className="btn btn-primary mt-5" onClick={() => open()}>Connect</button>
      </div>
    );
  }

  const mine = data.data?.mine ?? [];
  const fees = data.data?.fees ?? [];
  const graduated = mine.filter((t) => t.state === "graduated");

  async function claim() {
    if (!account) return;
    setBusy(true);
    setError(null);
    try {
      const calls = collectAndClaimCalls(graduated.map((t) => t.address), fees.map((f) => f.token));
      const { transaction_hash } = await account.execute(calls);
      await provider.waitForTransaction(transaction_hash);
      data.reload();
    } catch (e) {
      setError(txError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1 className="hero-title text-4xl">Your profile</h1>
      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_340px]">
        <section>
          {kind === "solana" && (
            <div className="card mb-6 flex flex-wrap items-center justify-between gap-4 p-5">
              <div>
                <p className="text-sm text-muted">Solark balance</p>
                <p className="num mt-1 text-2xl font-bold">{data.data ? formatUnits(data.data.usdc, 6, 2) : "…"} <span className="text-base text-muted">USDC</span></p>
              </div>
              <div className="flex gap-2">
                <Link href="/deposit" className="btn btn-primary">Deposit</Link>
                <Link href="/deposit" className="btn btn-ghost">Cash out</Link>
              </div>
            </div>
          )}
          <h2 className="font-bold">Coins you hold</h2>
          {!data.loading && (data.data?.held.length ?? 0) === 0 && <p className="card mt-4 p-8 text-center text-muted">No coins yet. <Link className="text-coral hover:underline" href="/">Find one</Link></p>}
          <ul className="mt-4 space-y-2">
            {(data.data?.held ?? []).map((h) => (
              <li key={h.token.address}>
                <Link href={`/token/${h.token.address}`} className="card card-hover flex items-center justify-between gap-3 px-5 py-3">
                  <span className="font-semibold">{h.token.name} <span className="text-muted">${h.token.symbol}</span></span>
                  <span className="num font-semibold">{formatUnits(h.amount, 18, 2)}</span>
                </Link>
              </li>
            ))}
          </ul>
          <h2 className="mt-8 font-bold">Coins you launched</h2>
          {data.loading && <div className="card mt-4 h-40 animate-pulse" />}
          {!data.loading && mine.length === 0 && <p className="card mt-4 p-8 text-center text-muted">You have not launched a coin yet.</p>}
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {mine.map((t) => (
              <TokenCard key={t.address} token={t} />
            ))}
          </div>
        </section>
        <aside className="card h-fit p-5">
          <h2 className="font-bold">Creator fees</h2>
          <p className="mt-1 text-sm text-muted">You earn half of the trading fees on your coins' Ekubo pools.</p>
          <dl className="mt-4 space-y-2 text-sm">
            {fees.map((f) => (
              <div key={f.token} className="flex justify-between">
                <dt className="text-muted">{f.symbol}</dt>
                <dd className="num font-semibold">{formatUnits(f.amount, f.decimals, 6)}</dd>
              </div>
            ))}
            {fees.length === 0 && <p className="text-muted">Nothing to claim yet.</p>}
          </dl>
          {graduated.length > 0 && <p className="mt-3 text-xs text-muted">Fees build up in each coin's Ekubo pool. Claiming collects them first, so press Claim even if the list looks empty.</p>}
          {error && <p className="mt-3 text-sm text-down">{error}</p>}
          <button className="btn btn-coral mt-4 w-full" disabled={PREVIEW_MODE || busy || (fees.length === 0 && graduated.length === 0)} onClick={claim}>
            {busy ? "Confirm in your wallet…" : "Claim all"}
          </button>
          {(legacy.data?.length ?? 0) > 0 && (
            <div className="mt-5 border-t border-line pt-4">
              <h3 className="text-sm font-bold">From the earlier launchpad</h3>
              <p className="mt-1 text-xs text-muted">Fees your coins earned before the launchpad was upgraded.</p>
              <dl className="mt-3 space-y-2 text-sm">
                {legacy.data!.map((f) => (
                  <div key={f.launchpad + f.token} className="flex justify-between">
                    <dt className="text-muted">{f.symbol}</dt>
                    <dd className="num font-semibold">{formatUnits(f.amount, f.decimals, 6)}</dd>
                  </div>
                ))}
              </dl>
              <button className="btn btn-ghost mt-3 w-full" disabled={busy} onClick={claimLegacy}>
                {busy ? "Confirm in your wallet…" : "Claim these"}
              </button>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
