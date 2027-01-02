import {randomUUID,createHash,randomInt} from "node:crypto";
import {link,lstat,unlink,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {isDeepStrictEqual} from "node:util";
import type {Graph,ComfyClient} from "../src/comfy.ts";
import {reconcileStaging} from "../src/stagedPrompt.ts";
import {assess,scan} from "./localQuality.ts";
import {writeAtomic} from "../src/persistence.ts";

export type Recovery={mode:"review"|"failed"|"auto";attempts:number;budget:number;afterPass?:boolean};
export function recoveryPlan(input:Recovery,enabled:boolean):Recovery {
 if(!enabled||!input||!["review","failed","auto"].includes(input.mode)||
  !Number.isSafeInteger(input.attempts)||input.attempts<1||input.attempts>2||
  !Number.isSafeInteger(input.budget)||input.budget<1||input.budget>8)
   throw Error("Проверьте доступность и лимиты восстановления.");
 if(input.afterPass!==undefined && (typeof input.afterPass!=="boolean"||input.mode==="review"))throw Error("Проверьте режим после восстановления.");
 return {mode:input.mode,attempts:input.attempts,budget:input.budget,...(input.afterPass?{afterPass:true}:{})};
}
type Check={file:string;width?:number;height?:number;flags:{code:string}[]};
export function retryReason(row:Check,mode:Recovery["mode"]){
 if(mode==="review")return;
 const codes=new Set(row.flags.map(f=>f.code));
 if(codes.has("dimensions")||codes.has("decode"))return "technical";
 if(mode==="failed"||codes.has("unknown"))return;
 // No single semantic hit is sufficient to trigger an automatic retry.
 if(codes.has("panel")&&(codes.has("blank")||codes.has("edge")))return "panel";
 if(codes.has("faces")&&codes.has("face-clock"))return "portrait";
}
export type Source={graph:Graph;promptId:string;negative?:string;sha:string};
type Client=Pick<ComfyClient,"submit"|"waitForImages"|"download">;
export function panelPrompt(text:string) {
 // Describe the sky in the setting. The placement map already reserves room for the interface.
 const framedSky=/\b((?:soft |pale |grey |gray |pearl |white |bright |quiet )*sky) (?:occupies|fills|covers) (?:the )?upper (?:quarter|third|half)(?: above (?:her (?:hair|head)|the figure))?\b/gi;
 const corrected=text.replace(framedSky,(_,sky:string)=>sky+" blends gradually into the surrounding scenery");
 return corrected+" Continue the existing setting to every edge. Use soft tonal transitions, one perspective and consistent light.";
}

export function recoveryGraph(source:Graph,reason:string,profile:string,n:number,seed:number){
   const graph=structuredClone(source);
   graph["90:76"].inputs.seed=seed;
   graph["46"].inputs.filename_prefix+="-retry-"+n;
   if(reason==="panel"||reason==="portrait"){
    const input=graph["90:77"].inputs;
    const match=reconcileStaging(String(input.text),profile==="wallpaper"?"mobile":profile);
    if(match.positive)input.text=match.positive;
   }
   if(reason==="panel"){
    const positive=graph["90:77"].inputs;
    positive.text=panelPrompt(String(positive.text));
   }
   return graph;
}

export async function recover(client:Client,dir:string,sources:Map<string,Source>,plan:Recovery,
 budget:{remaining:number},rows:Check[],profile:string,check:()=>void,review?:(file:string,bytes:Buffer)=>Promise<Check>){
 const passed=new Map<string,string>();
 for(const row of rows){
  const source=sources.get(row.file);
  if(!source||!/^scene-\d{2}(-v\d{2})?\.png$/.test(row.file))continue;
  const seeds=new Set([source.graph["90:76"].inputs.seed]);
  let current=row;
  for(let n=1;n<=plan.attempts&&budget.remaining>0;n++){
   const reason=retryReason(current,plan.mode);
   if(!reason)break;
   let seed=randomInt(2**46);
   while(seeds.has(seed))seed=(seed+1)%2**46;
   seeds.add(seed);
   const graph=recoveryGraph(source.graph,reason,profile,n,seed);
   const name=row.file+".retry-"+n;
   const journal=join(dir,name+".json");
   const output=join(dir,name+".png");
   const existing=await lstat(output).catch((error:NodeJS.ErrnoException)=>{
    if(error.code!=="ENOENT")throw error;
   });
   if(existing)throw Error("PNG повтора уже существует. Восстановите метаданные операции перед продолжением.");
   const operation=randomUUID();
   const meta={source:row.file,sourceSHA:source.sha,originalId:source.promptId,reason,n,seed,graph,operation,started:Date.now()};
   check();
   await writeFile(journal,JSON.stringify({...meta,state:"sending"}),{flag:"wx"});
   try{check()}catch(e){
    await writeAtomic(journal,JSON.stringify({...meta,state:"cancelled"}));
    throw e;
   }
   budget.remaining--;
   const promptId=await client.submit(graph,operation,source.negative);
   await writeAtomic(journal,JSON.stringify({...meta,promptId,state:"submitted"}));
   const {images,history}=await client.waitForImages(promptId,600000);
   const prompt=(history as {prompt?:unknown[]})?.prompt;
   const executed=structuredClone(prompt?.[2]) as Graph;
   for(const node of Object.values(executed??{}))Reflect.deleteProperty(node,"is_changed");
   if(prompt?.[1]!==promptId||!isDeepStrictEqual(graph,executed)||images.length!==1)
    throw Error("Не удалось подтвердить историю восстановления");
   const bytes=await client.download(images[0]);
   const size=graph["90:74"].inputs;
   if(review)current=await review(row.file,bytes);
   else [current]=await scan([{file:name,width:Number(size.width),height:Number(size.height),profile}],async()=>bytes);
   current.flags=current.flags.filter(f=>f.code!=="format");
   const result=createHash("sha256").update(bytes).digest("hex");
   const verified={...meta,promptId,result,history,report:current,...assess(current.flags,"defer")};
   await writeAtomic(journal,JSON.stringify({...verified,state:"verified"}));
   const temp=output+"."+operation+".tmp";
   try{
    await writeFile(temp,bytes,{flag:"wx"});
    try { await link(temp,output); }
    catch(error) {
     if(!["EPERM","ENOTSUP","ENOSYS"].includes((error as NodeJS.ErrnoException).code??""))throw error;
     // On filesystems that forbid links, an interrupted exclusive write fails SHA validation.
     await writeFile(output,bytes,{flag:"wx",flush:true});
    }
   }finally{await unlink(temp).catch(()=>{});}
   await writeAtomic(journal,JSON.stringify({...verified,state:"done",finished:Date.now()}));
   check();
   if(!current.flags.length){passed.set(row.file,name+".png");break;}
  }
 }
 return passed;
}
