#!/usr/bin/env node
// Screenshots of every place the lab's Algorand work can be seen.
//
//   node scripts/screenshots.js --net testnet|mainnet   explorer pages (Lora) for the
//                                                       apps, accounts and transactions
//                                                       in evidence/public-net/<net>.json
//   node scripts/screenshots.js --net localnet          LocalNet has no public explorer:
//                                                       the run's own evidence page and
//                                                       terminal logs are captured instead
//   add --c3 for the C3 (ASA) run in evidence/public-net/c3-testnet.json instead
//   add --zip to also pack evidence/screenshots/ into a zip (default ~/Downloads)
//
// Each image carries a caption bar naming the network, the step and its id, so
// a screenshot can be read on its own. Uses playwright-core with the system
// Chrome (channel "chrome"); no browser is downloaded.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const LAB = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const NET = argv[argv.indexOf("--net") + 1];
const ZIP = argv.includes("--zip");
const C3 = argv.includes("--c3");
const RUN = C3 ? `c3-${NET}` : NET;
const ZIP_TO = process.env.SCREENSHOT_ZIP ?? join(homedir(), "Downloads", C3 ? "agentcity-algorand-c3-screenshots.zip" : "agentcity-algorand-screenshots.zip");
if (!["localnet", "testnet", "mainnet"].includes(NET)) {
  console.error("usage: node scripts/screenshots.js --net localnet|testnet|mainnet [--zip]");
  process.exit(64);
}
const OUT = join(LAB, "evidence/screenshots", RUN);
const LABEL = { localnet: "LocalNet (DevMode, private)", testnet: "Algorand TestNet", mainnet: "Algorand MainNet" }[NET];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

async function caption(page, title, detail) {
  await page.evaluate(
    ([t, d, net, build]) => {
      const bar = document.createElement("div");
      bar.setAttribute("style", "position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:#0b1f2a;color:#fff;font:600 15px/1.4 ui-monospace,Menlo,monospace;padding:10px 18px;display:flex;gap:18px;align-items:center;box-shadow:0 -2px 8px rgba(0,0,0,.25)");
      bar.innerHTML = `<span style="background:#2dd4bf;color:#0b1f2a;padding:2px 8px;border-radius:4px">${net}</span><span>${t}</span><span style="opacity:.7;font-weight:400;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${d}</span><span style="margin-left:auto;opacity:.6;font-weight:400">AgentCity Algorand lab · escrow ${build} via puya-sol</span>`;
      document.body.appendChild(bar);
    },
    [esc(title), esc(detail), esc(LABEL), C3 ? "C3 (ASA)" : "C2.2"],
  );
}

async function shot(page, file, url, title, detail, { clickText, settle = 9000 } = {}) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await page.goto(url, { waitUntil: "load", timeout: 60_000 });
      await page.waitForTimeout(settle);
      if (clickText) {
        await page.getByRole("tab", { name: clickText }).first().click({ timeout: 10_000 });
        await page.waitForTimeout(4000);
      }
      await caption(page, title, detail);
      await page.screenshot({ path: join(OUT, file) });
      console.log(`  ${file}`);
      return { file, title, detail, url };
    } catch (e) {
      if (attempt === 3) {
        console.log(`  ${file} FAILED: ${e.message.split("\n")[0]}`);
        return { file: null, title, detail, url, error: e.message.split("\n")[0] };
      }
    }
  }
}

/** A terminal-style page for a log file, so LocalNet runs can be screenshotted. */
function terminalHtml(title, text) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
  body{margin:0;background:#0d1117;color:#c9d1d9;font:14px/1.45 ui-monospace,Menlo,monospace}
  header{background:#161b22;padding:10px 16px;color:#8b949e;border-bottom:1px solid #30363d}
  header b{color:#e6edf3} pre{margin:0;padding:16px 18px 70px;white-space:pre-wrap}
  .ok{color:#3fb950}.bad{color:#f85149}.dim{color:#8b949e}</style></head><body>
  <header><b>${esc(title)}</b></header><pre>${esc(text)
    .replace(/^(.*\b(PASS|ok \d+|# pass).*)$/gm, '<span class="ok">$1</span>')
    .replace(/^(.*\b(FAIL|not ok|# fail [1-9]).*)$/gm, '<span class="bad">$1</span>')}</pre></body></html>`;
}

/** An evidence page for one run: apps, steps and checks, from evidence/public-net/<net>.json. */
function runHtml(run) {
  const rows = run.events
    .map((e) => `<tr><td>${esc(e.step)}</td><td>${esc(e.txId ?? (e.appId ? `app ${e.appId}` : ""))}</td><td>${esc(e.round ?? "")}</td><td>${esc(e.feesMicroAlgos ?? e.microAlgos ?? "")}</td></tr>`)
    .join("");
  const checks = run.checks.map((c) => `<li class="${c.ok ? "ok" : "bad"}">${c.ok ? "PASS" : "FAIL"} · ${esc(c.name)}</li>`).join("");
  const apps = Object.entries(run.apps).map(([k, a]) => `<li><b>${esc(k)}</b> app ${esc(a.appId)}${a.address ? ` · account ${esc(a.address)}` : ""}</li>`).join("");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Run on ${esc(run.network.genesisId)}</title><style>
  body{margin:0;font:14px/1.5 -apple-system,system-ui,sans-serif;color:#0b1f2a;background:#f4f7f8}
  main{max-width:1280px;margin:0 auto;padding:28px 28px 80px} h1{margin:0 0 4px;font-size:26px} .sub{color:#4b5d67;margin-bottom:20px}
  section{background:#fff;border:1px solid #dbe3e6;border-radius:10px;padding:16px 20px;margin-bottom:16px}
  h2{font-size:16px;margin:0 0 10px} table{border-collapse:collapse;width:100%;font:12.5px ui-monospace,Menlo,monospace}
  td,th{text-align:left;padding:5px 8px;border-bottom:1px solid #eef2f3} th{color:#4b5d67;font-weight:600}
  ul{margin:0;padding-left:18px} .ok{color:#0f7b55}.bad{color:#b42318} .pill{display:inline-block;background:#0f7b55;color:#fff;border-radius:999px;padding:2px 12px;font-weight:600}
  </style></head><body><main>
  <h1>AgentCity escrow on ${esc(LABEL)}</h1>
  <div class="sub">genesis ${esc(run.network.genesisId)} · ${esc(run.network.genesisHash)} · ${esc(run.generatedAt)} · build ${esc(run.escrowBuild)}</div>
  <section><span class="pill">${run.pass ? "PASS" : "FAIL"}</span> ${run.checks.filter((c) => c.ok).length}/${run.checks.length} checks read back from application state · deployer spent ${(run.cost.spentMicroAlgos / 1e6).toFixed(6)} ALGO</section>
  <section><h2>Applications</h2><ul>${apps}</ul></section>
  <section><h2>Checks</h2><ul>${checks}</ul></section>
  <section><h2>Every step (transaction id, round, fee or amount in microAlgos)</h2><table><tr><th>step</th><th>transaction / app</th><th>round</th><th>µALGO</th></tr>${rows}</table></section>
  </main></body></html>`;
}

mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith(".png")) rmSync(join(OUT, f));
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const shots = [];
const runFile = join(LAB, "evidence/public-net", `${RUN}.json`);
const run = existsSync(runFile) ? JSON.parse(readFileSync(runFile, "utf8")) : null;
const tmp = join(LAB, "evidence/raw/screenshot-pages");
mkdirSync(tmp, { recursive: true });
let n = 0;
const name = (slug) => `${String(++n).padStart(2, "0")}-${slug}.png`;

if (run) {
  const page1 = join(tmp, `${NET}-run.html`);
  writeFileSync(page1, runHtml(run));
  await page.setViewportSize({ width: 1440, height: 1000 });
  shots.push(await shot(page, name("run-summary"), pathToFileURL(page1).href, "Run summary", `${run.checks.length} checks, apps ${Object.values(run.apps).map((a) => a.appId).join(", ")}`, { settle: 300 }));
  await page.evaluate(() => window.scrollTo(0, 0));
  const full = name("run-all-steps");
  await page.goto(pathToFileURL(page1).href);
  await caption(page, "Every step of the run", `${run.events.length} steps`);
  await page.screenshot({ path: join(OUT, full), fullPage: true });
  shots.push({ file: full, title: "Every step of the run", detail: `${run.events.length} steps`, url: null });
  console.log(`  ${full}`);
}

if (NET === "localnet") {
  const logs = [
    ["public-net-localnet.log", "LocalNet rehearsal of the public run (scripts/public-net-run.js --net localnet)"],
    ["smoke.log", "npm run smoke: LocalNet up, compile, vectors, e2e, MBR and trace checks, LocalNet down"],
    ["test-all.log", "npm run test:all: escrow C2, C2.1, C2.2 suites on LocalNet"],
  ];
  for (const [file, title] of logs) {
    const p = join(LAB, "evidence/raw/logs", file);
    if (!existsSync(p)) continue;
    const html = join(tmp, file.replace(/\.log$/, ".html"));
    writeFileSync(html, terminalHtml(title, readFileSync(p, "utf8")));
    const out = name(file.replace(/\.log$/, ""));
    await page.goto(pathToFileURL(html).href);
    await caption(page, title.split(":")[0], file);
    await page.screenshot({ path: join(OUT, out), fullPage: true });
    shots.push({ file: out, title, detail: file, url: null });
    console.log(`  ${out}`);
  }
} else if (run && C3) {
  const ex = (kind, id) => `https://lora.algokit.io/${NET}/${kind}/${id}`;
  const { escrow } = run.apps;
  shots.push(await shot(page, name("escrow-app"), ex("application", escrow.appId), "Escrow C3 application", `app ${escrow.appId}`));
  shots.push(await shot(page, name("escrow-account"), ex("account", escrow.address), "Escrow C3 account", escrow.address));
  shots.push(await shot(page, name("asset"), ex("asset", run.asset.assetId), "Synthetic asset AC-LAB", `asset ${run.asset.assetId}`));
  for (const e of run.events.filter((x) => x.txId && /^(deploy|list|job)/.test(x.step))) {
    shots.push(await shot(page, name(`tx-${e.step}`), ex("transaction", e.txId), `Transaction: ${e.step}`, e.txId));
  }
} else if (run) {
  const ex = (kind, id) => `https://lora.algokit.io/${NET}/${kind}/${id}`;
  const a = run.apps;
  shots.push(await shot(page, name("escrow-app"), ex("application", a.escrow.appId), "Escrow C2.2 application", `app ${a.escrow.appId}`));
  shots.push(await shot(page, name("escrow-app-boxes"), ex("application", a.escrow.appId), "Escrow deal and credit boxes", `app ${a.escrow.appId} · Box tab`, { clickText: "Box" }));
  shots.push(await shot(page, name("escrow-account"), ex("account", a.escrow.address), "Escrow application account", a.escrow.address));
  shots.push(await shot(page, name("work-proof-anchor-app"), ex("application", a.workProofAnchor.appId), "WorkProofAnchor application", `app ${a.workProofAnchor.appId}`));
  if (a.labToken) shots.push(await shot(page, name("lab-token-app"), ex("application", a.labToken.appId), "Lab token application (TestNet only)", `app ${a.labToken.appId}`));
  shots.push(await shot(page, name("deployer-account"), ex("account", run.accounts.deployer.address), "Deployer account", run.accounts.deployer.address));
  const wanted = [
    "deploy-escrow-c2.2", "escrow-postInit", "allow-native-algo", "jobA-algo-deposit", "jobA-algo-accept", "jobA-algo-anchor-work-proof",
    "jobA-algo-release", "jobA-algo-payee-withdraw", "jobA-algo-treasury-withdraw", "jobB-algo-deposit", "jobB-algo-refund",
    "jobB-algo-client-withdraw", "jobC-token-deposit", "jobC-token-release", "jobC-token-payee-withdraw", "recover-escrow-surplus",
  ];
  for (const step of wanted) {
    const e = run.events.find((x) => x.step === step && x.txId);
    if (!e) continue;
    shots.push(await shot(page, name(`tx-${step}`), ex("transaction", e.txId), `Transaction: ${step}`, e.txId));
  }
}
await browser.close();

const ok = shots.filter((s) => s.file);
const index = [
  `# Screenshots: ${LABEL}`,
  "",
  run ? `Run of ${run.generatedAt}, ${run.pass ? "PASS" : "FAIL"} ${run.checks.filter((c) => c.ok).length}/${run.checks.length}. Source: \`evidence/public-net/${RUN}.json\`.` : "",
  "",
  "| File | What it shows | Id | Live page |",
  "|---|---|---|---|",
  ...shots.map((s) => `| ${s.file ? `[${s.file}](${s.file})` : "not captured"} | ${s.title} | \`${s.detail}\` | ${s.url && s.url.startsWith("http") ? `[open](${s.url})` : ""} |`),
  "",
].join("\n");
writeFileSync(join(OUT, "INDEX.md"), index);
console.log(`${ok.length}/${shots.length} screenshots in evidence/screenshots/${RUN}/`);

if (ZIP) {
  mkdirSync(dirname(ZIP_TO), { recursive: true });
  rmSync(ZIP_TO, { force: true });
  execFileSync("zip", ["-qr", ZIP_TO, "."], { cwd: C3 ? OUT : join(LAB, "evidence/screenshots") });
  console.log(`zip       ${ZIP_TO}`);
}
process.exit(ok.length === shots.length ? 0 : 1);
