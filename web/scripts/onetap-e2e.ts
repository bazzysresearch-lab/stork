// End-to-end test of the one-tap launcher on Starknet Sepolia + Solana devnet, run on a PC.
// Usage: node onetap-e2e.mjs <folder with launcher-sepolia.json, launcher-sol-devnet.json, payer-devnet.json>
// Keys are read from files and never printed.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] || ".";
const j = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8").replace(/^﻿/, ""));
const stark = j("launcher-sepolia.json");
const env = process.env;
env.NEXT_PUBLIC_NETWORK = "sepolia";
env.NEXT_PUBLIC_LAUNCHPAD_ADDRESS = "0x0631a9a2643e701a920b98c008d0b9fd6630c9b3c0d64ead7ef124e76f88d09d";
env.NEXT_PUBLIC_DEPLOY_BLOCK = "19237113";
env.LAUNCHER_ENABLED = "1";
env.LAUNCHER_STARK_ADDRESS = stark.address;
env.LAUNCHER_STARK_KEY = stark.starkKey;
env.LAUNCHER_SOL_SECRET = JSON.stringify(j("launcher-sol-devnet.json"));
env.LAUNCHER_ORDER_SECRET = "e2e-" + Date.now();
env.LAUNCHER_STATE_DIR = join(dir, "state");
env.LAUNCHER_SOLANA_RPC = env.LAUNCHER_SOLANA_RPC || "https://api.devnet.solana.com";
env.LAUNCHER_MAX_BUY_LAMPORTS = "150000000";

async function main() {
  const L = await import("../src/lib/launcher");
  const { balanceOf, provider } = await import("../src/lib/chain");
  const web3 = await import("@solana/web3.js");
  const { stark: S } = await import("starknet");
  const payer = web3.Keypair.fromSecretKey(Uint8Array.from(j("payer-devnet.json")));
  const conn = new web3.Connection(env.LAUNCHER_SOLANA_RPC!, "confirmed");
  const STRK = L.STRK;
  const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

  async function pay(to: string, lamports: bigint, memo: string) {
    const tx = new web3.Transaction()
      .add(web3.SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: new web3.PublicKey(to), lamports }))
      .add(new web3.TransactionInstruction({ programId: new web3.PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"), keys: [{ pubkey: payer.publicKey, isSigner: true, isWritable: false }], data: Buffer.from(memo) }));
    return web3.sendAndConfirmTransaction(conn, tx, [payer], { commitment: "confirmed" });
  }

  async function creatorOf(token: string) {
    const r = await provider.callContract({ contractAddress: env.NEXT_PUBLIC_LAUNCHPAD_ADDRESS!, entrypoint: "get_curve", calldata: [token] });
    return r; // the creator is one of the fields; compared below by inclusion
  }

  const results: Record<string, string> = {};
  async function run(label: string, buyLamports: bigint, expect: "launched" | "refunded") {
    const user = S.randomAddress();
    const solBefore = BigInt(await conn.getBalance(payer.publicKey));
    const t0 = Date.now();
    const o = await L.createOrder({ name: `Onetap ${label}`, symbol: `OT${label}`, metadataUri: JSON.stringify({ description: "one-tap e2e" }), quote: STRK, buyLamports, solana: payer.publicKey.toBase58(), starknet: user });
    log(label, "order", o.order.id, "price", o.order.lamports, "lamports, buyStrk", o.order.buyStrk);
    const sig = await pay(o.depositAddress, BigInt(o.order.lamports), o.order.id);
    const t1 = Date.now();
    log(label, "paid", sig, `${t1 - t0} ms`);
    const r = await L.fulfill(o.ticket, sig);
    const t2 = Date.now();
    log(label, "result", JSON.stringify(r), `fulfill ${t2 - t1} ms, total ${t2 - t0} ms`);
    // replay must not launch again
    const again = await L.fulfill(o.ticket, sig);
    const replayOk = JSON.stringify(again) === JSON.stringify(r) || (again.status === r.status);
    let ok = r.status === expect && replayOk;
    if (r.status === "launched") {
      const coins = await balanceOf(r.token, user);
      const left = await balanceOf(r.token, env.LAUNCHER_STARK_ADDRESS!);
      const curve = await creatorOf(r.token);
      const isCreator = curve.some((x) => BigInt(x) === BigInt(user));
      log(label, "user coins", coins.toString(), "launcher coins left", left.toString(), "user is creator", isCreator, "handover", r.handoverTx);
      ok = ok && isCreator && left === 0n && (buyLamports === 0n || coins > 0n) && !!r.handoverTx;
    }
    if (r.status === "refunded") {
      await new Promise((x) => setTimeout(x, 2000));
      const solAfter = BigInt(await conn.getBalance(payer.publicKey));
      log(label, "payer SOL before", solBefore.toString(), "after", solAfter.toString(), "lost", (solBefore - solAfter).toString());
      ok = ok && solBefore - solAfter < 20_000n;
    }
    results[label] = ok ? "PASS" : "FAIL";
    log(label, results[label]);
  }

  log("launcher STRK", (await balanceOf(STRK, env.LAUNCHER_STARK_ADDRESS!)).toString(), "deposit", await L.depositAddress());
  await run("A", 0n, "launched"); // no first buy
  await run("B", 2_500_000n, "launched"); // small first buy (testnet STRK pool is tiny; 5% cap)
  await run("C", 100_000_000n, "refunded"); // first buy far over the 5% cap: launch reverts, SOL goes back
  log("launcher STRK after", (await balanceOf(STRK, env.LAUNCHER_STARK_ADDRESS!)).toString());
  console.log("SUMMARY", JSON.stringify(results));
}

main().catch((e) => {
  console.error("ERROR", e instanceof Error ? e.message : e);
  process.exit(1);
});
