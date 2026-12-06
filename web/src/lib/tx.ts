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
  buyLimit: boolean;
  launchTaxBps: number;
  launchTaxSecs: number;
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
      buy_limit: p.buyLimit,
      launch_tax_bps: p.launchTaxBps,
      launch_tax_secs: p.launchTaxSecs,
    }),
  );
  return calls;
}

export function buyCalls(token: string, quote: string, quoteIn: bigint, minTokensOut: bigint): Call[] {
  return [approve(quote, quoteIn), lp("buy", { token, quote_in: quoteIn, min_tokens_out: minTokensOut })];
}

export function sellCalls(token: string, tokensIn: bigint, minQuoteOut: bigint): Call[] {
  return [approve(token, tokensIn), lp("sell", { token, tokens_in: tokensIn, min_quote_out: minQuoteOut })];
}

export function graduateCall(token: string): Call[] {
  return [lp("graduate", { token })];
}

export function collectAndClaimCalls(tokens: string[], feeTokens: string[]): Call[] {
  return [...tokens.map((token) => lp("collect_pool_fees", { token })), ...feeTokens.map((fee_token) => lp("claim_creator_fees", { fee_token }))];
}

export function txError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const m = msg.match(/STORK: [a-z ()]+/i);
  if (m) return m[0].replace("STORK: ", "").replace(/^./, (c) => c.toUpperCase());
  if (/reject|abort|cancel/i.test(msg)) return "Transaction cancelled in wallet";
  if (/insufficient|exceed.*balance|u256_sub/i.test(msg)) return "Not enough balance for this trade";
  return msg.length > 140 ? msg.slice(0, 140) + "…" : msg;
}
