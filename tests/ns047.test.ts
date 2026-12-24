import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deliveredTopics, prepareSkill, topics } from "../src/animaSkill.ts";
import { artisticInstructions, generateBatch, planPrompt } from "../src/codex.ts";
import { COLLECTION_FORMATS, FORMAT_DIRECTION } from "../src/collectionFormat.ts";
import { recommendedPlanner, restorePlanner } from "../web/src/settings.ts";
import { defaultForm } from "../web/src/request.ts";
import { listedIds, loadPoseCatalog, posePrompt } from "../src/poses.ts";
import { H, reliabilityEnv } from "./fixtures/reliability.ts";
import { planV3 } from "./fixtures/strictPlan.ts";

test("API isolates Enhanced settings, preserves existing data and supports legacy requests", async t => {
  const e = await reliabilityEnv(t);
  const old = join(await e.make("existing"), "collection.json");
  const original = await readFile(old);
  const start = (payload: Record<string, unknown>) => e.app.inject({ method: "POST", url: "/api/autopilot/start", headers: H, payload });
  assert.equal((await start({ planningMode: "other" })).statusCode, 400);
  assert.equal((await start({ creativeMemory: "false" })).statusCode, 400);
  for (const [i, collectionFormat] of COLLECTION_FORMATS.entries()) {
    const wallpaper = i % 2 === 1;
    const result = await start({ planningMode: "enhanced", collectionFormat, collections: 2, variations: 2,
      resolutionProfile: wallpaper ? "wallpaper" : "standard", creativeMemory: i === 1 });
    assert.equal(result.statusCode, 202, result.body);
    await e.settle();
    assert.equal(e.runner.state.status, "completed");
    assert.equal(e.fake.plans.length, i + 1);
    const plan = e.fake.plans[i];
    assert.ok(plan.enhanced && !plan.poses && !plan.preferences);
    assert.equal(!!plan.history, i === 1);
    const b = JSON.parse(await readFile(join(e.batchesDir, e.runner.state.runId!, "batch-plan.json"), "utf8"));
    assert.deepEqual([b.planningMode, b.cleanFace, b.poseMode, b.collectionFormat, b.width, b.height],
      ["enhanced", true, "free", collectionFormat, 1440, wallpaper ? 2560 : 2176]);
    assert.deepEqual(b.skills.deliveredTopics, []);
    assert.equal(b.personalization.memoryApplied, i === 1);
  }
  assert.equal((await start({ collections: 1 })).statusCode, 202);
  await e.settle();
  assert.ok(!e.fake.plans.at(-1)?.enhanced && e.fake.plans.at(-1)?.history);
  assert.deepEqual(await readFile(old), original);
});

test("planner migration and explicit preset preserve independent preferences", () => {
  const planner = restorePlanner(null, true);
  assert.deepEqual(planner, { mode: "freedom", memory: true, requireReference: false, artDirection: "character", referenceLibrary: true });
  assert.deepEqual(restorePlanner("broken", true), planner);
  const form = defaultForm();
  form.theme = "Silk";
  form.poseMode = "auto";
  form.promptEvolution = true;
  form.collectionFormat = "transformation";
  recommendedPlanner(form, planner);
  assert.deepEqual(planner, { ...restorePlanner(null), memory: true });
  assert.deepEqual([form.theme, form.collectionFormat, form.modelMode, form.poseMode, form.depthMode, form.promptEvolution],
    ["Silk", "transformation", "auto", "free", "off", false]);
  planner.mode = "freedom";
  assert.equal(restorePlanner('{"mode":"enhanced","memory":false}').requireReference, false);
  planner.requireReference = true;
  planner.memory = false;
  assert.deepEqual(restorePlanner(JSON.stringify(planner)), planner);
});

test("Clean Face covers both modes, all formats and explicit exceptions without rewriting history", async () => {
  for (const enhanced of [false, true]) {
    const instructions = await artisticInstructions("freedom", enhanced);
    assert.equal(instructions.includes("$neurostudio-anima"), enhanced);
    assert.equal(instructions.includes("simple, unobtrusive background"), !enhanced);
    for (const format of COLLECTION_FORMATS) {
      const prompt = planPrompt(instructions, "mole under eye", [], 1, undefined, ["crimson-oath-v03", "duskrose"],
        true, "old feedback", "old history", "", "freedom", format);
      assert.ok(prompt.includes(FORMAT_DIRECTION[format]));
      assert.match(prompt, /Clean Face overrides.*Unless explicitly requested.*Natural freckles.*Silently check/);
      assert.match(prompt, /"mole under eye"/);
      assert.match(prompt, /old history[\s\S]*old feedback/);
      if (enhanced) assert.doesNotMatch(prompt, /ND-P\d|easy to render|mandatory order|minimum length/i);
    }
  }
  assert.match(planPrompt(await artisticInstructions("classic")), /Clean Face overrides/);
});

test("opt-in legacy poses keep schema and Enhanced suggestions in sync at the length cap", () => {
  const { poses, version } = loadPoseCatalog();
  const text = posePrompt(poses, version, [], "", true);
  assert.doesNotMatch(text, /invent a simple pose/);
  assert.deepEqual(listedIds(poses, version, true), poses.filter(p => text.includes(p.id)).map(p => p.id));
});

test("native skill is local to one batch and removed afterwards", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ns047-"));
  const file = join(dir, "calls");
  const models = ["duskrose"];
  const script = `
    const fs = require("node:fs");
    if (!fs.readFileSync(".agents/skills/neurostudio-anima/SKILL.md", "utf8").includes("anima_reference")
      || !process.argv.includes("mcp_servers.anima.required=true")
      || !fs.readFileSync(0, "utf8").includes("$neurostudio-anima")) process.exit(1);
    fs.appendFileSync(process.argv[1], process.cwd()+"\\n");
    fs.writeFileSync(process.argv[process.argv.indexOf("-o")+1], process.argv[2]);
  `;
  try {
    await assert.rejects(prepareSkill(dir, dir), /Creative Freedom/);
    const plans = ["Sea", "Snow"].map(title => planV3(title, models));
    const r = await generateBatch({ enhanced: true, director: "freedom", count: 2, models,
      launcher: { command: process.execPath, args: ["-e", script, "--", file, JSON.stringify({ collections: plans })] } });
    assert.equal(r.plans.length, 2);
    assert.deepEqual(r.deliveredTopics, []);
    const calls = (await readFile(file, "utf8")).trim().split("\n");
    assert.equal(calls.length, 1);
    await assert.rejects(readFile(join(calls[0], ".agents/skills/neurostudio-anima/SKILL.md")), /ENOENT/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("local stdio tool exposes reviewed topics only and reports confirmed delivery", () => {
  const input = [...topics, "../secret"].map((topic, id) => JSON.stringify({ jsonrpc: "2.0", id,
    method: "tools/call", params: { name: "anima_reference", arguments: { topic } } })).join("\n");
  const run = spawnSync(process.execPath, ["skills/anima/reference.mjs"], { input, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const replies = run.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.ok(replies.pop().error);
  assert.equal(replies.length, topics.length);
  for (const reply of replies) {
    const text = reply.result.content[0].text;
    assert.ok(text.length > 10);
    assert.doesNotMatch(text, /\bmole\b|beauty mark|facial dots|parted lips/i);
  }
  const event = (topic: string, status: string, text: string) => JSON.stringify({ type: "item.completed",
    item: { type: "mcp_tool_call", server: "anima", tool: "anima_reference", status,
      arguments: { topic }, result: { content: [{ text }] } } });
  assert.deepEqual(deliveredTopics([event("pose", "failed", "error"), event("tags", "completed", "No matches"),
    event("light", "completed", "ok")].join("\n")), ["light"]);
});

test("required Anima lookup blocks GPU only in Enhanced when no result was delivered", async t => {
  const e = await reliabilityEnv(t);
  const start = (requireReference: unknown, planningMode = "enhanced") => e.app.inject({
    method: "POST", url: "/api/autopilot/start", headers: H, payload: { planningMode, requireReference, collections: 1 },
  });
  assert.equal((await start("true")).statusCode, 400);
  assert.equal((await start(true)).statusCode, 202);
  await e.settle();
  assert.equal(e.fake.plans[0].requireReference, true);
  assert.equal(e.runner.state.errorCode, "CODEX_REFERENCE_MISSING");
  assert.equal(e.fake.submits.length, 0);
  assert.equal((await start(true, "freedom")).statusCode, 202);
  await e.settle();
  assert.equal(e.runner.state.status, "completed");
  assert.ok(!e.fake.plans[1].requireReference);
  e.fake.deliveredTopics = ["pose"];
  assert.equal((await start(true)).statusCode, 202);
  await e.settle();
  assert.equal(e.runner.state.status, "completed");
  const batch = JSON.parse(await readFile(join(e.batchesDir, e.runner.state.runId!, "batch-plan.json"), "utf8"));
  assert.deepEqual(batch.skills.deliveredTopics, ["pose"]);
  assert.equal(batch.skills.requireReference, true);
});
