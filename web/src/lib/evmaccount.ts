// A Solark (Starknet) account for people who come with an EVM wallet such as MetaMask or Rabby.
//
// The wallet signs one fixed message; the Stark key of the account is derived from that signature
// (the way Paradex and dYdX make Stark keys from an Ethereum wallet). The same wallet always gives
// the same signature, so the same account, on any device. The key lives only in the browser tab.
// Never sign this message on any other site: whoever has the signature controls the account.
//
// The account is a plain OpenZeppelin account (constructor: public key), the class the Solark
// launcher itself uses. Solark's launcher deploys it on the user's first one-tap launch.
import { CallData, ec, hash, num, type Call } from "starknet";
import { NETWORK, normalizeAddress } from "./config";

export const EVM_ACCOUNT_CLASS = "0x5b4b537eaa2399e3aa99c4e2e0208ebd6c71bc1467938cd52c798c601e43564";
const LEGACY_UDC = "0x041a78e741e5af2fec34b695679bc6891742439f7afb8484ecd7766661ad02bf";

/** What the wallet is asked to sign. Changing a single character gives every user a new account. */
export function accountMessage(evmAddress: string): string {
  return [
    "Solark: open my Starknet account.",
    "",
    "Only sign this on solark.fun. Anyone with this signature controls the account.",
    "",
    `Wallet: ${evmAddress.toLowerCase()}`,
    `Network: ${NETWORK === "mainnet" ? "Starknet" : "Starknet Sepolia testnet"}`,
    "Version: 1",
  ].join("\n");
}

/** The Stark private key from the wallet's signature (hex string, 65 bytes). */
export async function keyFromSignature(signature: string): Promise<string> {
  const bytes = Uint8Array.from((signature.replace(/^0x/, "").match(/../g) ?? []).map((h) => parseInt(h, 16)));
  if (bytes.length < 64) throw new Error("The wallet returned an unexpected signature");
  // r and s only: some wallets return v as 0/1 and others as 27/28 for the same signature
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice(0, 64)));
  return "0x" + ec.starkCurve.grindKey(digest).replace(/^0x/, "");
}

export function publicKeyOf(privateKey: string): string {
  return ec.starkCurve.getStarkKey(privateKey);
}

export function accountAddress(publicKey: string): string {
  const pub = num.toHex(publicKey);
  return normalizeAddress(hash.calculateContractAddressFromHash(pub, EVM_ACCOUNT_CLASS, [pub], 0));
}

/** Deploys the account through the universal deployer (not unique, so its address is the self-deploy address). */
export function deployCalls(publicKey: string, expected: string): Call[] {
  const pub = num.toHex(publicKey);
  if (BigInt(accountAddress(pub)) !== BigInt(expected)) throw new Error("account key does not match the address");
  return [{ contractAddress: LEGACY_UDC, entrypoint: "deployContract", calldata: CallData.compile({ classHash: EVM_ACCOUNT_CLASS, salt: pub, unique: 0, calldata: [pub] }) }];
}
