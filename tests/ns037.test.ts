import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { CodexError, generateBatch, type BatchOptions } from "../src/codex.ts";
import { FIELDS } from "../src/comfy.ts";
import { parseExpansion, sourceModelAvailable } from "../server/promptExpansion.ts";
import { tasteEvidence } from "../server/tasteEvidence.ts";
import { buildMemory } from "../server/promptEvolution.ts";
import { buildExpansionRequest, defaultForm, newExpansion } from "../web/src/request.ts";
import { createFakeApp, createFixture, type FakeBehaviour } from "./fixtures/uiFixture.ts";
import { H, until } from "./fixtures/reliability.ts";
import { planV3 } from "./fixtures/strictPlan.ts";
import { maskPng } from "./fixtures/repair.ts";
import { RN } from "../src/repair.ts";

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
  const src = (await e.get(`/api/collections/${ID}/frames/3/variants/2/expansion-source`)).json();
  e.behaviour.planPositive = (frame, text) => frame === 1 ? src.positive : text;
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
  const e = await setup(t, { planPositive: (frame, text) => frame === 2 ? edited.replace("copper brocade", "copper  brocade") : text });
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

test("expansion follows the edited generation through a chain of repairs and keeps the selected PNG", async t => {
  const e = await setup(t, { imageSize: [640, 960] });
  const sourceId = "2026-11-12-repair";
  const sourceDir = join(e.collectionsDir, sourceId);
  const url = `/api/collections/${sourceId}/frames/1`;
  const post = (url: string, payload: object) => e.app.inject({ method: "POST", url, headers: H, payload });
  const variant = (variant: number) => ({ kind: "gallery", collectionId: sourceId, frame: 1, variant });
  const preview = async (n: number) => {
    const r = await e.get(`${url}/variants/${n}/expansion-source`);
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  };
  assert.equal((await preview(1)).source.promptSource.variant, 1);
  // An actual regeneration on the fake provider, using the original fixture's edited positive.
  const regeneration = await post(url + "/regenerate", { sourceVariant: 1, positive: edited.trim() });
  assert.equal(regeneration.statusCode, 202, regeneration.body);
  await e.finish();
  assert.equal(e.runner.state.status, "completed", e.runner.state.error);
  assert.equal((await preview(2)).positive, edited.trim());
  const repair = async (target: string, n: number, x: number, text: string) => {
    const r = await post(target + "/repair", { sourceVariant: n, text, denoise: 0.65, region: 512, preset: "fix",
      mask: await maskPng([[x, 330, 28]], 640, 960) });
    assert.equal(r.statusCode, 202, r.body);
    await e.finish();
    assert.equal(e.runner.state.status, "completed", e.runner.state.error);
  };
  await repair(url, 2, 200, "a relaxed left hand");
  assert.equal((await preview(3)).positive, edited.trim());
  assert.equal((await preview(3)).source.promptSource.variant, 2);
  await repair(url, 3, 310, "five fingertips on the right hand");
  const selected = await preview(4);
  const sidecar = JSON.parse(await readFile(join(sourceDir, "scene-01-v04.json"), "utf8"));
  assert.match(sidecar.graph[RN.pos].inputs.text, /five fingertips/);
  assert.notEqual(selected.positive, sidecar.graph[RN.pos].inputs.text);
  assert.equal(selected.positive, edited.trim());
  assert.deepEqual(selected.source.imageOrigin, variant(4));
  assert.deepEqual(selected.source.promptSource, variant(2));
  const bytes = await readFile(join(sourceDir, "scene-01-v04.png"));
  assert.notDeepEqual(bytes, await readFile(join(sourceDir, "scene-01-v03.png")));
  const snap = () => Promise.all(["collection.json", "scene-01-v02.json", "scene-01-v03.png", "scene-01-v04.json", "scene-01-v04.png"]
    .map(name => readFile(join(sourceDir, name))));
  const before = await snap();
  const beforeSubmit = e.seen.submit;
  const restored = await e.start({ frames: 3, variations: 2, expansion: { source: variant(4) } });
  assert.equal(restored.statusCode, 202, restored.body);
  assert.equal(restored.json().total, 7);
  await e.finish();
  assert.equal(e.runner.state.status, "completed", e.runner.state.error);
  assert.equal(e.seen.submit - beforeSubmit, 6);
  assert.deepEqual(await snap(), before);
  assert.equal((e.seen.plan[0] as BatchOptions).expansion?.positive, edited.trim());
  const id = e.runner.state.finished[0];
  const copy = `/api/collections/${id}`;
  const copyFrame = copy + "/frames/1";
  const copyVariant = copyFrame + "/variants/1";
  await rename(sourceDir, join(e.dir, "removed-original"));
  const reopened = (await e.get(copy)).json();
  assert.equal(reopened.frames[0].copiedRepair, "repeatable");
  assert.equal(reopened.frames.length, 7);
  assert.equal(reopened.frames.filter((f: { frame: number }) => f.frame === 1).length, 1);
  assert.deepEqual(reopened.generation.expansion.source.promptSource, variant(2));
  assert.deepEqual((await e.get(copy + "/images/scene-01.png")).rawPayload, bytes);
  assert.equal((await e.get(copyVariant + "/repair")).json().available, true);
  assert.equal((await e.get(copyVariant + "/prompt")).json().code, "REPAIR_NOT_REGENERABLE");
  assert.equal((await post(copyFrame + "/regenerate", { sourceVariant: 1 })).statusCode, 409);

  const retained = (await e.get(copyVariant + "/expansion-source")).json();
  assert.equal(retained.positive, edited.trim());
  assert.equal(retained.source.collectionId, id);
  assert.deepEqual(retained.source.imageOrigin, variant(4));
  assert.deepEqual(retained.source.promptSource, variant(2));
  await repair(copyFrame, 1, 410, "relaxed wrist");
  const repairedCopy = (await e.get(copyFrame + "/variants/2/expansion-source")).json();
  assert.equal(repairedCopy.positive, edited.trim());
  assert.deepEqual(repairedCopy.source.promptSource, variant(2));
  const repeatSource = { kind: "gallery", collectionId: id, frame: 1, variant: 1 };
  const repeat = await e.start({ frames: 1, expansion: { source: repeatSource } });
  assert.equal(repeat.statusCode, 202, repeat.body);
  await e.finish();
  const repeated = e.runner.state.finished[0];
  assert.equal(e.runner.state.status, "completed", e.runner.state.error);
  assert.equal((e.seen.plan[1] as BatchOptions).expansion?.positive, edited.trim());
  assert.deepEqual((await e.get(`/api/collections/${repeated}/images/scene-01.png`)).rawPayload, bytes);

  // Pre-fix repaired copies only saved a boolean repair marker and the technical graph.
  const oldSide = join(e.collectionsDir, id, "scene-01.json");
  await writeFile(oldSide, JSON.stringify({ ...JSON.parse(await readFile(oldSide, "utf8")), repair: true, retainedPrompt: undefined }));
  assert.equal((await e.get(copy)).json().frames[0].copiedRepair, "unavailable");
  assert.equal((await e.get(copyVariant + "/repair")).json().available, false);
  assert.equal((await e.get(copyVariant + "/expansion-source")).statusCode, 409);
});

test("missing, mismatched and cyclic repair ancestry fail before planning", async t => {
  const e = await setup(t);
  const dir = join(e.collectionsDir, ID);
  const manifestPath = join(dir, "collection.json");
  const shotPath = join(dir, "scene-03-v02.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const shot = JSON.parse(await readFile(shotPath, "utf8"));
  shot.graph = { [RN.unet]: shot.graph[FIELDS.unet.node], [RN.pos]: { class_type: "CLIPTextEncode", inputs: { text: "fingers" } } };
  const rec = manifest.frames.find((f: { frame: number; variant: number }) => f.frame === 3 && f.variant === 2);
  const parent = manifest.frames.find((f: { frame: number; variant: number }) => f.frame === 3 && f.variant === 1);
  const base = manifest.frames;
  for (const defect of ["missing parent", "mismatched parent", "other frame", "cycle", "self reference"]) {
    rec.sourceVariant = defect === "self reference" ? 2 : 1;
    shot.sourceVariant = defect === "mismatched parent" ? 2 : rec.sourceVariant;
    manifest.frames = base.filter((f: { frame: number; variant: number }) =>
      defect !== "missing parent" || f.frame !== 3 || f.variant !== 1);
    const parentPath = join(dir, "scene-03-v01.json");
    const parentText = await readFile(parentPath, "utf8");
    if (defect === "other frame") await writeFile(parentPath, JSON.stringify({ ...JSON.parse(parentText), frame: 2 }));
    if (defect === "cycle") {
      parent.sourceVariant = 2;
      await writeFile(parentPath, JSON.stringify({ ...JSON.parse(parentText), graph: shot.graph, sourceVariant: 2 }));
    } else delete parent.sourceVariant;
    await writeFile(manifestPath, JSON.stringify(manifest));
    await writeFile(shotPath, JSON.stringify(shot));
    const r = await e.start({ frames: 1, expansion: { source: gallery } });
    assert.equal(r.statusCode, 409, defect + ": " + r.body);
    assert.equal(r.json().code, "EXPANSION_SOURCE_UNAVAILABLE");
    await writeFile(parentPath, parentText);
  }
  assert.equal(e.seen.plan.length, 0);
  assert.equal(e.seen.submit, 0);
});

for (const kind of ["included PNG", "exact first text"]) {
  test(`duplicate final prompt against ${kind} fails before any submission`, async t => {
    const positive = "  copper folds\r\n\r\nsilver hair  ";
    const e = await setup(t, { planPositive: (frame, text) => frame === (kind === "included PNG" ? 1 : 2) ? "copper folds\n\nsilver hair" : text });
    let source: object = { kind: "text", positive };
    if (kind === "included PNG") {
      const path = join(e.collectionsDir, ID, "scene-03-v02.json");
      const side = JSON.parse(await readFile(path, "utf8"));
      side.graph[FIELDS.positive.node].inputs.text = positive;
      await writeFile(path, JSON.stringify(side));
      source = gallery;
    }
    const started = await e.start({ frames: 2, variations: 2, expansion: { source, exactFirst: kind === "exact first text" } });
    assert.equal(started.statusCode, 202, started.body);
    await e.finish();
    assert.equal(e.runner.state.errorCode, "PLAN_DUPLICATE_PROMPTS");
    assert.match(e.runner.state.error!, /кадров 1 и 2/);
    assert.equal(e.runner.state.collectionId, undefined);
    assert.equal(e.seen.submit, 0);
    assert.equal(e.seen.plan.length, 1);
    assert.equal(JSON.parse(await readFile(join(e.batchesDir, e.runner.state.runId!, "taste-context.json"), "utf8")).planningSucceeded, false);
  });
}

test("every damaged PNG is refused before Codex, with the original library left byte-identical", async t => {
  const e = await setup(t);
  const dir = join(e.collectionsDir, ID);
  const path = join(dir, "scene-03-v02.png");
  const valid = await readFile(path);
  const badSignature = Buffer.from(valid);
  badSignature[0] = 0;
  const badDimensions = Buffer.from(valid);
  badDimensions.writeUInt32BE(0, 16);
  badDimensions.writeUInt32BE(crc32(badDimensions.subarray(12, 29)), 29);
  const badPixels = Buffer.from(valid);
  badPixels[valid.indexOf("IDAT") + 10] ^= 0xff;
  const jpeg = await sharp(valid).jpeg().toBuffer();
  const snapshot = async () => Promise.all((await readdir(dir)).sort().map(async f => [f, await readFile(join(dir, f))]));
  for (const [label, invalid] of [
    ["empty", Buffer.alloc(0)], ["JPEG", jpeg], ["bad signature", badSignature],
    ["signature only", valid.subarray(0, 8)], ["truncated data", valid.subarray(0, Math.floor(valid.length / 2))],
    ["missing IEND", valid.subarray(0, -12)], ["damaged pixel data", badPixels], ["zero width", badDimensions],
  ] as const) {
    await writeFile(path, invalid);
    const before = await snapshot();
    const r = await e.start({ frames: 1, expansion: { source: gallery } });
    assert.equal(r.statusCode, 409, label + ": " + r.body);
    assert.match(r.json().error, /PNG.*повреждён/);
    assert.deepEqual(await snapshot(), before);
  }
  assert.equal(e.seen.plan.length, 0);
  assert.equal(e.seen.submit, 0);
});
