"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { SolarkMark } from "./Brand";
import { WalletButton } from "./Wallet";
import { NETWORK, X_URL } from "@/lib/config";

const NAV: { label: string; href: string }[] = [
  { label: "Explore", href: "/" },
  { label: "Launch", href: "/launch" },
  { label: "$SOLARK pairs", href: "/solark" },
  { label: "Cash out", href: "/deposit" },
  { label: "Buyback", href: "/buyback" },
  { label: "Profile", href: "/profile" },
  { label: "Docs", href: "/docs" },
];

function XLink() {
  return (
    <a href={X_URL} target="_blank" rel="noreferrer" aria-label="Solark on X" title="Solark on X" className="flex h-10 w-10 items-center justify-center rounded-full border border-line text-muted transition-colors hover:border-white/40 hover:text-white">
      <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.990 21.750H1.680l7.730-8.835L1.254 2.250H8.080l4.713 6.231zm-1.161 17.520h1.833L7.084 4.126H5.117z" /></svg>
    </a>
  );
}

function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2.5 text-xl font-bold tracking-tight" style={{ fontFamily: "var(--font-display)" }}>
      <SolarkMark size={30} />
      <span>sol<span className="grad-text">ark</span></span>
    </Link>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const current = (href: string) => (href === "/" ? path === "/" || path.startsWith("/token") : path.startsWith(href));
  const links = NAV.map((n) => (
    <Link key={n.href} href={n.href} className="nav-link" aria-current={current(n.href) ? "page" : undefined}>
      {n.label}
    </Link>
  ));
  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-30 border-b border-line/70 bg-ink/80 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-4 px-4 sm:px-6 xl:gap-6">
          <Logo />
          <nav className="hidden items-center gap-1 lg:flex">{links}</nav>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {NETWORK !== "mainnet" && <span className="num hidden rounded-full border border-coral/30 bg-coral/5 px-3 py-1.5 text-[11px] text-coral 2xl:block">TESTNET</span>}
            <XLink />
            <WalletButton />
          </div>
        </div>
        {/* phone: the same links in one scrolling row */}
        <nav className="flex items-center gap-1 overflow-x-auto px-3 pb-2 lg:hidden">{links}</nav>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-20 pt-8 sm:px-6">{children}</main>

      <footer className="border-t border-line/70">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-sm text-muted sm:flex-row sm:items-center sm:px-6">
          <Logo />
          <p className="max-w-md text-xs sm:ml-6">Coins live on Starknet with liquidity locked on Ekubo. The contracts and the Phantom link are unaudited. Only use what you can afford to lose.</p>
          <div className="flex items-center gap-4 sm:ml-auto">
            <Link href="/docs" className="hover:text-white">Docs</Link>
            <Link href="/quote-tokens" className="hover:text-white">Pairs</Link>
            <XLink />
          </div>
        </div>
      </footer>
    </div>
  );
}
