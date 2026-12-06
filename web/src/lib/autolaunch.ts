// Server only. The auto-launch job: a deployer wallet that lives only on the server launches the
// coins in autolaunch-coins.ts one at a time, each a random 1 to 8 minutes after the last, then stops.
//
// The wallet key is never stored or shown anywhere: it is derived on the server from the launcher
// secret already in Vercel env (LAUNCHER_STARK_KEY) with its own label, so it exists only inside
// server functions. Keep LAUNCHER_STARK_KEY unchanged while this wallet holds funds.
//
// Timing: Vercel Hobby has no per-minute cron, so the job keeps itself alive as a chain of calls.
// Each call does any launch that is due, waits (at most ~4 min, under the function time limit),
// then calls the next link and ends. A chain id in the state stops duplicate chains, and a
// create-only lock per coin makes a double launch impossible.
import { createHmac, randomBytes, randomInt } from "node:crypto";
import { Account, RpcProvider, ec, hash, type Call } from "starknet";
import { get, put } from "@vercel/blob";
import { balanceOf, getConfig } from "./chain";
import { LAUNCHPAD_ADDRESS, NETWORK, RPC_URL, normalizeAddress } from "./config";
import { patientFetch } from "./patientFetch";
import { createTokenCalls } from "./tx";
import { AUTO_COINS, AUTO_SET, SOLARK_X } from "./autolaunch-coins";

export const STRK = "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
/** OpenZeppelin account class already used by the Solark launcher wallet (constructor: public key). */
const ACCOUNT_CLASS = "0x5b4b537eaa2399e3aa99c4e2e0208ebd6c71bc1467938cd52c798c601e43564";
const CURVE_N = 0x0800000000000010ffffffffffffffffb781126dcae7b2321e66a241adc64d2fn;
const MIN_GAP_MS = 60_000;
const MAX_GAP_MS = 8 * 60_000;
/** STRK kept for gas on top of the launch fee before each launch. */
const GAS_STRK = 2n * 10n ** 18n;
const AUTO_FIRST_BUY = 10n ** 18n; // 1 STRK
/** A chain link waits at most this long before handing over (Hobby functions stop at 300 s). */
const LINK_BUDGET_MS = 240_000;

export type Launched = { i: number; symbol: string; token: string; tx: string; at: number };
export type State = {
  set: string;
  chain?: string;
  beat?: number;
  /** the running link promises to write again before this time; after it, the job counts as stopped */
  lease?: number;
  nextAt?: number;
  launched: Launched[];
  pending?: { i: number; tx: string; at: number };
  lastError?: { at: number; msg: string };
  done?: boolean;
};

/** Practice mode: the whole schedule runs, but no transaction is sent and only 3 coins are "launched". */
const DRY = process.env.AUTOLAUNCH_DRYRUN === "1";

export function enabled(): boolean {
  return (DRY || (process.env.AUTOLAUNCH_ENABLED === "1" && !!process.env.LAUNCHER_STARK_KEY)) && !!process.env.BLOB_READ_WRITE_TOKEN && !!LAUNCHPAD_ADDRESS;
}

/** True when the server has what it needs to derive the wallet (even while the job is off). */
export function configured(): boolean {
  return !!process.env.LAUNCHER_STARK_KEY;
}

// ---------------------------------------------------------------------------------------------
// the wallet
// ---------------------------------------------------------------------------------------------

function privateKey(): string {
  const seed = process.env.LAUNCHER_STARK_KEY || "";
  if (!seed) throw new Error("not configured");
  const h = BigInt("0x" + createHmac("sha256", "solark-autolaunch-deployer-v1").update(seed).digest("hex"));
  return "0x" + ((h % (CURVE_N - 1n)) + 1n).toString(16);
}

export function walletAddress(): string {
  const pub = ec.starkCurve.getStarkKey(privateKey());
  return normalizeAddress(hash.calculateContractAddressFromHash(pub, ACCOUNT_CLASS, [pub], 0));
}

const rpc = new RpcProvider({ nodeUrl: process.env.AUTOLAUNCH_STARKNET_RPC || process.env.LAUNCHER_STARKNET_RPC || RPC_URL, baseFetch: patientFetch });

function account() {
  return new Account({ provider: rpc, address: walletAddress(), signer: privateKey() });
}

export async function isDeployed(addr = walletAddress()): Promise<boolean> {
  try {
    await rpc.getClassHashAt(addr);
    return true;
  } catch {
    return false;
  }
}

async function ensureDeployed() {
  if (await isDeployed()) return;
  const pub = ec.starkCurve.getStarkKey(privateKey());
  const { transaction_hash } = await account().deployAccount({ classHash: ACCOUNT_CLASS, constructorCalldata: [pub], addressSalt: pub }, { tip: 0n });
  await rpc.waitForTransaction(transaction_hash, { retryInterval: 2000 });
}

// ---------------------------------------------------------------------------------------------
// state (public Blob, holds nothing secret)
// ---------------------------------------------------------------------------------------------

const base = (set: string = AUTO_SET) => `autolaunch/${NETWORK}/${set}${DRY ? "-dry" : ""}`;
/** the first batch, which the one-time test and listing buys belong to */
const SET1 = "pqc-2026-12";

export async function readState(): Promise<State> {
  try {
    const r = await get(`${base()}/state.json`, { access: "public", useCache: false });
    if (r) return (await new Response(r.stream).json()) as State;
  } catch {
    /* none yet */
  }
  return { set: AUTO_SET, launched: [] };
}

async function writeState(s: State) {
  await put(`${base()}/state.json`, JSON.stringify(s), { access: "public", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json", cacheControlMaxAge: 60 });
}

/** Create-only lock: true for exactly one caller per coin. */
async function claim(i: number): Promise<boolean> {
  try {
    await put(`${base()}/lock-${i}.json`, JSON.stringify({ at: Date.now() }), { access: "public", addRandomSuffix: false, allowOverwrite: false, contentType: "application/json" });
    return true;
  } catch {
    return false;
  }
}

const gap = () => randomInt(MIN_GAP_MS, MAX_GAP_MS + 1);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// launching one coin
// ---------------------------------------------------------------------------------------------

export function metadataFor(i: number, origin: string): string {
  const c = AUTO_COINS[i];
  const m: Record<string, string> = { image: `${origin}${c.image ?? `/pqc/${c.key}.png`}` };
  // Baz 2026-12-06: no descriptions on auto-launched coins
  void c.description;
  if (!c.noX) m.twitter = SOLARK_X;
  if (!c.noSite) m.website = c.source;
  return JSON.stringify(m);
}

type Receipt = { execution_status?: string; revert_reason?: string; events?: { from_address: string; keys: string[] }[] };

function tokenFromReceipt(r: Receipt): string | null {
  const ev = r.events?.find((e) => BigInt(e.from_address) === BigInt(LAUNCHPAD_ADDRESS) && e.keys.length === 4);
  return ev ? normalizeAddress(ev.keys[1]) : null;
}

async function launchOne(i: number, origin: string): Promise<{ tx: string }> {
  if (DRY) return { tx: "dry-" + i };
  const cfg = await getConfig();
  if (cfg.launchesPaused) throw new Error("launches are paused on the launchpad");
  const me = walletAddress();
  const feeIsStrk = BigInt(cfg.creationFeeToken) === BigInt(STRK);
  const strk = await balanceOf(STRK, me);
  if (strk < (feeIsStrk ? cfg.creationFeeAmount : 0n) + AUTO_FIRST_BUY + GAS_STRK) throw new Error(`wallet needs STRK: has ${Number(strk / 10n ** 15n) / 1000}`);
  if (!feeIsStrk && (await balanceOf(cfg.creationFeeToken, me)) < cfg.creationFeeAmount) throw new Error("wallet lacks the launch fee token");
  await ensureDeployed();
  const c = AUTO_COINS[i];
  const calls: Call[] = createTokenCalls({
    name: c.name,
    symbol: c.symbol,
    metadataUri: metadataFor(i, origin),
    quote: STRK,
    // a tiny first buy, so the coin lists on DexScreener and pump.fun by itself
    initialBuy: AUTO_FIRST_BUY,
    minTokensOut: 0n,
    creationFeeToken: cfg.creationFeeToken,
    creationFeeAmount: cfg.creationFeeAmount,
  });
  const { transaction_hash } = await account().execute(calls, { tip: 0n });
  return { tx: transaction_hash };
}

// ---------------------------------------------------------------------------------------------
// one link of the chain
// ---------------------------------------------------------------------------------------------

/** Resolves a sent launch: records the coin, or frees the slot if it reverted. */
async function settlePending(s: State): Promise<State> {
  if (!s.pending) return s;
  if (DRY) return { ...s, pending: undefined, launched: [...s.launched, { i: s.pending.i, symbol: AUTO_COINS[s.pending.i].symbol, token: "dry", tx: s.pending.tx, at: s.pending.at }] };
  const r = (await Promise.race([rpc.waitForTransaction(s.pending.tx, { retryInterval: 2000 }), sleep(90_000).then(() => null)]).catch(() => null)) as Receipt | null;
  if (!r) return s; // still unknown: try again next link
  const p = s.pending;
  if (r.execution_status === "REVERTED") {
    return { ...s, pending: undefined, lastError: { at: Date.now(), msg: `launch of ${AUTO_COINS[p.i].symbol} reverted: ${(r.revert_reason ?? "").slice(0, 160)}` } };
  }
  const token = tokenFromReceipt(r) ?? "";
  return { ...s, pending: undefined, launched: [...s.launched, { i: p.i, symbol: AUTO_COINS[p.i].symbol, token, tx: p.tx, at: p.at }] };
}

function nextIndex(s: State): number {
  const done = new Set(s.launched.map((l) => l.i));
  if (s.pending) done.add(s.pending.i);
  for (let i = 0; i < (DRY ? 3 : AUTO_COINS.length); i++) if (!done.has(i)) return i;
  return -1;
}

/**
 * Runs one link. `chain` is the id the previous link passed on, or undefined for a start call.
 * Returns whether the chain should go on.
 */
export async function runLink(chain: string | undefined, origin: string): Promise<{ next?: string; state: State }> {
  const started = Date.now();
  let s = await readState();
  if (!enabled() || s.done) return { state: s };
  if (!chain) {
    // a start call: only begins a chain when none is alive
    if (alive(s)) return { state: s };
    chain = randomBytes(8).toString("hex");
    s = { ...s, chain, beat: started, lease: started + 60_000, nextAt: s.nextAt ?? started + gap() };
    await writeState(s);
  } else if (s.chain !== chain) {
    return { state: s }; // a newer chain took over
  }

  // Vercel refuses long chains of a function calling itself (508), so one link does as much as
  // it can: it launches every coin that falls due inside its time budget before handing over.
  for (;;) {
    s = await settlePending(s);
    if (Date.now() >= (s.nextAt ?? 0) && !s.pending) {
      const i = nextIndex(s);
      if (i >= 0 && (await claim(i))) {
        try {
          const { tx } = await launchOne(i, origin);
          s = { ...s, pending: { i, tx, at: Date.now() }, nextAt: Date.now() + gap(), lastError: undefined };
          await writeState(s);
          s = await settlePending(s);
        } catch (e) {
          console.error("autolaunch failed", AUTO_COINS[i].symbol, e);
          // nothing was sent: free the coin's lock so a later try can take it, and retry in a minute
          await import("@vercel/blob").then((bl) => bl.del(`${base()}/lock-${i}.json`)).catch(() => {});
          s = { ...s, nextAt: Date.now() + 60_000, lastError: { at: Date.now(), msg: (e instanceof Error ? e.message : String(e)).slice(0, 200) } };
        }
      }
      if (nextIndex(s) < 0 && !s.pending) s = { ...s, done: true };
    }
    if (s.done) {
      await writeState({ ...s, beat: Date.now() });
      return { state: s };
    }
    const wait = Math.max(0, (s.nextAt ?? Date.now()) - Date.now());
    if (Date.now() - started + wait > LINK_BUDGET_MS) {
      // hand over; if the handover is refused, the lease runs out in a minute and any status check restarts the job
      s = { ...s, beat: Date.now(), lease: Date.now() + 60_000 };
      await writeState(s);
      return { next: chain, state: s };
    }
    s = { ...s, beat: Date.now(), lease: Date.now() + wait + 60_000 };
    await writeState(s);
    await sleep(wait);
    const fresh = await readState();
    if (fresh.chain !== chain) return { state: fresh };
    s = fresh;
  }
}

function alive(s: State): boolean {
  return !!(s.chain && s.lease && Date.now() < s.lease && !s.done);
}

export async function status() {
  const s = await readState();
  const address = configured() ? walletAddress() : null;
  const [strk, deployed, cfg] = address ? await Promise.all([balanceOf(STRK, address).catch(() => null), isDeployed(address), getConfig().catch(() => null)]) : [null, false, null];
  const left = AUTO_COINS.length - s.launched.length;
  const feeStrk = cfg && BigInt(cfg.creationFeeToken) === BigInt(STRK) ? cfg.creationFeeAmount : 0n;
  return {
    enabled: enabled(),
    dryRun: DRY,
    state: s,
    network: NETWORK,
    wallet: address,
    deployed,
    strk: strk?.toString() ?? null,
    needStrk: ((feeStrk + AUTO_FIRST_BUY + GAS_STRK / 4n) * BigInt(left) + GAS_STRK).toString(),
    running: alive(s),
    done: !!s.done,
    nextAt: s.nextAt ?? null,
    pending: s.pending ?? null,
    lastError: s.lastError ?? null,
    coins: AUTO_COINS.map((c, i) => ({ ...c, image: c.image ?? `/pqc/${c.key}.png`, launched: s.launched.find((l) => l.i === i) ?? null })),
  };
}

// ---------------------------------------------------------------------------------------------
// one approved test buy (Baz, 2026-12-06): 1 STRK of HVAULT from this wallet, 10% slippage.
// Runs once ever: a create-only lock in Blob guards it.
// ---------------------------------------------------------------------------------------------

const TEST_BUY = { token: "0x056adbd502c3442b5be5f556d99d7925f78aa0c991a02f4598413f2cde9c5754", strk: 10n ** 18n, slippagePct: 10n };

export async function testBuyOnce(): Promise<{ status: string; tx?: string; at?: number; error?: string }> {
  const path = `${base(SET1)}/testbuy-hvault.json`;
  const prev = await get(path, { access: "public", useCache: false }).then((r) => (r ? new Response(r.stream).json() : null)).catch(() => null);
  if (prev) return prev as { status: string };
  if (!enabled() || DRY) return { status: "off" };
  try {
    await put(path, JSON.stringify({ status: "sending", at: Date.now() }), { access: "public", addRandomSuffix: false, allowOverwrite: false, contentType: "application/json" });
  } catch {
    return { status: "already started" };
  }
  try {
    const { getToken } = await import("./chain");
    const { ekuboSwapCalls, poolFeeOf } = await import("./ekubo");
    const { tokensOutForQuoteIn } = await import("./curve");
    const t = await getToken(TEST_BUY.token);
    if (!t?.poolKey || BigInt(t.quote) !== BigInt(STRK)) throw new Error("HVAULT pool not found");
    const fee = poolFeeOf(TEST_BUY.strk, t.poolKey);
    const out = tokensOutForQuoteIn(t.quoteReserve, t.tokenReserve, TEST_BUY.strk - fee);
    const minOut = (out * (100n - TEST_BUY.slippagePct)) / 100n;
    const { transaction_hash } = await account().execute(ekuboSwapCalls(t.poolKey, STRK, t.address, TEST_BUY.strk, minOut), { tip: 0n });
    const r = (await Promise.race([rpc.waitForTransaction(transaction_hash, { retryInterval: 2000 }), sleep(90_000).then(() => null)]).catch(() => null)) as Receipt | null;
    const res = { status: r ? (r.execution_status === "REVERTED" ? "reverted" : "done") : "sent", tx: transaction_hash, at: Date.now(), error: r?.revert_reason?.slice(0, 200) };
    await put(path, JSON.stringify(res), { access: "public", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" });
    return res;
  } catch (e) {
    const res = { status: "failed", at: Date.now(), error: (e instanceof Error ? e.message : String(e)).slice(0, 200) };
    await put(path, JSON.stringify(res), { access: "public", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" });
    return res;
  }
}

// ---------------------------------------------------------------------------------------------
// one approved listing buy (Baz, 2026-12-06 22:18 Beirut, card in the pump.fun thread):
// 0.5 STRK of each of the other 9 PQC coins, 10% slippage, one multicall, once ever.
// ---------------------------------------------------------------------------------------------

export async function listBuyOnce(): Promise<{ status: string; tx?: string; at?: number; error?: string; coins?: string[] }> {
  const path = `${base(SET1)}/listbuy-9.json`;
  const prev = await get(path, { access: "public", useCache: false }).then((r) => (r ? new Response(r.stream).json() : null)).catch(() => null);
  if (prev) return prev as { status: string };
  if (!enabled() || DRY) return { status: "off" };
  try {
    await put(path, JSON.stringify({ status: "sending", at: Date.now() }), { access: "public", addRandomSuffix: false, allowOverwrite: false, contentType: "application/json" });
  } catch {
    return { status: "already started" };
  }
  try {
    const { getToken } = await import("./chain");
    const { ekuboSwapCalls, poolFeeOf } = await import("./ekubo");
    const { tokensOutForQuoteIn } = await import("./curve");
    const s1 = await get(`${base(SET1)}/state.json`, { access: "public", useCache: false });
    const s = (s1 ? await new Response(s1.stream).json() : { launched: [] }) as State;
    const amount = 5n * 10n ** 17n;
    const targets = s.launched.filter((l) => l.i >= 1 && l.i <= 9);
    if (targets.length !== 9) throw new Error(`expected 9 coins, found ${targets.length}`);
    const calls: Call[] = [];
    for (const l of targets) {
      const t = await getToken(l.token);
      if (!t?.poolKey || BigInt(t.quote) !== BigInt(STRK)) throw new Error(`${l.symbol} pool not found`);
      const out = tokensOutForQuoteIn(t.quoteReserve, t.tokenReserve, amount - poolFeeOf(amount, t.poolKey));
      calls.push(...ekuboSwapCalls(t.poolKey, STRK, t.address, amount, (out * 90n) / 100n));
    }
    const { transaction_hash } = await account().execute(calls, { tip: 0n });
    const r = (await Promise.race([rpc.waitForTransaction(transaction_hash, { retryInterval: 2000 }), sleep(90_000).then(() => null)]).catch(() => null)) as Receipt | null;
    const res = { status: r ? (r.execution_status === "REVERTED" ? "reverted" : "done") : "sent", tx: transaction_hash, at: Date.now(), coins: targets.map((l) => l.symbol), error: r?.revert_reason?.slice(0, 200) };
    await put(path, JSON.stringify(res), { access: "public", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" });
    return res;
  } catch (e) {
    const res = { status: "failed", at: Date.now(), error: (e instanceof Error ? e.message : String(e)).slice(0, 200) };
    await put(path, JSON.stringify(res), { access: "public", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" });
    return res;
  }
}
