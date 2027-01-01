import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {premiumGraph, memoryCheck} from "../server/premium.ts";
import {MODELS,type Graph} from "../src/comfy.ts";
const node=(class_type:string,inputs:object)=>({class_type,inputs});
const source = {
 "90:71":node("CLIPLoader",{clip_name:"animij_s1_txt.safetensors",type:"stable_diffusion"}),
 "90:72":node("VAELoader",{vae_name:"qwen_image_vae.safetensors"}),
 "90:75":node("CLIPTextEncode",{text:"",clip:["90:71",0]}),
 "90:77":node("CLIPTextEncode",{text:"portrait",clip:["90:71",0]}),
 "90:78":node("UNETLoader",{unet_name:MODELS["crimson-oath-v03"]}),
 "90:76":node("KSampler",{latent_image:["90:74",0],seed:1,positive:["90:77",0],negative:["90:75",0]}),
 "90:74":node("EmptyLatentImage",{width:768,height:1152,batch_size:1})
} as Graph;
test("Premium preserves explicit blank, drops adapters and rejects wrong size or checkpoint",()=>{
 const g=premiumGraph({...source,apply:node("AnimaLLLiteApply",{}) as Graph[string]},768,1152,"a.png");
 assert.equal(g["90:75"].inputs.text,"");
 assert.equal(g["90:76"].inputs.denoise,.22);
 assert.equal(premiumGraph(source,768,1152,"a.png","gentle")["90:76"].inputs.denoise,.14);
 assert.ok(!g.apply);
 assert.throws(()=>premiumGraph(source,1152,768,"a.png"));
 assert.throws(()=>premiumGraph({...source,"90:78":source["90:71"]},768,1152,"a.png"));
 assert.throws(()=>premiumGraph(source,1440,2560,"a.png"));
 assert.throws(()=>memoryCheck({vram_free:1,torch_vram_total:16e9}));
});
for(const id of ["1B","2B","3A","4A"]){
 const path="local/083/"+id+"-executed.json";
 test("NS-083 reference "+id,{skip:!existsSync(path)},()=>{
 const ref=JSON.parse(readFileSync(path,"utf8"));
 const w=ref.double.inputs.width/2,h=ref.double.inputs.height/2;
 const g=premiumGraph({...ref,"90:74":node("EmptyLatentImage",{width:w,height:h,batch_size:1}),"90:76":node("KSampler",{...ref["90:76"].inputs,latent_image:["90:74",0]})},w,h,ref.source.inputs.image);
 for(const key of Object.keys(g)) if(key!=="premium") assert.deepEqual(g[key].inputs,ref[key].inputs);
 });
}
import {mkdtemp,writeFile,rm,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,dirname,basename} from "node:path";
import sharp from "sharp";
import {improve,inspect} from "../server/premium.ts";
test("restart queries the submitted ID, cancelled batch and completed derivatives never resubmit",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"ns098-")),file="scene-01.png";
 const previous=process.env.NEUROSTUDIO_QUALITY;
 try {
  process.env.NEUROSTUDIO_QUALITY="1";
  const png=await sharp({create:{width:768,height:1152,channels:3,background:"red"}}).png().toBuffer();
  const frame={frame:1,variant:1,seed:1,model:"crimson-oath-v03",png:file,status:"done"};
  await writeFile(join(dir,file),png);
  await writeFile(join(dir,"scene-01.json"),JSON.stringify({...frame,graph:source}));
  await writeFile(join(dir,"collection.json"),JSON.stringify({frames:[frame],status:"done",concept:{title:"test"}}));
  let count=0,waiting=true,wrong=true;
  let submitted:unknown;
  const start=(check=()=>{})=>improve({
   async systemStats(){return {system:{comfyui_version:"test"},devices:[{vram_free:2**33}]}},
   async uploadImage(){return {name:"a.png",subfolder:"",type:"input"}},
   async submit(g){submitted=g;count++;return "one"},
   async checkDependencies(){return []},
   async waitForImages(id){assert.equal(id,"one");if(waiting)throw Error("offline");return {images:[{filename:"a",subfolder:"",type:"output"}],history:{prompt:[0,wrong?"other":"one",submitted]}}},
   async download(){return sharp(png).resize(1536,2304).png().toBuffer()}
  },dirname(dir),basename(dir),[file,file],check);
  await assert.rejects(start(()=>{throw Error("stop")}),/stop/);
  assert.equal(count,0);
  await assert.rejects(start(),/offline/);
  waiting=false;await assert.rejects(start(),/История ComfyUI/);
  wrong=false;await start();await start();
  assert.equal(count,1);
  assert.equal((await inspect(dirname(dir),basename(dir),file)).old?.status,"done");
  assert.deepEqual(await readFile(join(dir,file)),png);
 } finally {
  if(previous===undefined)delete process.env.NEUROSTUDIO_QUALITY;else process.env.NEUROSTUDIO_QUALITY=previous;
  await rm(dir,{recursive:true});
 }
});
import {prefer} from "../server/premium.ts";
test("lost submit, recovery after restart and retrying download keep a single operation",async()=>{
 const folder=await mkdtemp(join(tmpdir(),"ns-recovery-")),file="scene-01.png";
 const old=process.env.NEUROSTUDIO_PREMIUM;
 process.env.NEUROSTUDIO_PREMIUM="1";
 const root=dirname(folder),id=basename(folder);
 try{
  const png=await sharp({create:{width:768,height:1152,channels:3,background:"blue"}}).png().toBuffer();
  const frame={frame:1,variant:1,seed:1,model:"crimson-oath-v03",png:file,status:"done"};
  await writeFile(join(folder,file),png);
  await writeFile(join(folder,"scene-01.json"),JSON.stringify({...frame,graph:source}));
  await writeFile(join(folder,"collection.json"),JSON.stringify({frames:[frame],status:"done",concept:{title:"test"}}));
  let calls=0,offline=true,accepted=false,download=false;
  let prompt:unknown[]=[];
  const again=()=>improve({
   async systemStats(){return {system:{comfyui_version:"test"},devices:[{vram_free:2**33}]}},
   async uploadImage(){if(offline)throw Error("upload");return {name:"a.png",subfolder:"",type:"input"}},
   async submit(g,key){calls++;assert.ok(key);prompt=[1,"id",g];throw Error("lost")},
   async checkDependencies(){return []},
   async queue(){return {queue_running:[],queue_pending:[]}},
   async recentHistory(){return accepted?{id:{prompt}}:{} as Record<string,{prompt:unknown[]}>},
   async waitForImages(){return {images:[{filename:"img",subfolder:"",type:"output"}],history:{prompt}}},
   async download(){if(!download)throw Error("download");return sharp(png).resize(1536,2304).png().toBuffer()}
  },root,id,[file],()=>{});
  await assert.rejects(again(),/upload/);assert.equal(calls,0);
  offline=false;await assert.rejects(again(),/lost/);
  await assert.rejects(again(),/подтверждения/);
  accepted=true;await assert.rejects(again(),/download/);
  download=true;await again();await again();assert.equal(calls,1);
  for(const choice of ["premium","original","reset"]){
   await prefer(root,id,file,choice);
   assert.equal(await selection(root,id,file),choice==="premium"?"balanced":choice);
  }
  const record=join(folder,file+".premium.json");
  const original=await readFile(record);
  const tampered=JSON.parse(original.toString());
  tampered.graph.source.inputs.image="other.png";
  await writeFile(record,JSON.stringify(tampered));
  await assert.rejects(again(),/исходное изображение/);
  await writeFile(record,original);
  await writeFile(join(folder,file+".premium.png"),png);
  await assert.rejects(again(),/целостность/);
 }finally{
  if(old===undefined)delete process.env.NEUROSTUDIO_PREMIUM;else process.env.NEUROSTUDIO_PREMIUM=old;
  await rm(folder,{recursive:true});
 }
});
test("no partial group on invalid final slot at sizes 1/4/16/64",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"ns-preflight-")),old=process.env.NEUROSTUDIO_PREMIUM;
 process.env.NEUROSTUDIO_PREMIUM="1";
 try{
  const png=await sharp({create:{width:768,height:1152,channels:3,background:"red"}}).png().toBuffer();
  const frames=Array.from({length:64},(_,i)=>({frame:i+1,variant:1,seed:1,model:"crimson-oath-v03",png:"scene-"+String(i+1).padStart(2,"0")+".png",status:"done"}));
  await writeFile(join(dir,"collection.json"),JSON.stringify({frames,status:"done",concept:{title:"group"}}));
  for(const f of frames){
   await writeFile(join(dir,f.png),png);
   await writeFile(join(dir,f.png.replace("png","json")),JSON.stringify({...f,graph:source}));
  }
  for(const n of [1,4,16,64]){
   const files=frames.slice(0,n).map(f=>f.png);
   const last=join(dir,files.at(-1)!.replace("png","json"));
   const original=await readFile(last);
   await writeFile(last,"{");
   await assert.rejects(improve({} as never,dirname(dir),basename(dir),files,()=>{}),SyntaxError);
   await writeFile(last,original);
   assert.ok(!existsSync(join(dir,files[0]+".premium.json")));
   assert.ok(!existsSync(join(dir,files[0]+".premium-group.json")));
   const missing=join(dir,files.at(-1)!);
   await rm(missing);
   await assert.rejects(improve({} as never,dirname(dir),basename(dir),files,()=>{}));
   await writeFile(missing,png);
   assert.ok(!existsSync(join(dir,files[0]+".premium.json")));
  }
  let calls=0,cancelled=false;
  const output=await sharp(png).resize(1536,2304).png().toBuffer();
  let prompt:unknown[]=[];
  const series=(n:number,stop=0)=>improve({
    async systemStats(){return {system:{comfyui_version:"test"},devices:[{vram_free:2**33}]}},
    async checkDependencies(){return []},
    async uploadImage(){return {name:"a.png",subfolder:"",type:"input"}},
    async submit(graph){calls++;prompt=[1,String(calls),graph];return String(calls)},
    async waitForImages(){return {images:[{filename:"img",subfolder:"",type:"output"}],history:{prompt}}},
    async download(){return output}
  },dirname(dir),basename(dir),frames.slice(0,n).map(f=>f.png),()=>{if(cancelled)throw Error("stop")},
    (_,status,count)=>{if(status==="done"&&count===stop)cancelled=true});
  await assert.rejects(series(4,1),/stop/);
  assert.equal(calls,1);
  cancelled=false;
  const {pending,restore}=await import("../server/premiumGroups.ts");
  const groups=()=>pending(dirname(dir),basename(dir));
  const first=(await groups()).groups[0];
  assert.equal(first.items[0].status,"done");
  assert.equal(first.items[1].status,"queued");
  const metadata=join(dir,frames[0].png+".premium.json");
  const original=await readFile(metadata);
  await rm(metadata);
  await assert.rejects(series(1),/Нет записи операции/);
  assert.equal(calls,1);
  await writeFile(metadata,original);
  const key="11111111-2222-3333-4444-555555555555";
  const path=join(dir,frames[0].png+".premium-group.json");
  await writeFile(path,JSON.stringify({group:key,plan:{[frames[0].png]:first.items[0].sha}}));
  await rm(join(dir,frames[0].png));
  assert.equal((await groups()).groups.length,2);
  assert.equal((await groups()).groups.length,2);
  await writeFile(join(dir,frames[0].png),png);
  assert.equal((await restore(dirname(dir),basename(dir),key)).history[0].event,"R1");
  await writeFile(join(dir,"premium-"+key+".json"),"{");
  assert.deepEqual((await groups()).errors,[key]);
  assert.deepEqual((await groups()).groups.map(b=>b.group),[first.group]);
  for(const n of [1,4,16,64]){
   await series(n);assert.equal(calls,n);
  }
 }finally{
  if(old===undefined)delete process.env.NEUROSTUDIO_PREMIUM;else process.env.NEUROSTUDIO_PREMIUM=old;
  await rm(dir,{recursive:true});
 }
});

import {mkdir} from "node:fs/promises";
import type {TestContext} from "node:test";
import {selection,verifiedRetryChoice} from "../server/premium.ts";
import {pending} from "../server/premiumGroups.ts";


test("Premium after recovery verifies the passing attempt and keeps it separate",async t=>{
 const f=await premiumFixture(t);
 for(const key of ["NEUROSTUDIO_RECOVERY","NEUROSTUDIO_LOCAL_QUALITY"]){
  const prev=process.env[key];
  process.env[key]="1";
  t.after(()=>{if(prev===undefined)delete process.env[key];else process.env[key]=prev;});
 }
 const {createHash}=await import("node:crypto");
 const hash=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
 const path=join(f.folder,"scene-01.json");
 await writeFile(path,JSON.stringify({...JSON.parse(await readFile(path,"utf8")),promptId:"source"}));
 const retry=f.file+".retry-1.png";
 const graph=structuredClone(source);
 graph["90:76"].inputs.seed=7;
 const bytes=await sharp(f.first).resize(768,1152).png().toBuffer();
 const op={n:1,source:f.file,sourceSHA:hash(f.original),originalId:"source",graph,seed:7,state:"done",level:"Pass",
  result:hash(bytes),promptId:"attempt",history:{prompt:[1,"attempt",graph]},report:{flags:[]}};
 const save=(level:string)=>writeFile(f.src+".retry-1.json",JSON.stringify({...op,level}));
 const run=()=>f.invoke("balanced",undefined,undefined,retry);
 await writeFile(join(f.folder,retry),bytes);
 await save("Review");
 await assert.rejects(run());
 await save("Pass");
 process.env.NEUROSTUDIO_RECOVERY="0";
 await assert.rejects(run());
 process.env.NEUROSTUDIO_RECOVERY="1";
 assert.equal(f.state.submits,0);
 await run();await run();
 assert.equal(f.state.submits,1);
 assert.deepEqual((await inspect(f.root,f.id,retry)).verifiedOutput,f.first);
 await prefer(f.root,f.id,f.file,"retry-1");
 assert.deepEqual((await verifiedRetryChoice(f.root,f.id,f.file,"retry-1")).bytes,bytes);
 await prefer(f.root,f.id,f.file,"retry-1-balanced");
 assert.deepEqual((await verifiedRetryChoice(f.root,f.id,f.file,"retry-1-balanced")).bytes,f.first);
 await assert.rejects(verifiedRetryChoice(f.root,f.id,f.file,"retry-1"));
 assert.equal(existsSync(f.png),false);
 assert.deepEqual(await readFile(f.src),f.original);
 await writeFile(join(f.folder,retry),f.original);
 await assert.rejects(run());
 assert.equal(f.state.submits,1);
});

async function premiumFixture(t:TestContext){
 const root=await mkdtemp(join(tmpdir(),"ns-premium-"));
 const id="collection",file="scene-01.png",folder=join(root,id),src=join(folder,file);
 const old=process.env.NEUROSTUDIO_PREMIUM;
 process.env.NEUROSTUDIO_PREMIUM="1";
 t.after(async()=>{
  if(old===undefined)delete process.env.NEUROSTUDIO_PREMIUM;else process.env.NEUROSTUDIO_PREMIUM=old;
  await rm(root,{recursive:true});
 });
 await mkdir(folder);
 const image=(color:string,k:number)=>sharp({create:{width:768*k,height:1152*k,channels:3,background:color}}).png().toBuffer();
 const original=await image("gold",1),first=await image("red",2),second=await image("blue",2);
 const frame={frame:1,variant:1,seed:1,model:"crimson-oath-v03",png:file,status:"done"};
 await writeFile(src,original);
 await writeFile(join(folder,"scene-01.json"),JSON.stringify({...frame,graph:source}));
 await writeFile(join(folder,"collection.json"),JSON.stringify({frames:[frame],status:"done",concept:{title:"test"}}));
 const state={
  submits:0,downloads:0,history:{} as Record<string,{prompt:unknown[]}>,
  beforeUpload:async()=>{},lostSubmit:false,failed:false,cancel:false,progress:(_status:string)=>{},
  download:async(id:string)=>id==="1"?first:second
 };
 const invoke=(profile:"balanced"|"gentle"="balanced",release?:string,group?:string,selected=file)=>improve({
  async systemStats(){return {system:{comfyui_version:"test"},devices:[{vram_free:2**33}]};},
  async uploadImage(){await state.beforeUpload();return {name:"test.png",subfolder:"",type:"input"};},
  async checkDependencies(){return [];},
  async submit(graph){
   const key=String(++state.submits);
   state.history[key]={prompt:[1,key,graph]};
   if(state.lostSubmit)throw Error("accepted but offline");
   return key;
  },
  async queue(){return {queue_running:[],queue_pending:[]};},
  async recentHistory(){return state.history;},
  async promptHistory(key){return state.history[key]?{[key]:state.history[key]}:{};},
  async waitForImages(key){
   if(state.failed)throw Error("Generation failed: interrupted");
   return {images:[{filename:key,subfolder:"",type:"output"}],history:state.history[key]};
  },
  async download(image){state.downloads++;return state.download(image.filename);}
 },root,id,[selected],()=>{if(state.cancel)throw Error("owner stopped")},(_,status)=>state.progress(status),release,group,profile);
 return {root,id,folder,file,src,original,first,second,invoke,state,json:src+".premium.json",png:src+".premium.png"};
}

test("completed group, preferred PNG and a lost, malformed or inconsistent sidecar never trigger replacement",async t=>{
 const f=await premiumFixture(t);
 await f.invoke();
 assert.equal((await pending(f.root,f.id)).groups.length,0);
 await prefer(f.root,f.id,f.file,"premium");
 const pref=await readFile(f.src+".preferred.json");
 const record=JSON.parse(await readFile(f.json,"utf8"));
 await rm(f.json);
 await assert.rejects(f.invoke(),/Нет записи операции/);
 for(const malformed of ["{","null",JSON.stringify({...record,operation:undefined}),JSON.stringify({...record,status:"typo"}),JSON.stringify({...record,result:"a".repeat(64)}),
      JSON.stringify({...record,status:"submitted",promptId:undefined})]){
  await writeFile(f.json,malformed);
  await assert.rejects(f.invoke());
  assert.equal(await readFile(f.json,"utf8"),malformed);
 }
 assert.equal(f.state.submits,1);
 assert.deepEqual(await readFile(f.png),f.first);
 assert.deepEqual(await readFile(f.src+".preferred.json"),pref);
 await writeFile(f.json,JSON.stringify(record));
 await f.invoke("gentle");
 assert.equal(await selection(f.root,f.id,f.file),"balanced");
 await prefer(f.root,f.id,f.file,"premium","gentle");
 await writeFile(f.png,Buffer.from("broken"));
 await assert.rejects(f.invoke(),/целостность/);
 assert.equal(await readFile(f.png,"utf8"),"broken");
 await f.invoke("gentle");
 assert.equal(await selection(f.root,f.id,f.file),"gentle");
 assert.deepEqual(await readFile(f.src+".gentle.premium.png"),f.second);
 assert.deepEqual(await readFile(f.src),f.original);
 assert.equal(f.state.submits,2);
});

test("loss of both derivative files does not forget a completed operation",async t=>{
 const f=await premiumFixture(t);
 await f.invoke();
 await rm(f.png);await rm(f.json);
 await assert.rejects(f.invoke(),/Нет записи операции/);
 assert.equal(f.state.submits,1);
 assert.equal(existsSync(f.json),false);
});

test("missing output can only be downloaded from verified history with the saved checksum",async t=>{
 const f=await premiumFixture(t);
 await f.invoke();
 await prefer(f.root,f.id,f.file,"premium");
 const record=JSON.parse(await readFile(f.json,"utf8"));
 await rm(f.png);
 const history=f.state.history;
 f.state.history={};
 await assert.rejects(f.invoke("balanced",record.operation),/Нет подтверждения/);
 assert.equal(existsSync(f.png),false);
 f.state.history=history;
 f.state.download=async()=>f.second;
 await assert.rejects(f.invoke(),/целостность/);
 assert.equal(existsSync(f.png),false);
 f.state.download=async()=>f.first;
 await f.invoke();
 assert.deepEqual(await readFile(f.png),f.first);
 assert.equal(await selection(f.root,f.id,f.file),"balanced");
 assert.equal(f.state.submits,1);
});

test("crash after PNG publication closes with the prepared digest, without a second download",async t=>{
 const f=await premiumFixture(t);
 await f.invoke();
 const record=JSON.parse(await readFile(f.json,"utf8"));
 await writeFile(f.json,JSON.stringify({...record,status:"submitted"}));
 f.state.history={};
 await f.invoke();
 assert.equal(JSON.parse(await readFile(f.json,"utf8")).status,"done");
 assert.equal(f.state.downloads,1);
 assert.equal(f.state.submits,1);
});

test("parallel submission and a foreign PNG appearing while the graph runs cannot replace a result",async t=>{
 const f=await premiumFixture(t);
 f.state.download=async()=>{
  await assert.rejects(f.invoke(),/Группа уже выполняется/);
  await writeFile(f.png,f.second);
  return f.first;
 };
 await assert.rejects(f.invoke(),/целостность/);
 assert.deepEqual(await readFile(f.png),f.second);
 await assert.rejects(f.invoke(),/целостность/);
 assert.equal(f.state.submits,1);
});

test("a stale pre-submit backup cannot overrule an uncertain group, even after reopening",async t=>{
 const f=await premiumFixture(t);
 let queued="";
 f.state.beforeUpload=async()=>{queued=await readFile(f.json,"utf8")};
 f.state.lostSubmit=true;
 await assert.rejects(f.invoke(),/offline/);
 const actual=await readFile(f.json);
 const group=(await pending(f.root,f.id)).groups[0];
 assert.equal(group.items[0].status,"recover");
 assert.equal(JSON.parse(queued).status,"queued");
 f.state.lostSubmit=false;
 for(const status of ["queued","cancelled","failed"]){
  const stale=JSON.stringify({...JSON.parse(queued),status});
  await writeFile(f.json,stale);
  await assert.rejects(f.invoke(),/журналом группы/);
  await assert.rejects(f.invoke("balanced",undefined,group.group),/журналом группы/);
  assert.equal(await readFile(f.json,"utf8"),stale);
 }
 await writeFile(f.json,actual);
 await f.invoke("balanced",undefined,group.group);
 assert.deepEqual(await readFile(f.png),f.first);
 assert.equal(f.state.submits,1);
});

test("intentional cancellation before submit and a confirmed failed operation allow an explicit retry",async t=>{
 const f=await premiumFixture(t);
 f.state.progress=status=>{if(status==="sending")f.state.cancel=true};
 await assert.rejects(f.invoke(),/owner stopped/);
 assert.equal(f.state.submits,0);
 f.state.progress=()=>{};
 f.state.cancel=false;
 f.state.failed=true;
 await assert.rejects(f.invoke(),/Generation failed/);
 assert.equal(f.state.submits,1);
 f.state.failed=false;
 await f.invoke();
 assert.equal(f.state.submits,2);
 assert.deepEqual(await readFile(f.png),f.second);
});
