import { after } from "next/server";
import { listBuyOnce, runLink, status, testBuyOnce } from "@/lib/autolaunch";

/**
 * The PQC auto-launch job (see lib/autolaunch.ts).
 *   GET               wallet address, balance, schedule and which coins are out
 *   POST              start the job (does nothing while it is off, finished, or already running)
 *   POST ?chain=<id>  the job's own next link; any other id is ignored
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function selfOrigin(req: Request): string {
  if (process.env.AUTOLAUNCH_SELF_URL) return process.env.AUTOLAUNCH_SELF_URL.replace(/\/$/, "");
  // a preview deployment calls itself (behind Vercel login, so through the automation bypass)
  if (process.env.VERCEL_ENV === "preview" && process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return new URL(req.url).origin;
}

/** Lets the job call itself on a login-protected preview; production (solark.fun) needs nothing. */
async function hop(url: string) {
  const headers: Record<string, string> = {};
  if (process.env.VERCEL_ENV === "preview" && process.env.VERCEL_AUTOMATION_BYPASS_SECRET) headers["x-vercel-protection-bypass"] = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  // a deploy or a cold start can drop one call: retry until the next link accepts
  for (let i = 0; i < 5; i++) {
    const res = await fetch(url, { method: "POST", headers, signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (res && res.status === 202) return;
    console.error("autolaunch handover attempt failed", res?.status);
    await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
  }
  throw new Error("handover failed 5 times");
}

export async function GET(req: Request) {
  try {
    // one approved 1 STRK test buy of HVAULT; runs once ever, later calls only report the result
    if (new URL(req.url).searchParams.get("listbuy") === "pqc9") return Response.json(await listBuyOnce(), { headers: { "cache-control": "no-store" } });
    if (new URL(req.url).searchParams.get("testbuy") === "hvault") return Response.json(await testBuyOnce(), { headers: { "cache-control": "no-store" } });
    const st = await status();
    // watchdog: anyone looking at the status revives a chain that died (deploys can cut one)
    // ?peek=1 only reads; anything else also restarts a stopped job
    if (st.enabled && !st.done && !st.running && new URL(req.url).searchParams.get("peek") !== "1") {
      const origin = selfOrigin(req);
      after(() => hop(`${origin}/api/autolaunch`).catch((e) => console.error("autolaunch revive failed", e)));
    }
    return Response.json(st, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const raw = new URL(req.url).searchParams.get("chain");
  const chain = raw && /^[0-9a-f]{16}$/.test(raw) ? raw : undefined;
  if (raw && !chain) return Response.json({ error: "bad chain" }, { status: 400 });
  const origin = selfOrigin(req);
  after(async () => {
    try {
      const { next } = await runLink(chain, origin);
      if (next) {
        // hand over to a fresh function call; it answers at once and works in its own after()
        await hop(`${origin}/api/autolaunch?chain=${next}`).catch((e) => console.error("autolaunch handover failed", e));
      }
    } catch (e) {
      console.error("autolaunch link failed", e);
      // keep the chain alive through a passing RPC or storage error
      if (chain) {
        await new Promise((r) => setTimeout(r, 30_000));
        await hop(`${origin}/api/autolaunch?chain=${chain}`).catch(() => {});
      }
    }
  });
  return Response.json({ accepted: true }, { status: 202 });
}
