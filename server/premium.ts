import {isDeepStrictEqual} from "node:util";
import {createHash,randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import sharp from "sharp";
import {MODELS,graphImageSize,type Graph,type ComfyClient} from "../src/comfy.ts";
import {writeAtomic} from "../src/persistence.ts";
import {readCollection,safeImagePath} from "./collections.ts";

export const qualityEnabled=()=>process.env.NEUROSTUDIO_QUALITY==="1";
const hash=(png:Buffer)=>createHash("sha256").update(png).digest("hex");
const node=(class_type:string,inputs:Graph[string]["inputs"])=>({class_type,inputs});
export function premiumGraph(g:Graph,w:number,h:number,image:string):Graph {
 const sampler=g["90:76"]?.inputs;
 const size=graphImageSize(g);
 if(!["768x1152","1152x768","720x1280","1280x720"].includes(w+"x"+h)||
    size?.[0]!==w||size[1]!==h||g["90:74"]?.inputs.batch_size!==1)
   throw Error("Размер PNG или графа не подходит для Premium.");
 if(g["90:78"]?.inputs.unet_name!==MODELS["crimson-oath-v03"]||
    g["90:71"]?.inputs.clip_name!=="animij_s1_txt.safetensors"||
    g["90:72"]?.inputs.vae_name!=="qwen_image_vae.safetensors"||
    g["90:71"].inputs.type!=="stable_diffusion"||!Number.isSafeInteger(sampler.seed)||
    !["75","77"].every(k=>typeof g["90:"+k]?.inputs.text==="string"))
   throw Error("Нужен сохранённый граф Crimson Oath v0.3 с исходными текстами.");
 const vae=["90:72",0],clip=["90:71",0];
 return {
  "90:71":node("CLIPLoader",{clip_name:g["90:71"].inputs.clip_name,type:"stable_diffusion",device:"default"}),
  "90:72":node("VAELoader",{vae_name:g["90:72"].inputs.vae_name}),
  "90:78":node("UNETLoader",{unet_name:MODELS["crimson-oath-v03"],weight_dtype:"default"}),
  "90:75":node("CLIPTextEncode",{text:g["90:75"].inputs.text,clip}),
  "90:77":node("CLIPTextEncode",{text:g["90:77"].inputs.text,clip}),
  source:node("LoadImage",{image}),
  double:node("ImageScale",{image:["source",0],upscale_method:"lanczos",crop:"disabled",width:w*2,height:h*2}),
  encode:node("VAEEncode",{pixels:["double",0],vae}),
  "90:76":node("KSampler",{model:["90:78",0],seed:sampler.seed,positive:["90:77",0],negative:["90:75",0],
   latent_image:["encode",0],steps:18,cfg:4,sampler_name:"er_sde",scheduler:"simple",denoise:.22}),
  "90:73":node("VAEDecode",{samples:["90:76",0],vae}),
  premium:node("SaveImage",{images:["90:73",0],filename_prefix:"NeuroStudio/Premium/"+randomUUID()})
 };
}

export function memoryCheck(device:any){
 const minimum=1024**3;
 if(!(device?.vram_free>=minimum)) throw Error("Premium · свободно "+(device?.vram_free??"нет данных")+" байт, порог "+minimum);
 return {minimum,free:device.vram_free,torchReserved:device.torch_vram_total,torchFree:device.torch_vram_free};
}

type Client=Pick<ComfyClient,"systemStats"|"submit"|"download"|"waitForImages"|"checkDependencies"> & Partial<Pick<ComfyClient,"uploadImage">>;
type RecordV1={source:string;sha:string;status:"queued"|"sending"|"submitted"|"done"|"failed";promptId?:string;
 graph:Graph;memory?:ReturnType<typeof memoryCheck>;started?:number;seconds?:number;result?:string;error?:string};
function verifyExecution(graph:Graph,id:string|undefined,history:unknown){
 const prompt=(history as {prompt?:unknown[]})?.prompt;
 const executed=prompt?.[2] as Graph|undefined;
 if(!id || prompt?.[1]!==id || !executed ||
    Object.keys(graph).some(key=>graph[key].class_type!==executed[key]?.class_type ||
      !isDeepStrictEqual(graph[key].inputs,executed[key]?.inputs)))
   throw Error("История ComfyUI не совпадает с заданием");
}
export async function inspect(root:string,id:string,file:string){
 const src=safeImagePath(root,id,file);
 if(!src||!/^\w[\w.-]*$/.test(id)||typeof file!=="string") throw Error("Нет исходника");
 const c=await readCollection(root,id);
 const frame=c?.frames.find(f=>f.image===file && f.status==="done");
 if(!frame) throw Error("Исходник не готов");
 const side=JSON.parse(await readFile(src.replace(/png$/,"json"),"utf8"));
 const png=await readFile(src), sha=hash(png);
 const {width:w,height:h,format}=await sharp(png).metadata();
 if(format!=="png"||side.model!=="crimson-oath-v03"||side.seed!==side.graph?.["90:76"]?.inputs.seed||
   side.seed!==frame.seed||side.model!==frame.model||side.frame!==frame.frame||side.variant!==frame.variant) throw Error("Данные кадра расходятся");
 if(side.history?.prompt)verifyExecution(side.graph,frame.promptId??side.promptId,side.history);
 const graph=premiumGraph(side.graph,w,h,sha+".png");
 const path=src+".premium.json",output=src+".premium.png";
 const old:RecordV1|undefined=await readFile(path,"utf8").then(JSON.parse,e=>{if(e.code!=="ENOENT")throw e;});
 if(old && (old.sha!==sha||old.source!==file)) throw Error("Источник изменился");
 if(old){
  graph.source= node("LoadImage",{image:old.graph.source.inputs.image});
  graph.premium.inputs.filename_prefix=old.graph.premium.inputs.filename_prefix;
  if(!isDeepStrictEqual(old.graph,graph))throw Error("Граф Premium изменился");
 }
 if(old?.status==="done"&&hash(await readFile(output))!==old.result) throw Error("Нарушена целостность Premium");
 return {path,output,png,w,h,record:old??{source:file,sha,graph,status:"queued"} as RecordV1,old};
}

export async function improve(client:Client,root:string,id:string,files:string[],check:()=>void){
 if(!qualityEnabled()||!Array.isArray(files)||!files.length||files.length>64)throw Error("Проверьте выбор Premium");
 const selected=[...new Set(files)];
 for(const file of selected){
  const {path,old,record}=await inspect(root,id,file);
  if(!old)await writeAtomic(path,JSON.stringify(record));
 }
 for(const file of selected){
  check();
  const {path,output,png,w,h,record:r}=await inspect(root,id,file);
  if(r.status==="done")continue;
  if(r.status==="sending")throw Error("Отправка не подтверждена. Сверьте историю ComfyUI.");
  const save=()=>writeAtomic(path,JSON.stringify(r,null,2));
  if(!r.promptId){
   r.memory=memoryCheck((await client.systemStats()).devices[0]);
   const uploaded=await client.uploadImage!(png,r.sha+".png","premium");
   r.graph.source.inputs.image=[uploaded.subfolder,uploaded.name].filter(Boolean).join("/");
   const {source,...deps}=r.graph;
   const errors=await client.checkDependencies(deps);
   if(errors.length)throw Error(errors.join(", "));
   check();
   r.status="sending";r.started=Date.now();delete r.error;await save();
   r.promptId=await client.submit(r.graph,randomUUID(),String(r.graph["90:75"].inputs.text));
   r.status="submitted";await save();
  }
  try{
   const {images,history}=await client.waitForImages(r.promptId);
   verifyExecution(r.graph,r.promptId,history);
   if(images.length!==1)throw Error("Ожидался один результат");
   const result=await client.download(images[0]);
   const meta=await sharp(result).metadata();
   if(meta.width!==2*w||meta.height!==2*h||meta.format!=="png")throw Error("Размер результата Premium расходится");
   await sharp(result).stats();
   await writeAtomic(output,result);
   r.result=hash(result);r.status="done";r.seconds=(Date.now()-r.started!)/1000;
   await save();
  }catch(e){
   r.error=String(e);
   if(r.error.startsWith("Error: Generation failed:")){r.status="failed";delete r.promptId;}
   await save();throw e;
  }
 }
}
