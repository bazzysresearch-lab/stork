import { CallData, cairo, type Call } from "starknet";
import launchpadAbi from "@/abi/StorkLaunchpad.json";
import { LAUNCHPAD_ADDRESS } from "./config";

const calldata = new CallData(launchpadAbi as never);

function approve(token: string, amount: bigint): Call {
  return { contractAddress: token, entrypoint: "approve", calldata: CallData.compile({ spender: LAUNCHPAD_ADDRESS, amount: cairo.uint256(amount) }) };
}

function lp(entrypoint: string, args: Record<string, unknown>): Call {
  return { contractAddress: LAUNCHPAD_ADDRESS, entrypoint, calldata: calldata.compile(entrypoint, args as never) };
}

export function createTokenCalls(p: {
  name: string;
  symbol: string;
  metadataUri: string;
  quote: string;
  initialBuy: bigint;
  minTokensOut: bigint;
  creationFeeToken: string;
  creationFeeAmount: bigint;
}): Call[] {
  const calls: Call[] = [];
  const sameToken = BigInt(p.creationFeeToken) === BigInt(p.quote);
  if (sameToken) {
    calls.push(approve(p.quote, p.creationFeeAmount + p.initialBuy));
  } else {
    if (p.creationFeeAmount > 0n) calls.push(approve(p.creationFeeToken, p.creationFeeAmount));
    if (p.initialBuy > 0n) calls.push(approve(p.quote, p.initialBuy));
  }
  calls.push(
    lp("create_token", {
      name: p.name,
      symbol: p.symbol,
      metadata_uri: p.metadataUri,
      quote: p.quote,
      initial_buy_quote: p.initialBuy,
      min_tokens_out: p.minTokensOut,
    }),
  );
  return calls;
}

export function collectAndClaimCalls(tokens: string[], feeTokens: string[]): Call[] {
  return [...tokens.map((token) => lp("collect_pool_fees", { token })), ...feeTokens.map((fee_token) => lp("claim_creator_fees", { fee_token }))];
}

export function txError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/reject|abort|cancel/i.test(msg)) return "Transaction cancelled in wallet";
  if (/CLEAR_AT_LEAST_MINIMUM|slippage/i.test(msg)) return "The price moved before your trade landed. Try again, or allow more slippage";
  if (/creator buy too large/i.test(msg)) return "Your first buy is over the limit. Make it a little smaller";
  const m = msg.match(/STORK: [a-z ()]+/i);
  if (m) return m[0].replace("STORK: ", "").replace(/^./, (c) => c.toUpperCase());
  if (/insufficient|exceed.*balance|u256_sub/i.test(msg)) return "Not enough balance for this trade";
  const clean = msg.replace(/stork[:_ ]*/gi, "");
  return clean.length > 140 ? clean.slice(0, 140) + "…" : clean;
}

/** Collect a coin's pool fees. With buyback on, the platform's share buys the coin back and burns it. */
export function burnNowCalls(token: string): Call[] {
  return [lp("collect_pool_fees", { token })];
}
