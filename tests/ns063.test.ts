import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { H, reliabilityEnv, until } from "./fixtures/reliability.ts";
import { planV3 } from "./fixtures/strictPlan.ts";
import { buildApp } from "../server/app.ts";
import { AutopilotRunner } from "../server/runner.ts";
import { tasteEvidence } from "../server/tasteEvidence.ts";
import { updateTaste } from "../server/taste.ts";
import { graphImageSize, type Graph } from "../src/comfy.ts";
import type { GenerationPreview } from "../src/generationPreview.ts";
import { IMAGE_MODELS } from "../src/imageModels.ts";
import { ANIMA_NEGATIVE } from "../src/negativePrompt.ts";
import { buildJobs } from "../src/collection.ts";
import { compileScenes } from "../src/sceneRules.ts";
import { buildStartRequest, defaultForm } from "../web/src/request.ts";
import { generationSettings, restoreGeneration, restorePlanner } from "../web/src/settings.ts";
import { sceneText } from "../web/src/preview.ts";

async function setup(t: TestContext) {
  const e = await reliabilityEnv(t);
  const { collectionsDir, batchesDir, fake } = e;
  const graphs: Graph[] = [];
  let touches = 0;
  const runner = new AutopilotRunner({
    baseGraph:e.graph, collectionsDir, batchesDir, depthDir:join(e.root,"missing"),
    poseSeed: () => { touches++; return 17; },
    client: { ...e.client, systemStats: async () => { touches++; return e.client.systemStats(); },
      submit: async graph => { graphs.push(graph); return e.client.submit(); } },
    plan: async o => {
      fake.plans.push(o);
      const plans = Array.from({length:o.count}, (_, i) => {
        const p = planV3("Lab" + i, o.models);
        p.collectionFormat = o.collectionFormat;
        p.artRequirements = o.scenes!.contract;
        if (o.poses) for (const f of p.frames) f.poseId = "free";
        return p;
      });
      return { plans, raw:"{}", ms:1, tokens:null, deliveredTopics:[] };
    },
  });
  const app = buildApp({ runner, collectionsDir, batchesDir, port:8787, comfyUrl:"http://unused",
    publishingDir:join(e.root,"pub"), loadCatalog:async () => { touches++; return {source:"cache",models:[]}; } });
  t.after(() => app.close());
  const post = (name:string, payload:object) => app.inject({method:"POST",url:"/api/autopilot/"+name,headers:H,payload});
  async function preview(payload: object) {
    const before = await readdir(e.root,{recursive:true});
    const state = structuredClone(runner.state);
    const calls = () => [touches, graphs.length, fake.plans.length, runner.active];
    const previous = calls();
    const res = await post("preview",payload);
    assert.equal(res.statusCode,200,res.body);
    assert.equal(res.headers["cache-control"],"no-store");
    assert.doesNotMatch(res.body,/PRIVATE|Lab0|chestnut|\.png/);
    assert.deepEqual(await readdir(e.root,{recursive:true}),before);
    assert.deepEqual(calls(),previous);
    assert.deepEqual(runner.state,state);
    return res.json<GenerationPreview>();
  }
  async function compare(payload: object) {
    const p = await preview(payload);
    const start = graphs.length;
    const res = await post("start",payload);
    assert.equal(res.statusCode,202,res.body);
    await until(() => !runner.active);
    assert.equal(runner.state.status,"completed",JSON.stringify(runner.state));
    const o = fake.plans.at(-1)!;
    assert.equal(p.collections,o.count);
    assert.equal(p.format,o.collectionFormat);
    assert.equal(p.mode,o.enhanced ? "enhanced" : o.director);
    assert.equal(p.direction,o.artDirection);
    assert.equal(p.requireReference,!!o.requireReference);
    assert.equal(p.library,!!o.referenceLibrary);
    assert.equal(p.custom,!!o.order);
    assert.equal(p.poses === "auto",!!o.poses);
    assert.equal(["shots","recent"].includes(p.memory),!!(o.history || o.order?.shotHistory));
    assert.equal(p.taste === "used" || p.evolution === "used",!!(o.preferences || o.order?.taste));
    assert.deepEqual(p.frames.map(f=>f.model),o.models);
    assert.equal(p.total,graphs.length-start);
    assert.equal(p.negative,"standard");
    graphs.slice(start).forEach((graph,i) => {
      assert.deepEqual(graphImageSize(graph),p.size);
      assert.equal(graph["90:75"].inputs.text,ANIMA_NEGATIVE);
      const model = p.frames[Math.floor(i/p.variations)%p.frames.length].model;
      assert.equal(graph["90:78"].inputs.unet_name,IMAGE_MODELS.find(m=>m.id===model)!.checkpoint);
    });
    return p;
  }
  return {...e, preview, compare, actual:runner};
}

test("NS-063 clean Freedom, X, standard negative and auto mix at graph boundary", async t => {
  const { compare } = await setup(t);
  const p = await compare(buildStartRequest(defaultForm()));
  assert.deepEqual([p.mode,p.direction,p.format,p.total,p.size],["freedom","character","free",4,[1440,2176]]);
  assert.deepEqual([p.memory,p.evolution,p.taste,p.depth],["empty","off","off","off"]);
});

test("NS-063 restored Enhanced, batch, variants, wallpaper, single model and personalization off", async t => {
  const { compare } = await setup(t);
  const saved = generationSettings({...defaultForm(),resolutionProfile:"wallpaper",frames:2,variations:2,modelMode:"only:duskrose"});
  const f = {...defaultForm(), ...restoreGeneration(JSON.stringify(saved)), collections:2};
  const prefs = restorePlanner(JSON.stringify({mode:"enhanced",artDirection:"cinematic",memory:false,referenceLibrary:false}),true);
  const p = await compare({...buildStartRequest(f),planningMode:prefs.mode,creativeMemory:prefs.memory,
    artDirection:prefs.artDirection,referenceLibrary:prefs.referenceLibrary});
  assert.deepEqual([p.mode,p.direction,p.total,p.size,p.memory,p.library],["enhanced","cinematic",8,[1440,2560],"off",false]);
  assert.ok(p.frames.every(f=>f.model==="duskrose"));
});

for (const format of ["same-heroine","transformation","thematic"] as const) {
  test("NS-063 planner format and theme memory — "+format, async t => {
    const { compare } = await setup(t);
    const p = await compare(buildStartRequest({...defaultForm(),theme:"PRIVATE harbor",collectionFormat:format}));
    assert.equal(p.format,format);
    assert.equal(p.memory,format==="thematic"?"empty":"theme");
  });
}

test("NS-063 local exclusion, inheritance, Auto, field priority and hidden scenes", async t => {
  const {preview} = await setup(t);
  const f = defaultForm();
  f.global.framing = "full_body";
  f.scenes[2].framing = "auto";
  f.scenes[3].framing = "waist_up";
  f.theme = "Кадр 2 — не в полный рост.";
  const p = await preview(buildStartRequest(f));
  const [a,b,c,d] = p.frames.map(f=>f.fields[0]);
  assert.ok(a.inherited && a.source==="global.field" && a.value==="full_body");
  assert.deepEqual(b.excluded,["full_body"]);
  assert.equal(b.value,undefined);
  assert.equal(b.source,"scene.brief");
  assert.ok(c.auto && !c.value && c.overridden==="full_body");
  assert.equal(d.source,"scene.field");
  assert.equal(d.value,"waist_up");
  assert.match(sceneText(p.frames[1]),/исключено.*решает Codex/);
  assert.match(sceneText(p.frames[2]),/Авто/);
  f.frames=2;
  f.global.framing="auto";
  f.theme="В полный рост. Кадр 2 — не в полный рост.";
  const q = await preview(buildStartRequest(f));
  assert.deepEqual(q.frames.map(f=>f.fields[0].source),["global.brief","scene.brief"]);
  assert.deepEqual(q.frames[1].fields[0].excluded,["full_body"]);
});

test("NS-063 pose catalog without depth assets, zero preview seed consumption, matching frame choices", async t => {
  const {compare,actual,fake} = await setup(t);
  const f = defaultForm();
  f.poseMode="auto";
  f.depthMode="auto";
  f.scenes[1].framing="head_to_mid_thigh";
  const p = await compare(buildStartRequest(f));
  assert.equal(p.depth,"unavailable");
  assert.ok(actual.state.depth?.warning);
  assert.equal(p.frames[1].fields[0].value,fake.plans[0].scenes!.resolved[1].framing);
});

test("NS-063 empty profile replaces Evolution, profile text never returned, Custom omits saved overrides", async t => {
  const {compare,preview,collectionsDir} = await setup(t);
  const f = defaultForm();
  f.promptEvolution=true;
  const req = buildStartRequest(f);
  assert.equal((await preview(req)).evolution,"empty");
  await updateTaste(collectionsDir,{action:"toggle",enabled:true});
  const p = await compare(req);
  assert.deepEqual([p.taste,p.evolution],["empty","profile"]);
  await updateTaste(collectionsDir,{action:"preference",text:"PRIVATE soft blue light"});
  f.global.framing="full_body";
  f.poseMode=f.depthMode="auto";
  const order = buildStartRequest(f,{text:"PRIVATE harbor",reference:"",frames:2,mode:"only:crimson-oath-v03"});
  const c = await compare({...order,creativeMemory:true});
  assert.deepEqual([c.custom,c.taste,c.evolution,c.poses,c.depth,c.format],[true,"used","custom","free","off","same-heroine"]);
  assert.ok(c.frames.every(f=>!f.fields.length));
});

test("NS-063 preview cannot persist legacy profile upgrade or expose history", async t => {
  const {preview,collectionsDir,batchesDir,make} = await setup(t);
  await make("PRIVATE");
  const file = join(collectionsDir,".personal-taste.json");
  const {hash} = await tasteEvidence(collectionsDir,batchesDir);
  const old = JSON.stringify({version:1,enabled:true,edits:{},profile:{hash,findings:[]}});
  await writeFile(file,old);
  const p = await preview({...buildStartRequest(defaultForm()),codexModel:"unchecked"});
  assert.equal(p.taste,"empty");
  assert.equal(p.memory,"recent");
  assert.equal(await readFile(file,"utf8"),old);
});

test("NS-063 frame notes distinguish brief decisions from synthetic persistence flags", async t => {
  const {preview} = await setup(t);
  const f = defaultForm();
  f.theme = "В полный рост.";
  f.scenes[1].framing = "knee_up";
  const p = await preview(buildStartRequest(f));
  assert.equal(p.explicitCast,false);
  assert.ok(p.frames.every(f => !f.notes.some(n => n.kind==="single")));
  f.theme = "Two women looking at each other.";
  const q = await preview(buildStartRequest(f));
  assert.equal(q.explicitCast,true);
  assert.ok(q.frames.every(f => f.notes.some(n => n.kind==="mutual" && n.source==="global.brief")));
  assert.match(sceneText(q.frames[0]),/две героини/);
});

test("NS-063 repeat source, including explicit empty, matches the negative graph input", async t => {
  const {get,make,graph} = await reliabilityEnv(t);
  const path = join(await make("lab"),"scene-01-v01.json");
  const side = JSON.parse(await readFile(path,"utf8"));
  const plan = planV3();
  plan.artRequirements = compileScenes("",{count:4}).contract;
  for (const [negativeOverride,source,text] of [[undefined,"standard",ANIMA_NEGATIVE],["","empty",""],["noise","manual","noise"]] as const) {
    await writeFile(path,JSON.stringify({...side,negativeOverride,artRequirements:plan.artRequirements}));
    const view = await get("/api/collections/lab/frames/1/variants/1/prompt");
    assert.equal(view.negativeSource,source);
    const jobs = buildJobs(plan,graph,"test",1,undefined,undefined,undefined,negativeOverride);
    assert.equal(jobs[0].graph["90:75"].inputs.text,text);
  }
});
