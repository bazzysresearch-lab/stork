#!/usr/bin/env node
// Copies the compiled contract classes the admin deploy page needs into public/artifacts.
// Run after `scarb build` in ../contracts:  node scripts/export-artifacts.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hash } from "starknet";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, "..", "..", "contracts", "target", "dev");
const out = path.join(here, "..", "public", "artifacts");
fs.mkdirSync(out, { recursive: true });

const manifest = {};
for (const name of ["StorkToken", "StorkLaunchpad", "StorkCurveAnonymizer"]) {
  const sierra = JSON.parse(fs.readFileSync(path.join(src, `stork_${name}.contract_class.json`), "utf8"));
  const casm = JSON.parse(fs.readFileSync(path.join(src, `stork_${name}.compiled_contract_class.json`), "utf8"));
  delete sierra.sierra_program_debug_info;
  fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(sierra));
  manifest[name] = {
    classHash: hash.computeContractClassHash(sierra),
    // Starknet 0.14.1 and later hash compiled classes with Blake2s, earlier versions with Poseidon
    compiledClassHash: hash.computeCompiledClassHash(casm),
    compiledClassHashLegacy: hash.computeCompiledClassHash(casm, "0.13.0"),
  };
}
fs.writeFileSync(path.join(here, "..", "src", "lib", "artifacts.json"), JSON.stringify(manifest, null, 2) + "\n");
fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify(manifest));
// publish the terminal deploy script and network configs next to the classes (see BASE_URL in deploy.mjs)
const pub = path.join(here, "..", "public", "deploy");
fs.mkdirSync(pub, { recursive: true });
fs.copyFileSync(path.join(here, "deploy.mjs"), path.join(pub, "deploy.mjs"));
for (const f of fs.readdirSync(path.join(here, "networks"))) fs.copyFileSync(path.join(here, "networks", f), path.join(pub, f));
console.log(manifest);
