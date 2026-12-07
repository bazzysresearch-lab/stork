"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { SolCashOut } from "@/components/SolCashOut";
import { useWallet } from "@/components/Wallet";
import { balanceOf, provider } from "@/lib/chain";
import { loadBridge, waitForAttestation, type Bridge } from "@/lib/cctp";
import { EXPLORER, NETWORK, SOLANA_EXPLORER_CLUSTER, USDC } from "@/lib/config";
import { formatUnits, parseUnits, shortAddress } from "@/lib/format";
import { phantomProvider } from "@/lib/phantom";
import { txError } from "@/lib/tx";

type Step = { label: string; state: "todo" | "doing" | "done"; link?: string };
type Pending = { burnSig: string; amount: bigint; message: string; attestation: string };

const solTx = (sig: string) => `https://solscan.io/tx/${sig}${SOLANA_EXPLORER_CLUSTER}`;
const starkTx = (hash: string) => `${EXPLORER}/tx/${hash}`;

export default function DepositPage() {
  const { address, account, kind, solanaAddress, open } = useWallet();
  const [dir, setDir] = useState<"in" | "out">("in");
  const [amount, setAmount] = useState("");
  const [bal, setBal] = useState<{ sol: bigint | null; stark: bigint | null }>({ sol: null, stark: null });
  const [pending, setPending] = useState<Pending[]>([]);
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const bridgeRef = useRef<Bridge | null>(null);

  const getBridge = useCallback(async () => (bridgeRef.current ??= await loadBridge()), []);

  const refresh = useCallback(async () => {
    if (!address || !solanaAddress) return;
    const b = await getBridge();
    const [sol, stark, rec] = await Promise.all([
      b.bridge.solanaUsdcBalance(solanaAddress).catch(() => null),
      balanceOf(USDC, address).catch(() => null),
      b.bridge.findRecoverableDeposits(solanaAddress, address).catch(() => [] as Pending[]),
    ]);
    setBal({ sol, stark });
    setPending(rec);
  }, [address, solanaAddress, getBridge]);

  useEffect(() => {
    setBal({ sol: null, stark: null });
    setPending([]);
    void refresh();
  }, [refresh]);

  const mark = (i: number, state: Step["state"], link?: string, label?: string) =>
    setSteps((s) => s.map((x, j) => (j === i ? { ...x, state, link: link ?? x.link, label: label ?? x.label } : x)));

  const signAndSend = async (tx: unknown) => {
    const p = phantomProvider();
    if (!p) throw new Error("Phantom was not found in this browser");
    return (await p.signAndSendTransaction(tx)).signature;
  };

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setDone(await fn());
      setAmount("");
    } catch (e) {
      setError(txError(e));
    } finally {
      setBusy(false);
      void refresh();
    }
  }

  const claim = (p: { message: string; attestation: string }, stepIndex?: number) =>
    (async () => {
      const b = await getBridge();
      const { transaction_hash } = await account!.execute([b.bridge.buildReceiveOnStarknetCall(p.message, p.attestation)]);
      if (stepIndex !== undefined) mark(stepIndex, "doing", starkTx(transaction_hash));
      await provider.waitForTransaction(transaction_hash);
      if (stepIndex !== undefined) mark(stepIndex, "done");
    })();

  const deposit = () =>
    run(async () => {
      const raw = parseUnits(amount, 6);
      if (raw <= 0n) throw new Error("Enter an amount");
      if (bal.sol !== null && raw > bal.sol) throw new Error(`Your Solana wallet holds ${formatUnits(bal.sol, 6, 2)} USDC.`);
      const b = await getBridge();
      setSteps([
        { label: "Send USDC from Solana (approve in Phantom)", state: "doing" },
        { label: "Circle confirms the transfer", state: "todo" },
        { label: "Receive USDC on Starknet (approve in Phantom)", state: "todo" },
      ]);
      const burnSig = await b.bridge.depositFromSolana({ amount: raw, starknetRecipient: address!, ownerPubkey: solanaAddress!, signAndSend });
      mark(0, "done", solTx(burnSig));
      mark(1, "doing");
      const att = await waitForAttestation(b, b.config.solana.domain, burnSig, (s) => mark(1, "doing", undefined, `Circle confirms the transfer (${s}s)`));
      mark(1, "done", undefined, "Circle confirmed the transfer");
      mark(2, "doing");
      await claim(att, 2);
      return `${formatUnits(raw, 6, 2)} USDC is in your Solark balance.`;
    });

  const withdraw = () =>
    run(async () => {
      const raw = parseUnits(amount, 6);
      if (raw <= 0n) throw new Error("Enter an amount");
      if (bal.stark !== null && raw > bal.stark) throw new Error(`Your Solark balance is ${formatUnits(bal.stark, 6, 2)} USDC.`);
      const b = await getBridge();
      setSteps([
        { label: "Send USDC from Starknet (approve in Phantom)", state: "doing" },
        { label: "Circle confirms the transfer", state: "todo" },
        { label: "Receive USDC on Solana (approve in Phantom, small SOL fee)", state: "todo" },
      ]);
      const calls = await b.bridge.buildWithdrawToOwnerCalls(raw, solanaAddress!);
      const { transaction_hash } = await account!.execute(calls);
      mark(0, "doing", starkTx(transaction_hash));
      await provider.waitForTransaction(transaction_hash);
      mark(0, "done");
      mark(1, "doing");
      const att = await waitForAttestation(b, b.config.starknet.domain, transaction_hash, (s) => mark(1, "doing", undefined, `Circle confirms the transfer (${s}s)`));
      mark(1, "done", undefined, "Circle confirmed the transfer");
      mark(2, "doing");
      const sig = await b.bridge.receiveOnSolana({ message: att.message, attestation: att.attestation, ownerPubkey: solanaAddress!, signAndSend });
      mark(2, "done", solTx(sig));
      return `${formatUnits(raw, 6, 2)} USDC is on its way to your Solana wallet, minus Circle's fee of up to 0.5%.`;
    });

  if (kind !== "solana" || !address || !solanaAddress) {
    return (
      <div className="mx-auto max-w-xl">
        <h1 className="hero-title text-4xl">Deposit from Solana</h1>
        <p className="mt-2 text-muted">Bring USDC from your Solana wallet and buy Starknet coins with it. Connect Phantom to start.</p>
        <button className="btn btn-primary mt-6" onClick={() => open()}>Connect Phantom</button>
        {kind === "starknet" && (
          <p className="mt-4 text-sm text-muted">
            You are connected with a Starknet wallet. Use the <Link className="text-coral hover:underline" href="/bridge">bridge</Link> instead, or disconnect and connect Phantom.
          </p>
        )}
      </div>
    );
  }

  const isIn = dir === "in";
  const max = isIn ? bal.sol : bal.stark;

  return (
    <div className="mx-auto max-w-xl">
      <h1 className="hero-title text-4xl">{isIn ? "Add funds from Solana" : "Cash out to Solana"}</h1>
      <p className="mt-2 text-sm text-coral">Paying with SOL needs no deposit: use Buy with SOL on any coin. This page moves USDC, and cashes STRK out to SOL.</p>
      <p className="mt-2 text-muted">
        USDC moves between your Solana wallet and your Solark balance on Starknet over Circle's own bridge. It is burned on one side and minted on the other, 1 to 1. Solark never holds it.
      </p>

      <div className="card mt-6 p-5">
        <div className="flex gap-2">
          <button className="chip" aria-pressed={isIn} onClick={() => { setDir("in"); setSteps([]); setDone(null); setError(null); }}>Deposit</button>
          <button className="chip" aria-pressed={!isIn} onClick={() => { setDir("out"); setSteps([]); setDone(null); setError(null); }}>Cash out</button>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-3 text-sm">
          <div className="rounded-2xl border border-line p-3">
            <p className="text-muted">Solana wallet</p>
            <p className="num mt-1 text-lg font-semibold">{bal.sol === null ? "…" : formatUnits(bal.sol, 6, 2)} <span className="text-sm text-muted">USDC</span></p>
            <p className="num text-xs text-muted">{shortAddress(solanaAddress)}</p>
          </div>
          <div className="rounded-2xl border border-line p-3">
            <p className="text-muted">Solark balance</p>
            <p className="num mt-1 text-lg font-semibold">{bal.stark === null ? "…" : formatUnits(bal.stark, 6, 2)} <span className="text-sm text-muted">USDC</span></p>
            <a className="num text-xs text-muted hover:text-white" href={`${EXPLORER}/contract/${address}`} target="_blank" rel="noreferrer">{shortAddress(address)}</a>
          </div>
        </div>

        <label className="label mt-5" htmlFor="amt">Amount</label>
        <div className="relative">
          <input id="amt" className="input num pr-24" inputMode="decimal" placeholder="0.00" value={amount} disabled={busy} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
          <button className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-coral disabled:opacity-40" disabled={busy || !max} onClick={() => max && setAmount(formatUnits(max, 6, 6).replace(/,/g, ""))}>
            MAX USDC
          </button>
        </div>

        <button className="btn btn-primary mt-4 w-full" disabled={busy || !amount} onClick={isIn ? deposit : withdraw}>
          {busy ? "Working, keep this page open…" : isIn ? "Deposit USDC" : "Cash out USDC"}
        </button>

        {steps.length > 0 && (
          <ol className="mt-5 space-y-2 text-sm">
            {steps.map((s, i) => (
              <li key={i} className="flex items-center gap-3">
                <span className={`grid h-5 w-5 place-items-center rounded-full text-[11px] font-bold ${s.state === "done" ? "bg-up text-ink" : s.state === "doing" ? "animate-pulse bg-coral text-white" : "border border-line text-muted"}`}>
                  {s.state === "done" ? "✓" : i + 1}
                </span>
                <span className={s.state === "todo" ? "text-muted" : ""}>{s.label}</span>
                {s.link && <a className="ml-auto text-xs text-coral hover:underline" href={s.link} target="_blank" rel="noreferrer">View</a>}
              </li>
            ))}
          </ol>
        )}
        {done && <p className="mt-4 text-sm text-up">{done} <Link className="underline" href="/">Find a coin</Link></p>}
        {error && <p className="mt-4 text-sm text-down">{error}</p>}
      </div>

      <SolCashOut />

      {pending.length > 0 && (
        <div className="card mt-4 p-5">
          <p className="font-semibold">Waiting to be claimed</p>
          <p className="mt-1 text-sm text-muted">These deposits left Solana but were not received on Starknet yet, for example because the page was closed.</p>
          <ul className="mt-3 space-y-2">
            {pending.map((p) => (
              <li key={p.burnSig} className="flex items-center justify-between gap-3 text-sm">
                <span className="num">{formatUnits(p.amount, 6, 2)} USDC</span>
                <button className="btn btn-ghost" disabled={busy} onClick={() => run(async () => { setSteps([]); await claim(p); return `${formatUnits(p.amount, 6, 2)} USDC is in your Solark balance.`; })}>Claim</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="card mt-4 p-5 text-sm text-muted">
        <p className="font-semibold text-white">Good to know</p>
        <ul className="mt-2 list-disc space-y-1.5 pl-5">
          <li>A deposit takes about a minute. You approve twice in Phantom: once to send on Solana, once to receive on Starknet.</li>
          <li>Solana's network fee is paid in SOL, as usual. On Starknet the fee is taken from your USDC, so you never need STRK.</li>
          <li>Your Solark balance belongs to a Starknet account that only your Phantom key controls.</li>
          {NETWORK !== "mainnet" && <li>This is the testnet: Solana devnet and Starknet Sepolia, with test USDC that has no value. Switch Phantom to devnet in its developer settings.</li>}
          <li>The wallet link is new, unaudited technology from StarkWare. Use small amounts.</li>
        </ul>
      </div>
    </div>
  );
}
