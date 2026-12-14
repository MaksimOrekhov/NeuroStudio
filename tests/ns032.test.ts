import { test } from "node:test";
import assert from "node:assert/strict";
import { nextTick } from "vue";
import { CodexError, runCodex } from "../src/codex.ts";
import { newerCli, resolveCodex } from "../src/codexLauncher.ts";
import { depthEnvironment } from "../src/depthLibrary.ts";
import { runErrorCode } from "../src/errors.ts";
import { describeRunError } from "../web/src/errors.ts";
import * as S from "../web/src/store.ts";
import { reliabilityEnv, until } from "./fixtures/reliability.ts";

const astra = { model: "gpt-6.3-astra", reasoningEffort: "high" };
const unsupported = "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.";
const cli = (script: string) => ({ command: process.execPath, args: ["-e", script, "--"] });

test("Codex launcher compares stable versions numerically and respects CODEX_BIN", async (t) => {
  assert.ok(newerCli("0.177.4", "0.167.0"));
  assert.ok(newerCli("0.100.0", "0.99.9"));
  assert.ok(!newerCli("0.177.4", "0.177.4"));
  assert.ok(!newerCli("0.177.4", "0.178.0"));
  assert.ok(!newerCli("unrecognised", "0.167.0"));
  const saved = process.env.CODEX_BIN;
  t.after(() => { if (saved === undefined) delete process.env.CODEX_BIN; else process.env.CODEX_BIN = saved; });
  process.env.CODEX_BIN = "chosen-cli";
  assert.deepEqual(await resolveCodex(), { command: "chosen-cli", args: [] });
});

test("Astra: turn.failed beats repeated config and MCP errors, persists in history, no fallback or GPU", async (t) => {
  const e = await reliabilityEnv(t);
  const launcher = cli(`
    const args = process.argv;
    if (args[args.indexOf("-m")+1] !== "gpt-6.3-astra" || !args.includes('model_reasoning_effort="high"') || !args.includes("--output-schema")) process.exit(2);
    for (let i=0;i<3;i++) console.log(JSON.stringify({type:"item.completed",item:{type:"error",message:"ignored setting".repeat(50)}}));
    console.log(JSON.stringify({type:"error",message:"other error"}));
    console.log(JSON.stringify({type:"turn.failed",error:{message:${JSON.stringify(unsupported)}}}));
    console.error("MCP server failed: Auth required");
    process.exitCode = 1;
  `);
  const err = await runCodex("test", {}, 5000, launcher, astra).catch((error: unknown) => error);
  assert.ok(err instanceof CodexError);
  assert.equal(err.message, "Codex exited with code 1. " + unsupported);
  e.fake.planError = err;
  await e.runner.start(undefined, 1, 1, undefined, astra);
  await e.settle();
  const [record] = await e.get("/api/runs");
  assert.equal(record.errorCode, "CODEX_MODEL_UNAVAILABLE");
  assert.equal(record.codex.model, astra.model);
  assert.equal(record.error, err.message);
  assert.equal(e.fake.plans.length, 1);
  assert.equal(e.fake.submits.length, 0);
  assert.match(describeRunError(record.error, record.errorCode)!.message, /модель недоступна/);
});

test("Codex separates login, schema, malformed output, timeout and launch failures", async () => {
  const fail = (message: string) => cli(`console.log(JSON.stringify({type:"error",message:${JSON.stringify(message)}}));process.exitCode=1`);
  const cases: [ReturnType<typeof cli>, string][] = [
    [fail("401 Unauthorized"), "CODEX_AUTH_FAILED"],
    [fail("Please run codex login"), "CODEX_AUTH_FAILED"],
    [fail("Unsupported model: gpt-test"), "CODEX_MODEL_UNAVAILABLE"],
    [fail("Invalid schema for response_format"), "CODEX_SCHEMA_ERROR"],
    [cli('require("fs").writeFileSync(process.argv[process.argv.indexOf("-o")+1], "{")'), "CODEX_INVALID_JSON"],
    [cli("setTimeout(()=>{},10000)"), "CODEX_TIMEOUT"],
    [{ command: "ns032-nonexistent-cli", args: [] }, "CODEX_LAUNCH_FAILED"],
  ];
  for (const [launcher, expected] of cases) {
    await assert.rejects(runCodex("test", {}, expected === "CODEX_TIMEOUT" ? 100 : 5000, launcher),
      (error: unknown) => error instanceof CodexError && runErrorCode(error) === expected);
  }
});

test("Depth: distinguish failed probe, missing nodes and missing adapter. Recover on status polling without a restart", async (t) => {
  const fetchBefore = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetchBefore; S.form.depthMode = "off"; });
  let online = false, calls = 0;
  let info: Record<string, unknown> | null = null;
  const client = { objectInfo: async () => {
    if (!info) throw new Error("ComfyUI not reachable: fetch failed");
    return info;
  } };
  globalThis.fetch = async (url) => {
    if (url === "/api/status") return Response.json({ comfy: { ok: online }, run: { status: "idle" } });
    assert.equal(url, "/api/depth/status");
    calls++;
    return Response.json({ library: { available: true, maps: [{ status: "verified" }] }, comfy: await depthEnvironment(client, "depth") });
  };
  S.form.poseMode = "auto";
  S.form.depthMode = "auto";
  await nextTick();
  await until(() => !S.depthStatus.loading);
  assert.match(S.depthWarning.value!, /object_info/);
  assert.doesNotMatch(S.depthWarning.value!, /нет нод/);
  await S.refreshStatus();
  assert.match(S.depthWarning.value!, /ComfyUI недоступен/);
  assert.equal(calls, 1);
  online = true;
  await S.refreshStatus();
  await until(() => !S.depthStatus.loading);
  assert.equal(calls, 2);
  info = {};
  await S.refreshStatus(); // object_info recovers later than system_stats
  await until(() => !S.depthStatus.loading);
  assert.match(S.depthWarning.value!, /нет необходимых нод/);
  info = { LoadImage: {}, ModelPatchLoader: {}, AnimaLLLiteApply: {} };
  await S.loadDepthStatus();
  assert.match(S.depthWarning.value!, /Адаптер Depth/);
  online = false;
  await S.refreshStatus();
  online = true;
  info.ModelPatchLoader = { input: { required: { name: [["depth"]] } } };
  await S.refreshStatus();
  await until(() => !S.depthStatus.loading);
  assert.equal(S.depthWarning.value, null);
  const recovered = calls;
  await S.refreshStatus();
  assert.equal(calls, recovered, "healthy polls do not repeatedly download object_info");
  S.form.depthMode = "off";
  online = false;
  await S.refreshStatus();
  online = true;
  await S.refreshStatus();
  assert.equal(calls, recovered);
});
