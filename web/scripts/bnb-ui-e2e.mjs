// Browser test of "Deploy with BNB" through the real site UI, with a stand-in EVM wallet.
// Runs against a local `next dev` on Starknet Sepolia + a local chain 97 (ganache). The wallet in
// the page is a small EIP-1193/EIP-6963 provider whose calls are answered here in Node by a fresh
// viem account, funded from ganache's first test account. Nothing touches mainnet.
//
// Usage (from web/): node scripts/bnb-ui-e2e.mjs [site=http://localhost:3123] [rpc=http://127.0.0.1:8545] [out dir=.]
import { chromium } from "playwright";
import { createPublicClient, createWalletClient, http, parseEther, toHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const SITE = process.argv[2] || "http://localhost:3123";
const RPC = process.argv[3] || "http://127.0.0.1:8545";
const OUT = process.argv[4] || ".";
const chain = { id: 97, name: "local97", nativeCurrency: { name: "tBNB", symbol: "tBNB", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC) });
const faucet = createWalletClient({ account: privateKeyToAccount("0x4f3edf983ac636a65a842ce7c78d9aa706d3b113bce9c46f30d7d21715b23b1d"), chain, transport: http(RPC) });
const user = privateKeyToAccount(generatePrivateKey());
const wallet = createWalletClient({ account: user, chain, transport: http(RPC) });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const results = {};
const check = (k, ok) => { results[k] = ok ? "PASS" : "FAIL"; log(k, results[k]); };

await pub.waitForTransactionReceipt({ hash: await faucet.sendTransaction({ to: user.address, value: parseEther("1") }) });
log("test wallet", user.address, "funded 1 tBNB");

const calls = [];
async function answer(method, params) {
  calls.push(method);
  switch (method) {
    case "eth_requestAccounts":
    case "eth_accounts":
      return [user.address];
    case "eth_chainId":
      return toHex(97);
    case "wallet_switchEthereumChain":
    case "wallet_addEthereumChain":
      return null;
    case "eth_getBalance":
      return toHex(await pub.getBalance({ address: params[0] }));
    case "personal_sign":
      return user.signMessage({ message: { raw: params[0] } });
    case "eth_sendTransaction": {
      const t = params[0];
      const hash = await wallet.sendTransaction({ to: t.to, value: BigInt(t.value), data: t.data });
      await pub.waitForTransactionReceipt({ hash });
      // ganache only mines on transactions; BSC keeps making blocks
      for (let i = 0; i < 4; i++) await pub.request({ method: "evm_mine", params: [] });
      log("wallet sent", hash, "value", BigInt(t.value).toString(), "data", t.data);
      return hash;
    }
    default:
      throw Object.assign(new Error("unsupported " + method), { code: 4200 });
  }
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on("console", (m) => m.type() === "error" && log("browser error:", m.text().slice(0, 200)));
await page.exposeFunction("__testWallet", async (method, params) => {
  try { return { ok: await answer(method, params ?? []) }; } catch (e) { return { err: e.message, code: e.code ?? 4001 }; }
});
await page.addInitScript(() => {
  const provider = {
    request: async ({ method, params }) => {
      const r = await window.__testWallet(method, params);
      if (r.err) throw Object.assign(new Error(r.err), { code: r.code });
      return r.ok;
    },
    on() {}, removeListener() {},
  };
  const info = { uuid: "test-wallet-uuid", name: "Test Wallet", icon: "", rdns: "io.solark.testwallet" };
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
});

const t0 = Date.now();
await page.goto(SITE + "/launch", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(3000);
check("nav shows Deploy with + Connect BNB", (await page.getByText("Deploy with:").isVisible()) && (await page.getByRole("button", { name: "Connect BNB" }).isVisible()));
await page.getByRole("button", { name: "Connect BNB" }).click();
await page.getByRole("dialog").getByText("Test Wallet").click();
await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), null, { timeout: 30000 });
check("connected (signed account message)", calls.includes("personal_sign"));
await page.getByRole("dialog").waitFor({ state: "detached" }).catch(() => {});

await page.fill("#name", "Bnb Ui Test");
await page.fill("#symbol", "BUIT");
await page.getByRole("button", { name: /^STRK/ }).first().click();
await page.getByText("Launch with tBNB").waitFor({ timeout: 30000 });
await page.getByText(/Total, one payment/).waitFor();
await page.waitForFunction(() => /≈ [0-9.]+ tBNB/.test(document.body.innerText), null, { timeout: 30000 });
const total = await page.evaluate(() => (document.body.innerText.match(/≈ ([0-9.]+) tBNB/) || [])[1]);
log("price shown", total, "tBNB");
check("BNB launch card priced", !!total);
await page.screenshot({ path: `${OUT}/bnb-ui-launch-form.png`, fullPage: true });

const btn = page.getByRole("button", { name: "Launch in one tap" });
check("launch button enabled", await btn.isEnabled());
await btn.click();
await page.waitForURL(/\/token\/0x[0-9a-f]+/, { timeout: 180000 }).catch(() => {});
const url = page.url();
log("ended at", url, `${Math.round((Date.now() - t0) / 1000)} s`);
check("launched and opened the coin page", /\/token\/0x[0-9a-f]+/.test(url));
await page.waitForTimeout(4000);
await page.screenshot({ path: `${OUT}/bnb-ui-coin-page.png`, fullPage: false });
const err = await page.locator(".text-down").allInnerTexts().catch(() => []);
if (err.length) log("errors on page:", err.join(" | ").slice(0, 400));
log("wallet calls", calls.join(","));
await browser.close();
console.log("SUMMARY", JSON.stringify(results));
