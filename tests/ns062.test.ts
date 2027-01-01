import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { AutopilotRunner } from "../server/runner.ts";
import { compileScenes, priority } from "../src/sceneRules.ts";
import { checkFrame } from "../src/sceneValidation.ts";
import { readPositive } from "../src/sceneLanguage.ts";
import { generateBatch, planPrompt } from "../src/codex.ts";
import { buildJobs, runCollection } from "../src/collection.ts";
import { promptMismatch, readPrompt } from "../src/depth.ts";
import { autoMix } from "../src/imageModels.ts";
import { loadPoseCatalog, poseOffer } from "../src/poses.ts";
import { frameSnapshot, validateBatch, validatePlan } from "../src/promptPlan.ts";
import { loadSource, reserve, runRegeneration } from "../src/regenerate.ts";
import { planV3 } from "./fixtures/strictPlan.ts";
import { reliabilityEnv, until } from "./fixtures/reliability.ts";

const models = autoMix(2);
const make = () => planV3("Rain",models);

test("NS-062 provenance, priority, Auto, Inherit and local independence", () => {
  const composition = {
    global:{ framing:"full_body", pose:"walking", orientation:"direct_front_view", viewpoint:"low_angle" },
    scenes:[{}, {framing:"inherit"}, {framing:"auto", pose:"auto"}, {framing:"waist_up"}],
  };
  const input = { count:4, composition, collectionFormat:"same-heroine" as const };
  const brief = "По колено. Без улыбки. Смотрит в сторону.";
  const before = compileScenes(brief,input);
  const after = compileScenes(brief+" Кадр 2 — по грудь. Кадр 4 — по плечи",input);
  assert.deepEqual(after.frames.map(f=>f.frame),[1,2,3,4]);
  assert.deepEqual(after.frames.map(f=>f.decisions.crop?.source),["global.field","scene.brief","global.brief","scene.field"]);
  assert.deepEqual(after.resolved.map(s=>s.framing),["full_body","chest_up","knee_up","waist_up"]);
  assert.deepEqual(after.contract.defaults?.map(d=>d.crop),after.resolved.map(s=>s.framing));
  assert.equal(after.frames[1].decisions.crop?.priority,priority["scene.brief"]);
  assert.equal(after.frames[2].decisions.pose?.value,"auto");
  assert.equal(after.resolved[2].pose,undefined);
  assert.equal(after.frames[1].decisions.pose?.source,"global.field");
  assert.equal(after.frames[1].decisions.viewpoint?.value,"low_angle");
  assert.equal(after.frames[1].decisions.orientation?.value,"direct_front_view");
  for (const i of [0,2]) assert.deepEqual(after.frames[i],before.frames[i]);
  for (const f of after.frames) {
    assert.equal(f.format,"same-heroine");
    assert.equal(f.decisions.gaze?.value,"away");
    assert.equal(f.decisions.expression?.value,"unsmiling");
    assert.deepEqual(f.contract.required,["unsmiling"]);
  }
  assert.equal(composition.scenes[1].framing,"inherit");
});

test("NS-062 absence, permission, denial and ambiguity are different states", () => {
  const scene = (brief:string) => compileScenes(brief,{count:1}).frames[0];
  assert.equal(scene("Rain").decisions.crop?.state,"unspecified");
  assert.equal(scene("Holding a book").decisions.prop?.state,"allowed");
  assert.equal(scene("Empty hands").decisions.prop?.state,"forbidden");
  assert.equal(scene("Без полного роста").decisions["cue.full"]?.state,"forbidden");
  assert.equal(scene("Not looking at the viewer").decisions.gaze?.state,"forbidden");
  assert.equal(scene("Кадр по колено").decisions.crop?.state,"required");
  const conflict = scene("В полный рост, по пояс");
  assert.equal(conflict.decisions.crop?.state,"ambiguous");
  assert.match(checkFrame(conflict,readPositive(make().frames[0].positive,4)).join(" "),/trait=crop source=global.brief/);
  const noEvidence = compileScenes("",{count:2,composition:{global:{pose:"walking",viewpoint:"low_angle"}}});
  assert.doesNotThrow(()=>validatePlan(make(),{models,scenes:noEvidence,requireIntent:true}));
});

test("NS-062 format is independent of a weather detail and survives batch validation", () => {
  const options = {count:2,collectionFormat:"same-heroine" as const};
  const scenes = compileScenes("Маяк. Кадр 2 — дождь",options);
  assert.deepEqual(scenes.frames,compileScenes("Маяк",options).frames);
  const a = make(), b = planV3("Snow",models);
  const opts = {scenes,models,requireIntent:true};
  const result = validateBatch({collections:[a,b]},2,opts);
  assert.equal(result[1].collectionFormat,"same-heroine");
  assert.deepEqual(scenes.frames[0].contract.anchors,undefined);
  const f = b.frames[1];
  f.intent!.cast = ["silver waves"];
  f.positive = f.positive.replace("chestnut bob","silver waves");
  assert.throws(()=>validateBatch({collections:[a,b]},2,opts),/Collection 2:.*[\s\S]*frame=2 trait=format source=format expected=stable observed=changed/);
});

test("NS-062 explicit brief endpoint is shared by prompt, pose IDs, Depth, validation and graph", async t => {
  const e = await reliabilityEnv(t);
  const brief = "Кадр 2 — по грудь";
  const scenes = compileScenes(brief,{count:2});
  const prompt = planPrompt("",brief,[],1,undefined,models);
  assert.match(prompt,/Scene 02:\s*- Shot size: chest-up/);
  const catalog = loadPoseCatalog();
  const entry = {...catalog.poses[0], crops:["full_body"]};
  const offer = poseOffer([entry],catalog.version,false,scenes.resolved);
  assert.deepEqual(offer.frames,[null,[]]);
  const spec = {views:[],crops:["full_body"],poses:[],viewpoints:[],posture:"standing" as const};
  const frame = scenes.frames[1];
  const reading = readPrompt("front view, chest-up");
  assert.equal(promptMismatch(spec,reading,frame.composition)?.reason,"crop-mismatch");
  assert.equal(promptMismatch(spec,reading,scenes.resolved[0])?.reason,"prompt-unstructured");
  const p = make(), opts = {scenes,models,requireIntent:true,poseIds:offer.ids,framePoseIds:offer.frames};
  for (const f of p.frames) f.poseId="free";
  assert.throws(()=>validatePlan(p,opts),/frame=2 trait=crop source=scene.brief expected=chest_up observed=head_to_mid_thigh/);
  p.frames[1].positive = p.frames[1].positive.replace("head-to-mid-thigh","chest-up");
  p.frames[1].poseId = "PRIVATE_UNKNOWN";
  assert.throws(()=>validatePlan(p,opts),(err:Error)=>{
    assert.match(err.message,/frame=2 trait=pose source=catalog expected=offered observed=unknown/);
    assert.doesNotMatch(err.message,/PRIVATE_UNKNOWN/);
    return true;
  });
  p.frames[1].poseId = entry.id;
  assert.throws(()=>validatePlan(p,opts),/does not fit/);
  p.frames[1].poseId = "free";
  const plan = validatePlan(p,opts);
  const [a,b] = buildJobs(plan,e.graph,"offline").sort((x,y)=>x.frame-y.frame);
  assert.equal(a.frame,1);
  assert.equal(b.graph["90:77"].inputs.text,p.frames[1].positive);
  assert.equal(frameSnapshot(plan,2)!.scene.decisions.crop?.source,"scene.brief");
});

test("NS-062 intent cannot substitute for text or grant an exception, diagnostics omit private data", () => {
  const scenes = compileScenes("PRIVATE_NOTE. В полный рост. Кадр 2 — красное платье по колено",{count:2});
  assert.doesNotMatch(JSON.stringify(scenes),/PRIVATE_NOTE|платье/);
  const p = make();
  p.frames.forEach(f=>{f.positive = f.positive.replace(/head to upper hips|head-to-mid-thigh/,"full body");});
  const check = () => validatePlan(p,{models,scenes,requireIntent:true});
  assert.doesNotThrow(check);
  const second=p.frames[1];
  second.intent!.shot = "waist";
  assert.throws(check,/conflicting scene requirements .*frame=2 trait=intent source=intent/);
  second.intent!.shot = "full";
  second.intent!.cast=["PRIVATE_ANCHOR"];
  second.positive = second.positive.replace("full body","knee-up, PRIVATE_POSITIVE");
  assert.throws(check,(err:Error)=>{
    assert.match(err.message,/frame=2 trait=crop source=global.brief expected=full_body observed=knee_up/);
    assert.match(err.message,/cast evidence/);
    assert.doesNotMatch(err.message,/PRIVATE|платье/);
    return true;
  });
});

test("NS-062 sorted variants check actual executable text, including valid-looking substitution", async t => {
  const e = await reliabilityEnv(t);
  const assigned=["duskrose","crimson-oath-v03"];
  const p = validatePlan(planV3("Hill",assigned),{models:assigned,brief:"Кадр 2 — дождь",requireIntent:true});
  const jobs = buildJobs(p,e.graph,"offline",2);
  assert.deepEqual(jobs.map(j=>j.frame),[2,2,1,1]);
  assert.doesNotMatch(JSON.stringify(p),/decisions|scene\.brief/);
  const saved = validatePlan(JSON.parse(JSON.stringify(p)),{models:assigned});
  assert.equal(frameSnapshot(saved,2)!.scene.contract.sourceFrame,2);
  const node=jobs[0].graph["90:77"].inputs;
  await assert.rejects(runCollection({plan:p,jobs,dir:join(e.root,"tamper"),client:e.client,
    beforeSubmit:()=>{node.text += ", different weather";}}),/positive changed after validation .*frame=2 trait=positive/);
  assert.equal(e.fake.submits.length,0);
  p.frames[0].positive=p.frames[0].positive.replace("looking directly at the viewer","looking away");
  assert.throws(()=>buildJobs(p,e.graph,"bad"),/frame=1 trait=gaze/);
});

test("NS-062 verbatim manual positive and empty negative remain authoritative until submit", async t => {
  const e = await reliabilityEnv(t);
  const id = "Fixture";
  await e.make(id);
  const src = await loadSource(e.collectionsDir,id,1,1);
  const text = "Manual words exactly as written";
  const first = await reserve(e.collectionsDir,id,src,text,undefined,"");
  assert.equal(first.graph["90:77"].inputs.text,text);
  assert.equal(first.negativeOverride,"");
  assert.equal(first.artRequirements,undefined);
  await runRegeneration({r:first,client:e.client});
  assert.equal(e.fake.submits.length,1);
  const second = await reserve(e.collectionsDir,id,src,text,undefined,"");
  second.graph["90:77"].inputs.text = "replacement";
  await assert.rejects(runRegeneration({r:second,client:e.client}),/changed after manual edit .*frame=1 trait=positive source=manual/);
  assert.equal(e.fake.submits.length,1);
});

const reply = `
const fs=require("node:fs");
const [root,data]=process.argv.slice(1);
const prompt=fs.readFileSync(0,"utf8");
const out=JSON.parse(data);
if(!prompt.includes("Correct the following plan")) out.collections[0].frames[1].positive+=" , close-up";
fs.appendFileSync(root+"/requests",JSON.stringify(prompt)+"\\n");
fs.writeFileSync(process.argv[process.argv.indexOf("-o")+1],JSON.stringify(out));
`;
for (const mode of ["normal","enhanced","custom"]) test("NS-062 one scene plan through runner, correction and sidecar, "+mode,async t=>{
  const e = await reliabilityEnv(t);
  const order=mode==="custom", enhanced=mode==="enhanced";
  const runner = new AutopilotRunner({...e,baseGraph:e.graph,plan:async opts=>{
    assert.equal(opts.scenes?.frames[1].decisions.crop?.source,"scene.brief");
    assert.equal(opts.scenes?.resolved[1].framing,"knee_up");
    if (!order) assert.ok(opts.poses?.offer);
    const p = planV3("Lab",opts.models);
    p.frames[1].positive=p.frames[1].positive.replace("head-to-mid-thigh","knee-up");
    if (order) {
      p.allocation="free"; p.outfits=[];
      for (const f of p.frames) f.outfitId=null;
    } else for (const f of p.frames) f.poseId="free";
    const data={status:"ok",requestedFrames:null,collections:[p]};
    return generateBatch({...opts,timeoutMs:5000,launcher:{command:process.execPath,args:["-e",reply,"--",e.root,JSON.stringify(data)]}});
  }});
  const run=await runner.start("Маяк. Кадр 2 — по колено",1,1,undefined,{}, {mode:"auto",models:["crimson-oath-v03","duskrose"]},
    false,order?"free":"auto","off","same-heroine","standard",enhanced,false,false,"character",false,order?{}:undefined);
  await until(()=>!runner.active);
  assert.equal(runner.state.status,"completed",runner.state.error);
  const calls=(await readFile(join(e.root,"requests"),"utf8")).trim().split("\n").map(v=>JSON.parse(v) as string);
  assert.equal(calls.length,2);
  assert.match(calls[0],/Scene 02:\s*- Shot size: knee-up/);
  assert.ok(calls[1].startsWith(calls[0]));
  assert.match(calls[1],/frame=2 trait=crop source=scene.brief/);
  assert.equal(e.fake.submits.length,2);
  const batch=JSON.parse(await readFile(join(e.batchesDir,run.runId!,"batch-plan.json"),"utf8"));
  assert.deepEqual(batch.composition,[{},{framing:"knee_up"}]);
  const side=JSON.parse(await readFile(join(e.collectionsDir,batch.collectionIds[0],"scene-02.json"),"utf8"));
  assert.equal(side.artRequirements.sourceFrame,2);
  assert.equal(side.artRequirements.sceneDefault.crop,"knee_up");
  assert.ok(!("decisions" in side.artRequirements));
});

test("Generation accepts default staging and ambiguous cast through graph validation", async () => {
  const p = make();
  for (const f of p.frames) {
    f.intent!.cast = ["red curls","dark hair"];
    f.positive += ", holding her skirt, three adult women";
  }
  const opts = {models, brief:"", requireIntent:true, generation:true};
  for (const brief of ["one heroine","single woman","один персонаж","одна модель","одна и та же героиня"]) {
    assert.throws(()=>validatePlan(p,{...opts,brief}),/trait=cast/,brief);
  }
  const [plan] = validateBatch({collections:[p]},1,opts);
  const snapshot = frameSnapshot(plan,1)!;
  const {checkArtwork} = await import("../src/collection.ts");
  const {FIELDS} = await import("../src/comfy.ts");
  const graph = {[FIELDS.positive.node]:{inputs:{[FIELDS.positive.input]:snapshot.positive},class_type:"CLIPTextEncode"}};
  checkArtwork(graph,snapshot.scene,snapshot);
  assert.throws(()=>checkArtwork(graph,snapshot.scene,{positive:"changed"}),/changed after validation/);
  p.frames[0].positive = p.frames[0].positive.replace("29 years old","17 years old");
  assert.throws(()=>validatePlan(p,opts),/trait=age/);
});
