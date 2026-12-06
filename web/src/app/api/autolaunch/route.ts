import { after } from "next/server";
import { runLink, status } from "@/lib/autolaunch";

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
function hop(url: string) {
  const headers: Record<string, string> = {};
  if (process.env.VERCEL_ENV === "preview" && process.env.VERCEL_AUTOMATION_BYPASS_SECRET) headers["x-vercel-protection-bypass"] = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  return fetch(url, { method: "POST", headers, signal: AbortSignal.timeout(20_000) });
}

export async function GET() {
  try {
    return Response.json(await status(), { headers: { "cache-control": "no-store" } });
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
