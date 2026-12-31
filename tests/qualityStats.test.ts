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
