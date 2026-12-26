import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AutopilotRunner } from "../server/runner.ts";
import { generateBatch, type BatchOptions } from "../src/codex.ts";
import { planV3 } from "./fixtures/strictPlan.ts";
import { deferred, reliabilityEnv, until } from "./fixtures/reliability.ts";
import { tasteContext, tasteView, updateTaste } from "../server/taste.ts";
import { tasteRefresh } from "../server/tasteRefresh.ts";
import { buildPreferenceContext } from "../server/promptEvolution.ts";
import { listCollections } from "../server/collections.ts";
import { loadPoseCatalog } from "../src/poses.ts";

const json = async (path:string) => JSON.parse(await readFile(path, "utf8"));
const save = (path:string, value:unknown) => writeFile(path, JSON.stringify(value));
const launcher = `
const fs = require("node:fs"), [root, reply] = process.argv.slice(1);
const prompt = fs.readFileSync(0,"utf8");
fs.appendFileSync(root+"/stdin", JSON.stringify(prompt)+"\\n");
const plan = JSON.parse(reply);
if (!prompt.includes("Correct the following plan")) {
  plan.collections[0].frames[0].positive += ", looking away";
}
function finish() {
  fs.writeFileSync(process.argv[process.argv.indexOf("-o")+1],JSON.stringify(plan));
  console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:10,output_tokens:5}}));
}
if (!fs.existsSync(root+"/wait")) finish();
else {
  const timer = setInterval(() => {
    if (fs.existsSync(root+"/release")) {clearInterval(timer); finish()}
  },10);
}
`;
async function studio(t:TestContext) {
  const e = await reliabilityEnv(t);
  const entered = deferred(), release = deferred();
  let hold = "";
  const runner = new AutopilotRunner({ ...e, baseGraph:e.graph, plan:async o => {
    if (hold === "before") { entered.resolve(); await release.promise; }
    const p = planV3("Lake",o.models);
    if (o.director === "classic") {
      p.concept.heroine = p.frames[0].heroine;
      delete p.concept.shared;
      for (const f of p.frames) delete f.heroine;
    }
    if (o.order) {
      p.allocation = "free"; p.outfits = [];
      for (const f of p.frames) f.outfitId = null;
    }
    if (o.poses) for (const f of p.frames) f.poseId = "free";
    const reply = { collections:[p], status:"ok", requestedFrames:null };
    const opts:BatchOptions = { ...o, launcher:{command:process.execPath,args:["-e",launcher,"--",e.root,JSON.stringify(reply)]},
      timeoutMs:5000, onAttempt:async usage => {
        await o.onAttempt?.(usage);
        if (hold === "between") { entered.resolve(); await release.promise; }
      } };
    return generateBatch(opts);
  } });
  const start = (order=false, memory=false, evolution=false, enhanced=false, pose=false, theme?:string) =>
    runner.start(order ? "Lake" : theme,1,1,undefined,{}, {mode:"auto",models:["duskrose"]},evolution,
      pose ? "auto" : "free","off",order ? "same-heroine" : "free","standard",enhanced,memory,false,"character",true,order ? {} : undefined);
  const settle = () => until(() => !runner.active);
  const stdin = join(e.root,"stdin");
  const calls = async () => existsSync(stdin) ? (await readFile(stdin,"utf8")).trim().split("\n").map(v=>JSON.parse(v) as string) : [];
  return { ...e, runner, enter:entered.promise, release, wait:(stage:string)=>hold=stage, start, settle, calls, stdin };
}

for (const order of [false,true]) for (const stage of ["before","during","between"]) {
  test("D6 " + (order?"Custom":"regular") + " cancel " + stage + " and reuse lock", async t => {
    const s = await studio(t);
    s.wait(stage);
    if (stage === "during") await writeFile(join(s.root,"wait"),"");
    const run = await s.start(order);
    if (stage === "during") await until(() => existsSync(s.stdin));
    else await Promise.race([s.enter, until(() => !s.runner.active)]);
    const accepted = s.runner.cancel(run.runId!);
    s.release.resolve();
    await writeFile(join(s.root,"release"),"");
    await s.settle();
    assert.ok(accepted);
    assert.equal(s.runner.state.errorCode,"RUN_CANCELLED");
    assert.equal(s.fake.submits.length,0);
    const n = stage === "before" ? 0 : 1;
    assert.equal((await s.calls()).length,n);
    const b = await json(join(s.batchesDir,run.runId!,"batch-plan.json"));
    assert.equal(b.errorCode,"RUN_CANCELLED");
    if (stage === "between") assert.equal(b.codex.tokens.total,15);
    s.wait("");
    const next = await s.start(order);
    await s.settle();
    assert.equal(s.runner.state.status,"completed",s.runner.state.error);
    assert.equal((await s.calls()).length,n+2);
    assert.equal(s.fake.submits.length,1);
    assert.equal((await json(join(s.batchesDir,next.runId!,"batch-plan.json"))).codex.tokens.total,30);
  });
}

const privateData = /MINTPRIVATE1|AMBERNOTE/i;
async function history(s:Awaited<ReturnType<typeof studio>>) {
  const pose = loadPoseCatalog().poses[0].id;
  for (const id of ["HarborPublic","MINTPRIVATE1","old-batch","old-manifest","old-plan"]) {
    const dir = await s.make(id, id === "HarborPublic" ? "2025-01-01" : "2026-01-01");
    const m = await json(join(dir,"collection.json"));
    const p = planV3(id);
    if (id !== "HarborPublic") {
      m.title = "MINTPRIVATE1";
      p.concept.description = "MINTPRIVATE1";
      p.frames[0].poseId = pose;
    }
    if (id === "MINTPRIVATE1") m.generation = {customCollection:true};
    if (id === "old-manifest") m.releasePrivacy = "private";
    if (id === "old-plan") p.allocation = "free";
    if (id === "old-batch") {
      await mkdir(join(s.batchesDir,"older"),{recursive:true});
      await save(join(s.batchesDir,"older","batch-plan.json"),{customCollection:true, collectionIds:[id]});
    }
    await save(join(dir,"prompt-plan.json"),p);
    await save(join(dir,"collection.json"),m);
    await save(join(dir,"image-feedback.json"),{version:1,images:{"1-1":{verdict:"like",rating:5,tags:[],reasons:["face"],
      updatedAt:"2026-01-01T00:00:00Z",note:id === "HarborPublic" ? "SUNPUBLIC" : "AMBERNOTE"}}});
  }
  return pose;
}
test("R1 filter before limits, retain Library and remove private evidence and saved citations", async t => {
  const s = await studio(t);
  await history(s);
  assert.equal((await listCollections(s.collectionsDir)).length,5);
  const ctx = await buildPreferenceContext(s.collectionsDir,1);
  assert.match(ctx.text,/SUNPUBLIC/);
  const view = await updateTaste(s.collectionsDir,{action:"toggle",enabled:true});
  assert.equal(view.sources.length,1);
  const finding = { id:"private",en:"AMBERNOTE",ru:"Тест",category:"lighting",direction:"favor",confidence:"confirmed",
    support:[{id:"W001",source:"old-batch",location:{collection:"old-batch"}}],counter:[] };
  await save(join(s.collectionsDir,".taste-analysis.json"),{version:1,revision:1,history:[],rejected:{},accepted:{id:1,findings:[finding]}});
  const prepared = await tasteRefresh(s.collectionsDir,{action:"preview"});
  assert.match(prepared.consent!.text,/SUNPUBLIC/);
  assert.doesNotMatch(prepared.consent!.text,privateData);
  assert.doesNotMatch((await tasteContext(s.collectionsDir)).text,privateData);
});
test("R1 filter first request, correction, pose counts and snapshots across profile changes and orders", async t => {
  const s = await studio(t);
  const pose = await history(s);
  for (const [mode,order,memory,evo,enhanced] of [
    ["memory",false,true,false,false],["enhanced",false,true,false,true],["evolution",false,false,true,false],
    ["profile",false,true,true,false],["off",false,false,true,false],["custom",true,true,false,false],
  ] as const) {
    if (mode === "profile" || mode === "off") await updateTaste(s.collectionsDir,{action:"toggle",enabled:mode==="profile"});
    const run = await s.start(order,memory,evo,enhanced,!order);
    await s.settle();
    assert.equal(s.runner.state.status,"completed",s.runner.state.error);
    const dir = join(s.batchesDir,run.runId!);
    for (const f of await readdir(dir)) if (f.endsWith(".json"))
      assert.doesNotMatch(await readFile(join(dir,f),"utf8"),privateData,mode+" "+f);
    const calls = (await s.calls()).slice(-2);
    assert.equal(calls.length,2);
    for (const prompt of calls) {
      assert.doesNotMatch(prompt,privateData);
      if (mode === "memory") assert.match(prompt,/HarborPublic/);
      if (mode === "off" || mode === "evolution") assert.match(prompt,/SUNPUBLIC/);
    }
    if (!order) assert.equal((await json(join(dir,"batch-plan.json"))).poseSelection.recent[pose],undefined);
  }
});
test("R1 Classic titles, visual history and correction only reuse public work", async t => {
  const prior = process.env.NS_DIRECTOR;
  const s = await studio(t);
  await history(s);
  try {
    process.env.NS_DIRECTOR = "classic";
    await s.runner.start(undefined,1,1,undefined,{}, {mode:"auto",models:["duskrose"]},true);
    await s.settle();
    assert.equal(s.runner.state.status,"completed",s.runner.state.error);
    const calls = await s.calls();
    assert.equal(calls.length,2);
    for (const prompt of calls) {
      assert.match(prompt,/Collections already created.*HarborPublic/);
      assert.match(prompt,/SUNPUBLIC/);
      assert.doesNotMatch(prompt,privateData);
    }
  } finally {
    if (prior === undefined) delete process.env.NS_DIRECTOR;
    else process.env.NS_DIRECTOR = prior;
  }
});

test("D8 filtered preview, explicit wish with an empty accepted version, actual usage and disable", async t => {
  const s = await studio(t);
  const dir = s.collectionsDir;
  await updateTaste(dir,{action:"toggle",enabled:true});
  await save(join(dir,".taste-analysis.json"),{version:1,revision:1,history:[],rejected:{},accepted:{id:1,findings:[]}});
  for (const text of ["slim figure","Cobalt lighting","AQUA","cobalt material"]) {
    const view = await updateTaste(dir,{action:"preference",text});
    const run = await s.start();
    await s.settle();
    assert.equal(s.runner.state.status,"completed",s.runner.state.error);
    const folder = join(s.batchesDir,run.runId!);
    const context = await json(join(folder,"taste-context.json"));
    const expected = ["slim figure","Cobalt lighting","AQUA","cobalt material"].indexOf(text);
    assert.equal(view.stats.applied,expected);
    assert.equal(context.stats.applied,expected);
    assert.equal(context.selected.length,expected);
    assert.equal(context.text,view.preview);
    assert.doesNotMatch(context.text,/slim figure/);
    assert.equal((await json(join(folder,"batch-plan.json"))).personalization.tasteApplied,!!expected);
    for (const call of (await s.calls()).slice(-2)) {
      if (expected) assert.ok(call.includes(context.text));
      assert.doesNotMatch(call,/User-stated: slim figure/);
    }
  }
  const before = await tasteRefresh(dir);
  await tasteRefresh(dir,{action:"reset",confirm:true,revision:before.revision});
  assert.match((await tasteView(dir)).preview,/Cobalt lighting/);
  const added = await updateTaste(dir,{action:"preference",text:"Try a playful smile"});
  assert.equal(added.stats.applied,4);
  const run = await s.start(false,false,false,false,false,"Без улыбки");
  await s.settle();
  assert.equal(s.runner.state.status,"completed",s.runner.state.error);
  const filtered = await json(join(s.batchesDir,run.runId!,"taste-context.json"));
  assert.equal(filtered.stats.applied,3);
  assert.doesNotMatch(filtered.text,/playful smile/);
  assert.ok((await s.calls()).at(-1)!.includes(filtered.text));
  await updateTaste(dir,{action:"toggle",enabled:false});
  assert.equal((await tasteContext(dir)).text,"");
  await updateTaste(dir,{action:"toggle",enabled:true});
  assert.equal((await tasteView(dir)).stats.applied,4);
});
