export function StorkMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <circle cx="16" cy="16" r="16" fill="#0C0C4F" />
      <path d="M7 20c3.5-7.5 9-10.5 15-9.5-3 .8-4.6 2.4-5.2 4.6 2.6-.6 5.2-.2 7.2 1.2-5.2-.4-9.6 1.8-12.5 6.2" fill="#fff" />
      <path d="M22 10.500l5-1.5-4 3.400z" fill="#EC796B" />
      <circle cx="20.3" cy="11.2" r=".9" fill="#0C0C4F" />
      <path d="M11.5 22.500v4M14 22v4.5" stroke="#EC796B" strokeWidth="1.3" strokeLinecap="round" />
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
