export function formatUnits(value: bigint, decimals = 18, maxFrac = 4): string {
  const neg = value < 0n;
  const v = neg ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = v / base;
  const frac = v % base;
  let fracStr = frac.toString().padStart(decimals, "0").slice(0, maxFrac).replace(/0+$/, "");
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + wholeStr + (fracStr ? "." + fracStr : "");
}

export function parseUnits(value: string, decimals = 18): bigint {
  const clean = value.replace(/,/g, "").trim();
  if (!/^\d*\.?\d*$/.test(clean) || clean === "" || clean === ".") return 0n;
  const [w, f = ""] = clean.split(".");
  const frac = (f + "0".repeat(decimals)).slice(0, decimals);
  return BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt(frac || "0");
}

export function compact(n: number): string {
  if (!isFinite(n)) return "0";
  const abs = Math.abs(n);
  if (abs >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (abs >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (abs >= 1e3) return (n / 1e3).toFixed(1) + "K";
  if (abs >= 1) return n.toFixed(2);
  if (abs === 0) return "0";
  return n.toPrecision(3);
}

export function toNumber(value: bigint, decimals = 18): number {
  return Number(value) / 10 ** decimals;
}

export function shortAddress(a: string): string {
  if (a.length <= 12) return a;
  return a.slice(0, 6) + "…" + a.slice(-4);
}

export function timeAgo(tsSeconds: number): string {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - tsSeconds);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** "$7.2K" style dollar amount */
export function usd(n: number): string {
  if (!isFinite(n) || n === 0) return "$0";
  if (Math.abs(n) < 0.01) return "$" + n.toPrecision(2);
  return "$" + compact(n);
}
