import { BuybackView } from "@/components/BuybackView";

export const metadata = {
  title: "Buyback and burn · Solark",
  description: "Fees from every Solark coin on Starknet are bridged to Solana as SOL, buy $SOLARK and burn it. Live numbers.",
};

export default function BuybackPage() {
  return <BuybackView />;
}
