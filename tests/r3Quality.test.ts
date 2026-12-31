import test from "node:test";
import assert from "node:assert/strict";
import {reconcileStaging} from "../src/stagedPrompt.ts";
import {concerns,faces} from "../server/semanticQuality.ts";
import {assess,clockRisk} from "../server/localQuality.ts";

test("staged wallpaper removes geometry conflicts without deleting props",()=>{
 assert.equal(reconcileStaging("On the right she stands near a window on the right.","desktop",-.17).positive,"she stands near a window on the right.");
 const s="Woman with blue eyes, eyes near the upper third, quiet negative space above her, carved wall panel, multiple views.";
 const out=reconcileStaging(s,"mobile");
 assert.equal(out.changes.length,3);
 assert.equal(reconcileStaging("Soft light, eyes near the upper third.","mobile").positive,"Soft light.");
 assert.match(out.positive,/blue eyes/);assert.match(out.positive,/carved wall panel/);
 assert.equal(reconcileStaging(s,"portrait").positive,s);
 assert.deepEqual(reconcileStaging(out.positive,"mobile").changes,[]);
});
test("white clock contrast depends only on the reserved band",()=>{
 const data=Buffer.alloc(65536,255);
 assert.equal(clockRisk(data).light,1);
 for(let y=29;y<=54;y++)data.fill(0,y*256,y*256+256);
 assert.deepEqual(clockRisk(data),{light:0,busy:1/26});
});
test("face warnings are reviewable, not technical rejections",async()=>{
 const face={x:.4,y:.12,w:.12,h:.13,votes:2,confidence:.85};
 const both=concerns([face,face],"wallpaper");
 assert.deepEqual(both.map(f=>f.code),["faces","face-clock"]);
 assert.equal(assess(both,"skip").level,"Review");
 assert.equal(assess(both,"always").skip,false);
 assert.equal(assess(concerns(null),"defer").level,"Unknown");
 assert.equal(await faces(Buffer.alloc(0)),null);
});