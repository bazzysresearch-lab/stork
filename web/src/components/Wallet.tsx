"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { WalletAccount } from "starknet";
import { provider } from "@/lib/chain";
import { normalizeAddress } from "@/lib/config";
import { shortAddress } from "@/lib/format";

type InjectedWallet = { id: string; name: string; icon?: string | { dark: string; light: string } };

export type RawWallet = { request: (call: { type: string; params?: unknown }) => Promise<unknown> };

type WalletState = {
  address: string | null;
  account: WalletAccount | null;
  /** raw injected wallet, for wallet-specific requests such as STRK20 */
  wallet: RawWallet | null;
  connecting: boolean;
  open: () => void;
  disconnect: () => void;
};

const Ctx = createContext<WalletState>({ address: null, account: null, wallet: null, connecting: false, open: () => {}, disconnect: () => {} });

export const useWallet = () => useContext(Ctx);

const STORAGE_KEY = "stork.wallet";

function injectedWallets(): (InjectedWallet & { raw: unknown })[] {
  if (typeof window === "undefined") return [];
  const out: (InjectedWallet & { raw: unknown })[] = [];
  const seen = new Set<string>();
  for (const key of Object.getOwnPropertyNames(window)) {
    if (!key.startsWith("starknet")) continue;
    const w = (window as unknown as Record<string, unknown>)[key] as Partial<InjectedWallet> & { request?: unknown };
    if (!w || typeof w !== "object" || typeof w.request !== "function" || !w.id || seen.has(w.id)) continue;
    seen.add(w.id);
    out.push({ id: w.id, name: w.name ?? w.id, icon: w.icon, raw: w });
  }
  return out;
}

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [account, setAccount] = useState<WalletAccount | null>(null);
  const [wallet, setWallet] = useState<RawWallet | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [modal, setModal] = useState(false);
  const [wallets, setWallets] = useState<(InjectedWallet & { raw: unknown })[]>([]);
  const [error, setError] = useState<string | null>(null);

  const connect = useCallback(async (id: string, silent = false) => {
    const w = injectedWallets().find((x) => x.id === id);
    if (!w) return;
    setConnecting(true);
    setError(null);
    try {
      const acc = silent
        ? await WalletAccount.connectSilent(provider, w.raw as never)
        : await WalletAccount.connect(provider, w.raw as never);
      if (!acc.address || BigInt(acc.address) === 0n) throw new Error("Wallet did not return an account");
      setAccount(acc);
      setWallet(w.raw as RawWallet);
      setAddress(normalizeAddress(acc.address));
      localStorage.setItem(STORAGE_KEY, id);
      acc.onAccountChange((accounts?: string[]) => {
        if (accounts && accounts[0]) setAddress(normalizeAddress(accounts[0]));
        else {
          setAccount(null);
          setAddress(null);
        }
      });
      setModal(false);
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : "Could not connect");
    } finally {
      setConnecting(false);
    }
  }, []);

  useEffect(() => {
    const last = localStorage.getItem(STORAGE_KEY);
    // wallets inject shortly after load
    const t = setTimeout(() => {
      if (last) void connect(last, true);
    }, 400);
    return () => clearTimeout(t);
  }, [connect]);

  const open = useCallback(() => {
    setWallets(injectedWallets());
    setError(null);
    setModal(true);
  }, []);

  const disconnect = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY);
    setWallet(null);
    setAccount(null);
    setAddress(null);
  }, []);

  const value = useMemo(() => ({ address, account, wallet, connecting, open, disconnect }), [address, account, wallet, connecting, open, disconnect]);

  return (
    <Ctx.Provider value={value}>
      {children}
      {modal && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4" onClick={() => setModal(false)}>
          <div role="dialog" aria-modal="true" aria-label="Connect wallet" className="card w-full max-w-sm p-6" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-lg font-bold">Connect a Starknet wallet</h2>
            <p className="mt-1 text-sm text-muted">Stork never sees your keys. You approve every transaction in your wallet.</p>
            <div className="mt-5 flex flex-col gap-2">
              {wallets.map((w) => (
                <button key={w.id} className="btn btn-ghost justify-start" disabled={connecting} onClick={() => connect(w.id)}>
                  {typeof w.icon === "string" && w.icon.startsWith("data:image") ? <img src={w.icon} alt="" width={20} height={20} /> : null}
                  {w.name}
                </button>
              ))}
              {wallets.length === 0 && (
                <div className="rounded-2xl border border-line p-4 text-sm text-muted">
                  No Starknet wallet found in this browser. Install{" "}
                  <a className="text-coral underline" href="https://www.ready.co/" target="_blank" rel="noreferrer">Ready</a> or{" "}
                  <a className="text-coral underline" href="https://braavos.app/" target="_blank" rel="noreferrer">Braavos</a>, then reload.
                </div>
              )}
            </div>
            {error && <p className="mt-3 text-sm text-down">{error}</p>}
            <button className="btn btn-ghost mt-4 w-full" onClick={() => setModal(false)}>Close</button>
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}

export function WalletButton() {
  const { address, open, disconnect, connecting } = useWallet();
  const [menu, setMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setMenu(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  if (address) {
    return (
      <div className="relative" ref={ref}>
        <button className="btn btn-ghost num" onClick={() => setMenu((m) => !m)} aria-haspopup="menu" aria-expanded={menu}>
          <span className="h-2 w-2 rounded-full bg-up" />
          {shortAddress(address)}
        </button>
        {menu && (
          <div role="menu" className="card absolute right-0 top-full z-50 mt-2 flex w-48 flex-col p-1.5 text-sm">
            <Link role="menuitem" href="/profile" className="rounded-xl px-3 py-2 font-medium hover:bg-white/5" onClick={() => setMenu(false)}>
              Profile
            </Link>
            <button
              role="menuitem"
              className="rounded-xl px-3 py-2 text-left font-medium hover:bg-white/5"
              onClick={() => {
                void navigator.clipboard.writeText(address);
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
            >
              {copied ? "Copied" : "Copy address"}
            </button>
            <button
              role="menuitem"
              className="rounded-xl px-3 py-2 text-left font-medium text-down hover:bg-white/5"
              onClick={() => {
                setMenu(false);
                disconnect();
              }}
            >
              Disconnect
            </button>
          </div>
        )}
      </div>
    );
  }
  return (
    <button className="btn btn-primary" onClick={open} disabled={connecting}>
      {connecting ? "Connecting…" : "Connect wallet"}
    </button>
  );
}
