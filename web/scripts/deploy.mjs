#!/usr/bin/env node
// Deploys Stork to a Starknet network from a local deployer key.
//
//   node scripts/deploy.mjs address   create (or load) the deployer key and print its address
//   node scripts/deploy.mjs deploy    deploy the account, declare classes, deploy and configure
//
// Env: NETWORK (default sepolia), RPC_URL, KEY_FILE, ARTIFACTS_DIR, OUT_FILE,
//      OWNER / TREASURY (optional; default to the deployer),
//      BASE_URL (optional): a deployed Stork site to fetch the network config and compiled
//      classes from, so the script runs without the repository or a contracts build.
// The private key lives only in KEY_FILE (mode 600) and is never printed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Account, CallData, RpcProvider, cairo, compareVersions, ec, hash, json } from "starknet";

const here = path.dirname(fileURLToPath(import.meta.url));
const network = process.env.NETWORK ?? "sepolia";
const baseUrl = process.env.BASE_URL?.replace(/\/$/, "");
async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} failed (${res.status})`);
  return json.parse(await res.text());
}
const cfg = baseUrl
  ? await fetchJson(`${baseUrl}/deploy/${network}.json`)
  : JSON.parse(fs.readFileSync(path.join(here, "networks", `${network}.json`), "utf8"));
const rpcUrl = process.env.RPC_URL ?? cfg.rpcUrl;
const keyFile = process.env.KEY_FILE ?? path.join(os.homedir(), ".stork", `deployer-${network}.json`);
const artifacts = process.env.ARTIFACTS_DIR ?? path.join(here, "..", "..", "contracts", "target", "dev");
const outFile =
  process.env.OUT_FILE ??
  (baseUrl ? path.join(process.cwd(), `stork-${network}.json`) : path.join(here, "..", "..", "deployments", `${network}.json`));

const provider = new RpcProvider({ nodeUrl: rpcUrl });
const log = (...a) => console.log(...a);

function loadKey() {
  if (fs.existsSync(keyFile)) return JSON.parse(fs.readFileSync(keyFile, "utf8"));
  const privateKey = "0x" + Buffer.from(ec.starkCurve.utils.randomPrivateKey()).toString("hex");
  const publicKey = ec.starkCurve.getStarkKey(privateKey);
  const address = hash.calculateContractAddressFromHash(
    publicKey,
    cfg.accountClassHash,
    CallData.compile({ public_key: publicKey }),
    0,
  );
  fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile, JSON.stringify({ privateKey, publicKey, address }), { mode: 0o600 });
  return { privateKey, publicKey, address };
}

async function balanceOf(token, owner) {
  const r = await provider.callContract({
    contractAddress: token,
    entrypoint: "balance_of",
    calldata: [owner],
  });
  return BigInt(r[0]) + (BigInt(r[1]) << 128n);
}

async function isDeployed(address) {
  try {
    await provider.getClassHashAt(address);
    return true;
  } catch {
    return false;
  }
}

function readState() {
  return fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : {};
}
function writeState(s) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(s, null, 2) + "\n");
}

/** Declare payload: Sierra class plus compiled class hash (Blake2s from Starknet 0.14.1, Poseidon before). */
async function artifact(name) {
  if (baseUrl) {
    const manifest = await fetchJson(`${baseUrl}/artifacts/manifest.json`);
    const block = await provider.getBlock("latest");
    const legacy = compareVersions(block.starknet_version ?? "0.14.1", "0.14.1") < 0;
    const m = manifest[name];
    return {
      contract: await fetchJson(`${baseUrl}/artifacts/${name}.json`),
      classHash: m.classHash,
      compiledClassHash: legacy ? m.compiledClassHashLegacy : m.compiledClassHash,
    };
  }
  const read = (suffix) =>
    json.parse(fs.readFileSync(path.join(artifacts, `stork_${name}.${suffix}.json`), "utf8"));
  return { contract: read("contract_class"), casm: read("compiled_contract_class") };
}

async function cmdAddress() {
  const key = loadKey();
  const feeToken = cfg.creationFee.token;
  log(`network:   ${network} (${await provider.getChainId()})`);
  log(`deployer:  ${key.address}`);
  log(`deployed:  ${await isDeployed(key.address)}`);
  log(`STRK:      ${Number((await balanceOf(feeToken, key.address)) / 10n ** 14n) / 1e4}`);
}

async function cmdDeploy() {
  const key = loadKey();
  const account = new Account({ provider, address: key.address, signer: key.privateKey });
  const owner = process.env.OWNER ?? key.address;
  const treasury = process.env.TREASURY ?? owner;
  const state = readState();
  const save = (patch) => writeState(Object.assign(state, patch));
  save({ network, deployer: key.address });

  if (!(await isDeployed(key.address))) {
    log("deploying deployer account…");
    const { transaction_hash } = await account.deployAccount({
      classHash: cfg.accountClassHash,
      constructorCalldata: CallData.compile({ public_key: key.publicKey }),
      addressSalt: key.publicKey,
    });
    await provider.waitForTransaction(transaction_hash);
    log(`  account deployed (${transaction_hash})`);
  }

  const classes = {};
  for (const name of ["StorkToken", "StorkLaunchpad", "StorkCurveAnonymizer"]) {
    log(`declaring ${name}…`);
    // Public RPCs often fail fee estimation for declares, so give fixed limits
    // (3x current prices) instead of estimating.
    const blk = await provider.getBlock("latest");
    const p = (g) => BigInt(g?.price_in_fri ?? 0) * 3n;
    const resourceBounds = {
      l1_gas: { max_amount: 0n, max_price_per_unit: p(blk.l1_gas_price) },
      l2_gas: { max_amount: 4_000_000_000n, max_price_per_unit: p(blk.l2_gas_price) },
      l1_data_gas: { max_amount: 0x10000n, max_price_per_unit: p(blk.l1_data_gas_price) },
    };
    const res = await account.declareIfNot(await artifact(name), { resourceBounds, tip: 0n });
    if (res.transaction_hash) await provider.waitForTransaction(res.transaction_hash);
    classes[name] = res.class_hash;
    log(`  ${res.class_hash}${res.transaction_hash ? "" : " (already declared)"}`);
  }
  save({ classes });

  if (!state.launchpad) {
    log("deploying StorkLaunchpad…");
    const startBlock = await provider.getBlockNumber();
    const res = await account.deployContract({
      classHash: classes.StorkLaunchpad,
      constructorCalldata: CallData.compile({
        owner: key.address, // deployer configures first, ownership moves at the end
        treasury,
        token_class_hash: classes.StorkToken,
        ekubo_core: cfg.ekuboCore,
        creation_fee_token: cfg.creationFee.token,
        creation_fee_amount: cairo.uint256(cfg.creationFee.amount),
      }),
    });
    await provider.waitForTransaction(res.transaction_hash);
    save({ launchpad: res.contract_address, deployBlock: startBlock });
    log(`  ${res.contract_address}`);
  }

  if (!state.anonymizer) {
    log("deploying StorkCurveAnonymizer…");
    const res = await account.deployContract({
      classHash: classes.StorkCurveAnonymizer,
      constructorCalldata: CallData.compile({ launchpad: state.launchpad }),
    });
    await provider.waitForTransaction(res.transaction_hash);
    save({ anonymizer: res.contract_address });
    log(`  ${res.contract_address}`);
  }

  if (!state.configured) {
    log("configuring quote tokens and protected trading…");
    const calls = cfg.quoteTokens.map((q) => ({
      contractAddress: state.launchpad,
      entrypoint: "set_quote_config",
      calldata: CallData.compile({
        quote: q.address,
        enabled: true,
        virtual_quote_reserve: cairo.uint256(q.virtualQuoteReserve),
      }),
    }));
    if (cfg.privacyPool) {
      calls.push({
        contractAddress: state.launchpad,
        entrypoint: "set_transfer_allowed",
        calldata: CallData.compile({ account: cfg.privacyPool, allowed: true }),
      });
    }
    const { transaction_hash } = await account.execute(calls);
    await provider.waitForTransaction(transaction_hash);
    save({ configured: true, quoteTokens: cfg.quoteTokens.map((q) => q.symbol) });
  }

  if (BigInt(owner) !== BigInt(key.address) && state.owner !== owner) {
    log(`transferring ownership to ${owner}…`);
    const { transaction_hash } = await account.execute({
      contractAddress: state.launchpad,
      entrypoint: "transfer_ownership",
      calldata: [owner],
    });
    await provider.waitForTransaction(transaction_hash);
  }
  save({ owner, treasury });

  log("\ndone. Site env:");
  log(`NEXT_PUBLIC_NETWORK=${network}`);
  log(`NEXT_PUBLIC_LAUNCHPAD_ADDRESS=${state.launchpad}`);
  log(`NEXT_PUBLIC_ANONYMIZER_ADDRESS=${state.anonymizer}`);
  log(`NEXT_PUBLIC_DEPLOY_BLOCK=${state.deployBlock}`);
}

const cmd = process.argv[2];
const run = { address: cmdAddress, deploy: cmdDeploy }[cmd];
if (!run) {
  console.error("usage: deploy.mjs <address|deploy>");
  process.exit(2);
}
run().catch((e) => {
  console.error(e?.message ?? e);
  process.exit(1);
});
