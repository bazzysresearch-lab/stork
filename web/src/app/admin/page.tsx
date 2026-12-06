"use client";

import { useEffect, useState } from "react";
import { CallData, cairo, compareVersions, defaultDeployer, stark } from "starknet";
import sepolia from "../../../scripts/networks/sepolia.json";
import { useWallet } from "@/components/Wallet";
import artifacts from "@/lib/artifacts.json";
import { provider } from "@/lib/chain";
import { EXPLORER, LAUNCHPAD_ADDRESS, NETWORK } from "@/lib/config";

type ClassName = keyof typeof artifacts;
type StepId = ClassName | "deploy";
type StepState = "todo" | "running" | "done" | "skipped";
type Result = { launchpad: string; anonymizer: string; deployBlock: number; owner: string };

const CLASSES: ClassName[] = ["StorkToken", "StorkLaunchpad", "StorkCurveAnonymizer"];
const STEPS: { id: StepId; title: string; detail: string }[] = [
  { id: "StorkToken", title: "Register the coin contract", detail: "The code every launched coin runs on." },
  { id: "StorkLaunchpad", title: "Register the launchpad contract", detail: "Bonding curve, fees and the move to Ekubo." },
  { id: "StorkCurveAnonymizer", title: "Register the protected-trading helper", detail: "Lets shielded balances trade on the curve." },
  { id: "deploy", title: "Deploy and configure", detail: "Creates the launchpad with you as owner, turns on the quote tokens and protected trading." },
];
const NETWORKS: Partial<Record<typeof NETWORK, typeof sepolia>> = { sepolia };
const STORAGE_KEY = `stork.deploy.${NETWORK}`;

export default function AdminPage() {
  const { account, address, wallet, open } = useWallet();
  const cfg = NETWORKS[NETWORK];
  const [steps, setSteps] = useState<Record<string, StepState>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) setResult(JSON.parse(saved) as Result);
    } catch {
      /* ignore */
    }
  }, []);

  const mark = (id: StepId, s: StepState) => setSteps((prev) => ({ ...prev, [id]: s }));

  async function run() {
    if (!account || !address || !wallet) return open();
    if (!cfg) return;
    setBusy(true);
    setError(null);
    let current: StepId = "StorkToken";
    try {
      const [walletChain, siteChain] = await Promise.all([wallet.request({ type: "wallet_requestChainId" }), provider.getChainId()]);
      if (BigInt(walletChain as string) !== BigInt(siteChain)) {
        throw new Error(`Your wallet is on a different network. Switch it to Starknet ${NETWORK === "mainnet" ? "Mainnet" : "Sepolia"} and try again.`);
      }
      const block = await provider.getBlock("latest");
      const version = (block as { starknet_version?: string }).starknet_version ?? "0.14.1";
      const legacyHash = compareVersions(version, "0.14.1") < 0;

      for (const name of CLASSES) {
        current = name;
        mark(name, "running");
        const { classHash, compiledClassHash, compiledClassHashLegacy } = artifacts[name];
        const declared = await provider.getClassByHash(classHash).then(() => true, () => false);
        if (declared) {
          mark(name, "skipped");
          continue;
        }
        const res = await fetch(`/artifacts/${name}.json`);
        if (!res.ok) throw new Error(`Could not load ${name} (${res.status})`);
        const contract = await res.json();
        const tx = await account.declare({
          contract,
          classHash,
          compiledClassHash: legacyHash ? compiledClassHashLegacy : compiledClassHash,
        });
        await provider.waitForTransaction(tx.transaction_hash);
        mark(name, "done");
      }

      current = "deploy";
      mark("deploy", "running");
      const deployBlock = await provider.getBlockNumber();
      const lp = defaultDeployer.buildDeployerCall(
        {
          classHash: artifacts.StorkLaunchpad.classHash,
          salt: stark.randomAddress(),
          unique: false,
          constructorCalldata: CallData.compile({
            owner: address,
            treasury: address,
            token_class_hash: artifacts.StorkToken.classHash,
            ekubo_core: cfg.ekuboCore,
            creation_fee_token: cfg.creationFee.token,
            creation_fee_amount: cairo.uint256(cfg.creationFee.amount),
          }),
        },
        address,
      );
      const launchpad = lp.addresses[0];
      const anon = defaultDeployer.buildDeployerCall(
        {
          classHash: artifacts.StorkCurveAnonymizer.classHash,
          salt: stark.randomAddress(),
          unique: false,
          constructorCalldata: CallData.compile({ launchpad }),
        },
        address,
      );
      const calls = [
        ...lp.calls,
        ...anon.calls,
        ...cfg.quoteTokens.map((q) => ({
          contractAddress: launchpad,
          entrypoint: "set_quote_config",
          calldata: CallData.compile({ quote: q.address, enabled: true, virtual_quote_reserve: cairo.uint256(q.virtualQuoteReserve) }),
        })),
        {
          contractAddress: launchpad,
          entrypoint: "set_transfer_allowed",
          calldata: CallData.compile({ account: cfg.privacyPool, allowed: true }),
        },
      ];
      const tx = await account.execute(calls);
      await provider.waitForTransaction(tx.transaction_hash);
      const done: Result = { launchpad, anonymizer: anon.addresses[0], deployBlock, owner: address };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(done));
      setResult(done);
      mark("deploy", "done");
    } catch (e) {
      mark(current, "todo");
      const msg = e instanceof Error ? e.message : String(e);
      setError(/reject|abort|cancel/i.test(msg) ? "You cancelled the request in your wallet. Press the button to continue where you left off." : msg);
    } finally {
      setBusy(false);
    }
  }

  const env = result
    ? [`NEXT_PUBLIC_NETWORK=${NETWORK}`, `NEXT_PUBLIC_LAUNCHPAD_ADDRESS=${result.launchpad}`, `NEXT_PUBLIC_ANONYMIZER_ADDRESS=${result.anonymizer}`, `NEXT_PUBLIC_DEPLOY_BLOCK=${result.deployBlock}`].join("\n")
    : "";

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="hero-title text-4xl">Deploy Stork</h1>
      <p className="mt-2 text-muted">
        Puts the Stork contracts on Starknet {NETWORK === "mainnet" ? "Mainnet" : "Sepolia testnet"} from your own wallet. The wallet you connect becomes the owner and receives the treasury fees. Your wallet asks you to approve four times.
      </p>

      {!cfg ? (
        <div className="card mt-6 p-6 text-sm text-muted">Mainnet settings are not filled in yet. Deploy on Sepolia first.</div>
      ) : (
        <>
          {LAUNCHPAD_ADDRESS && (
            <div className="card mt-6 p-4 text-sm text-muted">
              This site already points at a launchpad ({LAUNCHPAD_ADDRESS.slice(0, 10)}…). Deploying again creates a second, separate one.
            </div>
          )}
          <ol className="card mt-6 divide-y divide-line/60">
            {STEPS.map((s, i) => {
              const st = steps[s.id] ?? (result ? "done" : "todo");
              return (
                <li key={s.id} className="flex items-center gap-4 p-4">
                  <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-sm font-bold ${st === "done" || st === "skipped" ? "bg-up/20 text-up" : st === "running" ? "bg-coral/20 text-coral" : "bg-white/5 text-muted"}`}>
                    {st === "done" || st === "skipped" ? "✓" : i + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{s.title}</p>
                    <p className="text-sm text-muted">{s.detail}</p>
                  </div>
                  <span className="text-xs text-muted">
                    {st === "running" ? "Waiting…" : st === "skipped" ? "Already there" : st === "done" ? "Done" : ""}
                  </span>
                </li>
              );
            })}
          </ol>

          {error && (
            <p className="mt-4 break-words rounded-xl border border-down/40 bg-down/10 p-3 text-sm text-down" role="alert">
              {error}
            </p>
          )}

          <button className="btn btn-primary mt-6 w-full" disabled={busy} onClick={run}>
            {!address ? "Connect wallet" : busy ? "Working, check your wallet…" : result ? "Deploy again" : "Deploy"}
          </button>
          <p className="mt-2 text-center text-xs text-muted">
            You need a little {NETWORK === "mainnet" ? "STRK" : "test STRK"} for network fees.
            {NETWORK !== "mainnet" && (
              <>
                {" "}
                <a className="underline" href="https://starknet-faucet.vercel.app/" target="_blank" rel="noreferrer">
                  Get some from the faucet
                </a>
                .
              </>
            )}
          </p>

          {result && (
            <div className="card mt-8 p-5">
              <p className="font-semibold">Deployed</p>
              <p className="mt-1 text-sm text-muted">
                Launchpad:{" "}
                <a className="underline" href={`${EXPLORER}/contract/${result.launchpad}`} target="_blank" rel="noreferrer">
                  {result.launchpad.slice(0, 12)}…{result.launchpad.slice(-6)}
                </a>
              </p>
              <p className="mt-3 text-sm text-muted">Copy these settings and send them back so the site can be pointed at your launchpad:</p>
              <pre className="num mt-2 overflow-x-auto rounded-xl bg-black/40 p-3 text-xs">{env}</pre>
              <button
                className="btn btn-ghost mt-3"
                onClick={() => {
                  void navigator.clipboard.writeText(env);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }}
              >
                {copied ? "Copied" : "Copy settings"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
