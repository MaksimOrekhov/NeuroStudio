import {batch,pending,persist,restore,settings,type Profile} from "./premiumGroups.ts";
const locks=new Set<string>();
import {isDeepStrictEqual} from "node:util";
import {createHash,randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import sharp from "sharp";
import {MODELS,graphImageSize,type Graph,type ComfyClient} from "../src/comfy.ts";
import {writeAtomic} from "../src/persistence.ts";
import {readCollection,safeImagePath} from "./collections.ts";

import {features} from "../src/features.ts";
export const qualityEnabled=()=>features().premium;
const hash=(png:Buffer)=>createHash("sha256").update(png).digest("hex");
const node=(class_type:string,inputs:Graph[string]["inputs"])=>({class_type,inputs});
export function premiumGraph(g:Graph,w:number,h:number,image:string,profile:Profile='balanced'):Graph {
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
   latent_image:["encode",0],steps:18,cfg:4,sampler_name:"er_sde",scheduler:"simple",denoise:settings(profile).denoise}),
  "90:73":node("VAEDecode",{samples:["90:76",0],vae}),
  premium:node("SaveImage",{images:["90:73",0],filename_prefix:"NeuroStudio/Premium/"+randomUUID()})
 };
}

export function memoryCheck(device:any){
 const minimum=1024**3;
 if(!(device?.vram_free>=minimum)) throw Error("Premium · свободно "+(device?.vram_free??"нет данных")+" байт, порог "+minimum);
 return {minimum,free:device.vram_free,torchReserved:device.torch_vram_total,torchFree:device.torch_vram_free};
}

type Client=Pick<ComfyClient,"systemStats"|"submit"|"download"|"waitForImages"|"checkDependencies"> & Partial<Pick<ComfyClient,"uploadImage"|"queue"|"recentHistory"|"promptHistory">>;
type RecordV1={source:string;sha:string;operation?:string;uploaded?:string;group?:string;preferred?:"original"|"premium";status:"running"|"cancelled"|"recover"|"queued"|"sending"|"submitted"|"done"|"failed";promptId?:string;
 graph:Graph;memory?:ReturnType<typeof memoryCheck>;started?:number;seconds?:number;result?:string;error?:string};
function verifyExecution(graph:Graph,id:string|undefined,history:unknown){
 const prompt=(history as {prompt?:unknown[]})?.prompt;
 const executed=prompt?.[2] as Graph|undefined;
 if(!id || prompt?.[1]!==id || !executed || Object.keys(executed).length!==Object.keys(graph).length ||
    Object.keys(graph).some(key=>graph[key].class_type!==executed[key]?.class_type ||
      !isDeepStrictEqual(graph[key].inputs,executed[key]?.inputs)))
   throw Error("История ComfyUI не совпадает с заданием");
}
export async function inspect(root:string,id:string,file:string,profile:Profile='balanced'){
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
 await sharp(png,{failOn:"warning"}).stats();
 const graph=premiumGraph(side.graph,w,h,sha+".png",profile);
 const prefix=src+(profile==="gentle"?".gentle":"")+".premium";
 const path=prefix+".json",output=prefix+".png";
 const old:RecordV1|undefined=await readFile(path,"utf8").then(JSON.parse,e=>{if(e.code!=="ENOENT")throw e;});
 if(old && (old.sha!==sha||old.source!==file)) throw Error("Источник изменился");
 if(old){
  if(old.uploaded && old.uploaded!==old.graph.source.inputs.image)
   throw Error("Ссылка на исходное изображение Premium изменилась");
  if(old.operation && old.graph.premium.inputs.filename_prefix!=="NeuroStudio/Premium/"+old.operation)
   throw Error("Идентификатор операции изменился");
  graph.source= node("LoadImage",{image:old.graph.source.inputs.image});
  graph.premium.inputs.filename_prefix=old.graph.premium.inputs.filename_prefix;
  if(!isDeepStrictEqual(old.graph,graph))throw Error("Граф Premium изменился");
 }
 if(old?.status==="done"&&hash(await readFile(output))!==old.result) throw Error("Нарушена целостность Premium");
 return {path,output,png,w,h,record:old??{source:file,sha,graph,status:"queued"} as RecordV1,old};
}


export async function selection(root:string,id:string,file:string){
 const src=safeImagePath(root,id,file);
 if(!src)throw Error("Недопустимый исходник");
 const current=await readFile(src+".preferred.json","utf8").then(JSON.parse,e=>{if(e.code!=="ENOENT")throw e;});
 if(!current){
  const legacy=await readFile(src+".premium.json","utf8").then(JSON.parse,e=>{if(e.code!=="ENOENT")throw e;});
  return legacy?.preferred==="premium"?"balanced":legacy?.preferred;
 }
 if(!["balanced","gentle","original","reset"].includes(current.choice))throw Error("Повреждён выбор версии");
 return current.choice;
}
type Progress = (file:string,status:RecordV1["status"],completed:number)=>void;
async function reconcile(client:Client,r:RecordV1){
 if(!client.queue||!client.recentHistory)throw Error("Для восстановления нужна связь с ComfyUI");
 const q=await client.queue();
 const history=r.promptId&&client.promptHistory?await client.promptHistory(r.promptId):await client.recentHistory();
 const matches=new Set<string>();
 for(const item of [...q.queue_running,...q.queue_pending,...Object.values(history).map(h=>h.prompt)]){
  if(!Array.isArray(item))continue;
  const [_,id,g]=item;
  if(id!==r.promptId&&g?.premium?.inputs?.filename_prefix!==r.graph.premium.inputs.filename_prefix)continue;
  if(r.promptId&&id!==r.promptId)throw Error("Идентификаторы Premium расходятся");
  verifyExecution(r.graph,id,{prompt:item});
  matches.add(id);
 }
 if(matches.size>1)throw Error("Найдено несколько заданий. Проверьте историю ComfyUI.");
 return [...matches][0];
}

export async function prefer(root:string,id:string,file:string,value:unknown,profile:Profile="balanced"){
 if(!qualityEnabled()||!["original","premium","reset"].includes(String(value))||typeof value!=="string")throw Error("Недоступная версия");
 const {path,old}=await inspect(root,id,file,profile);
 if(old?.status!=="done")throw Error("Premium ещё не готов");
 await writeAtomic(safeImagePath(root,id,file)!+".preferred.json",JSON.stringify({
  choice:value==="premium"?profile:value,sha:old.sha,result:old.result
 }));
 if(value==="reset")delete old.preferred;
 else old.preferred=value==="premium"?"premium":"original";
 await writeAtomic(path,JSON.stringify(old));
}

export async function improve(client:Client,root:string,id:string,files:string[],check:()=>void,
 progress:Progress=()=>{},release?:string,key?:string,profile:Profile="balanced"){
 if(!qualityEnabled()||!Array.isArray(files)||!files.length||files.length>64)throw Error("Проверьте выбор Premium");
 const lock=root+"/"+id.toLowerCase();
 if(locks.has(lock))throw Error("Группа уже выполняется");
 locks.add(lock);
 try{
 const selected=[...new Set(files)];
 const previous=key?await restore(root,id,key):undefined;
 if(previous&&(previous.finished||previous.settings.profile!==profile||selected.some(f=>!previous.items.some(i=>i.file===f))))throw Error("Проверьте группу");
 const incomplete=(await pending(root,id)).groups.filter(g=>g.settings.profile===profile);
 const plan:Record<string,string>={};
 for(const file of selected){
  check();
  const {record,old}=await inspect(root,id,file,profile);
  if(!old&&incomplete.some(g=>g.items.some(i=>i.file===file&&["sending","running","submitted","recover","done"].includes(i.status))))
    throw Error("Нет записи операции Premium. Сверьте историю и восстановите метаданные перед повтором.");
  if(previous&&previous.items.find(i=>i.file===file)?.sha!==record.sha)throw Error("Источник изменился после проверки группы");
  plan[file]=record.sha;
 }
 const b=previous??batch(id,plan,profile);
 b.started||=Date.now();
 b.history.push({time:Date.now(),event:previous?"resume":"start"});
 await persist(root,b);
 let completed=0;
 let current="";
 try{
 for(const item of b.items){
  const file=item.file;
  if(!selected.includes(file))continue;
  current=file;
  check();
  const {path,output,png,w,h,record:r}=await inspect(root,id,file,profile);
  if(item.sha!==r.sha)throw Error("Источник изменился после проверки группы");
  if(["sending","running","submitted","recover","done"].includes(item.status)&&(!r.operation||item.operation!==r.operation)&&r.status!=="done")
    throw Error("Нет подтверждения операции. Проверьте историю ComfyUI и восстановите метаданные.");
  const save=async(status:RecordV1["status"])=>{
   r.status=status;
   if(!item.skipped)await writeAtomic(path,JSON.stringify(r,null,2));
   item.status=status;
   item.operation=r.operation??item.operation;
   item.promptId=r.promptId;
   item.started??=r.started;
   if(status==="done")item.finished=Date.now();
   b.history.push({file,time:Date.now(),event:status,operation:item.operation,promptId:r.promptId});
   await persist(root,b);
   progress(file,status,completed);
  };
  item.skipped=r.status==="done";
  if(item.skipped){completed++;await save("done");continue;}
  r.group=b.group;
  if((!r.promptId && (r.status==="sending"||r.status==="recover")) || (r.promptId && client.promptHistory)){
   const found=await reconcile(client,r);
   if(found){r.promptId=found;await save("submitted");}
   else {
    r.operation??=String(r.graph.premium.inputs.filename_prefix).split("/").at(-1);
    if(release!==r.operation||selected.length!==1){
     await save("recover");
     throw Error("Нет подтверждения. Сверьте очередь и историю, затем повторите поиск или разрешите новую отправку.");
    }
    delete r.promptId;
    await save("cancelled");
   }
  }
  if(!r.promptId){
   r.operation=r.operation?randomUUID():item.operation;
   r.graph.premium.inputs.filename_prefix="NeuroStudio/Premium/"+r.operation;
   await save("queued");
   try{
    r.memory=memoryCheck((await client.systemStats()).devices[0]);
    const uploaded=await client.uploadImage!(png,r.sha+".png","premium");
    if(uploaded.type!=="input")throw Error("Ожидался файл ComfyUI input");
    r.uploaded=[uploaded.subfolder,uploaded.name].filter(Boolean).join("/");
    r.graph.source.inputs.image=r.uploaded;
    const {source,...deps}=r.graph;
    const errors=await client.checkDependencies(deps);
    if(errors.length)throw Error(errors.join(", "));
   }catch(e){r.error=String(e);await save("failed");throw e;}
   try{check();}catch(e){await save("cancelled");throw e;}
   r.started=Date.now();delete r.error;await save("sending");
   try{check();}catch(e){await save("cancelled");throw e;}
   try{r.promptId=await client.submit(r.graph,r.operation,String(r.graph["90:75"].inputs.text));}
   catch(e){r.error=String(e);await save("recover");throw e;}
   await save("submitted");
  }
  try{
   if(client.queue){
    const q=await client.queue();
    if(q.queue_running.some(item=>Array.isArray(item)&&item[1]===r.promptId))await save("running");
   }
   const {images,history}=await client.waitForImages(r.promptId);
   verifyExecution(r.graph,r.promptId,history);
   if(images.length!==1)throw Error("Ожидался один результат");
   const result=await client.download(images[0]);
   const meta=await sharp(result).metadata();
   if(meta.width!==2*w||meta.height!==2*h||meta.format!=="png")throw Error("Размер результата Premium расходится");
   await sharp(result,{failOn:"warning"}).stats();
   if(hash(await readFile(safeImagePath(root,id,file)!))!==r.sha)throw Error("Источник изменился при выполнении");
   await writeAtomic(output,result);
   r.result=hash(result);r.seconds=(Date.now()-r.started!)/1000;
   delete r.error;completed++;await save("done");
  }catch(e){
   r.error=String(e);
   if((e as Error).message.startsWith("Generation failed:")){delete r.promptId;await save("failed");}
   else await save("recover");
   throw e;
  }
 }
 if(b.items.every(i=>i.status==="done"))b.finished=Date.now();
 }catch(e){
  b.history.push({time:Date.now(),file:current,event:String(e)});
  throw e;
 }finally{await persist(root,b)}
 }finally{locks.delete(lock)}
}
