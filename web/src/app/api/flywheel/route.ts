import { hash, num } from "starknet";
import { getQuoteTokens, provider } from "@/lib/chain";
import { BUYBACK_WALLET, LAUNCHPAD_ADDRESS, SOLARK_MINT, SOL_TOKEN } from "@/lib/config";
import { solanaRpcFetch } from "@/lib/solrpc";

/** Live status of the $SOLARK buyback: read from Starknet and Solana, nothing stored. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const BOT_STARKNET = process.env.NEXT_PUBLIC_BUYBACK_STARKNET || "0x035a6902700bce80d65836c9fd2d58044f3cfeced68ccb38e329e11fcf9591b2";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const RUN_EVERY_H = 6;

let cache: { at: number; body: unknown } | null = null;

async function sol<T>(method: string, params: unknown[]): Promise<T> {
  const r = await solanaRpcFetch(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
  const j = (await r.json()) as { result?: T; error?: { message: string } };
  if (j.error) throw new Error(j.error.message);
  return j.result as T;
}

const u256 = (r: string[]) => BigInt(r[0]) + (BigInt(r[1] ?? 0) << 128n);

type ParsedIx = { program?: string; programId?: string; parsed?: { type?: string; info?: Record<string, unknown> } };
type ParsedTx = {
  blockTime: number | null;
  meta: { err: unknown; fee: number; preBalances: number[]; postBalances: number[]; preTokenBalances?: TokBal[]; postTokenBalances?: TokBal[]; innerInstructions?: { instructions: ParsedIx[] }[] } | null;
  transaction: { message: { accountKeys: { pubkey: string }[]; instructions: ParsedIx[] } };
};
type TokBal = { mint: string; owner?: string; uiTokenAmount: { amount: string; decimals: number } };

export async function GET() {
  if (cache && Date.now() - cache.at < 45_000) return Response.json(cache.body);
  const out: Record<string, unknown> = { mint: SOLARK_MINT, solanaWallet: BUYBACK_WALLET, starknetWallet: BOT_STARKNET, runEveryHours: RUN_EVERY_H };

  // ---- Starknet side ----
  try {
    const [deployed, treasuryRaw, strk, bridged, quotes] = await Promise.all([
      provider.getClassHashAt(BOT_STARKNET).then(() => true, () => false),
      provider.getStorageAt(LAUNCHPAD_ADDRESS, hash.starknetKeccak("treasury")),
      provider.callContract({ contractAddress: STRK, entrypoint: "balance_of", calldata: [BOT_STARKNET] }).then(u256),
      provider.callContract({ contractAddress: SOL_TOKEN, entrypoint: "balance_of", calldata: [BOT_STARKNET] }).then(u256),
      getQuoteTokens(),
    ]);
    const treasury = num.toHex(String((treasuryRaw as unknown as { value?: string })?.value ?? treasuryRaw));
    const fees = await Promise.all(
      quotes.map(async (q) => ({
        symbol: q.meta.symbol,
        decimals: q.meta.decimals,
        amount: u256(await provider.callContract({ contractAddress: LAUNCHPAD_ADDRESS, entrypoint: "get_treasury_fees", calldata: [q.address] })).toString(),
      })),
    );
    out.starknet = { deployed, feesFlowToBot: BigInt(treasury) === BigInt(BOT_STARKNET), strk: strk.toString(), bridgedSol: bridged.toString(), feesWaiting: fees.filter((f) => f.amount !== "0") };
  } catch (e) {
    out.starknetError = e instanceof Error ? e.message.slice(0, 120) : "error";
  }

  // ---- Solana side ----
  try {
    const [balance, supply, sigs] = await Promise.all([
      BUYBACK_WALLET ? sol<{ value: number }>("getBalance", [BUYBACK_WALLET, { commitment: "confirmed" }]) : Promise.resolve({ value: 0 }),
      sol<{ value: { amount: string; decimals: number } }>("getTokenSupply", [SOLARK_MINT]),
      BUYBACK_WALLET ? sol<{ signature: string; blockTime: number | null; err: unknown }[]>("getSignaturesForAddress", [BUYBACK_WALLET, { limit: 40 }]) : Promise.resolve([]),
    ]);
    const decimals = supply.value.decimals;
    let solSpent = 0n;
    let bought = 0n;
    let burned = 0n;
    const events: { kind: "buy" | "burn" | "in"; amount: string; sol?: string; sig: string; at: number | null }[] = [];
    const ok = sigs.filter((s) => !s.err).slice(0, 25);
    const txs = await Promise.all(ok.map((s) => sol<ParsedTx | null>("getTransaction", [s.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]).catch(() => null)));
    txs.forEach((tx, i) => {
      if (!tx?.meta) return;
      const sig = ok[i].signature;
      const keys = tx.transaction.message.accountKeys.map((k) => k.pubkey);
      const me = keys.indexOf(BUYBACK_WALLET);
      const solDelta = me >= 0 ? BigInt(tx.meta.postBalances[me]) - BigInt(tx.meta.preBalances[me]) : 0n;
      const tok = (list?: TokBal[]) => (list ?? []).filter((b) => b.mint === SOLARK_MINT && b.owner === BUYBACK_WALLET).reduce((a, b) => a + BigInt(b.uiTokenAmount.amount), 0n);
      const tokDelta = tok(tx.meta.postTokenBalances) - tok(tx.meta.preTokenBalances);
      const all = [...tx.transaction.message.instructions, ...(tx.meta.innerInstructions ?? []).flatMap((x) => x.instructions)];
      const burnIx = all.filter((ix) => ix.parsed && (ix.parsed.type === "burn" || ix.parsed.type === "burnChecked") && ix.parsed.info?.mint === SOLARK_MINT);
      if (burnIx.length) {
        const amt = burnIx.reduce((a, ix) => a + BigInt(String((ix.parsed!.info!.amount ?? (ix.parsed!.info!.tokenAmount as { amount?: string })?.amount ?? 0))), 0n);
        burned += amt;
        events.push({ kind: "burn", amount: amt.toString(), sig, at: tx.blockTime });
      } else if (tokDelta > 0n) {
        bought += tokDelta;
        solSpent += -solDelta;
        events.push({ kind: "buy", amount: tokDelta.toString(), sol: (-solDelta).toString(), sig, at: tx.blockTime });
      } else if (solDelta > 1_000_000n) {
        events.push({ kind: "in", amount: "0", sol: solDelta.toString(), sig, at: tx.blockTime });
      }
    });
    const lastRun = events.find((e) => e.kind !== "in")?.at ?? null;
    out.solana = {
      sol: String(balance.value),
      decimals,
      supply: supply.value.amount,
      solSpent: solSpent.toString(),
      bought: bought.toString(),
      burned: burned.toString(),
      lastRun,
      nextRun: lastRun ? lastRun + RUN_EVERY_H * 3600 : null,
      events: events.slice(0, 20),
    };
  } catch (e) {
    out.solanaError = e instanceof Error ? e.message.slice(0, 120) : "error";
  }

  cache = { at: Date.now(), body: out };
  return Response.json(out);
}
