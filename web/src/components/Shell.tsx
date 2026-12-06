"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { SolarkMark } from "./Brand";
import { WalletButton } from "./Wallet";
import { NETWORK, X_URL } from "@/lib/config";

const NAV: { label: string; href: string; icon: string }[] = [
  { label: "Board", href: "/", icon: "M3 4h14M3 10h14M3 16h9" },
  { label: "Launch", href: "/launch", icon: "M10 3v14M3 10h14" },
  { label: "Deposit", href: "/deposit", icon: "M10 3v10m0 0-4-4m4 4 4-4M4 17h12" },
  { label: "Pairs", href: "/quote-tokens", icon: "M7 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm6 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z" },
  { label: "Profile", href: "/profile", icon: "M10 10a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7Zm-6 7a6 6 0 0 1 12 0" },
  { label: "Docs", href: "/docs", icon: "M5 3h8l3 3v11H5zM8 9h5M8 13h5" },
];

function Icon({ d }: { d: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function XLink() {
  return (
    <a href={X_URL} target="_blank" rel="noreferrer" aria-label="Solark on X" title="Solark on X" className="flex h-9 w-9 items-center justify-center rounded-lg border border-line text-muted transition-colors hover:border-white/40 hover:text-white">
      <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.990 21.750H1.680l7.730-8.835L1.254 2.250H8.080l4.713 6.231zm-1.161 17.520h1.833L7.084 4.126H5.117z" /></svg>
    </a>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const current = (href: string) => (href === "/" ? path === "/" || path.startsWith("/token") : path.startsWith(href));
  return (
    <div className="lg:pl-[232px]">
      {/* desktop: fixed rail */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[232px] flex-col border-r border-line bg-ink/95 px-4 py-5 lg:flex">
        <Link href="/" className="flex items-center gap-2.5 px-2 text-lg font-bold tracking-tight" style={{ fontFamily: "var(--font-display)" }}>
          <SolarkMark size={30} />
          <span>sol<span className="grad-text">ark</span></span>
        </Link>
        <p className="eyebrow mt-7 px-3">Menu</p>
        <nav className="mt-2 flex flex-col gap-1">
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} className="side-link" aria-current={current(n.href) ? "page" : undefined}>
              <Icon d={n.icon} />
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="mt-auto space-y-3 px-2 text-xs text-muted">
          {NETWORK !== "mainnet" && <p className="num rounded-lg border border-coral/30 bg-coral/5 px-3 py-2 text-coral">TESTNET · no real funds</p>}
          <p>Coins live on Starknet. Liquidity locks on Ekubo. Contracts and the Phantom link are unaudited.</p>
          <XLink />
        </div>
      </aside>

      {/* top bar */}
      <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-line bg-ink/85 px-4 backdrop-blur lg:px-8">
        <Link href="/" className="flex items-center gap-2 font-bold lg:hidden" style={{ fontFamily: "var(--font-display)" }}>
          <SolarkMark size={26} />
          <span>sol<span className="grad-text">ark</span></span>
        </Link>
        <p className="eyebrow hidden lg:block">Launch on Starknet · Buyers pay with SOL</p>
        <div className="ml-auto flex items-center gap-2">
          <span className="lg:hidden"><XLink /></span>
          <WalletButton />
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-28 pt-6 lg:px-8 lg:pb-16 lg:pt-8">{children}</main>

      {/* phone: bottom tabs */}
      <nav className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-line bg-ink/95 backdrop-blur lg:hidden">
        {NAV.filter((n) => n.href !== "/quote-tokens").map((n) => (
          <Link key={n.href} href={n.href} aria-current={current(n.href) ? "page" : undefined} className="flex flex-col items-center gap-1 py-2.5 text-[11px] font-medium text-muted aria-[current=page]:text-coral">
            <Icon d={n.icon} />
            {n.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
