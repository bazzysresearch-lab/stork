import { getTokenDirect, listTokensDirect } from "@/lib/chain";

/**
 * Coin list and single coins, read from Starknet once and shared by every visitor:
 * kept in memory for 10 s and at Vercel's edge (stale copies served while refreshing),
 * so browsers never hit the public node themselves. Visitors never see raw node errors.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const TTL = 10_000;
const mem = new Map<string, { at: number; body: string }>();
const inflight = new Map<string, Promise<string>>();
const replacer = (_k: string, v: unknown) => (typeof v === "bigint" ? { $b: v.toString() } : v);

function load(key: string, fn: () => Promise<unknown>): Promise<string> {
  let p = inflight.get(key);
  if (!p) {
    p = fn()
      .then((v) => {
        const body = JSON.stringify(v, replacer);
        mem.set(key, { at: Date.now(), body });
        return body;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

export async function GET(req: Request) {
  const address = new URL(req.url).searchParams.get("address");
  if (address && !/^0x[0-9a-fA-F]{1,64}$/.test(address)) return Response.json({ error: "bad address" }, { status: 400 });
  const key = address ? `t:${BigInt(address).toString(16)}` : "list";
  const hit = mem.get(key);
  let body: string;
  if (hit && Date.now() - hit.at < TTL) body = hit.body;
  else {
    try {
      body = await load(key, () => (address ? getTokenDirect(address) : listTokensDirect()));
    } catch (e) {
      console.error("coins read failed", e instanceof Error ? e.message.slice(0, 200) : e);
      if (hit) body = hit.body; // serve the last good copy
      else return Response.json({ error: "busy" }, { status: 503, headers: { "cache-control": "no-store" } });
    }
  }
  return new Response(body, { headers: { "content-type": "application/json", "cache-control": "public, s-maxage=10, stale-while-revalidate=120" } });
}
