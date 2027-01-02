import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import sharp from "sharp";
import { generateBatch, generatePlan } from "../src/codex.ts";
import { validatePlan, ArtworkError } from "../src/promptPlan.ts";
import { graphImageSize, withResolution, MODELS, type Graph } from "../src/comfy.ts";
import { buildJobs } from "../src/collection.ts";
import { ANIMA_NEGATIVE, repeatNegative, resolveNegative } from "../src/negativePrompt.ts";
import { sceneryNegative, sceneryErrors, sceneryMemory } from "../src/scenery.ts";
import { resolutions } from "../src/resolution.ts";
import { parseContentMode } from "../src/contentMode.ts";
import { planningHistory } from "../server/collections.ts";
import { draftSources } from "../server/draftSources.ts";
import { buildApp } from "../server/app.ts";
import { AutopilotRunner } from "../server/runner.ts";
import { H, reliabilityEnv, until } from "./fixtures/reliability.ts";
import { planV3 } from "./fixtures/strictPlan.ts";
import { defaultForm, buildStartRequest } from "../web/src/request.ts";
import { generationSettings, restoreGeneration } from "../web/src/settings.ts";

const models=["crimson-oath-v03","duskrose"] as const;
const winter="scenery, no humans, winter, aurora borealis, wide cinematic fantasy landscape painting. Seen from the open lakeshore, a vast frozen lake leads between towering snowbound mountains to a distant slender castle perched on a rocky spur on the right third. Tiny warm windows punctuate its blue stone towers. Vivid emerald and violet aurora ripples across the uninterrupted open night sky, mirrored softly in the dark glassy ice between drifts of snow.";
const bad="Curtains of vivid emerald and violet aurora undulate across the night sky.";
const sample=(positive=winter)=>({
  concept:{title:"Lake",titleRu:"Озеро",description:"Across the lake",descriptionRu:"На берегу",shared:"After sunset"},
  frames:models.map((model,i)=>({frame:i+1,model,summary:"Lake",summaryRu:"Озеро",positive:i?"A cliff face, mountain silhouette, empty pedestrian bridge and snow.":positive})),
});
const opts={contentMode:"scenery",models,count:1} as const;
const banned=/adult woman|large breasts|clean face|gaze|anatomy|heroine|poseId|outfit|makeup|hair color|ns-034e|character focus|PRIVATE/i;
function fake(first=sample(),log="") {
  return {command:process.execPath,args:["-e",`
    const fs=require("node:fs"),args=process.argv;
    const prompt=fs.readFileSync(0,'utf8'),schema=JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema')+1]));
    if(args[3])fs.appendFileSync(args[3],JSON.stringify({prompt,schema,args,skill:fs.existsSync('.agents')})+'\\n');
    const data=JSON.parse(args[1]);
    fs.writeFileSync(args[args.indexOf('-o')+1],JSON.stringify({collections:[prompt.includes("Correct the following")?JSON.parse(args[2]):data]}));
  `,"--",JSON.stringify(first),JSON.stringify(sample()),log]};
}

test("NS-068B six combinations, independent model assignment, native latent and exact conditioning",async t=>{
  const e=await reliabilityEnv(t);
  const plan=validatePlan(sample(),opts);
  for(const size of ["standard","wallpaper","desktop"] as const){
    const base=withResolution(e.graph,size);
    const {width,height}=resolutions[size];
    for(const p of [plan,planV3("Lab",models)]) {
      const jobs=buildJobs(p,base,"lab");
      for(const j of jobs){
        assert.deepEqual(graphImageSize(j.graph),[width,height]);
        assert.equal(j.graph["90:78"].inputs.unet_name,MODELS[j.model]);
        assert.equal(j.graph["90:77"].inputs.text,p.frames[j.frame-1].positive);
        assert.equal(j.graph["90:75"].inputs.text,p.contentMode==="scenery"?sceneryNegative:"");
      }
    }
    for(const text of ["","manual"]) assert.equal(buildJobs(plan,base,"lab",1,undefined,undefined,undefined,text)[0].graph["90:75"].inputs.text,text);
  }
  assert.equal(resolveNegative("anima-034e").text,ANIMA_NEGATIVE);
  assert.equal(repeatNegative({contentMode:"scenery",negativeSource:"scenery"}).text,sceneryNegative);
});

test("NS-068B selection persists without leaking character constraints or private draft",()=>{
  const f=defaultForm();
  f.theme="character theme";f.poseMode="auto";f.depthMode="auto";f.promptEvolution=true;
  f.global.framing="full";f.collectionFormat="transformation";
  const before=buildStartRequest(f);
  f.contentMode="scenery";f.sceneryTheme="sea";f.sceneryFormat="thematic";
  const r=buildStartRequest(f);
  assert.equal(r.collectionFormat,"thematic");
  assert.equal(r.theme,"sea");
  assert.doesNotMatch(JSON.stringify(r),/character|poseSelection|composition|depthConditioning|promptEvolution/);
  assert.throws(()=>buildStartRequest(f,{frames:2,mode:"auto",reference:"",text:"PRIVATE"}));
  f.sceneryDirection="cinematic";
  const restored=restoreGeneration(JSON.stringify(generationSettings(f)));
  assert.equal(restored.contentMode,"scenery");
  assert.equal(restored.sceneryDirection,"cinematic");
  assert.equal(({...defaultForm(),...restoreGeneration("{}")}).contentMode,"character");
  f.contentMode="character";
  assert.deepEqual(buildStartRequest(f),before);
  assert.throws(()=>parseContentMode(null));
});

test("NS-068B scenery semantics, Winter Silence, UI and legacy contracts",()=>{
  for(const text of [bad,"an adult woman by the lake","a human silhouette","desktop icons and taskbar","lock screen clock"])
    assert.throws(()=>validatePlan(sample(text),opts),ArtworkError);
  for(const text of [winter,"Cliff face. A wall of rock.","The moon hangs over a deserted city, no human silhouettes.","A luminous arc."])
    assert.deepEqual(sceneryErrors(text),[]);
  assert.throws(()=>validatePlan(sample(),{models}));
  assert.throws(()=>validatePlan(planV3("Lab",models),opts));
  assert.throws(()=>validatePlan({...sample(),contentMode:"scenery"},{models,contentMode:"character"}));
});

for(const enhanced of [false,true]) test("NS-068B isolated schema, prompt and single correction, enhanced="+enhanced,async t=>{
  const e=await reliabilityEnv(t);
  const file=join(e.root,"calls");
  for(const resolutionProfile of ["desktop","wallpaper","standard"] as const){
    const r=await generateBatch({...opts,enhanced,requireReference:enhanced,resolutionProfile,preferences:"PRIVATE",
      theme:"open sky",collectionFormat:"thematic",launcher:fake(sample(bad),file)});
    assert.equal(r.plans[0].frames[0].positive,winter);
    assert.equal(r.plans[0].contentMode,"scenery");
    const calls=(await readFile(file,"utf8")).trim().split("\n").slice(-2).map(s=>JSON.parse(s));
    assert.equal(calls.length,2);
    for(const {prompt,schema,args,skill} of calls){
      assert.doesNotMatch(prompt+JSON.stringify(schema),banned);
      assert.equal(skill,false);
      assert.doesNotMatch(args.join(" "),/mcp_servers.anima/);
      assert.equal(prompt.includes("Anima/composition"),enhanced);
      assert.equal(prompt.includes("taskbar"),resolutionProfile==="desktop");
      assert.equal(prompt.includes("lock screen"),resolutionProfile==="wallpaper");
      assert.match(prompt,/open sky/);
    }
    assert.doesNotMatch(calls[0].prompt,/curtains/i);
    assert.match(calls[1].prompt,/Correct the following/);
  }
  assert.equal((await generatePlan({...opts,enhanced,launcher:fake()})).plan.contentMode,"scenery");
});

test("NS-068B cancellation before correction and unsupported features",async()=>{
  const controller=new AbortController();
  let calls=0;
  await assert.rejects(generateBatch({...opts,signal:controller.signal,launcher:fake(sample(bad)),
    onAttempt:async()=>{calls++;controller.abort(new Error("stop"));}}),/stop/);
  assert.equal(calls,1);
  await assert.rejects(generateBatch({...opts,order:{},launcher:fake()}));
  await assert.rejects(generateBatch({...opts,artDirection:"character",launcher:fake()}));
});

test("NS-068B public memory is partitioned before limit, private batch wins",async t=>{
  const e=await reliabilityEnv(t);
  for(const id of ["PRIVATE","public","character"]){
    const dir=await e.make(id);
    const path=join(dir,"collection.json");
    const m=JSON.parse(await readFile(path,"utf8"));
    if(id!=="character")m.generation={contentMode:"scenery"};
    await writeFile(path,JSON.stringify(m));
  }
  const b=join(e.batchesDir,"private");
  await mkdir(b,{recursive:true});
  await writeFile(join(b,"batch-plan.json"),JSON.stringify({customCollection:true,collectionIds:["PRIVATE"]}));
  const recent=(await planningHistory(e.collectionsDir,1,e.batchesDir,"scenery")).collections;
  assert.deepEqual(sceneryMemory(recent).ids,["public"]);
  assert.deepEqual((await planningHistory(e.collectionsDir)).collections.map(c=>c.id),["character"]);
});

test("NS-068B API preview, isolated start, CLI replay, two repeats and mobile publishing",async t=>{
  const e=await reliabilityEnv(t);
  const {collectionsDir,batchesDir}=e;
  const graphs:Graph[]=[];
  const image=await sharp({create:{width:1440,height:2560,channels:3,background:"black"}}).png().toBuffer();
  const runner=new AutopilotRunner({collectionsDir,batchesDir,baseGraph:e.graph,client:{...e.client,
    download:async()=>image,submit:async g=>{graphs.push(g);return e.client.submit();}},
    plan:async o=>{
      assert.equal(o.contentMode,"scenery");assert.equal(o.preferences,undefined);assert.equal(o.scenes,undefined);
      return generateBatch({...o,launcher:fake()});
    }});
  const app=buildApp({runner,collectionsDir,batchesDir,comfyUrl:"http://unused",port:8787,publishingDir:join(e.root,"pub")});
  t.after(()=>app.close());
  const post=(url:string,payload:object)=>app.inject({method:"POST",url,headers:H,payload});
  const body={contentMode:"scenery",frames:2,imageModels:{mode:"custom",perScene:models},resolutionProfile:"wallpaper",planningMode:"enhanced",requireReference:true};
  for(const change of [{artDirection:"character"},{contentMode:"bad"},{poseSelection:"auto"},{depthConditioning:"auto"},
    {collectionFormat:"same-heroine"},{collectionFormat:"transformation"},{customCollection:true},{reference:"PRIVATE"},{composition:{}},{promptEvolution:true}])
    assert.equal((await post("/api/autopilot/start",{...body,...change})).statusCode,400);
  const p=(await post("/api/autopilot/preview",body)).json();
  assert.deepEqual([p.contentMode,p.size,p.taste,p.evolution,p.negative],["scenery",[1440,2560],"off","off","scenery"]);
  const res=await post("/api/autopilot/start",body);
  assert.equal(res.statusCode,202,res.body);
  await until(()=>!runner.active);
  assert.equal(runner.state.status,"completed",JSON.stringify(runner.state));
  const id=runner.state.collectionId!;
  const mobile=await draftSources(collectionsDir,batchesDir,id);
  assert.equal((await mobile.initial()).contentMode,"scenery");
  const path=join(collectionsDir,id,"prompt-plan.json");
  const cli=spawnSync(process.execPath,["--import","tsx","scripts/autopilot.ts","--plan",path],{encoding:"utf8"});
  assert.equal(cli.status,0,cli.stderr);assert.match(cli.stdout,/Content: scenery/);
  for(const sourceVariant of [1,2]){
    const response=await post("/api/collections/"+id+"/frames/1/regenerate",{sourceVariant});
    assert.equal(response.statusCode,202,response.body);
    await until(()=>!runner.active);
    assert.equal(runner.state.status,"completed");
  }
  const side=JSON.parse(await readFile(join(collectionsDir,id,"scene-01-v03.json"),"utf8"));
  assert.equal(side.negativeSource,"scenery");
  assert.equal(side.contentMode,"scenery");
  assert.equal(graphs.length,4);
  for(const graph of graphs) assert.equal(graph["90:75"].inputs.text,sceneryNegative);
});

test("Desktop Scenery uses a separate saved pass and keeps Native strict", async t => {
  const { collectionsDir, batchesDir, graph, client, root } = await reliabilityEnv(t);
  const old = process.env.NEUROSTUDIO_PREMIUM;
  process.env.NEUROSTUDIO_PREMIUM = "1";
  t.after(() => {
    if (old === undefined) delete process.env.NEUROSTUDIO_PREMIUM;
    else process.env.NEUROSTUDIO_PREMIUM = old;
  });
  const runner = new AutopilotRunner({collectionsDir,batchesDir,baseGraph:graph,client,
    plan:async()=>{ throw Error("preview cannot generate"); }});
  const app = buildApp({runner,collectionsDir,batchesDir,comfyUrl:"http://unused",port:8787,publishingDir:join(root,"pub")});
  t.after(()=>app.close());
  const preview = (extra: object) => app.inject({method:"POST",headers:H,url:"/api/autopilot/preview",
    payload:{contentMode:"scenery",frames:2,resolutionProfile:"desktop",imageModels:{mode:"only",model:models[0]},...extra}});
  assert.deepEqual((await preview({})).json().size,[2560,1440]);
  for (const profile of ["gentle","balanced"] as const) {
    const premium = {premium:true,enhancement:{profile,policy:"always"}};
    assert.deepEqual((await preview(premium)).json().size,[1280,720]);
    assert.equal((await preview({...premium,imageModels:{mode:"custom",perScene:models}})).statusCode,400);
    assert.equal((await preview({...premium,resolutionProfile:"wallpaper"})).statusCode,400);
    const {sceneryPass} = await import("../src/collection.ts");
    const {checkDesktopGraph} = await import("../src/comfy.ts");
    const saved = {contentMode:"scenery",resolutionProfile:"desktop",width:1280,height:720,
      sceneryPremium:profile,theme:null,composition:null,imageModels:{mode:"auto",models:[models[0]]}} as const;
    const pass = withResolution(graph,"desktop",true);
    assert.throws(()=>checkDesktopGraph(pass));
    assert.throws(()=>checkDesktopGraph(withResolution(graph,"desktop"),undefined,true));
    const generation = {...saved,imageModels:{mode:"auto" as const,models:[models[0]]}};
    checkDesktopGraph(pass,undefined,sceneryPass(generation,models[0]));
    assert.throws(()=>sceneryPass({...generation,contentMode:"character"},models[0]));
    assert.throws(()=>sceneryPass(generation,models[1]));
  }
});
