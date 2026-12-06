import { NETWORK } from "@/lib/config";

/**
 * Forwards SNIP-29 paymaster calls to the gas service, so the browser never talks to it directly
 * and a sponsorship key, when there is one, stays on the server.
 *
 * Without PAYMASTER_API_KEY the account repays its own gas in a token ("default" fee mode), so
 * this route costs the site nothing. With a key, sponsored calls are limited to the contracts
 * the site itself uses.
 */
const UPSTREAM =
  process.env.PAYMASTER_URL || (NETWORK === "mainnet" ? "https://starknet.paymaster.avnu.fi" : "https://sepolia.paymaster.avnu.fi");

const ALLOWED = new Set([
  "paymaster_isAvailable",
  "paymaster_getSupportedTokens",
  "paymaster_buildTransaction",
  "paymaster_executeTransaction",
  "paymaster_trackingIdToLatestHash",
]);

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  let body: { method?: string; id?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  if (Array.isArray(body) || !body.method || !ALLOWED.has(body.method)) {
    return Response.json({ jsonrpc: "2.0", id: body?.id ?? null, error: { code: -32601, message: "Method not allowed" } }, { status: 400 });
  }
  const raw = JSON.stringify(body);
  if (raw.length > 200_000) return Response.json({ jsonrpc: "2.0", id: body.id ?? null, error: { code: -32600, message: "Request too large" } }, { status: 413 });

  const headers: Record<string, string> = { "content-type": "application/json" };
  // Sponsorship is off unless the site owner sets both values on purpose.
  if (process.env.PAYMASTER_API_KEY && process.env.NEXT_PUBLIC_GAS_MODE === "sponsored") headers["x-paymaster-api-key"] = process.env.PAYMASTER_API_KEY;

  try {
    const res = await fetch(UPSTREAM, { method: "POST", headers, body: raw, cache: "no-store" });
    return new Response(await res.text(), { status: res.status, headers: { "content-type": "application/json" } });
  } catch {
    return Response.json({ jsonrpc: "2.0", id: body.id ?? null, error: { code: -32000, message: "The gas service did not answer. Try again in a moment." } }, { status: 502 });
  }
}
