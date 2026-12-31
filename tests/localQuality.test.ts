import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {scan} from "../server/localQuality.ts";
test("review flags unreadable PNG, exposure, wrong dimensions, duplicates and clock risk",async()=>{
 const png=await sharp({create:{width:200,height:300,channels:3,background:"white"}}).png().toBuffer();
 const inputs=[png,png,Buffer.from("broken")];
 const reports=await scan(inputs.map((_,i)=>({file:"f"+i,width:200,height:320,profile:"wallpaper",head:[.45,.12],pose:"step/main"})),async i=>inputs[i]);
 assert.deepEqual(reports[2].flags.map(f=>f.code),["decode"]);
 for(const code of ["high","dimensions","clone","clock","silhouette","blur","format"])
   assert.ok(reports[1].flags.some(f=>f.code===code),code);
});
test("dark frame triggers warning, no clock claim when not staged",async()=>{
 const png=await sharp({create:{width:200,height:300,channels:3,background:"black"}}).png().toBuffer();
 const [item]=await scan([{file:"a",profile:"wallpaper",head:[.5,.35],crown:.28,clipped:true}],async()=>png);
 assert.ok(item.flags.some(f=>f.code==="low"));
 assert.ok(item.flags.some(f=>f.code==="crop"));
 assert.ok(!item.flags.some(f=>f.code==="clock"));
});
