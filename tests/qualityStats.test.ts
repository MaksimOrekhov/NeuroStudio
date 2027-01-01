import test from "node:test";
import assert from "node:assert/strict";
import {summarize} from "../server/qualityStats.ts";
test("no rating is unknown, premium, initial seeds, repair and retries are distinct",()=>{
 const row={frame:1,variant:1,model:"test",status:"done",image:"scene-01.png",seconds:10};
 const c:any={id:"test",createdAt:"2026-01-01",frames:[row,{...row,image:'scene-01-v02.png',variant:2},{...row,image:'scene-01-v03.png',variant:3,sourceVariant:1,seconds:20},{...row,image:'scene-01-v04.png',variant:4,sourceVariant:3,repair:{}}],
  selections:{1:3},imageFeedback:{"1-1":{verdict:"like",publish:true},"1-2":{verdict:"dislike",tags:["bad_hands"]}}};
 const report=summarize([c,{...c,privateSource:true},{...c,research:true}],new Map([["test/scene-01.png",15]]));
 const a=report.all;
 assert.deepEqual([a.total,a.first,a.accepted,a.rated,a.repeats,a.repairs,a.premium,a.best,a.x,a.defects],[4,1,1,2,1,1,1,1,1,1]);
 assert.equal(a.median,10); assert.equal(a.average,12.5);
 assert.equal(summarize([],new Map()).all.average,null);
});

import {mkdir,mkdtemp,rm,writeFile} from "node:fs/promises";
import {createHash,randomUUID} from "node:crypto";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {statistics} from "../server/qualityStats.ts";
import {batch,persist} from "../server/premiumGroups.ts";
import {retryStatsFixture} from "./fixtures/retryStats.ts";

test("archived Library counts Retry, partial groups and preferences once across independent reads",async t=>{
 const root=await mkdtemp(join(tmpdir(),"ns-retry-stats-"));
 t.after(()=>rm(root,{recursive:true}));
 const {dir,one,passed,choose}=await retryStatsFixture(root);
 const stats=()=>statistics(root,join(root,"batches"));
 const first=await stats(),a=first.all;
 assert.deepEqual(await stats(),first);
 assert.deepEqual([a.originals,a.first,a.total,a.retry1,a.retry2,a.additionalGenerations],[5,5,5,2,1,3]);
 assert.deepEqual([a.recovered,a.recoveryFailed,a.recoveryPending,a.recoveryCancelled,a.recoveryUnavailable],[1,1,1,1,0]);
 assert.deepEqual([a.premium,a.premiumSources,a.premiumPasses,a.premiumGentle,a.premiumBalanced,a.premiumPending],[1,2,4,2,2,1]);
 assert.deepEqual([a.recoverySeconds,a.premiumSeconds,a.totalSeconds,a.average,a.median],[10,20,80,10,10]);
 assert.deepEqual([a.preferredRetryBalanced,a.preferredBalanced,a.preferredRetry],[1,0,0]);
 assert.equal(first.groups["Модель"][0].totalSeconds,80);
 await choose("retry-2",passed);
 assert.equal((await stats()).all.preferredRetry,1);
 await choose("retry-2-gentle",passed+".gentle.premium.png");
 assert.equal((await stats()).all.preferredRetryGentle,1);
 await writeFile(join(dir,one+".preference-guard.json"),"{}");
 const invalid=(await stats()).all;
 assert.deepEqual([invalid.preferenceUnavailable,invalid.preferredRetryGentle,invalid.preferredOriginal],[1,0,0]);
 await writeFile(join(dir,passed),"replaced");
 const corrupt=(await stats()).all;
 assert.deepEqual([corrupt.premiumPasses,corrupt.recovered,corrupt.recoveryUnavailable,corrupt.recoveryFailed],[2,0,1,1]);
});

test("Gentle and Balanced count once per original, preserve per-profile time and deduplicate recovery",async t=>{
 const root=await mkdtemp(join(tmpdir(),"ns-quality-stats-")),id="sample",file="scene-01.png";
 t.after(()=>rm(root,{recursive:true}));
 const folder=join(root,id),path=join(folder,file);
 const stats=async()=>(await statistics(root,join(root,"batches"))).all;
 const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
 await mkdir(folder);
 await writeFile(join(folder,"collection.json"),JSON.stringify({
  status:"done",createdAt:"2026-01-02",frames:[{frame:1,variant:1,model:"test",status:"done",png:file}]
 }));
 await writeFile(path,"original");
 const sha=hash("original"),operation=randomUUID();
 const gentle={source:file,sha,operation,status:"done",result:hash("gentle"),seconds:13};
 const balanced={...gentle,operation:randomUUID(),result:hash("balanced"),seconds:17,preferred:"premium"};
 await writeFile(path+".gentle.premium.json",JSON.stringify(gentle));
 await writeFile(path+".gentle.premium.png","gentle");
 const one=await stats();
 assert.deepEqual([one.premium,one.premiumPasses,one.gentleSeconds,one.balancedSeconds],[1,1,13,0]);
 await writeFile(path+".premium.json",JSON.stringify(balanced));
 await writeFile(path+".premium.png","balanced");
 await writeFile(path+".preferred.json",JSON.stringify({choice:"gentle",sha,result:gentle.result}));
 const earlier=randomUUID();
 for(let i=0;i<2;i++){
  const plan=batch(id,{[file]:sha},"gentle");
  for(const [op,event] of [[earlier,"failed"],[operation,"recover"],[operation,"submitted"],[operation,"done"]])
   plan.history.push({time:Date.now(),operation:op,event,file});
  await persist(root,plan);
 }
 const two=await stats();
 assert.deepEqual([two.premium,two.premiumPasses,two.premiumGentle,two.premiumBalanced],[1,2,1,1]);
 assert.deepEqual([two.premiumSeconds,two.gentleSeconds,two.balancedSeconds],[30,13,17]);
 assert.deepEqual([two.preferredGentle,two.preferredBalanced,two.preferredOriginal],[1,0,0]);
 assert.deepEqual([two.premiumRepeats,two.premiumFailed,two.premiumInterrupted,two.premiumPending],[1,1,1,0]);
 await writeFile(path+".gentle.premium.png","tampered");
 const changed=await stats();
 assert.deepEqual([changed.premium,changed.premiumPasses,changed.premiumSeconds,changed.preferredGentle,changed.premiumUnavailable],[1,1,17,0,1]);
 await rm(path+".premium.json");
 const damaged=await stats();
 assert.deepEqual([damaged.premium,damaged.premiumUnavailable],[0,2]);
});
