import { getTokenDirect, getTradesDirect } from "@/lib/chain";

/** A coin's trades with real block times, read once on the server and shared (10 s, edge cached). */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const mem = new Map<string, { at: number; body: string }>();
const replacer = (_k: string, v: unknown) => (typeof v === "bigint" ? { $b: v.toString() } : v);

export async function GET(req: Request) {
  const address = new URL(req.url).searchParams.get("address") ?? "";
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(address)) return Response.json({ error: "bad address" }, { status: 400 });
  const key = BigInt(address).toString(16);
  const hit = mem.get(key);
  let body: string;
  if (hit && Date.now() - hit.at < 10_000) body = hit.body;
  else {
    try {
      const token = await getTokenDirect(address);
      body = JSON.stringify(token ? await getTradesDirect(token) : [], replacer);
      mem.set(key, { at: Date.now(), body });
    } catch (e) {
      console.error("trades read failed", e instanceof Error ? e.message.slice(0, 200) : e);
      if (hit) body = hit.body;
      else return Response.json({ error: "busy" }, { status: 503, headers: { "cache-control": "no-store" } });
    }
  }
  return new Response(body, { headers: { "content-type": "application/json", "cache-control": "public, s-maxage=10, stale-while-revalidate=120" } });
}
