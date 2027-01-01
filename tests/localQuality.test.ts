import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {assess,scan} from "../server/localQuality.ts";
test("review flags unreadable PNG, exposure, wrong dimensions, duplicates and clock risk",async()=>{
 const png=await sharp({create:{width:200,height:300,channels:3,background:"white"}}).png().toBuffer();
 const inputs=[png,png,Buffer.from("broken")];
 const reports=await scan(inputs.map((_,i)=>({file:"f"+i,width:200,height:320,profile:"wallpaper",head:[.45,.12],pose:"step/main"})),async i=>inputs[i]);
 assert.deepEqual(reports[2].flags.map(f=>f.code),["decode"]);
 for(const code of ["high","dimensions","clone","clock","silhouette","blur","format"])
   assert.ok(reports[1].flags.some(f=>f.code===code),code);
});
test("manual policy cannot override decode failures, warnings are optional",()=>{
 for(const policy of ["always","skip","warn","defer"] as const){
  assert.ok(assess([{code:"decode"}],policy).skip);
  assert.equal(assess([{code:"panel"}],policy).skip,policy==="skip"||policy==="defer");
  assert.equal(assess([{code:"high"}],policy).skip,policy==="defer");
  assert.equal(assess([],policy).level,"Pass");
 }
});
test("dark frame triggers warning, no clock claim when not staged",async()=>{
 const png=await sharp({create:{width:200,height:300,channels:3,background:"black"}}).png().toBuffer();
 const [item]=await scan([{file:"a",profile:"wallpaper",head:[.5,.35],crown:.28,clipped:true}],async()=>png);
 assert.ok(item.flags.some(f=>f.code==="low"));
 assert.ok(item.flags.some(f=>f.code==="crop"));
 assert.ok(!item.flags.some(f=>f.code==="clock"));
});
test("Desktop warns on abrupt white side panels, not continuous sky or a full white canvas",async()=>{
 const images=await Promise.all(["left","right","white","sky"].map(side=>{
  const data=Buffer.alloc(512*256,255);
  for(let i=0;i<data.length;i++){
   const x=i%512;
   if(side==="sky")data[i]=255-Math.round(x*.3);
   if((side==="left" && x>=256)||(side==="right" && x<256))data[i]=120;
  }
  return sharp(data,{raw:{width:512,height:256,channels:1}}).png().toBuffer();
 }));
 const reports=await scan(images.map((_,i)=>({file:"f"+i,profile:"desktop"})),async i=>images[i]);
 const panels=reports.map(r=>r.flags.find(f=>f.code==="panel")?.message);
 assert.match(panels[0]!,/слева/);
 assert.match(panels[1]!,/справа/);
 assert.deepEqual(panels.slice(2),[undefined,undefined]);
 const phone=await sharp(images[0]).resize(256,512,{fit:"fill"}).png().toBuffer();
 const [item]=await scan([{file:"phone",profile:"wallpaper"}],async()=>phone);
 assert.match(item.flags.find(f=>f.code==="panel")!.message,/слева/);
});
