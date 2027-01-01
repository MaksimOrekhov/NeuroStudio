import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {blank} from "../web/src/poses/core.ts";
import {algorithm,checkControl,model,selectSeries,type Control} from "../web/src/poses/control.ts";
import {prepareMaps} from "../src/poseControl.ts";
import {trials} from "../web/src/poses/research.ts";
test("trial allocation uses only tested views and cannot run as production",async()=>{
 const p=JSON.parse(readFileSync("web/public/poses/refined.json","utf8"));
 const models=Array(4).fill(model);
 const old=process.env.NEUROSTUDIO_POSE_CATALOG;
 process.env.NEUROSTUDIO_POSE_CATALOG="6";
 try{
 for(let seed=0;seed<30;seed++){
  const c:Control={mode:"auto",profile:"portrait",trial:true,method:"recommended",rows:blank(4).scenes,algorithm,seed};
  c.rows=selectSeries(p,c,models);
  assert.throws(()=>checkControl(p,c,models));
  assert.throws(()=>checkControl(p,{...c,trial:undefined},models));
  checkControl(p,c,models,false,true);
  assert.equal(new Set(c.rows.map(r=>r.choice?.pose)).size,4);
  if(!seed)for(const {snapshot:s} of await prepareMaps(c)){
   const x=s.scene.choice;
   assert.equal(s.method,trials.find(t=>t[0]===x.pose+"/"+x.view && t[2]===x.profile)?.[3]);
  }
 }
 }finally{if(old===undefined)delete process.env.NEUROSTUDIO_POSE_CATALOG;else process.env.NEUROSTUDIO_POSE_CATALOG=old}
});
