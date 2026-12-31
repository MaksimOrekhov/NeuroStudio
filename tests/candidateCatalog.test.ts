import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { catalog, digest } from "../src/poseControl.ts";
import { choose, upgrade } from "../web/src/poses/core.ts";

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
