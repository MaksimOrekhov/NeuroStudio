import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { savedPlan } from "../scripts/savedPlan.ts";
import { generateBatch, planPrompt } from "../src/codex.ts";
import { buildJobs } from "../src/collection.ts";
import { loadWorkflow } from "../src/comfy.ts";
import type { Composition } from "../src/composition.ts";
import { promptMismatch } from "../src/depth.ts";
import { autoMix } from "../src/imageModels.ts";
import { ANIMA_NEGATIVE } from "../src/negativePrompt.ts";
import { loadPoseCatalog, poseOffer } from "../src/poses.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { bindIntent, compileScenes, priority, savedFrame } from "../src/sceneRules.ts";
import { reliabilityEnv } from "./fixtures/reliability.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

const graph = await loadWorkflow("workflows/anima-crimson-oath.api.json");
const full = "full body", knee = "knee-up";
const example = "В полный рост. Кадр 2 — не в полный рост.";
const global = {global:{framing:"full_body"}};
const local = {scenes:[{},{framing:"full_body"}]};
const models = autoMix(2);

function fixture(first: string, second: string) {
  const plan = planV3("Lab",models);
  for (const [i,f] of plan.frames.entries())
    f.positive = f.positive.replace(/head to upper hips|head-to-mid-thigh/,i ? second : first);
  return plan;
}

// Exercise raw graph validation separately, even if the plan was refused.
function pair(brief: string, first: string, allowed: string, banned: string, composition?: Composition, reason = /crop|forbidden shot/) {
  const scenes = compileScenes(brief,{count:2,composition});
  const validate = (shot: string) => validatePlan(fixture(first,shot),{scenes,models,requireIntent:true});
  const raw = (shot: string) => ({...fixture(first,shot),artRequirements:scenes.contract});
  const reload = (p: ReturnType<typeof fixture>) => validatePlan(JSON.parse(JSON.stringify(p)),{models});
  const plan = validate(allowed);
  for (const p of [plan,reload(plan),raw(allowed)]) {
    const jobs = buildJobs(p,graph,"offline");
    assert.equal(jobs.length,2);
    for (const j of jobs) {
      assert.equal(j.graph["90:77"].inputs.text,p.frames[j.frame-1].positive);
      assert.equal(j.graph["90:75"].inputs.text,ANIMA_NEGATIVE);
    }
  }
  assert.throws(()=>validate(banned),reason,brief);
  assert.throws(()=>reload(raw(banned)),reason,brief);
  assert.throws(()=>buildJobs(raw(banned),graph,"bad"),reason,brief);
  assert.deepEqual(savedFrame(scenes.contract,2).contract,scenes.frames[1].contract);
  return scenes;
}

test("NS-062 R2 local denial cancels just the inherited endpoint in both languages", () => {
  for (const text of [example,"В полный рост.\nКадр 2 — без полного роста","В полный рост. Во втором кадре — не\nв полный рост",
    "Full body. Frame 2 – avoid full-body","Full-body\nSecond frame - not\nfull body","Full body. Frame 2: no full body",
    "Full body. Frame 2 — without a full body shot","В полный рост. Кадр 2 — без кадра\nв полный рост"]) {
    const scenes = pair(text,full,knee,full,undefined,/forbidden shot: full/);
    const f = scenes.frames[1];
    assert.equal(f.composition.framing,undefined);
    assert.equal(f.contract.sceneDefault?.crop,undefined);
    assert.deepEqual(f.contract.forbidden,["full"]);
    assert.deepEqual(f.decisions["cue.full"],{source:"scene.brief",state:"forbidden",value:"full",priority:priority["scene.brief"]});
    assert.equal(f.decisions.crop?.state,"forbidden");
    assert.equal(f.decisions.framing?.state,"forbidden");
    assert.doesNotThrow(()=>validatePlan(fixture(full,"head to upper hips"),{models,scenes}));
    assert.throws(()=>validatePlan(fixture(full,"waist-up"),{models,scenes}),/lower abdomen/);
    assert.throws(()=>validatePlan(fixture(knee,knee),{models,scenes}),/frame=1 trait=crop source=global.brief/);
  }
});

test("NS-062 R2 local text, manual overrides, inheritance and Auto apply by priority", () => {
  const deny = "Кадр 2 — не в полный рост";
  pair(deny,full,knee,full,global);
  pair(deny,full,knee,full,{...global,scenes:[{},{framing:"inherit"}]});
  pair("Без полного роста. Кадр 2 — в полный рост",knee,full,knee);
  pair("Без полного роста",knee,full,knee,local);
  pair("Без полного роста",full,knee,full,{...global,scenes:[{},{framing:"auto"}]});
  for (const [text,fields,first,source] of [
    ["Без полного роста",global,full,"global.field"],[deny,local,knee,"scene.field"],[example,local,full,"scene.field"],
  ] as const) {
    const s = pair(text,first,full,knee,fields);
    assert.equal(s.frames[1].decisions.crop?.source,source);
    assert.equal(s.frames[1].decisions.crop?.priority,priority[source]);
    assert.deepEqual(s.frames[1].contract.forbidden,[]);
    assert.equal(s.frames[1].decisions["cue.full"],undefined);
  }
});

test("NS-062 R2 explicit alternatives, compatible exclusions and non-crop details remain independent", () => {
  pair("В полный рост. Кадр 2 — по пояс",full,"waist-up",full);
  pair("Full body. Frame 2 — not full body, knee-up",full,knee,full);
  pair("По колено. Кадр 2 — без полного роста",knee,knee,full);
  pair("В полный рост. Кадр 2 — красное платье по колено",full,full,knee);
  pair("В полный рост. Кадр 2 — без улыбки",full,full,knee);
  pair("С улыбкой. Кадр 2 — без улыбки",full+", smiling",full,full+", smiling",undefined,/unsmiling/);
  const input = {count:4,composition:{global:{pose:"standing",viewpoint:"eye_level"}},collectionFormat:"same-heroine" as const};
  const brief = "В полный рост. С улыбкой. Смотрит в сторону. Пустые руки.";
  const before = compileScenes(brief,input), after = compileScenes(brief+" Кадр 2 — без полного роста",input);
  for (const i of [0,2,3]) assert.deepEqual(after.frames[i],before.frames[i]);
  for (const key of ["expression","cast","gaze","prop","format","pose","viewpoint"] as const)
    assert.deepEqual(after.frames[1].decisions[key],before.frames[1].decisions[key]);
});

for (const [id,en,ru,denial] of [
  ["waist_up","waist-up","По пояс","не по пояс"],
  ["head_and_shoulders","head and shoulders","По плечи","не по плечи"],
  ["face_close_up","close-up","Крупный план","не крупный план"],
  ["chest_up","chest-up","По грудь","не по грудь"],
  ["head_to_mid_thigh","head to mid thigh","До середины бедра","не до середины бедра"],
  ["knee_up",knee,"По колено","не по колено"],
]) test("NS-062 R2 signed endpoint "+id, () => {
  pair(ru+". Кадр 2 — "+denial,en,full,en,undefined,/forbidden shot/);
  pair(en+". Frame 2 — not "+en,en,full,en,undefined,/forbidden shot/);
  pair("Frame 2 — not "+en,en,full,en,{global:{framing:id}},/forbidden shot/);
  pair("Frame 2 — not "+en,full,en,full,{scenes:[{},{framing:id}]});
});

test("NS-062 R2 complete exclusions stop at a new shot while unfinished phrases wrap", () => {
  pair("Frame 2 - not knee-up — full body",knee,full,knee);
  pair("Full body. Frame 2 — not a full\nbody shot",full,knee,full);
  pair("Full body. Frame 2 — knee-up instead of full body",full,knee,full);
});

test("NS-062 R2 portrait and multiple bans, equal-priority contradictions retain a diagnostic", () => {
  pair("Крупный портрет. Кадр 2 — не портрет","close-up portrait",full,"close-up portrait");
  pair("Full body. Frame 2 — no full body, no knee-up",full,"head to mid thigh",knee,undefined,/forbidden shot/);
  for (const brief of ["Кадр 2 — в полный рост, не в полный рост","Frame 2 — knee-up, not knee-up","Кадр 2 — по пояс, не портрет"]) {
    const scenes = compileScenes(brief,{count:2});
    const frame = scenes.frames[1];
    assert.throws(()=>planPrompt("",brief,[],1,undefined,models),/frame=2 trait=crop source=scene.brief/);
    assert.equal(frame.decisions.crop?.state,"ambiguous");
    assert.equal(frame.decisions.crop?.priority,priority["scene.brief"]);
    for (const shot of [full,knee]) {
      assert.throws(()=>validatePlan(fixture(full,shot),{scenes,models}),/conflicting scene requirements .*frame=2 trait=crop source=scene.brief/);
      assert.throws(()=>buildJobs({...fixture(full,shot),artRequirements:scenes.contract},graph,"bad"),/conflicting scene requirements/);
    }
  }
});

test("NS-062 R2 a stronger field resolves a textual tie without affecting cast or another trait", () => {
  const brief = "Не в полный рост. В полный рост.";
  const resolved = pair(brief,full,full,knee,global);
  assert.deepEqual(resolved.contract.forbidden,[]);
  assert.equal(resolved.contract.scenes,undefined);
  pair("Кадр 2 — не в полный рост, в полный рост",knee,full,knee,local);
  const mixed = compileScenes("Без полного роста",{count:2,composition:local});
  for (const f of mixed.frames) {
    const cast = {...fixture(knee,full).frames[0].intent!,cast:["blue eyes","black hair"]};
    assert.equal(bindIntent(f,cast,[],!!mixed.contract.scenes).contract.together,false);
    assert.equal(bindIntent(savedFrame(mixed.contract,f.frame),cast,[],!!mixed.contract.scenes).contract.together,false);
  }
  const both = compileScenes(brief+" Длинная шея, без длинной шеи.",{count:1,composition:global});
  assert.equal(both.frames[0].conflict,"feature.neck");
});

test("NS-062 R2 intent cannot overwrite an author's exclusion or a manual requirement", () => {
  const scenes = compileScenes(example,{count:2});
  const plan = fixture(full,knee), intent = plan.frames[1].intent!;
  intent.excludeFull = true;
  assert.doesNotThrow(()=>validatePlan(plan,{scenes,models}));
  intent.excludeFull = false;
  intent.shot = "full";
  const bound = bindIntent(scenes.frames[1],intent);
  assert.deepEqual(bound.decisions["cue.full"],scenes.frames[1].decisions["cue.full"]);
  assert.ok(!bound.contract.required.includes("full"));
  assert.throws(()=>validatePlan(plan,{scenes,models}),/trait=intent source=intent/);
  intent.excludeFull = true;
  intent.shot = "free";
  const manual = compileScenes(example,{count:2,composition:local});
  assert.throws(()=>validatePlan(plan,{scenes:manual,models}),/trait=intent source=intent/);
  assert.deepEqual(bindIntent(manual.frames[1],intent).contract.forbidden,[]);
});

test("NS-062 R2 planner, pose choices and Depth use the same exclusion with no forced alternative", () => {
  const scenes = compileScenes(example,{count:2});
  const prompt = planPrompt("",example,[],1,undefined,models);
  assert.match(prompt,/Scene 01:\s*- Shot size: full body/);
  assert.match(prompt,/Scene 02:\s*- Excluded shot sizes: full body/);
  assert.doesNotMatch(prompt.split("Scene 02:")[1],/- Shot size:/);
  const manual = planPrompt("",example,[],1,local,models);
  assert.match(manual,/Scene 02:\s*- Shot size: full body/);
  assert.doesNotMatch(manual,/Excluded shot sizes/);
  const {poses,version} = loadPoseCatalog();
  const entries = [["full_body"],["knee_up"],["full_body","head_to_mid_thigh"]].map((crops,i)=>({...poses[i],crops}));
  const offer = poseOffer(entries,version,false,scenes.resolved);
  assert.deepEqual(offer.frames,[[entries[0].id,entries[2].id],[entries[1].id,entries[2].id]]);
  const req = scenes.resolved[1];
  const spec = {views:["direct_front_view"],crops:["full_body","knee_up"],poses:[],viewpoints:["eye_level"],posture:"standing" as const};
  const body = "art\n\nsolo female\n\noutside\n\nstanding\n\nlight\n\nfront view, ";
  assert.equal(promptMismatch(spec,body+knee,req),null);
  assert.equal(promptMismatch(spec,body+full,req)?.reason,"crop-mismatch");
  assert.equal(promptMismatch({...spec,crops:["full_body"]},body+knee,req)?.reason,"crop-mismatch");
});

test("NS-062 R2 correct first reply needs one fixture launch, no corrective call", async t => {
  const e = await reliabilityEnv(t);
  const plan = fixture(full,knee);
  plan.frames[1].intent!.excludeFull = true;
  const reply = 'const fs=require("node:fs");fs.appendFileSync(process.argv[1],JSON.stringify(fs.readFileSync(0,"utf8"))+"\\n");fs.writeFileSync(process.argv[process.argv.indexOf("-o")+1],process.argv[2])';
  const file = join(e.root,"calls");
  const result = await generateBatch({theme:example,count:1,models,timeoutMs:5000,
    launcher:{command:process.execPath,args:["-e",reply,"--",file,JSON.stringify({collections:[plan]})]}});
  const calls = (await readFile(file,"utf8")).trim().split("\n").map(v=>JSON.parse(v) as string);
  assert.equal(calls.length,1);
  assert.match(calls[0],/Scene 02:\s*- Excluded shot sizes: full body/);
  const path = join(e.root,"prompt-plan.json");
  await writeFile(path,JSON.stringify(result.plans[0]));
  const {plan:saved} = await savedPlan(path);
  const jobs = buildJobs(saved,graph,"offline");
  assert.equal(jobs.length,2);
  assert.deepEqual(savedFrame(saved.artRequirements!,2).contract.forbidden,["full"]);
  saved.frames[1].positive = saved.frames[1].positive.replace(knee,"head to upper hips");
  assert.throws(()=>buildJobs(saved,graph,"offline"),/positive changed after validation/);
});
