// End-to-end test of the one-tap launcher paid in BNB: Starknet Sepolia + a local BSC-testnet
// chain (ganache, chain id 97), run on a PC. The real BSC testnet RPC and the Pyth price are read too.
// Usage: npx tsx scripts/bnb-e2e.ts <folder with launcher-sepolia.json and launcher-sol-devnet.json> [rpc, default http://127.0.0.1:8545]
// Start the local chain first: npx ganache --chain.chainId 97 --wallet.deterministic --server.port 8545
// Keys are read from files and never printed.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] || ".";
const rpc = process.argv[3] || "http://127.0.0.1:8545";
const j = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8").replace(/^﻿/, ""));
const stark = j("launcher-sepolia.json");
const env = process.env;
env.NEXT_PUBLIC_NETWORK = "sepolia";
env.NEXT_PUBLIC_LAUNCHPAD_ADDRESS = env.NEXT_PUBLIC_LAUNCHPAD_ADDRESS || "0x0631a9a2643e701a920b98c008d0b9fd6630c9b3c0d64ead7ef124e76f88d09d";
env.NEXT_PUBLIC_DEPLOY_BLOCK = env.NEXT_PUBLIC_DEPLOY_BLOCK || "19237113";
env.LAUNCHER_ENABLED = "1";
env.LAUNCHER_BNB = "1";
env.LAUNCHER_BSC_RPC = rpc;
env.LAUNCHER_STARK_ADDRESS = stark.address;
env.LAUNCHER_STARK_KEY = stark.starkKey;
env.LAUNCHER_SOL_SECRET = JSON.stringify(j("launcher-sol-devnet.json"));
env.LAUNCHER_ORDER_SECRET = "bnb-e2e-" + Date.now();
env.LAUNCHER_STATE_DIR = join(dir, "state-bnb");

// ganache's first deterministic account (public test key, holds 1000 test ETH on a fresh ganache)
const PAYER_KEY = "0x4f3edf983ac636a65a842ce7c78d9aa706d3b113bce9c46f30d7d21715b23b1d";

async function main() {
  const L = await import("../src/lib/launcher");
  const E = await import("../src/lib/evmpay");
  const A = await import("../src/lib/evmaccount");
  const { balanceOf, provider } = await import("../src/lib/chain");
  const { Account, CallData, cairo, stark: S } = await import("starknet");
  const viem = await import("viem");
  const { privateKeyToAccount, generatePrivateKey } = await import("viem/accounts");
  const { bscTestnet } = await import("viem/chains");
  const STRK = L.STRK;
  const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
  const results: Record<string, string> = {};
  const check = (label: string, ok: boolean) => {
    results[label] = ok ? "PASS" : "FAIL";
    log(label, results[label]);
  };

  // --- read-only checks against the real world
  const realBsc = viem.createPublicClient({ chain: bscTestnet, transport: viem.http("https://bsc-testnet-rpc.publicnode.com") });
  const head = await realBsc.getBlockNumber().catch((e) => `error ${e.message}`);
  log("real BSC testnet head", String(head));
  const perBnb = await E.strkPerBnb();
  log("STRK per BNB (Pyth/CoinGecko)", (Number(perBnb) / 1e18).toFixed(2));
  check("price", perBnb > 10n ** 18n && perBnb < 100_000n * 10n ** 18n);

  // --- local chain
  const payer = privateKeyToAccount(PAYER_KEY);
  const pub = viem.createPublicClient({ chain: { ...bscTestnet, rpcUrls: { default: { http: [rpc] } } }, transport: viem.http(rpc) });
  const wallet = viem.createWalletClient({ account: payer, chain: { ...bscTestnet, rpcUrls: { default: { http: [rpc] } } }, transport: viem.http(rpc) });
  check("local chain id 97", (await pub.getChainId()) === 97);
  const deposit = E.evmDepositAddress();
  log("launcher BNB deposit", deposit, "launcher STRK", (await balanceOf(STRK, env.LAUNCHER_STARK_ADDRESS!)).toString());

  async function pay(to: string, wei: bigint, data: string) {
    const hash = await wallet.sendTransaction({ to: to as `0x${string}`, value: wei, data: data as `0x${string}` });
    await pub.waitForTransactionReceipt({ hash });
    // BSC keeps making blocks; ganache only mines on transactions
    for (let i = 0; i < 4; i++) await pub.request({ method: "evm_mine" as never, params: [] as never });
    return hash;
  }
  const creatorIs = async (token: string, user: string) => {
    const r = await provider.callContract({ contractAddress: env.NEXT_PUBLIC_LAUNCHPAD_ADDRESS!, entrypoint: "get_curve", calldata: [token] });
    return r.some((x) => BigInt(x) === BigInt(user));
  };

  async function run(label: string, p: { buyWei: bigint; fresh: boolean; expect: "launched" | "refunded" }) {
    let user = S.randomAddress();
    let key = "";
    let newAccountKey: string | undefined;
    if (p.fresh) {
      // a brand-new EVM wallet signs the Solark account message, as MetaMask/Rabby would
      const evmUser = privateKeyToAccount(generatePrivateKey());
      const sig = await evmUser.signMessage({ message: A.accountMessage(evmUser.address) });
      const sig2 = await evmUser.signMessage({ message: A.accountMessage(evmUser.address) });
      key = await A.keyFromSignature(sig);
      check(`${label} signature is deterministic`, sig === sig2);
      newAccountKey = A.publicKeyOf(key);
      user = A.accountAddress(newAccountKey);
    }
    const before = await pub.getBalance({ address: payer.address });
    const t0 = Date.now();
    const o = await L.createOrder({ name: `Bnbtap ${label}`, symbol: `BT${label}`, metadataUri: JSON.stringify({ description: "bnb one-tap e2e" }), quote: STRK, buyLamports: p.buyWei, solana: payer.address, starknet: user, pay: "bnb", newAccountKey });
    log(label, "order", o.order.id, "price", o.order.lamports, "wei, buyStrk", o.order.buyStrk, "deposit", o.depositAddress);
    const hash = await pay(o.depositAddress, BigInt(o.order.lamports), "0x" + o.order.id);
    const t1 = Date.now();
    log(label, "paid", hash, `${t1 - t0} ms`);
    const r = await L.fulfill(o.ticket, hash);
    const t2 = Date.now();
    log(label, "result", JSON.stringify(r), `fulfill ${t2 - t1} ms, total ${t2 - t0} ms`);
    const again = await L.fulfill(o.ticket, hash);
    let ok = r.status === p.expect && again.status === r.status && (r.status !== "launched" || (again.status === "launched" && again.token === r.token));
    if (r.status === "launched") {
      const coins = await balanceOf(r.token, user);
      const left = await balanceOf(r.token, env.LAUNCHER_STARK_ADDRESS!);
      const isCreator = await creatorIs(r.token, user);
      log(label, "user coins", coins.toString(), "launcher coins left", left.toString(), "creator", isCreator, "handover", r.handoverTx);
      ok = ok && isCreator && left === 0n && coins > 0n && !!r.handoverTx;
      if (p.fresh) {
        const cls = await provider.getClassHashAt(user).catch(() => "none");
        const gas = await balanceOf(STRK, user);
        log(label, "new account class", cls, "STRK for gas", gas.toString());
        ok = ok && BigInt(cls === "none" ? 0 : cls) === BigInt(A.EVM_ACCOUNT_CLASS) && gas >= L.NEW_ACCOUNT_GAS;
        // the key from the wallet signature really controls the account: send 0.01 STRK back
        const acct = new Account({ provider, address: user, signer: key });
        const { transaction_hash } = await acct.execute([{ contractAddress: STRK, entrypoint: "transfer", calldata: CallData.compile({ recipient: env.LAUNCHER_STARK_ADDRESS!, amount: cairo.uint256(10n ** 16n) }) }]);
        const rc = (await provider.waitForTransaction(transaction_hash)) as unknown as { execution_status?: string };
        log(label, "user account tx", transaction_hash, rc.execution_status);
        ok = ok && rc.execution_status === "SUCCEEDED";
      }
    }
    if (r.status === "refunded") {
      const after = await pub.getBalance({ address: payer.address });
      log(label, "payer BNB lost", (before - after).toString(), "wei");
      ok = ok && before - after < 10n ** 15n; // gas only
    }
    check(label, ok);
  }

  await run("A", { buyWei: 0n, fresh: true, expect: "launched" }); // new EVM user: account made, min first buy
  // the Sepolia STRK pool is tiny (5% of supply is about 2.6 STRK), so size buys in STRK terms
  const wei = (strk: bigint) => (strk * 10n ** 36n) / perBnb / 10n ** 18n;
  await run("B", { buyWei: wei(15n * 10n ** 17n), fresh: false, expect: "launched" }); // existing Starknet account, about 1.5 STRK of BNB
  await run("C", { buyWei: wei(20n * 10n ** 18n), fresh: false, expect: "refunded" }); // about 20 STRK: over the 5% cap, launch reverts, refund in BNB

  // a transfer without the order id must not count
  const o = await L.createOrder({ name: "Bnbtap D", symbol: "BTD", metadataUri: "", quote: STRK, buyLamports: 0n, solana: payer.address, starknet: S.randomAddress(), pay: "bnb" });
  const wrong = await pay(o.depositAddress, BigInt(o.order.lamports), "0x" + "00".repeat(12));
  const rd = await L.fulfill(o.ticket, wrong);
  log("D result", JSON.stringify(rd));
  check("D wrong memo rejected", rd.status === "failed");

  log("launcher STRK after", (await balanceOf(STRK, env.LAUNCHER_STARK_ADDRESS!)).toString());
  console.log("SUMMARY", JSON.stringify(results));
}

main().catch((e) => {
  console.error("ERROR", e instanceof Error ? e.stack : e);
  process.exit(1);
});
