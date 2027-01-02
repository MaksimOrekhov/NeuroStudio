import {retryReview} from "./recoveryReview.ts";
import {premiumSource,batch,persist,restore,settings,type Profile} from "./premiumGroups.ts";
import {isDeepStrictEqual} from "node:util";
import {createHash,randomUUID} from "node:crypto";
import {link,lstat,readFile,readdir,unlink,writeFile} from "node:fs/promises";
import {dirname,join} from "node:path";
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
 graph:Graph;history?:unknown;memory?:ReturnType<typeof memoryCheck>;started?:number;seconds?:number;result?:string;error?:string};
function verifyExecution(graph:Graph,id:string|undefined,history:unknown){
 const prompt=(history as {prompt?:unknown[]})?.prompt;
 const executed=prompt?.[2] as Graph|undefined;
 if(!id || prompt?.[1]!==id || !executed || Object.keys(executed).length!==Object.keys(graph).length ||
    Object.keys(graph).some(key=>graph[key].class_type!==executed[key]?.class_type ||
      !isDeepStrictEqual(graph[key].inputs,executed[key]?.inputs)))
   throw Error("История ComfyUI не совпадает с заданием");
}

const missingOperation="Нет записи операции Premium. Сохранены имеющиеся файлы. Сверьте историю и восстановите метаданные перед повтором.";
const invalidOperation="Повреждена запись операции Premium. Восстановите метаданные из копии.";
const invalidResult="Нарушена целостность Premium. Существующий файл сохранён.";

async function optionalFile(path:string){
 const info=await lstat(path).catch(e=>{if(e.code!=="ENOENT")throw e;});
 if(!info)return;
 if(!info.isFile())throw Error("Ожидался обычный файл Premium");
 return readFile(path);
}

// Prefer atomic publication. A normal rename can replace another result.
async function installResult(path:string,result:Buffer){
 const tmp=path+"."+randomUUID()+".tmp";
 try{
  await writeFile(tmp,result,{flag:"wx"});
  try{await link(tmp,path);}
  catch(e){
   if(!["EPERM","ENOTSUP","ENOSYS"].includes((e as NodeJS.ErrnoException).code??""))throw e;
   // Restricted Windows profiles can deny hard links. An interrupted write fails the SHA check.
   await writeFile(path,result,{flag:"wx",flush:true});
  }
 }catch(e){
  if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;
  if(!(await optionalFile(path))?.equals(result))throw Error(invalidResult);
 }finally{await unlink(tmp).catch(e=>{if(e.code!=="ENOENT")throw e;});}
}

async function verifyResult(data:Buffer,w:number,h:number){
 const meta=await sharp(data).metadata();
 if(meta.width!==2*w||meta.height!==2*h||meta.format!=="png")throw Error("Размер результата Premium расходится");
 await sharp(data,{failOn:"warning"}).stats();
}

async function readOperation(path:string):Promise<RecordV1|undefined>{
 const data=await optionalFile(path);
 if(!data)return;
 let r:RecordV1;
 try{r=JSON.parse(data.toString());}catch{throw Error(invalidOperation);}
 if(!r||!["running","cancelled","recover","queued","sending","submitted","done","failed"].includes(r.status)||
    (r.group&&!r.operation)||(r.operation!==undefined&&typeof r.operation!=="string")||
    typeof r.graph?.source?.inputs?.image!=="string"||typeof r.graph?.premium?.inputs?.filename_prefix!=="string"||
    (r.promptId!==undefined&&(typeof r.promptId!=="string"||!r.promptId))||
    (["running","submitted"].includes(r.status)&&!r.promptId)||
    (r.status==="done"&&!r.result)||(r.result!==undefined&&!/^[a-f0-9]{64}$/.test(r.result))||
    (r.result&&r.status!=="done"&&!r.promptId))throw Error(invalidOperation);
 return r;
}

export async function inspect(root:string,id:string,file:string,profile:Profile='balanced'){
 const source=premiumSource(root,id,file);
 if(!source||!/^\w[\w.-]*$/.test(id))throw Error("Нет исходника");
 const src=source.path;
 const c=await readCollection(root,id);
 const frame=c?.frames.find(f=>f.image===source.file && f.status==="done");
 if(!frame) throw Error("Исходник не готов");
 const side=JSON.parse(await readFile(source.base.replace(/png$/,"json"),"utf8"));
 const png=await readFile(src), sha=hash(png);
 const {width:w,height:h,format}=await sharp(png).metadata();
 if(format!=="png"||side.model!=="crimson-oath-v03"||side.seed!==side.graph?.["90:76"]?.inputs.seed||
   side.seed!==frame.seed||side.model!==frame.model||side.frame!==frame.frame||side.variant!==frame.variant) throw Error("Данные кадра расходятся");
 if(side.history?.prompt)verifyExecution(side.graph,frame.promptId??side.promptId,side.history);
 await sharp(png,{failOn:"warning"}).stats();
 if(source.retry){
  if(!features().recovery||!features().checks)throw Error("Восстановление отключено");
  const checked=await retryReview(root,id,source.file,source.retry,true);
  const retry=JSON.parse(await readFile(src.replace(/png$/,"json"),"utf8"));
  if(!checked?.bytes || hash(checked.bytes)!==sha || retry.result!==sha ||
     retry.level!=="Pass"||retry.state!=="done"||retry.report?.flags?.length!==0||
     !retry.originalId||retry.originalId!==(frame.promptId??side.promptId)||
     retry.seed!==retry.graph?.["90:76"]?.inputs.seed || retry.seed===side.seed ||
     !isDeepStrictEqual(retry.graph.map,side.graph.map))throw Error("Повтор не прошёл проверку");
  verifyExecution(retry.graph,retry.promptId,retry.history);
  side.graph=retry.graph;
 }
 const graph=premiumGraph(side.graph,w,h,sha+".png",profile);
 const prefix=src+(profile==="gentle"?".gentle":"")+".premium";
 const path=prefix+".json",output=prefix+".png";
 const old=await readOperation(path);
 const bytes=await optionalFile(output);
 if(bytes&&!old)throw Error(missingOperation);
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
 if(bytes){
  if(old?.result&&hash(bytes)!==old.result)throw Error(invalidResult);
  if(!old?.result&&!old?.promptId)throw Error(missingOperation);
  await verifyResult(bytes,w,h);
 }else if(old?.status==="done"){
  // The only safe repair for a lost PNG is a download of the same ID with identical SHA.
  if(!old.promptId)throw Error("Нет файла Premium и ID для восстановления. Проверьте копию.");
  old.status="recover";
 }
 const choice=await optionalFile(src+".preferred.json");
 if(choice){
  const saved=JSON.parse(choice.toString());
  if(saved?.choice===profile&&(!old?.result||saved.sha!==sha||saved.result!==old.result))
    throw Error("Нельзя подтвердить выбранную версию Premium. Проверьте метаданные и контрольные суммы.");
 }
 return {path,output,png,w,h,hasOutput:!!bytes,verifiedOutput:old?.status==="done"?bytes:undefined,
  record:old??{source:file,sha,graph,status:"queued"} as RecordV1,old};
}


export async function selection(root:string,id:string,file:string){
 const src=safeImagePath(root,id,file);
 if(!src)throw Error("Недопустимый исходник");
 const current=await optionalFile(src+".preferred.json");
 const guard=await optionalFile(src+".preference-guard.json");
 if(guard&&!current?.equals(guard))throw Error("Сохранённый выбор расходится с журналом. Выберите версию заново.");
 if(current){
  const saved=JSON.parse(current.toString());
  if(!["balanced","gentle","original","reset"].includes(saved?.choice)&&!retryChoice(saved?.choice))throw Error("Повреждён выбор версии");
  if(saved.revision&&!guard)throw Error("Отсутствует журнал выбора. Выберите версию заново.");
  if(saved.revision&&hash(await readFile(src))!==saved.sha)throw Error("Изменился исходник выбранной версии");
  return saved.choice as string;
 }
 // Legacy choices live on the derivative. Never guess which of two conflicting choices was last.
 const choices=new Set<string>();
 for(const profile of ["balanced","gentle"] as const){
  const bytes=await optionalFile(src+(profile==="gentle"?".gentle":"")+".premium.json");
  if(!bytes)continue;
  const preferred=JSON.parse(bytes.toString())?.preferred;
  if(preferred===undefined)continue;
  if(preferred!=="premium"&&preferred!=="original")throw Error("Повреждён выбор версии");
  choices.add(preferred==="premium"?profile:"original");
 }
 if(choices.size>1)throw Error("Неоднозначный выбор версии Premium. Выберите версию заново.");
 return [...choices][0];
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

// An OS-backed lock excludes concurrent backends and is released on process death.
async function acquire(root:string,id:string,file:string){
 const src=premiumSource(root,id,file)?.path;
 if(!src||!/^\w[\w.-]*$/.test(id))throw Error("Нет исходника");
 const {DatabaseSync}=await import("node:sqlite");
 const lock=new DatabaseSync(join(dirname(src),".premium-lock.sqlite"));
 try{lock.exec("BEGIN IMMEDIATE");return lock;}
 catch(e){
  lock.close();
  if((e as {errcode?:number}).errcode===5)throw Error("Группа уже выполняется");
  throw e;
 }
}

export function retryChoice(choice:unknown){
 const match=typeof choice==="string" && /^retry-([12])(?:-(gentle|balanced))?$/.exec(choice);
 if(!match)return;
 return {number:Number(match[1]),profile:match[2] as Profile|undefined};
}

export async function prefer(root:string,id:string,file:string,value:unknown,profile:Profile="balanced"){
 const src=safeImagePath(root,id,file);
 const retry=retryChoice(value);
 if(!src||!qualityEnabled()||typeof value!=="string"||
    (!["original","premium","reset"].includes(value)&&!retry))throw Error("Недоступная версия");
 const lock=await acquire(root,id,file);
 try{
  const c=await readCollection(root,id);
  if(!c?.frames.some(frame=>frame.image===file&&frame.status==="done"))throw Error("Исходник не готов");
  const sourceSHA=hash(await readFile(src));
  let result=sourceSHA;
  if(retry){
   result=hash((await retryAsset(root,id,file,retry)).bytes);
  }else if(value==="premium"){
   const variant=await inspect(root,id,file,profile);
   if(!variant.verifiedOutput)throw Error("Premium ещё не готов");
   result=hash(variant.verifiedOutput);
  }
  if(sourceSHA!==hash(await readFile(src)))throw Error("Исходник изменился");
  const data=JSON.stringify({choice:value==="premium"?profile:value,sha:sourceSHA,result,revision:randomUUID()});
  // A partial write blocks use of the choice until the owner selects again.
  await writeAtomic(src+".preference-guard.json",data);
  await writeAtomic(src+".preferred.json",data);
 }finally{lock.close()}
}

async function retryAsset(root:string,id:string,file:string,retry:NonNullable<ReturnType<typeof retryChoice>>){
 const src=safeImagePath(root,id,file);
 if(!src||!features().checks||!features().recovery)throw Error("Для выбранного повтора включите проверку и восстановление.");
 const result=await retryReview(root,id,file,retry.number,true);
 if(!result?.bytes)throw Error("Повтор недоступен.");
 const suffix=".retry-"+retry.number+".png";
 if(!retry.profile)return {path:src+suffix,bytes:result.bytes};
 const premium=await inspect(root,id,file+suffix,retry.profile);
 if(!premium.verifiedOutput)throw Error("Premium повтора недоступен.");
 return {path:premium.output,bytes:premium.verifiedOutput};
}

export async function verifiedRetryChoice(root:string,id:string,file:string,choice:string){
 const src=safeImagePath(root,id,file);
 const retry=retryChoice(choice);
 if(!src||!retry||await selection(root,id,file)!==choice)throw Error("Выбранная версия изменилась.");
 const saved=JSON.parse(await readFile(src+".preferred.json","utf8"));
 const result=await retryAsset(root,id,file,retry);
 const sha256=hash(result.bytes);
 if(saved.choice!==choice||saved.result!==sha256)throw Error("Изменилась выбранная версия. Проверьте контрольные суммы.");
 return {...result,sha256};
}

// A restored sidecar may predate an accepted submission. Check all groups, even when
// the JSON parses. A new group can finish an operation started in another group.
async function guardSubmission(root:string,id:string,profile:Profile,records:Map<string,RecordV1|undefined>){
 const risky=(file:string)=>records.has(file)&&!records.get(file)?.result;
 if(![...records.keys()].some(risky))return;
 const folder=join(root,id);
 const names=await readdir(folder);
 const migrated=new Set<string>();
 if(profile==="balanced"){
  for(const name of names.filter(n=>n.endsWith(".png.premium-group.json"))){
   const {plan,group,completed}=JSON.parse(await readFile(join(folder,name),"utf8"));
   const relevant=Object.keys(plan).some(risky);
   if(relevant&&completed)throw Error(missingOperation);
   if(!relevant)migrated.add(group);
  }
 }
 const attempts=new Map<string,{file:string;operation:string}>();
 const stopped=new Set<string>();
 function evidence(file:string,operation:string|undefined,status:string){
  if(status==="done")throw Error(missingOperation);
  if(!["sending","running","submitted","recover","cancelled","failed"].includes(status))return;
  if(!operation)throw Error(missingOperation);
  const key=file+"/"+operation;
  if(status==="cancelled"||status==="failed")stopped.add(key);
  else attempts.set(key,{file,operation});
 }
 for(const name of names.filter(n=>/^premium-[a-f0-9-]+\.json$/.test(n))){
  const key=name.slice(8,-5);
  const group=await restore(root,id,key).catch(()=>{
   if(!migrated.has(key))throw Error("Повреждён план Premium. Проверьте копию перед повтором.");
  });
  if(!group||group.settings.profile!==profile)continue;
  for(const i of group.items){
   if(!risky(i.file))continue;
   if(group.finished||!["queued","cancelled","failed","sending","running","submitted","recover"].includes(i.status))
    throw Error(missingOperation);
   evidence(i.file,i.operation,i.status);
  }
  for(const h of group.history)if(h.file&&risky(h.file))evidence(h.file,h.operation,h.event);
 }
 for(const [key,{file,operation}] of attempts){
  const current=records.get(file);
  if(!current)throw Error(missingOperation);
  if(stopped.has(key))continue;
  if(current.operation!==operation||!["sending","running","submitted","recover"].includes(current.status))
   throw Error("Запись Premium расходится с журналом группы. Сверьте очередь и историю перед повтором.");
 }
}

export async function improve(client:Client,root:string,id:string,files:string[],check:()=>void,
 progress:Progress=()=>{},release?:string,key?:string,profile:Profile="balanced"){
 if(!qualityEnabled()||!Array.isArray(files)||!files.length||files.length>64)throw Error("Проверьте выбор Premium");
 const lock=await acquire(root,id,files[0]);
 try{
 const selected=[...new Set(files)];
 const previous=key?await restore(root,id,key):undefined;
 if(previous&&(previous.finished||previous.settings.profile!==profile||selected.some(f=>!previous.items.some(i=>i.file===f))))throw Error("Проверьте группу");
 const records=new Map<string,RecordV1|undefined>();
 let allDone=true;
 const plan:Record<string,string>={};
 for(const file of selected){
  check();
  const {record,old}=await inspect(root,id,file,profile);
  if(record.status!=="done")allDone=false;
  records.set(file,old);
  if(previous&&previous.items.find(i=>i.file===file)?.sha!==record.sha)throw Error("Источник изменился после проверки группы");
  plan[file]=record.sha;
 }
 if(allDone&&!previous){
  selected.forEach((file,n)=>progress(file,"done",n+1));
  return;
 }
 await guardSubmission(root,id,profile,records);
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
  const {path,output,png,w,h,hasOutput,record:r,old}=await inspect(root,id,file,profile);
  if(!isDeepStrictEqual(old,records.get(file)))throw Error("Запись Premium изменилась после проверки группы.");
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
  if(hasOutput&&r.result){
   // Crash after the no-replace link, before done. inspect verified the prepared SHA.
   delete r.error;completed++;await save("done");continue;
  }
  r.group=b.group;
  if((!r.promptId && (r.status==="sending"||r.status==="recover")) || (r.promptId && client.promptHistory)){
   const found=await reconcile(client,r);
   if(found){r.promptId=found;await save("submitted");}
   else {
    r.operation??=String(r.graph.premium.inputs.filename_prefix).split("/").at(-1);
    if(hasOutput||r.result)throw Error("Нет подтверждения Premium. Восстановите файл или историю ComfyUI. Новая отправка исключена.");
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
   await verifyResult(result,w,h);
   if(hash(await readFile(premiumSource(root,id,file)!.path))!==r.sha)throw Error("Источник изменился при выполнении");
   if(premiumSource(root,id,file)?.retry){
    const checked=await inspect(root,id,file,profile);
    if(checked.record.sha!==r.sha||checked.record.operation!==r.operation)
     throw Error("Данные повтора изменились при выполнении");
   }
   const digest=hash(result);
   if(r.result&&r.result!==digest)throw Error(invalidResult);
   r.history=history;
   r.result=digest;
   if(r.started)r.seconds??=(Date.now()-r.started)/1000;
   // Write the verified digest first. A crash on either side can now be reconciled.
   await writeAtomic(path,JSON.stringify(r,null,2));
   await installResult(output,result);
   if(process.env.NEUROSTUDIO_SEMANTIC_QC==="1"){
    // A diagnostic outage must never lose a verified derivative.
    try{
     const {scan,assess}=await import("./localQuality.ts");
     const [before,after]=await scan([{file,width:w,height:h},{file:profile,width:w*2,height:h*2,profile:w===720&&h===1280?"wallpaper":w===1280&&h===720?"desktop":"standard"}],async i=>i?result:png);
     after.flags=after.flags.filter(f=>f.code!=="clone"&&f.code!=="composition");
     const countChanged=!!before.faces&&!!after.faces&&before.faces.length!==after.faces.length;
     await writeAtomic(output+".qc.json",JSON.stringify({sha:digest,before,after,countChanged,...assess(after.flags,"defer")}));
    }catch{ /* Missing diagnostic is unknown. Never change selection here. */ }
   }
   delete r.error;completed++;await save("done");
  }catch(e){
   r.error=String(e);
   if(!hasOutput&&!r.result&&(e as Error).message.startsWith("Generation failed:")){delete r.promptId;await save("failed");}
   else await save("recover");
   throw e;
  }
 }
 if(b.items.every(i=>i.status==="done"))b.finished=Date.now();
 }catch(e){
  b.history.push({time:Date.now(),file:current,event:String(e)});
  throw e;
 }finally{await persist(root,b)}
 }finally{lock.close()}
}
