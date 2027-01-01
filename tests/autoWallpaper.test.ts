import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { digest, prepareMaps } from "../src/poseControl.ts";
import { blank, choose, profiles, resolve, type Catalog } from "../web/src/poses/core.ts";
import { algorithm, candidates, checkControl, model, projectionSimilarity, selectSeries, simulateSeries, type Control } from "../web/src/poses/control.ts";
import { trials, trialMethod } from "../web/src/poses/research.ts";
import { measureWallpaper } from "../web/src/poses/wallpaper.ts";

const pack: Catalog=JSON.parse(readFileSync("web/public/poses/refined.json","utf8"));
const models=Array(4).fill(model);
const settings=(profile:Control["profile"], count=4):Control=>({
  profile,seed:27,algorithm,method:"recommended",trial:true,mode:"auto",rows:blank(count).scenes,
});

for(const profile of ["desktop","mobile"] as const) {
  test(profile+" Auto requires a pinned research map and a reproducible fit",async t=>{
    const old=process.env.NEUROSTUDIO_POSE_CATALOG;
    process.env.NEUROSTUDIO_POSE_CATALOG="6";
    t.after(()=>{
      if(old===undefined)delete process.env.NEUROSTUDIO_POSE_CATALOG;
      else process.env.NEUROSTUDIO_POSE_CATALOG=old;
    });
    const spec=settings(profile);
    assert.deepEqual(candidates(pack,{...spec,trial:undefined}),[]);
    assert.deepEqual(candidates(pack,{...spec,method:"rgb"}),[]);
    assert.deepEqual(candidates(pack,{...spec,native:true}),[]);
    const rows=selectSeries(pack,spec,models);
    assert.deepEqual(rows,selectSeries(pack,spec,models));
    const s={...spec,rows};
    assert.equal(new Set(rows.map(r=>r.choice!.pose)).size,4);
    checkControl(pack,s,models,true,true);
    assert.throws(()=>checkControl(pack,s,models,true,false));
    assert.throws(()=>checkControl(pack,s,models,false,true));
    assert.throws(()=>checkControl(pack,{...s,native:true},models,true,true));
    assert.throws(()=>checkControl(pack,{...s,method:"outline"},models,true,true));
    const moved=structuredClone(s);
    moved.rows[2].choice!.x+=.001;
    assert.throws(()=>checkControl(pack,moved,models,true,true));
    const changed=structuredClone(pack);
    const first=resolve(changed,rows[0].choice)!.v;
    const choice=rows[0].choice!;
    first.files[trialMethod(choice.pose,choice.revision,first,profile)!]="0".repeat(64)+".png";
    assert.throws(()=>checkControl(changed,s,models,true,true));
    assert.equal(candidates(changed,s).length,candidates(pack,s).length-1);
    await assert.rejects(prepareMaps(s,undefined,async()=>Buffer.from("broken")),/Ошибка управляющей карты/);
    const prepared=await prepareMaps(s);
    if(profile==="mobile"){
      const request=settings("mobile",1);
      const rows=selectSeries(pack,request,[model],"",[],[{pose:"kneeling"}]);
      const [{snapshot}]=await prepareMaps({...request,rows});
      assert.equal(snapshot.scene.choice.pose,"reaching-out");
      assert.equal(snapshot.method,"rgb");
      assert.equal(snapshot.sha,"78044e31e6996216fb1be3b5af146ae726dadc02a6eb0f54dba6eb91bcab3174");
    }
    for(const {png,snapshot} of prepared) {
      const c=snapshot.scene.choice, {v}=resolve(pack,c)!;
      const {width,height}=await sharp(png).metadata();
      assert.deepEqual([width,height],profiles[profile].control);
      assert.equal(snapshot.method,c.pose==="reaching-out"?"rgb":"outline");
      assert.equal(snapshot.sha,digest(png));
      assert.equal(snapshot.sourceSha+".png",v.files[snapshot.method]);
      assert.equal(snapshot.framing,"full_body");
      const {box,warnings}=measureWallpaper(v,c);
      assert.deepEqual(warnings,[]);
      assert.ok(box.bottom < (profile==="desktop"?.92:.88));
      assert.ok(box.top > (profile==="desktop"?.05:.24));
      if(profile==="desktop" && c.pose!=="side-recline") {
        assert.equal(c.zoom,.94);
        if(c.pose==="doorway")assert.equal(c.x,0);
        assert.match(rows.find(r=>r.choice?.pose===c.pose)!.reason!,/панели задач/);
      }
    }
  });
}

test("Mixed respects manual placements, including a different adapter and a free offset",()=>{
  const s=settings("desktop");
  s.mode="mixed";
  const c=choose(pack,pack.poses[8],"desktop");
  c.x=.05;
  s.rows[1]={...s.rows[1],origin:"manual",choice:c,locked:true};
  const fixed=structuredClone(s.rows[1]);
  const rows=selectSeries(pack,s,models,"evening gown");
  assert.deepEqual(rows[1],fixed);
  checkControl(pack,{...s,rows},models,true,true);
  assert.throws(()=>selectSeries(pack,s,models,"",[],[{pose:"kneeling"}]),/Недостаточно/);
});

test("projected wrists and feet distinguish silhouettes even without an ID comparison",()=>{
  const first=pack.poses[0].views[0], wide=pack.poses[3].views[0];
  assert.equal(projectionSimilarity(first,first),1);
  assert.ok(projectionSimilarity(first,wide)<.1);
  const changed=structuredClone(first);
  changed.projection.landmarks["wrist.L"][1]+=.4;
  assert.ok(projectionSimilarity(first,changed)<1);
});

test("long series diversity is evaluated offline only, repeats require permission",()=>{
  const keys=trials.filter(t=>t[2]==="portrait").map(t=>t[0]);
  for(const n of [4,8,12,16]){
    const s=settings("portrait",n), roster=Array(n).fill(model);
    if(n>keys.length)assert.throws(()=>simulateSeries(pack,s,roster,keys),/Недостаточно/);
    s.repeats=true;
    for(let i=0;i<16;i++){
      s.seed=i;
      const list=simulateSeries(pack,s,roster,keys);
      assert.deepEqual(list,simulateSeries(pack,s,roster,keys));
      assert.equal(new Set(list.map(x=>x.pose)).size,Math.min(n,keys.length));
      assert.ok(list.every((x,j)=>!j || x.pose!==list[j-1].pose));
    }
    if(n>4)assert.throws(()=>selectSeries(pack,s,roster),/1–4/);
  }
});
