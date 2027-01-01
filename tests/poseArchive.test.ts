import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { catalog, digest, prepareMaps } from "../src/poseControl.ts";
import { choose, resolve, validate, blank, matches } from "../web/src/poses/core.ts";
import { algorithm, checkControl, model, selectSeries, type Control } from "../web/src/poses/control.ts";
import { trials } from "../web/src/poses/research.ts";
import { direction } from "../src/poseDirection.ts";

const retired = ["reaching-out","invitation","doorway","curtain-call","water-music","slow-farewell"];
const replacements = ["elegant-contrapposto","graceful-seat","quiet-confidence","soft-portrait","relaxed-floor-seat","lounge-elegance"];

test("Archive retains exact historical views without exposing them to the new gallery or Auto",async t=>{
  const old=process.env.NEUROSTUDIO_POSE_CATALOG;
  process.env.NEUROSTUDIO_POSE_CATALOG="6";
  t.after(()=>{if(old===undefined)delete process.env.NEUROSTUDIO_POSE_CATALOG;else process.env.NEUROSTUDIO_POSE_CATALOG=old});
  const pack=catalog();
  assert.deepEqual(new Set(pack.archived?.map(p=>p.id)),new Set(retired));
  assert.equal(pack.poses.flatMap(p=>p.views).length,120);
  assert.throws(()=>validate({...pack,archived:[pack.poses[0]]}));
  assert.deepEqual(pack.poses.filter(p=>matches(p,"","favorite",retired)),[]);
  assert.ok(trials.every(([key])=>!retired.includes(key.split("/")[0])));
  for(const p of pack.archived!)for(const v of p.views){
    const c=choose(pack,p,v.default,v);
    assert.deepEqual(resolve(pack,JSON.parse(JSON.stringify(c))),{p,v});
    assert.equal(resolve(pack,{...c,revision:c.revision+1}),undefined);
  }
  for(const id of replacements){
    const p=pack.poses.find(q=>q.id===id)!;
    assert.equal(p.art,"experimental");
    assert.equal(p.views.length,3);
    for(const v of p.views){
      assert.equal(v.art,"experimental");
      assert.ok(!v.anima);
      for(const file of Object.values(v.files)){
        assert.equal(digest(await readFile(new URL("../web/public/poses/"+file,import.meta.url))),file.split(".")[0]);
      }
    }
    const choice=choose(pack,p);
    const staging=direction({profile:choice.profile,mode:"manual",method:"outline",rows:[{id,choice,locked:true}]});
    assert.ok(staging.text.includes(p.hands!));
  }
  const p=pack.archived!.find(x=>x.id==="reaching-out")!;
  const choice=choose(pack,p,"mobile");
  const {fitWallpaper}=await import("../web/src/poses/wallpaper.ts");
  const fit=fitWallpaper(resolve(pack,choice)!.v,choice);
  fit.zoom=Math.min(.88,fit.zoom);
  const control:Control={mode:"mixed",method:"recommended",trial:true,seed:27,algorithm,profile:"mobile",rows:blank(4).scenes};
  control.rows[0]={id:"old",choice:fit,origin:"auto",locked:true,selectionSeed:27};
  const models=Array(4).fill(model);
  const rows=selectSeries(pack,control,models,"",[],[],retired);
  assert.deepEqual(rows[0],control.rows[0]);
  assert.ok(rows.slice(1).every(row=>!retired.includes(row.choice!.pose)));
  const [locked]=await prepareMaps({...control,rows});
  assert.equal(locked.snapshot.method,"rgb");
  assert.equal(locked.snapshot.sha,"78044e31e6996216fb1be3b5af146ae726dadc02a6eb0f54dba6eb91bcab3174");
  rows[0]={...rows[0],locked:false};
  assert.throws(()=>checkControl(pack,{...control,mode:"auto",rows},models,true,true));
});
