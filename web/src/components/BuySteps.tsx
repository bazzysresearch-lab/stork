"use client";

import { useEffect, useState } from "react";

const STEPS = [
  { title: "Connect Phantom", body: "Your Solana wallet is all you need. No Starknet wallet, no seed phrase." },
  { title: "Pay with SOL", body: "Type an amount and approve. Your SOL crosses to Starknet in seconds." },
  { title: "The coin is yours", body: "It lands in your own account. Sell any time and cash out back to SOL." },
];
const STEP_MS = 2600;

/** What each step looks like, drawn as a tiny piece of the real screen. */
function Scene({ step, on }: { step: number; on: boolean }) {
  if (step === 0) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className={`flex h-10 items-center gap-2 rounded-full px-4 text-sm font-semibold transition-all duration-500 ${on ? "bg-coral text-white" : "border border-line text-muted"}`}>
          <span className={`h-2 w-2 rounded-full ${on ? "bg-white" : "bg-muted"}`} />
          {on ? <span className="num">7xKp…3fQw</span> : "Continue with Phantom"}
          {on && <span aria-hidden="true">✓</span>}
        </div>
      </div>
    );
  }
  if (step === 1) {
    return (
      <div className="flex h-full flex-col justify-center gap-3 px-2">
        <div className="flex items-center justify-between rounded-xl border border-line bg-ink px-3 py-2">
          <span className="num text-base font-bold">{on ? "0.5" : "0.0"}</span>
          <span className="text-xs font-bold text-muted">SOL</span>
        </div>
        <div className="flex items-center gap-2 text-[11px] font-semibold text-muted">
          <span>Solana</span>
          <span className="relative h-1 flex-1 overflow-hidden rounded-full bg-line">
            <span key={on ? "go" : "idle"} className={`absolute inset-y-0 left-0 rounded-full bg-coral ${on ? "buy-steps-cross" : "w-0"}`} />
          </span>
          <span>Starknet</span>
        </div>
      </div>
    );
  }
  return (
    <div className="flex h-full items-center justify-center gap-3">
      <span key={on ? "pop" : "idle"} className={`grid h-11 w-11 place-items-center rounded-2xl bg-coral text-sm font-extrabold text-white ${on ? "buy-steps-pop" : "opacity-30"}`}>CA</span>
      <span className={`transition-opacity duration-500 ${on ? "opacity-100" : "opacity-30"}`}>
        <span className="num block text-base font-bold">+1,204,000</span>
        <span className="block text-xs text-muted">CAT in your account</span>
      </span>
    </div>
  );
}

/** Buying with SOL in three steps, played on a loop. Tap a step to jump to it. */
export function BuySteps() {
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still) return;
    const id = setInterval(() => setActive((a) => (a + 1) % STEPS.length), STEP_MS);
    return () => clearInterval(id);
  }, [paused]);

  return (
    <section aria-label="How to buy with SOL" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <h2 className="text-center text-2xl font-bold">Buy any coin with SOL in 3 steps</h2>
      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        {STEPS.map((s, i) => {
          const on = i === active;
          const done = i < active;
          return (
            <button
              key={s.title}
              type="button"
              onClick={() => setActive(i)}
              aria-current={on ? "step" : undefined}
              className={`card p-5 text-left transition-all duration-500 ${on ? "border-coral shadow-[0_0_0_1px_var(--color-coral),0_18px_50px_-28px_var(--color-coral)]" : "opacity-70"}`}
            >
              <div className="flex items-center gap-3">
                <span className={`num grid h-8 w-8 place-items-center rounded-full text-sm font-bold transition-colors duration-500 ${on || done ? "bg-coral text-white" : "bg-white/[0.06] text-muted"}`}>{done ? "✓" : i + 1}</span>
                <span className="text-lg font-bold" style={{ fontFamily: "var(--font-display)" }}>{s.title}</span>
              </div>
              <div className="mt-4 h-[84px] rounded-xl bg-white/[0.03] p-3">
                <Scene step={i} on={on || done} />
              </div>
              <p className="mt-4 text-sm text-muted">{s.body}</p>
              <span className="mt-4 block h-1 overflow-hidden rounded-full bg-line">
                <span key={`${active}-${paused}`} className={`block h-full rounded-full bg-coral ${on && !paused ? "buy-steps-timer" : done ? "w-full" : "w-0"}`} style={{ animationDuration: `${STEP_MS}ms` }} />
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
