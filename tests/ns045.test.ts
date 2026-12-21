import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import sharp from "sharp";
import { generateBatch, type BatchOptions } from "../src/codex.ts";
import { autoMix } from "../src/imageModels.ts";
import { readCollection, setSelection, setImageFeedback } from "../server/collections.ts";
import { decodeReference } from "../server/reference.ts";
import { buildStartRequest, defaultForm } from "../web/src/request.ts";
import { createFixture, createFakeApp, placeholderPng } from "./fixtures/uiFixture.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

async function until(done: () => boolean) {
  const end = Date.now() + 15000;
  while (!done()) {
    assert.ok(Date.now() < end, "runner timeout");
    await delay(15);
  }
}

test("Custom Collection: form → API → saved plan, isolated from history and settings", async t => {
  const fx = await createFixture();
  const { app, seen, runner, behaviour } = await createFakeApp({ fx, port: 8798 });
  t.after(async () => {
    await app.close();
    await rm(fx.dir, { recursive: true, force: true });
  });
  const post = (payload: object) => app.inject({
    method: "POST", url: "/api/autopilot/start", payload, headers: { host: "127.0.0.1:8798" },
  });
  const png = await placeholderPng(90, 1, 1);
  const ref = "data:image/png;base64," + png.toString("base64");
  for (const reference of [undefined, "", ref.slice(0, 100), "https://example.org/a.png", "C:/file.png", [ref], ref.replace("png", "jpeg")]) {
    assert.equal((await post({ customCollection: true, theme: "  ", reference })).statusCode, 400);
  }
  for (const format of ["jpeg", "webp"] as const) {
    const bytes = await sharp(png).toFormat(format).toBuffer();
    const result = await decodeReference("data:image/" + format + ";base64," + bytes.toString("base64"));
    assert.equal((await sharp(result).metadata()).format, "png");
  }
  await assert.rejects(decodeReference("data:image/png;base64," + "A".repeat(12_000_000)));
  assert.equal((await post({ frames: 20 })).statusCode, 400);
  assert.equal((await post({ customCollection: true, frames: 21, theme: "test" })).statusCode, 400);
  assert.equal(seen.plan.length, 0);
  const form = defaultForm();
  form.collections = 3;
  form.theme = "private";
  form.promptEvolution = true;
  form.poseMode = form.depthMode = "auto";
  for (const [text, reference, frames] of [["Бархат", "", 1], ["Velvet", "", 2], ["", ref, 4], ["5 нарядов × 4 кадра", ref, 20]] as const) {
    const body = buildStartRequest(form, { text, reference, frames, mode: "auto" });
    const response = await post(body);
    assert.equal(response.statusCode, 202, response.body);
    assert.ok(!response.body.includes("base64"));
    await until(() => !runner.active);
    assert.equal(runner.state.status, "completed", runner.state.error);
    const opts = seen.plan.at(-1) as BatchOptions;
    assert.equal(opts.theme, text || undefined);
    assert.equal(!!opts.order?.image, !!reference);
    assert.equal(opts.collectionFormat, "same-heroine");
    assert.deepEqual(opts.models, autoMix(frames));
    assert.deepEqual(opts.avoid, []);
    assert.ok(!opts.poses && !opts.preferences && !opts.history);
    const id = runner.state.finished[0];
    const plan = JSON.parse(await readFile(join(fx.collectionsDir, id, "prompt-plan.json"), "utf8"));
    assert.equal(plan.frames.length, frames);
    assert.equal(new Set(plan.frames.map((f: { positive: string }) => f.positive)).size, frames);
    await setSelection(fx.collectionsDir, id, frames, 1);
    await setImageFeedback(fx.collectionsDir, id, frames, 1, { verdict: "like", tags: [] });
    const saved = await readCollection(fx.collectionsDir, id);
    assert.equal(saved?.selections[frames], 1);
    assert.equal(saved?.imageFeedback[frames + "-1"].verdict, "like");
  }
  const before = seen.submit;
  behaviour.beforePlan = async () => { await until(() => !!runner.state.cancelRequested); };
  await post({ customCollection: true, reference: ref });
  await until(() => seen.plan.length === 5);
  assert.equal((await post({ customCollection: true, theme: "another" })).statusCode, 409);
  assert.ok(runner.cancel(runner.state.runId!));
  await until(() => !runner.active);
  assert.equal(runner.state.errorCode, "RUN_CANCELLED");
  assert.equal(seen.submit, before);
});

test("real subprocess boundary: distinct attachments, isolated instructions, failure, count mismatch and cancellation cleanup", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ns045-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, "test.cjs");
  await writeFile(script, `
    const fs = require("node:fs"), args = process.argv;
    const get = k => args[args.indexOf(k)+1];
    const file = get("--image");
    const prompt = fs.readFileSync(0, "utf8");
    fs.writeFileSync(args[2], JSON.stringify({ file, prompt, args, data: fs.readFileSync(file, "base64") }));
    if (args[3] === "fail") { console.error("error: unsupported image"); process.exit(1); }
    if (args[3] === "wait") setTimeout(() => {}, 60000);
    else fs.copyFileSync(args[3], get("-o"));
  `);
  const models = autoMix(20);
  const plan = planV3("Order", models);
  for (const f of plan.frames) f.positive = f.positive.replace("huge breast", "slender build");
  const response = join(dir, "response.json");
  const output = { status: "ok", requestedFrames: 20, outfitCounts: [4,4,4,4,4], collections: [plan] };
  await writeFile(response, JSON.stringify(output));
  const run = async (id: number, action = response, signal?: AbortSignal) => {
    const image = await placeholderPng(id * 25, 1, 1, 100, 100);
    const record = join(dir, String(id));
    try {
      return await generateBatch({ count: 1, models, order: { image }, theme: "Silver hair", signal,
        history: "PRIVATE", preferences: "PRIVATE", avoid: ["PRIVATE"],
        launcher: { command: process.execPath, args: [script, record, action] } });
    } finally {
      const log = JSON.parse(await readFile(record, "utf8"));
      assert.equal(log.data, image.toString("base64"));
      assert.ok(log.args.includes("--ignore-user-config") && log.args.includes("shell_tool"));
      assert.match(log.prompt, /Silver hair/);
      assert.doesNotMatch(log.prompt, /PRIVATE|huge breast/);
      await assert.rejects(readFile(log.file), { code: "ENOENT" });
    }
  };
  const pair = await Promise.all([run(1), run(2)]);
  assert.equal(pair[0].plans[0].frames.length, 20);
  await assert.rejects(run(3, "fail"), { code: "CODEX_VISION_FAILED" });
  await writeFile(response, JSON.stringify({ ...output, outfitCounts: [4,4] }));
  await assert.rejects(run(4), { code: "CODEX_COUNT_CONFLICT" });
  const controller = new AbortController();
  const pending = run(5, "wait", controller.signal);
  const { existsSync } = await import("node:fs");
  await until(() => existsSync(join(dir, "5")));
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});
