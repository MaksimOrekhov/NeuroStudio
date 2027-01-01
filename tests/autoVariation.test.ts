import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {blank,choose,validate} from "../web/src/poses/core.ts";
import {algorithm,checkControl,model,selectSeries,selectionReport,type Control,type RecentPose} from "../web/src/poses/control.ts";
import {clockAdvice,fitWallpaper,measureWallpaper,screenZones} from "../web/src/poses/wallpaper.ts";

const pack=validate(JSON.parse(readFileSync("web/public/poses/refined.json","utf8")));
const models=Array(4).fill(model);
const make=(profile:Control["profile"]):Control=>({profile,mode:"auto",method:"recommended",trial:true,seed:123,algorithm,rows:blank(4).scenes});

for(const profile of ["desktop","mobile"] as const) {
  test(profile+" Auto changes the previous order and keeps locks, seeds and old plans reproducible",()=>{
    const s=make(profile);
    const first=selectSeries(pack,s,models);
    const history:RecentPose[]=first.map((row,i)=>({profile,series:"one",position:i+1,pose:row.choice!.pose,family:"unknown"})).reverse();
    history.unshift({...history[0],series:"two",profile:"portrait"});
    const report=selectionReport(pack,s,[],history);
    assert.equal(report.total,120);
    assert.ok(report.pool >= 6);
    assert.equal(report.limited,false);
    assert.deepEqual(report.previous,first.map(r=>r.choice!.pose));
    assert.equal(selectionReport(pack,{...s,trial:undefined}).pool,0);
    for(let i=0;i<32;i++){
      const req={...s,seed:i};
      const next=selectSeries(pack,req,models,"",history);
      assert.notDeepEqual(next.map(r=>r.choice!.pose),report.previous);
      assert.deepEqual(next,selectSeries(pack,req,models,"",history));
    }
    checkControl(pack,{...s,rows:first},models,true,true);
    const fixed={...first[1],origin:"manual" as const,locked:true};
    s.rows[1]=fixed;
    s.mode="mixed";
    assert.deepEqual(selectSeries(pack,s,models,"",history)[1],fixed);
    assert.equal(selectionReport(pack,s,[{pose:"walking"}],history).counts[0],profile==="mobile" && fixed.choice?.pose!=="elegant-walk"?1:0);
  });
}

test("Mobile safe region excludes controls and intentional portraits skip shoe checks",()=>{
  const p=pack.poses[11],v=p.views[0],c=choose(pack,p,"mobile",v);
  for(const ratio of [16,19.5,20] as const) {
    const zone=screenZones(c,{ratio});
    assert.ok(Math.abs((zone.safe.left-zone.edge)/zone.width-.05)<1e-8);
    assert.ok(Math.abs(zone.safe.bottom-.90)<1e-8);
    const portrait=measureWallpaper(v,{...c,zoom:2.26},{ratio});
    assert.ok(portrait.closeup);
    assert.doesNotMatch(portrait.warnings.join(),/Стопы|Нижние/);
    assert.match(measureWallpaper(v,{...c,y:.14},{ratio}).warnings.join(),/Нижние/);
  }
});

test("stored Mobile Auto with R3 margins remains readable",()=>{
  const s=make("mobile");
  s.rows=selectSeries(pack,s,models).map(r=>{
    const p=pack.poses.find(p=>p.id===r.choice?.pose)!;
    const v=p.views.find(v=>v.id===r.choice?.view)!;
    const fit=fitWallpaper(v,choose(pack,p,"mobile",v),{legacyMobile:true});
    return {...r,choice:{...fit,zoom:Math.min(.88,fit.zoom)}};
  });
  checkControl(pack,s,models,true,true);
});

test("clock ink advice handles bright, dark, mixed, middle grey and unreadable backgrounds",()=>{
  const sample=(a:number,b=a)=>new Uint8ClampedArray(Array.from({length:64},(_,i)=>[i%2?a:b,i%2?a:b,i%2?a:b,255]).flat());
  assert.match(clockAdvice(sample(230)),/тёмных/);
  assert.match(clockAdvice(sample(20)),/белых/);
  assert.match(clockAdvice(sample(115)),/оба/);
  assert.match(clockAdvice(sample(240,15)),/Измените/);
  assert.match(clockAdvice(new Uint8ClampedArray(512)),/Недостаточно/);
});
