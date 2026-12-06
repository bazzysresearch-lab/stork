import type { Metadata } from "next";
import Link from "next/link";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./globals.css";
import { Analytics } from "@vercel/analytics/next";
import { SolarkMark } from "@/components/Brand";
import { WalletButton, WalletProvider } from "@/components/Wallet";
import { NETWORK, PREVIEW_MODE, X_URL } from "@/lib/config";

export const metadata: Metadata = {
  title: "Solark · Buy Starknet coins from your Solana wallet",
  description: "Connect Phantom, deposit USDC from Solana and trade coins launched on Starknet. No Starknet wallet and no STRK for gas. Bonding curve, then locked liquidity on Ekubo.",
};

const NAV = [
  ["Explore", "/"],
  ["Launch", "/launch"],
  ["Deposit", "/deposit"],
  ["Pairs", "/quote-tokens"],
  ["Profile", "/profile"],
  ["Docs", "/docs"],
] as const;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <WalletProvider>
          {PREVIEW_MODE && (
            <div className="bg-coral px-4 py-1.5 text-center text-xs font-semibold text-ink">
              Preview mode: sample tokens, no contract connected. Trading is disabled.
            </div>
          )}
          <header className="sticky top-0 z-40 border-b border-line/70 bg-ink/80 backdrop-blur">
            <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4">
              <Link href="/" className="flex items-center gap-2 text-lg font-extrabold tracking-tight">
                <SolarkMark />
                <span>SOL<span className="grad-text">ARK</span></span>
              </Link>
              <nav className="hidden flex-1 items-center gap-1 md:flex">
                {NAV.map(([label, href]) => (
                  <Link key={href} href={href} className="rounded-full px-3 py-2 text-sm font-medium text-muted transition-colors hover:text-white">
                    {label}
                  </Link>
                ))}
              </nav>
              <div className="ml-auto flex items-center gap-3">
                {NETWORK !== "mainnet" && <span className="hidden rounded-full border border-line px-2.5 py-1 text-xs font-semibold text-muted sm:inline">Testnet</span>}
                <a href={X_URL} target="_blank" rel="noreferrer" aria-label="Solark on X" title="Solark on X" className="flex h-9 w-9 items-center justify-center rounded-full border border-line text-muted transition-colors hover:border-white/40 hover:text-white">
                  <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg>
                </a>
                <WalletButton />
              </div>
            </div>
            <nav className="flex gap-1 overflow-x-auto border-t border-line/60 px-3 py-1.5 md:hidden">
              {NAV.map(([label, href]) => (
                <Link key={href} href={href} className="whitespace-nowrap rounded-full px-3 py-2 text-sm font-medium text-muted">
                  {label}
                </Link>
              ))}
            </nav>
          </header>
          <main className="mx-auto max-w-6xl px-4 pb-24 pt-8">{children}</main>
          <footer className="border-t border-line/70">
            <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-8 text-sm text-muted sm:flex-row sm:items-center sm:justify-between">
              <span>Solark. Solana wallets, Starknet coins, liquidity on Ekubo.</span>
              <span>Contracts and the Phantom wallet link are unaudited. Tokens here are highly speculative. Only use what you can afford to lose.</span>
            </div>
          </footer>
        </WalletProvider>
        <Analytics />
      </body>
    </html>
  );
}
