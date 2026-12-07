"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { WalletAccount, WalletAccountV5, type Account } from "starknet";
import { provider } from "@/lib/chain";
import { NETWORK, normalizeAddress } from "@/lib/config";
import { shortAddress } from "@/lib/format";
import { connectPhantom, hasPhantom, type PhantomSession } from "@/lib/phantom";
import { connectEvm, findEvmWallets, forgetEvmAccount, openEvmAccount, type Eip1193, type EvmWalletInfo } from "@/lib/evmwallet";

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
  /** "solana" when the account is controlled by a Phantom (Solana) key; "evm" when by an EVM wallet's signature (MetaMask, Rabby) */
  kind: "starknet" | "solana" | "evm" | null;
  /** the EVM wallet behind an "evm" connection: its address, its provider, and the Solark account's Stark public key */
  evm: { address: string; provider: Eip1193; publicKey: string } | null;
  /** the Solana address behind a Phantom connection */
  solanaAddress: string | null;
  connecting: boolean;
  /** opens the connect dialog; "bnb" shows only the BNB Chain wallets (MetaMask, Rabby, ...), "sol" only Phantom and Starknet wallets */
  open: (mode?: "bnb" | "sol") => void;
  disconnect: () => void;
};

const Ctx = createContext<WalletState>({ address: null, account: null, wallet: null, kind: null, evm: null, solanaAddress: null, connecting: false, open: () => {}, disconnect: () => {} });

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
  const [mode, setMode] = useState<"bnb" | "sol" | undefined>(undefined);
  const bnbOnly = mode === "bnb";
  const [wallets, setWallets] = useState<(InjectedWallet & { raw: unknown })[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [solanaAddress, setSolanaAddress] = useState<string | null>(null);
  const [phantomHere, setPhantomHere] = useState(false);
  const [evm, setEvm] = useState<WalletState["evm"]>(null);
  const [evmWallets, setEvmWallets] = useState<EvmWalletInfo[]>([]);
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
      if (id !== PHANTOM_ID) setEvm(null);
      if (id.startsWith("evm:")) {
        phantomOff.current?.();
        setSolanaAddress(null);
        const w = (await findEvmWallets()).find((x) => `evm:${x.rdns}` === id);
        if (!w) throw new Error("That wallet was not found in this browser");
        const evmAddress = await connectEvm(w.provider, silent);
        const s = await openEvmAccount(w.provider, evmAddress, silent);
        setWallet(null);
        setAccount(s.account);
        setAddress(s.address);
        setEvm({ address: evmAddress, provider: w.provider, publicKey: s.publicKey });
        const onAccounts = (a: unknown) => {
          // another EVM address is another Solark account: sign in again
          if (!Array.isArray(a) || String(a[0] ?? "").toLowerCase() !== evmAddress.toLowerCase()) {
            w.provider.removeListener?.("accountsChanged", onAccounts);
            setEvm(null);
            setAccount(null);
            setAddress(null);
          }
        };
        w.provider.on?.("accountsChanged", onAccounts);
      } else if (id === PHANTOM_ID) {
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

  const open = useCallback((m?: "bnb" | "sol") => {
    setMode(m);
    setWallets(injectedWallets());
    setPhantomHere(hasPhantom());
    void findEvmWallets().then(setEvmWallets);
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
    forgetEvmAccount();
    setEvm(null);
    setWallet(null);
    setAccount(null);
    setAddress(null);
    setSolanaAddress(null);
  }, []);

  const kind: WalletState["kind"] = !address ? null : solanaAddress ? "solana" : evm ? "evm" : "starknet";
  const value = useMemo(
    () => ({ address, account, wallet, kind, evm, solanaAddress, connecting, open, disconnect }),
    [address, account, wallet, kind, evm, solanaAddress, connecting, open, disconnect],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      {modal && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4" onClick={() => setModal(false)}>
          <div role="dialog" aria-modal="true" aria-label="Connect wallet" className="card w-full max-w-sm p-6" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-lg font-bold">{bnbOnly ? "Connect BNB" : mode === "sol" ? "Connect Solana" : "Connect"}</h2>
            <p className="mt-1 text-sm text-muted">Solark never sees your keys. You approve every action in your wallet.</p>
            {bnbOnly && evmWallets.length === 0 && (
              <div className="mt-5">
                <a className="btn btn-bnb w-full" href="https://metamask.io/download" target="_blank" rel="noreferrer">
                  <BnbIcon />
                  Get MetaMask
                </a>
                <p className="mt-2 text-xs text-muted">Any BNB Chain wallet works: MetaMask, Rabby, Trust, OKX, Binance Wallet. Install one, then come back.</p>
              </div>
            )}
            {!bnbOnly && (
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
            )}
            {mode !== "sol" && evmWallets.length > 0 && (
              <>
                {!bnbOnly && <p className="mt-5 text-xs font-semibold uppercase tracking-wider text-muted">Or pay with BNB</p>}
                <div className={`${bnbOnly ? "mt-5" : "mt-2"} flex flex-col gap-2`}>
                  {evmWallets.map((w) => (
                    <button key={w.uuid} className={`btn ${bnbOnly ? "btn-bnb" : "btn-ghost"} justify-start`} disabled={connecting} onClick={() => connect(`evm:${w.rdns}`)}>
                      {w.icon.startsWith("data:image") ? <img src={w.icon} alt="" width={20} height={20} /> : null}
                      {w.name}
                      <span className={`ml-auto text-xs font-normal ${bnbOnly ? "opacity-70" : "text-muted"}`}>BNB Chain</span>
                    </button>
                  ))}
                </div>
                <p className="mt-2 text-xs text-muted">Your wallet signs one message that opens a Solark account on Starknet for it. Only sign it on solark.fun.</p>
              </>
            )}
            {!bnbOnly && wallets.length > 0 && (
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

/** The BNB mark: a diamond of five squares, drawn in the button's text colour. */
function BnbIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2.5 15.1 5.6 12 8.7 8.9 5.6ZM18.4 8.9 21.5 12 18.4 15.1 15.3 12ZM5.6 8.9 8.7 12 5.6 15.1 2.5 12ZM12 8.9 15.1 12 12 15.1 8.9 12ZM12 15.3 15.1 18.4 12 21.5 8.9 18.4Z" />
    </svg>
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
    <div className="flex items-center gap-2">
      <span className="hidden whitespace-nowrap text-sm font-semibold text-muted xl:inline">Deploy with:</span>
      <button className="btn btn-primary whitespace-nowrap" onClick={() => open("sol")} disabled={connecting} aria-label="Connect Solana">
        <PhantomIcon />
        {connecting ? "…" : <><span className="hidden xl:inline">Connect Solana</span><span className="xl:hidden">Solana</span></>}
      </button>
      <button className="btn btn-bnb whitespace-nowrap" onClick={() => open("bnb")} disabled={connecting} aria-label="Connect BNB">
        <BnbIcon />
        <span className="hidden xl:inline">Connect BNB</span>
        <span className="xl:hidden">BNB</span>
      </button>
    </div>
  );
}
