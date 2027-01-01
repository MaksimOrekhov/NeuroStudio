import test from "node:test";
import assert from "node:assert/strict";
import { catalog } from "../src/poseControl.ts";
import { choose, desktopPosition, layout, warnings } from "../web/src/poses/core.ts";
import { relatedPose, simulateSeries, candidates, model, type Control } from "../web/src/poses/control.ts";

test("research shortlist shares ranking and preserves locks without enabling automatic execution",()=>{
 const before=process.env.NEUROSTUDIO_POSE_CATALOG;
 try{
  process.env.NEUROSTUDIO_POSE_CATALOG="6";
  const pack=catalog();
  const control:Control={profile:"portrait",mode:"mixed",method:"outline",seed:726,
   rows:Array.from({length:4},(_,i)=>({id:String(i),locked:i===1}))};
  const fixed=pack.poses[11];
  control.rows[1].choice=choose(pack,fixed);
  const shortlist=pack.poses.flatMap(p=>p.views.map(v=>p.id+"/"+v.id));
  const strict=candidates(pack,control);
  for(let i=0;i<32;i++){
   const picks=simulateSeries(pack,{...control,seed:i},Array(4).fill(model),shortlist);
   assert.equal(picks[1].pose,fixed.id);
   assert.ok(picks.every((a,k)=>picks.slice(k+1).every(b=>!relatedPose(a.pose,b.pose))));
   assert.ok(picks.every(t=>!("choice" in t)));
  }
  assert.deepEqual(candidates(pack,control),strict);
  assert.throws(()=>simulateSeries(pack,control,Array(4).fill(model),[]),/Недостаточно/);
 }finally{if(before===undefined)delete process.env.NEUROSTUDIO_POSE_CATALOG;else process.env.NEUROSTUDIO_POSE_CATALOG=before;}
});

test("desktop offset leaves a margin for a wide pose and phone checks use the actual horizontal crop",()=>{
 const pack=catalog(),p=pack.poses[3],v=p.views[0],c=choose(pack,p,"desktop",v);
 for(const x of [-.2,.2]){
  desktopPosition(v,c,x);
  assert.ok(layout(v,c).corners.every(([u])=>u>=.049 && u<=.951));
 }
 const m=choose(pack,pack.poses[0],"mobile");
 assert.equal(m.top,.25);
 m.x=.45;
 assert.match(warnings(pack.poses[0].views[0],m,20),/обрезан/);
});
