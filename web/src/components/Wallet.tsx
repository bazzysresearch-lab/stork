"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { WalletAccount, WalletAccountV5, type Account } from "starknet";
import { provider } from "@/lib/chain";
import { NETWORK, normalizeAddress } from "@/lib/config";
import { shortAddress } from "@/lib/format";
import { connectPhantom, hasPhantom, type PhantomSession } from "@/lib/phantom";

type InjectedWallet = { id: string; name: string; icon?: string | { dark: string; light: string }; note?: string };

/** MetaMask is an Ethereum wallet. It reaches Starknet through MetaMask's own Starknet Snap. */
const METAMASK_ID = "metamask";
/** Phantom is a Solana wallet. Its key controls a Starknet account, so no Starknet wallet is needed. */
const PHANTOM_ID = "phantom-solana";
type Eip6963Detail = { info: { rdns: string; name: string; icon: string; uuid: string }; provider: unknown };

function findMetaMask(): Promise<Eip6963Detail | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    let found: Eip6963Detail | null = null;
    const onAnnounce = (e: Event) => {
      const d = (e as CustomEvent<Eip6963Detail>).detail;
      if (d?.info?.rdns === "io.metamask" || d?.info?.rdns === "io.metamask.flask") found = d;
    };
    window.addEventListener("eip6963:announceProvider", onAnnounce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    setTimeout(() => {
      window.removeEventListener("eip6963:announceProvider", onAnnounce);
      resolve(found);
    }, 150);
  });
}

export type RawWallet = { request: (call: { type: string; params?: unknown }) => Promise<unknown> };

type WalletState = {
  address: string | null;
  account: Account | null;
  /** raw injected wallet, for wallet-specific requests such as STRK20 */
  wallet: RawWallet | null;
  /** "solana" when the account is controlled by a Phantom (Solana) key */
  kind: "starknet" | "solana" | null;
  /** the Solana address behind a Phantom connection */
  solanaAddress: string | null;
  connecting: boolean;
  open: () => void;
  disconnect: () => void;
};

const Ctx = createContext<WalletState>({ address: null, account: null, wallet: null, kind: null, solanaAddress: null, connecting: false, open: () => {}, disconnect: () => {} });

export const useWallet = () => useContext(Ctx);

const STORAGE_KEY = "solark.wallet";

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
  const [account, setAccount] = useState<Account | null>(null);
  const [wallet, setWallet] = useState<RawWallet | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [modal, setModal] = useState(false);
  const [wallets, setWallets] = useState<(InjectedWallet & { raw: unknown })[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [solanaAddress, setSolanaAddress] = useState<string | null>(null);
  const [phantomHere, setPhantomHere] = useState(false);
  const phantomOff = useRef<(() => void) | null>(null);

  const applyPhantom = useCallback((s: PhantomSession | null) => {
    phantomOff.current?.();
    phantomOff.current = null;
    setWallet(null);
    setAccount(s ? s.account : null);
    setAddress(s ? s.address : null);
    setSolanaAddress(s ? s.solanaAddress : null);
    if (s) phantomOff.current = s.onChange((next) => applyPhantom(next));
    else localStorage.removeItem(STORAGE_KEY);
  }, []);

  const connectMetaMask = useCallback(async (silent: boolean) => {
    const mm = await findMetaMask();
    if (!mm) throw new Error("MetaMask was not found in this browser");
    const { metaMaskVirtualWallet } = await import("@starknet-io/get-starknet-virtual-wallet/metamask");
    const vw = metaMaskVirtualWallet(mm.info as never, mm.provider as never);
    if (!vw) throw new Error("This MetaMask version does not support Starknet");
    let acc: WalletAccountV5;
    try {
      acc = silent
        ? await WalletAccountV5.connectSilent(provider, vw as never)
        : await WalletAccountV5.connect(provider, vw as never);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (/Federation|remoteEntry|Failed to load/i.test(msg)) {
        throw new Error("Could not load MetaMask's Starknet Snap. Check your connection, update MetaMask and try again.");
      }
      throw e;
    }
    if (!acc.address || BigInt(acc.address) === 0n) throw new Error("MetaMask did not return a Starknet account");
    const api = (vw.features as unknown as Record<string, { request: RawWallet["request"] }>)["starknet:walletApi"];
    const [walletChain, siteChain] = await Promise.all([api.request({ type: "wallet_requestChainId" }), provider.getChainId()]);
    if (BigInt(walletChain as string) !== BigInt(siteChain)) {
      throw new Error("MetaMask is on a different Starknet network. Switch the network in MetaMask's Starknet Snap and try again.");
    }
    setAccount(acc);
    setWallet({ request: api.request });
    setAddress(normalizeAddress(acc.address));
    acc.onChange((change) => {
      const next = change.accounts?.[0]?.address;
      if (next) setAddress(normalizeAddress(next));
      else if (change.accounts) {
        setAccount(null);
        setAddress(null);
      }
    });
  }, []);

  const connect = useCallback(async (id: string, silent = false) => {
    setConnecting(true);
    setError(null);
    try {
      if (id === PHANTOM_ID) {
        applyPhantom(await connectPhantom(silent));
      } else if (id === METAMASK_ID) {
        phantomOff.current?.();
        setSolanaAddress(null);
        await connectMetaMask(silent);
      } else {
        phantomOff.current?.();
        setSolanaAddress(null);
        const w = injectedWallets().find((x) => x.id === id);
        if (!w) return;
        const acc = silent
          ? await WalletAccount.connectSilent(provider, w.raw as never)
          : await WalletAccount.connect(provider, w.raw as never);
        if (!acc.address || BigInt(acc.address) === 0n) throw new Error("Wallet did not return an account");
        setAccount(acc);
        setWallet(w.raw as RawWallet);
        setAddress(normalizeAddress(acc.address));
        acc.onAccountChange((accounts?: string[]) => {
          if (accounts && accounts[0]) setAddress(normalizeAddress(accounts[0]));
          else {
            setAccount(null);
            setAddress(null);
          }
        });
      }
      localStorage.setItem(STORAGE_KEY, id);
      setModal(false);
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : "Could not connect");
    } finally {
      setConnecting(false);
    }
  }, [connectMetaMask, applyPhantom]);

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
    setPhantomHere(hasPhantom());
    setError(null);
    setModal(true);
    void findMetaMask().then((mm) => {
      if (!mm) return;
      setWallets((ws) =>
        ws.some((w) => w.id === METAMASK_ID)
          ? ws
          : [...ws, { id: METAMASK_ID, name: "MetaMask", icon: mm.info.icon, note: "via Starknet Snap", raw: null }],
      );
    });
  }, []);

  const disconnect = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY);
    phantomOff.current?.();
    phantomOff.current = null;
    setWallet(null);
    setAccount(null);
    setAddress(null);
    setSolanaAddress(null);
  }, []);

  const kind: WalletState["kind"] = !address ? null : solanaAddress ? "solana" : "starknet";
  const value = useMemo(
    () => ({ address, account, wallet, kind, solanaAddress, connecting, open, disconnect }),
    [address, account, wallet, kind, solanaAddress, connecting, open, disconnect],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      {modal && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4" onClick={() => setModal(false)}>
          <div role="dialog" aria-modal="true" aria-label="Connect wallet" className="card w-full max-w-sm p-6" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-lg font-bold">Connect</h2>
            <p className="mt-1 text-sm text-muted">Solark never sees your keys. You approve every action in your wallet.</p>
            <div className="mt-5">
              {phantomHere ? (
                <button className="btn btn-primary w-full" disabled={connecting} onClick={() => connect(PHANTOM_ID)}>
                  <PhantomIcon />
                  {connecting ? "Check Phantom…" : "Continue with Phantom"}
                </button>
              ) : (
                <a className="btn btn-primary w-full" href="https://phantom.com/download" target="_blank" rel="noreferrer">
                  <PhantomIcon />
                  Get Phantom
                </a>
              )}
              <p className="mt-2 text-xs text-muted">
                Your Solana wallet is all you need. It controls a Starknet account made for it, and gas is paid from your balance, so you never hold STRK.
                {NETWORK !== "mainnet" ? " Testnet: no real funds." : ""}
              </p>
            </div>
            {wallets.length > 0 && (
              <>
                <p className="mt-5 text-xs font-semibold uppercase tracking-wider text-muted">Or a Starknet wallet</p>
                <div className="mt-2 flex flex-col gap-2">
                  {wallets.map((w) => (
                    <button key={w.id} className="btn btn-ghost justify-start" disabled={connecting} onClick={() => connect(w.id)}>
                      {typeof w.icon === "string" && w.icon.startsWith("data:image") ? <img src={w.icon} alt="" width={20} height={20} /> : null}
                      {w.name}
                      {w.note && <span className="ml-auto text-xs font-normal text-muted">{w.note}</span>}
                    </button>
                  ))}
                </div>
              </>
            )}
            {error && <p className="mt-3 text-sm text-down">{error}</p>}
            <button className="btn btn-ghost mt-4 w-full" onClick={() => setModal(false)}>Close</button>
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}

function PhantomIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 3C7 3 3 7 3 12v7.200c0 1 1.200 1.500 1.900.800l1.300-1.300c.400-.400 1-.400 1.400 0l1.200 1.200c.400.400 1 .400 1.400 0l1.100-1.100c.400-.400 1-.400 1.400 0l1.100 1.100c.400.400 1 .400 1.400 0l1.200-1.200c.400-.400 1-.400 1.400 0l1.300 1.300c.700.700 1.900.200 1.900-.800V12c0-5-4-9-9-9Zm-3 7.500a1.500 1.500 0 1 1 0 3 1.500 1.500 0 0 1 0-3Zm6 0a1.500 1.500 0 1 1 0 3 1.500 1.500 0 0 1 0-3Z" />
    </svg>
  );
}

export function WalletButton() {
  const { address, open, disconnect, connecting, kind, solanaAddress } = useWallet();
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
          {kind === "solana" && solanaAddress ? shortAddress(solanaAddress) : shortAddress(address)}
        </button>
        {menu && (
          <div role="menu" className="card absolute right-0 top-full z-50 mt-2 flex w-48 flex-col p-1.5 text-sm">
            <Link role="menuitem" href="/profile" className="rounded-xl px-3 py-2 font-medium hover:bg-white/5" onClick={() => setMenu(false)}>
              Profile
            </Link>
            {kind === "solana" && (
              <Link role="menuitem" href="/deposit" className="rounded-xl px-3 py-2 font-medium hover:bg-white/5" onClick={() => setMenu(false)}>
                Deposit from Solana
              </Link>
            )}
            <button
              role="menuitem"
              className="rounded-xl px-3 py-2 text-left font-medium hover:bg-white/5"
              onClick={() => {
                void navigator.clipboard.writeText(address);
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
            >
              {copied ? "Copied" : kind === "solana" ? "Copy Starknet address" : "Copy address"}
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
      {connecting ? "Connecting…" : "Connect"}
    </button>
  );
}
