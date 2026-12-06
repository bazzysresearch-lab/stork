import { NETWORK } from "@/lib/config";

/**
 * SOL on Solana <-> a token on Starknet, through NEAR Intents' 1Click API.
 * The service gives a deposit address; whatever is sent there is swapped by its solvers and
 * delivered to the recipient on the other chain, or refunded to the sender if it cannot fill.
 * Solark never holds the funds. The service only exists on mainnet.
 *
 * Kept on the server so an API token (ONECLICK_JWT, optional, removes the service's 0.1% fee)
 * never reaches the browser, and so the browser cannot pick arbitrary assets.
 */
const API = "https://1click.chaindefuser.com/v0";

type Asset = { assetId: string; decimals: number; blockchain: string; symbol: string; price?: number; contractAddress?: string };

let cache: { at: number; list: Asset[] } | null = null;
async function assets(): Promise<Asset[]> {
  if (cache && Date.now() - cache.at < 10 * 60_000) return cache.list;
  const res = await fetch(`${API}/tokens`, { cache: "no-store" });
  if (!res.ok) throw new Error("The swap service did not answer");
  const list = (await res.json()) as Asset[];
  cache = { at: Date.now(), list };
  return list;
}

const isSol = (a: Asset) => a.blockchain === "sol" && a.symbol === "SOL" && !a.contractAddress;
function onStarknet(list: Asset[], token: string) {
  return list.find((a) => {
    if (a.blockchain !== "starknet" || !a.contractAddress) return false;
    try {
      return BigInt(a.contractAddress) === BigInt(token);
    } catch {
      return false;
    }
  });
}

function headers(): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  if (process.env.ONECLICK_JWT) h.authorization = `Bearer ${process.env.ONECLICK_JWT}`;
  return h;
}

const fail = (message: string, status = 400) => Response.json({ error: message }, { status });

export const dynamic = "force-dynamic";

/** Which Starknet tokens can be reached from SOL: GET /api/swap?supported=1. Status: GET /api/swap?deposit=<address>. */
export async function GET(req: Request) {
  if (NETWORK !== "mainnet") return fail("Paying with SOL only exists on mainnet. The testnet has no SOL swap route.", 503);
  const url = new URL(req.url);
  try {
    if (url.searchParams.get("supported")) {
      const list = await assets();
      return Response.json({ tokens: list.filter((a) => a.blockchain === "starknet" && a.contractAddress).map((a) => ({ address: a.contractAddress, symbol: a.symbol })) });
    }
    const deposit = url.searchParams.get("deposit");
    if (!deposit || !/^[0-9a-zA-Z]{20,80}$/.test(deposit)) return fail("Missing deposit address");
    const res = await fetch(`${API}/status?depositAddress=${encodeURIComponent(deposit)}`, { headers: headers(), cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as { status?: string; swapDetails?: { amountOut?: string; refundedAmount?: string } };
    if (!res.ok) return Response.json({ status: "PENDING_DEPOSIT" });
    return Response.json({ status: body.status ?? "PENDING_DEPOSIT", amountOut: body.swapDetails?.amountOut ?? null, refunded: body.swapDetails?.refundedAmount ?? null });
  } catch (e) {
    return fail(e instanceof Error ? e.message : "The swap service did not answer", 502);
  }
}

type Body = {
  /** "in": SOL on Solana to a Starknet token. "out": a Starknet token to SOL on Solana. */
  direction: "in" | "out";
  /** Starknet token address (the coin's pair token) */
  token: string;
  /** amount of the paying asset, smallest unit (lamports for "in") */
  amount: string;
  starknetAddress: string;
  solanaAddress: string;
  /** false asks the service for a real deposit address */
  dry: boolean;
  slippageBps?: number;
};

export async function POST(req: Request) {
  if (NETWORK !== "mainnet") return fail("Paying with SOL only exists on mainnet. The testnet has no SOL swap route.", 503);
  let b: Body;
  try {
    b = (await req.json()) as Body;
  } catch {
    return fail("Bad request");
  }
  if (!/^\d{1,40}$/.test(b.amount ?? "") || BigInt(b.amount) <= 0n) return fail("Enter an amount");
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(b.starknetAddress ?? "") || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(b.solanaAddress ?? "")) return fail("Bad address");
  try {
    const list = await assets();
    const sol = list.find(isSol);
    const stark = onStarknet(list, b.token);
    if (!sol) return fail("The swap service does not list SOL right now", 502);
    if (!stark) return fail("This coin's pair token cannot be reached from SOL yet");
    const isIn = b.direction !== "out";
    const body = {
      dry: b.dry !== false,
      swapType: "EXACT_INPUT",
      slippageTolerance: Math.min(500, Math.max(10, Math.round(b.slippageBps ?? 100))),
      originAsset: isIn ? sol.assetId : stark.assetId,
      depositType: "ORIGIN_CHAIN",
      destinationAsset: isIn ? stark.assetId : sol.assetId,
      amount: b.amount,
      refundTo: isIn ? b.solanaAddress : b.starknetAddress,
      refundType: "ORIGIN_CHAIN",
      recipient: isIn ? b.starknetAddress : b.solanaAddress,
      recipientType: "DESTINATION_CHAIN",
      deadline: new Date(Date.now() + 30 * 60_000).toISOString(),
    };
    const res = await fetch(`${API}/quote`, { method: "POST", headers: headers(), body: JSON.stringify(body), cache: "no-store" });
    const json = (await res.json().catch(() => ({}))) as { message?: string; quote?: { depositAddress?: string; amountIn: string; amountOut: string; minAmountOut: string; timeEstimate?: number; amountInUsd?: string; amountOutUsd?: string } };
    if (!res.ok || !json.quote) return fail(json.message || "No quote for this amount. Try a larger amount.", res.ok ? 502 : res.status);
    const q = json.quote;
    return Response.json({
      depositAddress: q.depositAddress ?? null,
      amountIn: q.amountIn,
      amountOut: q.amountOut,
      minAmountOut: q.minAmountOut,
      seconds: q.timeEstimate ?? null,
      usdIn: q.amountInUsd ?? null,
      usdOut: q.amountOutUsd ?? null,
      outDecimals: isIn ? stark.decimals : sol.decimals,
      outSymbol: isIn ? stark.symbol : "SOL",
    });
  } catch (e) {
    return fail(e instanceof Error ? e.message : "The swap service did not answer", 502);
  }
}
