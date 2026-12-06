import { NETWORK } from "@/lib/config";

/**
 * Second "pay with SOL" route: Hyperlane's SOL warp route from Solana to Starknet.
 * The buyer's SOL is locked by Hyperlane's program on Solana and the same amount of SOL
 * (a Starknet token) is minted to the buyer's own Starknet account. Solark holds nothing.
 *
 * This route only PREPARES the Solana transaction. The buyer's wallet signs and sends it.
 * It runs on the server because Hyperlane's kit is too large for the browser.
 * Addresses: github.com/hyperlane-xyz/hyperlane-registry, deployments/warp_routes/SOL/solanamainnet-starknet-config.yaml
 */
const SOLANA_DOMAIN = 1399811149;
const STARKNET_DOMAIN = 358974494;
const WARP_PROGRAM = "EfSiyLayPpfZ7uGetjmjxYh6r3LjoJjmHkkxRJmDpgaT";
const SOLANA_MAILBOX = "E588QtVUvresuXq2KoNEwAmoifCzYGpRBdHByN9KQMbi";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const fail = (message: string, status = 400) => Response.json({ error: message }, { status });

async function adapter() {
  const { MultiProtocolProvider, SealevelHypNativeAdapter } = await import("@hyperlane-xyz/sdk");
  const { ProtocolType } = await import("@hyperlane-xyz/utils");
  const provider = new MultiProtocolProvider({
    solanamainnet: {
      name: "solanamainnet",
      chainId: SOLANA_DOMAIN,
      domainId: SOLANA_DOMAIN,
      protocol: ProtocolType.Sealevel,
      rpcUrls: [{ http: process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com" }],
      nativeToken: { name: "Solana", symbol: "SOL", decimals: 9 },
    },
    starknet: {
      name: "starknet",
      chainId: "0x534e5f4d41494e",
      domainId: STARKNET_DOMAIN,
      protocol: ProtocolType.Starknet,
      rpcUrls: [{ http: "https://starknet-rpc.publicnode.com" }],
      nativeToken: { name: "StarkNet Token", symbol: "STRK", decimals: 18, denom: "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d" },
    },
  } as never);
  return new SealevelHypNativeAdapter("solanamainnet", provider, { warpRouter: WARP_PROGRAM, mailbox: SOLANA_MAILBOX });
}

/** Read-only health check: asks Hyperlane's program what the bridge fee is for 0.05 SOL. Creates nothing. */
export async function GET() {
  try {
    const a = await adapter();
    const started = Date.now();
    const quote = await a.quoteTransferRemoteGas({
      destination: STARKNET_DOMAIN,
      sender: process.env.SOLBRIDGE_PROBE_SENDER || "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9",
      recipient: "0x078d90a43fca94d93dd061d54d7d0dc008a35bb00f3e05ee3c4e442e0b6ba73d",
      amount: 50_000_000n,
    });
    return Response.json({ ok: true, ms: Date.now() - started, bridgeFee: String(quote.igpQuote?.amount ?? 0), tokenFee: String(quote.tokenFeeQuote?.amount ?? 0) });
  } catch (e) {
    return Response.json({ ok: false, reason: e instanceof Error ? e.message.slice(0, 300) : "error" });
  }
}

type Body = { from: string; to: string; lamports: string; build?: boolean };

export async function POST(req: Request) {
  if (NETWORK !== "mainnet" && !process.env.SOLBRIDGE_ON_TESTNET) return fail("Paying with SOL only exists on mainnet.", 503);
  let b: Body;
  try {
    b = (await req.json()) as Body;
  } catch {
    return fail("Bad request");
  }
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(b.from ?? "") || !/^0x[0-9a-fA-F]{1,64}$/.test(b.to ?? "")) return fail("Bad address");
  if (!/^\d{1,20}$/.test(b.lamports ?? "") || BigInt(b.lamports) <= 0n) return fail("Enter an amount");
  const amount = BigInt(b.lamports);
  try {
    const a = await adapter();
    const quote = await a.quoteTransferRemoteGas({ destination: STARKNET_DOMAIN, sender: b.from, recipient: b.to, amount });
    const bridgeFee = BigInt(quote.igpQuote?.amount ?? 0n);
    const tokenFee = BigInt(quote.tokenFeeQuote?.amount ?? 0n);
    if (!b.build) return Response.json({ bridgeFee: bridgeFee.toString(), tokenFee: tokenFee.toString() });
    const tx = await a.populateTransferRemoteTx({ weiAmountOrId: amount.toString(), destination: STARKNET_DOMAIN, recipient: b.to, fromAccountOwner: b.from });
    const versioned = "version" in tx;
    const raw = versioned ? (tx as { serialize(): Uint8Array }).serialize() : (tx as { serialize(o: object): Uint8Array }).serialize({ requireAllSignatures: false, verifySignatures: false });
    return Response.json({ tx: Buffer.from(raw).toString("base64"), versioned, bridgeFee: bridgeFee.toString(), tokenFee: tokenFee.toString() });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "error";
    return fail(/fetch failed|429|timeout/i.test(msg) ? "Solana's network did not answer. Try again in a moment." : msg.slice(0, 200), 502);
  }
}
