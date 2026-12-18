import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexError, generateBatch, type BatchOptions } from "../src/codex.ts";
import { FIELDS } from "../src/comfy.ts";
import { parseExpansion, sourceModelAvailable } from "../server/promptExpansion.ts";
import { tasteEvidence } from "../server/tasteEvidence.ts";
import { buildMemory } from "../server/promptEvolution.ts";
import { buildExpansionRequest, defaultForm, newExpansion } from "../web/src/request.ts";
import { createFakeApp, createFixture, type FakeBehaviour } from "./fixtures/uiFixture.ts";
import { H, until } from "./fixtures/reliability.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

const ID = "2026-11-10-ferry";
const gallery = { kind: "gallery", collectionId: ID, frame: 3, variant: 2 } as const;
const edited = "  auburn bob, copper brocade\r\n\r\nA woman rests both hands on the balcony railing.  ";

async function setup(t: TestContext, behaviour: FakeBehaviour = {}) {
  const dir = await mkdtemp(join(tmpdir(), "ns037-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fx = await createFixture(dir);
  const fake = await createFakeApp({ fx, port: 8787, behaviour });
  t.after(() => fake.app.close());
  const { app, runner } = fake;
  const get = (url: string) => app.inject({ url, headers: H });
  const start = (payload: object) => app.inject({ url: "/api/autopilot/start", method: "POST", payload, headers: H });
  const finish = () => until(() => !runner.active);
  return { ...fake, ...fx, get, start, finish };
}

for (const [mode, positive, direction] of [
  ["preserve", "steel-gray hair, (silk:1.2), quiet smile", "Preserve the heroine’s recognizable appearance"],
  ["develop", `  Eyes and light\r\n${"Fine embroidery and a gentle light.\r\n".repeat(220)}  `, "develop the look freely"],
  ["inspired", "subject => Lena\n[look] gold | (silver:1.2)\n\n--- profile ---", "Invent independent looks"],
] as const) {
  test(`expansion ${mode} sends verbatim source, custom direction and no competing history`, async () => {
    const request = parseExpansion({ mode, source: { kind: "text", positive }, locks: ["hair"], exactFirst: true })!;
    const plan = planV3("Silver", ["duskrose"]);
    plan.frames[0].positive = "A silver-haired woman in a teal silk dress, waist-up framing, warm bounce light.";
    const script = `
      const fs = require("node:fs"), args = process.argv;
      const prompt = fs.readFileSync(0, "utf8");
      const schema = JSON.parse(fs.readFileSync(args[args.indexOf("--output-schema") + 1], "utf8"));
      for (const fragment of JSON.parse(args[2])) if (!prompt.toLowerCase().includes(fragment.toLowerCase())) process.exit(2);
      if (schema.properties.collections.items.properties.frames.maxItems !== 1 ||
          /NO_REPEAT|huge breast|invent ONE original concept/.test(prompt)) process.exit(3);
      fs.writeFileSync(args[args.indexOf("-o") + 1], args[1]);
    `;
    const result = await generateBatch({
      count: 1, models: ["duskrose"], history: "NO_REPEAT", preferences: "PREFERENCE",
      expansion: { ...request, source: { kind: "text" }, positive },
      launcher: { command: process.execPath, args: ["-e", script, "--", JSON.stringify({ collections: [plan] }),
        JSON.stringify([JSON.stringify(positive), direction, "hairstyle and hair color", "Recompose gestures", "Frame 1 will render the source text verbatim", "subordinate to this source and mode", "PREFERENCE"])] },
    });
    assert.equal(result.plans[0].frames[0].positive, plan.frames[0].positive);
  });
}

test("gallery expansion renders only the three new frames, retains exact PNG, reopens and exports", async t => {
  const e = await setup(t);
  const sourceDir = join(e.collectionsDir, ID);
  const shot = join(sourceDir, "scene-03-v02");
  const sidecar = JSON.parse(await readFile(shot + ".json", "utf8"));
  sidecar.graph[FIELDS.positive.node].inputs.text = edited;
  sidecar.promptEdited = true;
  await writeFile(shot + ".json", JSON.stringify(sidecar));
  const original = await readFile(shot + ".png");
  const snapshot = async () => Promise.all((await readdir(sourceDir)).sort().map(async f => [f, await readFile(join(sourceDir, f))]));
  const before = await snapshot();
  const src = (await e.get(`/api/collections/${ID}/frames/3/variants/2/expansion-source`)).json();
  assert.equal(src.positive, edited);
  assert.equal(src.source.model, "duskrose");
  const request = buildExpansionRequest(defaultForm(), newExpansion(src));
  const started = await e.start(request);
  assert.equal(started.statusCode, 202, started.body);
  assert.equal(started.json().total, 4);
  await e.finish();
  assert.equal(e.runner.state.status, "completed", e.runner.state.error);
  assert.equal(e.runner.state.done, 4);
  assert.equal(e.seen.submit, 3);
  assert.equal(e.seen.plan.length, 1);
  const planned = e.seen.plan[0] as BatchOptions;
  assert.equal(planned.expansion?.positive, edited);
  assert.deepEqual(planned.models, ["duskrose", "duskrose", "duskrose"]);
  const id = e.runner.state.finished[0];
  const url = `/api/collections/${id}`;
  const c = (await e.get(url)).json();
  assert.equal(c.frameCount, 4);
  assert.deepEqual(c.frames.map((f: { frame: number }) => f.frame), [1, 2, 3, 4]);
  assert.equal(c.generation.expansion.source.variant, 2);
  assert.equal(c.frames[0].includedOriginal, true);
  assert.equal(c.frames[0].seed, sidecar.seed);
  assert.deepEqual(await snapshot(), before);
  // Hide the source collection before opening the copy and exporting it.
  await rename(sourceDir, join(e.dir, "unavailable-original"));
  assert.deepEqual((await e.get(url + "/images/scene-01.png")).rawPayload, original);
  assert.equal((await e.get(url + "/frames/1/variants/1/prompt")).json().positive, edited);
  for (const frame of [1, 2, 3, 4]) {
    const r = await e.app.inject({ method: "PUT", url: url + "/selection", headers: H, payload: { frame, variant: 1 } });
    assert.equal(r.statusCode, 200);
  }
  const zip = await e.get(url + "/export");
  assert.equal(zip.statusCode, 200);
  assert.ok(zip.rawPayload.includes(original)); // archive entries are stored with no recompression
  assert.ok(zip.rawPayload.includes("scene-04.png"));
  assert.equal((await e.get(url)).json().export.resolved, 4);
  const liked = await e.app.inject({ method: "PUT", url: url + "/frames/1/variants/1/feedback", headers: H,
    payload: { frame: 1, variant: 1, verdict: "like", tags: [], note: "Original feedback stays local to the copy" } });
  assert.equal(liked.statusCode, 200);
  const reopened = (await e.get(url)).json();
  assert.equal(reopened.imageFeedback["1-1"].verdict, "like");
  const evidence = await tasteEvidence(e.collectionsDir);
  assert.ok(!evidence.snapshot.choices[id + "/best/1"]);
  assert.ok(!evidence.reasons.some(review => review.collection === id && review.frame === 1));
  assert.ok(!(await buildMemory(e.collectionsDir)).images.some(im => im.collection.id === id && im.frame === 1));
  const history = (await e.get("/api/runs?summary=1")).json().find((r: { id: string }) => r.id === e.runner.state.runId);
  assert.equal(history.totalImages, 4);
  assert.equal(history.results[0].count, 4);
});

test("gallery expansion can omit the PNG and choose an explicit model", async t => {
  const e = await setup(t);
  assert.equal(await sourceModelAvailable({
    objectInfo: async () => ({ UNETLoader: { input: { required: { unet_name: [["another checkpoint"]] } } } }),
  }, "duskrose"), false);
  const r = await e.start({
    frames: 2, variations: 2, imageModels: { mode: "only", model: "crimson-oath-v03" },
    expansion: { source: gallery, includeOriginal: false, mode: "inspired" },
  });
  assert.equal(r.statusCode, 202, r.body);
  await e.finish();
  assert.equal(e.runner.state.status, "completed");
  const plan = e.seen.plan[0] as BatchOptions;
  assert.deepEqual(plan.models, ["crimson-oath-v03", "crimson-oath-v03"]);
  assert.equal(plan.expansion?.mode, "inspired");
  const c = (await e.get("/api/collections/" + e.runner.state.finished[0])).json();
  assert.equal(e.seen.submit, 4);
  assert.equal(c.frameCount, 2);
  assert.ok(c.frames.every((f: { includedOriginal?: true }) => !f.includedOriginal));
});

test("pasted first frame is verbatim in every seed variant; normal generation still uses its own settings", async t => {
  const e = await setup(t);
  const draft = newExpansion();
  Object.assign(draft, { positive: edited, exactFirst: true, variations: 2 });
  const form = defaultForm();
  form.modelMode = "only:duskrose";
  const started = await e.start(buildExpansionRequest(form, draft));
  assert.equal(started.statusCode, 202);
  assert.equal(started.json().total, 8);
  await e.finish();
  assert.equal(e.runner.state.status, "completed", e.runner.state.error);
  assert.equal(e.seen.submit, 8);
  const id = e.runner.state.finished[0];
  const c = (await e.get("/api/collections/" + id)).json();
  assert.equal(new Set(c.frames.map((f: { seed: number }) => f.seed)).size, 8);
  assert.equal(c.generation.expansion.positive, edited);
  for (const variant of [1, 2]) {
    const p = (await e.get(`/api/collections/${id}/frames/1/variants/${variant}/prompt`)).json();
    assert.equal(p.positive, edited);
    assert.equal(p.model, "duskrose");
  }
  assert.notEqual((await e.get(`/api/collections/${id}/frames/2/variants/1/prompt`)).json().positive, edited);
  assert.equal((await e.start({ theme: "ordinary", frames: 2, variations: 1 })).statusCode, 202);
  await e.finish();
  assert.equal(e.runner.state.status, "completed");
  assert.equal(e.seen.submit, 10);
  assert.equal((e.seen.plan[1] as BatchOptions).expansion, undefined);
});

test("planning error submits nothing; execution error preserves the original and a finished new image", async t => {
  const e = await setup(t, { planError: new CodexError("fake plan failure") });
  const body = { frames: 3, variations: 2, expansion: { source: gallery } };
  assert.equal((await e.start(body)).statusCode, 202);
  await e.finish();
  assert.equal(e.runner.state.errorCode, "CODEX_FAILED");
  assert.equal(e.runner.state.collectionId, undefined);
  assert.equal(e.seen.submit, 0);
  delete e.behaviour.planError;
  e.behaviour.beforeImage = async n => { if (n === 2) throw new Error("fake GPU failure"); };
  const partial = await e.start(body);
  assert.equal(partial.statusCode, 202);
  assert.equal(partial.json().total, 7);
  await e.finish();
  assert.equal(e.runner.state.status, "failed");
  assert.equal(e.runner.state.done, 2);
  const c = (await e.get("/api/collections/" + e.runner.state.collectionId)).json();
  assert.equal(c.frames.filter((f: { image?: string }) => f.image).length, 2);
  assert.equal(c.frames.filter((f: { frame: number }) => f.frame === 1).length, 1);
  assert.equal(c.frames[0].includedOriginal, true);
  assert.equal((await e.start({ frames: 4, expansion: { source: gallery } })).statusCode, 400);
  await rm(join(e.collectionsDir, ID, "scene-03-v02.json"));
  const missing = await e.start(body);
  assert.equal(missing.statusCode, 409);
  assert.equal(missing.json().code, "EXPANSION_SOURCE_UNAVAILABLE");
  assert.equal(e.seen.submit, 2);
  assert.equal(e.seen.plan.length, 2);
});
