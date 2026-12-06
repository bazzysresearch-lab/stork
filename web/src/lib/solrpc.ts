// Solana JSON-RPC with fallbacks. Public Solana nodes refuse many browser and cloud requests
// (403), so the browser goes through /api/solrpc and the server tries several nodes in turn.
import { NETWORK } from "./config";

export const SOLANA_UPSTREAMS: string[] = [
  process.env.SOLANA_RPC_URL || "",
  ...(NETWORK === "mainnet"
    ? ["https://solana-rpc.publicnode.com", "https://api.mainnet-beta.solana.com", "https://solana.drpc.org"]
    : ["https://api.devnet.solana.com", "https://solana-devnet-rpc.publicnode.com"]),
].filter(Boolean);

/** Sends one JSON-RPC body to the first node that answers properly. Server only. */
export async function solanaRpcFetch(body: string): Promise<Response> {
  let last: Response | null = null;
  for (const url of SOLANA_UPSTREAMS) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, cache: "no-store", signal: AbortSignal.timeout(12_000) });
      if (res.ok) return res;
      last = res;
    } catch {
      // next node
    }
  }
  return last ?? new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "No Solana node answered" } }), { status: 502 });
}

/** For web3.js Connection on the server: same request, any working node. */
export const fallbackFetch = (async (_input: unknown, init?: RequestInit) => solanaRpcFetch(String(init?.body ?? ""))) as typeof fetch;

/** The URL a browser Connection should use. */
export function browserSolanaRpc(): string {
  return typeof window === "undefined" ? SOLANA_UPSTREAMS[0] : `${window.location.origin}/api/solrpc`;
}
