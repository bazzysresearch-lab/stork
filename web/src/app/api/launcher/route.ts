import { createOrder, depositAddress, fulfill, launcherEnabled, price, priceBnb, readOrder, readResult } from "@/lib/launcher";
import { BNB_CHAIN, bnbEnabled, evmDepositAddress } from "@/lib/evmpay";

/**
 * One-tap launch with SOL.
 *   GET  ?buy=<lamports>            what a launch costs now, and whether one-tap is on
 *   GET  ?sig=<solana signature>    the state of a paid launch
 *   POST {action:"order", ...}       a signed price ticket and the address to pay
 *   POST {action:"fulfill", ticket, sig}  checks the payment and launches (or refunds)
 *
 * Paying with BNB on BSC: add pay=bnb (GET) or pay:"bnb" (POST). Amounts are then wei, `evm` is
 * the paying wallet, `newAccountKey` (optional) the Stark public key of a Solark account the
 * launcher should deploy for the user, and `sig` is the BSC transaction hash.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const fail = (error: string, status = 400) => Response.json({ error }, { status });
const SOL_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIG = /^([1-9A-HJ-NP-Za-km-z]{64,90}|0x[0-9a-fA-F]{64})$/;
const EVM_ADDR = /^0x[0-9a-fA-F]{40}$/;
const FELT = /^0x[0-9a-fA-F]{1,64}$/;

export async function GET(req: Request) {
  if (!launcherEnabled()) return Response.json({ enabled: false });
  const u = new URL(req.url);
  const sig = u.searchParams.get("sig");
  if (sig) {
    if (!SIG.test(sig)) return fail("Bad payment id");
    return Response.json({ enabled: true, result: await readResult(sig) });
  }
  if (u.searchParams.get("pay") === "bnb") {
    if (!bnbEnabled()) return Response.json({ enabled: false });
    const wei = u.searchParams.get("buy") ?? "0";
    if (!/^\d{1,22}$/.test(wei)) return fail("Bad amount");
    try {
      const p = await priceBnb(BigInt(wei), u.searchParams.get("fresh") === "1");
      return Response.json({ enabled: true, chainId: BNB_CHAIN.id, depositAddress: evmDepositAddress(), wei: p.lamports.toString(), buyStrk: p.buyStrk.toString(), feeStrk: p.feeStrk.toString() });
    } catch (e) {
      return Response.json({ enabled: true, error: e instanceof Error ? e.message : "No price right now" });
    }
  }
  const buy = u.searchParams.get("buy") ?? "0";
  if (!/^\d{1,15}$/.test(buy)) return fail("Bad amount");
  try {
    const p = await price(BigInt(buy));
    return Response.json({ enabled: true, depositAddress: await depositAddress(), lamports: p.lamports.toString(), buyStrk: p.buyStrk.toString(), feeStrk: p.feeStrk.toString() });
  } catch (e) {
    return Response.json({ enabled: true, error: e instanceof Error ? e.message : "No price right now" });
  }
}

type Body = {
  action?: string;
  name?: string;
  symbol?: string;
  metadataUri?: string;
  quote?: string;
  buyLamports?: string;
  solana?: string;
  starknet?: string;
  ticket?: string;
  sig?: string;
  pay?: string;
  evm?: string;
  newAccountKey?: string;
};

export async function POST(req: Request) {
  if (!launcherEnabled()) return fail("One-tap launch is not switched on.", 503);
  let b: Body;
  try {
    b = (await req.json()) as Body;
  } catch {
    return fail("Bad request");
  }
  if (b.action === "order") {
    const name = (b.name ?? "").trim();
    const symbol = (b.symbol ?? "").trim().toUpperCase();
    const metadataUri = b.metadataUri ?? "";
    if (name.length < 2 || name.length > 32) return fail("Name must be 2 to 32 characters");
    if (!/^[A-Z0-9]{2,10}$/.test(symbol)) return fail("Ticker must be 2 to 10 letters or digits");
    if (metadataUri.length > 2000) return fail("Description and links are too long");
    if (!/^0x[0-9a-fA-F]{1,64}$/.test(b.quote ?? "") || !/^0x[0-9a-fA-F]{1,64}$/.test(b.starknet ?? "")) return fail("Bad address");
    if (b.pay === "bnb") {
      if (!bnbEnabled()) return fail("Paying with BNB is not switched on.", 503);
      if (!EVM_ADDR.test(b.evm ?? "")) return fail("Bad BNB Chain address");
      if (b.newAccountKey !== undefined && !FELT.test(b.newAccountKey)) return fail("Bad account key");
      if (!/^\d{1,22}$/.test(b.buyLamports ?? "0")) return fail("Bad amount");
      try {
        const o = await createOrder({ name, symbol, metadataUri, quote: b.quote!, buyLamports: BigInt(b.buyLamports ?? "0"), solana: b.evm!, starknet: b.starknet!, pay: "bnb", newAccountKey: b.newAccountKey });
        return Response.json({ ticket: o.ticket, id: o.order.id, depositAddress: o.depositAddress, wei: o.order.lamports, chainId: BNB_CHAIN.id, exp: o.order.exp });
      } catch (e) {
        return fail(e instanceof Error ? e.message : "Could not price this launch", 409);
      }
    }
    if (!SOL_ADDR.test(b.solana ?? "")) return fail("Bad Solana address");
    if (!/^\d{1,15}$/.test(b.buyLamports ?? "0")) return fail("Bad amount");
    try {
      const o = await createOrder({ name, symbol, metadataUri, quote: b.quote!, buyLamports: BigInt(b.buyLamports ?? "0"), solana: b.solana!, starknet: b.starknet! });
      return Response.json({ ticket: o.ticket, id: o.order.id, depositAddress: o.depositAddress, lamports: o.order.lamports, exp: o.order.exp });
    } catch (e) {
      return fail(e instanceof Error ? e.message : "Could not price this launch", 409);
    }
  }
  if (b.action === "fulfill") {
    if (!b.ticket || !readOrder(b.ticket)) return fail("This launch ticket is not valid");
    if (!SIG.test(b.sig ?? "")) return fail("Bad payment id");
    try {
      return Response.json(await fulfill(b.ticket, b.sig!));
    } catch (e) {
      return fail(e instanceof Error ? e.message.slice(0, 300) : "Launch failed", 500);
    }
  }
  return fail("Unknown action");
}
