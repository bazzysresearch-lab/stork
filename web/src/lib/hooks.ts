"use client";

import { useCallback, useEffect, useState } from "react";

/** Minimal async loader with reload and optional polling. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[], pollMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let alive = true;
    fn()
      .then((d) => {
        if (alive) {
          setData(d);
          setError(null);
        }
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : "Failed to load"))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  useEffect(() => {
    if (!pollMs) return;
    const id = setInterval(reload, pollMs);
    return () => clearInterval(id);
  }, [pollMs, reload]);

  return { data, error, loading, reload };
}

let usdCache: Record<string, number> | null = null;
let usdAt = 0;
let usdPending: Promise<Record<string, number>> | null = null;

function loadUsd(): Promise<Record<string, number>> {
  if (usdCache && Date.now() - usdAt < 60_000) return Promise.resolve(usdCache);
  usdPending ??= fetch("/api/prices")
    .then((r) => (r.ok ? r.json() : {}))
    .then((j: Record<string, number>) => {
      usdCache = j;
      usdAt = Date.now();
      return j;
    })
    .catch(() => usdCache ?? {})
    .finally(() => {
      usdPending = null;
    });
  return usdPending;
}

/** USD price per pair-token symbol; empty until loaded or when the feed is down. */
export function useUsdPrices(): Record<string, number> {
  const [p, setP] = useState<Record<string, number>>(usdCache ?? {});
  useEffect(() => {
    let alive = true;
    const run = () => loadUsd().then((j) => alive && setP(j));
    run();
    const id = setInterval(run, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  return p;
}
