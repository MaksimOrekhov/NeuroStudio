import {readFile,readdir,stat} from "node:fs/promises";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {restore,type Profile} from "./premiumGroups.ts";
import {selection} from "./premium.ts";
import {planningHistory,safeImagePath,type CollectionView} from "./collections.ts";
import {linkedBatches} from "./history.ts";
import {IMAGE_TAGS} from "../src/imageFeedback.ts";

const research=(o:any)=>!!(o?.research||o?.experimental||o?.experiment||o?.testBatch||o?.generation?.research);
function derivativeCounters(){
 return {retry1:0,retry2:0,recovered:0,recoveryFailed:0,recoveryPending:0,recoveryCancelled:0,recoveryUnavailable:0,recoverySeconds:0,recoveryTimed:0,
  preferredRetry:0,preferredRetryGentle:0,preferredRetryBalanced:0,preferenceUnavailable:0,
  premium:0,premiumSources:0,premiumSeconds:0,premiumPasses:0,premiumBalanced:0,premiumGentle:0,
  balancedSeconds:0,gentleSeconds:0,preferredOriginal:0,preferredGentle:0,preferredBalanced:0,
  premiumRepeats:0,premiumFailed:0,premiumInterrupted:0,premiumPending:0,premiumUnavailable:0};
}
type Counters=ReturnType<typeof derivativeCounters>;
const fields=Object.keys(derivativeCounters()) as (keyof Counters)[];
const digest=async(path:string)=>createHash("sha256").update(await readFile(path)).digest("hex");

// Resuming a group can repeat events. Deduplicate by operation rather than by group or time.
type Operations=Map<string,Map<string,Set<string>>>;
async function operationHistory(dir:string,id:string){
 const log:Operations=new Map();
 const names=await readdir(join(dir,id));
 const sources=new Set<string>();
 for(const name of names){
  const source=/^(scene-\d{2}(?:-v\d{2})?\.png)\.(?:retry-[12]|(?:gentle\.)?premium|preferred|preference-guard)\./.exec(name);
  if(source)sources.add(source[1]);
  if(!/^premium-[a-f0-9-]+\.json$/.test(name))continue;
  const group=await restore(dir,id,name.slice(8,-5)).catch(()=>undefined);
  if(!group)continue;
  for(const item of group.items){
   sources.add(item.file.split(".retry-")[0]);
   if(item.skipped||group.history.some(h=>h?.file===item.file&&h.operation===item.operation))continue;
   if(item.status==="queued"&&(group.finished||group.history.some(h=>h?.file===item.file)))continue;
   track(log,item.file,group.settings.profile,item.operation,item.status);
  }
  for(const entry of group.history){
   if(!entry?.file||!entry.operation||!["queued","sending","submitted","running","recover","cancelled","failed","done"].includes(entry.event))continue;
   track(log,entry.file,group.settings.profile,entry.operation,entry.event);
  }
 }
 return {log,sources};
}
function track(log:Operations,file:string,profile:Profile,op:string,event:string){
 const key=file+"/"+profile;
 if(!log.has(key))log.set(key,new Map());
 const ops=log.get(key)!;
 if(!ops.has(op))ops.set(op,new Set());
 ops.get(op)!.add(event);
}
async function metadata(path:string){
 const raw=await readFile(path,"utf8").catch(e=>{if(e.code!=="ENOENT")throw e;});
 if(raw!==undefined)return JSON.parse(raw);
}

async function derivativeStats(dir:string,id:string,path:string,file:string,log:Operations,seen:Set<string>){
 const result=derivativeCounters();
 const outputs=new Map<string,string>();
 let sourceSHA:string|undefined;
 const original=async()=>sourceSHA??=await digest(path);
 // One choice belongs to the original, including when a Retry derivative is preferred.
 async function premium(input:string,name:string,label:string,expectedSHA?:string){
  let improved=false;
  for(const profile of ["balanced","gentle"] as const){
   const prefix=input+(profile==="gentle"?".gentle":"")+".premium";
   try{
    const r=await metadata(prefix+".json");
    if(r===undefined){
     if(await stat(prefix+".png").then(s=>s.isFile(),()=>false))result.premiumUnavailable++;
     continue;
    }
    if(!r||r.source!==name||!r.status){result.premiumUnavailable++;continue;}
    track(log,name,profile,r.operation??r.promptId??"legacy",r.status);
    if(r.status!=="done")continue;
    if(r.sha!==(expectedSHA??await original())||r.result!==await digest(prefix+".png")||
       (r.operation&&seen.has(r.operation))){result.premiumUnavailable++;continue;}
    if(r.operation)seen.add(r.operation);
    outputs.set(label+profile,r.result);
    const time=Number.isFinite(r.seconds)&&r.seconds>=0?r.seconds:0;
    result.premium=1;
    improved=true;
    result.premiumPasses++;
    result.premiumSeconds+=time;
    if(profile==="gentle"){
     result.premiumGentle++;result.gentleSeconds+=time;
    }else{
     result.premiumBalanced++;result.balancedSeconds+=time;
    }
   }catch{result.premiumUnavailable++;}
  }
  if(improved)result.premiumSources++;
  for(const profile of ["balanced","gentle"] as const){
   const ops=log.get(name+"/"+profile);
   if(!ops)continue;
   result.premiumRepeats+=Math.max(0,ops.size-1);
   for(const events of ops.values()){
    if(events.has("failed"))result.premiumFailed++;
    if(events.has("cancelled")||events.has("recover"))result.premiumInterrupted++;
    if(!["done","failed","cancelled","recover"].some(name=>events.has(name)))result.premiumPending++;
   }
  }
 }
 await premium(path,file,"");
 let attempted=false;
 for(const n of [1,2]){
  const label="retry-"+n,prefix=path+"."+label;
  try{
   const op=await metadata(prefix+".json");
   if(op===undefined)continue;
   if(!op||op.n!==n||op.source!==file||op.sourceSHA!==await original()||
      (op.operation&&seen.has(op.operation)))throw Error();
   if(op.operation)seen.add(op.operation);
   if(op.state==="cancelled"){result.recoveryCancelled++;continue;}
   if(["sending","submitted","verified"].includes(op.state)){result.recoveryPending++;continue;}
   if(op.state!=="done"||op.result!==await digest(prefix+".png"))throw Error();
   attempted=true;
   if(n===1)result.retry1++;else result.retry2++;
   if(Number.isFinite(op.started)&&Number.isFinite(op.finished)&&op.finished>=op.started){
    result.recoverySeconds+=(op.finished-op.started)/1000;
    result.recoveryTimed++;
   }
   if(op.level!=="Failed")outputs.set(label,op.result);
   if(op.level==="Pass"&&!op.report?.flags?.length){
    result.recovered=1;
    await premium(prefix+".png",file+"."+label+".png",label+"-",op.result);
   }
  }catch{result.recoveryUnavailable++;}
 }
 if(attempted&&!result.recovered&&!result.recoveryPending&&!result.recoveryUnavailable)result.recoveryFailed++;
 try{
  const choice=await selection(dir,id,file);
  if(choice&&choice!=="reset"){
   const saved=await metadata(path+".preferred.json");
   const hash=choice==="original"?await original():outputs.get(choice);
   if(!hash||(saved&&(saved.choice!==choice||saved.sha!==await original()||saved.result!==hash)))throw Error();
   if(choice==="original")result.preferredOriginal++;
   else if(choice==="balanced")result.preferredBalanced++;
   else if(choice==="gentle")result.preferredGentle++;
   else if(choice.endsWith("-balanced"))result.preferredRetryBalanced++;
   else if(choice.endsWith("-gentle"))result.preferredRetryGentle++;
   else result.preferredRetry++;
  }
 }catch{result.preferenceUnavailable++;}
 return result;
}

function empty(){
 return {total:0,originals:0,first:0,accepted:0,firstRated:0,repeats:0,repairs:0,repairAccepted:0,...derivativeCounters(),best:0,x:0,defects:0,rated:0,
  repeatSeconds:0,start:"",last:"",times:[] as number[]};
}
function finish({times,...a}:ReturnType<typeof empty>){
 times.sort((a,b)=>a-b);
 const n=times.length;
 const seconds=times.reduce((x,y)=>x+y,0);
 return {...a,additionalGenerations:a.repeats+a.repairs+a.retry1+a.retry2,totalSeconds:seconds+a.recoverySeconds+a.premiumSeconds,
  timed:n,average:n?seconds/n:null,median:n?(times[Math.floor((n-1)/2)]+times[Math.floor(n/2)])/2:null};
}
export function summarize(collections:CollectionView[],premium:ReadonlyMap<string,number|Counters>){
 const all=empty(),groups=new Map<string,Map<string,ReturnType<typeof empty>>>();
 function group(key:string,name?:string){
  if(!groups.has(key))groups.set(key,new Map());
  const rows=groups.get(key)!;
  const label=name||"Без данных";
  if(!rows.has(label))rows.set(label,empty());
  return rows.get(label)!;
 }
 for(const c of collections){
  if(c.privateSource||c.generation?.customCollection||research(c))continue;
  const g=c.generation;
  for(const f of c.frames){
   if(f.status!=="done"||!f.image)continue;
   const s=f.poseControl,x=s?.scene?.choice;
   const fb=c.imageFeedback[f.frame+"-"+f.variant];
   const accepted=fb?.verdict==="like"||fb?.publish===true;
   const rated=!!fb?.verdict||fb?.rating!=null||fb?.publish!=null;
   const first=f.variant===1 && f.sourceVariant==null && !f.repair;
   const enhancements=premium.get(c.id+"/"+f.image);
   const id=x?x.pose+" r"+x.revision:undefined;
   const view=id&&id+"/"+x!.view;
   const buckets=[all,group("Модель",f.model),group("Адаптер",s?.method),group("Поза",id),group("Ракурс",view),
    group("Семейство",s?.family),group("Формат",s?.profile??g?.resolutionProfile),
    group("Размер",g?.width&&g.height?g.width+"×"+g.height:undefined),group("Серия",c.collectionFormat),
    group("Режим",s?.mode??g?.contentMode),group("Вид и модель",view && [view,s?.method,f.model].join(" · "))];
   for(const a of buckets){
    a.total++;
    if(!a.start||c.createdAt<a.start)a.start=c.createdAt;
    if(!a.last||c.createdAt>a.last)a.last=c.createdAt;
    if(f.repair){a.repairs++;if(accepted)a.repairAccepted++;}
    else if(f.sourceVariant!=null){a.repeats++;if(Number.isFinite(f.seconds)&&f.seconds!>=0)a.repeatSeconds+=f.seconds!;}
    else a.originals++;
    if(first){a.first++;if(accepted)a.accepted++;if(rated)a.firstRated++;}
    if(rated)a.rated++;
    if(fb?.tags?.some(tag=>(IMAGE_TAGS.dislike as readonly string[]).includes(tag)))a.defects++;
    if(fb?.publish)a.x++;
    if(c.selections[f.frame]===f.variant)a.best++;
    if(Number.isFinite(f.seconds)&&f.seconds!>=0)a.times.push(f.seconds!);
    if(typeof enhancements==="number"){
     a.premium++;a.premiumSources++;a.premiumPasses++;a.premiumBalanced++;a.balancedSeconds+=enhancements;a.premiumSeconds+=enhancements;
    }else if(enhancements)for(const key of fields)a[key]+=enhancements[key];
   }
  }
 }
 return {all:finish(all),groups:Object.fromEntries([...groups].map(([key,rows])=>[key,[...rows].map(([label,a])=>({label,...finish(a)}))]))};
}
export async function statistics(dir:string,batches:string){
 const blocked=new Set<string>();
 for await(const b of linkedBatches(dir,batches))if(research(b))for(const id of b.collectionIds)blocked.add(id);
 const items=[];
 const premium=new Map<string,Counters>();
 for(const mode of ["character","scenery"] as const){
  const {collections}=await planningHistory(dir,Infinity,batches,mode);
  for(const c of collections){
   if(blocked.has(c.id)||research(c))continue;
   const frames=[],{log,sources}=await operationHistory(dir,c.id),seen=new Set<string>();
   for(const f of c.frames){
    const path=f.image && safeImagePath(dir,c.id,f.image);
    if(f.status!=="done"||!path||premium.has(c.id+"/"+f.image)||!await stat(path).then(v=>v.isFile(),()=>false))continue;
    frames.push(f);
    premium.set(c.id+"/"+f.image!,sources.has(f.image!)?await derivativeStats(dir,c.id,path,f.image!,log,seen):derivativeCounters());
   }
   items.push({...c,frames});
  }
 }
 return summarize(items,premium);
}
