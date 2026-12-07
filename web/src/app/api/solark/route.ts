import { SOLARK_TOKEN } from "@/lib/config";
import { CASHOUT_FEE_BPS, CASHOUT_FLAT, MIN_CASHOUT, payCashOut, readCashOut, relayCashOut, reserveStatus, solarkEnabled } from "@/lib/solark-bridge";

/**
 * $SOLARK on Starknet.
 *   GET                         backing: Starknet circulation vs real $SOLARK held on Solana, fees
 *   GET  ?tx=<starknet tx>      state of a cash-out
 *   POST {action:"cashout", solana, outside}  runs a signed sell-and-burn for the user (Solark pays gas), then pays out on Solana
 *   POST {action:"claim", solana, tx}         pays out on Solana for a burn the user sent themselves
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const fail = (error: string, status = 400) => Response.json({ error }, { status });
const SOL_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TX = /^0x[0-9a-fA-F]{1,64}$/;
const big = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]));

export async function GET(req: Request) {
  if (!solarkEnabled()) return Response.json({ enabled: false });
  const tx = new URL(req.url).searchParams.get("tx");
  if (tx) {
    if (!TX.test(tx)) return fail("Bad transaction id");
    return Response.json({ enabled: true, result: await readCashOut(tx) });
  }
  try {
    const st = await reserveStatus();
    return Response.json(
      { enabled: true, ...big(st), feeBps: CASHOUT_FEE_BPS.toString(), flatFee: CASHOUT_FLAT.toString(), minCashOut: MIN_CASHOUT.toString() },
      { headers: { "cache-control": "public, s-maxage=15, stale-while-revalidate=60" } },
    );
  } catch (e) {
    console.error("solark status", e);
    return Response.json({ enabled: true, token: SOLARK_TOKEN, error: "Could not read the reserve right now" });
  }
}

export async function POST(req: Request) {
  if (!solarkEnabled()) return fail("$SOLARK on Starknet is not switched on yet.", 503);
  let b: { action?: string; solana?: string; outside?: unknown; tx?: string };
  try {
    b = await req.json();
  } catch {
    return fail("Bad request");
  }
  if (!SOL_ADDR.test(b.solana ?? "")) return fail("Bad Solana address");
  try {
    if (b.action === "cashout") {
      const tx = await relayCashOut({ solana: b.solana!, outside: b.outside });
      return Response.json(await payCashOut(tx, b.solana!));
    }
    if (b.action === "claim") {
      if (!TX.test(b.tx ?? "")) return fail("Bad transaction id");
      return Response.json(await payCashOut(b.tx!, b.solana!));
    }
  } catch (e) {
    console.error("solark", b.action, e);
    return fail(e instanceof Error ? e.message.slice(0, 300) : "Failed", 500);
  }
  return fail("Unknown action");
}
