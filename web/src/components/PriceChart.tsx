"use client";

import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  createChart,
  type CandlestickData,
  type HistogramData,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useMemo, useRef, useState } from "react";
import { VIRTUAL_TOKEN_RESERVE } from "@/lib/config";
import { spotPrice } from "@/lib/curve";
import { compact, toNumber } from "@/lib/format";
import type { TokenInfo, Trade } from "@/lib/types";

const FRAMES = [
  { label: "1m", secs: 60 },
  { label: "5m", secs: 300 },
  { label: "15m", secs: 900 },
  { label: "1h", secs: 3600 },
  { label: "4h", secs: 14400 },
  { label: "1D", secs: 86400 },
] as const;

const UP = "#3fcf9a";
const DOWN = "#ff6b7a";
const SUPPLY = 1_000_000_000;

type Candle = CandlestickData<UTCTimestamp> & { volume: number };

/** Buckets trades into candles. Each trade moves the price from the previous close to its own. */
function buildCandles(token: TokenInfo, trades: Trade[], secs: number, scale: number): Candle[] {
  const d = token.quoteMeta.decimals;
  const sorted = [...trades].sort((a, b) => a.timestamp - b.timestamp);
  let last = spotPrice(token.virtualQuote, VIRTUAL_TOKEN_RESERVE, d) * scale;
  const out: Candle[] = [];
  const start = Math.floor(token.launchedAt / secs) * secs;
  out.push({ time: start as UTCTimestamp, open: last, high: last, low: last, close: last, volume: 0 });
  for (const t of sorted) {
    const price = spotPrice(t.quoteReserve, t.tokenReserve, d) * scale;
    const bucket = Math.max(start, Math.floor(t.timestamp / secs) * secs);
    let c = out[out.length - 1];
    if (c.time !== bucket) {
      c = { time: bucket as UTCTimestamp, open: last, high: last, low: last, close: last, volume: 0 };
      out.push(c);
    }
    c.high = Math.max(c.high, price);
    c.low = Math.min(c.low, price);
    c.close = price;
    c.volume += toNumber(t.quoteAmount, d);
    last = price;
  }
  return out;
}

let PREFIX = "";
function fmt(v: number): string {
  return PREFIX + fmtRaw(v);
}
function fmtRaw(v: number): string {
  if (v === 0) return "0";
  if (v >= 1000) return compact(v);
  if (v >= 1) return v.toFixed(4);
  // tiny prices: keep four significant digits
  return v.toPrecision(4).replace(/e-(\d+)$/, (_, e) => `e-${e}`);
}

/** TradingView Lightweight Charts candles of a coin, in USD when the pair's dollar price is known (like pump.fun). */
export function PriceChart({ token, trades, usd = 0 }: { token: TokenInfo; trades: Trade[]; usd?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<(typeof FRAMES)[number]>(FRAMES[0]);
  const [mode, setMode] = useState<"price" | "mcap">("mcap");
  const [hover, setHover] = useState<Candle | null>(null);
  const [cur, setCur] = useState<"usd" | "quote">("usd");
  const inUsd = cur === "usd" && usd > 0;
  const q = token.quoteMeta.symbol;
  PREFIX = inUsd ? "$" : "";

  const candles = useMemo(
    () => buildCandles(token, trades, frame.secs, (mode === "mcap" ? SUPPLY : 1) * (inUsd ? usd : 1)),
    [token, trades, frame, mode, inUsd, usd],
  );
  const shown = hover ?? candles[candles.length - 1];
  const change = shown ? ((shown.close - shown.open) / (shown.open || 1)) * 100 : 0;

  useEffect(() => {
    if (!ref.current) return;
    const chart = createChart(ref.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "#9a9ab0",
        fontFamily: "JetBrains Mono Variable, monospace",
        fontSize: 11,
        attributionLogo: true,
      },
      grid: { vertLines: { color: "rgba(255,255,255,0.04)" }, horzLines: { color: "rgba(255,255,255,0.04)" } },
      rightPriceScale: { borderColor: "#26263a", scaleMargins: { top: 0.08, bottom: 0.24 } },
      timeScale: { borderColor: "#26263a", timeVisible: frame.secs < 86400, secondsVisible: false, rightOffset: 4, barSpacing: 9 },
      crosshair: {
        mode: CrosshairMode.Normal,
        horzLine: { color: "#4a4a6a", labelBackgroundColor: "#28286e" },
        vertLine: { color: "#4a4a6a", labelBackgroundColor: "#28286e" },
      },
      localization: { priceFormatter: fmt },
    });
    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: UP,
      downColor: DOWN,
      borderUpColor: UP,
      borderDownColor: DOWN,
      wickUpColor: UP,
      wickDownColor: DOWN,
      priceFormat: { type: "custom", formatter: fmt, minMove: 1e-12 },
    });
    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceScaleId: "volume",
      priceFormat: { type: "volume" },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale("volume").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });

    candleSeries.setData(candles);
    volumeSeries.setData(
      candles.map<HistogramData<UTCTimestamp>>((c) => ({
        time: c.time,
        value: c.volume,
        color: c.close >= c.open ? "rgba(63,207,154,0.45)" : "rgba(255,107,122,0.45)",
      })),
    );
    if (candles.length > 120) chart.timeScale().setVisibleLogicalRange({ from: candles.length - 120, to: candles.length + 4 });
    else chart.timeScale().fitContent();

    const byTime = new Map(candles.map((c) => [c.time as number, c]));
    chart.subscribeCrosshairMove((p) => {
      setHover(typeof p.time === "number" ? (byTime.get(p.time) ?? null) : null);
    });
    return () => chart.remove();
  }, [candles, frame, inUsd]);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pb-3">
        <div className="flex gap-1">
          {FRAMES.map((f) => (
            <button key={f.label} className="chip" aria-pressed={f === frame} onClick={() => setFrame(f)}>
              {f.label}
            </button>
          ))}
        </div>
        <div className="flex gap-1">
          <button className="chip" aria-pressed={mode === "mcap"} onClick={() => setMode("mcap")}>
            Market cap
          </button>
          <button className="chip" aria-pressed={mode === "price"} onClick={() => setMode("price")}>
            Price
          </button>
        </div>
        {usd > 0 && (
          <div className="flex gap-1">
            <button className="chip" aria-pressed={inUsd} onClick={() => setCur("usd")}>USD</button>
            <button className="chip" aria-pressed={!inUsd} onClick={() => setCur("quote")}>{q}</button>
          </div>
        )}
        {shown && (
          <p className="num ml-auto flex flex-wrap gap-x-3 text-xs text-muted">
            <span>O <b className="font-medium text-white">{fmt(shown.open)}</b></span>
            <span>H <b className="font-medium text-white">{fmt(shown.high)}</b></span>
            <span>L <b className="font-medium text-white">{fmt(shown.low)}</b></span>
            <span>C <b className="font-medium text-white">{fmt(shown.close)}</b></span>
            <span className={change >= 0 ? "text-up" : "text-down"}>
              {change >= 0 ? "+" : ""}
              {change.toFixed(2)}%
            </span>
            <span>Vol <b className="font-medium text-white">{inUsd ? `$${compact(shown.volume * usd)}` : `${compact(shown.volume)} ${q}`}</b></span>
          </p>
        )}
      </div>
      <div
        ref={ref}
        className="h-[420px] w-full"
        role="img"
        aria-label={`${mode === "mcap" ? "Market cap" : "Price"} candlestick chart for ${token.symbol} in ${inUsd ? "USD" : q}`}
      />
    </div>
  );
}
