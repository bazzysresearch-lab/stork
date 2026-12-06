/**
 * Public Starknet nodes rate-limit busy IPs ("cu limit exceeded", "too many requests"): wait,
 * retry, and after two refusals try the next public node. Only used for reads and fee estimates;
 * every node answers the same JSON-RPC methods.
 */
const BACKUPS = (process.env.NEXT_PUBLIC_RPC_BACKUPS || "https://starknet-rpc.publicnode.com,https://rpc.starknet.lava.build")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const LIMITED = /-32011|-32007|cu limit|too many requests|rate limit/i;
const isMainnet = process.env.NEXT_PUBLIC_NETWORK === "mainnet";

export const patientFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const first = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  // backups are mainnet nodes: only rotate on mainnet
  const urls = [first, ...(isMainnet ? BACKUPS.filter((u) => u !== first) : [])];
  let res: Response | null = null;
  for (let i = 0; i < 6; i++) {
    const url = urls[Math.min(Math.floor(i / 2), urls.length - 1)];
    try {
      res = await fetch(url, init);
    } catch (e) {
      if (i === 5) throw e;
      await new Promise((r) => setTimeout(r, 300 * (i + 1)));
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 300 * (i + 1)));
      continue;
    }
    const text = await res.clone().text().catch(() => "");
    if (!LIMITED.test(text)) return res;
    await new Promise((r) => setTimeout(r, 300 * (i + 1)));
  }
  return res!;
}) as typeof fetch;
