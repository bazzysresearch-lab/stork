// Server only. $SOLARK on Starknet, carried over 1:1 by Solark.
//
// The real $SOLARK is a pump.fun SPL token on Solana. Solark's launcher wallet on Solana holds it
// (the custody), and the same amount circulates on Starknet as an ordinary ERC20 (SOLARK_TOKEN).
// The Starknet supply that is not circulating sits with two Solark wallets: a cold holder on Baz's
// PC (most of it) and the launcher's hot float (a working stock, topped up by hand).
//
//   SOL in  -> Solark hands out $SOLARK on Starknet from the float, then buys the same amount of
//              real $SOLARK on Solana with the user's SOL (Jupiter). Every buy is a market buy of
//              $SOLARK on Solana.
//   $SOLARK out -> the user burns their Starknet $SOLARK; Solark sends the same amount of real
//              $SOLARK from the custody to their Phantom wallet.
//
// Backing check: Starknet $SOLARK in circulation (supply minus the two Solark wallets) is never more
// than the custody's real $SOLARK. reserveStatus() reports both.
import { CallData, cairo, hash, outsideExecution, type Call } from "starknet";
import { deriveSolAccountAddress, resolveDeployClassHash, CHAIN_IDS } from "@starkware-libs/anystark-core";
import { balanceOf } from "./chain";
import { NETWORK, SOLARK_MINT, SOLARK_SCALE, SOLARK_TOKEN, normalizeAddress } from "./config";
import { claimOnce, launcherProvider, readJson, solConnection, solKeypair, starkAccount, writeJson } from "./launcher";

const WSOL = "So11111111111111111111111111111111111111112";
const JUP = process.env.JUPITER_API || "https://lite-api.jup.ag/swap/v1";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const LEGACY_UDC = "0x041a78e741e5af2fec34b695679bc6891742439f7afb8484ecd7766661ad02bf";
/** Solark's cut when $SOLARK goes back to Solana, in basis points of the amount. Pays both networks' fees. */
export const CASHOUT_FEE_BPS = BigInt(process.env.SOLARK_CASHOUT_FEE_BPS || 50);
/** Flat part of the cash-out fee, in whole $SOLARK: covers Starknet gas and a new Solana token account (~0.002 SOL). */
export const CASHOUT_FLAT = BigInt(process.env.SOLARK_CASHOUT_FLAT || 5000) * 10n ** 18n;
/** Smallest cash-out, in whole $SOLARK: below this the network fees are more than the amount. */
export const MIN_CASHOUT = BigInt(process.env.SOLARK_MIN_CASHOUT || 20000) * 10n ** 18n;
/** What arrives on Solana (raw, 6 decimals) for `burned` Starknet $SOLARK. */
export function cashOutRaw(burned: bigint): bigint {
  const net = burned - (burned * CASHOUT_FEE_BPS) / 10_000n - CASHOUT_FLAT;
  return net > 0n ? net / SOLARK_SCALE : 0n;
}
/** The Solana-side buy is quoted this much under Jupiter's price, so a price move cannot leave the custody short. */
const HAIRCUT_BPS = 300n;
/** On the testnet there is no $SOLARK market: 1 SOL counts as this many whole $SOLARK. */
const TEST_SOLARK_PER_SOL = BigInt(process.env.SOLARK_TEST_PER_SOL || 2_000_000);

export function solarkEnabled(): boolean {
  return !!SOLARK_TOKEN && !!process.env.LAUNCHER_STARK_ADDRESS && !!process.env.LAUNCHER_SOL_SECRET;
}

/** The cold wallet that holds the Starknet supply Solark is not using. Not circulating. */
const coldHolder = () => process.env.SOLARK_COLD_HOLDER || "";

// ---------------------------------------------------------------------------------------------
// Solana side: buying $SOLARK, sending it out
// ---------------------------------------------------------------------------------------------

async function tokenProgramOf(mint: string) {
  const { PublicKey } = await import("@solana/web3.js");
  const conn = await solConnection();
  const info = await conn.getAccountInfo(new PublicKey(mint));
  if (!info) throw new Error("$SOLARK mint not found on Solana");
  return info.owner; // SPL Token or Token-2022
}

async function ataOf(owner: string, mint: string) {
  const { PublicKey } = await import("@solana/web3.js");
  const program = await tokenProgramOf(mint);
  const [ata] = PublicKey.findProgramAddressSync([new PublicKey(owner).toBuffer(), program.toBuffer(), new PublicKey(mint).toBuffer()], new PublicKey(ATA_PROGRAM));
  return { ata, program };
}

/** Raw (6-decimal) $SOLARK the custody holds on Solana. */
export async function custodyRaw(): Promise<bigint> {
  const kp = await solKeypair();
  const conn = await solConnection();
  const { ata } = await ataOf(kp.publicKey.toBase58(), SOLARK_MINT);
  const bal = await conn.getTokenAccountBalance(ata, "confirmed").catch(() => null);
  return bal ? BigInt(bal.value.amount) : 0n;
}

/** Raw $SOLARK that `lamports` of SOL buys now on Solana, with a safety haircut. */
export async function quoteSolarkRaw(lamports: bigint): Promise<bigint> {
  if (lamports <= 0n) return 0n;
  if (NETWORK !== "mainnet") return (lamports * TEST_SOLARK_PER_SOL * 1_000_000n) / 1_000_000_000n;
  const res = await fetch(`${JUP}/quote?inputMint=${WSOL}&outputMint=${SOLARK_MINT}&amount=${lamports}&slippageBps=200`, { cache: "no-store" });
  const q = (await res.json().catch(() => null)) as { outAmount?: string } | null;
  if (!res.ok || !q?.outAmount) throw new Error("No $SOLARK price right now. Try again in a minute.");
  return (BigInt(q.outAmount) * (10_000n - HAIRCUT_BPS)) / 10_000n;
}

/**
 * Buys real $SOLARK on Solana with the custody's SOL (the user's payment), so the custody stays
 * backed after Solark hands out Starknet $SOLARK. Returns the Solana signature. Testnet: no market, no-op.
 */
export async function buySolarkOnSolana(lamports: bigint): Promise<string> {
  if (NETWORK !== "mainnet") return "testnet";
  const { VersionedTransaction } = await import("@solana/web3.js");
  const kp = await solKeypair();
  const conn = await solConnection();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (process.env.JUPITER_KEY) headers["x-api-key"] = process.env.JUPITER_KEY;
  const quote = await (await fetch(`${JUP}/quote?inputMint=${WSOL}&outputMint=${SOLARK_MINT}&amount=${lamports}&slippageBps=300`, { headers, cache: "no-store" })).json();
  if (!quote?.outAmount) throw new Error("Jupiter has no $SOLARK route right now");
  const swap = await (
    await fetch(`${JUP}/swap`, {
      method: "POST",
      headers,
      body: JSON.stringify({ quoteResponse: quote, userPublicKey: kp.publicKey.toBase58(), wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: 50_000 }),
    })
  ).json();
  if (!swap?.swapTransaction) throw new Error("Jupiter could not build the $SOLARK buy");
  const tx = VersionedTransaction.deserialize(Buffer.from(swap.swapTransaction, "base64"));
  tx.sign([kp]);
  const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
  for (let i = 0; i < 30; i++) {
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    if (st?.err) throw new Error("the $SOLARK buy failed on Solana");
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return sig;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return sig;
}

/** Sends raw $SOLARK from the custody to a Solana wallet (creates its token account if needed). */
export async function sendSolarkOnSolana(to: string, raw: bigint, onSent?: (sig: string) => Promise<void>): Promise<string> {
  const { PublicKey, Transaction, TransactionInstruction, SystemProgram } = await import("@solana/web3.js");
  const kp = await solKeypair();
  const conn = await solConnection();
  const mint = new PublicKey(SOLARK_MINT);
  const { ata: from, program } = await ataOf(kp.publicKey.toBase58(), SOLARK_MINT);
  const { ata: dest } = await ataOf(to, SOLARK_MINT);
  const have = await custodyRaw();
  if (have < raw) throw new Error("Solark's $SOLARK reserve is short right now. Your cash-out is saved and retried.");
  const decimals = (await conn.getTokenSupply(mint)).value.decimals;
  // CreateIdempotent (1): payer, ata, owner, mint, system, token program
  const createAta = new TransactionInstruction({
    programId: new PublicKey(ATA_PROGRAM),
    keys: [
      { pubkey: kp.publicKey, isSigner: true, isWritable: true },
      { pubkey: dest, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(to), isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: program, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
  // TransferChecked (12): source, mint, destination, owner; amount u64, decimals u8
  const data = Buffer.alloc(10);
  data.writeUInt8(12, 0);
  data.writeBigUInt64LE(raw, 1);
  data.writeUInt8(decimals, 9);
  const transfer = new TransactionInstruction({
    programId: program,
    keys: [
      { pubkey: from, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: dest, isSigner: false, isWritable: true },
      { pubkey: kp.publicKey, isSigner: true, isWritable: false },
    ],
    data,
  });
  const tx = new Transaction().add(createAta, transfer);
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = kp.publicKey;
  tx.sign(kp);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed" });
  await onSent?.(sig);
  for (let i = 0; i < 30; i++) {
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    if (st?.err) throw new Error("the $SOLARK transfer failed on Solana");
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return sig;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return sig;
}

// ---------------------------------------------------------------------------------------------
// Starknet side
// ---------------------------------------------------------------------------------------------

/** Whole picture for the bridge page: is every Starknet $SOLARK in circulation backed on Solana? */
export async function reserveStatus() {
  const launcher = process.env.LAUNCHER_STARK_ADDRESS!;
  const supplyRes = await launcherProvider.callContract({ contractAddress: SOLARK_TOKEN, entrypoint: "total_supply", calldata: [] });
  const supply = BigInt(supplyRes[0]) + (BigInt(supplyRes[1] ?? 0) << 128n);
  const [float, cold, custody] = await Promise.all([balanceOf(SOLARK_TOKEN, launcher), coldHolder() ? balanceOf(SOLARK_TOKEN, coldHolder()) : Promise.resolve(0n), custodyRaw()]);
  const circulating = supply - float - cold;
  return {
    token: SOLARK_TOKEN,
    mint: SOLARK_MINT,
    custodyWallet: (await solKeypair()).publicKey.toBase58(),
    /** Starknet account that relays gas-free cash-outs; the user's signed request names it as caller */
    relayer: normalizeAddress(launcher),
    supply,
    float,
    cold,
    circulating,
    custody: custody * SOLARK_SCALE,
    backed: custody * SOLARK_SCALE >= circulating,
  };
}

/** The Solark (AnyStark) Starknet account that a Phantom wallet controls. */
export async function anystarkAddressOf(solana: string) {
  const { PublicKey } = await import("@solana/web3.js");
  const classHash = resolveDeployClassHash({ chainId: NETWORK === "mainnet" ? CHAIN_IDS.mainnet : CHAIN_IDS.sepolia });
  const d = deriveSolAccountAddress(new PublicKey(solana).toBytes(), classHash);
  return { address: normalizeAddress(d.address), salt: d.salt, calldata: d.calldata, classHash };
}

async function isDeployed(address: string): Promise<boolean> {
  try {
    await launcherProvider.getClassHashAt(address);
    return true;
  } catch {
    return false;
  }
}

type Receipt = { execution_status?: string; revert_reason?: string; events?: { from_address: string; keys: string[]; data: string[] }[] };
const TRANSFER_KEY = BigInt(hash.getSelectorFromName("Transfer"));

/** $SOLARK that `from` burned in a transaction (Transfer to zero on the Starknet token). */
function burnedIn(receipt: Receipt, from: string): bigint {
  let total = 0n;
  for (const e of receipt.events ?? []) {
    if (BigInt(e.from_address) !== BigInt(SOLARK_TOKEN) || BigInt(e.keys[0]) !== TRANSFER_KEY) continue;
    // OpenZeppelin ERC20 Transfer: keys [selector, from, to], data [amount.low, amount.high]
    if (e.keys.length >= 3 && BigInt(e.keys[1]) === BigInt(from) && BigInt(e.keys[2]) === 0n) total += BigInt(e.data[0]) + (BigInt(e.data[1] ?? 0) << 128n);
  }
  return total;
}

export type CashOut =
  | { status: "processing"; at: number; tx: string }
  | { status: "sent"; tx: string; burned: string; raw: string; solanaSig: string; at: number }
  | { status: "failed"; tx: string; reason: string; at: number; burned?: string; raw?: string; solanaSig?: string };

const cashPath = (tx: string) => `solark/${NETWORK}/cashout/${normalizeAddress(tx)}.json`;
const cashLock = (tx: string) => `solark/${NETWORK}/cashout/${normalizeAddress(tx)}.lock`;

export async function readCashOut(tx: string) {
  return readJson<CashOut>(cashPath(tx));
}

/**
 * Pays out on Solana for $SOLARK burned on Starknet in transaction `tx` by the Solark account of
 * the Phantom wallet `solana`. Each transaction pays out once. Safe to call again: a payout that
 * did not go through is retried.
 */
export async function payCashOut(tx: string, solana: string): Promise<CashOut> {
  const prev = await readCashOut(tx);
  if (prev?.status === "sent") return prev;
  const me = await anystarkAddressOf(solana);
  const receipt = (await launcherProvider.waitForTransaction(tx, { retryInterval: 1500 })) as unknown as Receipt;
  if (receipt.execution_status === "REVERTED") return { status: "failed", tx, reason: "That transaction reverted, so nothing was burned", at: Date.now() };
  const burned = burnedIn(receipt, me.address);
  if (burned === 0n) return { status: "failed", tx, reason: "That transaction burned no $SOLARK from this wallet's Solark account", at: Date.now() };
  const raw = cashOutRaw(burned);
  if (raw === 0n) return { status: "failed", tx, reason: "Too small to send to Solana after network fees", at: Date.now() };
  if (!prev && !(await claimOnce(cashLock(tx), JSON.stringify({ solana, at: Date.now() })))) return (await readCashOut(tx)) ?? { status: "processing", tx, at: Date.now() };
  // a payout already sent earlier but not confirmed: check it before sending again
  if (prev?.status === "failed" && prev.solanaSig) {
    const conn = await solConnection();
    const st = (await conn.getSignatureStatuses([prev.solanaSig], { searchTransactionHistory: true })).value[0];
    if (st && !st.err) {
      const r: CashOut = { status: "sent", tx, burned: burned.toString(), raw: raw.toString(), solanaSig: prev.solanaSig, at: Date.now() };
      await writeJson(cashPath(tx), r);
      return r;
    }
    if (!st && Date.now() - prev.at < 120_000) return prev;
  }
  await writeJson(cashPath(tx), { status: "processing", tx, at: Date.now() } satisfies CashOut);
  try {
    const solanaSig = await sendSolarkOnSolana(solana, raw, (s) => writeJson(cashPath(tx), { status: "failed", tx, reason: "sending", burned: burned.toString(), raw: raw.toString(), solanaSig: s, at: Date.now() } satisfies CashOut));
    const r: CashOut = { status: "sent", tx, burned: burned.toString(), raw: raw.toString(), solanaSig, at: Date.now() };
    await writeJson(cashPath(tx), r);
    return r;
  } catch (e) {
    console.error("solark cash-out failed", tx, e);
    const r: CashOut = { status: "failed", tx, reason: (e instanceof Error ? e.message : "payout failed").slice(0, 200) + " It is retried when you open the page again.", burned: burned.toString(), raw: raw.toString(), at: Date.now() };
    await writeJson(cashPath(tx), r);
    return r;
  }
}

/**
 * Runs a Phantom user's signed Starknet calls for them (SNIP-9 outside execution), paying the gas,
 * so a Solark account with no gas token can still sell and cash out. Only bundles that end in a
 * $SOLARK burn of at least MIN_CASHOUT are accepted: Solark takes its fee from that cash-out.
 * Deploys the user's account first if it does not exist yet.
 */
export async function relayCashOut(p: { solana: string; outside: unknown }): Promise<string> {
  const me = await anystarkAddressOf(p.solana);
  const o = p.outside as { outsideExecution?: { caller?: string; execute_before?: number | string; calls?: { to: string; selector: string; calldata: string[] }[] }; signature?: string[]; signerAddress?: string; version?: string };
  const ex = o?.outsideExecution;
  if (!ex || !Array.isArray(o.signature) || !o.signerAddress || o.version !== "2" || !Array.isArray(ex.calls)) throw new Error("Bad signed request");
  if (BigInt(o.signerAddress) !== BigInt(me.address)) throw new Error("That request is not from this wallet's Solark account");
  const launcher = process.env.LAUNCHER_STARK_ADDRESS!;
  if (BigInt(ex.caller ?? 0) !== BigInt(launcher)) throw new Error("Bad signed request");
  if (Number(ex.execute_before) * 1000 < Date.now() + 30_000) throw new Error("This request expired. Try again.");
  if (ex.calls.length > 8) throw new Error("Too many steps in one request");
  const last = ex.calls[ex.calls.length - 1];
  if (BigInt(last.to) !== BigInt(SOLARK_TOKEN) || BigInt(last.selector) !== BigInt(hash.getSelectorFromName("burn"))) throw new Error("A gas-free request must end by sending $SOLARK to Solana");
  const amount = BigInt(last.calldata[0]) + (BigInt(last.calldata[1] ?? 0) << 128n);
  if (amount < MIN_CASHOUT) throw new Error(`Cash out at least ${MIN_CASHOUT / 10n ** 18n} $SOLARK at a time`);

  const calls: Call[] = [];
  if (!(await isDeployed(me.address)))
    calls.push({ contractAddress: LEGACY_UDC, entrypoint: "deployContract", calldata: CallData.compile({ classHash: me.classHash, salt: me.salt, unique: 0, calldata: me.calldata }) });
  calls.push(outsideExecution.buildExecuteFromOutsideCall(o as never)[0]);
  const { transaction_hash } = await starkAccount().execute(calls, { tip: 0n });
  return transaction_hash;
}

// ---------------------------------------------------------------------------------------------
// handing out Starknet $SOLARK from the float
// ---------------------------------------------------------------------------------------------

/** Starknet $SOLARK (18 decimals) for `lamports` of SOL, priced on Solana with the haircut. */
export async function solarkFor(lamports: bigint): Promise<bigint> {
  return (await quoteSolarkRaw(lamports)) * SOLARK_SCALE;
}

export async function floatBalance(): Promise<bigint> {
  return balanceOf(SOLARK_TOKEN, process.env.LAUNCHER_STARK_ADDRESS!);
}

/** A transfer of Starknet $SOLARK from the float. */
export function solarkTransfer(to: string, amount: bigint): Call {
  return { contractAddress: SOLARK_TOKEN, entrypoint: "transfer", calldata: CallData.compile({ recipient: to, amount: cairo.uint256(amount) }) };
}
