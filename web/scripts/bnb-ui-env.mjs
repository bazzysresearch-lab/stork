// Writes web/.env.local for the BNB UI test (Sepolia launcher + local chain 97). Keys are copied from files, never printed.
// Usage (from web/): node scripts/bnb-ui-env.mjs <folder with launcher-sepolia.json and launcher-sol-devnet.json> [rpc] [state dir]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.argv[2];
const rpc = process.argv[3] || "http://127.0.0.1:8545";
const state = process.argv[4] || join(dir, "state-bnb-ui");
const j = (f) => JSON.parse(readFileSync(join(dir, f), "utf8").replace(/^﻿/, ""));
const s = j("launcher-sepolia.json");
const lines = {
  NEXT_PUBLIC_NETWORK: "sepolia",
  NEXT_PUBLIC_LAUNCHPAD_ADDRESS: "0x0631a9a2643e701a920b98c008d0b9fd6630c9b3c0d64ead7ef124e76f88d09d",
  NEXT_PUBLIC_DEPLOY_BLOCK: "19237113",
  LAUNCHER_ENABLED: "1",
  LAUNCHER_BNB: "1",
  LAUNCHER_BSC_RPC: rpc,
  LAUNCHER_STARK_ADDRESS: s.address,
  LAUNCHER_STARK_KEY: s.starkKey,
  LAUNCHER_SOL_SECRET: JSON.stringify(j("launcher-sol-devnet.json")),
  LAUNCHER_ORDER_SECRET: "bnb-ui-" + Date.now(),
  LAUNCHER_STATE_DIR: state,
};
writeFileSync(".env.local", Object.entries(lines).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join("\n") + "\n");
console.log("wrote .env.local with", Object.keys(lines).join(", "));
