// Solark fee flywheel: platform fees on Starknet -> SOL -> buy $SOLARK on Solana -> burn.
// Runs on Baz's PC. Keys are read from files next to the config and never printed.
//
//   node buyback.mjs setup    create the bot's Starknet + Solana keys (once), print the addresses
//   node buyback.mjs status   balances and pending fees, changes nothing
//   node buyback.mjs run      one round; with "live": false it only prints what it would do
//
// One round:
//   1. collect_pool_fees for every Solark coin, then withdraw_treasury_fees for every pair token
//      (both are open to anyone; the money goes to the treasury, which is this bot's Starknet account)
//   2. burn the coin-side fees (Solark coins the treasury received)
//   3. swap pair tokens (keeping STRK for gas) to bridged SOL on AVNU
//   4. once enough SOL has built up, bridge it to the bot's Solana wallet over Hyperlane
//   5. on Solana: buy $SOLARK with Jupiter, then burn every $SOLARK the wallet holds
import { existsSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";

const DIR = process.argv[3] || process.cwd();
const CONFIG = join(DIR, "buyback-config.json");
const LOG = join(DIR, "buyback.log");

const LAUNCHPAD = "0x028724aea7daca29b83f94206f712ca8e4deec2a56aea88cbc11e303cdab3e40";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const SOL_TOKEN = "0x01e70aedffd376afe33cebdf51ed5365131dccb2a5b2cb36d02b785442912b9b";
const SOLANA_DOMAIN = 1399811149;
const AVNU = "https://starknet.api.avnu.fi";
const WSOL = "So11111111111111111111111111111111111111112";

type Config = {
  live: boolean;
  mint: string;
  starknetRpc: string;
  solanaRpc: string;
  jupiterApi: string;
  jupiterKey?: string;
  /** STRK always kept on Starknet for gas and the bridge fee */
  keepStrk: number;
  /** bridge only when at least this much SOL has built up (the bridge costs ~10 STRK per trip) */
  minBridgeSol: number;
  /** SOL kept on Solana for fees */
  keepSol: number;
  slippageBps: number;
};

const DEFAULTS: Config = {
  live: false,
  mint: "AvBWpzKwfxkEuz8BZa8eGkE9EEZYGCEWfiKn4aoGpump",
  starknetRpc: "https://api.zan.top/public/starknet-mainnet/rpc/v0_10",
  solanaRpc: "https://solana-rpc.publicnode.com",
  jupiterApi: "https://lite-api.jup.ag/swap/v1",
  keepStrk: 15,
  minBridgeSol: 0.3,
  keepSol: 0.02,
  slippageBps: 300,
};

const log = (...a: unknown[]) => {
  const line = `${new Date().toISOString()} ${a.map((x) => (typeof x === "string" ? x : JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v)))).join(" ")}`;
  console.log(line);
  appendFileSync(LOG, line + "\n");
};

const readJson = (f: string) => JSON.parse(readFileSync(join(DIR, f), "utf8").replace(/^﻿/, ""));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function patientFetch(input: RequestInfo | URL, init?: RequestInit) {
  let res: Response | null = null;
  for (let i = 0; i < 6; i++) {
    res = await fetch(input, init);
    const text = await res.clone().text().catch(() => "");
    if (res.status !== 429 && !/-32011|-32007|cu limit|too many requests|rate limit/i.test(text)) return res;
    await sleep(500 * (i + 1));
  }
  return res!;
}

function config(): Config {
  if (!existsSync(CONFIG)) writeFileSync(CONFIG, JSON.stringify(DEFAULTS, null, 2));
  return { ...DEFAULTS, ...readJson("buyback-config.json") };
}

async function setup() {
  const { ec, stark, hash, CallData } = await import("starknet");
  const { Keypair } = await import("@solana/web3.js");
  if (!existsSync(join(DIR, "bot-starknet.json"))) {
    const key = stark.randomAddress();
    const pub = ec.starkCurve.getStarkKey(key);
    writeFileSync(join(DIR, "bot-starknet.json"), JSON.stringify({ starkKey: key, starkPub: pub }));
    log("created Starknet key (saved, not printed)");
  }
  if (!existsSync(join(DIR, "bot-solana.json"))) {
    writeFileSync(join(DIR, "bot-solana.json"), JSON.stringify(Array.from(Keypair.generate().secretKey)));
    log("created Solana key (saved, not printed)");
  }
  const s = readJson("bot-starknet.json");
  const sol = Keypair.fromSecretKey(Uint8Array.from(readJson("bot-solana.json")));
  // OpenZeppelin-style account of the same class as the mainnet deployer; the address is fixed by the key
  const classHash = process.argv[4] || s.classHash;
  if (classHash && !s.address) {
    s.classHash = classHash;
    s.address = hash.calculateContractAddressFromHash(s.starkPub, classHash, CallData.compile([s.starkPub]), 0);
    writeFileSync(join(DIR, "bot-starknet.json"), JSON.stringify(s));
  }
  config();
  console.log(JSON.stringify({ starknetPublicKey: s.starkPub, starknetAddress: s.address ?? "(run setup <folder> <accountClassHash>)", solanaAddress: sol.publicKey.toBase58() }, null, 2));
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === "setup") return setup();
  const cfg = config();
  const { Account, CallData, Contract, RpcProvider, cairo, num } = await import("starknet");
  const web3 = await import("@solana/web3.js");
  const provider = new RpcProvider({ nodeUrl: cfg.starknetRpc, baseFetch: patientFetch as typeof fetch });
  const s = readJson("bot-starknet.json");
  if (!s.address) throw new Error("run setup with the account class hash first");
  const acct = new Account({ provider, address: s.address, signer: s.starkKey });
  const kp = web3.Keypair.fromSecretKey(Uint8Array.from(readJson("bot-solana.json")));
  const conn = new web3.Connection(cfg.solanaRpc, "confirmed");
  const u256 = (r: string[]) => BigInt(r[0]) + (BigInt(r[1] ?? 0) << 128n);
  const call = (contractAddress: string, entrypoint: string, calldata: string[] = []) => provider.callContract({ contractAddress, entrypoint, calldata });
  const bal = async (token: string, who: string = s.address) => u256(await call(token, "balance_of", [who]));
  const fmt = (v: bigint, d = 18) => (Number(v) / 10 ** d).toFixed(6);
  const exec = async (label: string, calls: { contractAddress: string; entrypoint: string; calldata: string[] }[]) => {
    if (!calls.length) return;
    if (!cfg.live) return log("[dry run] would send", label, calls.map((c) => `${c.contractAddress.slice(0, 10)}.${c.entrypoint}`));
    const est = await acct.estimateInvokeFee(calls, { tip: 0n });
    log("sending", label, "fee estimate", est.overall_fee);
    const { transaction_hash } = await acct.execute(calls, { tip: 0n });
    const r = (await provider.waitForTransaction(transaction_hash, { retryInterval: 2000 })) as unknown as { execution_status?: string; revert_reason?: string };
    log(label, transaction_hash, r.execution_status ?? "", r.revert_reason ?? "");
    if (r.execution_status === "REVERTED") throw new Error(label + " reverted");
  };

  // ---- what exists ----
  const count = Number(BigInt((await call(LAUNCHPAD, "get_launch_count"))[0]));
  const coins: string[] = [];
  for (let i = 0; i < count; i++) coins.push(num.toHex((await call(LAUNCHPAD, "get_launch", [String(i)]))[0]));
  const quotesRaw = await call(LAUNCHPAD, "get_quote_tokens");
  const quotes = quotesRaw.slice(1).map((x) => num.toHex(x));
  const cfgRaw = await call(LAUNCHPAD, "get_config");
  log("coins", coins.length, "pair tokens", quotes.length, "treasury (from config)", cfgRaw.length ? "ok" : "?");
  const treasury = await readTreasury();
  async function readTreasury() {
    // treasury is not in get_config; read the storage var by name
    const { hash: h } = await import("starknet");
    const v = await provider.getStorageAt(LAUNCHPAD, h.starknetKeccak("treasury"));
    const raw = (v as unknown as { value?: string })?.value ?? v;
    return num.toHex(String(raw));
  }
  const isTreasury = BigInt(treasury) === BigInt(s.address);
  log("launchpad treasury", treasury, isTreasury ? "(this bot)" : "(NOT this bot: fees go elsewhere until set_treasury)");

  const pending: Record<string, bigint> = {};
  for (const q of quotes) pending[q] = u256(await call(LAUNCHPAD, "get_treasury_fees", [q]));
  const strkBal = await bal(STRK);
  const solBal = await bal(SOL_TOKEN);
  const solOnSolana = BigInt(await conn.getBalance(kp.publicKey));
  log("bot starknet", s.address, "STRK", fmt(strkBal), "bridged SOL", fmt(solBal, 9), "| bot solana", kp.publicKey.toBase58(), "SOL", fmt(solOnSolana, 9));
  log("treasury fees waiting", Object.fromEntries(Object.entries(pending).map(([k, v]) => [k.slice(0, 10), v.toString()])));
  if (cmd === "status") return;
  if (cmd !== "run") throw new Error("usage: setup | status | run");
  const deployed = await provider.getClassHashAt(s.address).then(() => true, () => false);
  if (!deployed) return log("the bot's Starknet account is not deployed yet: nothing to do until it is");
  if (!isTreasury) log("treasury is not this bot: collecting still helps creators, but withdrawn fees go to", treasury);

  // ---- 1. collect pool fees and withdraw the treasury share ----
  for (let i = 0; i < coins.length; i += 20) await exec("collect_pool_fees", coins.slice(i, i + 20).map((token) => ({ contractAddress: LAUNCHPAD, entrypoint: "collect_pool_fees", calldata: [token] })));
  const after: string[] = [];
  for (const q of quotes) if (u256(await call(LAUNCHPAD, "get_treasury_fees", [q])) > 0n) after.push(q);
  for (const c of coins) if (u256(await call(LAUNCHPAD, "get_treasury_fees", [c])) > 0n) after.push(c);
  if (isTreasury) await exec("withdraw_treasury_fees", after.map((t) => ({ contractAddress: LAUNCHPAD, entrypoint: "withdraw_treasury_fees", calldata: [t] })));
  if (!isTreasury) return log("stopping here: the treasury is not this bot");

  // ---- 2. burn coin-side fees ----
  const burns = [];
  for (const c of coins) {
    const b = await bal(c);
    if (b > 0n) burns.push({ contractAddress: c, entrypoint: "burn", calldata: CallData.compile({ amount: cairo.uint256(b) }) });
  }
  await exec("burn Solark coins from fees", burns);

  // ---- 3. pair tokens -> bridged SOL ----
  for (const q of quotes) {
    if (BigInt(q) === BigInt(SOL_TOKEN)) continue;
    let amount = await bal(q);
    if (BigInt(q) === BigInt(STRK)) amount -= BigInt(cfg.keepStrk) * 10n ** 18n;
    if (amount <= 0n) continue;
    const qs = new URLSearchParams({ sellTokenAddress: q, buyTokenAddress: SOL_TOKEN, sellAmount: "0x" + amount.toString(16), takerAddress: s.address });
    const list = (await (await fetch(`${AVNU}/swap/v2/quotes?${qs}`)).json().catch(() => [])) as { quoteId: string; buyAmount: string }[];
    if (!Array.isArray(list) || !list.length) {
      log("no AVNU route", q);
      continue;
    }
    if (BigInt(list[0].buyAmount) < 1_000_000n) {
      log("skip dust", q, amount.toString());
      continue;
    }
    const built = (await (await fetch(`${AVNU}/swap/v2/build`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quoteId: list[0].quoteId, takerAddress: s.address, slippage: cfg.slippageBps / 10_000, includeApprove: true }) })).json()) as { calls?: { contractAddress: string; entrypoint: string; calldata: string[] }[] };
    if (!built.calls?.length) {
      log("AVNU build failed", q);
      continue;
    }
    await exec(`swap ${q.slice(0, 10)} -> SOL (~${fmt(BigInt(list[0].buyAmount), 9)} SOL)`, built.calls);
  }

  // ---- 4. bridge SOL to Solana in batches ----
  const sol = await bal(SOL_TOKEN);
  const minBridge = BigInt(Math.round(cfg.minBridgeSol * 1e9));
  if (sol >= minBridge) {
    const fee = u256(await call(SOL_TOKEN, "quote_gas_payment", [String(SOLANA_DOMAIN)]));
    const key = BigInt("0x" + Buffer.from(kp.publicKey.toBytes()).toString("hex"));
    const lo = (v: bigint) => "0x" + (v & ((1n << 128n) - 1n)).toString(16);
    const hi = (v: bigint) => "0x" + (v >> 128n).toString(16);
    log("bridging", fmt(sol, 9), "SOL, bridge fee", fmt(fee), "STRK");
    await exec("bridge SOL to Solana", [
      { contractAddress: STRK, entrypoint: "approve", calldata: [SOL_TOKEN, lo(fee), hi(fee)] },
      { contractAddress: SOL_TOKEN, entrypoint: "transfer_remote", calldata: [String(SOLANA_DOMAIN), lo(key), hi(key), lo(sol), hi(sol), lo(fee), hi(fee), "0x1", "0x1"] },
    ]);
    if (cfg.live) {
      for (let i = 0; i < 40 && BigInt(await conn.getBalance(kp.publicKey)) < solOnSolana + sol / 2n; i++) await sleep(3000);
    }
  } else log("bridged SOL below batch size", fmt(sol, 9), "<", cfg.minBridgeSol);

  // ---- 5. buy $SOLARK with Jupiter, then burn it ----
  const lamports = BigInt(await conn.getBalance(kp.publicKey));
  const spend = lamports - BigInt(Math.round(cfg.keepSol * 1e9));
  if (spend > 5_000_000n) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (cfg.jupiterKey) headers["x-api-key"] = cfg.jupiterKey;
    const quote = await (await fetch(`${cfg.jupiterApi}/quote?inputMint=${WSOL}&outputMint=${cfg.mint}&amount=${spend}&slippageBps=${cfg.slippageBps}`, { headers })).json();
    if (!quote?.outAmount) throw new Error("Jupiter has no route: " + JSON.stringify(quote).slice(0, 200));
    log("Jupiter quote", fmt(spend, 9), "SOL ->", quote.outAmount, "raw $SOLARK");
    if (!cfg.live) log("[dry run] would buy and burn");
    else {
      const swap = await (await fetch(`${cfg.jupiterApi}/swap`, { method: "POST", headers, body: JSON.stringify({ quoteResponse: quote, userPublicKey: kp.publicKey.toBase58(), wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: 100_000 }) })).json();
      const tx = web3.VersionedTransaction.deserialize(Buffer.from(swap.swapTransaction, "base64"));
      tx.sign([kp]);
      const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
      await conn.confirmTransaction({ signature: sig, blockhash: tx.message.recentBlockhash, lastValidBlockHeight: swap.lastValidBlockHeight }, "confirmed");
      log("bought $SOLARK", sig);
    }
  } else log("not enough SOL on Solana to buy yet", fmt(lamports, 9));

  // burn everything the wallet holds of the mint (works for SPL Token and Token-2022)
  const mint = new web3.PublicKey(cfg.mint);
  const mintInfo = await conn.getAccountInfo(mint);
  if (!mintInfo) throw new Error("mint not found");
  const accounts = await conn.getParsedTokenAccountsByOwner(kp.publicKey, { mint });
  for (const a of accounts.value) {
    const amount = BigInt(a.account.data.parsed.info.tokenAmount.amount);
    if (amount === 0n) continue;
    const data = Buffer.alloc(9);
    data.writeUInt8(8, 0); // Burn
    data.writeBigUInt64LE(amount, 1);
    const ix = new web3.TransactionInstruction({ programId: mintInfo.owner, keys: [{ pubkey: a.pubkey, isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: true }, { pubkey: kp.publicKey, isSigner: true, isWritable: false }], data });
    if (!cfg.live) {
      log("[dry run] would burn", amount.toString(), "raw $SOLARK");
      continue;
    }
    const sig = await web3.sendAndConfirmTransaction(conn, new web3.Transaction().add(ix), [kp], { commitment: "confirmed" });
    log("burned", amount.toString(), "raw $SOLARK", sig);
    appendFileSync(join(DIR, "burns.jsonl"), JSON.stringify({ at: new Date().toISOString(), amount: amount.toString(), sig }) + "\n");
  }
  void Contract;
}

main().catch((e) => {
  log("ERROR", e instanceof Error ? e.message : String(e));
  process.exit(1);
});
