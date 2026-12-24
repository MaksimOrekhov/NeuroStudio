import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { directions } from "../src/artDirection.ts";
import { sampleLibrary } from "../src/referenceLibrary.ts";
import { creativeMemory, cleanHints } from "../src/creativeMemory.ts";
import { generateBatch, type PlanningContext } from "../src/codex.ts";
import { recommendedPlanner, restorePlanner } from "../web/src/settings.ts";
import { defaultForm } from "../web/src/request.ts";
import { H, reliabilityEnv } from "./fixtures/reliability.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

test("NS-048 migrates existing settings and presets leave memory and framing alone", () => {
  for (const memory of [false, true]) {
    const s = restorePlanner(JSON.stringify({ mode: "enhanced", memory, requireReference: true }));
    assert.deepEqual(s, { mode: "enhanced", memory, requireReference: true, artDirection: "character", referenceLibrary: true });
    const form = defaultForm();
    form.resolutionProfile = "wallpaper";
    const snapshot = JSON.stringify(form);
    for (const d of directions) {
      s.artDirection = d;
      s.referenceLibrary = false;
      assert.deepEqual(restorePlanner(JSON.stringify(s)), s);
    }
    recommendedPlanner(form, s);
    assert.deepEqual(s, { ...restorePlanner(null), memory });
    assert.equal(JSON.stringify(form), snapshot);
  }
});

test("reproducible, bounded nine-category library without facial markings", async () => {
  const a = await sampleLibrary(42);
  assert.deepEqual(a, await sampleLibrary(42));
  assert.notEqual(a.text, (await sampleLibrary(43)).text);
  assert.equal(Object.keys(a.categories).length, 9);
  assert.equal(a.count, 37);
  assert.ok(a.text.length < 1900);
  assert.equal(cleanHints(a.text), a.text);
  const data = JSON.parse(await readFile("skills/anima/reference.json", "utf8"));
  for (const items of Object.values(data) as string[][]) assert.equal(cleanHints(items.join("\n")), items.join("\n"));
});

test("Enhanced retains ordered visual combinations across named requests without passing whole positives", async t => {
  const e = await reliabilityEnv(t);
  const dir = await e.make("one");
  const plan = planV3();
  plan.frames[0].positive = "adult woman, copper braid, red silk dress, profile, beauty mark, hidden unrelated material";
  plan.frames[0].summary = "A dancer at a pier lifts a fan.";
  await writeFile(join(dir, "prompt-plan.json"), JSON.stringify(plan));
  const recent = [{ id: "one", title: "Fan" }];
  assert.equal((await creativeMemory(e.collectionsDir, recent, "Repeat Fan")).text, "");
  const mem = await creativeMemory(e.collectionsDir, recent, "Repeat Fan", true);
  assert.match(mem.text, /pier lifts a fan.*copper braid.*red silk dress.*profile/);
  assert.doesNotMatch(mem.text, /beauty mark|hidden unrelated/);
  assert.match(mem.text, /explicit repeat is welcome/);
});

test("directions and library are independent of mandatory lookup and respect explicit themes", async t => {
  const e = await reliabilityEnv(t);
  const file = join(e.root, "actual");
  const models = ["duskrose"];
  const script = "const fs=require('node:fs');fs.writeFileSync(process.argv[1],fs.readFileSync(0));fs.writeFileSync(process.argv[process.argv.indexOf('-o')+1],process.argv[2])";
  const launcher = { command: process.execPath, args: ["-e", script, "--", file, JSON.stringify({collections:[planV3("Test",models)]})] };
  for (const artDirection of directions) {
    for (const [enhanced, referenceLibrary, requireReference] of [[true,true,false],[true,false,true],[true,true,true],[true,false,false],[false,true,false]]) {
      const snapshots: PlanningContext[] = [];
      await generateBatch({ models, launcher, count:1, director:"freedom", enhanced, artDirection, referenceLibrary, requireReference,
        theme:"Please use a beauty mark", preferences:"old mole under eye\nwarm lighting", onContext: async ctx => { snapshots.push(ctx); } });
      const prompt = await readFile(file, "utf8");
      assert.equal(snapshots.length, 1);
      assert.equal(snapshots[0].prompt, prompt);
      assert.equal(!!snapshots[0].library, enhanced && referenceLibrary);
      assert.equal(prompt.includes("Anima ideas"), enhanced && referenceLibrary);
      assert.equal(prompt.includes("Call anima_reference"), requireReference);
      assert.ok(prompt.includes("Please use a beauty mark") && prompt.includes("warm lighting") && !prompt.includes("old mole"));
      assert.equal(prompt.includes("Character Focus."), artDirection === "character");
      assert.equal(prompt.includes("Cinematic."), artDirection === "cinematic");
      if (artDirection !== "character") assert.doesNotMatch(prompt, /Favor a simple, unobtrusive/);
    }
  }
});

test("invalid settings never start planning and explicit switches reach the batch", async t => {
  const e = await reliabilityEnv(t);
  const start = (payload: Record<string,unknown>) => e.app.inject({ method:"POST",url:"/api/autopilot/start",headers:H,payload });
  assert.equal((await start({artDirection:"other"})).statusCode,400);
  assert.equal((await start({referenceLibrary:1})).statusCode,400);
  assert.equal((await start({planningMode:"enhanced", artDirection:"auto",referenceLibrary:false})).statusCode,202);
  await e.settle();
  assert.equal(e.fake.plans.length,1);
  assert.equal(e.fake.plans[0].artDirection,"auto");
  const b=JSON.parse(await readFile(join(e.batchesDir,e.runner.state.runId!,"batch-plan.json"),"utf8"));
  assert.equal(b.artDirection,"auto");
  assert.equal(b.referenceLibrary.enabled,false);
});
