import test from "node:test";
import assert from "node:assert/strict";
import {ANIMA_NEGATIVE,repeatNegative} from "../src/negativePrompt.ts";
import {readFileSync} from "node:fs";
import {conflicts,adaptNegative} from "../src/poseNegative.ts";

// Revalidate the actual map and reviewed conflict whenever the active catalog changes.
const approved=[
 [
  "seated-cross",
  3,
  "4a5d6f19eea5115b5b6b20f32093d31d32a37dca715311b4c641cf5517fc8abf.png",
  "crossed legs"
 ],
 [
  "weight-shift",
  2,
  "98ce1aaf5edc47c4e065941f68d434b26e2e9281cf930cb52dc555185db8944f.png",
  "one leg forward"
 ],
 [
  "elegant-walk",
  2,
  "fd8a3f11cd72301af635c683dfe981190d8d16d78d821db87dc57748582a0de6.png",
  "one leg forward"
 ],
 [
  "side-seat",
  3,
  "9a197444676385be30d8b0fbb5ea28bee8000e2f1a3fed0deb52d66ca20072c0.png",
  "tilted head"
 ],
 [
  "graceful-gesture",
  2,
  "f5e27f0b1d6879fd45abd6ee5e83808d8f16ca6f9ad5fdf7808b4e194ce36f35.png",
  "tilted head"
 ]
] as const;
test("all reviewed negative rules still match the active geometry and standard restrictions",()=>{
 const catalog=JSON.parse(readFileSync("web/public/poses/refined.json","utf8"));
 for(const [pose,revision,map,restriction] of approved){
  const p=catalog.poses.find((p:{id:string})=>p.id===pose);
  assert.equal(p?.revision,revision,pose);
  assert.equal(p.views.find((v:{id:string})=>v.id==="main")?.files.rgb,map,pose);
  assert.equal(conflicts[pose+"/"+revision+"/main"][0],restriction);
  assert.ok(ANIMA_NEGATIVE.split(",").map(s=>s.trim()).includes(restriction));
 }
});
test("adapt only an exact 3D conflict and preserve historical repeats and overrides",()=>{
 const c={pose:"elegant-walk",revision:1,view:"main",pack:"studio-pilot"};
 for(const text of ["",ANIMA_NEGATIVE,"one leg forward"])assert.equal(adaptNegative(c,text,true).applied,text);
 const r=adaptNegative(c,ANIMA_NEGATIVE,false);
 assert.equal(r.applied,ANIMA_NEGATIVE.replace(", one leg forward",""));
 assert.equal(repeatNegative({negativeSource:"standard",negativeInput:r.applied}).text,r.applied);
 for(const other of [{...c,revision:9},{...c,pose:"dreaming"},{...c,view:"unknown"}])
  assert.equal(adaptNegative(other,ANIMA_NEGATIVE,false).applied,ANIMA_NEGATIVE);
});
