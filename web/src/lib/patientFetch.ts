/** Public Starknet nodes rate-limit shared cloud IPs ("cu limit exceeded"): wait and retry. */
export const patientFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  let res: Response | null = null;
  for (let i = 0; i < 6; i++) {
    res = await fetch(input, init);
    const text = await res.clone().text().catch(() => "");
    if (res.status !== 429 && !/-32011|-32007|cu limit|too many requests|rate limit/i.test(text)) return res;
    await new Promise((r) => setTimeout(r, 400 * (i + 1)));
  }
  return res!;
}) as typeof fetch;

