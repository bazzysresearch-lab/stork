#!/usr/bin/env node
// Sets up $SOLARK on Starknet and the $SOLARK pair on the launchpad. Runs on the PC that holds the
// launchpad owner key (the deployer). Nothing here declares a class: the token reuses the
// StorkToken class that is already on chain.
//
//   node solark-token.mjs status                  what exists, balances, the pair's settings
//   node solark-token.mjs deploy                  deploy the Starknet $SOLARK token (1B supply to the
//                                                 deployer, which is the cold holder) and open transfers
//   node solark-token.mjs float <whole SOLARK>    send that much from the cold holder to the launcher float
//   node solark-token.mjs pair [--live]           price the pair like the STRK pair and add it to the launchpad
//
// Env: NETWORK (sepolia|mainnet), RPC_URL, KEY_FILE (deployer key json: privateKey, address),
//      LAUNCHPAD, LAUNCHER (launcher Starknet address), STATE_FILE (default ./solark-token-<network>.json),
//      SOLARK_TEST_PER_SOL (testnet: whole $SOLARK per SOL, default 2,000,000).
// The private key is read from KEY_FILE and never printed.
import fs from "node:fs";
import path from "node:path";
import { Account, CallData, RpcProvider, byteArray, cairo } from "starknet";

const network = process.env.NETWORK ?? "sepolia";
const rpcUrl = process.env.RPC_URL ?? `https://api.zan.top/public/starknet-${network}/rpc/v0_10`;
const keyFile = process.env.KEY_FILE;
const launchpad = process.env.LAUNCHPAD;
const launcher = process.env.LAUNCHER;
const stateFile = process.env.STATE_FILE ?? path.join(process.cwd(), `solark-token-${network}.json`);
const STORK_TOKEN_CLASS = "0x78ffc9866fcbcf5872216984acf79a2bb119cb176d910c0bc30a0622fe632af";
const STRK = "0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const SOL_STARKNET = "0x1e70aedffd376afe33cebdf51ed5365131dccb2a5b2cb36d02b785442912b9b";
const SOLARK_MINT = process.env.SOLARK_MINT ?? "AvBWpzKwfxkEuz8BZa8eGkE9EEZYGCEWfiKn4aoGpump";
const SUPPLY = 1_000_000_000n * 10n ** 18n;
const E18 = 10n ** 18n;

if (!keyFile || !fs.existsSync(keyFile)) throw new Error("Set KEY_FILE to the deployer key json");
if (!launchpad) throw new Error("Set LAUNCHPAD");
const key = JSON.parse(fs.readFileSync(keyFile, "utf8"));
const provider = new RpcProvider({ nodeUrl: rpcUrl });
const owner = new Account({ provider, address: key.address, signer: key.privateKey });
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : {};
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n");
const log = (...a) => console.log(...a);
const fmt = (v) => (Number(v / 10n ** 14n) / 1e4).toLocaleString("en-US");

async function u256(contractAddress, entrypoint, calldata = []) {
  const r = await provider.callContract({ contractAddress, entrypoint, calldata });
  return BigInt(r[0]) + (BigInt(r[1] ?? 0) << 128n);
}
async function send(calls, what) {
  log("sending:", what);
  const { transaction_hash } = await owner.execute(calls);
  log("  tx", transaction_hash);
  const r = await provider.waitForTransaction(transaction_hash);
  if (r.execution_status === "REVERTED") throw new Error(`${what} reverted: ${r.revert_reason}`);
  return { hash: transaction_hash, receipt: r };
}

async function status() {
  log("network", network, "launchpad", launchpad, "owner/cold holder", key.address);
  if (!state.token) return log("Starknet $SOLARK: not deployed yet (run deploy)");
  const [supply, cold, float] = await Promise.all([u256(state.token, "total_supply"), u256(state.token, "balance_of", [key.address]), launcher ? u256(state.token, "balance_of", [launcher]) : 0n]);
  log("token", state.token);
  log("supply", fmt(supply), "cold", fmt(cold), "launcher float", fmt(float), "circulating", fmt(supply - cold - float));
  const q = await provider.callContract({ contractAddress: launchpad, entrypoint: "get_quote_config", calldata: [state.token] });
  log("pair on launchpad: enabled", BigInt(q[0]) === 1n, "virtual reserve", fmt(BigInt(q[1]) + (BigInt(q[2] ?? 0) << 128n)), "$SOLARK");
}

async function deploy() {
  if (state.token) return log("already deployed:", state.token);
  // StorkToken(name, symbol, total_supply, launchpad): all supply goes to `launchpad`, which is the
  // only address allowed to open transfers. Here that is the cold holder, which opens them at once.
  const salt = "0x" + Date.now().toString(16);
  const constructorCalldata = CallData.compile({ name: byteArray.byteArrayFromString("Solark"), symbol: byteArray.byteArrayFromString("SOLARK"), total_supply: cairo.uint256(SUPPLY), launchpad: key.address });
  log("deploying StorkToken class", STORK_TOKEN_CLASS);
  const d = await owner.deployContract({ classHash: STORK_TOKEN_CLASS, constructorCalldata, salt, unique: true });
  await provider.waitForTransaction(d.transaction_hash);
  state.token = d.contract_address;
  state.deployTx = d.transaction_hash;
  save();
  log("token", state.token);
  await send([{ contractAddress: state.token, entrypoint: "mark_graduated", calldata: [] }], "open transfers (mark_graduated)");
  log("done. Put NEXT_PUBLIC_SOLARK_TOKEN =", state.token, "and SOLARK_COLD_HOLDER =", key.address, "in Vercel.");
}

async function float(amountWhole) {
  if (!state.token || !launcher) throw new Error("deploy first and set LAUNCHER");
  const amount = BigInt(amountWhole) * E18;
  await send([{ contractAddress: state.token, entrypoint: "transfer", calldata: CallData.compile({ recipient: launcher, amount: cairo.uint256(amount) }) }], `send ${amountWhole} $SOLARK to the launcher float`);
}

/** Whole $SOLARK per 1 STRK right now: STRK -> SOL on AVNU, SOL -> $SOLARK on Jupiter. */
async function solarkPerStrk() {
  const q = new URLSearchParams({ sellTokenAddress: STRK, buyTokenAddress: SOL_STARKNET, sellAmount: "0x" + (100n * E18).toString(16) });
  const a = await (await fetch(`https://starknet.api.avnu.fi/swap/v2/quotes?${q}`)).json();
  const lamportsPer100 = BigInt(a[0].buyAmount);
  if (network !== "mainnet") return (Number(lamportsPer100) / 100 / 1e9) * Number(process.env.SOLARK_TEST_PER_SOL ?? 2_000_000);
  const j = await (await fetch(`https://lite-api.jup.ag/swap/v1/quote?inputMint=So11111111111111111111111111111111111111112&outputMint=${SOLARK_MINT}&amount=${lamportsPer100}&slippageBps=100`)).json();
  return Number(j.outAmount) / 1e6 / 100;
}

async function pair(live) {
  if (!state.token) throw new Error("deploy first");
  const q = await provider.callContract({ contractAddress: launchpad, entrypoint: "get_quote_config", calldata: [STRK] });
  const strkVirtual = BigInt(q[1]) + (BigInt(q[2] ?? 0) << 128n);
  const rate = await solarkPerStrk();
  const virtual = (strkVirtual * BigInt(Math.round(rate * 1e6))) / 1_000_000n;
  log("STRK pair virtual reserve", fmt(strkVirtual), "STRK; 1 STRK =", rate.toFixed(2), "$SOLARK");
  log("=> $SOLARK pair virtual reserve", fmt(virtual), "$SOLARK (same starting market cap in dollars)");
  if (!live) return log("dry run. Add --live to set it on the launchpad.");
  await send([{ contractAddress: launchpad, entrypoint: "set_quote_config", calldata: CallData.compile({ quote: state.token, enabled: true, virtual_quote_reserve: cairo.uint256(virtual) }) }], "add the $SOLARK pair");
  state.pairVirtual = virtual.toString();
  save();
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "status") await status();
else if (cmd === "deploy") await deploy();
else if (cmd === "float") await float(arg);
else if (cmd === "pair") await pair(process.argv.includes("--live"));
else log("usage: status | deploy | float <whole SOLARK> | pair [--live]");
