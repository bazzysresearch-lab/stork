// USDC between Solana and Starknet over Circle's CCTP, through StarkWare's AnyStark kit.
// Nothing here holds funds: the browser burns on one chain, waits for Circle's attestation and
// mints on the other. Loaded only on the deposit page (the Solana libraries are large).
import { NETWORK, RPC_URL } from "./config";
import { browserSolanaRpc } from "./solrpc";

export async function loadBridge() {
  if (typeof globalThis.Buffer === "undefined") {
    const { Buffer } = await import("buffer");
    (globalThis as unknown as { Buffer: typeof Buffer }).Buffer = Buffer;
  }
  const { CctpBridge, CCTP_MAINNET_CONFIG, CCTP_TESTNET_CONFIG } = await import("@starkware-libs/anystark-cctp");
  const base = NETWORK === "mainnet" ? CCTP_MAINNET_CONFIG : CCTP_TESTNET_CONFIG;
  const config = { ...base, starknetRpcUrl: RPC_URL, solana: { ...base.solana, rpcUrl: browserSolanaRpc() } };
  return { bridge: new CctpBridge(config), config };
}

export type Bridge = Awaited<ReturnType<typeof loadBridge>>;

/** Polls Circle until the burn is attested. About 20 seconds from Solana, longer from Starknet. */
export async function waitForAttestation(b: Bridge, sourceDomain: number, burnTx: string, onTick?: (secs: number) => void) {
  const started = Date.now();
  for (;;) {
    const a = await b.bridge.fetchAttestation(sourceDomain, burnTx).catch(() => null);
    if (a && a.status === "complete" && a.message && a.attestation) return { message: a.message, attestation: a.attestation };
    const secs = Math.round((Date.now() - started) / 1000);
    onTick?.(secs);
    if (secs > 30 * 60) throw new Error("Circle has not confirmed this transfer yet. Your funds are safe: come back to this page later and press Claim.");
    await new Promise((r) => setTimeout(r, 4000));
  }
}
