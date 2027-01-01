import assert from "node:assert/strict";
import {copyFile, mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test, {type TestContext} from "node:test";
import sharp from "sharp";
import {MODELS, type Graph} from "../src/comfy.ts";
import {io} from "../src/persistence.ts";
import {improve, inspect, prefer, selection} from "../server/premium.ts";
import {pending, type Profile} from "../server/premiumGroups.ts";

async function lab(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "ns-integrity-"));
  const id = "test", file = "scene-01.png", dir = join(root, id), src = join(dir, file);
  const old = process.env.NEUROSTUDIO_PREMIUM;
  process.env.NEUROSTUDIO_PREMIUM = "1";
  t.after(async () => {
    if (old === undefined) delete process.env.NEUROSTUDIO_PREMIUM;
    else process.env.NEUROSTUDIO_PREMIUM = old;
    await rm(root, {recursive:true});
  });
  await mkdir(dir);
  const graph: Graph = JSON.parse(await readFile("workflows/anima-crimson-oath.api.json","utf8"));
  Object.assign(graph["90:74"].inputs, {width:768,height:1152});
  graph["90:78"].inputs.unet_name = MODELS["crimson-oath-v03"];
  const frame = {frame:1,variant:1,seed:graph["90:76"].inputs.seed,model:"crimson-oath-v03",png:file,status:"done"};
  const png = (k:number,background:string) => sharp({create:{width:768*k,height:1152*k,channels:3,background}}).png().toBuffer();
  const original = await png(1,"green"), balanced = await png(2,"blue"), gentle = await png(2,"orange");
  await writeFile(src,original);
  await copyFile(src,join(root,"backup.png"));
  await writeFile(join(dir,"scene-01.json"),JSON.stringify({...frame,graph}));
  await writeFile(join(dir,"collection.json"),JSON.stringify({frames:[frame],status:"done",concept:{title:"fixture"}}));
  const history: Record<string,{prompt:unknown[]}> = {};
  const state = {calls:0,lost:false,accepted:async () => {}};
  const run = (profile:Profile="balanced",key?:string) => improve({
    async systemStats(){return {system:{comfyui_version:"test"},devices:[{vram_free:2**33}]};},
    async uploadImage(){return {name:"test.png",subfolder:"",type:"input"};},
    async checkDependencies(){return [];},
    async submit(g){
      const request = String(++state.calls);
      history[request] = {prompt:[1,request,structuredClone(g)]};
      await state.accepted();
      if(state.lost)throw Error("reply lost");
      return request;
    },
    async queue(){return {queue_running:[],queue_pending:[]};},
    async recentHistory(){return history;},
    async waitForImages(request){
      return {images:[{filename:request,subfolder:"",type:"output"}],history:history[request]};
    },
    async download({filename}){
      return (history[filename].prompt[2] as Graph)["90:76"].inputs.denoise===0.14 ? gentle : balanced;
    }
  },root,id,[file],()=>{},undefined,undefined,key,profile);
  return {state,run,root,id,file,dir,src,original,balanced,gentle,
    choose:(profile:Profile,value="premium")=>prefer(root,id,file,value,profile),
    chosen:()=>selection(root,id,file)};
}

// Inject a short write to the real atomic writer's temporary file, without filling a disk.
async function fullDisk(path:string, action:()=>Promise<void>){
  const normal = io.writeFile;
  io.writeFile = (async (file,data,...args)=>{
    if(String(file).startsWith(path+".")){
      await normal(file,"partial",{flag:"wx"});
      throw Object.assign(Error("test ENOSPC"),{code:"ENOSPC"});
    }
    return normal(file,data,...args);
  }) as typeof io.writeFile;
  try { await assert.rejects(action(),/test ENOSPC/); }
  finally { io.writeFile = normal; }
}

test("disk full after acceptance leaves one recoverable request and no partial result",async t=>{
  const f = await lab(t);
  const path = f.src+".premium.json";
  const normal = io.rename;
  f.state.accepted = async()=>{
    io.rename = async (from,to)=>{
      if(to===path)throw Object.assign(Error("test ENOSPC"),{code:"ENOSPC"});
      return normal(from,to);
    };
  };
  try { await assert.rejects(f.run(),/test ENOSPC/); }
  finally { io.rename=normal; }
  assert.equal(JSON.parse(await readFile(path,"utf8")).status,"sending");
  assert.ok(!(await readdir(f.dir)).some(name=>name.endsWith(".tmp")));
  const group = (await pending(f.root,f.id)).groups[0];
  await f.run("balanced",group.group);
  await f.run();
  assert.equal(f.state.calls,1);
  assert.deepEqual(await readFile(f.src+".premium.png"),f.balanced);
  assert.deepEqual(await readFile(f.src),f.original);
});

test("partial group and missing source block resume until repaired from backup",async t=>{
  const f = await lab(t);
  f.state.lost=true;
  await assert.rejects(f.run(),/reply lost/);
  f.state.lost=false;
  const key=(await pending(f.root,f.id)).groups[0].group;
  const group=join(f.dir,"premium-"+key+".json"), backup=join(f.root,"group.json");
  await copyFile(group,backup);
  await writeFile(group,'{"version":2,');
  await assert.rejects(f.run());
  assert.ok((await pending(f.root,f.id)).errors.includes(key));
  await copyFile(backup,group);
  await unlink(f.src);
  await assert.rejects(f.run("balanced",key));
  await copyFile(join(f.root,"backup.png"),f.src);
  await f.run("balanced",key);
  assert.equal(f.state.calls,1);
  assert.deepEqual(await readFile(f.src),f.original);
});

test("failed preference write and concurrent profile request do not overwrite the selected master",async t=>{
  const f=await lab(t);
  await f.run();
  await f.choose("balanced");
  f.state.accepted=async()=>{
    await assert.rejects(f.run("balanced"),/уже выполняется/);
  };
  await f.run("gentle");
  const file=f.src+".preferred.json", before=await readFile(file);
  await fullDisk(f.src+".preference-guard.json",()=>f.choose("gentle"));
  assert.equal(await f.chosen(),"balanced");
  await fullDisk(file,()=>f.choose("gentle"));
  assert.deepEqual(await readFile(file),before);
  await assert.rejects(f.chosen(),/журнал/);
  await f.choose("balanced");
  assert.equal(await f.chosen(),"balanced");
  await f.choose("gentle");
  assert.equal(await f.chosen(),"gentle");
  for(const p of ["gentle","balanced"] as const){
    const result=await inspect(f.root,f.id,f.file,p);
    assert.deepEqual(result.verifiedOutput,f[p]);
  }
  assert.deepEqual(await readFile(f.src),f.original);
  assert.equal(f.state.calls,2);
});

test("restoring an obsolete choice must not silently switch profiles",async t=>{
  const f=await lab(t);
  await f.run("gentle");
  await f.run();
  await f.choose("gentle");
  const file=f.src+".preferred.json", backup=join(f.root,"preferred.json");
  await copyFile(file,backup);
  await f.choose("balanced");
  assert.equal(await f.chosen(),"balanced");
  await copyFile(backup,file);
  await assert.rejects(f.chosen(),/журнал/);
  await f.choose("balanced");
  assert.equal(await f.chosen(),"balanced");
});

test("losing the current preference must not resurrect a profile after reset",async t=>{
  const f=await lab(t);
  await f.run("gentle");
  await f.run();
  await f.choose("gentle");
  await f.choose("balanced");
  await f.choose("balanced","reset");
  await unlink(f.src+".preferred.json");
  await assert.rejects(f.chosen(),/журнал/);
  await f.choose("balanced","reset");
  assert.equal(await f.chosen(),"reset");
  await unlink(f.src+".preference-guard.json");
  await assert.rejects(f.chosen(),/журнал/);
});

test("selected master remains bound to its original across source loss and replacement",async t=>{
  const f=await lab(t);
  await f.run();
  await f.choose("balanced");
  const guard=f.src+".preference-guard.json", before=await readFile(guard);
  await unlink(f.src);
  await assert.rejects(f.chosen());
  await writeFile(f.src,await sharp(f.original).negate().png().toBuffer());
  await assert.rejects(f.chosen(),/исходник/);
  await assert.rejects(f.run());
  assert.deepEqual(await readFile(guard),before);
  await copyFile(join(f.root,"backup.png"),f.src);
  assert.equal(await f.chosen(),"balanced");
  await f.run();
  assert.equal(f.state.calls,1);
  assert.deepEqual(await readFile(f.src+".premium.png"),f.balanced);
});
