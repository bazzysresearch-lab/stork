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
        <li><b>Straight to Ekubo.</b> The same transaction puts the whole supply into an Ekubo pool at the starting price. There is no bonding curve and no waiting: the coin trades from the first second, and the price rises as people buy and falls as they sell.</li>
        <li><b>Locked.</b> That Ekubo position belongs to the Solark contract, which has no function to withdraw it. Nobody can pull the liquidity, including the creator and Solark.</li>
      </ol>
    ),
  },
  {
    id: "fees",
    title: "Fees and earnings",
    body: (
      <ul className="list-disc space-y-2 pl-5">
        <li><b>Launch fee:</b> 25 STRK.</li>
        <li><b>Trading fee:</b> 1% of each trade.</li>
        <li>The fee is the Ekubo pool's fee. Half goes to the coin's creator. Solark's half buys the same coin back on its pool and burns it, together with Solark's share of fees paid in the coin. This runs inside the launch contract when fees are collected, and anyone can trigger it with the Burn now button on a coin's page.</li>
        <li>Creators claim on the <Link className="text-coral underline" href="/profile">Profile</Link> page. Fees are paid partly in the quote token and partly in the coin itself.</li>
      </ul>
    ),
  },
  {
    id: "protection",
    title: "Launch rules",
    body: (
      <ul className="list-disc space-y-2 pl-5">
        <li>The creator's first buy, made in the launch transaction, is capped at 5% of supply. Everything else is in the pool.</li>
        <li>There is no buy limit and no launch tax: anyone, including bots, can buy any size from the first block.</li>
        <li>Selling is never restricted or paused.</li>
        <li>If someone opens the coin's pool early at a wrong price, the launch moves it back to the starting price before adding liquidity.</li>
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
          <li><b>Trade.</b> Turn on Protected on a coin's page and trade as usual. Your wallet prepares the proof. Trades go through Ekubo's helper contract (mainnet only).</li>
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
