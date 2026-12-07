import { SolarkPairView } from "@/components/SolarkPairView";

export const metadata = {
  title: "$SOLARK pairs · Solark",
  description: "Launch a Starknet coin paired with $SOLARK. Every buy from Phantom buys real $SOLARK on Solana; sellers get $SOLARK back in Phantom.",
};

export default function SolarkPage() {
  return <SolarkPairView />;
}
