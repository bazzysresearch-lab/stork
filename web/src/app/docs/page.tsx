import Link from "next/link";

export const metadata = { title: "Docs · Solark" };

const SECTIONS: { id: string; title: string; body: React.ReactNode }[] = [
  {
    id: "solana",
    title: "Using Solark from Solana",
    body: (
      <>
        <ol className="list-decimal space-y-2 pl-5">
          <li><b>Connect Phantom.</b> Your Solana key becomes the only key of a Starknet account made for it. There is no new wallet to install and no new seed phrase.</li>
          <li><b>Deposit USDC.</b> On the <Link className="text-coral underline" href="/deposit">Deposit</Link> page, USDC is burned on Solana and minted on Starknet by Circle's own bridge (CCTP), 1 to 1, in about a minute.</li>
          <li><b>Trade.</b> Buy and sell coins paired with USDC. Phantom shows a short message to sign for each action. The Starknet network fee is taken from your USDC, so you never hold STRK.</li>
          <li><b>Cash out.</b> Send USDC back to the same Solana wallet from the Deposit page.</li>
        </ol>
        <p className="mt-3">The coins themselves live on Starknet. They do not appear in Phantom's token list; your <Link className="text-coral underline" href="/profile">Profile</Link> and each coin's page show your balance.</p>
      </>
    ),
  },
  {
    id: "how",
    title: "How a launch works",
    body: (
      <ol className="list-decimal space-y-2 pl-5">
        <li><b>Create.</b> Pick a name, ticker, image and a quote token. One transaction deploys the coin with a fixed supply of 1,000,000,000.</li>
        <li><b>Curve.</b> 793.1M tokens are sold on a bonding curve priced in the quote token. The price rises as people buy and falls as they sell back.</li>
        <li><b>Graduate.</b> When the curve is sold out, the quote token it collected and the reserved tokens move into an Ekubo pool at the final curve price.</li>
        <li><b>Locked.</b> That Ekubo position belongs to the Solark contract, which has no function to withdraw it. The coin then trades on Ekubo like any other.</li>
      </ol>
    ),
  },
  {
    id: "fees",
    title: "Fees and earnings",
    body: (
      <ul className="list-disc space-y-2 pl-5">
        <li><b>Launch fee:</b> about $1.50, paid in STRK.</li>
        <li><b>Trading fee:</b> 1% of each trade.</li>
        <li><b>On the curve:</b> half goes to the coin's creator, half to the Solark treasury.</li>
        <li><b>On Ekubo after graduation:</b> Ekubo keeps its protocol share first, then the rest is split half to the creator, half to the treasury.</li>
        <li>Creators claim on the <Link className="text-coral underline" href="/profile">Profile</Link> page. Fees are paid in the quote token, and after graduation partly in the coin itself.</li>
      </ul>
    ),
  },
  {
    id: "protection",
    title: "Launch protection",
    body: (
      <ul className="list-disc space-y-2 pl-5">
        <li>For the first 15 minutes each buy is capped at 2% of supply.</li>
        <li>The creator's first buy, made in the launch transaction, is capped at 5%.</li>
        <li>Selling is never restricted or paused.</li>
        <li>Before graduation a coin can only move between wallets and the curve, so nobody can open an Ekubo pool early at a bad price.</li>
      </ul>
    ),
  },
  {
    id: "protected",
    title: "Protected trading (STRK20)",
    body: (
      <>
        <ol className="list-decimal space-y-2 pl-5">
          <li><b>Shield.</b> In a wallet that supports Starknet's STRK20 privacy standard, such as Ready or Xverse, move tokens into your protected balance. You can also do it from the trade panel. This deposit is public.</li>
          <li><b>Trade.</b> Turn on Protected on a coin's page and trade as usual. Your wallet prepares the proof. Curve trades use Solark's helper contract; after graduation they use Ekubo's.</li>
          <li><b>Unshield.</b> Move tokens back to a public balance when you want. The destination and amount are public.</li>
        </ol>
        <p className="mt-3"><b>What is protected:</b> the link between your wallet and the trade. <b>What stays visible:</b> the coin, the trade size, the price, and your deposits and withdrawals. Timing and amounts can reveal patterns. This is not complete anonymity.</p>
      </>
    ),
  },
  {
    id: "bridge",
    title: "Using a Starknet wallet instead",
    body: <p>Use the <Link className="text-coral underline" href="/bridge">Bridge</Link> page to move funds from Ethereum, other chains or an exchange. It embeds Layerswap, and the official StarkGate bridge is linked there too.</p>,
  },
  {
    id: "risks",
    title: "Risks",
    body: (
      <ul className="list-disc space-y-2 pl-5">
        <li>The link between Phantom and Starknet is StarkWare's AnyStark kit. It is new and unaudited, and StarkWare says not to rely on it with funds you cannot lose.</li>
        <li>Solark's contracts are open source and tested, but have not had a paid security audit. A bug could cause loss of funds.</li>
        <li>Coins launched here are highly speculative. Most will go to zero.</li>
        <li>Locked liquidity stops the classic rug pull, but a creator or early buyer can still sell a large position.</li>
        <li>A coin shares the risk of its quote token.</li>
        <li>Anyone can launch a coin with any name. Solark does not vet or endorse them.</li>
      </ul>
    ),
  },
];

export default function DocsPage() {
  return (
    <div className="mx-auto grid max-w-5xl gap-10 lg:grid-cols-[200px_1fr]">
      <nav className="hidden lg:block">
        <div className="sticky top-24 space-y-1 text-sm">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">The guide</p>
          {SECTIONS.map((s, i) => (
            <a key={s.id} href={`#${s.id}`} className="flex justify-between rounded-xl px-3 py-2 text-muted hover:bg-white/5 hover:text-white">
              {s.title}
              <span className="num text-xs">{String(i + 1).padStart(2, "0")}</span>
            </a>
          ))}
        </div>
      </nav>
      <div>
        <h1 className="hero-title text-4xl">How Solark works</h1>
        <div className="mt-8 space-y-6">
          {SECTIONS.map((s, i) => (
            <section key={s.id} id={s.id} className="card scroll-mt-24 p-6">
              <p className="num text-xs font-semibold text-coral">{String(i + 1).padStart(2, "0")}</p>
              <h2 className="mt-1 text-xl font-bold">{s.title}</h2>
              <div className="mt-3 text-[15px] leading-relaxed text-white/80">{s.body}</div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
