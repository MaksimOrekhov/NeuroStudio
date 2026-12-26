import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { applyDepth, applyParams, MODELS, withResolution } from "../src/comfy.ts";
import { ANIMA_NEGATIVE } from "../src/negativePrompt.ts";
import { baseFromGraph, buildRepairGraph, repairPositive } from "../src/repair.ts";
import { loadSource, reserve, runRegeneration } from "../src/regenerate.ts";
import { H, reliabilityEnv } from "./fixtures/reliability.ts";
import { buildApp } from "../server/app.ts";
import { variantDetails } from "../server/variantDetails.ts";
import type { VariantDetails } from "../src/variantDetails.ts";

const secret = "PRIVATE_REFERENCE_DIRECTORY";
const positive = "   Line one\nLine two  " + "clouds, ".repeat(310);
const manual = "  text\n  with space  ";
const url = (id="Lab",frame=1,variant=1) => `/api/collections/${id}/frames/${frame}/variants/${variant}/details`;
const save = (path:string, value:unknown) => writeFile(path, JSON.stringify(value));

async function setup(t:TestContext) {
  const e = await reliabilityEnv(t);
  const dir = await e.make("Lab");
  const file = join(dir,"scene-01-v01.json");
  const manifest = join(dir,"collection.json");
  const m = JSON.parse(await readFile(manifest,"utf8"));
  const graph = applyParams(e.graph,{positive,negative:manual,seed:11,filenamePrefix:secret,unet:MODELS["crimson-oath"]});
  const side = {frame:1,variant:1,graph,negativeOverride:manual,history:{secret},reference:secret};
  await save(file,side);
  const batch = async (id:string,fields:object) => {
    const folder = join(e.batchesDir,id);
    await mkdir(folder,{recursive:true});
    await save(join(folder,"batch-plan.json"),{collectionIds:["Other","Lab"],theme:secret,plans:[{}, {secret}],...fields});
  };
  const get = async (id="Lab",frame=1,variant=1) => {
    const response = await e.app.inject({method:"GET",url:url(id,frame,variant),headers:H});
    assert.equal(response.statusCode,200,response.body);
    assert.equal(response.headers["cache-control"],"no-store");
    assert.ok(!response.body.includes(secret));
    return response.json<VariantDetails>();
  };
  return {...e,dir,file,manifest,m,side,batch,graph,get};
}

async function snapshot(root:string) {
  const files = await readdir(root,{recursive:true});
  return Promise.all(files.sort().map(async path => {
    const meta = await stat(join(root,path));
    return [path,meta.mtimeMs,meta.size];
  }));
}

test("NS-064 Library private order, exact multiline prompts, no plan leakage, writes or current settings",async t=>{
  const e = await setup(t);
  e.m.releasePrivacy="private";
  e.m.generation={customCollection:true,theme:secret,reference:secret};
  await save(e.manifest,e.m);
  await save(join(e.dir,"prompt-plan.json"),{concept:{},frames:[{frame:1,positive:secret}],outfits:[secret]});
  await e.batch("run",{planningMode:"enhanced",artDirection:"cinematic",collectionFormat:"same-heroine",
    personalization:{memoryEnabled:true,memoryApplied:false,tasteApplied:true,content:secret},
    promptEvolution:{enabled:true,applied:false,text:secret},customCollection:true,reference:secret});
  const before = await snapshot(e.root);
  for (const path of ["/api/collections","/api/collections/Lab"]) {
    const res = await e.app.inject({method:"GET",url:path,headers:H});
    assert.equal(res.statusCode,200);
    assert.doesNotMatch(res.body,/PRIVATE_REFERENCE|Line one|with space/);
  }
  const d = await e.get();
  assert.deepEqual(d.positive,{from:"graph",value:positive});
  assert.deepEqual(d.negative,{text:manual,source:"manual"});
  assert.deepEqual(d.conflicts,[]);
  assert.deepEqual(d.planning,{mode:"enhanced",direction:"cinematic",format:{value:"same-heroine",from:"run"},memory:false,taste:true,evolution:false});
  assert.deepEqual(d.size?.value,[1440,2176]);
  const restarted = buildApp({runner:e.runner,collectionsDir:e.collectionsDir,batchesDir:e.batchesDir,port:8787,comfyUrl:"http://unused"});
  try {
    assert.deepEqual((await restarted.inject({method:"GET",url:url(),headers:H})).json(),d);
  } finally { await restarted.close(); }
  assert.deepEqual(await snapshot(e.root),before);
  assert.deepEqual(e.fake.submits,[]);
  assert.deepEqual(e.fake.plans,[]);
});

for (const version of [1,2,3,4]) {
  test("NS-064 history v"+version+" uses saved values regardless of current policy",async t=>{
    const e=await setup(t);
    const policy = version>=3;
    const graph = applyParams(withResolution(e.graph,"wallpaper"),{positive,negative:policy?ANIMA_NEGATIVE:"",seed:321,unet:MODELS.duskrose,filenamePrefix:"fixture"});
    await save(e.file,{graph,artRequirements:{version,...(policy?{negativePolicy:"anima-034e"}:{})}});
    const d = await e.get();
    assert.equal(d.negative?.source,policy?"standard":"legacy");
    assert.equal(d.model?.value,"duskrose");
    assert.equal(d.seed?.value,321);
    assert.deepEqual(d.size?.value,[1440,2560]);
    assert.deepEqual(d.conflicts.sort(),["model","seed"]);
    assert.deepEqual(d.planning,{});
    assert.equal((await e.get("Lab",1,2)).seed?.value,12);
    await e.make("Other");
    assert.notEqual((await e.get("Other")).positive?.value,positive);
  });
}

test("NS-064 actual negative differs from next repeat, positive edit preserved", async t=>{
  const e=await setup(t);
  const old=structuredClone(e.graph);
  old["90:75"].inputs.text="old negative";
  await save(e.file,{graph:old,positive:"different record"});
  const d=await e.get();
  assert.deepEqual(d.negative,{text:"old negative",source:"unknown"});
  assert.deepEqual(d.repeat,{text:"",source:"legacy"});
  assert.deepEqual(d.conflicts.sort(),["negative","positive"]);
  const view=(await e.app.inject({method:"GET",url:url().replace("/details","/prompt"),headers:H})).json();
  assert.deepEqual(view.historicalNegative,d.negative);
  assert.equal(view.negativeText,"");
  const r=await reserve(e.collectionsDir,"Lab",await loadSource(e.collectionsDir,"Lab",1,1),"  manual edit  ");
  await runRegeneration({r,client:e.client});
  const replay=await e.get("Lab",1,3);
  assert.equal(replay.edited,true);
  assert.equal(replay.sourceVariant,1);
  assert.equal(replay.positive?.value,"  manual edit  ");
  assert.deepEqual(replay.negative,d.repeat);
  const second=await reserve(e.collectionsDir,"Lab",await loadSource(e.collectionsDir,"Lab",1,3),undefined);
  await runRegeneration({r:second,client:e.client});
  const inherited=await e.get("Lab",1,4);
  assert.equal(inherited.edited,false);
  assert.equal(inherited.inheritedEdit,3);
  assert.equal(inherited.positive?.value,replay.positive?.value);
});

test("NS-064 missing, corrupt and mismatched records never supply another prompt or invent a plan",async t=>{
  const e=await setup(t);
  await e.batch("one",{planningMode:"freedom",promptEvolution:{enabled:true},personalization:{memoryEnabled:true}});
  await writeFile(e.file,"{");
  const partial=await e.get();
  assert.deepEqual(partial.seed,{value:11,from:"collection"});
  assert.equal(partial.positive,undefined);
  assert.equal(partial.negative,undefined);
  assert.equal(partial.depth,undefined);
  assert.deepEqual(partial.planning,{mode:"freedom"});
  await e.batch("two",{planningMode:"enhanced"});
  await save(e.file,{...e.side,frame:2});
  const wrong=await e.get();
  assert.deepEqual(wrong.conflicts.sort(),["identity","planning"]);
  assert.equal(wrong.positive,undefined);
  assert.deepEqual(wrong.planning,{});
  await save(e.file,{graph:{"90:76":{class_type:"KSampler",inputs:{positive:["absent",0]}}},positive:"recorded"});
  assert.deepEqual((await e.get()).positive,{value:"recorded",from:"variant"});
  e.m.frames[0].png="scene-01-v02.png";
  await save(e.manifest,e.m);
  assert.equal((await e.get()).positive,undefined);
  await assert.rejects(variantDetails(e.collectionsDir,e.batchesDir,"../Lab","1","1"));
  for (const path of [url("Lab",1,96),url("Lab",0),url("Lab",1,0),url("absent")]) {
    const res=await e.app.inject({method:"GET",url:path,headers:H});
    assert.ok([400,404].includes(res.statusCode));
    assert.ok(!res.body.includes(e.root));
  }
});

test("NS-064 legacy unsuffixed image, no prompt plan, missing sidecar, no default flags",async t=>{
  const e=await setup(t);
  delete e.m.frames[0].variant;
  e.m.frames[0].png="scene-01.png";
  await save(e.manifest,e.m);
  const partial=await e.get();
  assert.equal(partial.positive,undefined);
  assert.equal(partial.edited,undefined);
  await save(join(e.dir,"scene-01.json"),{graph:e.graph});
  assert.equal((await e.get()).positive?.value,positive);
});

test("NS-064 verified depth branch, skipped map, planned pose and disagreement",async t=>{
  const e=await setup(t);
  const graph=applyDepth(e.graph,{image:secret,adapter:secret,strength:1,startPercent:0,endPercent:1});
  const pose={id:"ND-P01",catalogVersion:2,promptAsPlanned:false};
  const conditioning={mode:"text",depthRequested:true,reason:"no-map",detail:secret};
  await save(e.file,{graph,pose,conditioning});
  const d=await e.get();
  assert.deepEqual(d.depth,{value:true,from:"graph"});
  assert.ok(d.conflicts.includes("depth"));
  assert.deepEqual(d.pose,{id:"ND-P01",asPlanned:false,version:2});
  await save(e.file,{...e.side,conditioning});
  const skipped=await e.get();
  assert.deepEqual(skipped.depth,{value:false,from:"graph"});
  assert.equal(skipped.skipped,"no-map");
});

test("NS-064 old repeated override stays neutral, even when only the manifest links the original", async t=>{
  const e=await setup(t);
  e.m.frames[1].sourceVariant=1;
  await save(e.manifest,e.m);
  const old=join(e.dir,"scene-01-v02.json");
  for (const negativeOverride of ["",ANIMA_NEGATIVE]) {
    const graph=applyParams(e.graph,{positive,negative:negativeOverride,seed:12,filenamePrefix:secret});
    await save(old,{graph,negativeOverride});
    const d=await e.get("Lab",1,2);
    assert.deepEqual(d.negative,{text:negativeOverride,source:"unknown"});
    assert.equal(d.repeat,undefined);
    assert.equal(d.sourceVariant,1);
  }
});

test("NS-064 repair uses its own sampler without treating its inpainting adapter as Depth",async t=>{
  const e=await setup(t);
  const base=baseFromGraph(e.graph);
  const text="blue fabric";
  const graph=buildRepairGraph({base,text,seed:12,denoise:0.6,crop:[0,0,512,512],
    names:{source:secret,crop:secret,grow:secret,blend:secret},prefix:secret});
  await save(join(e.dir,"scene-01-v02.json"),{graph,repair:{files:secret},sourceVariant:1});
  const d=await e.get("Lab",1,2);
  assert.equal(d.repair,true);
  assert.equal(d.depth,undefined);
  assert.equal(d.positive?.value,repairPositive(base,text));
  assert.deepEqual(d.negative,{text:"",source:"unknown"});
  assert.equal(d.repeat,undefined);
  assert.equal(d.model?.from,"graph");
  assert.equal(d.seed?.value,12);
});
