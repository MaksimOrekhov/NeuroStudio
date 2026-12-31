import test from "node:test";
import assert from "node:assert/strict";
import {catalog,prepareMaps} from "../src/poseControl.ts";
import {choose,profiles} from "../web/src/poses/core.ts";
import {checkControl,model,type Control} from "../web/src/poses/control.ts";
import sharp from "sharp";
for(const profile of ["mobile","desktop"] as const)for(const native of [true,false]){
 test(profile+" "+(native?"native":"small")+" uses actual control dimensions and remains opt-in",async()=>{
 const pack=catalog(),choice=choose(pack,pack.poses[8],profile);
 const s:Control={profile,native,mode:"manual",method:native?"rgb":"outline",rows:[{id:"check",choice,origin:"manual",locked:true}]};
 assert.throws(()=>checkControl(pack,s,[model]));
 checkControl(pack,s,[model],true);
 const [{snapshot,png}]=await prepareMaps(s);
 const {width,height}=await sharp(png).metadata();
 assert.deepEqual([width,height],profiles[profile][native?"output":"control"]);
 assert.deepEqual(snapshot.size,[width,height]);
 });
}
