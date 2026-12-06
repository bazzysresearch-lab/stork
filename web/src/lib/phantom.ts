// Phantom (a Solana wallet) as a Starknet account, through StarkWare's AnyStark kit.
// The Solana key signs a short text message; a Starknet account contract checks that Ed25519
// signature on chain. The site never sees a key. AnyStark is unaudited: testnet only for now.
import { CallData, hash, stark, type Account, type Call } from "starknet";
import { GAS_MODE, GAS_TOKEN, NETWORK, RPC_URL, SOL_TOKEN, STRK, USDC, normalizeAddress } from "./config";

export type PhantomSession = {
  account: Account;
  /** Starknet address controlled by the Solana key */
  address: string;
  /** Solana address, base58 */
  solanaAddress: string;
  disconnect: () => Promise<void>;
  onChange: (cb: (next: PhantomSession | null) => void) => () => void;
};

type PhantomWindow = { phantom?: { solana?: { isPhantom?: boolean } }; solana?: { isPhantom?: boolean } };

export function hasPhantom(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as PhantomWindow;
  return !!(w.phantom?.solana?.isPhantom || w.solana?.isPhantom);
}

/** The raw Phantom provider, for Solana-side transactions on the deposit page. */
export function phantomProvider() {
  const w = window as unknown as { phantom?: { solana?: unknown }; solana?: unknown };
  return (w.phantom?.solana ?? w.solana) as
    | { publicKey: { toBase58(): string } | null; signAndSendTransaction(tx: unknown): Promise<{ signature: string }>; signTransaction<T>(tx: T): Promise<T> }
    | undefined;
}

export async function connectPhantom(silent: boolean): Promise<PhantomSession> {
  const core = await import("@starkware-libs/anystark-core");
  const phantom = core.PhantomProviderWrapper.detect();
  if (!phantom) throw new Error("Phantom was not found in this browser");

  const build = (conn: { pubkey: Uint8Array; address: string }): PhantomSession => {
    const account = new core.SolanaAsStarknetAccount({
      signer: phantom.asSigner(conn),
      rpcUrl: RPC_URL,
      classHash: core.resolveDeployClassHash({ chainId: NETWORK === "mainnet" ? core.CHAIN_IDS.mainnet : core.CHAIN_IDS.sepolia }),
      paymaster: {
        nodeUrl: `${window.location.origin}/api/paymaster`,
        feeMode: GAS_MODE === "sponsored" ? { mode: "sponsored" } : { mode: "default", gasToken: GAS_TOKEN, maxFeeInGasToken: GAS_TOKENS[0].max },
      },
      // shown to the user inside Phantom, above the transaction hash they sign
      signingLabel: `Solark: approve a Starknet ${NETWORK === "mainnet" ? "" : "testnet "}transaction`,
    });
    if (GAS_MODE === "token") patchGasRepayment(account as unknown as Patched);
    return {
      account: account as unknown as Account,
      address: normalizeAddress(account.address),
      solanaAddress: conn.address,
      disconnect: () => phantom.disconnect().catch(() => {}),
      onChange: (cb) =>
        phantom.subscribe({
          onAccountChanged: (c) => cb(c ? build(c) : null),
          onDisconnect: () => cb(null),
        }),
    };
  };

  return build(await phantom.connect(silent ? { onlyIfTrusted: true } : undefined));
}

// ---- Gas repayment fix --------------------------------------------------------------------
// When the account repays its gas in a token, the kit signs exactly the amount the gas service
// quotes. For this account type that quote is too low on every transaction after the first
// (the service's estimate leaves out the Ed25519 signature check), and the service answers
// MAX_AMOUNT_TOO_LOW. The service accepts a larger signed amount and refunds what it does not
// use in the same transaction (checked on Sepolia, 2026-12-06). So we sign GAS_HEADROOM times
// the quote, never more than the token's cap, after checking that the calls are the ones we asked for.
const GAS_HEADROOM = 3n;

/**
 * Tokens the account may repay gas in, with the most one transaction may spend and what to keep
 * back when spending a whole balance. Both are accepted by the gas service on Sepolia and mainnet.
 */
export const GAS_TOKENS = [
  { token: normalizeAddress(USDC), max: 2_000_000n, reserve: 400_000n },
  { token: normalizeAddress(STRK), max: 30n * 10n ** 18n, reserve: 4n * 10n ** 18n },
  // bridged SOL, so a buyer who arrives with nothing but SOL can pay gas from it (mainnet gas service lists it)
  ...(NETWORK === "mainnet" ? [{ token: normalizeAddress(SOL_TOKEN), max: 5_000_000n, reserve: 1_500_000n }] : []),
];

/** How much of `token` to keep back for gas when a Phantom account spends its whole balance of it. */
export function gasReserve(token: string): bigint {
  return GAS_TOKENS.find((g) => BigInt(g.token) === BigInt(token))?.reserve ?? 0n;
}

/** Ask the next transaction to repay its gas in `token` (the token it is about to hold). Ignored if the gas service does not take it. */
export function preferGasToken(account: unknown, token: string) {
  (account as { gasHint?: string }).gasHint = token;
}

async function pickGasToken(account: Patched & { gasHint?: string; callContract?: unknown }, balance: (token: string) => Promise<bigint>) {
  const hint = account.gasHint && GAS_TOKENS.find((g) => BigInt(g.token) === BigInt(account.gasHint!));
  if (hint) return hint;
  for (const g of GAS_TOKENS) if ((await balance(g.token).catch(() => 0n)) > 0n) return g;
  return GAS_TOKENS[0];
}

type TypedCall = { To: string; Selector: string; Calldata: string[] };
type Prepared = {
  type: string;
  typed_data: { domain: { chainId?: string | number }; message: { Calls?: TypedCall[] } };
  fee: { suggested_max_fee_in_gas_token: string | bigint };
};
type Patched = {
  address: string;
  paymaster: {
    buildTransaction(req: unknown, params: unknown): Promise<Prepared>;
    executeTransaction(req: unknown, params: unknown): Promise<{ transaction_hash: string }>;
  };
  signer: { signMessage(typedData: unknown, address: string): Promise<unknown> };
  submitSponsored(calls: Call[], feeMode: unknown, deployment?: unknown): Promise<{ transaction_hash: string }>;
};

function patchGasRepayment(account: Patched) {
  account.submitSponsored = async (calls, _feeMode, deployment) => {
    const { balanceOf } = await import("./chain");
    const gas = await pickGasToken(account, (t) => balanceOf(t, account.address));
    const parameters = { version: "0x1", feeMode: { mode: "default", gasToken: gas.token } };
    const invoke = { userAddress: account.address, calls };
    const type = deployment ? "deploy_and_invoke" : "invoke";
    const prepared = await account.paymaster.buildTransaction(deployment ? { type, deployment, invoke } : { type, invoke }, parameters);
    if (prepared.type !== type) throw new Error("The gas service changed the transaction type. Nothing was signed.");

    const returned = prepared.typed_data.message.Calls;
    if (!returned || returned.length !== calls.length + 1) throw new Error("The gas service returned calls that were not requested. Nothing was signed.");
    calls.forEach((call, i) => {
      const got = returned[i];
      const want = CallData.toCalldata(call.calldata);
      const have = CallData.toCalldata(got.Calldata);
      const same =
        BigInt(got.To) === BigInt(call.contractAddress) &&
        BigInt(got.Selector) === BigInt(hash.getSelectorFromName(call.entrypoint)) &&
        want.length === have.length &&
        want.every((f, j) => BigInt(f) === BigInt(have[j]));
      if (!same) throw new Error("The gas service changed one of the calls. Nothing was signed.");
    });

    const repay = returned[calls.length];
    const repayData = CallData.toCalldata(repay.Calldata);
    const quoted = BigInt(prepared.fee.suggested_max_fee_in_gas_token);
    if (
      BigInt(repay.To) !== BigInt(gas.token) ||
      BigInt(repay.Selector) !== BigInt(hash.getSelectorFromName("transfer")) ||
      repayData.length !== 3 ||
      BigInt(repayData[1]) !== quoted ||
      BigInt(repayData[2]) !== 0n
    ) {
      throw new Error("The gas service asked for an unexpected fee payment. Nothing was signed.");
    }
    if (quoted > gas.max) throw new Error("The network fee is unusually high right now. Nothing was signed. Try again in a few minutes.");
    const signed = quoted * GAS_HEADROOM > gas.max ? gas.max : quoted * GAS_HEADROOM;
    // change only the amount, leaving every other value exactly as the service wrote it
    repay.Calldata[1] = "0x" + signed.toString(16);

    const signature = await account.signer.signMessage(prepared.typed_data, account.address);
    const signedInvoke = { userAddress: account.address, typedData: prepared.typed_data, signature: stark.formatSignature(signature as never) };
    return account.paymaster.executeTransaction(deployment ? { type, deployment, invoke: signedInvoke } : { type, invoke: signedInvoke }, parameters);
  };
}
