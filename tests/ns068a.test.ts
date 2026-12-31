import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import sharp from "sharp";
import { H, reliabilityEnv } from "./fixtures/reliability.ts";
import { planV3 } from "./fixtures/strictPlan.ts";
import { desktopSourceCandidate, parseResolutionProfile, resolutions } from "../src/resolution.ts";
import { graphImageSize, withResolution, MODELS, checkDesktopGraph, type Graph } from "../src/comfy.ts";
import { buildJobs, checkDesktopPng } from "../src/collection.ts";
import { prepareSkill } from "../src/animaSkill.ts";
import { generateBatch } from "../src/codex.ts";
import { draftSources } from "../server/draftSources.ts";
import { generationSettings, restoreGeneration } from "../web/src/settings.ts";
import { buildStartRequest, defaultForm } from "../web/src/request.ts";

test("Desktop Pose Studio validates each base independently of Premium output", async t => {
  const {graph} = await reliabilityEnv(t);
  const native = withResolution(graph, "desktop");
  const base = structuredClone(native);
  Object.assign(base["90:74"].inputs,{width:1280,height:720});
  const pose = {profile:"desktop",size:[1280,720]} as const;
  const full = {...pose,native:true,size:[2560,1440]};
  assert.ok(!desktopSourceCandidate({resolutionProfile:"desktop",width:1280,height:720}));
  assert.ok(desktopSourceCandidate({resolutionProfile:"desktop",width:2560,height:1440}));
  assert.ok(desktopSourceCandidate({width:2560,height:1440}));
  assert.ok(!desktopSourceCandidate({width:1440,height:2560}));
  checkDesktopGraph(base,pose);
  checkDesktopGraph(native,full);
  assert.throws(()=>checkDesktopGraph(base));
  assert.throws(()=>checkDesktopGraph(native,pose));
  assert.throws(()=>checkDesktopGraph(base,{...pose,native:true}));
  assert.throws(()=>checkDesktopGraph(base,{...pose,profile:"mobile"}));
  const small = await png(1280,720);
  checkDesktopPng(small,pose);
  assert.throws(()=>checkDesktopPng(small));
  assert.throws(()=>checkDesktopPng(small,full));
  const big = await png(2560,1440);
  assert.throws(()=>checkDesktopPng(big,pose));
  checkDesktopPng(big,full);
});

const profiles = ["desktop","wallpaper","standard"] as const;
const png = (width:number,height:number) => sharp({create:{width,height,channels:3,background:"black"}}).png().toBuffer();

test("NS-068A profile persistence, switching and order independence", () => {
  const f = defaultForm();
  for (const profile of profiles) {
    f.resolutionProfile = profile;
    const restored = restoreGeneration(JSON.stringify(generationSettings(f)));
    assert.equal(restored.resolutionProfile,profile);
    for (const order of [undefined,{text:"private",reference:"",frames:2,mode:"only:duskrose" as const}]) {
      const req = buildStartRequest({...defaultForm(),...restored},order);
      assert.equal(parseResolutionProfile(req.resolutionProfile),profile);
      if (order) assert.equal(req.collectionFormat,"same-heroine");
    }
  }
  for (const invalid of ["wide",null,0,"constructor",""]) assert.throws(()=>parseResolutionProfile(invalid));
  assert.equal(restoreGeneration("{}").resolutionProfile,"standard");
});

test("NS-068A native active latent, models and overrides, no leakage into vertical graphs", async t => {
  const {graph} = await reliabilityEnv(t);
  const original = structuredClone(graph);
  for (const profile of profiles) {
    const {width,height} = resolutions[profile];
    const plan = planV3("Lab",["crimson-oath-v03","duskrose"]);
    const jobs = buildJobs(plan,withResolution(graph,profile),"lab",1,undefined,undefined,[11,22],"manual");
    for (const j of jobs) {
      assert.deepEqual(graphImageSize(j.graph),[width,height]);
      assert.equal(j.graph["90:78"].inputs.unet_name,MODELS[j.model]);
      assert.equal(j.graph["90:75"].inputs.text,"manual");
      assert.equal(j.graph["90:77"].inputs.text,plan.frames[j.frame-1].positive);
      assert.equal(j.graph["90:76"].inputs.seed,j.frame*11);
      for (const id of ["90:79","90:86"]) assert.deepEqual(j.graph[id],original[id]);
      if (profile==="desktop") checkDesktopGraph(j.graph);
    }
    assert.deepEqual(graph,original);
  }
  const mobile = withResolution(withResolution(graph,"desktop"),"wallpaper");
  assert.deepEqual(graphImageSize(mobile),[1440,2560]);
  assert.deepEqual(graphImageSize(withResolution(mobile,"standard")),[1440,2176]);
  const bad = structuredClone(graph);
  bad["46"].inputs.images = ["crop",0];
  assert.throws(()=>withResolution(bad,"desktop"),/native/);
  assert.throws(()=>withResolution({},"desktop"),/EmptyLatent/);
  assert.throws(()=>checkDesktopGraph(graph));
  const rounded = withResolution(graph,"desktop");
  rounded["90:74"].inputs.width = 2561;
  assert.throws(()=>checkDesktopGraph(rounded));
  assert.throws(()=>checkDesktopPng(Buffer.alloc(10)));
  const vertical = await png(1440,2560);
  assert.throws(()=>checkDesktopPng(vertical));
});

for (const enhanced of [false,true]) test("NS-068A planner isolation, Enhanced="+enhanced, async () => {
  for (const resolutionProfile of profiles) {
    const models=["duskrose"];
    let prompt="";
    await generateBatch({models,director:"freedom",count:1,enhanced,requireReference:enhanced,
      resolutionProfile,referenceLibrary:false,artDirection:enhanced?"cinematic":"character",
      onContext:async c=>{prompt=c.prompt;},
      launcher:{command:process.execPath,args:["-e",
        'const fs=require("node:fs");fs.readFileSync(0);fs.writeFileSync(process.argv[process.argv.indexOf("-o")+1],process.argv[1])',
        "--",JSON.stringify({collections:[planV3("Sea",models)]})]}});
    assert.equal(prompt.includes("Anima/composition"),enhanced);
    assert.equal(prompt.includes("phone lock screen"),resolutionProfile==="wallpaper");
    assert.equal(prompt.includes("taskbar"),resolutionProfile==="desktop");
    if (resolutionProfile==="desktop") {
      assert.match(prompt,/horizontal 16:9/i);
      assert.match(prompt,enhanced?/expressive surroundings/:/heroine on the right/);
      assert.doesNotMatch(prompt,/phone lock screen|21\.45/);
    }
  }
});

test("NS-068A isolated skill follows the canvas without modifying the shared skill", async t => {
  const {root}=await reliabilityEnv(t);
  const original=await readFile("skills/anima/SKILL.md","utf8");
  for (const profile of profiles) {
    await prepareSkill(root,undefined,profile);
    const copy=await readFile(join(root,".agents/skills/neurostudio-anima/SKILL.md"),"utf8");
    if (profile==="desktop") assert.match(copy,/taskbar/);
    else assert.equal(copy,original);
  }
  assert.equal(await readFile("skills/anima/SKILL.md","utf8"),original);
});

test("NS-068A order uses the selected size without changing the model or collection format", async t=>{
  const e=await reliabilityEnv(t);
  const f=defaultForm();
  f.resolutionProfile="desktop";
  const request=buildStartRequest(f,{text:"private",reference:"",frames:2,mode:"only:crimson-oath-v03"});
  const bytes=await png(2560,1440);
  e.client.download=async()=>bytes;
  for (const action of ["preview","start"]) {
    const res=await e.app.inject({method:"POST",url:"/api/autopilot/"+action,headers:H,payload:{...request,planningMode:"enhanced"}});
    if (action==="preview") assert.deepEqual(res.json().size,[2560,1440],res.body);
    else assert.equal(res.statusCode,202,res.body);
  }
  await e.settle();
  const o=e.fake.plans[0];
  assert.ok(o.order && o.enhanced);
  assert.equal(o.resolutionProfile,"desktop");
  assert.deepEqual(o.models,["crimson-oath-v03","crimson-oath-v03"]);
  assert.equal(e.runner.state.collectionFormat,"same-heroine");
  assert.equal(e.runner.state.status,"completed",JSON.stringify(e.runner.state));
});

test("NS-068A API preview, start, saved plan, repeat and vertical publishing boundary", async t => {
  const e=await reliabilityEnv(t);
  const bytes=await png(2560,1440);
  e.client.download=async()=>bytes;
  const post=(url:string,payload:object)=>e.app.inject({method:"POST",url,headers:H,payload});
  const body={frames:1,variations:1,resolutionProfile:"desktop",imageModels:{mode:"only",model:"duskrose"}};
  assert.equal((await post("/api/autopilot/start",{...body,resolutionProfile:"wrong"})).statusCode,400);
  const p=await post("/api/autopilot/preview",body);
  assert.deepEqual(p.json().size,[2560,1440],p.body);
  const res=await post("/api/autopilot/start",body);
  assert.equal(res.statusCode,202,res.body);
  await e.settle();
  assert.equal(e.runner.state.status,"completed",JSON.stringify(e.runner.state));
  assert.equal(e.fake.plans[0].resolutionProfile,"desktop");
  const id=e.runner.state.collectionId!;
  const dir=join(e.collectionsDir,id);
  const json=async(name:string)=>JSON.parse(await readFile(join(dir,name+".json"),"utf8"));
  assert.equal((await json("prompt-plan")).resolutionProfile,"desktop");
  assert.equal((await json("collection")).generation.width,2560);
  await assert.rejects(draftSources(e.collectionsDir,e.batchesDir,id),/мобильный выпуск/);
  const repeat=await post("/api/collections/"+id+"/frames/1/regenerate",{sourceVariant:1});
  assert.equal(repeat.statusCode,202,repeat.body);
  await e.settle();
  const second=await json("scene-01-v02");
  assert.deepEqual(graphImageSize(second.graph),[2560,1440]);
  assert.equal(second.graph["90:77"].inputs.text,(await json("scene-01")).graph["90:77"].inputs.text);
  const legacy=await e.make("legacy");
  await writeFile(join(legacy,"scene-01-v01.png"),bytes);
  const sources=await draftSources(e.collectionsDir,e.batchesDir,"legacy");
  await assert.rejects(sources.pick(1,1),/мобильный выпуск/);
});

test("NS-068A CLI dry-run respects saved profile, old defaults and explicit override", async t=>{
  const e=await reliabilityEnv(t);
  const file=join(e.root,"prompt-plan.json");
  const cli=(...extra:string[])=>spawnSync(process.execPath,["--import","tsx","scripts/autopilot.ts","--plan",file,...extra],{encoding:"utf8"});
  await writeFile(file,JSON.stringify(planV3("Lab")));
  assert.match(cli().stdout,/standard 1440 2176/);
  await writeFile(file,JSON.stringify({...planV3("Lab"),resolutionProfile:"desktop"}));
  assert.match(cli().stdout,/desktop 2560 1440/);
  assert.match(cli("--resolution","wallpaper").stdout,/wallpaper 1440 2560/);
  assert.notEqual(cli("--resolution","invalid").status,0);
});
