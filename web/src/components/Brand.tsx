/** Solark mark: an arc joining two points (Solana and Starknet) over a rising sun. */
export function SolarkMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="#14F195" />
      <path d="M6.500 21.500a9.500 9.500 0 0 1 19 0" stroke="#020615" strokeWidth="3" strokeLinecap="round" />
      <circle cx="16" cy="21.500" r="3.200" fill="#020615" />
    </svg>
  );
}

export function TokenAvatar({ symbol, image, size = 48, color }: { symbol: string; image?: string; size?: number; color?: string }) {
  if (image) {
    return <img src={image} alt="" width={size} height={size} className="rounded-2xl object-cover" style={{ width: size, height: size, outline: "1px solid rgba(255,255,255,0.1)" }} />;
  }
  let h = 0;
  for (const ch of symbol) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return (
    <div
      aria-hidden="true"
      className="grid place-items-center rounded-2xl font-extrabold text-ink"
      style={{ width: size, height: size, fontSize: size * 0.36, background: color ?? `hsl(${h} 70% 68%)` }}
    >
      {symbol.slice(0, 2).toUpperCase()}
    </div>
  );
}
