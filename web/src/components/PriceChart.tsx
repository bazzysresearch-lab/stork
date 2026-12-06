"use client";

import { AreaSeries, ColorType, createChart, type UTCTimestamp } from "lightweight-charts";
import { useEffect, useRef } from "react";
import { spotPrice } from "@/lib/curve";
import type { TokenInfo, Trade } from "@/lib/types";

export function PriceChart({ token, trades }: { token: TokenInfo; trades: Trade[] }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ref.current) return;
    const chart = createChart(ref.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#9a9ab0", fontFamily: "JetBrains Mono Variable, monospace", attributionLogo: false },
      grid: { vertLines: { color: "rgba(255,255,255,0.04)" }, horzLines: { color: "rgba(255,255,255,0.04)" } },
      rightPriceScale: { borderColor: "#26263a" },
      timeScale: { borderColor: "#26263a", timeVisible: true, secondsVisible: false },
      crosshair: { horzLine: { color: "#4a4a6a" }, vertLine: { color: "#4a4a6a" } },
    });
    const series = chart.addSeries(AreaSeries, {
      lineColor: "#ec796b",
      topColor: "rgba(236,121,107,0.35)",
      bottomColor: "rgba(236,121,107,0)",
      lineWidth: 2,
      priceFormat: { type: "price", precision: 10, minMove: 0.0000000001 },
    });
    const d = token.quoteMeta.decimals;
    const points = new Map<number, number>();
    points.set(token.launchedAt, spotPrice(token.virtualQuote, 1_073_000_000n * 10n ** 18n, d));
    for (const t of trades) points.set(Math.max(t.timestamp, token.launchedAt + 1), spotPrice(t.quoteReserve, t.tokenReserve, d));
    const data = [...points.entries()].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time: time as UTCTimestamp, value }));
    series.setData(data);
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [token, trades]);

  return <div ref={ref} className="h-[340px] w-full" role="img" aria-label={`Price chart for ${token.symbol} in ${token.quoteMeta.symbol}`} />;
}
