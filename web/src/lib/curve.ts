// Mirrors contracts/src/curve.cairo so the UI can quote trades instantly.
export const BPS = 10_000n;

export function divCeil(a: bigint, b: bigint): bigint {
  const q = a / b;
  return q * b === a ? q : q + 1n;
}

export function feeOf(amount: bigint, feeBps: bigint): bigint {
  return divCeil(amount * feeBps, BPS);
}

export function tokensOutForQuoteIn(quoteReserve: bigint, tokenReserve: bigint, quoteIn: bigint): bigint {
  if (quoteIn <= 0n) return 0n;
  const k = quoteReserve * tokenReserve;
  return tokenReserve - divCeil(k, quoteReserve + quoteIn);
}

export function quoteOutForTokensIn(quoteReserve: bigint, tokenReserve: bigint, tokensIn: bigint): bigint {
  if (tokensIn <= 0n) return 0n;
  const k = quoteReserve * tokenReserve;
  return quoteReserve - divCeil(k, tokenReserve + tokensIn);
}

/** price of one whole token in quote units (floating point, display only) */
export function spotPrice(quoteReserve: bigint, tokenReserve: bigint, quoteDecimals: number): number {
  if (tokenReserve === 0n) return 0;
  return (Number(quoteReserve) / 10 ** quoteDecimals) / (Number(tokenReserve) / 1e18);
}
