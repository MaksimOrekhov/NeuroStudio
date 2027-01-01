import {mkdir,writeFile} from "node:fs/promises";
import {createHash,randomUUID} from "node:crypto";
import {join} from "node:path";
import sharp from "sharp";
import {batch,persist} from "../../server/premiumGroups.ts";

/** Legacy manifest, five originals, three completed attempts, one pass, four Premium passes. */
export async function retryStatsFixture(root:string){
 const id="archive",dir=join(root,id);
 await mkdir(dir,{recursive:true});
 const json=(name:string,data:unknown)=>writeFile(join(dir,name+".json"),JSON.stringify(data));
 const files=[1,2,3,4,5].map(i=>"scene-0"+i+".png");
 const [one,two,three,four,five]=files;
 const hashes:Record<string,string>={};
 async function image(name:string){
  const png=await sharp({create:{width:32,height:32,channels:3,background:{r:20*Object.keys(hashes).length,g:40,b:60}}}).png().toBuffer();
  await writeFile(join(dir,name),png);
  return hashes[name]=createHash("sha256").update(png).digest("hex");
 }
 await json("collection",{createdAt:"2024-01-01",status:"done",title:"Retry stats",frames:files.map((png,i)=>({
  frame:i+1,variant:1,model:"duskrose",status:"done",png,seconds:10
 }))});
 for(const name of files)await image(name);
 async function retry(source:string,n:number,state:string,level?:string){
  const key=source+".retry-"+n;
  await json(key,{source,n,state,level,operation:randomUUID(),sourceSHA:hashes[source],started:1000,finished:1000+n*2500,
   result:state==="done"?await image(key+".png"):undefined,report:{flags:level==="Pass"?[]:[{code:"blank"}]}});
  return key+".png";
 }
 await retry(one,1,"done","Review");
 const passed=await retry(one,2,"done","Pass");
 await retry(two,1,"done","Failed");
 await retry(three,1,"cancelled");
 await retry(four,1,"submitted");
 for(const source of [one,passed]){
  for(const profile of ["gentle","balanced"] as const){
   const key=source+(profile==="gentle"?".gentle":"")+".premium";
   const plan:Record<string,string>={[source]:hashes[source]};
   if(source===passed&&profile==="gentle")plan[five]=hashes[five];
   const group=batch(id,plan,profile);
   const item=group.items[0];
   item.status="done";
   group.history.push({file:source,operation:item.operation,time:1,event:"done"});
   await persist(root,group);
   await json(key,{source,sha:hashes[source],operation:item.operation,status:"done",result:await image(key+".png"),seconds:profile==="gentle"?3:7});
  }
 }
 async function choose(choice:string,name:string){
  const data={choice,sha:hashes[one],result:hashes[name],revision:randomUUID()};
  await json(one+".preferred",data);
  await json(one+".preference-guard",data);
 }
 await choose("retry-2-balanced",passed+".premium.png");
 return {dir,one,passed,choose};
}
