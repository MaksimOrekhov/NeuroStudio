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
