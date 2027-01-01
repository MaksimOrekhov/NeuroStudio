import { requirements } from "../src/artContract.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { COLLECTION_FORMATS, FORMAT_DIRECTION, resolveCollectionFormat } from "../src/collectionFormat.ts";
import { batchSchema, generateBatch, generatePlan, planSchema } from "../src/codex.ts";
import { autoMix } from "../src/imageModels.ts";
import { validatePlan } from "../src/promptPlan.ts";
import { buildStartRequest, defaultForm } from "../web/src/request.ts";
import { H, reliabilityEnv } from "./fixtures/reliability.ts";
import { planV3, strictPlan } from "./fixtures/strictPlan.ts";

for (const collectionFormat of COLLECTION_FORMATS) {
  test(`format ${collectionFormat}: single frame and two four-frame plans`, async () => {
    const script = `
      const fs = require("node:fs"), args = process.argv;
      const schema = JSON.parse(fs.readFileSync(args[args.indexOf("--output-schema")+1]));
      const input = fs.readFileSync(0, "utf8");
      if (!input.includes(args[1]) || input.includes("Keep her recognizable across the series")) process.exit(2);
      const plan = schema.properties.collections?.items ?? schema;
      if (!plan.properties.concept.required.includes("shared") || plan.properties.concept.properties.heroine ||
          !plan.properties.frames.items.required.includes("heroine")) process.exit(3);
      fs.writeFileSync(args[args.indexOf("-o")+1], args[2]);
    `;
    const launcher = (data: unknown) => ({
      command: process.execPath, args: ["-e", script, "--", FORMAT_DIRECTION[collectionFormat], JSON.stringify(data)],
    });
    const single = planV3("Solo", autoMix(1));
    const one = await generatePlan({ collectionFormat, models: autoMix(1), launcher: launcher(single) });
    assert.deepEqual(one.plan, { ...single, artRequirements: { ...requirements(""), version: 4, relaxedDefaults: true, defaults: [{}] }, collectionFormat, planningStyle: "light-freedom" });
    const collections = [planV3("First"), planV3("Second")];
    collections[0].frames[2].heroine = "Индивидуальный образ";
    if (collectionFormat === "thematic") {
      // The old shared fixture repeats one anchor. Keep it as a negative control.
      await assert.rejects(generateBatch({ collectionFormat, count: 2, launcher: launcher({ collections }) }), /distinct identity/);
      for (const plan of collections) plan.frames.forEach((frame,i) => {
        const anchor = ["chestnut bob","silver waves","amber curls","indigo pixie"][i];
        frame.intent!.cast = [anchor];
        frame.positive = frame.positive.replace("chestnut bob",anchor);
        frame.heroine = frame.heroine!.replace("chestnut bob",anchor);
      });
    }
    const batch = await generateBatch({ collectionFormat, count: 2, launcher: launcher({ collections }) });
    assert.deepEqual(batch.plans, collections.map(p => ({ ...p, artRequirements: { ...requirements(""), version: 4, relaxedDefaults: true, defaults: [{},{},{},{}] }, collectionFormat, planningStyle: "light-freedom" })));
  });

  test(`format ${collectionFormat}: request, history, gallery, graph and regeneration`, async t => {
    const e = await reliabilityEnv(t);
    const payload = buildStartRequest({ ...defaultForm(), collectionFormat, frames: 4 });
    const start = await e.app.inject({ method: "POST", url: "/api/autopilot/start", headers: H, payload });
    assert.equal(start.statusCode, 202);
    assert.equal(start.json().collectionFormat, collectionFormat);
    await e.settle();
    assert.equal(e.fake.plans[0].collectionFormat, collectionFormat);
    const [run] = await e.get("/api/runs");
    const [c] = await e.get("/api/collections");
    assert.equal(run.collectionFormat, collectionFormat);
    assert.equal(c.collectionFormat, collectionFormat);
    const dir = join(e.collectionsDir, c.id);
    const load = async (file: string) => JSON.parse(await readFile(join(dir, file), "utf8"));
    const plan = await load("prompt-plan.json");
    assert.equal(plan.collectionFormat, collectionFormat);
    assert.equal((await load("collection.json")).collectionFormat, collectionFormat);
    assert.equal(c.shared, plan.concept.shared);
    assert.equal(c.frames[0].heroine, plan.frames[0].heroine);
    const regen = await e.app.inject({
      method: "POST", headers: H, url: `/api/collections/${c.id}/frames/1/regenerate`, payload: { sourceVariant: 1 },
    });
    assert.equal(regen.statusCode, 202);
    await e.settle();
    for (const file of ["scene-01.json", "scene-01-v02.json"]) {
      assert.equal((await load(file)).graph["90:77"].inputs.text, plan.frames[0].positive);
    }
    assert.deepEqual(await load("prompt-plan.json"), plan);
    assert.equal(e.fake.plans.length, 1);
  });
}

test("unknown formats fail before planning, old and Classic plans retain their profile", async t => {
  const e = await reliabilityEnv(t);
  for (const collectionFormat of ["unknown", null, 1, "constructor"]) {
    const response = await e.app.inject({ method: "POST", url: "/api/autopilot/start", headers: H, payload: { collectionFormat } });
    assert.equal(response.statusCode, 400);
  }
  assert.equal(e.fake.plans.length, 0);
  assert.equal(defaultForm().collectionFormat, "free");
  assert.equal(resolveCollectionFormat(undefined, "classic"), "same-heroine");
  assert.throws(() => resolveCollectionFormat("thematic", "classic"));
  const schema = await planSchema(autoMix(1), undefined, undefined, "classic") as any;
  assert.ok(schema.properties.concept.required.includes("heroine"));
  assert.ok(!schema.properties.frames.items.properties.heroine);
  const batch = await batchSchema(2, undefined, undefined, undefined, "classic") as any;
  assert.deepEqual(batch.properties.collections.items.properties.concept, schema.properties.concept);
  const old = strictPlan();
  assert.deepEqual(validatePlan(old), old);
  const plan = planV3();
  delete plan.frames[1].heroine;
  assert.throws(() => validatePlan(plan, { models: autoMix(4) }), /heroine missing/);
  delete plan.concept.shared;
  plan.concept.heroine = "Old profile";
  for (const f of plan.frames) delete f.heroine;
  assert.deepEqual(validatePlan(plan, { models: autoMix(4) }), plan);
  const classic = await generatePlan({
    director: "classic",
    launcher: { command: process.execPath, args: [
      "-e", 'require("node:fs").writeFileSync(process.argv[process.argv.indexOf("-o")+1], process.argv[1])',
      "--", JSON.stringify(plan),
    ] },
  });
  assert.deepEqual(classic.plan, { ...plan, artRequirements: { ...requirements(""), version: 4, relaxedDefaults: true, defaults: [{},{},{},{}] }, collectionFormat: "same-heroine" });
  assert.throws(() => validatePlan(plan, { models: autoMix(4), requireFrameProfiles: true }), /shared missing/);
});
