import { useId } from "react";

/** Solark mark: an arc joining two points (Solana and Starknet) over a rising sun. */
export function SolarkMark({ size = 28 }: { size?: number }) {
  // two marks can be on a page (rail and top bar); a hidden one must not own the gradient
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="3" y1="27" x2="29" y2="5" gradientUnits="userSpaceOnUse">
          <stop stopColor="#9945FF" />
          <stop offset="0.55" stopColor="#5FD4E6" />
          <stop offset="1" stopColor="#14F195" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill="#0B0B14" />
      <rect x="0.5" y="0.5" width="31" height="31" rx="8.500" stroke={`url(#${id})`} strokeOpacity="0.5" />
      <path d="M6.500 21.500a9.500 9.500 0 0 1 19 0" stroke={`url(#${id})`} strokeWidth="3" strokeLinecap="round" />
      <circle cx="16" cy="21.500" r="3.200" fill={`url(#${id})`} />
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
      style={{ width: size, height: size, fontSize: size * 0.36, background: color ?? `linear-gradient(135deg, hsl(${h} 85% 72%), hsl(${(h + 50) % 360} 85% 62%))` }}
    >
      {symbol.slice(0, 2).toUpperCase()}
    </div>
  );
}
