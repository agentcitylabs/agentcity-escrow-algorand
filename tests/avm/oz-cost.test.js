// What each OpenZeppelin 5.1.0 component costs on the AVM (contracts/fixtures/OzCost.sol).
// Writes evidence/oz-cost.json, which docs/OPENZEPPELIN_COST.md quotes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { algodClient, assertLabNetwork, freshAccount, LAB } from "../../packages/adapter-algorand/localnet.js";
import { LabApp, accountAlgo, deployBudgetApp } from "../../packages/adapter-algorand/app.js";

const NAMES = ["CostBase", "CostReentrancyGuard", "CostPausable", "CostPausablePlain", "CostOwnable2Step", "CostOwnable2StepPlain", "CostTypedERC20", "CostSafeERC20"];

test("cost of each component, per call and deployed", async () => {
  const algod = algodClient();
  const net = await assertLabNetwork(algod);
  const owner = await freshAccount(algod, 100_000_000);
  const to = (await freshAccount(algod, 1_000_000)).addr.toString();
  const budgetAppId = await deployBudgetApp(algod, owner);
  const token = await LabApp.deploy({ algod, dir: join(LAB, "build/avm/FX-lab-tokens-arc4-evm-routes"), name: "LabToken", creator: owner, budgetAppId, fundMicroAlgos: 3_000_000 });
  const rows = {};
  for (const name of NAMES) {
    const app = await LabApp.deploy({ algod, dir: join(LAB, "build/avm/FX-oz-cost"), name, creator: owner, budgetAppId, fundMicroAlgos: 1_000_000 });
    const args = /ERC20$/.test(name) ? [token.solidityAddress, to] : [];
    if (args.length) await token.call(owner, "mint", [app.solidityAddress, 1_000n]);
    const deployedMin = (await accountAlgo(algod, app.escrowAddress)).minBalance;
    const firstCall = await app.call(owner, "poke", args); // creates the counter's storage
    const next = await app.call(owner, "poke", args);
    assert.equal(await app.read(owner, "n"), 2n);
    rows[name] = {
      programBytes: app.deployment.approvalBytes,
      opcodesFirstCall: firstCall.budgetConsumed,
      opcodesLaterCall: next.budgetConsumed,
      innerTxns: next.innerTxns,
      feesMicroAlgos: next.fees,
      storageMinBalance: Number((await accountAlgo(algod, app.escrowAddress)).minBalance - 100_000n),
      storageMinBalanceAtDeploy: Number(deployedMin - 100_000n),
    };
  }
  writeFileSync(join(LAB, "evidence/oz-cost.json"), JSON.stringify({ generatedAt: new Date().toISOString(), network: net, openzeppelin: "5.1.0", rows }, null, 2) + "\n");
  console.table(rows);
});
