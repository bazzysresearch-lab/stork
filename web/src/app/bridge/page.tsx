"use client";

import { useMemo, useState } from "react";
import { useWallet } from "@/components/Wallet";
import { NETWORK } from "@/lib/config";

const ASSETS = ["ETH", "USDC", "STRK", "USDT", "WBTC"];

export default function BridgePage() {
  const { address } = useWallet();
  const [asset, setAsset] = useState("ETH");

  const src = useMemo(() => {
    const params = new URLSearchParams({
      // Layerswap's app only serves mainnet routes; a testnet destination renders a blank frame
      to: "STARKNET_MAINNET",
      toAsset: asset,
      actionButtonText: "Bridge to Starknet",
    });
    // only a public wallet address is ever passed, and only after the user connects
    if (address) params.set("destination_address", address);
    return `https://layerswap.io/app?${params.toString()}`;
  }, [address, asset]);

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="hero-title text-4xl">Bridge to Starknet</h1>
      <p className="mt-2 max-w-2xl text-muted">
        Move funds to Starknet from Ethereum, Base, Arbitrum, Solana, other chains and major exchanges, without leaving Solark. The bridge is run by Layerswap; Solark never holds your funds.
      </p>
      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_300px]">
        <div className="card overflow-hidden p-2">
          <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-3">
            <p className="text-sm text-muted">{NETWORK === "mainnet" ? "Bridge not showing below?" : "The bridge sends to Starknet mainnet, not the Sepolia testnet this site is on."}</p>
            <a className="btn btn-primary" href={src} target="_blank" rel="noreferrer">Open the bridge in a new tab</a>
          </div>
          <div className="relative" style={{ minHeight: 700, borderRadius: 16, background: "#0b0b13" }}>
            <p className="absolute inset-x-0 top-24 text-center text-sm text-muted">Loading the bridge. This can take about 10 seconds.</p>
            <iframe key={src} src={src} title="Layerswap bridge" width="100%" height={700} className="relative" style={{ border: 0, borderRadius: 16 }} allow="clipboard-write" />
          </div>
        </div>
        <aside className="space-y-4">
          <div className="card p-5">
            <p className="label">Receive on Starknet</p>
            <div className="flex flex-wrap gap-2">
              {ASSETS.map((a) => (
                <button key={a} className="chip" aria-pressed={asset === a} onClick={() => setAsset(a)}>{a}</button>
              ))}
            </div>
            <p className="mt-4 text-sm text-muted">
              {address ? "Your connected wallet is filled in as the destination. Check it in the bridge before you confirm." : "Connect your wallet to fill in your Starknet address automatically."}
            </p>
          </div>
          <div className="card p-5 text-sm text-muted">
            <p className="font-semibold text-white">Other ways in</p>
            <ul className="mt-2 space-y-2">
              <li><a className="text-coral hover:underline" href="https://starkgate.starknet.io/" target="_blank" rel="noreferrer">StarkGate</a>: the official Ethereum bridge. Slower, no third party.</li>
              <li><a className="text-coral hover:underline" href={src} target="_blank" rel="noreferrer">Open Layerswap in a new tab</a> if the embedded bridge does not load or your wallet popup is blocked.</li>
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}
