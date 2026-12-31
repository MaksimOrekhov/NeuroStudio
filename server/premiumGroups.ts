import {randomUUID} from "node:crypto";
import {readFile,readdir,stat} from "node:fs/promises";
import {join} from "node:path";
import {safeImagePath} from "./collections.ts";
import {writeAtomic} from "../src/persistence.ts";

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Item={file:string;sha:string;status:string;operation:string;promptId?:string;skipped?:boolean;started?:number;finished?:number};
export type Profile="balanced"|"gentle";
export function settings(profile:Profile){
 if(profile!=="balanced"&&profile!=="gentle")throw Error("Некорректный профиль");
 return {profile,denoise:profile==="gentle"?.14:.22,steps:18,cfg:4,sampler:"er_sde",scheduler:"simple",scale:2};
}
export function batch(id:string,plan:Record<string,string>,profile:Profile,group:string=randomUUID()){
 return {version:2,collection:id,group,settings:settings(profile),created:Date.now(),started:0,finished:0,
  history:[] as {time:number;event:string;file?:string;operation?:string;promptId?:string}[],
  items:Object.entries(plan).map(([file,sha]):Item=>({file,sha,status:"queued",operation:randomUUID()}))};
}
type Batch=ReturnType<typeof batch>;
function dir(root:string,id:string){
 if(!/^\w[\w.-]*$/.test(id))throw Error("Нет коллекции");
 return join(root,id);
}
function location(root:string,id:string,key:string){
 if(!uuid.test(key))throw Error("Нет группы");
 return join(dir(root,id),"premium-"+key+".json");
}
export function persist(root:string,b:Batch){
 return writeAtomic(location(root,b.collection,b.group),JSON.stringify(b,null,2));
}
export async function restore(root:string,id:string,key:string){
 const b:Batch=JSON.parse(await readFile(location(root,id,key),"utf8"));
 if(b.collection!==id||b.group!==key||b.version!==2||!Array.isArray(b.history)||
 JSON.stringify(b.settings)!==JSON.stringify(settings(b.settings.profile))||
 !Array.isArray(b.items)||!b.items.length||b.items.length>64||new Set(b.items.map(i=>i.file)).size!==b.items.length||
 b.items.some(i=>!safeImagePath(root,id,i.file)||!uuid.test(i.operation)||!(/^[a-f0-9]{64}$/).test(i.sha)))
 throw Error("Повреждён план Premium");
 return b;
}
export async function pending(root:string,id:string){
 const folder=dir(root,id),names=await readdir(folder),errors:string[]=[],groups:Batch[]=[];
 const keys=new Set(names.filter(n=>/^premium-[a-f0-9-]+\.json$/.test(n)).map(n=>n.slice(8,-5)));
 for(const name of names.filter(n=>n.endsWith(".png.premium-group.json"))){
  try{
   const path=join(folder,name);
   const {plan,group,completed}=JSON.parse(await readFile(path,"utf8"));
   if(completed||keys.has(group))continue;
   const b=batch(id,plan,"balanced",group);
   b.created=(await stat(path)).mtimeMs;
   b.history.push({time:Date.now(),event:"R1"});
   // Never replace a migrated plan, including during simultaneous Library reads.
   const {writeFile}=await import("node:fs/promises");
   await writeFile(location(root,id,group),JSON.stringify(b),{flag:"wx"}).catch(e=>{if(e.code!=="EEXIST")throw e});
   keys.add(group);
  }catch{errors.push(name)}
 }
 for(const key of keys){
  try{const b=await restore(root,id,key);if(!b.finished)groups.push(b)}
  catch{errors.push(key)}
 }
 return {groups,errors};
}
