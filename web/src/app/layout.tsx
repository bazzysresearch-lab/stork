import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/space-grotesk";
import "./globals.css";
import { Analytics } from "@vercel/analytics/next";
import { Shell } from "@/components/Shell";
import { WalletProvider } from "@/components/Wallet";
import { PREVIEW_MODE } from "@/lib/config";

export const metadata: Metadata = {
  title: "Solark · Launch on Starknet, buyable with SOL",
  description: "Launch a coin on Starknet that Solana users can buy with SOL, straight from Phantom. No Starknet wallet, no bridge page. Bonding curve, then locked liquidity on Ekubo.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <WalletProvider>
          {PREVIEW_MODE && (
            <div className="bg-coral px-4 py-1.5 text-center text-xs font-semibold text-ink lg:pl-[232px]">
              Preview mode: sample tokens, no contract connected. Trading is disabled.
            </div>
          )}
          <Shell>{children}</Shell>
        </WalletProvider>
        <Analytics />
      </body>
    </html>
  );
}
