import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { planV3, strictPlan } from "./fixtures/strictPlan.ts";
import { reliabilityEnv } from "./fixtures/reliability.ts";
import { loadPoseCatalog } from "../src/poses.ts";
import { autoMix } from "../src/imageModels.ts";
import { validatePlan } from "../src/promptPlan.ts";

async function dry(file:string, data:unknown, expected?:RegExp) {
  await writeFile(file,JSON.stringify(data));
  const result = spawnSync(process.execPath,["--import","tsx","scripts/autopilot.ts","--plan",file],
    {encoding:"utf8", windowsHide:true, timeout:15000});
  const output = result.stdout + result.stderr;
  assert.equal(result.status,expected ? 1 : 0,output);
  assert.match(output,expected ?? /Dry run OK/);
  assert.doesNotMatch(output,/Asking Codex/);
}

test("D7 standard, legacy and saved Custom with verified allocation and frame count", async t => {
  const e = await reliabilityEnv(t);
  const file = join(e.root,"prompt-plan.json");
  await dry(file,strictPlan());
  await dry(file,planV3());
  const models = autoMix(5);
  const p = validatePlan(planV3("Lake",models),{models,custom:true,brief:"Lake",collectionFormat:"same-heroine"});
  await dry(file,p,/Custom/);
  p.allocation = "free"; p.outfits = [];
  for (const f of p.frames) f.outfitId = null;
  await dry(file,p);
  p.frames[0].outfitId = "absent";
  await dry(file,p,/outfit/i);
  assert.throws(() => validatePlan(p,{models}),/invalid model assignment/);
});

test("D7 only poses in the linked offer, current catalog and frame allowance", async t => {
  const e = await reliabilityEnv(t);
  const folder = await e.make("ordinary");
  const file = join(folder,"prompt-plan.json");
  const p = planV3("ordinary",autoMix(1));
  const {poses,version} = loadPoseCatalog();
  const offer = {catalogVersion:version,mode:"auto",sample:[poses[0].id,poses[1].id],frames:[[poses[0].id]]};
  const b = join(e.batchesDir,"test");
  await mkdir(b,{recursive:true});
  p.frames[0].poseId = poses[0].id;
  await writeFile(join(b,"batch-plan.json"),JSON.stringify({collectionIds:["ordinary"],plans:[p],frames:1,poseSelection:offer}));
  await dry(file,p);
  await dry(join(e.root,"detached.json"),p,/Библиотек/);
  for (const id of [poses[1].id,poses[2].id,"fake-id"]) {
    p.frames[0].poseId = id;
    await dry(file,p,/poseId/);
  }
});
