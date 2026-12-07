// Server only. The one-tap Solark launcher: a Phantom user pays SOL once on Solana, and Solark's
// launcher wallet launches the coin on Starknet, then hands the creator role and the first-buy
// coins to the user's own Solark (Starknet) account.
//
// Money flow: the user's SOL lands in the launcher's Solana wallet; the launcher's Starknet float
// (STRK) pays the launch fee, the first buy and gas. If anything fails before the coin exists,
// the SOL goes straight back to the sender.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Account, CallData, RpcProvider, cairo, type Call } from "starknet";
import { get, put } from "@vercel/blob";
import { balanceOf, getConfig, getQuoteTokens, provider } from "./chain";
import { AVNU_API, LAUNCHPAD_ADDRESS, MIN_FIRST_BUY_LAMPORTS, NETWORK, RPC_URL, TOTAL_SUPPLY, VIRTUAL_TOKEN_RESERVE, normalizeAddress } from "./config";
import { tokensOutForQuoteIn } from "./curve";
import { patientFetch } from "./patientFetch";
import { SOLANA_UPSTREAMS, fallbackFetch } from "./solrpc";
import { createTokenCalls, txError } from "./tx";

export const STRK = "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
/** Hyperlane SOL on Starknet mainnet. Only used to price SOL in STRK through AVNU (mainnet prices, on every network). */
const MAINNET_SOL = "0x1e70aedffd376afe33cebdf51ed5365131dccb2a5b2cb36d02b785442912b9b";
const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const ORDER_TTL_MS = 10 * 60 * 1000;
/** Solark's charge for doing the launch, on top of the launch fee, in lamports. Covers Starknet gas and price risk. */
const SERVICE_LAMPORTS = BigInt(process.env.LAUNCHER_SERVICE_LAMPORTS || 3_000_000);
/** The first buy in SOL is capped so one launch cannot drain the float. */
const MAX_BUY_LAMPORTS = BigInt(process.env.LAUNCHER_MAX_BUY_LAMPORTS || 250_000_000);
/** STRK a newly made Solark account gets from the launcher for its own first transactions. */
export const NEW_ACCOUNT_GAS = 10n ** 18n;
/** STRK the float always keeps back for gas. */
const GAS_RESERVE = 5n * 10n ** 18n;
/** The SOL price is taken 2% under AVNU's quote, so a move while the user approves cannot leave the float short. */
const PRICE_HAIRCUT_PCT = 2n;

export type Order = {
  v: 1;
  /**
   * What the user pays with. "sol" (default, older tickets have none) or "bnb" (BNB on BSC).
   * For "bnb" orders the amount fields hold wei instead of lamports and `solana` holds the
   * payer's EVM address.
   */
  pay?: "sol" | "bnb";
  /** a fresh Solark account (OpenZeppelin, this Stark public key) that the launcher deploys for the user */
  newAccountKey?: string;
  id: string;
  network: string;
  name: string;
  symbol: string;
  metadataUri: string;
  quote: string;
  /** what the user pays for the first buy, lamports */
  buyLamports: string;
  /** STRK the float spends on the first buy (before any swap to the pair token) */
  buyStrk: string;
  /** what the whole order costs the user, lamports */
  lamports: string;
  solana: string;
  starknet: string;
  exp: number;
};

export type Result =
  | { status: "processing"; at: number }
  | { status: "launched"; token: string; launchTx: string; handoverTx?: string; at: number }
  | { status: "refunded"; reason: string; refundSig: string; at: number }
  | { status: "failed"; reason: string; at: number; refundTo?: string; refundLamports?: string; refundSig?: string };

// ---------------------------------------------------------------------------------------------
// keys and settings
// ---------------------------------------------------------------------------------------------

export function launcherEnabled(): boolean {
  return process.env.LAUNCHER_ENABLED === "1" && !!process.env.LAUNCHER_STARK_ADDRESS && !!process.env.LAUNCHER_STARK_KEY && !!process.env.LAUNCHER_SOL_SECRET && (!!process.env.BLOB_READ_WRITE_TOKEN || !!process.env.LAUNCHER_STATE_DIR);
}

function orderSecret(): Buffer {
  const s = process.env.LAUNCHER_ORDER_SECRET || process.env.LAUNCHER_STARK_KEY || "";
  return createHash("sha256").update("solark-launcher-order:" + s).digest();
}

async function solKeypair() {
  const { Keypair } = await import("@solana/web3.js");
  const raw = (process.env.LAUNCHER_SOL_SECRET || "").trim();
  // the solana-keygen file format: a JSON array of 64 numbers
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw) as number[]));
}

export async function depositAddress(): Promise<string> {
  return (await solKeypair()).publicKey.toBase58();
}

const launcherProvider = new RpcProvider({ nodeUrl: process.env.LAUNCHER_STARKNET_RPC || RPC_URL, baseFetch: patientFetch });

function starkAccount() {
  return new Account({ provider: launcherProvider, address: process.env.LAUNCHER_STARK_ADDRESS!, signer: process.env.LAUNCHER_STARK_KEY! });
}

async function solConnection() {
  const { Connection } = await import("@solana/web3.js");
  if (process.env.LAUNCHER_SOLANA_RPC) return new Connection(process.env.LAUNCHER_SOLANA_RPC, "confirmed");
  return new Connection(SOLANA_UPSTREAMS[0], { commitment: "confirmed", fetch: fallbackFetch });
}

// ---------------------------------------------------------------------------------------------
// signed order tickets: the server keeps no order list; the ticket carries the order and an HMAC
// ---------------------------------------------------------------------------------------------

export function signOrder(o: Order): string {
  const body = Buffer.from(JSON.stringify(o)).toString("base64url");
  const mac = createHmac("sha256", orderSecret()).update(body).digest("base64url");
  return `${body}.${mac}`;
}

export function readOrder(ticket: string): Order | null {
  const [body, mac] = (ticket || "").split(".");
  if (!body || !mac) return null;
  const want = createHmac("sha256", orderSecret()).update(body).digest();
  const got = Buffer.from(mac, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString()) as Order;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// prices
// ---------------------------------------------------------------------------------------------

async function avnuQuote(sell: string, buy: string, amount: bigint, taker?: string) {
  const q = new URLSearchParams({ sellTokenAddress: sell, buyTokenAddress: buy, sellAmount: "0x" + amount.toString(16) });
  if (taker) q.set("takerAddress", taker);
  const res = await fetch(`${AVNU_API}/swap/v2/quotes?${q}`, { cache: "no-store" });
  const list = (await res.json().catch(() => null)) as { quoteId: string; buyAmount: string }[] | null;
  if (!res.ok || !Array.isArray(list) || !list.length) throw new Error("No price for SOL right now. Try again in a minute.");
  return { quoteId: list[0].quoteId, buyAmount: BigInt(list[0].buyAmount) };
}

/** STRK per 1 SOL (in wei per lamport terms: STRK wei for 1e9 lamports), with the safety haircut. */
async function strkPerSol(): Promise<bigint> {
  const q = await avnuQuote(MAINNET_SOL, STRK, 1_000_000_000n);
  return (q.buyAmount * (100n - PRICE_HAIRCUT_PCT)) / 100n;
}

/** The launch fee expressed in STRK. On testnets the fee token may not trade on AVNU, so it counts as LAUNCHER_TEST_FEE_STRK. */
async function feeInStrk(feeToken: string, feeAmount: bigint): Promise<bigint> {
  if (feeAmount === 0n) return 0n;
  if (BigInt(feeToken) === BigInt(STRK)) return feeAmount;
  if (NETWORK !== "mainnet") return BigInt(process.env.LAUNCHER_TEST_FEE_STRK || "10") * 10n ** 18n;
  // what it costs in STRK to buy the fee token: price 10 STRK and scale, plus 3%
  const q = await avnuQuote(STRK, feeToken, 10n * 10n ** 18n);
  return (feeAmount * 10n * 10n ** 18n * 103n) / (q.buyAmount * 100n);
}

export type Pricing = { lamports: bigint; buyStrk: bigint; feeStrk: bigint; perSol: bigint; floatStrk: bigint };

export async function price(buyLamports: bigint): Promise<Pricing> {
  // never zero: the first trade is what gets a coin listed on DexScreener and pump.fun
  if (buyLamports < MIN_FIRST_BUY_LAMPORTS) buyLamports = MIN_FIRST_BUY_LAMPORTS;
  const cfg = await getConfig();
  const [perSol, feeStrk, floatStrk] = await Promise.all([strkPerSol(), feeInStrk(cfg.creationFeeToken, cfg.creationFeeAmount), balanceOf(STRK, process.env.LAUNCHER_STARK_ADDRESS!)]);
  const buyStrk = (buyLamports * perSol) / 1_000_000_000n;
  const feeLamports = (feeStrk * 1_000_000_000n + perSol - 1n) / perSol;
  return { lamports: feeLamports + buyLamports + SERVICE_LAMPORTS, buyStrk, feeStrk, perSol, floatStrk };
}

/** Solark's charge for a launch paid in BNB, wei (Starknet gas and price risk). */
const BNB_SERVICE_WEI = BigInt(process.env.LAUNCHER_BNB_SERVICE_WEI || 1_000_000_000_000_000); // 0.001 BNB
/** smallest and largest first buy paid in BNB, wei */
export const MIN_FIRST_BUY_WEI = BigInt(process.env.LAUNCHER_BNB_MIN_BUY_WEI || 200_000_000_000_000); // 0.0002 BNB
const MAX_BUY_WEI = BigInt(process.env.LAUNCHER_BNB_MAX_BUY_WEI || 400_000_000_000_000_000); // 0.4 BNB

/** A launch paid in BNB: `lamports` here is the total in wei, `buyStrk` what the first buy is worth in STRK. */
export async function priceBnb(buyWei: bigint, newAccount: boolean): Promise<Pricing> {
  if (buyWei < MIN_FIRST_BUY_WEI) buyWei = MIN_FIRST_BUY_WEI;
  const { strkPerBnb } = await import("./evmpay");
  const cfg = await getConfig();
  const [raw, feeStrk, floatStrk] = await Promise.all([strkPerBnb(), feeInStrk(cfg.creationFeeToken, cfg.creationFeeAmount), balanceOf(STRK, process.env.LAUNCHER_STARK_ADDRESS!)]);
  const perBnb = (raw * (100n - PRICE_HAIRCUT_PCT)) / 100n;
  const buyStrk = (buyWei * perBnb) / 10n ** 18n;
  const extraStrk = feeStrk + (newAccount ? NEW_ACCOUNT_GAS : 0n);
  const feeWei = (extraStrk * 10n ** 18n + perBnb - 1n) / perBnb;
  return { lamports: feeWei + buyWei + BNB_SERVICE_WEI, buyStrk, feeStrk, perSol: perBnb, floatStrk };
}

// ---------------------------------------------------------------------------------------------
// creating an order
// ---------------------------------------------------------------------------------------------

export async function createOrder(p: { name: string; symbol: string; metadataUri: string; quote: string; buyLamports: bigint; solana: string; starknet: string; pay?: "sol" | "bnb"; newAccountKey?: string }) {
  const cfg = await getConfig();
  if (cfg.launchesPaused) throw new Error("Launches are paused right now.");
  const bnb = p.pay === "bnb";
  if (bnb) {
    if (p.buyLamports < 0n || p.buyLamports > MAX_BUY_WEI) throw new Error(`The first buy can be at most ${Number(MAX_BUY_WEI) / 1e18} BNB with one-tap launch.`);
    if (p.newAccountKey) {
      const { accountAddress } = await import("./evmaccount");
      if (BigInt(accountAddress(p.newAccountKey)) !== BigInt(p.starknet)) throw new Error("That Solark account does not match its key");
    }
  } else if (p.buyLamports < 0n || p.buyLamports > MAX_BUY_LAMPORTS) throw new Error(`The first buy can be at most ${Number(MAX_BUY_LAMPORTS) / 1e9} SOL with one-tap launch.`);
  const quotes = await getQuoteTokens();
  const q = quotes.find((x) => BigInt(x.address) === BigInt(p.quote));
  if (!q) throw new Error("That pair token is not on the launchpad.");
  if (p.buyLamports > 0n && NETWORK !== "mainnet" && BigInt(q.address) !== BigInt(STRK)) throw new Error("On the testnet, a first buy needs the STRK pair.");
  const pr = bnb ? await priceBnb(p.buyLamports, !!p.newAccountKey) : await price(p.buyLamports);
  // the float pays the fee, the first buy and gas; refuse orders it cannot cover before the user pays
  const feeFromFloat = BigInt(cfg.creationFeeToken) === BigInt(STRK) ? pr.feeStrk : 0n;
  if (pr.floatStrk < feeFromFloat + pr.buyStrk + (p.newAccountKey ? NEW_ACCOUNT_GAS : 0n) + GAS_RESERVE) throw new Error("One-tap launch is busy right now. Use the two-step launch, or try a smaller first buy.");
  const order: Order = {
    v: 1,
    ...(bnb ? { pay: "bnb" as const, newAccountKey: p.newAccountKey } : {}),
    id: randomBytes(12).toString("hex"),
    network: NETWORK,
    name: p.name,
    symbol: p.symbol,
    metadataUri: p.metadataUri,
    quote: normalizeAddress(q.address),
    buyLamports: p.buyLamports.toString(),
    buyStrk: pr.buyStrk.toString(),
    lamports: pr.lamports.toString(),
    solana: p.solana,
    starknet: normalizeAddress(p.starknet),
    exp: Date.now() + ORDER_TTL_MS,
  };
  const deposit = bnb ? (await import("./evmpay")).evmDepositAddress() : await depositAddress();
  return { order, ticket: signOrder(order), depositAddress: deposit };
}

// ---------------------------------------------------------------------------------------------
// state kept per payment (Solana signature), so a payment is used once
// ---------------------------------------------------------------------------------------------

const lockPath = (sig: string) => `launcher/${NETWORK}/sigs/${sig}.lock`;
const resultPath = (sig: string) => `launcher/${NETWORK}/sigs/${sig}.json`;

// for running the launcher outside Vercel (tests on a PC): plain files instead of Blob
async function localStore() {
  const dir = process.env.LAUNCHER_STATE_DIR;
  if (!dir) return null;
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const file = (p: string) => path.join(dir, p.replace(/\//g, "_"));
  await fs.mkdir(dir, { recursive: true });
  return {
    create: async (p: string, body: string) => fs.writeFile(file(p), body, { flag: "wx" }).then(() => true, () => false),
    write: async (p: string, body: string) => fs.writeFile(file(p), body),
    read: async (p: string) => fs.readFile(file(p), "utf8").then((x) => x, () => null),
  };
}

async function claimPayment(sig: string, orderId: string): Promise<boolean> {
  const local = await localStore();
  if (local) return local.create(lockPath(sig), JSON.stringify({ orderId, at: Date.now() }));
  try {
    await put(lockPath(sig), JSON.stringify({ orderId, at: Date.now() }), { access: "public", addRandomSuffix: false, allowOverwrite: false, contentType: "application/json" });
    return true;
  } catch {
    return false;
  }
}

export async function readResult(sig: string): Promise<Result | null> {
  const local = await localStore();
  if (local) {
    const t = await local.read(resultPath(sig));
    return t ? (JSON.parse(t) as Result) : null;
  }
  try {
    const r = await get(resultPath(sig), { access: "public", useCache: false });
    if (!r) return null;
    return (await new Response(r.stream).json()) as Result;
  } catch {
    return null;
  }
}

async function writeResult(sig: string, r: Result) {
  const local = await localStore();
  if (local) return void (await local.write(resultPath(sig), JSON.stringify(r)));
  await put(resultPath(sig), JSON.stringify(r), { access: "public", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" });
}

// ---------------------------------------------------------------------------------------------
// checking the payment on Solana
// ---------------------------------------------------------------------------------------------

type Paid = { ok: true; lamports: bigint } | { ok: false; reason: string; retry?: boolean };

async function checkPayment(sig: string, order: Order, deposit: string): Promise<Paid> {
  if (order.pay === "bnb") {
    const { checkBnbPayment } = await import("./evmpay");
    const r = await checkBnbPayment(sig, { payer: order.solana, orderId: order.id, wei: BigInt(order.lamports) });
    if (!r.ok) return r;
    if (r.at > order.exp + 60_000) return { ok: false, reason: "The payment came after the price expired" };
    return { ok: true, lamports: r.wei };
  }
  const conn = await solConnection();
  const tx = await conn.getParsedTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
  if (!tx) return { ok: false, reason: "Payment not seen on Solana yet", retry: true };
  if (tx.meta?.err) return { ok: false, reason: "The Solana payment failed, so nothing was charged" };
  let paid = 0n;
  let memo = false;
  for (const ix of tx.transaction.message.instructions) {
    if (!("parsed" in ix)) continue;
    if (ix.program === "system" && ix.parsed?.type === "transfer" && ix.parsed.info?.destination === deposit && ix.parsed.info?.source === order.solana) paid += BigInt(ix.parsed.info.lamports);
    if ((ix.program === "spl-memo" || ix.programId.toBase58() === MEMO_PROGRAM) && String(ix.parsed) === order.id) memo = true;
  }
  if (!memo || paid === 0n) return { ok: false, reason: "This Solana transaction is not a payment for this launch" };
  if (paid < BigInt(order.lamports)) return { ok: false, reason: "The payment was smaller than the launch price" };
  const when = (tx.blockTime ?? 0) * 1000;
  if (when > order.exp + 60_000) return { ok: false, reason: "The payment came after the price expired" };
  return { ok: true, lamports: paid };
}

/**
 * Sends SOL back. Submits once, records the signature through onSent before waiting, and confirms
 * by polling (no websocket, which serverless functions often cannot hold open).
 */
async function refund(to: string, lamports: bigint, onSent?: (sig: string) => Promise<void>): Promise<string> {
  // an EVM address: the payment was BNB
  if (/^0x[0-9a-fA-F]{40}$/.test(to)) return (await import("./evmpay")).refundBnb(to, lamports, onSent);
  const { PublicKey, SystemProgram, Transaction } = await import("@solana/web3.js");
  const kp = await solKeypair();
  const conn = await solConnection();
  // never more than the wallet can send after its own 5000-lamport network fee
  const balance = BigInt(await conn.getBalance(kp.publicKey, "confirmed"));
  const send = lamports < balance - 5000n ? lamports : balance - 5000n;
  if (send <= 0n) throw new Error("refund wallet empty");
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: new PublicKey(to), lamports: send }));
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = kp.publicKey;
  tx.sign(kp);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed" });
  await onSent?.(sig);
  for (let i = 0; i < 30; i++) {
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    if (st?.err) throw new Error("refund transaction failed");
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return sig;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return sig;
}

async function refundStatus(sig: string): Promise<"ok" | "failed" | "unknown"> {
  if (/^0x[0-9a-fA-F]{64}$/.test(sig)) return (await import("./evmpay")).bnbRefundStatus(sig);
  const conn = await solConnection();
  const st = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0];
  if (!st) return "unknown";
  return st.err ? "failed" : "ok";
}

// ---------------------------------------------------------------------------------------------
// the launch itself
// ---------------------------------------------------------------------------------------------

async function swapStrkCalls(buyToken: string, strk: bigint, taker: string): Promise<{ calls: Call[]; min: bigint }> {
  const q = await avnuQuote(STRK, buyToken, strk, taker);
  const res = await fetch(`${AVNU_API}/swap/v2/build`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ quoteId: q.quoteId, takerAddress: taker, slippage: 0.01, includeApprove: true }),
  });
  const json = (await res.json().catch(() => null)) as { calls?: { contractAddress: string; entrypoint: string; calldata: string[] }[] } | null;
  const calls = json?.calls ?? [];
  const [approve, swap, ...rest] = calls;
  if (!res.ok || rest.length || !swap || approve.entrypoint !== "approve" || BigInt(approve.contractAddress) !== BigInt(STRK) || BigInt(approve.calldata[0]) !== BigInt(swap.contractAddress) || BigInt(approve.calldata[1]) > strk)
    throw new Error("The swap for the first buy could not be prepared");
  return { calls: calls.map((c) => ({ contractAddress: c.contractAddress, entrypoint: c.entrypoint, calldata: c.calldata })), min: (q.buyAmount * 99n) / 100n };
}

function coinsFor(virtualQuote: bigint, gross: bigint) {
  const net = gross - gross / 100n;
  return gross > 0n ? tokensOutForQuoteIn((virtualQuote * TOTAL_SUPPLY) / VIRTUAL_TOKEN_RESERVE, TOTAL_SUPPLY, net) : 0n;
}

type Receipt = { execution_status?: string; revert_reason?: string; events?: { from_address: string; keys: string[]; data: string[] }[] };

async function launch(order: Order): Promise<{ token: string; launchTx: string }> {
  const acct = starkAccount();
  const me = acct.address;
  const cfg = await getConfig();
  const quotes = await getQuoteTokens();
  const q = quotes.find((x) => BigInt(x.address) === BigInt(order.quote));
  if (!q) throw new Error("pair token no longer listed");
  const calls: Call[] = [];
  let initialBuy = 0n;
  const buyStrk = BigInt(order.buyStrk);
  if (buyStrk > 0n) {
    if (BigInt(q.address) === BigInt(STRK)) initialBuy = buyStrk;
    else {
      const s = await swapStrkCalls(q.address, buyStrk, me);
      calls.push(...s.calls);
      initialBuy = s.min;
    }
  }
  // fee token other than STRK on mainnet: buy exactly enough of it first
  if (cfg.creationFeeAmount > 0n && BigInt(cfg.creationFeeToken) !== BigInt(STRK) && NETWORK === "mainnet") {
    const have = await balanceOf(cfg.creationFeeToken, me);
    if (have < cfg.creationFeeAmount) {
      const s = await swapStrkCalls(cfg.creationFeeToken, await feeInStrk(cfg.creationFeeToken, cfg.creationFeeAmount), me);
      calls.push(...s.calls);
    }
  }
  const out = coinsFor(q.virtualQuote, initialBuy);
  calls.push(
    ...createTokenCalls({
      name: order.name,
      symbol: order.symbol,
      metadataUri: order.metadataUri,
      quote: q.address,
      initialBuy,
      minTokensOut: (out * 94n) / 100n,
      creationFeeToken: cfg.creationFeeToken,
      creationFeeAmount: cfg.creationFeeAmount,
    }),
  );
  const { transaction_hash } = await acct.execute(calls, { tip: 0n });
  const receipt = (await launcherProvider.waitForTransaction(transaction_hash, { retryInterval: 1500 })) as unknown as Receipt;
  if (receipt.execution_status === "REVERTED") throw new Error("launch reverted: " + (receipt.revert_reason ?? "").slice(0, 200));
  const ev = receipt.events?.find((e) => BigInt(e.from_address) === BigInt(LAUNCHPAD_ADDRESS) && e.keys.length === 4);
  if (!ev) throw new Error("launch event not found");
  return { token: normalizeAddress(ev.keys[1]), launchTx: transaction_hash };
}

/** Gives the user the creator role and every coin the launcher holds of the new token. */
async function handover(token: string, user: string, newAccountKey?: string): Promise<string> {
  const acct = starkAccount();
  const coins = await balanceOf(token, acct.address);
  const calls: Call[] = [];
  // a BNB-wallet user without a Starknet account: deploy the Solark account their wallet signature
  // controls (same address as a self-deploy), and give it a little STRK for its own gas
  if (newAccountKey) {
    const { deployCalls } = await import("./evmaccount");
    const deployed = await launcherProvider.getClassHashAt(user).then(() => true, () => false);
    if (!deployed) calls.push(...deployCalls(newAccountKey, user));
    if ((await balanceOf(STRK, user)) < NEW_ACCOUNT_GAS) calls.push({ contractAddress: STRK, entrypoint: "transfer", calldata: CallData.compile({ recipient: user, amount: cairo.uint256(NEW_ACCOUNT_GAS) }) });
  }
  calls.push({ contractAddress: LAUNCHPAD_ADDRESS, entrypoint: "transfer_creator", calldata: CallData.compile({ token, new_creator: user }) });
  if (coins > 0n) calls.push({ contractAddress: token, entrypoint: "transfer", calldata: CallData.compile({ recipient: user, amount: cairo.uint256(coins) }) });
  const { transaction_hash } = await acct.execute(calls, { tip: 0n });
  const receipt = (await launcherProvider.waitForTransaction(transaction_hash, { retryInterval: 1500 })) as unknown as Receipt;
  if (receipt.execution_status === "REVERTED") throw new Error("handover reverted");
  return transaction_hash;
}

/**
 * Carries out a paid order. Safe to call again with the same payment: it picks up where it stopped
 * (a launched coin whose handover failed gets the handover retried) and never launches twice.
 */
export async function fulfill(ticket: string, sig: string): Promise<Result & { retry?: boolean }> {
  const order = readOrder(ticket);
  if (!order || order.network !== NETWORK) return { status: "failed", reason: "This launch ticket is not valid", at: Date.now() };
  if (!(order.pay === "bnb" ? /^0x[0-9a-fA-F]{64}$/ : /^[1-9A-HJ-NP-Za-km-z]{64,90}$/).test(sig)) return { status: "failed", reason: "Bad payment id", at: Date.now() };

  const prev = await readResult(sig);
  if (prev?.status === "launched" && !prev.handoverTx) {
    try {
      const handoverTx = await handover(prev.token, order.starknet, order.newAccountKey);
      const r: Result = { ...prev, handoverTx, at: Date.now() };
      await writeResult(sig, r);
      return r;
    } catch {
      return prev;
    }
  }
  // a refund that did not go through earlier: try again, never twice for the same payment
  if (prev?.status === "failed" && prev.refundTo && prev.refundLamports) {
    const st = prev.refundSig ? await refundStatus(prev.refundSig).catch(() => "unknown" as const) : "unknown";
    if (st === "unknown" && prev.refundSig && Date.now() - prev.at < 120_000) return { ...prev, retry: true };
    if (st === "ok" && prev.refundSig) {
      const r: Result = { status: "refunded", reason: prev.reason, refundSig: prev.refundSig, at: Date.now() };
      await writeResult(sig, r);
      return r;
    }
    try {
      const refundSig = await refund(prev.refundTo, BigInt(prev.refundLamports), (s2) => writeResult(sig, { ...prev, refundSig: s2 }));
      const r: Result = { status: "refunded", reason: prev.reason, refundSig, at: Date.now() };
      await writeResult(sig, r);
      return r;
    } catch (e) {
      console.error("launcher refund retry failed", sig, e);
      return { ...prev, retry: true };
    }
  }
  if (prev) return prev;

  const deposit = order.pay === "bnb" ? "" : await depositAddress();
  // the payment may still be landing: wait up to ~25 s for the chain to confirm it
  let paid: Paid = { ok: false, reason: "", retry: true };
  for (let i = 0; i < 12 && !paid.ok && paid.retry; i++) {
    paid = await checkPayment(sig, order, deposit).catch(() => ({ ok: false as const, reason: "Solana did not answer", retry: true }));
    if (!paid.ok && paid.retry) await new Promise((r) => setTimeout(r, 2000));
  }
  if (!paid.ok) return { status: "failed", reason: paid.reason, at: Date.now(), retry: paid.retry };

  if (!(await claimPayment(sig, order.id))) return (await readResult(sig)) ?? { status: "processing", at: Date.now() };
  await writeResult(sig, { status: "processing", at: Date.now() });

  let launched: { token: string; launchTx: string };
  try {
    if (Date.now() > order.exp + 60_000) throw new Error("price expired");
    launched = await launch(order);
  } catch (e) {
    console.error("launcher launch failed", sig, e);
    const reason = txError(e).slice(0, 160);
    const pending: Result = { status: "failed", reason: `${reason}. Refund in progress.`, at: Date.now(), refundTo: order.solana, refundLamports: paid.lamports.toString() };
    await writeResult(sig, pending);
    try {
      const refundSig = await refund(order.solana, paid.lamports, (s2) => writeResult(sig, { ...pending, refundSig: s2 }));
      const r: Result = { status: "refunded", reason, refundSig, at: Date.now() };
      await writeResult(sig, r);
      return r;
    } catch (e2) {
      console.error("launcher refund failed", sig, e2);
      const r: Result = { ...pending, reason: `${reason}. The refund did not go through yet; it is retried automatically.` };
      await writeResult(sig, r);
      return { ...r, retry: true };
    }
  }
  let r: Result = { status: "launched", ...launched, at: Date.now() };
  await writeResult(sig, r);
  try {
    r = { ...r, handoverTx: await handover(launched.token, order.starknet, order.newAccountKey) };
    await writeResult(sig, r);
  } catch {
    // retried on the next call with this payment
  }
  return r;
}
