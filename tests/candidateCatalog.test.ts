import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { catalog, digest } from "../src/poseControl.ts";
import { choose, lookupPose, upgrade } from "../web/src/poses/core.ts";

test("opt-in catalog keeps the pilot, binds each asset and never self-accepts a view", async () => {
  const prior = process.env.NEUROSTUDIO_QUALITY;
  try {
    delete process.env.NEUROSTUDIO_QUALITY;
    const pilot = catalog();
    process.env.NEUROSTUDIO_QUALITY = "1";
    const pack = catalog();
    assert.equal(pack.poses.length, 40);
    assert.deepEqual(pack.poses.slice(0, 12), pilot.poses);
    const saved = choose(pilot, pilot.poses[0]);
    assert.ok(upgrade(pack, saved));
    assert.ok(upgrade(pilot, saved));
    assert.equal(upgrade(pilot, choose(pack, pack.poses[12])), false);
    for (const p of pack.poses.slice(12)) {
      assert.equal(p.art, "experimental");
      assert.equal(p.views.length, 3);
      for (const v of p.views) {
        assert.equal(v.art, "experimental");
        for (const file of Object.values(v.files)) {
          const data = await readFile(new URL("../web/public/poses/" + file, import.meta.url));
          assert.equal(digest(data), file.split(".")[0]);
        }
      }
    }
  } finally {
    if (prior === undefined) delete process.env.NEUROSTUDIO_QUALITY;
    else process.env.NEUROSTUDIO_QUALITY = prior;
  }
});
test("v6 is separate, covers every ID, never promotes art or migrates changed geometry",async()=>{
 const saved=process.env.NEUROSTUDIO_POSE_CATALOG;
 try{
  process.env.NEUROSTUDIO_POSE_CATALOG="1";
  const old=catalog();
  process.env.NEUROSTUDIO_POSE_CATALOG="6";
  const pack=catalog();
  assert.equal(pack.version,6);
  assert.equal(pack.poses.length,40);
  assert.equal(pack.archived?.length,6);
  // Full R4 records, including the original SHA-named assets and projection data.
  assert.equal(digest(Buffer.from(JSON.stringify(old.poses.map(p=>lookupPose(pack,p.id))))),
    "d42e3120857880803962d2a68a0cf940621e1fcbdce4ec2ee794646a364f02d0");
  let revisions=0,ready=0;
  for(const prev of old.poses){
   const p=lookupPose(pack,prev.id)!,changed=p.revision!==prev.revision;
   const c=choose(old,prev);
   assert.equal(upgrade(pack,c),!changed);
   if(changed){
    revisions++;
    assert.equal(c.version,5);
    assert.equal(p.revision,prev.revision+1);
    assert.equal(p.art,"experimental");
   } else assert.deepEqual(p,prev);
   assert.ok(p.views.some(v=>v.geometry==="Ready"));
   for(const v of p.views){
    if(changed){assert.equal(v.art,"experimental");assert.ok(!v.anima);}
    if(v.geometry==="Ready"){ready++;assert.deepEqual(v.projection.warnings,[]);}
    for(const name of Object.values(v.files)){
     const data=await readFile(new URL("../web/public/poses/"+name,import.meta.url));
     assert.equal(digest(data),name.split(".")[0]);
    }
   }
  }
  assert.equal(revisions,23);assert.equal(ready,80);
 }finally{if(saved===undefined)delete process.env.NEUROSTUDIO_POSE_CATALOG;else process.env.NEUROSTUDIO_POSE_CATALOG=saved;}
});
