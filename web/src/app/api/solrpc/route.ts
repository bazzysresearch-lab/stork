import { solanaRpcFetch } from "@/lib/solrpc";

/** Read-only Solana RPC for the browser. Only the few methods the site needs are passed on. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED = new Set(["getLatestBlockhash", "getBalance", "getSignatureStatuses", "getTransaction", "getParsedTransaction", "getAccountInfo", "getMinimumBalanceForRentExemption", "getFeeForMessage", "getRecentPrioritizationFees", "getBlockHeight", "getSlot", "getGenesisHash", "getVersion", "getEpochInfo", "isBlockhashValid", "getTokenAccountsByOwner", "getMultipleAccounts", "simulateTransaction", "sendTransaction", "getSignaturesForAddress", "getTokenAccountBalance"]);

export async function POST(req: Request) {
  const text = await req.text();
  if (text.length > 20_000) return Response.json({ error: "too large" }, { status: 413 });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return Response.json({ error: "bad json" }, { status: 400 });
  }
  const calls = Array.isArray(parsed) ? parsed : [parsed];
  if (calls.length > 10 || calls.some((c) => !c || typeof c !== "object" || !ALLOWED.has(String((c as { method?: unknown }).method)))) return Response.json({ error: "method not allowed" }, { status: 403 });
  const res = await solanaRpcFetch(text);
  return new Response(await res.text(), { status: res.status, headers: { "content-type": "application/json" } });
}
