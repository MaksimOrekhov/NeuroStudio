import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { nextTick } from "vue";
import { autoMix, resolveImageModels } from "../src/imageModels.ts";
import { buildStartRequest, defaultForm } from "../web/src/request.ts";
import { generationSettings, restoreGeneration, SETTINGS_KEY } from "../web/src/settings.ts";
import { assignModels, FRAME_CHOICES, VARIATION_CHOICES } from "../web/src/models.ts";
import { createFakeApp, createFixture } from "./fixtures/uiFixture.ts";

test("Mixed is identical in the CLI helper, browser and API, including explicit legacy overrides", () => {
  const c = "crimson-oath-v03", d = "duskrose";
  const expected = [[c], [c, d], [c, c, d], [c, c, d, d]];
  for (const n of FRAME_CHOICES) {
    assert.deepEqual(autoMix(n), expected[n - 1]);
    assert.deepEqual(assignModels("auto", n), expected[n - 1]);
    assert.deepEqual(resolveImageModels({ mode: "auto" }, n).models, expected[n - 1]);
  }
  for (const model of ["crimson-oath", "illustrijn"]) {
    assert.deepEqual(resolveImageModels({ mode: "only", model }, 2).models, [model, model]);
    assert.deepEqual(resolveImageModels({ mode: "custom", perScene: [c, model] }, 2).models, [c, model]);
  }
});

test("stored generation settings validate each field separately, including hidden overrides", () => {
  const defaults = generationSettings(defaultForm());
  for (const raw of [null, "{", "null", "false", "[]"]) assert.deepEqual(restoreGeneration(raw), defaults);
  const restored = restoreGeneration(JSON.stringify({
    frames: 2, variations: 3, modelMode: "only:illustrijn", theme: "private", collections: 3,
    global: { pose: "kneeling", viewpoint: "bogus" }, scenes: [null, false, { pose: "auto" }, { pose: "kneeling" }, {}],
  }));
  assert.deepEqual(restored, {
    ...defaults, frames: 2, global: { ...defaults.global, pose: "kneeling" },
    scenes: [...defaults.scenes.slice(0, 2), { ...defaults.scenes[2], pose: "auto" }, { ...defaults.scenes[3], pose: "kneeling" }],
  });
});

test("legacy keys, per-run isolation, persistence, independent constraint reset and defaults", async () => {
  const mem = new Map([
    ["neurostudio.codex", JSON.stringify({ model: "gpt-test", effort: "high" })],
    ["neurostudio.poseMode", "auto"], ["neurostudio.depthMode", "auto"], ["neurostudio.promptEvolution", "1"],
  ]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => mem.get(key) ?? null,
    setItem: (key: string, value: string) => mem.set(key, value),
  } });
  const s = await import("../web/src/store.ts");
  const f = s.form;
  assert.deepEqual(s.parseHash("#settings"), { view: "settings", id: null });
  assert.deepEqual(buildStartRequest(f), {
    theme: "", collections: 1, frames: 4, variations: 1, imageModels: { mode: "auto" },
    poseSelection: "auto", depthConditioning: "auto", codexModel: "gpt-test", codexReasoningEffort: "high", promptEvolution: true,
  });
  Object.assign(f, { theme: "private", collectionFormat: "thematic", collections: 3, frames: 2, variations: 4, modelMode: "only:duskrose" });
  f.resolutionProfile = "wallpaper";
  f.scenes[3].pose = "kneeling";
  await nextTick();
  assert.deepEqual(restoreGeneration(mem.get(SETTINGS_KEY)!), generationSettings(f));
  assert.deepEqual(Object.keys(JSON.parse(mem.get(SETTINGS_KEY)!)).sort(), ["frames", "global", "modelMode", "resolutionProfile", "scenes", "variations"]);
  f.global.pose = "standing_naturally";
  await nextTick();
  assert.equal(restoreGeneration(mem.get(SETTINGS_KEY)!).global.pose, "standing_naturally");
  assert.equal(s.total.value, 24);
  s.resetConstraints();
  await nextTick();
  assert.deepEqual(buildStartRequest(f), {
    resolutionProfile: "wallpaper",
    theme: "private", collectionFormat: "thematic", collections: 3, frames: 2, variations: 4, imageModels: { mode: "only", model: "duskrose" },
    codexModel: "gpt-test", codexReasoningEffort: "high", promptEvolution: true,
  });
  assert.equal(s.anyComposition.value, false);
  s.resetSettings();
  await nextTick();
  assert.deepEqual(f, { ...defaultForm(), theme: "private", collectionFormat: "thematic", collections: 3 });
  assert.deepEqual(restoreGeneration(mem.get(SETTINGS_KEY)!), generationSettings(defaultForm()));
  assert.equal(mem.get("neurostudio.promptEvolution"), "0");
  assert.equal(mem.get("neurostudio.depthMode"), "off");
  assert.equal(mem.get("neurostudio.poseMode"), "free");
  assert.deepEqual(JSON.parse(mem.get("neurostudio.codex")!), { model: "", effort: "" });
  for (const frames of FRAME_CHOICES) for (const variations of VARIATION_CHOICES) {
    Object.assign(f, { frames, variations });
    assert.equal(s.total.value, 3 * frames * variations);
  }
});

async function until(condition: () => boolean) {
  const end = Date.now() + 8000;
  while (!condition()) {
    if (Date.now() > end) assert.fail("Fake batch timed out");
    await sleep(10);
  }
}

async function setup(imageMs = 0) {
  const fx = await createFixture();
  const fake = await createFakeApp({ fx, port: 8798, behaviour: { imageMs } });
  const post = (action: string, payload: object) => fake.app.inject({
    method: "POST", url: "/api/autopilot/" + action, payload, headers: { host: "127.0.0.1:8798" },
  });
  return { ...fake, fx, post };
}

test("all four formats, empty theme, three collections and an unavailable CLI with a valid catalog", async t => {
  const { app, behaviour, post, runner, seen } = await setup();
  t.after(() => app.close());
  for (const down of [true, false]) {
    behaviour.codexDown = down;
    const c = (await app.inject({ url: "/api/codex/models", headers: { host: "127.0.0.1:8798" } })).json();
    assert.equal(c.available, !down);
    assert.ok(c.models.length);
  }
  for (const collectionFormat of ["free", "thematic", "same-heroine", "transformation"] as const) {
    const body = buildStartRequest({ ...defaultForm(), collectionFormat, collections: 3 });
    assert.equal(body.collectionFormat, collectionFormat === "free" ? undefined : collectionFormat);
    const response = await post("start", body);
    assert.equal(response.statusCode, 202);
    await until(() => !runner.active);
    assert.equal(runner.state.status, "completed");
    assert.equal(runner.state.collectionFormat, collectionFormat);
    assert.equal(runner.state.done, 12);
  }
  assert.equal(seen.plan.length, 4);
  assert.equal(seen.submit, 48);
});

test("a long multiline theme reaches the planner without truncation", async t => {
  const { app, post, runner, seen } = await setup();
  t.after(() => app.close());
  const theme = "Мягкий свет вечернего города и отражения в окнах. ".repeat(20) + "\n\nФинальная деталь — серебряная брошь.";
  const request = buildStartRequest({ ...defaultForm(), frames: 1, theme });
  const response = await post("start", request);
  assert.equal(response.statusCode, 202);
  await until(() => !runner.active);
  assert.equal(runner.state.status, "completed");
  assert.equal(runner.state.theme, theme);
  assert.equal(seen.plan.length, 1);
  assert.equal((seen.plan[0] as { theme: string }).theme, theme);
});

test("cancel immediately with the returned ID, reject stale cancellation and release the lock", async t => {
  const { app, post, runner, seen } = await setup(100);
  t.after(() => app.close());
  const { runId } = (await post("start", {})).json();
  assert.ok(runId);
  assert.equal((await post("cancel", {})).statusCode, 400);
  assert.equal((await post("cancel", { runId: "other" })).statusCode, 409);
  assert.equal((await post("cancel", { runId })).statusCode, 202);
  await until(() => !runner.active);
  assert.equal(seen.submit, 0);
  assert.equal(runner.state.errorCode, "RUN_CANCELLED");
  assert.equal((await post("cancel", { runId })).statusCode, 409);
});

test("cancellation during an accepted job keeps its PNG and stops subsequent frames and collections", async t => {
  const { app, fx, post, runner, seen } = await setup(350);
  t.after(() => app.close());
  const { runId } = (await post("start", { collections: 2 })).json();
  await until(() => seen.submit === 1);
  assert.equal((await post("cancel", { runId })).statusCode, 202);
  await until(() => !runner.active);
  assert.equal(runner.state.errorCode, "RUN_CANCELLED");
  assert.equal(seen.submit, 1);
  assert.equal(runner.state.done, 1);
  const dir = join(fx.collectionsDir, runner.state.collectionId!);
  const manifest = JSON.parse(await readFile(join(dir, "collection.json"), "utf8"));
  assert.deepEqual(manifest.frames.map((f: { status: string }) => f.status), ["done", "pending", "pending", "pending"]);
  assert.ok((await readFile(join(dir, manifest.frames[0].png))).length);
  assert.equal(JSON.parse(await readFile(join(fx.batchesDir, runId, "batch-plan.json"), "utf8")).errorCode, "RUN_CANCELLED");
});
