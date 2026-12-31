import {readFile,stat} from "node:fs/promises";
import {planningHistory,safeImagePath,type CollectionView} from "./collections.ts";
import {linkedBatches} from "./history.ts";
import {IMAGE_TAGS} from "../src/imageFeedback.ts";

const research=(o:any)=>!!(o?.research||o?.experimental||o?.experiment||o?.testBatch||o?.generation?.research);
function empty(){
 return {total:0,originals:0,first:0,accepted:0,firstRated:0,repeats:0,repairs:0,repairAccepted:0,premium:0,best:0,x:0,defects:0,rated:0,
  repeatSeconds:0,premiumSeconds:0,start:"",last:"",times:[] as number[]};
}
function finish({times,...a}:ReturnType<typeof empty>){
 times.sort((a,b)=>a-b);
 const n=times.length;
 return {...a,timed:n,average:n?times.reduce((x,y)=>x+y,0)/n:null,median:n?(times[Math.floor((n-1)/2)]+times[Math.floor(n/2)])/2:null};
}
export function summarize(collections:CollectionView[],premium:Map<string,number>){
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
   const time=premium.get(c.id+"/"+f.image);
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
    else if(f.sourceVariant!=null){a.repeats++;if(Number.isFinite(f.seconds))a.repeatSeconds+=f.seconds!;}
    else a.originals++;
    if(first){a.first++;if(accepted)a.accepted++;if(rated)a.firstRated++;}
    if(rated)a.rated++;
    if(fb?.tags?.some(tag=>(IMAGE_TAGS.dislike as readonly string[]).includes(tag)))a.defects++;
    if(fb?.publish)a.x++;
    if(c.selections[f.frame]===f.variant)a.best++;
    if(Number.isFinite(f.seconds))a.times.push(f.seconds!);
    if(time!==undefined){a.premium++;a.premiumSeconds+=time;}
   }
  }
 }
 return {all:finish(all),groups:Object.fromEntries([...groups].map(([key,rows])=>[key,[...rows].map(([label,a])=>({label,...finish(a)}))]))};
}
export async function statistics(dir:string,batches:string){
 const blocked=new Set<string>();
 for await(const b of linkedBatches(dir,batches))if(research(b))for(const id of b.collectionIds)blocked.add(id);
 const items=[];
 const premium=new Map<string,number>();
 for(const mode of ["character","scenery"] as const){
  const {collections}=await planningHistory(dir,Infinity,batches,mode);
  for(const c of collections){
   if(blocked.has(c.id)||research(c))continue;
   const frames=[];
   for(const f of c.frames){
    const path=f.image && safeImagePath(dir,c.id,f.image);
    if(!path || !await stat(path).then(v=>v.isFile(),()=>false))continue;
    frames.push(f);
    const r=await readFile(path+".premium.json","utf8").then(JSON.parse).catch(()=>null);
    if(r?.status==="done"&&r.source===f.image && await stat(path+".premium.png").then(v=>v.isFile(),()=>false))
      premium.set(c.id+"/"+f.image,Number.isFinite(r.seconds)?r.seconds:0);
   }
   items.push({...c,frames});
  }
 }
 return summarize(items,premium);
}
