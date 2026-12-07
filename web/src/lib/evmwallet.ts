// Browser only. EVM wallets (MetaMask, Rabby, Trust, OKX, ...) through EIP-1193 / EIP-6963:
// connect, switch to BNB Smart Chain, sign the Solark account message, and pay BNB.
import { Account } from "starknet";
import { provider } from "./chain";
import { NETWORK } from "./config";
import { accountAddress, accountMessage, keyFromSignature, publicKeyOf } from "./evmaccount";

export type Eip1193 = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown>; on?: (ev: string, cb: (x: unknown) => void) => void; removeListener?: (ev: string, cb: (x: unknown) => void) => void };
export type EvmWalletInfo = { uuid: string; name: string; icon: string; rdns: string; provider: Eip1193 };

/** BSC mainnet, or BSC testnet while the site runs on Starknet Sepolia. */
export const BNB_CHAIN_PARAMS =
  NETWORK === "mainnet"
    ? { chainId: "0x38", chainName: "BNB Smart Chain", nativeCurrency: { name: "BNB", symbol: "BNB", decimals: 18 }, rpcUrls: ["https://bsc-dataseed.bnbchain.org"], blockExplorerUrls: ["https://bscscan.com"] }
    : { chainId: "0x61", chainName: "BNB Smart Chain Testnet", nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 }, rpcUrls: ["https://data-seed-prebsc-1-s1.bnbchain.org:8545"], blockExplorerUrls: ["https://testnet.bscscan.com"] };
export const BSC_EXPLORER = BNB_CHAIN_PARAMS.blockExplorerUrls[0];
export const BNB_SYMBOL = BNB_CHAIN_PARAMS.nativeCurrency.symbol;

/** EVM wallets installed in this browser (EIP-6963), with window.ethereum as a fallback. Phantom's EVM side is left out: Phantom users launch with SOL. */
export function findEvmWallets(): Promise<EvmWalletInfo[]> {
  if (typeof window === "undefined") return Promise.resolve([]);
  return new Promise((resolve) => {
    const found = new Map<string, EvmWalletInfo>();
    const onAnnounce = (e: Event) => {
      const d = (e as CustomEvent<{ info: Omit<EvmWalletInfo, "provider">; provider: Eip1193 }>).detail;
      if (!d?.info?.uuid || /phantom/i.test(d.info.rdns)) return;
      found.set(d.info.uuid, { ...d.info, provider: d.provider });
    };
    window.addEventListener("eip6963:announceProvider", onAnnounce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    setTimeout(() => {
      window.removeEventListener("eip6963:announceProvider", onAnnounce);
      const eth = (window as unknown as { ethereum?: Eip1193 & { isPhantom?: boolean } }).ethereum;
      if (!found.size && eth && !eth.isPhantom) found.set("injected", { uuid: "injected", name: "Browser wallet", icon: "", rdns: "injected", provider: eth });
      resolve([...found.values()]);
    }, 200);
  });
}

export async function connectEvm(w: Eip1193, silent = false): Promise<string> {
  const accounts = (await w.request({ method: silent ? "eth_accounts" : "eth_requestAccounts" })) as string[];
  if (!accounts?.[0]) throw new Error("The wallet did not share an address");
  return accounts[0];
}

export async function switchToBnb(w: Eip1193) {
  const now = (await w.request({ method: "eth_chainId" })) as string;
  if (BigInt(now) === BigInt(BNB_CHAIN_PARAMS.chainId)) return;
  try {
    await w.request({ method: "wallet_switchEthereumChain", params: [{ chainId: BNB_CHAIN_PARAMS.chainId }] });
  } catch (e) {
    const code = (e as { code?: number; data?: { originalError?: { code?: number } } }).code ?? (e as { data?: { originalError?: { code?: number } } }).data?.originalError?.code;
    if (code !== 4902) throw e;
    await w.request({ method: "wallet_addEthereumChain", params: [BNB_CHAIN_PARAMS] });
  }
}

export async function bnbBalance(w: Eip1193, address: string): Promise<bigint> {
  return BigInt((await w.request({ method: "eth_getBalance", params: [address, "latest"] })) as string);
}

/** Sends BNB with the order id as data; returns the transaction hash. */
export async function payBnb(w: Eip1193, from: string, to: string, wei: bigint, orderId: string): Promise<string> {
  await switchToBnb(w);
  return (await w.request({ method: "eth_sendTransaction", params: [{ from, to, value: "0x" + wei.toString(16), data: "0x" + orderId }] })) as string;
}

// ---------------------------------------------------------------------------------------------
// the Solark account controlled by the EVM wallet
// ---------------------------------------------------------------------------------------------

const KEY_STORE = "solark.evmkey";

export type EvmSession = { account: Account; address: string; publicKey: string; evmAddress: string; wallet: Eip1193 };

function utf8Hex(s: string) {
  return "0x" + Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Asks the wallet for the account signature (or reuses this tab's earlier one) and opens the Solark account. */
export async function openEvmAccount(w: Eip1193, evmAddress: string, silent = false): Promise<EvmSession> {
  const tag = `${NETWORK}:${evmAddress.toLowerCase()}`;
  let key: string | null = null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY_STORE) || "null") as { tag: string; key: string } | null;
    if (saved?.tag === tag) key = saved.key;
  } catch {
    /* none saved */
  }
  if (!key) {
    if (silent) throw new Error("not signed in");
    const sig = (await w.request({ method: "personal_sign", params: [utf8Hex(accountMessage(evmAddress)), evmAddress] })) as string;
    key = await keyFromSignature(sig);
    // this tab only: closing the tab forgets it, and the wallet signs again next time
    sessionStorage.setItem(KEY_STORE, JSON.stringify({ tag, key }));
  }
  const publicKey = publicKeyOf(key);
  const address = accountAddress(publicKey);
  return { account: new Account({ provider, address, signer: key }), address, publicKey, evmAddress, wallet: w };
}

export function forgetEvmAccount() {
  sessionStorage.removeItem(KEY_STORE);
}
