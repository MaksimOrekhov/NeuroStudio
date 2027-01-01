import test from "node:test";
import assert from "node:assert/strict";
import {features} from "../src/features.ts";

test("independent feature switches, including explicit opt-out from bundle",()=>{
 const keys=["PREMIUM","POSE_CATALOG","WALLPAPERS","LOCAL_QUALITY","QUALITY_STATS","POSE_REUSE","POSE_NEGATIVE","RESEARCH","QUALITY"];
 const env=keys.map(k=>"NEUROSTUDIO_"+k);
 const previous=env.map(k=>process.env[k]);
 try{
  for(const key of env)delete process.env[key];
  assert.ok(!Object.values(features()).some(Boolean));
  for(const key of env.slice(0,-1)){
   process.env[key]="1";
   assert.equal(Object.values(features()).filter(Boolean).length,1);
   delete process.env[key];
  }
  process.env.NEUROSTUDIO_QUALITY="1";
  process.env.NEUROSTUDIO_PREMIUM="0";
  const f=features();
  assert.ok(f.catalog&&f.wallpapers&&f.statistics&&f.reuse&&f.checks);
  assert.ok(!f.negative&&!f.research&&!f.premium);
 }finally{
  env.forEach((key,i)=>{if(previous[i]===undefined)delete process.env[key];else process.env[key]=previous[i];});
 }
});
